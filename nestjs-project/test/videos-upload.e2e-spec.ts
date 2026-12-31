import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { cleanAllTables } from '../src/test/create-test-data-source';
import {
  abortUpload,
  deleteStoragePrefix,
  putToSignedUrl,
} from '../src/test/storage';
import type {
  CreateVideoResponseDto,
  SignUploadPartsResponseDto,
} from '../src/videos/dto/video-upload-response.dto';
import type { VideoResponseDto } from '../src/videos/dto/video-response.dto';
import { Video } from '../src/videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from '../src/videos/videos.constants';
import { createE2eApp, type E2eApp } from './helpers/create-e2e-app';

const TEN_GB = 10 * 1024 ** 3;

describe('Videos upload (e2e)', () => {
  let e2e: E2eApp;
  let queue: Queue;
  let token: string;

  beforeAll(async () => {
    e2e = await createE2eApp();
    queue = e2e.app.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  beforeEach(async () => {
    await cleanAllTables(e2e.dataSource);
    await queue.obliterate({ force: true });
    e2e.clearThrottler();
    token = (await e2e.signIn()).token;
  });

  afterEach(async () => {
    const videos = await e2e.dataSource.getRepository(Video).find();
    for (const { id } of videos) await deleteStoragePrefix(`videos/${id}/`);
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await e2e.app.close();
  });

  const http = () => request(e2e.app.getHttpServer());
  const errorOf = (res: request.Response) =>
    (res.body as { error: string }).error;

  const createVideo = (body: object = {}, auth = token) =>
    http()
      .post('/videos')
      .auth(auth, { type: 'bearer' })
      .send({
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        size_bytes: 10,
        ...body,
      });

  async function startUpload(body: object = {}): Promise<string> {
    const res = await createVideo(body).expect(201);
    return (res.body as CreateVideoResponseDto).video.public_id;
  }

  const signParts = (publicId: string, partNumbers: number[], auth = token) =>
    http()
      .post(`/videos/${publicId}/upload/parts`)
      .auth(auth, { type: 'bearer' })
      .send({ part_numbers: partNumbers });

  const progress = (publicId: string, auth = token) =>
    http()
      .get(`/videos/${publicId}/upload/parts`)
      .auth(auth, { type: 'bearer' });

  const complete = (publicId: string, auth = token) =>
    http()
      .post(`/videos/${publicId}/upload/complete`)
      .auth(auth, { type: 'bearer' });

  async function uploadPart(publicId: string): Promise<void> {
    const res = await signParts(publicId, [1]).expect(200);
    const [part] = (res.body as SignUploadPartsResponseDto).parts;
    await putToSignedUrl(part.url, Buffer.alloc(part.size_bytes));
  }

  describe('POST /videos', () => {
    it('should register a 10GB video as a draft', async () => {
      const res = await createVideo({ size_bytes: TEN_GB }).expect(201);

      const { video, upload } = res.body as CreateVideoResponseDto;
      expect(upload).toEqual({ part_size: 64 * 1024 ** 2, part_count: 160 });
      expect(video).toMatchObject({
        title: 'clip',
        status: 'draft',
        size_bytes: TEN_GB,
      });
      expect(video.public_id).toMatch(/^[\w-]{11}$/);
      const saved = await e2e.dataSource
        .getRepository(Video)
        .findOneByOrFail({ public_id: video.public_id });
      expect(saved.status).toBe('draft');
    });

    it('should not expose internal identifiers', async () => {
      const res = await createVideo().expect(201);

      expect(JSON.stringify(res.body)).not.toMatch(
        /storage_key|upload_id|channel_id|"id"/,
      );
    });

    it.each([
      ['a file over 10GB', { size_bytes: TEN_GB + 1 }],
      ['an unsupported format', { content_type: 'text/html' }],
      ['an empty file', { size_bytes: 0 }],
      ['control characters in the name', { filename: 'a\u0000.mp4' }],
      ['an unknown field', { status: 'ready' }],
    ])('should reject %s', async (_case, body) => {
      const res = await createVideo(body).expect(400);

      expect(errorOf(res)).toBe('VALIDATION_ERROR');
    });

    it('should require authentication', async () => {
      await http().post('/videos').send({}).expect(401);
    });
  });

  describe('POST /videos/:publicId/upload/parts', () => {
    it('should return URLs that point to the storage', async () => {
      const publicId = await startUpload({ size_bytes: TEN_GB });

      const res = await signParts(
        publicId,
        Array.from({ length: 100 }, (_, i) => i + 61),
      ).expect(200);

      const { parts, expires_in } = res.body as SignUploadPartsResponseDto;
      expect(parts).toHaveLength(100);
      expect(expires_in).toBe(3600);
      expect(new URL(parts[0].url).host).toBe(
        new URL(process.env.S3_PUBLIC_ENDPOINT!).host,
      );
    });

    it('should reject a part number beyond the file', async () => {
      const publicId = await startUpload();

      const res = await signParts(publicId, [2]).expect(400);

      expect(errorOf(res)).toBe('INVALID_UPLOAD_PART');
    });

    it.each([
      ['an empty list', []],
      ['repeated numbers', [1, 1]],
      ['more than 100 parts', Array.from({ length: 101 }, (_, i) => i + 1)],
    ])('should reject %s', async (_case, partNumbers) => {
      const publicId = await startUpload();

      const res = await signParts(publicId, partNumbers).expect(400);

      expect(errorOf(res)).toBe('VALIDATION_ERROR');
    });
  });

  describe('GET /videos/:publicId/upload/parts', () => {
    it('should list only the stored parts', async () => {
      const publicId = await startUpload();

      const before = await progress(publicId).expect(200);
      expect(before.body).toMatchObject({ part_count: 1, uploaded_parts: [] });

      await uploadPart(publicId);

      const after = await progress(publicId).expect(200);
      expect(after.body).toMatchObject({
        uploaded_parts: [{ part_number: 1, size_bytes: 10 }],
      });
    });
  });

  describe('POST /videos/:publicId/upload/complete', () => {
    it('should queue the video for processing', async () => {
      const publicId = await startUpload();
      await uploadPart(publicId);

      const res = await complete(publicId).expect(202);

      expect((res.body as VideoResponseDto).status).toBe('processing');
      const { id } = await e2e.dataSource
        .getRepository(Video)
        .findOneByOrFail({ public_id: publicId });
      const jobs = await queue.getJobs(['waiting']);
      expect(jobs.map((job) => job.data as object)).toEqual([{ videoId: id }]);
    });

    it('should refuse while parts are missing', async () => {
      const res = await complete(await startUpload()).expect(409);

      expect(errorOf(res)).toBe('UPLOAD_INCOMPLETE');
    });

    it('should refuse every upload operation once completed', async () => {
      const publicId = await startUpload();
      await uploadPart(publicId);
      await complete(publicId).expect(202);

      for (const call of [
        () => complete(publicId),
        () => progress(publicId),
        () => signParts(publicId, [1]),
      ]) {
        expect(errorOf(await call().expect(409))).toBe(
          'UPLOAD_ALREADY_COMPLETED',
        );
      }
    });

    it('should answer 503 while the queue is down and work afterwards', async () => {
      const publicId = await startUpload();
      await uploadPart(publicId);
      jest.spyOn(queue, 'add').mockRejectedValueOnce(new Error('down'));

      const res = await complete(publicId).expect(503);

      expect(errorOf(res)).toBe('PROCESSING_UNAVAILABLE');
      await complete(publicId).expect(202);
    });

    it('should answer 410 when the storage discarded the upload', async () => {
      const publicId = await startUpload();
      const video = await e2e.dataSource.getRepository(Video).findOneOrFail({
        where: { public_id: publicId },
        select: ['storage_key', 'upload_id'],
      });
      await abortUpload(video.storage_key, video.upload_id!);

      expect(errorOf(await complete(publicId).expect(410))).toBe(
        'UPLOAD_EXPIRED',
      );
      expect(errorOf(await progress(publicId).expect(410))).toBe(
        'UPLOAD_EXPIRED',
      );
    });
  });

  it("should hide another user's upload", async () => {
    const publicId = await startUpload();
    const { token: stranger } = await e2e.signIn();

    for (const call of [
      () => signParts(publicId, [1], stranger),
      () => progress(publicId, stranger),
      () => complete(publicId, stranger),
    ]) {
      expect(errorOf(await call().expect(404))).toBe('VIDEO_NOT_FOUND');
    }
  });

  it('should have its own rate limit, above the global one', async () => {
    const publicId = await startUpload();

    for (let i = 0; i < 15; i++) await progress(publicId).expect(200);
  });
});
