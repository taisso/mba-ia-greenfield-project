import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';
import { generateAudioOnlyMp4, generateWebm, generateMp4 } from '../test/media';
import { deleteStoragePrefix } from '../test/storage';
import { FfmpegService, InvalidVideoFileError } from './ffmpeg.service';

describe('FfmpegService (integration)', () => {
  const prefix = `test/${randomUUID()}`;
  const ffmpeg = new FfmpegService();
  let storage: StorageService;
  let fileCount = 0;

  beforeAll(() => {
    storage = new StorageService(storageConfig());
  });

  afterAll(async () => {
    await deleteStoragePrefix(prefix);
    storage.onModuleDestroy();
  });

  async function store(content: Buffer | string): Promise<string> {
    const key = `${prefix}/${++fileCount}.mp4`;
    await storage.putObject(key, Buffer.from(content), 'video/mp4');
    return storage.signGetUrl(key, {
      audience: 'internal',
      expiresInSeconds: 60,
    });
  }

  describe('probe', () => {
    it('should read duration and metadata of an MP4 from a URL', async () => {
      const url = await store(await generateMp4({ seconds: 2 }));

      const { durationSeconds, metadata } = await ffmpeg.probe(url);

      expect(durationSeconds).toBeCloseTo(2, 0);
      expect(metadata).toMatchObject({
        width: 640,
        height: 360,
        video_codec: 'h264',
        audio_codec: 'aac',
        frame_rate: 30,
      });
      expect(metadata.container).toContain('mp4');
      expect(metadata.bit_rate).toBeGreaterThan(0);
    });

    it('should accept a WebM without audio', async () => {
      const url = await store(await generateWebm());

      const { metadata } = await ffmpeg.probe(url);

      expect(metadata).toMatchObject({ video_codec: 'vp8', audio_codec: null });
      expect(metadata.container).toContain('webm');
    });

    it.each([
      ['a text file', () => Promise.resolve(Buffer.from('not a video'))],
      ['an audio-only file', () => generateAudioOnlyMp4()],
      ['a truncated file', async () => (await generateMp4()).subarray(0, 300)],
    ])('should report %s as an invalid video', async (_case, content) => {
      const url = await store(await content());

      await expect(ffmpeg.probe(url)).rejects.toThrow(InvalidVideoFileError);
    });

    it('should treat a missing object as a transient failure', async () => {
      const url = await storage.signGetUrl(`${prefix}/missing`, {
        audience: 'internal',
        expiresInSeconds: 60,
      });

      const error = await ffmpeg.probe(url).catch((err: unknown) => err);

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(InvalidVideoFileError);
    });
  });

  describe('with a playlist disguised as a video', () => {
    let server: Server;
    let requests: string[];
    let url: string;

    beforeAll(async () => {
      requests = [];
      server = createServer((req, res) => {
        requests.push(req.url ?? '');
        res.end();
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      const { port } = server.address() as AddressInfo;
      url = await store(
        [
          '#EXTM3U',
          '#EXT-X-VERSION:3',
          '#EXT-X-TARGETDURATION:2',
          '#EXTINF:2.0,',
          `http://127.0.0.1:${port}/internal.ts`,
          '#EXT-X-ENDLIST',
        ].join('\n'),
      );
    });

    afterAll(() => {
      server.close();
    });

    it('should refuse it without requesting the addresses inside', async () => {
      await expect(ffmpeg.probe(url)).rejects.toThrow(InvalidVideoFileError);
      await expect(ffmpeg.captureFrame(url, 0)).rejects.toThrow(
        InvalidVideoFileError,
      );

      expect(requests).toEqual([]);
    });
  });

  describe('captureFrame', () => {
    /** Reads the size from the JPEG start-of-frame marker. */
    function jpegSize(jpeg: Buffer): { width: number; height: number } {
      const marker = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
      return {
        height: jpeg.readUInt16BE(marker + 5),
        width: jpeg.readUInt16BE(marker + 7),
      };
    }

    it('should limit the width to 1280px and keep the proportion', async () => {
      const url = await store(await generateMp4({ size: '1920x1080' }));

      const frame = await ffmpeg.captureFrame(url, 1);

      expect(jpegSize(frame)).toEqual({ width: 1280, height: 720 });
    });

    it('should not enlarge a smaller video', async () => {
      const url = await store(await generateMp4());

      const frame = await ffmpeg.captureFrame(url, 0);

      expect(jpegSize(frame)).toEqual({ width: 640, height: 360 });
    });

    it('should fall back to the first frame past the end of the picture', async () => {
      const url = await store(await generateMp4({ seconds: 1 }));

      const frame = await ffmpeg.captureFrame(url, 30);

      expect(frame.length).toBeGreaterThan(0);
    });
  });
});
