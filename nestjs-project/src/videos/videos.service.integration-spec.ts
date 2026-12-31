import { randomUUID } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import {
  UploadAlreadyCompletedException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { buildVideo, createChannelWithUser } from '../test/factories';
import { User } from '../users/entities/user.entity';
import {
  Video,
  VideoProcessingError,
  VideoStatus,
} from './entities/video.entity';
import { VideosService, type ProcessingResult } from './videos.service';

const result: ProcessingResult = {
  thumbnail_key: 'videos/x/thumbnail.jpg',
  duration_seconds: 12.5,
  metadata: {
    width: 1920,
    height: 1080,
    video_codec: 'h264',
    audio_codec: null,
    container: 'mov',
    bit_rate: 1000,
    frame_rate: 30,
  },
};

describe('VideosService (integration)', () => {
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let service: VideosService;
  let channel: Channel;

  beforeAll(async () => {
    dataSource = createTestDataSource([
      User,
      Channel,
      Video,
      RefreshToken,
      VerificationToken,
    ]);
    await dataSource.initialize();
    videos = dataSource.getRepository(Video);
    service = new VideosService(videos, dataSource);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    channel = await createChannelWithUser(dataSource);
  });

  const saveVideo = (overrides: Partial<Video> = {}) =>
    videos.save(buildVideo(channel.id, overrides));
  const statusOf = async (id: string) =>
    (await videos.findOneByOrFail({ id })).status;

  describe('createDraft', () => {
    it('should persist a draft with a generated public id and its channel', async () => {
      const id = randomUUID();

      const video = await service.createDraft({
        id,
        channel_id: channel.id,
        title: 'Holiday',
        original_filename: 'holiday.mov',
        content_type: 'video/quicktime',
        size_bytes: 10,
        storage_key: `videos/${id}/original`,
        upload_id: 'upload',
      });

      expect(video.public_id).toHaveLength(11);
      expect(video.status).toBe(VideoStatus.DRAFT);
      expect(video.channel.id).toBe(channel.id);
    });
  });

  describe('findOwned', () => {
    it('should return the video with its upload id to the owner', async () => {
      const { public_id } = await saveVideo({ upload_id: 'upload' });

      const found = await service.findOwned(public_id, channel.user_id);

      expect(found.upload_id).toBe('upload');
    });

    it('should look missing to another user', async () => {
      const { public_id } = await saveVideo();
      const other = await createChannelWithUser(dataSource);

      await expect(service.findOwned(public_id, other.user_id)).rejects.toThrow(
        VideoNotFoundException,
      );
    });
  });

  describe('markProcessing', () => {
    it('should move a draft to processing and drop the upload id', async () => {
      const { id, public_id } = await saveVideo({ upload_id: 'upload' });

      await service.markProcessing(id, () => Promise.resolve());

      const found = await service.findOwned(public_id, channel.user_id);
      expect(found.status).toBe(VideoStatus.PROCESSING);
      expect(found.upload_id).toBeNull();
    });

    it('should keep the draft when enqueueing fails', async () => {
      const { id } = await saveVideo();

      await expect(
        service.markProcessing(id, () => Promise.reject(new Error('down'))),
      ).rejects.toThrow('down');

      expect(await statusOf(id)).toBe(VideoStatus.DRAFT);
    });

    it('should enqueue only once when completed concurrently', async () => {
      const { id } = await saveVideo();
      const enqueue = jest.fn().mockResolvedValue(undefined);

      const outcomes = await Promise.allSettled([
        service.markProcessing(id, enqueue),
        service.markProcessing(id, enqueue),
      ]);

      expect(enqueue).toHaveBeenCalledTimes(1);
      const rejected = outcomes.filter((o) => o.status === 'rejected');
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(
        UploadAlreadyCompletedException,
      );
    });
  });

  describe('findForProcessing', () => {
    it('should wait for the completing transaction and see processing', async () => {
      const { id } = await saveVideo();
      let seenByWorker: Promise<Video | null> | undefined;

      await service.markProcessing(id, async () => {
        seenByWorker = service.findForProcessing(id);
        await new Promise((resolve) => setTimeout(resolve, 100));
      });

      expect((await seenByWorker)?.status).toBe(VideoStatus.PROCESSING);
    });
  });

  describe('finishing', () => {
    it('should store the result when processing succeeds', async () => {
      const { id } = await saveVideo({ status: VideoStatus.PROCESSING });

      expect(await service.markReady(id, result)).toBe(true);

      expect(await videos.findOneByOrFail({ id })).toMatchObject({
        status: VideoStatus.READY,
        ...result,
      });
    });

    it('should store the reason when processing fails', async () => {
      const { id } = await saveVideo({ status: VideoStatus.PROCESSING });

      expect(
        await service.markError(id, VideoProcessingError.INVALID_VIDEO),
      ).toBe(true);

      expect(await videos.findOneByOrFail({ id })).toMatchObject({
        status: VideoStatus.ERROR,
        processing_error: VideoProcessingError.INVALID_VIDEO,
      });
    });

    it.each([VideoStatus.DRAFT, VideoStatus.READY, VideoStatus.ERROR])(
      'should not touch a video that is %s',
      async (status) => {
        const { id } = await saveVideo({ status });

        expect(await service.markReady(id, result)).toBe(false);
        expect(
          await service.markError(id, VideoProcessingError.PROCESSING_FAILED),
        ).toBe(false);

        expect(await statusOf(id)).toBe(status);
      },
    );
  });
});
