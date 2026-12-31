import {
  InvalidUploadPartException,
  ProcessingUnavailableException,
  UploadAlreadyCompletedException,
  UploadExpiredException,
  UploadIncompleteException,
} from '../common/exceptions/domain.exception';
import type { ChannelsService } from '../channels/channels.service';
import type { StorageService } from '../storage/storage.service';
import type { UploadPartRequest } from '../storage/storage.types';
import { Video, VideoStatus } from './entities/video.entity';
import type { VideoProcessingProducer } from './video-processing.producer';
import { VideoUploadsService } from './video-uploads.service';
import { VIDEO_UPLOAD } from './videos.constants';
import type { VideosService } from './videos.service';

const PART = VIDEO_UPLOAD.PART_SIZE_BYTES;

const draftOf = (sizeBytes: number, overrides: Partial<Video> = {}) =>
  ({
    id: 'video-id',
    status: VideoStatus.DRAFT,
    size_bytes: sizeBytes,
    storage_key: 'videos/video-id/original',
    upload_id: 'upload-id',
    ...overrides,
  }) as Video;

describe('VideoUploadsService', () => {
  const videos = {
    createDraft: jest.fn(),
    findOwned: jest.fn(),
    markProcessing: jest.fn(),
  };
  const channels = { findByUserId: jest.fn() };
  const storage = {
    createMultipartUpload: jest.fn(),
    signUploadParts: jest.fn(),
    listUploadedParts: jest.fn(),
    completeMultipartUpload: jest.fn(),
    getObjectSize: jest.fn(),
  };
  const producer = { enqueue: jest.fn() };
  let service: VideoUploadsService;

  beforeEach(() => {
    jest.resetAllMocks();
    videos.createDraft.mockImplementation((draft: Video) =>
      Promise.resolve(draft),
    );
    videos.markProcessing.mockImplementation(
      (_id: string, enqueue: () => Promise<void>) => enqueue(),
    );
    channels.findByUserId.mockResolvedValue({ id: 'channel-id' });
    storage.createMultipartUpload.mockResolvedValue('upload-id');
    storage.completeMultipartUpload.mockResolvedValue(true);
    service = new VideoUploadsService(
      videos as unknown as VideosService,
      channels as unknown as ChannelsService,
      storage as unknown as StorageService,
      producer as unknown as VideoProcessingProducer,
    );
  });

  describe('start', () => {
    const input = {
      filename: 'My holiday.final.mp4',
      contentType: 'video/mp4',
      sizeBytes: 1,
    };

    it.each([
      [1, 1],
      [PART, 1],
      [PART + 1, 2],
      [VIDEO_UPLOAD.MAX_SIZE_BYTES, 160],
    ])('should plan %i bytes as %i parts', async (sizeBytes, partCount) => {
      const { upload } = await service.start('user', { ...input, sizeBytes });

      expect(upload).toEqual({ partSize: PART, partCount });
    });

    it('should default the title to the file name without extension', async () => {
      const { video } = await service.start('user', input);

      expect(video.title).toBe('My holiday.final');
    });

    it('should cut a default title longer than the column', async () => {
      const { video } = await service.start('user', {
        ...input,
        filename: `${'a'.repeat(200)}.mp4`,
      });

      expect(video.title).toHaveLength(VIDEO_UPLOAD.MAX_TITLE_LENGTH);
    });

    it('should not create a draft when the storage fails', async () => {
      storage.createMultipartUpload.mockRejectedValue(new Error('down'));

      await expect(service.start('user', input)).rejects.toThrow('down');
      expect(videos.createDraft).not.toHaveBeenCalled();
    });
  });

  describe('signParts', () => {
    it('should give the last part only the remaining bytes', async () => {
      videos.findOwned.mockResolvedValue(draftOf(PART * 2 + 10));

      await service.signParts('public', 'user', [1, 3]);

      const calls = storage.signUploadParts.mock.calls as [
        string,
        string,
        UploadPartRequest[],
      ][];
      expect(calls[0][2]).toEqual([
        { partNumber: 1, sizeBytes: PART },
        { partNumber: 3, sizeBytes: 10 },
      ]);
    });

    it('should reject a part beyond the end of the file', async () => {
      videos.findOwned.mockResolvedValue(draftOf(PART));

      await expect(service.signParts('public', 'user', [2])).rejects.toThrow(
        InvalidUploadPartException,
      );
    });

    it.each([VideoStatus.PROCESSING, VideoStatus.READY, VideoStatus.ERROR])(
      'should refuse a video that is %s',
      async (status) => {
        videos.findOwned.mockResolvedValue(draftOf(PART, { status }));

        await expect(service.signParts('public', 'user', [1])).rejects.toThrow(
          UploadAlreadyCompletedException,
        );
      },
    );
  });

  describe('getProgress', () => {
    it('should report an upload the storage discarded', async () => {
      videos.findOwned.mockResolvedValue(draftOf(PART));
      storage.listUploadedParts.mockResolvedValue(null);

      await expect(service.getProgress('public', 'user')).rejects.toThrow(
        UploadExpiredException,
      );
    });
  });

  describe('complete', () => {
    const part = (partNumber: number, sizeBytes: number) => ({
      partNumber,
      sizeBytes,
      etag: `etag-${partNumber}`,
    });

    beforeEach(() => {
      videos.findOwned.mockResolvedValue(draftOf(PART + 10));
      storage.listUploadedParts.mockResolvedValue([part(1, PART), part(2, 10)]);
    });

    it('should assemble the object before queueing the video', async () => {
      await service.complete('public', 'user');

      expect(producer.enqueue).toHaveBeenCalledWith('video-id');
      expect(
        storage.completeMultipartUpload.mock.invocationCallOrder[0],
      ).toBeLessThan(producer.enqueue.mock.invocationCallOrder[0]);
    });

    it.each([
      ['a part is missing', [part(1, PART)]],
      ['nothing was uploaded', []],
      ['the sizes do not add up', [part(1, PART), part(2, 9)]],
    ])('should refuse when %s', async (_case, parts) => {
      storage.listUploadedParts.mockResolvedValue(parts);

      await expect(service.complete('public', 'user')).rejects.toThrow(
        UploadIncompleteException,
      );
      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
    });

    it('should continue when an earlier attempt already assembled the object', async () => {
      storage.listUploadedParts.mockResolvedValue(null);
      storage.getObjectSize.mockResolvedValue(PART + 10);

      await service.complete('public', 'user');

      expect(producer.enqueue).toHaveBeenCalledTimes(1);
    });

    it('should continue when a concurrent attempt assembles the object first', async () => {
      storage.completeMultipartUpload.mockResolvedValue(false);
      storage.getObjectSize.mockResolvedValue(PART + 10);

      await service.complete('public', 'user');

      expect(producer.enqueue).toHaveBeenCalledTimes(1);
    });

    it.each([null, 5])(
      'should report expiry when the stored object size is %s',
      async (size) => {
        storage.listUploadedParts.mockResolvedValue(null);
        storage.getObjectSize.mockResolvedValue(size);

        await expect(service.complete('public', 'user')).rejects.toThrow(
          UploadExpiredException,
        );
        expect(producer.enqueue).not.toHaveBeenCalled();
      },
    );

    it('should surface an unavailable queue', async () => {
      producer.enqueue.mockRejectedValue(new ProcessingUnavailableException());

      await expect(service.complete('public', 'user')).rejects.toThrow(
        ProcessingUnavailableException,
      );
    });
  });
});
