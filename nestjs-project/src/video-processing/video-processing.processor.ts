import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import { VideoProcessingError } from '../videos/entities/video.entity';
import type { VideoProcessJobData } from '../videos/video-processing.producer';
import { VIDEO_PROCESSING_QUEUE } from '../videos/videos.constants';
import { VideosService } from '../videos/videos.service';
import { InvalidVideoFileError } from './ffmpeg.service';
import { VideoProcessingService } from './video-processing.service';

@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  constructor(
    private readonly videoProcessingService: VideoProcessingService,
    private readonly videosService: VideosService,
  ) {
    super();
  }

  async process(job: Job<VideoProcessJobData>): Promise<void> {
    try {
      await this.videoProcessingService.process(job.data.videoId);
    } catch (err) {
      if (!(err instanceof InvalidVideoFileError)) throw err;
      const unrecoverable = new UnrecoverableError(err.message);
      unrecoverable.cause = err;
      throw unrecoverable;
    }
  }

  /**
   * Runs after every failed attempt, including jobs given up because their
   * worker died. Only the last one, marked by `finishedOn`, ends the video.
   */
  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<VideoProcessJobData> | undefined,
    error: Error,
  ): Promise<void> {
    if (!job?.finishedOn) {
      this.logger.warn(
        `Attempt ${job?.attemptsMade} failed for video ${job?.data.videoId}: ${error.message}`,
      );
      return;
    }

    const { videoId } = job.data;
    this.logger.error(`Video ${videoId} failed: ${error.message}`);
    try {
      await this.videosService.markError(
        videoId,
        error.cause instanceof InvalidVideoFileError
          ? VideoProcessingError.INVALID_VIDEO
          : VideoProcessingError.PROCESSING_FAILED,
      );
    } catch (err) {
      // Nobody awaits an event handler; rethrowing would crash the worker.
      this.logger.error(`Could not record the failure of ${videoId}`, err);
    }
  }

  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.logger.error(`Worker error: ${error.message}`);
  }
}
