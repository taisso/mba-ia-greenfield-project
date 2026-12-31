import { getRepositoryToken } from '@nestjs/typeorm';
import { Test } from '@nestjs/testing';
import { DataSource, QueryFailedError } from 'typeorm';
import { VideoNotFoundException } from '../common/exceptions/domain.exception';
import { Video, VideoStatus } from './entities/video.entity';
import { VideosService, type NewDraft } from './videos.service';

const OWNER = 'owner-id';
const PUBLIC_ID = 'dQw4w9WgXcQ';

const uniqueViolation = (column: string) =>
  Object.assign(new QueryFailedError('INSERT', [], new Error()), {
    code: '23505',
    detail: `Key (${column})=(abc) already exists.`,
  });

const draft: NewDraft = {
  id: 'video-id',
  channel_id: 'channel-id',
  title: 'Title',
  original_filename: 'a.mp4',
  content_type: 'video/mp4',
  size_bytes: 1,
  storage_key: 'videos/video-id/original',
  upload_id: 'upload-id',
};

describe('VideosService', () => {
  let service: VideosService;
  let repository: Record<'insert' | 'findOne' | 'findOneOrFail', jest.Mock>;

  beforeEach(async () => {
    repository = {
      insert: jest.fn(),
      findOne: jest.fn(),
      findOneOrFail: jest.fn().mockResolvedValue({ id: draft.id }),
    };
    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: DataSource, useValue: {} },
      ],
    }).compile();
    service = module.get(VideosService);
  });

  describe('createDraft', () => {
    it('should try again with another public id after a collision', async () => {
      repository.insert
        .mockRejectedValueOnce(uniqueViolation('public_id'))
        .mockResolvedValueOnce({});

      await service.createDraft(draft);

      const calls = repository.insert.mock.calls as [Partial<Video>][];
      expect(calls).toHaveLength(2);
      expect(calls[0][0].public_id).not.toBe(calls[1][0].public_id);
    });

    it('should give up after repeated collisions', async () => {
      repository.insert.mockRejectedValue(uniqueViolation('public_id'));

      await expect(service.createDraft(draft)).rejects.toThrow(
        QueryFailedError,
      );
      expect(repository.insert).toHaveBeenCalledTimes(5);
    });

    it('should not retry other errors', async () => {
      repository.insert.mockRejectedValue(uniqueViolation('id'));

      await expect(service.createDraft(draft)).rejects.toThrow(
        QueryFailedError,
      );
      expect(repository.insert).toHaveBeenCalledTimes(1);
    });
  });

  describe('findReadable', () => {
    const video = (status: VideoStatus) => ({
      status,
      channel: { user_id: OWNER },
    });

    it.each([undefined, 'someone-else', OWNER])(
      'should return a ready video to reader %s',
      async (reader) => {
        repository.findOne.mockResolvedValue(video(VideoStatus.READY));

        await expect(
          service.findReadable(PUBLIC_ID, reader),
        ).resolves.toBeDefined();
      },
    );

    describe.each([
      VideoStatus.DRAFT,
      VideoStatus.PROCESSING,
      VideoStatus.ERROR,
    ])('when the video is %s', (status) => {
      beforeEach(() => {
        repository.findOne.mockResolvedValue(video(status));
      });

      it('should return it to the owner', async () => {
        await expect(
          service.findReadable(PUBLIC_ID, OWNER),
        ).resolves.toBeDefined();
      });

      it.each([undefined, 'someone-else'])(
        'should look missing to reader %s',
        async (reader) => {
          await expect(service.findReadable(PUBLIC_ID, reader)).rejects.toThrow(
            VideoNotFoundException,
          );
        },
      );
    });

    it('should not query the database for a malformed id', async () => {
      await expect(service.findReadable('a\u0000b')).rejects.toThrow(
        VideoNotFoundException,
      );
      expect(repository.findOne).not.toHaveBeenCalled();
    });

    it('should throw when the video does not exist', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(service.findReadable(PUBLIC_ID)).rejects.toThrow(
        VideoNotFoundException,
      );
    });
  });
});
