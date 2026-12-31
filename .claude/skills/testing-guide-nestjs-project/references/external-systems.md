> Part of the `testing-guide-nestjs-project` skill (see `../SKILL.md`).

# External System Strategies

How each external system is handled in tests. These strategies were confirmed with the team.

---

## PostgreSQL — Real (Docker)

**Strategy:** Real database via the Docker `db` service (already in `compose.yaml`).

**Connection config for tests:**
```typescript
{
  type: 'postgres',
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? 'streamtube',
  password: process.env.DB_PASSWORD ?? 'streamtube',
  database: process.env.DB_DATABASE ?? 'streamtube',
  synchronize: true, // auto-create tables in test setup
}
```

**Test isolation:**
- Use `dataSource.query('DELETE FROM "table_name"')` to clean tables between tests
- Do NOT use `repository.delete({})` — throws `Empty criteria(s) are not allowed`
- Alternative: `repository.clear()` (truncates the table)
- For complex foreign key chains, delete in reverse dependency order or use `TRUNCATE ... CASCADE`
- Use `beforeEach` for cleanup to ensure each test starts with a clean state

**Entity setup:**
- Use `synchronize: true` in test DataSource to auto-create tables from entities
- For integration tests, import only the entities needed by the test — not all entities
- For E2E tests, import `AppModule` which includes all entities via their domain modules

---

## Object Storage — Real (Docker)

**Strategy:** Real S3-compatible storage via the Docker `minio` service. S3 in production, through the same `StorageService`.

**Approach:**
- No filesystem adapter and no SDK mock: presigned URLs, multipart uploads and range requests only exist on a real server
- Unit tests of services that *use* storage mock `StorageService` at the module boundary
- `src/test/setup-env.ts` points `S3_PUBLIC_ENDPOINT` to the internal address, so tests can call the URLs meant for clients
- Helpers in `src/test/storage.ts`: `putToSignedUrl`, `deleteStoragePrefix`, `abortUpload`

**Test isolation:** the bucket is shared with development. Write under a prefix the test owns and delete it in `afterAll`:

```typescript
const prefix = `test/${randomUUID()}`;

afterAll(async () => {
  await deleteStoragePrefix(prefix);
});
```

**Video fixtures:** `src/test/media.ts` generates small files with the real FFmpeg. Do not commit binary videos.

---

## Message Queue — Real (Docker)

**Strategy:** Real BullMQ on the Docker `redis` service.

**Approach:**
- `src/test/setup-env.ts` sets a dedicated `QUEUE_PREFIX`. Without it, the `video-worker` container would consume the jobs of the tests
- For publisher tests: assert the job is enqueued with the correct data
- For consumer tests: boot `WorkerModule`, submit a job and assert the outcome in the database
- Clear the queue between tests

**Setup pattern:**
```typescript
const queue = module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE), {
  strict: false,
});

beforeEach(async () => {
  await queue.obliterate({ force: true });
});
```

**Example:** `src/video-processing/video-processing.processor.integration-spec.ts`

---

## Email — Mailpit (Real SMTP Capture)

**Strategy:** Mailpit — a local SMTP server that captures all emails for inspection via its API. No emails are actually delivered.

**Setup:**
- Add Mailpit to `compose.yaml`:
```yaml
mailpit:
  image: axllent/mailpit
  ports:
    - "1025:1025"   # SMTP
    - "8025:8025"   # Web UI / API
```

**NestJS configuration:**
```typescript
// In mail module or config
{
  transport: {
    host: process.env.SMTP_HOST ?? 'localhost',
    port: Number(process.env.SMTP_PORT ?? 1025),
  },
}
```

**Integration test:**
```typescript
describe('MailService (integration)', () => {
  beforeEach(async () => {
    // Clear all captured emails via Mailpit API
    await fetch('http://localhost:8025/api/v1/messages', { method: 'DELETE' });
  });

  it('should send confirmation email', async () => {
    await mailService.sendConfirmation('user@test.com', 'token-123');

    // Query Mailpit API for captured emails
    const response = await fetch('http://localhost:8025/api/v1/messages');
    const data = await response.json();

    expect(data.messages).toHaveLength(1);
    expect(data.messages[0].To[0].Address).toBe('user@test.com');
    expect(data.messages[0].Subject).toContain('confirm');
  });
});
```

**Key points:**
- Mailpit captures ALL emails — no mocking, no side effects
- Use Mailpit's REST API (`http://localhost:8025/api/v1/messages`) to inspect sent emails
- Clear captured emails in `beforeEach` to ensure test isolation
- Web UI at `http://localhost:8025` for manual debugging
- Tests the full SMTP transport path — if the SMTP config is wrong, the test fails
