import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { buildVideo, createChannelWithUser } from '../test/factories';
import { generateMp4 } from '../test/media';
import { deleteStoragePrefix } from '../test/storage';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { VideosService } from '../videos/videos.service';
import { FfmpegService } from './ffmpeg.service';
import { VideoProcessingService } from './video-processing.service';

describe('VideoProcessingService (integration)', () => {
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let storage: StorageService;
  let service: VideoProcessingService;
  let channel: Channel;
  const createdIds: string[] = [];

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    dataSource = createTestDataSource([
      User,
      Channel,
      Video,
      RefreshToken,
      VerificationToken,
    ]);
    await dataSource.initialize();
    await cleanAllTables(dataSource);
    videos = dataSource.getRepository(Video);
    channel = await createChannelWithUser(dataSource);
    storage = new StorageService(storageConfig());
    service = new VideoProcessingService(
      new VideosService(videos, dataSource),
      storage,
      new FfmpegService(),
    );
  });

  afterAll(async () => {
    for (const id of createdIds) await deleteStoragePrefix(`videos/${id}/`);
    await cleanAllTables(dataSource);
    storage.onModuleDestroy();
    await dataSource.destroy();
  });

  async function saveVideo(status: VideoStatus): Promise<Video> {
    const video = await videos.save(
      buildVideo(channel.id, { status }) as Video,
    );
    createdIds.push(video.id);
    return video;
  }

  it('should store metadata and a JPEG thumbnail next to the original', async () => {
    const video = await saveVideo(VideoStatus.PROCESSING);
    await storage.putObject(
      video.storage_key,
      await generateMp4(),
      'video/mp4',
    );

    await service.process(video.id);

    const processed = await videos.findOneByOrFail({ id: video.id });
    expect(processed.status).toBe(VideoStatus.READY);
    expect(processed.thumbnail_key).toBe(`videos/${video.id}/thumbnail.jpg`);
    const thumbnail = await fetch(
      await storage.signGetUrl(processed.thumbnail_key!, {
        audience: 'internal',
        expiresInSeconds: 60,
      }),
    );
    expect(thumbnail.headers.get('content-type')).toBe('image/jpeg');
    const bytes = Buffer.from(await thumbnail.arrayBuffer());
    expect(bytes.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  it.each([VideoStatus.DRAFT, VideoStatus.READY, VideoStatus.ERROR])(
    'should skip a video that is %s',
    async (status) => {
      const video = await saveVideo(status);

      await service.process(video.id);

      const after = await videos.findOneByOrFail({ id: video.id });
      expect(after).toMatchObject({ status, thumbnail_key: null });
    },
  );

  it('should skip a video that no longer exists', async () => {
    await expect(service.process(randomUUID())).resolves.toBeUndefined();
  });
});
