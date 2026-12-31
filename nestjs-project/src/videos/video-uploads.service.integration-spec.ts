import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import {
  UploadExpiredException,
  UploadIncompleteException,
} from '../common/exceptions/domain.exception';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { QueueModule } from '../queue/queue.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { createChannelWithUser } from '../test/factories';
import {
  abortUpload,
  deleteStoragePrefix,
  putToSignedUrl,
} from '../test/storage';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoUploadsService } from './video-uploads.service';
import { VIDEO_PROCESSING_QUEUE, VIDEO_UPLOAD } from './videos.constants';
import { VideosModule } from './videos.module';

describe('VideoUploadsService (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let service: VideoUploadsService;
  let queue: Queue;
  let userId: string;
  const createdKeys: string[] = [];

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [queueConfig, storageConfig],
        }),
        QueueModule,
        TypeOrmModule.forRoot(
          createTestDataSource([
            User,
            Channel,
            Video,
            RefreshToken,
            VerificationToken,
          ]).options,
        ),
        VideosModule,
      ],
    }).compile();
    dataSource = module.get(DataSource);
    service = module.get(VideoUploadsService);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    userId = (await createChannelWithUser(dataSource)).user_id;
  });

  afterAll(async () => {
    for (const key of createdKeys) await deleteStoragePrefix(key);
    await queue.obliterate({ force: true });
    await module.close();
  });

  async function start(sizeBytes: number): Promise<Video> {
    const { video } = await service.start(userId, {
      filename: 'clip.mp4',
      contentType: 'video/mp4',
      sizeBytes,
    });
    createdKeys.push(video.storage_key);
    return video;
  }

  async function upload(video: Video, partNumbers: number[]): Promise<void> {
    const parts = await service.signParts(video.public_id, userId, partNumbers);
    for (const { url, sizeBytes } of parts) {
      const res = await putToSignedUrl(url, Buffer.alloc(sizeBytes, 'v'));
      expect(res.status).toBe(200);
    }
  }

  const reload = (video: Video) =>
    dataSource.getRepository(Video).findOneByOrFail({ id: video.id });

  it('should resume an interrupted upload and queue the video once complete', async () => {
    const video = await start(VIDEO_UPLOAD.PART_SIZE_BYTES + 10);
    await upload(video, [2]);

    const progress = await service.getProgress(video.public_id, userId);
    expect(progress.partCount).toBe(2);
    expect(progress.uploadedParts).toMatchObject([
      { partNumber: 2, sizeBytes: 10 },
    ]);
    await expect(service.complete(video.public_id, userId)).rejects.toThrow(
      UploadIncompleteException,
    );
    expect((await reload(video)).status).toBe(VideoStatus.DRAFT);

    await upload(video, [1]);
    const completed = await service.complete(video.public_id, userId);

    expect(completed.status).toBe(VideoStatus.PROCESSING);
    expect(
      await module.get(StorageService).getObjectSize(video.storage_key),
    ).toBe(video.size_bytes);
    expect((await queue.getJobs(['waiting'])).map((job) => job.id)).toEqual([
      video.id,
    ]);
  });

  it('should succeed on a second attempt after the queue rejected the first', async () => {
    const video = await start(10);
    await upload(video, [1]);
    jest.spyOn(queue, 'add').mockRejectedValueOnce(new Error('redis down'));

    await expect(service.complete(video.public_id, userId)).rejects.toThrow(
      'temporarily unavailable',
    );
    expect((await reload(video)).status).toBe(VideoStatus.DRAFT);

    const completed = await service.complete(video.public_id, userId);
    expect(completed.status).toBe(VideoStatus.PROCESSING);
    expect(await queue.getWaitingCount()).toBe(1);
  });

  it('should queue a single job when completed twice at the same time', async () => {
    const video = await start(10);
    await upload(video, [1]);

    const outcomes = await Promise.allSettled([
      service.complete(video.public_id, userId),
      service.complete(video.public_id, userId),
    ]);

    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(await queue.getWaitingCount()).toBe(1);
  });

  it('should report an upload the storage discarded', async () => {
    const video = await start(10);
    const { upload_id } = await dataSource
      .getRepository(Video)
      .findOneOrFail({ where: { id: video.id }, select: ['upload_id'] });
    await abortUpload(video.storage_key, upload_id!);

    await expect(service.getProgress(video.public_id, userId)).rejects.toThrow(
      UploadExpiredException,
    );
    await expect(service.complete(video.public_id, userId)).rejects.toThrow(
      UploadExpiredException,
    );
  });
});
