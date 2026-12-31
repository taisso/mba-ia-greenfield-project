import { randomUUID } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { buildVideo, createChannelWithUser } from '../../test/factories';
import { User } from '../../users/entities/user.entity';
import { Video, VideoStatus } from './video.entity';

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videos: Repository<Video>;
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
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    channel = await createChannelWithUser(dataSource);
  });

  it('should default to draft with every processing field empty', async () => {
    const { id } = await videos.save(buildVideo(channel.id));

    const found = await videos.findOneByOrFail({ id });

    expect(found).toMatchObject({
      status: VideoStatus.DRAFT,
      thumbnail_key: null,
      duration_seconds: null,
      metadata: null,
      processing_error: null,
    });
  });

  it('should enforce a unique public_id', async () => {
    const { public_id } = await videos.save(buildVideo(channel.id));

    await expect(
      videos.save(buildVideo(channel.id, { public_id })),
    ).rejects.toThrow(/unique/i);
  });

  it('should require an existing channel', async () => {
    await expect(videos.save(buildVideo(randomUUID()))).rejects.toThrow(
      /foreign key/i,
    );
  });

  it('should reject a status outside the lifecycle', async () => {
    await expect(
      videos.save(
        buildVideo(channel.id, { status: 'published' as VideoStatus }),
      ),
    ).rejects.toThrow(/enum/i);
  });

  it('should read a 10GB size back as a number', async () => {
    const tenGb = 10 * 1024 ** 3;
    const { id } = await videos.save(
      buildVideo(channel.id, { size_bytes: tenGb }),
    );

    expect((await videos.findOneByOrFail({ id })).size_bytes).toBe(tenGb);
  });

  it('should hide upload_id from default queries', async () => {
    const { id } = await videos.save(
      buildVideo(channel.id, { upload_id: 'secret-upload' }),
    );

    expect((await videos.findOneByOrFail({ id })).upload_id).toBeUndefined();
  });

  it('should load its channel, and the channel its videos', async () => {
    const { id } = await videos.save(buildVideo(channel.id));

    const video = await videos.findOneOrFail({
      where: { id },
      relations: ['channel'],
    });
    const owner = await dataSource.getRepository(Channel).findOneOrFail({
      where: { id: channel.id },
      relations: ['videos'],
    });

    expect(video.channel.nickname).toBe(channel.nickname);
    expect(owner.videos.map((v) => v.id)).toEqual([id]);
  });
});
