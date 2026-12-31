import { VideoNotReadyException } from '../common/exceptions/domain.exception';
import type { StorageService } from '../storage/storage.service';
import type { SignGetUrlOptions } from '../storage/storage.types';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoDeliveryService } from './video-delivery.service';
import type { VideosService } from './videos.service';

const ready = (overrides: Partial<Video> = {}) =>
  ({
    status: VideoStatus.READY,
    storage_key: 'videos/id/original',
    thumbnail_key: 'videos/id/thumbnail.jpg',
    content_type: 'video/webm',
    original_filename: 'clip.webm',
    ...overrides,
  }) as Video;

describe('VideoDeliveryService', () => {
  const videos = { findReadable: jest.fn() };
  const storage = { signGetUrl: jest.fn() };
  let service: VideoDeliveryService;

  beforeEach(() => {
    jest.resetAllMocks();
    storage.signGetUrl.mockResolvedValue('https://signed');
    videos.findReadable.mockResolvedValue(ready());
    service = new VideoDeliveryService(
      videos as unknown as VideosService,
      storage as unknown as StorageService,
    );
  });

  const signedWith = () =>
    (storage.signGetUrl.mock.calls as [string, SignGetUrlOptions][])[0];

  it('should sign streaming with the type of the video, for display', async () => {
    await service.getStreamUrl('public');

    const [key, options] = signedWith();
    expect(key).toBe('videos/id/original');
    expect(options).toMatchObject({
      audience: 'public',
      contentType: 'video/webm',
      contentDisposition: 'inline',
    });
  });

  it('should sign the thumbnail as a JPEG', async () => {
    await service.getThumbnailUrl('public');

    const [key, options] = signedWith();
    expect(key).toBe('videos/id/thumbnail.jpg');
    expect(options.contentType).toBe('image/jpeg');
  });

  it.each([
    [
      'férias "2026".mp4',
      `attachment; filename="f_rias _2026_.mp4"; filename*=UTF-8''f%C3%A9rias%20%222026%22.mp4`,
    ],
    [
      "it's (1)*.mp4",
      `attachment; filename="it's (1)*.mp4"; filename*=UTF-8''it%27s%20%281%29%2A.mp4`,
    ],
    [
      'a"; filename="evil.html',
      `attachment; filename="a_; filename=_evil.html"; filename*=UTF-8''a%22%3B%20filename%3D%22evil.html`,
    ],
  ])('should download %s under a safe header', async (filename, expected) => {
    videos.findReadable.mockResolvedValue(
      ready({ original_filename: filename }),
    );

    await service.getDownloadUrl('public');

    expect(signedWith()[1].contentDisposition).toBe(expected);
  });

  it.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.ERROR])(
    'should not sign anything for a video that is %s',
    async (status) => {
      videos.findReadable.mockResolvedValue(ready({ status }));

      await expect(service.getStreamUrl('public', 'owner')).rejects.toThrow(
        VideoNotReadyException,
      );
      await expect(service.getDownloadUrl('public', 'owner')).rejects.toThrow(
        VideoNotReadyException,
      );
      await expect(service.getThumbnailUrl('public', 'owner')).rejects.toThrow(
        VideoNotReadyException,
      );
      expect(storage.signGetUrl).not.toHaveBeenCalled();
    },
  );
});
