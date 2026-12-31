import { Injectable, Logger } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { VideoStatus } from '../videos/entities/video.entity';
import { VIDEO_DELIVERY, videoStorageKeys } from '../videos/videos.constants';
import { VideosService } from '../videos/videos.service';
import { FfmpegService } from './ffmpeg.service';
import {
  SOURCE_URL_TTL_SECONDS,
  THUMBNAIL_POSITION,
} from './video-processing.constants';

@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    private readonly videosService: VideosService,
    private readonly storageService: StorageService,
    private readonly ffmpegService: FfmpegService,
  ) {}

  /** Safe to run more than once for the same video. */
  async process(videoId: string): Promise<void> {
    const video = await this.videosService.findForProcessing(videoId);
    if (video?.status !== VideoStatus.PROCESSING) {
      this.logger.warn(
        `Skipping video ${videoId}: status is ${video?.status ?? 'missing'}`,
      );
      return;
    }

    const sourceUrl = await this.storageService.signGetUrl(video.storage_key, {
      audience: 'internal',
      expiresInSeconds: SOURCE_URL_TTL_SECONDS,
    });
    const { durationSeconds, metadata } =
      await this.ffmpegService.probe(sourceUrl);
    const frame = await this.ffmpegService.captureFrame(
      sourceUrl,
      durationSeconds * THUMBNAIL_POSITION,
    );

    const thumbnailKey = videoStorageKeys.thumbnail(videoId);
    await this.storageService.putObject(
      thumbnailKey,
      frame,
      VIDEO_DELIVERY.THUMBNAIL_CONTENT_TYPE,
    );
    await this.videosService.markReady(videoId, {
      thumbnail_key: thumbnailKey,
      duration_seconds: durationSeconds,
      metadata,
    });
    this.logger.log(`Video ${videoId} is ready`);
  }
}
