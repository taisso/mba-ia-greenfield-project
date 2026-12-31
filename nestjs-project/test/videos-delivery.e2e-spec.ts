import request from 'supertest';
import type { Channel } from '../src/channels/entities/channel.entity';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { buildVideo } from '../src/test/factories';
import { deleteStoragePrefix } from '../src/test/storage';
import {
  Video,
  VideoProcessingError,
  VideoStatus,
} from '../src/videos/entities/video.entity';
import { createE2eApp, type E2eApp } from './helpers/create-e2e-app';

const DELIVERY_ROUTES = ['stream', 'download', 'thumbnail'];

describe('Videos delivery (e2e)', () => {
  let e2e: E2eApp;
  let token: string;
  let channel: Channel;

  beforeAll(async () => {
    e2e = await createE2eApp();
  });

  beforeEach(async () => {
    await cleanAllTables(e2e.dataSource);
    e2e.clearThrottler();
    ({ token, channel } = await e2e.signIn());
  });

  afterEach(async () => {
    const videos = await e2e.dataSource.getRepository(Video).find();
    for (const { id } of videos) await deleteStoragePrefix(`videos/${id}/`);
  });

  afterAll(async () => {
    await e2e.app.close();
  });

  const errorOf = (res: request.Response) =>
    (res.body as { error: string }).error;

  const get = (path: string, auth?: string) => {
    const req = request(e2e.app.getHttpServer()).get(path).redirects(0);
    return auth ? req.auth(auth, { type: 'bearer' }) : req;
  };

  async function saveVideo(overrides: Partial<Video> = {}): Promise<Video> {
    const base = buildVideo(channel.id);
    const thumbnailKey = `videos/${base.id}/thumbnail.jpg`;
    const video = await e2e.dataSource.getRepository(Video).save({
      ...base,
      status: VideoStatus.READY,
      original_filename: 'férias.mp4',
      thumbnail_key: thumbnailKey,
      ...overrides,
    } as Video);
    const storage = e2e.app.get(StorageService, { strict: false });
    await storage.putObject(video.storage_key, Buffer.alloc(1000), 'text/html');
    await storage.putObject(thumbnailKey, Buffer.from('jpeg'), 'image/jpeg');
    return video;
  }

  describe('a ready video, without authentication', () => {
    it('should stream by range from the storage', async () => {
      const { public_id } = await saveVideo();

      const redirect = await get(`/videos/${public_id}/stream`).expect(302);
      expect(redirect.headers['cache-control']).toBe('no-store');

      const res = await fetch(redirect.headers.location, {
        headers: { Range: 'bytes=0-99' },
      });
      expect(res.status).toBe(206);
      expect(res.headers.get('content-range')).toBe('bytes 0-99/1000');
      expect((await res.arrayBuffer()).byteLength).toBe(100);
    });

    it('should be served as a video whatever type was stored', async () => {
      const { public_id } = await saveVideo();

      const redirect = await get(`/videos/${public_id}/stream`).expect(302);

      const res = await fetch(redirect.headers.location);
      expect(res.headers.get('content-type')).toBe('video/mp4');
    });

    it('should download as an attachment with the original name', async () => {
      const { public_id } = await saveVideo();

      const redirect = await get(`/videos/${public_id}/download`).expect(302);

      const res = await fetch(redirect.headers.location);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-disposition')).toBe(
        `attachment; filename="f_rias.mp4"; filename*=UTF-8''f%C3%A9rias.mp4`,
      );
    });

    it('should serve the thumbnail', async () => {
      const { public_id } = await saveVideo();

      const redirect = await get(`/videos/${public_id}/thumbnail`).expect(302);

      const res = await fetch(redirect.headers.location);
      expect(res.headers.get('content-type')).toBe('image/jpeg');
      expect(await res.text()).toBe('jpeg');
    });

    it('should return its public data only', async () => {
      const { public_id } = await saveVideo();

      const res = await get(`/videos/${public_id}`).expect(200);

      expect(res.body).toMatchObject({
        public_id,
        status: 'ready',
        channel: { nickname: channel.nickname },
      });
      expect(Object.keys(res.body as object)).not.toEqual(
        expect.arrayContaining(['processing_error']),
      );
      expect(JSON.stringify(res.body)).not.toMatch(/_key|upload_id|user_id/);
    });
  });

  describe.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.ERROR])(
    'a video that is %s',
    (status) => {
      it('should look missing to anonymous and to other users', async () => {
        const { public_id } = await saveVideo({ status });
        const { token: stranger } = await e2e.signIn();

        for (const path of ['', ...DELIVERY_ROUTES.map((r) => `/${r}`)]) {
          for (const auth of [undefined, stranger]) {
            const res = await get(`/videos/${public_id}${path}`, auth);
            expect(res.status).toBe(404);
            expect(errorOf(res)).toBe('VIDEO_NOT_FOUND');
          }
        }
      });

      it('should be visible to its owner, but not playable', async () => {
        const { public_id } = await saveVideo({ status });

        const res = await get(`/videos/${public_id}`, token).expect(200);
        expect(res.body).toMatchObject({ status });

        for (const route of DELIVERY_ROUTES) {
          const denied = await get(`/videos/${public_id}/${route}`, token);
          expect(denied.status).toBe(409);
          expect(errorOf(denied)).toBe('VIDEO_NOT_READY');
        }
      });
    },
  );

  it('should tell the owner why processing failed', async () => {
    const { public_id } = await saveVideo({
      status: VideoStatus.ERROR,
      processing_error: VideoProcessingError.INVALID_VIDEO,
    });

    const res = await get(`/videos/${public_id}`, token).expect(200);

    expect(res.body).toMatchObject({ processing_error: 'INVALID_VIDEO' });
  });

  it('should reject an invalid token instead of treating it as anonymous', async () => {
    const { public_id } = await saveVideo();

    await get(`/videos/${public_id}`, 'invalid').expect(401);
    await get(`/videos/${public_id}/stream`, 'invalid').expect(401);
  });

  it.each(['dQw4w9WgXcQ', 'x', '%00'])(
    'should answer 404 for the unknown id %s',
    async (id) => {
      const res = await get(`/videos/${id}`).expect(404);

      expect(errorOf(res)).toBe('VIDEO_NOT_FOUND');
    },
  );
});
