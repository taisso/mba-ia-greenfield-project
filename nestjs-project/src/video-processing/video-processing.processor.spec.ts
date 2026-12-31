import { Logger } from '@nestjs/common';
import { type Job, UnrecoverableError } from 'bullmq';
import { VideoProcessingError } from '../videos/entities/video.entity';
import type { VideoProcessJobData } from '../videos/video-processing.producer';
import type { VideosService } from '../videos/videos.service';
import { InvalidVideoFileError } from './ffmpeg.service';
import { VideoProcessingProcessor } from './video-processing.processor';
import type { VideoProcessingService } from './video-processing.service';

const jobOf = (overrides: Partial<Job> = {}) =>
  ({
    data: { videoId: 'video-id' },
    attemptsMade: 1,
    ...overrides,
  }) as Job<VideoProcessJobData>;

describe('VideoProcessingProcessor', () => {
  const processing = { process: jest.fn() };
  const videos = { markError: jest.fn() };
  let processor: VideoProcessingProcessor;

  beforeEach(() => {
    jest.resetAllMocks();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    processor = new VideoProcessingProcessor(
      processing as unknown as VideoProcessingService,
      videos as unknown as VideosService,
    );
  });

  it('should stop retries for an invalid file', async () => {
    processing.process.mockRejectedValue(new InvalidVideoFileError('bad'));

    await expect(processor.process(jobOf())).rejects.toThrow(
      UnrecoverableError,
    );
  });

  it('should let other errors through so the queue retries', async () => {
    const error = new Error('storage down');
    processing.process.mockRejectedValue(error);

    await expect(processor.process(jobOf())).rejects.toBe(error);
  });

  it('should leave the video alone while attempts remain', async () => {
    await processor.onFailed(jobOf(), new Error('storage down'));

    expect(videos.markError).not.toHaveBeenCalled();
  });

  it('should record an invalid file', async () => {
    processing.process.mockRejectedValue(new InvalidVideoFileError('bad'));
    const error = (await processor
      .process(jobOf())
      .catch((err: unknown) => err)) as Error;

    await processor.onFailed(jobOf({ finishedOn: 1 }), error);

    expect(videos.markError).toHaveBeenCalledWith(
      'video-id',
      VideoProcessingError.INVALID_VIDEO,
    );
  });

  it.each([
    ['the last attempt failed', new Error('storage down')],
    ['the worker died repeatedly', new UnrecoverableError('stalled')],
  ])('should record a processing failure when %s', async (_case, error) => {
    await processor.onFailed(jobOf({ finishedOn: 1 }), error);

    expect(videos.markError).toHaveBeenCalledWith(
      'video-id',
      VideoProcessingError.PROCESSING_FAILED,
    );
  });

  it('should not crash the worker when the failure cannot be recorded', async () => {
    videos.markError.mockRejectedValue(new Error('db down'));

    await expect(
      processor.onFailed(jobOf({ finishedOn: 1 }), new Error('x')),
    ).resolves.toBeUndefined();
  });
});
