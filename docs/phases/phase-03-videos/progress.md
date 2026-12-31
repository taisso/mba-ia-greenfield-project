# phase-03-videos — Progress

**Status:** completed
**SIs:** 11/11 completed

### SI-03.1 — Preparar Infraestrutura, Dependências e Configuração
- **Status:** completed
- **Tests:** 8 passing (env.validation.integration-spec.ts)
- **Observations:**
  - Image `pgsty/minio` ships `mc` and `curl`, so the healthcheck and the `storage-init` one-shot reuse it with no extra image.
  - Redis is not published on the host: only the API, the worker and the tests use it.

### SI-03.2 — Criar StorageModule
- **Status:** completed
- **Tests:** 7 passing (storage.service.integration-spec.ts: 6 integration against MinIO, storage.module.spec.ts: 1 unit)
- **Observations:**
  - Part URLs sign `content-length`, so the storage itself refuses parts larger or smaller than declared (403).

### SI-03.3 — Criar Entidade Video e Migration
- **Status:** completed
- **Tests:** 10 passing (video.entity.integration-spec.ts: 7, migrations.integration-spec.ts: 3); 121 passing across the affected modules
- **Observations:**
  - `VideosModule` was created here with only the entity registration (planned for SI-03.4): `Channel` now references `Video`, so `autoLoadEntities` needs it registered.
  - Every suite that lists entities explicitly had to include `Video` for the same reason.

### SI-03.4 — Criar VideosService (Cadastro, Acesso e Transições)
- **Status:** completed
- **Tests:** 38 passing (public-id.util.spec.ts: 8, videos.service.spec.ts: 17 unit, videos.service.integration-spec.ts: 12, videos.module.spec.ts: 1); channels.service.integration-spec.ts: 5
- **Observations:**
  - `VideosModule` imports `UsersModule` because the `Channel` relation to `User` must be registered in any process that loads `Video`, including the worker.
  - `findForProcessing` takes a shared row lock: the job is published before the completing transaction commits, and the lock makes a fast worker wait for that commit.
  - Malformed ids answer "not found" without reaching the database, where a null byte would have caused a 500 (added during SI-03.10).

### SI-03.5 — Criar Fila de Processamento
- **Status:** completed
- **Tests:** 4 passing (video-processing.producer.integration-spec.ts: 3 against Redis, queue.module.spec.ts: 1)
- **Observations:**
  - With Redis unreachable the client buffers `add` indefinitely, so the producer applies its own 5s timeout. A job published late is harmless: the worker ignores videos that are not `processing`.

### SI-03.6 — Expor Início e Retomada do Upload
- **Status:** completed
- **Tests:** 47 passing together with SI-03.7 (video-uploads.service.spec.ts: 22 unit, video-uploads.service.integration-spec.ts: 4, videos-upload.e2e-spec.ts: 21 e2e)
- **Observations:**
  - `filename` and `title` also reject control characters: a null byte would otherwise reach PostgreSQL as a 500. Added to `Validation Rules` in the plan.
  - `test/helpers/create-e2e-app.ts` reproduces the global config of `main.ts` for the videos e2e suites.

### SI-03.7 — Concluir Upload e Enfileirar Processamento
- **Status:** completed
- **Tests:** covered by the suites listed in SI-03.6
- **Observations:**
  - `completeMultipartUpload` reports a vanished upload instead of throwing, so two simultaneous completions resolve to one 202 and one 409 rather than a 500.
  - Committed together with SI-03.6: both live in `VideoUploadsService` and `VideosController`.

### SI-03.8 — Criar FfmpegService
- **Status:** completed
- **Tests:** 17 passing (process-runner.spec.ts: 7 unit, ffmpeg.service.integration-spec.ts: 10 against the real binaries)
- **Observations:**
  - Checked by hand that the guard matters: without the allowlists `ffprobe` did request the address inside a disguised playlist; with them it made no request.
  - Videos whose container declares no duration (typical of raw browser `MediaRecorder` WebM) are rejected as `INVALID_VIDEO`, since the plan requires a duration.

### SI-03.9 — Criar Worker de Vídeo
- **Status:** completed
- **Tests:** 17 passing (video-processing.service.integration-spec.ts: 5, video-processing.processor.spec.ts: 7 unit, video-processing.processor.integration-spec.ts: 4 against Redis, MinIO and FFmpeg, worker.module.spec.ts: 1)
- **Observations:**
  - `start:worker:dev` has no hot reload: `nest start --watch` would share `dist/` with the API's own watcher and each would delete the other's output. After changing worker code run `docker compose restart video-worker`.
  - Known limit: if PostgreSQL is down at the exact moment the last attempt fails, the error is only logged and the video stays `processing`.

### SI-03.10 — Expor Consulta, Streaming, Download e Thumbnail
- **Status:** completed
- **Tests:** 33 passing (jwt-auth.guard.spec.ts: 9 unit, video-delivery.service.spec.ts: 8 unit, videos-delivery.e2e-spec.ts: 16 e2e)
- **Observations:**
  - The storage serves the content type fixed by the signature, not the one stored: an object saved as `text/html` still comes back as `video/mp4`.

### SI-03.11 — Validar o Fluxo Completo e Atualizar a Documentação
- **Status:** completed
- **Tests:** 2 passing (videos-pipeline.e2e-spec.ts). Full suite: 279 unit/integration, 91 e2e; `tsc --noEmit`, lint and build clean
- **Observations:**
  - Manual check with a valid 10 GiB MP4 against the compiled API and the Compose worker: 160 parts with an interruption and resume after 60, API memory 190 → 191 MB, median API latency 6 ms during the upload, processed in 0.4 s, range at the end of the file answered with 206.
  - Out of scope, separate task: `openapi:export` runs through `ts-node` without the Swagger CLI plugin, so request DTOs (including the auth ones, before this phase) are exported without properties. Swagger UI on the running server is not affected.
  - Corrected in the root `CLAUDE.md`: it still described `next-frontend/` as not initialized.
