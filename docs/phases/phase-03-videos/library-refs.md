---
libs:
  "@nestjs/bullmq":
    version: "^11.0.5"
    context7_id: "/nestjs/docs.nestjs.com/11.0.0"
    fetched_at: "2026-12-31"
  "bullmq":
    version: "^6.9.13"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-31"
  "ioredis":
    version: "^5.11.1"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-31"
  "@aws-sdk/client-s3":
    version: "^3.1200.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-31"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1200.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-31"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2027-01-01T11:29:13-03:00"
---

# Library References — phase-03-videos

Context7 excerpts for the libraries decided in this phase. Versions checked on npm on 2026-12-31 against `@nestjs/core@11.1.16` and Node 25 (the versions installed in `nestjs-project/`).

---

### @nestjs/bullmq

**Decided in:** `phase-03-videos/TD-01`. Peer range of 11.0.5: `@nestjs/core ^10 || ^11`, `bullmq ^3 || ^4 || ^5 || ^6`. The 12.x line targets NestJS 12 and is not used.

```typescript
BullModule.forRootAsync({
  imports: [ConfigModule],
  useFactory: async (configService: ConfigService) => ({
    connection: { host: configService.get('QUEUE_HOST'), port: configService.get('QUEUE_PORT') },
  }),
  inject: [ConfigService],
});
BullModule.registerQueue({ name: 'audio' });

@Processor('audio')
export class AudioConsumer extends WorkerHost {
  async process(job: Job<any, any, string>): Promise<any> { /* ... */ }

  @OnWorkerEvent('active')
  onActive(job: Job) { /* ... */ }
}

constructor(@InjectQueue('audio') private audioQueue: Queue) {}
```

- The queue name is the injection token and must be identical in producer and consumer.
- A class with `@Processor` starts a worker wherever its module is imported, so the processor must live only in the worker's module tree (TD-05).

### bullmq

**Decided in:** `phase-03-videos/TD-01`. Ships CommonJS (`dist/cjs`), compatible with this project's ts-jest setup.

- **v6 change:** `ioredis` is an optional peer dependency and is no longer installed with `bullmq`; it must be a direct dependency.
- **v6 change:** `Queue#client` was removed; raw Redis access is `queue.getBackend().client`.
- **Retries:** `queue.add(name, data, { attempts: 3, backoff: { type: 'exponential', delay: 1000 } })`. Without `attempts`, a failed job is not retried.
- **No retry:** throwing `UnrecoverableError` moves the job straight to failed, overriding `attempts`.
- **Deduplication:** adding a job whose `jobId` already exists is ignored. A job removed by `removeOnComplete`/`removeOnFail` no longer counts as existing.
- **Stalled jobs:** the worker renews a lock per job (30s by default). If the process dies, the job returns to the queue; past `maxStalledCount` (default 1) it fails.
- **Redis:** `maxmemory-policy` must be `noeviction`, the only setting BullMQ supports safely.

### ioredis

**Decided in:** `phase-03-videos/TD-01`. Peer dependency of `bullmq` 6 (`>=5.0.0`). The 5.x line is the one BullMQ 5 bundled; not imported directly by application code.

### @aws-sdk/client-s3 and @aws-sdk/s3-request-presigner

**Decided in:** `phase-03-videos/TD-02`; also used by TD-03, TD-06 and TD-08. Both packages must stay on the same version.

```typescript
const client = new S3Client({
  endpoint: 'http://...',
  region: 'us-east-1',
  forcePathStyle: true, // bucket in the path, needed by MinIO
  credentials: { accessKeyId: '...', secretAccessKey: '...' },
  requestChecksumCalculation: 'WHEN_REQUIRED',
});
const url = await getSignedUrl(
  client,
  new UploadPartCommand({ Bucket, Key, UploadId, PartNumber }),
  { expiresIn: 3600 }, // seconds; default 900
);
```

- **`requestChecksumCalculation: 'WHEN_REQUIRED'` is mandatory here.** The default (`WHEN_SUPPORTED`) picks a checksum for `UploadPart`. The spike of 2026-12-31 confirmed it ends up in the presigned URL, computed without the part's bytes, which the client never supplies.
- The endpoint host is part of the signature: URLs for clients must be signed by a client configured with the public endpoint.
- Multipart sequence: `CreateMultipartUpload` → `UploadPart` (one per part) → `ListParts` (paginated: `IsTruncated`, `NextPartNumberMarker`) → `CompleteMultipartUpload` with `{ PartNumber, ETag }` in ascending order.
- Repeating `CompleteMultipartUpload` after success fails with `NoSuchUpload` (observed in the spike).
- S3 limits: parts from 5 MiB to 5 GiB (the last may be smaller), at most 10,000 parts.
- **Exact part size enforced by storage:** signing with `new UploadPartCommand({ ..., ContentLength })` and `{ signableHeaders: new Set(['host', 'content-length']) }` puts `content-length` in `X-Amz-SignedHeaders`. Observed on 2026-12-31 against the TD-04 image: a part with the signed size returns 200; smaller or larger bodies return 403.
