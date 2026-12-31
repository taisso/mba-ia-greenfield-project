---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-31T11:04:15-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-31T11:33:44-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-31T11:04:15-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-31T11:04:15-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-31T11:04:15-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-31T11:04:15-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-31T11:33:44-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** edição de informações, categorias, visibilidade público/unlisted, fluxo de publicação, thumbnail customizada e listagens (Fase 04); player, página de visualização e contagem de visualizações (Fase 05).

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** `nestjs-project/`

**Deferred subprojects:** `next-frontend/` — nenhuma capability desta fase descreve tela; a UI de vídeo começa nas Fases 04 e 05.

**Sequencing notes:** Depends on Fase 01 (Compose, config, migrations) and Fase 02 (JWT guard, channel per user, error envelope).

**Neighbors (for boundary detection only):**

- **Phase 02:** Cadastro, Login e Gerenciamento de Conta — delivers the authenticated user and its 1:1 channel.
- **Phase 04:** Gerenciamento de Vídeos e Canal — consumes the video row and adds editing, visibility and publishing.

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | phase | Backend | Video Processing Queue | decided | A (BullMQ + Redis) | `@nestjs/bullmq@^11.0.5`, `bullmq@^6.9`, `ioredis@^5.11` |
| phase-03-videos/TD-02 | phase | Cross-layer | Upload Protocol for Files up to 10GB | decided | A (Presigned S3 multipart upload) | `@aws-sdk/client-s3@^3.1200`, `@aws-sdk/s3-request-presigner@^3.1200` |
| phase-03-videos/TD-03 | phase | Backend | Bucket and Object Key Layout | decided | A (One private bucket, keys prefixed by video id) | — |
| phase-03-videos/TD-04 | phase | Repo-wide | Local S3 Server Image | decided | A (`pgsty/minio`, pinned release tag) | — |
| phase-03-videos/TD-05 | phase | Backend | Video Worker Topology | decided | A (Separate container, same codebase, dedicated entrypoint) | — |
| phase-03-videos/TD-06 | phase | Backend | Metadata Extraction and Thumbnail Tooling | decided | A (Binaries via `child_process`, signed URL input) | — |
| phase-03-videos/TD-07 | phase | Backend | Unique Video URL Identifier | decided | A (Random 11-character base64url id + unique constraint) | — |
| phase-03-videos/TD-08 | phase | Cross-layer | Streaming and Download Delivery | decided | A (API authorizes and redirects to a signed storage URL) | — |
| phase-03-videos/TD-09 | phase | Backend | Status Lifecycle and Failure Handling | decided | A (Four states, retries owned by the queue) | — |
| phase-03-videos/TD-10 | phase | Backend | Read Access Before Visibility Exists | decided | A (`ready` videos readable by anyone with the link; other states only by the owner) | — |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase)

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-03, phase-03-videos/TD-04 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-05 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-02, phase-03-videos/TD-09 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-05, phase-03-videos/TD-06, phase-03-videos/TD-09 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-06 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-07 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-08, phase-03-videos/TD-10 |
| Download do vídeo pelo usuário | phase-03-videos/TD-08, phase-03-videos/TD-10 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** BullMQ + Redis — the workload is long jobs with retries, exactly what BullMQ's lock renewal and `attempts`/`backoff` cover without custom code, and it has the only first-party NestJS 11 integration of the three. What is lost is the transactional enqueue of pg-boss; TD-09 compensates with an idempotent completion step.

**Libraries:** `@nestjs/bullmq@^11.0.5`, `bullmq@^6.9`, `ioredis@^5.11`

### phase-03-videos/TD-02

**Recommendation:** Presigned multipart — the only option where the API's load is independent of file size, and it satisfies the resume requirement using S3's own part listing. The cost is a more elaborate client contract, paid once in Fase 04. Limits: 10GB maximum (10 × 1024³ bytes), 64MiB parts (160 parts at the maximum, far below S3's 10,000), draft created in the same request that opens the upload. Verified in a throwaway spike (2026-12-31) against the TD-04 image: presigned parts, part listing and completion work, and repeating a completion returns `NoSuchUpload`, so an idempotent retry must fall back to checking the object. Contract consequence: two endpoints, `S3_ENDPOINT` (Compose service name, used by API and worker) and `S3_PUBLIC_ENDPOINT` (address the client can reach, used only for signing client URLs).

**Libraries:** `@aws-sdk/client-s3@^3.1200`, `@aws-sdk/s3-request-presigner@^3.1200`

**Revisions:**
- 2026-12-31 — Part URLs are signed in batches of up to 100 part numbers per request, and the videos routes carry their own limit of 120 requests per minute per IP. Rationale: the global limit of 10 requests per minute inherited from Fase 02 was meant for auth endpoints and would block a 160-part upload and normal playback (ICC-1). Auth limits are unchanged.

### phase-03-videos/TD-03

**Recommendation:** Single private bucket — visibility rules only arrive in Fase 04, and starting private is the reversible choice: opening thumbnails later is a policy change, while recalling public URLs is not possible. The caching gain has no consumer in this phase.

**Libraries:** —

### phase-03-videos/TD-04

**Recommendation:** `pgsty/minio`, pinned tag — the only one that is both reproducible by tag and still receiving fixes. The exposure is limited to the development environment: production uses S3, and the code only depends on the S3 API, so replacing the image is a one-line change.

**Libraries:** —

### phase-03-videos/TD-05

**Recommendation:** Separate container, same codebase — gives the isolation the architecture asks for while keeping a single definition of the `Video` entity and of the job payload, which is where a duplicated worker would drift.

**Libraries:** —

### phase-03-videos/TD-06

**Recommendation:** Binaries via `child_process`, signed URL input — this phase needs one probe and one frame, not a transcode, so downloading the whole file is pure cost. Verified in the same spike with a 112MB MP4 whose index sits at the end of the file (the unfavourable case): probe in 22ms and mid-file frame in 137ms, with about 37MB read in total. Because the input is untrusted, both binaries run with a container-format allowlist and a protocol allowlist: a playlist disguised as a video could otherwise make FFmpeg read local files or reach internal services. Thumbnail taken at 10% of the duration to avoid black opening frames, as JPEG 1280px wide.

**Libraries:** —

**Revisions:**
- 2026-12-31 — Accepted formats fixed as MP4, MOV, WebM and MKV: content types `video/mp4`, `video/quicktime`, `video/webm` and `video/x-matroska` on upload, and only the matching FFmpeg demuxers (`mov`, `matroska`) in the worker. Rationale: the allowlist required by this decision had no defined content (AMB-1).

### phase-03-videos/TD-07

**Recommendation:** Random 11-character id — meets "short" and "never conflicts" together, and being unguessable matters because Fase 04's unlisted videos are protected only by the link.

**Libraries:** —

### phase-03-videos/TD-08

**Recommendation:** Redirect to signed URL — matches the diagram and keeps the API out of the data path in both directions. The spike confirmed `206` with a correct `Content-Range` and the `attachment` disposition from the signed URL. The original file is served as uploaded, so a codec the browser cannot play will not play; accepted here, with HLS remaining possible later behind the same endpoint. Signed URLs for playback and download last 6 hours, so a long video does not expire mid-session.

**Libraries:** —

### phase-03-videos/TD-09

**Recommendation:** Four states — covers every state the capabilities name and keeps retry logic in a single place. Policy: 3 attempts with exponential backoff; if enqueueing fails, completion returns an error with the row unchanged and can be safely repeated, since the job uses the video id as `jobId`; abandoned uploads stay `draft` and their stored parts are discarded by the storage's own incomplete-upload expiry.

**Libraries:** —

### phase-03-videos/TD-10

**Recommendation:** Public when `ready` — it is the plan's stated behaviour, and with no listings in this phase and 64 random bits in the id, the exposure is limited to those who receive the link. Required safeguards: 404 (never 403) for non-`ready` videos seen by anyone but the owner, so existence is not disclosed; public responses carry no storage keys, failure reasons or owner data beyond the channel; the content type is restricted to video on upload and fixed when signing, so storage never serves attacker-chosen HTML. Option B is preferable if nothing may be reachable before an explicit publish.

**Libraries:** —

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Decision:** A (@nestjs/config)

**Recommendation:** @nestjs/config — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem: the factory function can be imported as a plain function by `data-source.ts` while also serving as a DI injection token inside NestJS. Building a custom module recreates solved functionality; third-party packages carry maintenance risk.

**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Decision:** A (Joi)

**Recommendation:** Joi — First-class integration with `@nestjs/config` via `validationSchema`, requiring zero custom wiring. Handles string-to-number coercion natively. Using a different tool for env validation vs. request validation is reasonable — env config is validated once at startup, DTOs are validated per-request. Zod is elegant but adds a third validation paradigm to the project.

**Libraries:** `joi@^18.x`

### phase-01-configuracao-base/TD-03

**Decision:** B (Namespaced with registerAs)

**Recommendation:** Namespaced/grouped with registerAs — The project roadmap explicitly calls for auth, email, and storage in upcoming phases. Namespaced configs provide clear file boundaries per domain, typed injection via `ConfigType<typeof databaseConfig>`, and natural scalability. The `registerAs()` factory is dual-purpose: DI token inside NestJS and plain importable function for `data-source.ts`.

**Libraries:** —

### phase-01-configuracao-base/TD-04

**Decision:** A (Shared registerAs factory)

**Recommendation:** Shared registerAs factory — Natural outcome of choosing `@nestjs/config` with `registerAs`. The factory is already callable by design. `data-source.ts` imports it, calls `dotenv.config()`, then calls the factory. Zero duplication, minimal code, no extra abstraction.

**Libraries:** —

### phase-02-auth/TD-02

**Decision:** B (Custom guards with @nestjs/jwt only)

**Recommendation:** @nestjs/passport — The project plan includes only email/password auth for now, but the plugin architecture costs little and future phases may add social login. Aligns with official NestJS docs, making onboarding and maintenance easier.

**Libraries:** `@nestjs/jwt@^11.x`

### phase-02-auth/TD-06

**Decision:** A (class-validator + class-transformer)

**Recommendation:** class-validator + class-transformer — This is a backend-only project (no shared schemas with frontend), so Zod's single-source-of-truth advantage is less impactful. class-validator is the documented NestJS approach, and the project already uses decorators extensively (TypeORM entities, NestJS DI). Fewer integration surprises with NestJS 11.

**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Decision:** A (Custom Domain Exception Filter)

**Recommendation:** Custom Domain Exception Filter — Provides machine-readable error codes that the Next.js frontend can switch on, without the overhead of RFC 9457's URI-based type system. The project is single-consumer (first-party frontend), so a simple `{ statusCode, error, message }` format with domain codes balances clarity and simplicity. The custom filter cost is low — two small files.

**Libraries:** —

### phase-02-auth/TD-08

**Decision:** A (@nestjs/throttler)

**Recommendation:** @nestjs/throttler — Native NestJS integration is decisive: the guard system allows scoping rate limiting to `AuthModule` only via module-level `APP_GUARD`, with `@SkipThrottle()` for exemptions. The project is single-instance with no distributed requirements, so in-memory storage is sufficient. Using express-rate-limit would bypass NestJS's DI and guard lifecycle for no clear benefit.

**Libraries:** `@nestjs/throttler@^6.x`

### openapi-docs-nestjs/TD-01

**Decision:** A (@nestjs/swagger + CLI plugin)

**Recommendation:** `@nestjs/swagger` — é a única opção que preserva as decisões anteriores (`class-validator` em TD-06 de phase-02-auth) sem re-platform; o CLI plugin com `classValidatorShim: true` aproveita os decoradores `class-validator` existentes para inferir schemas, mantendo o boilerplate baixo. Nestia tem mérito técnico real mas o custo de migração do stack de validação inviabiliza-a sem uma decisão upstream de supersede de TD-06. Manual authoring é descartado.

**Libraries:** @nestjs/swagger

### openapi-docs-nestjs/TD-02

**Decision:** C (Runtime UI + openapi.json exportado)

**Recommendation:** Ambos — o custo marginal sobre Option A é apenas um npm script (~15 linhas) e o benefício é uma fundação correta para futura integração FE (codegen offline) sem perder a UI interativa que dev/QA usam. Option B sozinho pune a experiência de desenvolvimento em dev/local; Option A sozinho compromete o pipeline de codegen futuro. Combinar é dominante.

**Libraries:** —

## Inherited Conventions

- One `registerAs()` factory per domain in `src/config/`; injected via `ConfigType<typeof xConfig>` + `@Inject(xConfig.KEY)`. _(from phase 01)_
- Every env variable is declared in the Joi schema `src/config/env.validation.ts` and in `.env.example`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` with `autoLoadEntities: true` and `synchronize: false`; schema changes only through CLI-generated migrations. _(from phase 01)_
- Every route is protected by the global `JwtAuthGuard`; public routes opt out with `@Public()`; the user comes from `@CurrentUser()`. _(from phase 02)_
- A global `ThrottlerGuard` (registered in `AuthModule`) limits every route to 10 requests per minute per IP. _(from phase 02)_
- Services throw `DomainException` subclasses from `src/common/exceptions/domain.exception.ts`; filters emit `{ statusCode, error, message }`. _(from phase 02)_
- Request DTOs use `class-validator` with no `@ApiProperty`; response DTOs declare `@ApiProperty` on every field. _(from phase 02)_
- Controllers document each status with `@ApiResponse` and `ApiErrorEnvelope`; `openapi.json` is exported via `npm run openapi:export`. _(from phase 02)_
- Entities: UUID primary key, snake_case columns, explicit table name, both sides of a relation declared. _(from phase 02)_
- A channel is created with its user (1:1, `channels.user_id`); `ChannelsModule` owns the entity and `ChannelsService`. _(from phase 02)_
- Tests run against real Compose services; integration and e2e share one database and run with `--runInBand`. _(from phase 02)_

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de frontend | deferred | phase-01-configuracao-base | `next-frontend/` was not initialized in that phase. |
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | Delivered later by the `phase-02-auth-frontend` slice. |

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

### nestjs-project

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` |
| Service with branching + DB | Unit: branch logic (mock repo) + Integration: DB contract |
| Service with DB only (no branching) | Integration: DB contract |
| Service with configured lib (JWT, cache) | Unit: real lib with test config |
| Service with side-effect dep (email, storage) | Integration: real capture service (Mailpit) or local adapter |
| Module with configured imports | Unit: compilation test |
| Controller | E2E only — do NOT write unit tests |
| DTO | E2E: one validation wiring test per endpoint |
| Exception Filter | Unit + E2E |
| Queue processor (`artifacts/future-types.md`) | Unit: branch logic + Integration: real DB, storage and queue |

External systems: PostgreSQL and the message queue are exercised for real through Compose (`references/external-systems.md`). For object storage that guide suggests a local-filesystem adapter; this phase tests against the real S3 server from Compose instead, because presigning, multipart and range requests do not exist on a filesystem.
