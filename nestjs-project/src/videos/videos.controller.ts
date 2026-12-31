import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { SignUploadPartsDto } from './dto/sign-upload-parts.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import {
  CreateVideoResponseDto,
  SignUploadPartsResponseDto,
  UploadProgressResponseDto,
} from './dto/video-upload-response.dto';
import { VideoUploadsService } from './video-uploads.service';
import { VIDEO_THROTTLE, VIDEO_UPLOAD } from './videos.constants';

@ApiTags('videos')
@Throttle(VIDEO_THROTTLE)
@Controller('videos')
export class VideosController {
  constructor(private readonly videoUploadsService: VideoUploadsService) {}

  @Post()
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      "Creates the video as a draft in the user's channel and opens a multipart upload. The file itself goes straight to the storage.",
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created and upload opened',
    type: CreateVideoResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<CreateVideoResponseDto> {
    const { video, upload } = await this.videoUploadsService.start(user.sub, {
      filename: dto.filename,
      contentType: dto.content_type,
      sizeBytes: dto.size_bytes,
      title: dto.title,
    });
    return {
      video: VideoResponseDto.from(video, { isOwner: true }),
      upload: { part_size: upload.partSize, part_count: upload.partCount },
    };
  }

  @Post(':publicId/upload/parts')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Sign upload parts',
    description:
      'Returns one storage URL per requested part. Each URL accepts a PUT with exactly `size_bytes` bytes. Can be called again for parts that failed.',
  })
  @ApiResponse({
    status: 200,
    description: 'Signed URLs',
    type: SignUploadPartsResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed or part number out of range',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or owned by another user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Upload already completed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async signParts(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: SignUploadPartsDto,
  ): Promise<SignUploadPartsResponseDto> {
    const parts = await this.videoUploadsService.signParts(
      publicId,
      user.sub,
      dto.part_numbers,
    );
    return {
      parts: parts.map((part) => ({
        part_number: part.partNumber,
        size_bytes: part.sizeBytes,
        url: part.url,
      })),
      expires_in: VIDEO_UPLOAD.PART_URL_TTL_SECONDS,
    };
  }

  @Get(':publicId/upload/parts')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get upload progress',
    description:
      'Lists the parts already stored, so an interrupted upload can resume with the missing ones.',
  })
  @ApiResponse({
    status: 200,
    description: 'Upload progress',
    type: UploadProgressResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or owned by another user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Upload already completed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 410,
    description: 'Upload expired in the storage',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getProgress(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<UploadProgressResponseDto> {
    const progress = await this.videoUploadsService.getProgress(
      publicId,
      user.sub,
    );
    return {
      part_size: progress.partSize,
      part_count: progress.partCount,
      uploaded_parts: progress.uploadedParts.map((part) => ({
        part_number: part.partNumber,
        size_bytes: part.sizeBytes,
      })),
    };
  }

  @Post(':publicId/upload/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Complete an upload',
    description:
      'Assembles the uploaded parts and queues the video for processing. Safe to repeat after a 503.',
  })
  @ApiResponse({
    status: 202,
    description: 'Upload completed, processing queued',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or owned by another user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Parts missing, or upload already completed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 410,
    description: 'Upload expired in the storage',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 503,
    description: 'Processing queue unavailable; the call can be repeated',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async complete(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoResponseDto> {
    const video = await this.videoUploadsService.complete(publicId, user.sub);
    return VideoResponseDto.from(video, { isOwner: true });
  }
}
