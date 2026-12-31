import { Injectable } from '@nestjs/common';
import { VideoNotReadyException } from '../common/exceptions/domain.exception';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from './entities/video.entity';
import { VIDEO_DELIVERY } from './videos.constants';
import { VideosService } from './videos.service';

/** RFC 6266: a plain ASCII name for old clients and the exact one in UTF-8. */
function attachmentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * Issues short-lived storage URLs, so video bytes never cross the API. The
 * content type is fixed by the signature: the storage cannot be made to serve
 * an upload as HTML.
 */
@Injectable()
export class VideoDeliveryService {
  constructor(
    private readonly videosService: VideosService,
    private readonly storageService: StorageService,
  ) {}

  async getStreamUrl(publicId: string, userId?: string): Promise<string> {
    const video = await this.findReady(publicId, userId);
    return this.signUrl(video.storage_key, video.content_type, 'inline');
  }

  async getDownloadUrl(publicId: string, userId?: string): Promise<string> {
    const video = await this.findReady(publicId, userId);
    return this.signUrl(
      video.storage_key,
      video.content_type,
      attachmentDisposition(video.original_filename),
    );
  }

  async getThumbnailUrl(publicId: string, userId?: string): Promise<string> {
    const video = await this.findReady(publicId, userId);
    return this.signUrl(
      video.thumbnail_key!,
      VIDEO_DELIVERY.THUMBNAIL_CONTENT_TYPE,
      'inline',
    );
  }

  private async findReady(publicId: string, userId?: string): Promise<Video> {
    const video = await this.videosService.findReadable(publicId, userId);
    if (video.status !== VideoStatus.READY) throw new VideoNotReadyException();
    return video;
  }

  private signUrl(
    key: string,
    contentType: string,
    contentDisposition: string,
  ): Promise<string> {
    return this.storageService.signGetUrl(key, {
      audience: 'public',
      expiresInSeconds: VIDEO_DELIVERY.URL_TTL_SECONDS,
      contentType,
      contentDisposition,
    });
  }
}
