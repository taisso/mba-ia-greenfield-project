---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-31
scope_description: "Video upload and processing: job queue, 10GB upload protocol, object-storage layout and local S3 server, worker topology, FFmpeg tooling, unique video URL, streaming/download delivery, status lifecycle with failure handling, and read-access policy."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend that delivers the videos module, the upload handshake, the processing queue, the video worker, streaming/download endpoints, and the new Compose services (object storage, queue, worker).
- `next-frontend/` — Frontend deferred: this phase delivers no video UI (the player and its page belong to Fase 05, the management panel to Fase 04). No open Frontend-only decision; TD-02 and TD-08 are `Cross-layer` because they fix the HTTP contract a future client must follow.

_Given, not decided here:_ object storage is S3-compatible (MinIO locally, S3 in production), per `docs/diagrams/software-arch.mermaid`. TD-03 and TD-04 only decide how it is used and which server image runs locally.

---

## TD-01: Video Processing Queue

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** `docs/diagrams/software-arch.mermaid` leaves the Message Queue as "TBD". The API publishes one job per uploaded video and a separate worker consumes it. Jobs are few, long (minutes) and must survive a worker crash, be retried with backoff, and never run twice concurrently for the same video.

**Options:**

### Option A: BullMQ + Redis (`@nestjs/bullmq`)
- Redis-backed job queue with an official NestJS integration (`BullModule`, `WorkerHost`). A worker holds a renewable lock per job; a job whose worker died is detected as stalled and returned to the queue. `attempts` + `backoff` are per-job options.
- **Pros:** Official NestJS module, compatible with the installed `@nestjs/core` 11 (`@nestjs/bullmq@11.0.5`). Retry, backoff, stalled-job recovery and deduplication by `jobId` are built in. Lock renewal suits long jobs with no global timeout to tune. Redis is a single light container.
- **Cons:** Adds Redis to the stack; it must run with `maxmemory-policy noeviction` and persistence. Enqueueing is not atomic with the PostgreSQL write, so the API must tolerate "DB updated, enqueue failed" (see TD-09).

### Option B: pg-boss (queue inside PostgreSQL)
- Stores jobs in a schema of the existing database, using `SKIP LOCKED` for fetching. Its `db` option lets a job be sent inside the application's own transaction.
- **Pros:** No new infrastructure. Transactional enqueue removes the dual-write problem entirely.
- **Cons:** No official NestJS module — DI, lifecycle and worker wiring are hand-written. Job expiration is a fixed deadline that heartbeats do not extend, so it must be tuned above the worst-case processing time. The queue stops being its own container, diverging from the target architecture, and competes with application queries for the same database.

### Option C: RabbitMQ (`@nestjs/microservices`)
- AMQP broker with acknowledgements, dead-letter exchanges and routing, consumed through Nest's microservice transport.
- **Pros:** Mature broker, language-agnostic (a non-Node worker could consume it), native dead-lettering, durable by design.
- **Cons:** Delayed retry with backoff must be assembled from TTL + dead-letter queues. No job state or progress to inspect. A default 30-minute consumer acknowledgement timeout has to be raised for long jobs. Heaviest option to operate for a single queue with a single consumer type.

**Recommendation:** **Option A (BullMQ + Redis)** — the workload is long jobs with retries, exactly what BullMQ's lock renewal and `attempts`/`backoff` cover without custom code, and it has the only first-party NestJS 11 integration of the three. What is lost is the transactional enqueue of pg-boss; TD-09 compensates with an idempotent completion step.

**Decision:** A (BullMQ + Redis)

**Libraries:** `@nestjs/bullmq@^11.0.5`, `bullmq@^6.9`, `ioredis@^5.11`

---

## TD-02: Upload Protocol for Files up to 10GB

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload"

**Context:** The file must not hold the API, and `docs/project-plan.md` § Pontos de Atenção also requires resuming after a connection failure. S3 caps a single PUT at 5GB, so 10GB requires multipart whatever the transport. Affects both sides: the backend defines the handshake and the client executes it.

**Options:**

### Option A: Presigned S3 multipart upload (direct to storage)
- The API creates the draft and the multipart upload, and signs one URL per part. The client PUTs parts straight to storage, then asks the API to complete. Resuming means listing the stored parts and signing only the missing ones.
- **Pros:** Zero video bytes through the API. Resumable and parallel per part. Same protocol on MinIO and S3. The API stays stateless.
- **Cons:** The client orchestrates parts (slice, PUT, retry). The real size is only known at completion, so it must be re-checked there. Storage must be reachable by the client, which requires a public endpoint distinct from the internal one because the host is part of the signature.

### Option B: tus protocol (resumable upload server)
- An open resumable protocol; a tus server (embedded in Nest or a sidecar) receives chunks and writes them to S3.
- **Pros:** Standard protocol with ready-made clients. Resume is native and storage stays private.
- **Cons:** All 10GB flow through a server we operate, consuming its bandwidth and connections for the whole upload; embedded in the API, that is precisely what the capability forbids. A sidecar avoids that but adds another service with its own auth hook.

### Option C: Streaming multipart/form-data through the API
- The client POSTs the file and the API pipes the stream into an S3 multipart upload without buffering.
- **Pros:** Simplest client. A single authenticated request.
- **Cons:** Each upload holds an API connection for its full duration and doubles network traffic. No resume: a drop at 9GB restarts from zero.

**Recommendation:** **Option A (Presigned multipart)** — the only option where the API's load is independent of file size, and it satisfies the resume requirement using S3's own part listing. The cost is a more elaborate client contract, paid once in Fase 04. Limits: 10GB maximum (10 × 1024³ bytes), 64MiB parts (160 parts at the maximum, far below S3's 10,000), draft created in the same request that opens the upload. Verified in a throwaway spike (2026-12-31) against the TD-04 image: presigned parts, part listing and completion work, and repeating a completion returns `NoSuchUpload`, so an idempotent retry must fall back to checking the object. Contract consequence: two endpoints, `S3_ENDPOINT` (Compose service name, used by API and worker) and `S3_PUBLIC_ENDPOINT` (address the client can reach, used only for signing client URLs).

**Decision:** A (Presigned S3 multipart upload)

**Libraries:** `@aws-sdk/client-s3@^3.1200`, `@aws-sdk/s3-request-presigner@^3.1200`

**Revisions:**
- 2026-12-31 — Part URLs are signed in batches of up to 100 part numbers per request, and the videos routes carry their own limit of 120 requests per minute per IP. Rationale: the global limit of 10 requests per minute inherited from Fase 02 was meant for auth endpoints and would block a 160-part upload and normal playback (ICC-1). Auth limits are unchanged.

---

## TD-03: Bucket and Object Key Layout

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** Originals and thumbnails need stable, collision-free locations that API, worker and database agree on. The layout determines access policy and how a video's files are removed later.

**Options:**

### Option A: One private bucket, keys prefixed by video id
- `videos/{videoId}/original` and `videos/{videoId}/thumbnail.jpg` in a single private bucket. All client access goes through signed URLs issued by the API.
- **Pros:** One bucket and one policy (deny by default). Every file of a video shares a prefix, so removal is one prefix. Access rules live only in the API. User-supplied file names never reach a key.
- **Cons:** Thumbnail URLs are signed and expire, so browser/CDN caching is weaker — relevant when grids arrive in Fase 07.

### Option B: Two buckets — private videos, public-read thumbnails
- Originals stay private; thumbnails sit in a bucket readable by anyone, under a permanent URL.
- **Pros:** Thumbnails are cacheable with stable URLs and need no signing.
- **Cons:** Thumbnails escape any access rule: a private or removed video's image remains public to whoever has the link, before Fase 04 has even defined visibility. Two buckets and a public policy to provision in each environment.

**Recommendation:** **Option A (Single private bucket)** — visibility rules only arrive in Fase 04, and starting private is the reversible choice: opening thumbnails later is a policy change, while recalling public URLs is not possible. The caching gain has no consumer in this phase.

**Decision:** A (One private bucket, keys prefixed by video id)

---

## TD-04: Local S3 Server Image

**Scope:** Repo-wide

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The stack calls for MinIO locally, but the upstream distribution is gone: on 2026-12-31 `docker manifest inspect` is denied for `minio/minio` on Docker Hub and returns "no such manifest" on `quay.io/minio/minio`, and `github.com/minio/minio` is archived. The Compose file must reference an image that evaluators and developers can actually pull.

**Options:**

### Option A: `pgsty/minio` (maintained community fork)
- MinIO fork maintained by the Pigsty project, published on Docker Hub with dated release tags for amd64 and arm64.
- **Pros:** Same server, environment variables and S3 behaviour as MinIO. Immutable release tag can be pinned (`RELEASE.2026-08-04T00-00-00Z`). Repository active, with security fixes after the upstream archive.
- **Cons:** Third-party maintainer to trust. The project is being renamed to "Silo", so the image name may move.

### Option B: `cgr.dev/chainguard/minio`
- MinIO packaged by Chainguard, a vendor specialised in hardened images.
- **Pros:** Established supply-chain vendor. Minimal image.
- **Cons:** The free tier offers only rolling tags, so the version is not reproducible except by digest, and its availability depends on that vendor's free policy.

### Option C: `coollabsio/minio`
- Automated rebuild of upstream MinIO releases by the Coolify project.
- **Pros:** Unmodified upstream code, dated tags.
- **Cons:** Last release is from October 2025, so no fix has been published since upstream was archived.

**Recommendation:** **Option A (`pgsty/minio`, pinned tag)** — the only one that is both reproducible by tag and still receiving fixes. The exposure is limited to the development environment: production uses S3, and the code only depends on the S3 API, so replacing the image is a one-line change.

**Decision:** A (`pgsty/minio`, pinned release tag)

---

## TD-05: Video Worker Topology

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** Processing is CPU- and I/O-heavy and must not compete with HTTP requests. The worker needs the same entities, storage client and configuration the API uses. Depends on TD-01.

**Options:**

### Option A: Separate container, same codebase, dedicated entrypoint
- A second entrypoint (`src/worker.ts`) boots a Nest application context without an HTTP server, importing only what the worker needs. Compose runs it as its own service, with FFmpeg in the image.
- **Pros:** Full process isolation: a crash or CPU spike does not reach the API. Reuses entities, config and storage service without duplication. Scales independently.
- **Cons:** Both processes ship from one package, so worker dependencies are installed with the API. Two entrypoints to keep healthy.

### Option B: Processor inside the API process
- The BullMQ processor is registered in the API's own module, optionally as a sandboxed child process.
- **Pros:** Nothing new to deploy.
- **Cons:** FFmpeg shares CPU and memory limits with request handling, and an API deploy interrupts processing. Contradicts the separate "Video Worker" container of the architecture diagram.

### Option C: Separate project for the worker
- A new subproject with its own `package.json`, consuming the queue.
- **Pros:** Maximum independence, minimal image.
- **Cons:** Duplicates the entity, status enum, storage client and environment validation, or forces introducing shared packages to the monorepo just for this phase.

**Recommendation:** **Option A (Separate container, same codebase)** — gives the isolation the architecture asks for while keeping a single definition of the `Video` entity and of the job payload, which is where a duplicated worker would drift.

**Decision:** A (Separate container, same codebase, dedicated entrypoint)

---

## TD-06: Metadata Extraction and Thumbnail Tooling

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The architecture already sets FFmpeg as the worker's engine. Open points are how Node drives it and how it reads a source of up to 10GB. Depends on TD-05.

**Options:**

### Option A: `ffprobe`/`ffmpeg` binaries via `child_process`, reading from a signed URL
- The worker spawns the binaries from the distribution package with an argument array, passing a short-lived internal signed URL as input. FFmpeg issues HTTP range requests and reads only what it needs.
- **Pros:** No npm dependency. No 10GB temporary copy, and the cost is not proportional to file size. Documented JSON output from `ffprobe`.
- **Cons:** Process handling (timeout, exit code, stderr) is ours to write. Files with unusual layouts may need more range requests.

### Option B: Same binaries, after downloading the original to local disk
- The worker streams the object to a temporary file, processes it and deletes it.
- **Pros:** Insensitive to storage latency during processing. Simplest input for FFmpeg.
- **Cons:** Up to 10GB of disk per concurrent job and the full transfer time before any result, only to read a header and a single frame. Cleanup after crashes is another failure mode.

### Option C: `fluent-ffmpeg` wrapper
- Chainable Node API over the same binaries.
- **Pros:** Readable command building.
- **Cons:** Marked on npm as no longer supported. Still needs the binaries, so it removes little code.

**Recommendation:** **Option A (Binaries via `child_process`, signed URL input)** — this phase needs one probe and one frame, not a transcode, so downloading the whole file is pure cost. Verified in the same spike with a 112MB MP4 whose index sits at the end of the file (the unfavourable case): probe in 22ms and mid-file frame in 137ms, with about 37MB read in total. Because the input is untrusted, both binaries run with a container-format allowlist and a protocol allowlist: a playlist disguised as a video could otherwise make FFmpeg read local files or reach internal services. Thumbnail taken at 10% of the duration to avoid black opening frames, as JPEG 1280px wide.

**Decision:** A (Binaries via `child_process`, signed URL input)

**Revisions:**
- 2026-12-31 — Accepted formats fixed as MP4, MOV, WebM and MKV: content types `video/mp4`, `video/quicktime`, `video/webm` and `video/x-matroska` on upload, and only the matching FFmpeg demuxers (`mov`, `matroska`) in the worker. Rationale: the allowlist required by this decision had no defined content (AMB-1).

---

## TD-07: Unique Video URL Identifier

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** `docs/project-plan.md` § Pontos de Atenção asks for a short, unique URL that never conflicts. The primary key is a UUID by project convention; the open point is the public identifier.

**Options:**

### Option A: Random 11-character base64url id from `node:crypto`, with a unique constraint
- `randomBytes(8).toString('base64url')` stored in a `public_id` column with a unique index; an insert collision generates a new id and retries.
- **Pros:** Short (`/videos/dQw4w9WgXcQ` style) and not enumerable: 64 random bits. The database constraint, not probability, guarantees uniqueness. No dependency.
- **Cons:** An extra column and index, plus a small retry path.

### Option B: Expose the UUID primary key
- The URL carries the existing `id`.
- **Pros:** Nothing to build. Unique by primary key.
- **Cons:** 36 characters, failing the "short" requirement. Ties public links to the internal key permanently.

### Option C: Encoded sequential number (Sqids/Hashids)
- A sequence encoded into a short string.
- **Pros:** Shortest ids, with no collision by construction.
- **Cons:** Reversible, so ids can be enumerated and the number of videos inferred — a problem once "unlisted" videos exist in Fase 04. Adds a dependency and a sequence next to the UUID.

**Recommendation:** **Option A (Random 11-character id)** — meets "short" and "never conflicts" together, and being unguessable matters because Fase 04's unlisted videos are protected only by the link.

**Decision:** A (Random 11-character base64url id + unique constraint)

---

## TD-08: Streaming and Download Delivery

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Playback must start without the full file, and the diagram has the frontend streaming from Object Storage. Defines what the client's `<video>` element points at, so it binds both sides. Depends on TD-02 (public endpoint) and TD-03 (private bucket).

**Options:**

### Option A: API authorizes and redirects (302) to a signed storage URL
- `GET /videos/:publicId/stream` checks access and status, then redirects to a short-lived signed URL. The storage serves `Range` requests with `206 Partial Content`. Download is the same with `Content-Disposition: attachment`.
- **Pros:** No video bytes through the API. Range handling comes from storage. The client uses a stable API URL and `<video src>` follows the redirect.
- **Cons:** A signed URL can be shared until it expires. If it expires mid-playback, the player has to request the API URL again.

### Option B: API proxies the bytes, implementing `Range`
- The API reads the `Range` header, fetches that slice from storage and pipes it as `206`.
- **Pros:** Storage stays entirely private. Access is checked on every request.
- **Cons:** Every viewer's traffic crosses the API, reintroducing on the read side the bottleneck TD-02 removes on the write side. Range semantics become our code to maintain.

### Option C: Adaptive streaming (HLS) generated by the worker
- The worker transcodes to several renditions and segments; the player fetches a playlist.
- **Pros:** Quality adapts to the connection. Best experience for long videos.
- **Cons:** Full transcode of up to 10GB per video, several times the storage, and a player library in the client. The plan asks for streaming without complete download, not adaptive quality.

**Recommendation:** **Option A (Redirect to signed URL)** — matches the diagram and keeps the API out of the data path in both directions. The spike confirmed `206` with a correct `Content-Range` and the `attachment` disposition from the signed URL. The original file is served as uploaded, so a codec the browser cannot play will not play; accepted here, with HLS remaining possible later behind the same endpoint. Signed URLs for playback and download last 6 hours, so a long video does not expire mid-session.

**Decision:** A (API authorizes and redirects to a signed storage URL)

---

## TD-09: Status Lifecycle and Failure Handling

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** API, worker and clients share the same status vocabulary. It must be explicit what happens when the upload is abandoned, enqueueing fails, the worker dies or the file is not a video. Depends on TD-01.

**Options:**

### Option A: Four states, retries owned by the queue
- `draft → processing → ready | error`. Transitions are conditional updates (`WHERE status = …`). Transient failures are retried by the queue while the row stays `processing`; the last failure, or an immediately unrecoverable one such as an invalid file, writes `error` with a reason.
- **Pros:** Small vocabulary, matching the plan's own wording. A redelivered job is harmless because transitions are conditional. One place (the queue) decides retries.
- **Cons:** `processing` does not distinguish waiting from running. "Draft" here means "upload not completed"; Fase 04's publication draft must be modelled separately as visibility.

### Option B: Granular states
- `uploading → uploaded → queued → processing → ready | failed`.
- **Pros:** More precise progress for the UI and support.
- **Cons:** Duplicates in the database what the queue already knows, with more transitions that can disagree with it. No consumer for the detail in this phase.

### Option C: Separate processing-attempts table
- The video holds a simple status; each attempt is a row with timing and error.
- **Pros:** Full processing history.
- **Cons:** A second table and its writes for data that the queue retains and nothing reads yet.

**Recommendation:** **Option A (Four states)** — covers every state the capabilities name and keeps retry logic in a single place. Policy: 3 attempts with exponential backoff; if enqueueing fails, completion returns an error with the row unchanged and can be safely repeated, since the job uses the video id as `jobId`; abandoned uploads stay `draft` and their stored parts are discarded by the storage's own incomplete-upload expiry.

**Decision:** A (Four states, retries owned by the queue)

**Revisions:**
- 2027-01-01 — The expiry of incomplete uploads depends on the storage: the local MinIO image discards them after 24 hours by default (`stale_uploads_expiry=24h`), which is also the time limit to resume an upload there; an S3 bucket in production needs a lifecycle rule with `AbortIncompleteMultipartUpload` on the `videos/` prefix. Rationale: the recommendation reads as if every storage did this by itself, but S3 keeps the parts, and charges for them, until the upload is completed or aborted.

---

## TD-10: Read Access Before Visibility Exists

**Scope:** Backend

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** The product allows anonymous viewing, but public/unlisted visibility and publishing only arrive in Fase 04. This phase must define who can read a video meanwhile, since the global guard protects every route by default. Depends on TD-07 and TD-09.

**Options:**

### Option A: `ready` videos are readable by anyone with the link; other states only by the owner
- Metadata, stream, download and thumbnail are public for `ready`. For `draft`, `processing` and `error`, only the owning channel's user sees the video; anyone else gets 404.
- **Pros:** Delivers the plan's anonymous access. Equivalent to "unlisted": there is no listing in this phase, and the id is unguessable. Fase 04 only adds a condition.
- **Cons:** A video becomes reachable by link as soon as it is processed, before its owner explicitly publishes it. A leaked link cannot be revoked until Fase 04 delivers visibility.

### Option B: Owner only until Fase 04
- Every read requires authentication and ownership.
- **Pros:** Strictest default: nothing is exposed before a publishing flow exists, so there is no link to leak.
- **Cons:** Postpones anonymous viewing and makes the unique URL useful only to the owner. `<video src>` cannot send a Bearer token, so the endpoint must return the signed URL as JSON instead of redirecting (feasible, but a different contract from TD-08, changed again when public access arrives).

**Recommendation:** **Option A (Public when `ready`)** — it is the plan's stated behaviour, and with no listings in this phase and 64 random bits in the id, the exposure is limited to those who receive the link. Required safeguards: 404 (never 403) for non-`ready` videos seen by anyone but the owner, so existence is not disclosed; public responses carry no storage keys, failure reasons or owner data beyond the channel; the content type is restricted to video on upload and fixed when signing, so storage never serves attacker-chosen HTML. Option B is preferable if nothing may be reachable before an explicit publish.

**Decision:** A (`ready` videos readable by anyone with the link; other states only by the owner)

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Video Processing Queue | BullMQ + Redis | A (BullMQ + Redis) |
| TD-02 | Cross-layer | Upload Protocol for Files up to 10GB | Presigned S3 multipart, direct to storage | A (Presigned S3 multipart upload) |
| TD-03 | Backend | Bucket and Object Key Layout | One private bucket, keys by video id | A (One private bucket, keys prefixed by video id) |
| TD-04 | Repo-wide | Local S3 Server Image | `pgsty/minio`, pinned tag | A (`pgsty/minio`, pinned release tag) |
| TD-05 | Backend | Video Worker Topology | Separate container, same codebase | A (Separate container, same codebase, dedicated entrypoint) |
| TD-06 | Backend | Metadata Extraction and Thumbnail Tooling | FFmpeg binaries via `child_process`, signed URL input | A (Binaries via `child_process`, signed URL input) |
| TD-07 | Backend | Unique Video URL Identifier | Random 11-character id + unique constraint | A (Random 11-character base64url id + unique constraint) |
| TD-08 | Cross-layer | Streaming and Download Delivery | 302 redirect to signed storage URL | A (API authorizes and redirects to a signed storage URL) |
| TD-09 | Backend | Status Lifecycle and Failure Handling | Four states, retries owned by the queue | A (Four states, retries owned by the queue) |
| TD-10 | Backend | Read Access Before Visibility Exists | Public when `ready`, owner-only otherwise | A (Public when `ready`, owner-only otherwise) |
