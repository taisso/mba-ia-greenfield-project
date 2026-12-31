import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { ProcessingUnavailableException } from '../common/exceptions/domain.exception';
import {
  ENQUEUE_TIMEOUT_MS,
  VIDEO_PROCESS_JOB,
  VIDEO_PROCESSING_JOB_OPTIONS,
  VIDEO_PROCESSING_QUEUE,
} from './videos.constants';

export interface VideoProcessJobData {
  videoId: string;
}

@Injectable()
export class VideoProcessingProducer {
  private readonly logger = new Logger(VideoProcessingProducer.name);

  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue<VideoProcessJobData>,
  ) {}

  async enqueue(videoId: string): Promise<void> {
    try {
      await this.withTimeout(
        this.queue.add(
          VIDEO_PROCESS_JOB,
          { videoId },
          { ...VIDEO_PROCESSING_JOB_OPTIONS, jobId: videoId },
        ),
      );
    } catch (err) {
      this.logger.error(`Could not enqueue video ${videoId}`, err);
      throw new ProcessingUnavailableException();
    }
  }

  /**
   * While Redis is unreachable the client buffers commands instead of failing.
   * A buffered job may still be published later; that is harmless, because the
   * worker ignores videos that are not `processing`.
   */
  private async withTimeout<T>(operation: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('Timed out waiting for the queue')),
        ENQUEUE_TIMEOUT_MS,
      );
    });
    try {
      return await Promise.race([operation, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
