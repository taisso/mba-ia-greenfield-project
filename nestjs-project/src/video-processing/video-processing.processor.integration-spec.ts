import { getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { DataSource, type Repository } from 'typeorm';
import type { Channel } from '../channels/entities/channel.entity';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { buildVideo, createChannelWithUser } from '../test/factories';
import { generateMp4 } from '../test/media';
import { deleteStoragePrefix } from '../test/storage';
import {
  Video,
  VideoProcessingError,
  VideoStatus,
} from '../videos/entities/video.entity';
import {
  VIDEO_PROCESS_JOB,
  VIDEO_PROCESSING_QUEUE,
} from '../videos/videos.constants';
import { WorkerModule } from '../worker.module';
import { FfmpegService } from './ffmpeg.service';

describe('VideoProcessingProcessor (integration)', () => {
  let module: TestingModule;
  let videos: Repository<Video>;
  let storage: StorageService;
  let queue: Queue;
  let channel: Channel;
  let mp4: Buffer;
  const createdIds: string[] = [];

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE), {
      strict: false,
    });
    await queue.obliterate({ force: true });
    // Starts the worker, which now consumes from the test queue.
    await module.init();

    const dataSource = module.get(DataSource);
    videos = dataSource.getRepository(Video);
    storage = module.get(StorageService, { strict: false });
    mp4 = await generateMp4();
    await cleanAllTables(dataSource);
    channel = await createChannelWithUser(dataSource);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    for (const id of createdIds) await deleteStoragePrefix(`videos/${id}/`);
    await cleanAllTables(module.get(DataSource));
    await queue.obliterate({ force: true });
    await module.close();
  });

  async function submit(
    content: Buffer,
    overrides: Partial<Video> = {},
  ): Promise<string> {
    const video = await videos.save(
      buildVideo(channel.id, {
        status: VideoStatus.PROCESSING,
        ...overrides,
      }) as Video,
    );
    createdIds.push(video.id);
    await storage.putObject(video.storage_key, content, 'video/mp4');
    await queue.add(
      VIDEO_PROCESS_JOB,
      { videoId: video.id },
      { jobId: video.id, attempts: 3, backoff: { type: 'fixed', delay: 50 } },
    );
    return video.id;
  }

  async function waitUntilFinished(id: string): Promise<Video> {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const video = await videos.findOneByOrFail({ id });
      if (video.status !== VideoStatus.PROCESSING) return video;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Video ${id} is still processing`);
  }

  it('should make a video ready with its metadata and thumbnail', async () => {
    const video = await waitUntilFinished(await submit(mp4));

    expect(video.status).toBe(VideoStatus.READY);
    expect(video.duration_seconds).toBeCloseTo(2, 0);
    expect(video.metadata).toMatchObject({ width: 640, height: 360 });
    expect(await storage.getObjectSize(video.thumbnail_key!)).toBeGreaterThan(
      0,
    );
  });

  it('should reject a file that is not a video on the first attempt', async () => {
    const probe = jest.spyOn(
      module.get(FfmpegService, { strict: false }),
      'probe',
    );

    const video = await waitUntilFinished(await submit(Buffer.from('text')));

    expect(video.status).toBe(VideoStatus.ERROR);
    expect(video.processing_error).toBe(VideoProcessingError.INVALID_VIDEO);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('should recover from a transient failure', async () => {
    const put = jest
      .spyOn(storage, 'putObject')
      .mockImplementationOnce(StorageService.prototype.putObject.bind(storage))
      .mockRejectedValueOnce(new Error('storage down'));

    const video = await waitUntilFinished(await submit(mp4));

    expect(video.status).toBe(VideoStatus.READY);
    // Fixture upload, failed attempt, successful attempt.
    expect(put).toHaveBeenCalledTimes(3);
  });

  it('should give up after three attempts', async () => {
    const probe = jest
      .spyOn(module.get(FfmpegService, { strict: false }), 'probe')
      .mockRejectedValue(new Error('storage down'));

    const video = await waitUntilFinished(await submit(mp4));

    expect(video.status).toBe(VideoStatus.ERROR);
    expect(video.processing_error).toBe(VideoProcessingError.PROCESSING_FAILED);
    expect(probe).toHaveBeenCalledTimes(3);
  });
});
