import { randomUUID } from 'node:crypto';
import { parse } from 'node:path';
import { Injectable } from '@nestjs/common';
import { ChannelsService } from '../channels/channels.service';
import {
  InvalidUploadPartException,
  UploadAlreadyCompletedException,
  UploadExpiredException,
  UploadIncompleteException,
} from '../common/exceptions/domain.exception';
import { StorageService } from '../storage/storage.service';
import type { SignedUploadPart, UploadedPart } from '../storage/storage.types';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoProcessingProducer } from './video-processing.producer';
import { VIDEO_UPLOAD, videoStorageKeys } from './videos.constants';
import { VideosService } from './videos.service';

export interface StartUploadInput {
  filename: string;
  contentType: string;
  sizeBytes: number;
  title?: string;
}

export interface UploadPlan {
  partSize: number;
  partCount: number;
}

@Injectable()
export class VideoUploadsService {
  constructor(
    private readonly videosService: VideosService,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    private readonly producer: VideoProcessingProducer,
  ) {}

  async start(
    userId: string,
    input: StartUploadInput,
  ): Promise<{ video: Video; upload: UploadPlan }> {
    const channel = await this.channelsService.findByUserId(userId);
    // Registration creates both together, so this is a broken invariant.
    if (!channel) throw new Error(`User ${userId} has no channel`);

    const id = randomUUID();
    const storageKey = videoStorageKeys.original(id);
    // Storage first: an upload with no draft expires by itself, while a draft
    // with no upload would be a dead row.
    const uploadId = await this.storageService.createMultipartUpload(
      storageKey,
      input.contentType,
    );
    const video = await this.videosService.createDraft({
      id,
      channel_id: channel.id,
      title: input.title ?? this.defaultTitle(input.filename),
      original_filename: input.filename,
      content_type: input.contentType,
      size_bytes: input.sizeBytes,
      storage_key: storageKey,
      upload_id: uploadId,
    });

    return { video, upload: this.planOf(video) };
  }

  async signParts(
    publicId: string,
    userId: string,
    partNumbers: number[],
  ): Promise<SignedUploadPart[]> {
    const { video, uploadId } = await this.findOpenUpload(publicId, userId);
    const { partCount } = this.planOf(video);
    if (partNumbers.some((partNumber) => partNumber > partCount)) {
      throw new InvalidUploadPartException();
    }

    return this.storageService.signUploadParts(
      video.storage_key,
      uploadId,
      partNumbers.map((partNumber) => ({
        partNumber,
        sizeBytes: this.partSizeOf(video, partNumber),
      })),
      VIDEO_UPLOAD.PART_URL_TTL_SECONDS,
    );
  }

  async getProgress(
    publicId: string,
    userId: string,
  ): Promise<UploadPlan & { uploadedParts: UploadedPart[] }> {
    const { video, uploadId } = await this.findOpenUpload(publicId, userId);
    const uploadedParts = await this.storageService.listUploadedParts(
      video.storage_key,
      uploadId,
    );
    if (!uploadedParts) throw new UploadExpiredException();

    return { ...this.planOf(video), uploadedParts };
  }

  /** Safe to repeat: a failure at any point leaves the video as a draft. */
  async complete(publicId: string, userId: string): Promise<Video> {
    const { video, uploadId } = await this.findOpenUpload(publicId, userId);

    await this.assembleObject(video, uploadId);
    await this.videosService.markProcessing(video.id, () =>
      this.producer.enqueue(video.id),
    );

    return this.videosService.findOwned(publicId, userId);
  }

  private async assembleObject(video: Video, uploadId: string): Promise<void> {
    const parts = await this.storageService.listUploadedParts(
      video.storage_key,
      uploadId,
    );
    if (parts && !this.isUploadWhole(video, parts)) {
      throw new UploadIncompleteException();
    }

    const assembled =
      parts !== null &&
      (await this.storageService.completeMultipartUpload(
        video.storage_key,
        uploadId,
        parts,
      ));
    if (assembled) return;

    // The upload is gone: either another attempt already assembled the object,
    // or the storage discarded it.
    const size = await this.storageService.getObjectSize(video.storage_key);
    if (size !== video.size_bytes) throw new UploadExpiredException();
  }

  private isUploadWhole(video: Video, parts: UploadedPart[]): boolean {
    const uploadedBytes = parts.reduce((sum, part) => sum + part.sizeBytes, 0);
    return (
      parts.length === this.planOf(video).partCount &&
      uploadedBytes === video.size_bytes
    );
  }

  private async findOpenUpload(
    publicId: string,
    userId: string,
  ): Promise<{ video: Video; uploadId: string }> {
    const video = await this.videosService.findOwned(publicId, userId);
    if (video.status !== VideoStatus.DRAFT || !video.upload_id) {
      throw new UploadAlreadyCompletedException();
    }
    return { video, uploadId: video.upload_id };
  }

  private planOf(video: Video): UploadPlan {
    return {
      partSize: VIDEO_UPLOAD.PART_SIZE_BYTES,
      partCount: Math.ceil(video.size_bytes / VIDEO_UPLOAD.PART_SIZE_BYTES),
    };
  }

  private partSizeOf(video: Video, partNumber: number): number {
    const offset = (partNumber - 1) * VIDEO_UPLOAD.PART_SIZE_BYTES;
    return Math.min(VIDEO_UPLOAD.PART_SIZE_BYTES, video.size_bytes - offset);
  }

  private defaultTitle(filename: string): string {
    return parse(filename).name.slice(0, VIDEO_UPLOAD.MAX_TITLE_LENGTH);
  }
}
