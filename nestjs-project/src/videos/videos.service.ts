import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { isPgUniqueViolationOnColumn } from '../common/database/pg-error.util';
import {
  UploadAlreadyCompletedException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import {
  Video,
  VideoProcessingError,
  VideoStatus,
  type VideoMetadata,
} from './entities/video.entity';
import { generatePublicId, isPublicId } from './public-id.util';

const PUBLIC_ID_COLUMN = 'public_id';
const MAX_PUBLIC_ID_ATTEMPTS = 5;

export type NewDraft = Pick<
  Video,
  | 'id'
  | 'channel_id'
  | 'title'
  | 'original_filename'
  | 'content_type'
  | 'size_bytes'
  | 'storage_key'
> & { upload_id: string };

export interface ProcessingResult {
  thumbnail_key: string;
  duration_seconds: number;
  metadata: VideoMetadata;
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly dataSource: DataSource,
  ) {}

  async createDraft(draft: NewDraft): Promise<Video> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.videoRepository.insert({
          ...draft,
          public_id: generatePublicId(),
          status: VideoStatus.DRAFT,
        });
        break;
      } catch (err) {
        const collided = isPgUniqueViolationOnColumn(err, PUBLIC_ID_COLUMN);
        if (!collided || attempt >= MAX_PUBLIC_ID_ATTEMPTS) throw err;
      }
    }

    return this.videoRepository.findOneOrFail({
      where: { id: draft.id },
      relations: ['channel'],
    });
  }

  /** The owner's video, including its `upload_id`. Anyone else gets "not found". */
  async findOwned(publicId: string, userId: string): Promise<Video> {
    if (!isPublicId(publicId)) throw new VideoNotFoundException();
    const video = await this.videoRepository
      .createQueryBuilder('video')
      .addSelect('video.upload_id')
      .innerJoinAndSelect('video.channel', 'channel')
      .where('video.public_id = :publicId', { publicId })
      .andWhere('channel.user_id = :userId', { userId })
      .getOne();

    if (!video) throw new VideoNotFoundException();
    return video;
  }

  /** Ready videos are public; any other status is visible only to the owner. */
  async findReadable(publicId: string, userId?: string): Promise<Video> {
    if (!isPublicId(publicId)) throw new VideoNotFoundException();
    const video = await this.videoRepository.findOne({
      where: { public_id: publicId },
      relations: ['channel'],
    });

    if (!video) throw new VideoNotFoundException();
    if (video.status !== VideoStatus.READY && !this.isOwner(video, userId)) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  isOwner(video: Video, userId?: string): boolean {
    return userId !== undefined && video.channel.user_id === userId;
  }

  /**
   * Moves a draft to `processing` only if `enqueue` succeeds: a failure rolls
   * the status back, so the caller can safely try again.
   */
  async markProcessing(
    id: string,
    enqueue: () => Promise<void>,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const { affected } = await manager.update(
        Video,
        { id, status: VideoStatus.DRAFT },
        { status: VideoStatus.PROCESSING, upload_id: null },
      );
      if (!affected) throw new UploadAlreadyCompletedException();
      await enqueue();
    });
  }

  /**
   * The job is published before `markProcessing` commits. The row lock makes a
   * fast worker wait for that commit instead of reading a stale draft.
   */
  async findForProcessing(id: string): Promise<Video | null> {
    return this.dataSource.transaction((manager) =>
      manager.findOne(Video, {
        where: { id },
        lock: { mode: 'pessimistic_read' },
      }),
    );
  }

  /** Returns `false` when the video is no longer being processed. */
  async markReady(id: string, result: ProcessingResult): Promise<boolean> {
    return this.finishProcessing(id, { status: VideoStatus.READY, ...result });
  }

  /** Returns `false` when the video is no longer being processed. */
  async markError(id: string, reason: VideoProcessingError): Promise<boolean> {
    return this.finishProcessing(id, {
      status: VideoStatus.ERROR,
      processing_error: reason,
    });
  }

  private async finishProcessing(
    id: string,
    changes: Partial<
      ProcessingResult & Pick<Video, 'status' | 'processing_error'>
    >,
  ): Promise<boolean> {
    const { affected } = await this.videoRepository.update(
      { id, status: VideoStatus.PROCESSING },
      changes,
    );
    return Boolean(affected);
  }
}
