import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { generateMp4 } from '../src/test/media';
import { deleteStoragePrefix, putToSignedUrl } from '../src/test/storage';
import type { VideoResponseDto } from '../src/videos/dto/video-response.dto';
import type {
  CreateVideoResponseDto,
  SignUploadPartsResponseDto,
} from '../src/videos/dto/video-upload-response.dto';
import { Video } from '../src/videos/entities/video.entity';
import { WorkerModule } from '../src/worker.module';
import { createE2eApp, type E2eApp } from './helpers/create-e2e-app';

const MIB = 1024 * 1024;

/** API and worker running together against the real infrastructure. */
describe('Videos pipeline (e2e)', () => {
  let e2e: E2eApp;
  let worker: INestApplicationContext;
  let token: string;

  beforeAll(async () => {
    e2e = await createE2eApp();
    worker = await NestFactory.createApplicationContext(WorkerModule, {
      logger: false,
    });
    await cleanAllTables(e2e.dataSource);
    e2e.clearThrottler();
    token = (await e2e.signIn()).token;
  });

  afterAll(async () => {
    const videos = await e2e.dataSource.getRepository(Video).find();
    for (const { id } of videos) await deleteStoragePrefix(`videos/${id}/`);
    await cleanAllTables(e2e.dataSource);
    await worker.close();
    await e2e.app.close();
  });

  const http = () => request(e2e.app.getHttpServer());

  async function upload(file: Buffer): Promise<string> {
    const created = await http()
      .post('/videos')
      .auth(token, { type: 'bearer' })
      .send({
        filename: 'pipeline.mp4',
        content_type: 'video/mp4',
        size_bytes: file.length,
      })
      .expect(201);
    const { video, upload } = created.body as CreateVideoResponseDto;

    const signed = await http()
      .post(`/videos/${video.public_id}/upload/parts`)
      .auth(token, { type: 'bearer' })
      .send({
        part_numbers: Array.from(
          { length: upload.part_count },
          (_, i) => i + 1,
        ),
      })
      .expect(200);
    for (const part of (signed.body as SignUploadPartsResponseDto).parts) {
      const start = (part.part_number - 1) * upload.part_size;
      const res = await putToSignedUrl(
        part.url,
        file.subarray(start, start + part.size_bytes),
      );
      expect(res.status).toBe(200);
    }

    await http()
      .post(`/videos/${video.public_id}/upload/complete`)
      .auth(token, { type: 'bearer' })
      .expect(202);
    return video.public_id;
  }

  async function waitUntilFinished(
    publicId: string,
  ): Promise<VideoResponseDto> {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      e2e.clearThrottler();
      const res = await http()
        .get(`/videos/${publicId}`)
        .auth(token, { type: 'bearer' })
        .expect(200);
      const video = res.body as VideoResponseDto;
      if (!['draft', 'processing'].includes(video.status)) return video;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Video ${publicId} was not processed in time`);
  }

  it('should take a multipart upload to a streamable, downloadable video', async () => {
    // Noise at a fixed high bit rate makes the file larger than one part.
    const file = await generateMp4({
      seconds: 4,
      size: '1280x720',
      videoArgs: ['-vf', 'noise=alls=100:allf=t', '-qp', '1'],
    });
    expect(file.length).toBeGreaterThan(64 * MIB);

    const publicId = await upload(file);
    const video = await waitUntilFinished(publicId);

    expect(video).toMatchObject({
      status: 'ready',
      metadata: { width: 1280, height: 720, video_codec: 'h264' },
    });
    expect(video.duration_seconds).toBeCloseTo(4, 0);

    const stream = await http().get(`/videos/${publicId}/stream`).expect(302);
    const range = await fetch(stream.headers.location, {
      headers: { Range: 'bytes=100-199' },
    });
    expect(range.status).toBe(206);
    expect(Buffer.from(await range.arrayBuffer())).toEqual(
      file.subarray(100, 200),
    );

    const download = await http()
      .get(`/videos/${publicId}/download`)
      .expect(302);
    const downloaded = await fetch(download.headers.location);
    expect(Buffer.from(await downloaded.arrayBuffer()).equals(file)).toBe(true);

    const thumbnail = await http()
      .get(`/videos/${publicId}/thumbnail`)
      .expect(302);
    const image = await fetch(thumbnail.headers.location);
    expect(image.headers.get('content-type')).toBe('image/jpeg');
  }, 60_000);

  it('should end in error, hidden from the public, when the file is not a video', async () => {
    const publicId = await upload(Buffer.from('definitely not a video'));

    const video = await waitUntilFinished(publicId);

    expect(video).toMatchObject({
      status: 'error',
      processing_error: 'INVALID_VIDEO',
    });
    await http().get(`/videos/${publicId}`).expect(404);
  }, 30_000);
});
