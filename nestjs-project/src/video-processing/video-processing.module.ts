import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { VideosModule } from '../videos/videos.module';
import { FfmpegService } from './ffmpeg.service';
import { VideoProcessingProcessor } from './video-processing.processor';
import { VideoProcessingService } from './video-processing.service';

/** Importing this module starts consuming the queue, so only the worker does. */
@Module({
  imports: [VideosModule, StorageModule],
  providers: [FfmpegService, VideoProcessingService, VideoProcessingProcessor],
})
export class VideoProcessingModule {}
