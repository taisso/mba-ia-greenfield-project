import { ApiProperty } from '@nestjs/swagger';
import {
  Video,
  VideoProcessingError,
  VideoStatus,
  type VideoMetadata,
} from '../entities/video.entity';

export class VideoMetadataDto implements VideoMetadata {
  @ApiProperty({ example: 1920 })
  width: number;

  @ApiProperty({ example: 1080 })
  height: number;

  @ApiProperty({ example: 'h264' })
  video_codec: string;

  @ApiProperty({ type: String, nullable: true, example: 'aac' })
  audio_codec: string | null;

  @ApiProperty({ example: 'mov,mp4,m4a,3gp,3g2,mj2' })
  container: string;

  @ApiProperty({ type: Number, nullable: true, example: 4500000 })
  bit_rate: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 29.97 })
  frame_rate: number | null;
}

export class VideoChannelDto {
  @ApiProperty({ example: 'Jane' })
  name: string;

  @ApiProperty({ example: 'jane' })
  nickname: string;
}

export class VideoResponseDto {
  @ApiProperty({ example: 'dQw4w9WgXcQ' })
  public_id: string;

  @ApiProperty({ example: 'My holiday' })
  title: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.READY })
  status: VideoStatus;

  @ApiProperty({ example: 'video/mp4' })
  content_type: string;

  @ApiProperty({ example: 104857600 })
  size_bytes: number;

  @ApiProperty({ type: Number, nullable: true, example: 93.4 })
  duration_seconds: number | null;

  @ApiProperty({ type: VideoMetadataDto, nullable: true })
  metadata: VideoMetadata | null;

  @ApiProperty({ type: VideoChannelDto })
  channel: VideoChannelDto;

  @ApiProperty({
    enum: VideoProcessingError,
    required: false,
    nullable: true,
    description: 'Only present for the owner of the video.',
  })
  processing_error?: VideoProcessingError | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: Date;

  /** Lists fields explicitly so storage keys and ids never leak. */
  static from(
    video: Video,
    { isOwner }: { isOwner: boolean },
  ): VideoResponseDto {
    return {
      public_id: video.public_id,
      title: video.title,
      status: video.status,
      content_type: video.content_type,
      size_bytes: video.size_bytes,
      duration_seconds: video.duration_seconds,
      metadata: video.metadata,
      channel: {
        name: video.channel.name,
        nickname: video.channel.nickname,
      },
      ...(isOwner && { processing_error: video.processing_error }),
      created_at: video.created_at,
    };
  }
}
