import { randomUUID } from 'node:crypto';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { deleteStoragePrefix, putToSignedUrl } from '../test/storage';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

// Smallest part S3 accepts for every part but the last.
const MIN_PART_SIZE = 5 * 1024 * 1024;

describe('StorageService (integration)', () => {
  const prefix = `test/${randomUUID()}`;
  let module: TestingModule;
  let storage: StorageService;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    storage = module.get(StorageService);
  });

  afterAll(async () => {
    await deleteStoragePrefix(prefix);
    await module.close();
  });

  it('should assemble an object from presigned parts sent out of order', async () => {
    const key = `${prefix}/multipart`;
    const first = Buffer.alloc(MIN_PART_SIZE, 'a');
    const last = Buffer.from('the end');
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const [one, two] = await storage.signUploadParts(
      key,
      uploadId,
      [
        { partNumber: 1, sizeBytes: first.length },
        { partNumber: 2, sizeBytes: last.length },
      ],
      60,
    );

    expect((await putToSignedUrl(two.url, last)).status).toBe(200);
    expect(await storage.listUploadedParts(key, uploadId)).toEqual([
      expect.objectContaining({ partNumber: 2, sizeBytes: last.length }),
    ]);
    expect((await putToSignedUrl(one.url, first)).status).toBe(200);

    const parts = await storage.listUploadedParts(key, uploadId);
    const complete = () =>
      storage.completeMultipartUpload(key, uploadId, parts!.reverse());

    expect(await complete()).toBe(true);
    expect(await complete()).toBe(false);

    expect(await storage.getObjectSize(key)).toBe(first.length + last.length);
    expect(await storage.listUploadedParts(key, uploadId)).toBeNull();
  });

  it('should refuse a part whose size differs from the signed one', async () => {
    const key = `${prefix}/wrong-size`;
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const [part] = await storage.signUploadParts(
      key,
      uploadId,
      [{ partNumber: 1, sizeBytes: 100 }],
      60,
    );

    expect((await putToSignedUrl(part.url, Buffer.alloc(99))).status).toBe(403);
    expect((await putToSignedUrl(part.url, Buffer.alloc(101))).status).toBe(
      403,
    );
    expect((await putToSignedUrl(part.url, Buffer.alloc(100))).status).toBe(
      200,
    );
  });

  it('should serve ranges with the content type and disposition fixed by the signature', async () => {
    const key = `${prefix}/range`;
    await storage.putObject(key, Buffer.alloc(1000, 'x'), 'text/html');
    const url = await storage.signGetUrl(key, {
      audience: 'public',
      expiresInSeconds: 60,
      contentType: 'video/mp4',
      contentDisposition: 'attachment; filename="clip.mp4"',
    });

    const res = await fetch(url, { headers: { Range: 'bytes=0-99' } });

    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 0-99/1000');
    expect(res.headers.get('content-type')).toBe('video/mp4');
    expect(res.headers.get('content-disposition')).toContain('clip.mp4');
    expect((await res.arrayBuffer()).byteLength).toBe(100);
  });

  it('should keep objects unreadable without a signature', async () => {
    const key = `${prefix}/private`;
    await storage.putObject(key, Buffer.from('secret'), 'text/plain');
    const config = module.get<ConfigType<typeof storageConfig>>(
      storageConfig.KEY,
    );

    const res = await fetch(`${config.endpoint}/${config.bucket}/${key}`);

    expect(res.status).toBe(403);
  });

  it('should return null for the size of a missing object', async () => {
    expect(await storage.getObjectSize(`${prefix}/missing`)).toBeNull();
  });

  it('should sign client URLs with the public host and internal URLs with the internal one', async () => {
    const config = module.get<ConfigType<typeof storageConfig>>(
      storageConfig.KEY,
    );
    const service = new StorageService({
      ...config,
      publicEndpoint: 'https://cdn.example.com',
    });
    const options = { expiresInSeconds: 60 };

    const publicUrl = await service.signGetUrl('k', {
      ...options,
      audience: 'public',
    });
    const internalUrl = await service.signGetUrl('k', {
      ...options,
      audience: 'internal',
    });
    const [part] = await service.signUploadParts(
      'k',
      'upload',
      [{ partNumber: 1, sizeBytes: 1 }],
      60,
    );
    service.onModuleDestroy();

    expect(new URL(publicUrl).host).toBe('cdn.example.com');
    expect(new URL(part.url).host).toBe('cdn.example.com');
    expect(new URL(internalUrl).host).toBe(new URL(config.endpoint).host);
  });
});
