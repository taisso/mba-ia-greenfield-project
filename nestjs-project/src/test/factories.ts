import { randomBytes, randomUUID } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';

export async function createChannelWithUser(
  dataSource: DataSource,
): Promise<Channel> {
  const handle = `user_${randomBytes(4).toString('hex')}`;
  const user = await dataSource.getRepository(User).save({
    email: `${handle}@example.com`,
    password: 'hashed',
    is_confirmed: true,
  });
  return dataSource
    .getRepository(Channel)
    .save({ name: handle, nickname: handle, user_id: user.id });
}

export function buildVideo(
  channelId: string,
  overrides: Partial<Video> = {},
): Partial<Video> {
  const id = randomUUID();
  return {
    id,
    public_id: randomBytes(8).toString('base64url'),
    channel_id: channelId,
    title: 'My video',
    original_filename: 'my-video.mp4',
    content_type: 'video/mp4',
    size_bytes: 1024,
    storage_key: `videos/${id}/original`,
    ...overrides,
  };
}
