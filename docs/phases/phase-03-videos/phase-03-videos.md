---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2027-01-01T11:29:13-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2027-01-01T11:29:13-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2027-01-01T11:29:13-03:00"
  docs/project-plan.md: "2026-12-31T11:04:15-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-31T11:04:15-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar o ciclo completo de um vídeo no backend — upload de até 10GB direto ao object storage com pré-cadastro como rascunho, processamento automático em segundo plano (duração, metadados e thumbnail), URL única, reprodução via streaming e download.

---

## Step Implementations

### SI-03.1 — Preparar Infraestrutura, Dependências e Configuração

**Description:** Sobe object storage e fila no Compose, instala as bibliotecas da fase e declara a configuração tipada que os demais SIs consomem.

**Technical actions:**

1. Instalar em `nestjs-project`: `@nestjs/bullmq@^11.0.5`, `bullmq@^6.9`, `ioredis@^5.11` (per `phase-03-videos/TD-01`), `@aws-sdk/client-s3@^3.1200` e `@aws-sdk/s3-request-presigner@^3.1200` (per `phase-03-videos/TD-02`)
2. Atualizar `compose.yaml` — serviços `minio` (`pgsty/minio:RELEASE.2026-08-04T00-00-00Z`, portas 9000/9001, volume, healthcheck) (per `phase-03-videos/TD-04`), `storage-init` (one-shot que cria o bucket privado com `mc`) (per `phase-03-videos/TD-03`) e `redis` (AOF ligado, `maxmemory-policy noeviction`, healthcheck) (per `phase-03-videos/TD-01`); `nestjs-api` passa a depender deles
3. Atualizar `Dockerfile.dev` — instalar `ffmpeg` (per `phase-03-videos/TD-06`); a mesma imagem serve à API de desenvolvimento, aos testes e ao worker
4. Criar `src/config/storage.config.ts` (`S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_FORCE_PATH_STYLE`) e `src/config/queue.config.ts` (`REDIS_HOST`, `REDIS_PORT`, `QUEUE_PREFIX`); estender `src/config/env.validation.ts` e `.env.example`
5. Criar `src/test/setup-env.ts`, carregado por `setupFiles` nas duas configs do Jest — fixa `QUEUE_PREFIX` próprio dos testes, para o worker do Compose não consumir jobs de teste, e aponta `S3_PUBLIC_ENDPOINT` para o endereço interno, alcançável de dentro do container

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `envValidationSchema` | Unit: credenciais do storage obrigatórias, defaults de fila | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d` deixa `minio` e `redis` com status `healthy` e `storage-init` encerrado com código 0
- O bucket configurado existe após o primeiro `docker compose up -d` e recusa leitura anônima com `403`
- Iniciar a aplicação sem `S3_ACCESS_KEY` ou `S3_SECRET_KEY` falha na validação de ambiente
- `docker compose exec nestjs-api ffprobe -version` executa com sucesso

---

### SI-03.2 — Criar StorageModule

**Description:** Encapsula o S3 em um único serviço, para que nenhum outro módulo conheça o SDK, os dois endpoints ou as regras de assinatura.

**Technical actions:**

1. Criar `src/storage/storage.service.ts` — dois `S3Client` (interno em `S3_ENDPOINT`, público em `S3_PUBLIC_ENDPOINT` usado só para assinar URLs de clientes), ambos com `requestChecksumCalculation: 'WHEN_REQUIRED'` (per `phase-03-videos/TD-02`)
2. Implementar o ciclo multipart: `createMultipartUpload`, `signUploadParts` (URL por parte com `content-length` assinado), `listUploadedParts` (paginado; `null` quando o upload não existe mais) e `completeMultipartUpload` (per `phase-03-videos/TD-02`)
3. Implementar `getObjectSize` (`null` quando ausente), `putObject` e `signGetUrl` com destino `public | internal`, `ResponseContentType` e `ResponseContentDisposition` fixados na assinatura (per `phase-03-videos/TD-08`, `phase-03-videos/TD-10`)
4. Criar `src/storage/storage.module.ts` — fornece e exporta `StorageService`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration: MinIO real — ciclo multipart, tamanho de parte divergente recusado, `Range`, objeto ausente | `src/storage/storage.service.integration-spec.ts` |
| `StorageModule` | Unit: compilation test | `src/storage/storage.module.spec.ts` |

**Dependencies:** SI-03.1 — MinIO e config precisam existir

**Acceptance criteria:**

- PUT em uma URL de parte com exatamente o tamanho assinado retorna `200`; com qualquer outro tamanho retorna `403`
- Após completar o multipart, o objeto tem a soma exata dos tamanhos das partes
- GET com `Range: bytes=0-99` em uma URL assinada retorna `206` com `Content-Range` e 100 bytes
- GET no objeto sem assinatura retorna `403`
- URL assinada para o cliente usa o host de `S3_PUBLIC_ENDPOINT`; URL interna usa o de `S3_ENDPOINT`

---

### SI-03.3 — Criar Entidade Video e Migration

**Description:** Persiste o vídeo ligado ao canal, com o ciclo de status e os campos preenchidos pelo processamento.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` — colunas conforme `### Data Model`, enum `VideoStatus` e `@ManyToOne(() => Channel)` (per `phase-03-videos/TD-07`, `phase-03-videos/TD-09`)
2. Adicionar o lado inverso `@OneToMany(() => Video)` em `src/channels/entities/channel.entity.ts`
3. Gerar a migration `CreateVideos` via `npm run migration:generate` e revisar o SQL
4. Incluir a tabela e o enum de vídeos em `src/test/create-test-data-source.ts` (`cleanAllTables`) e na suíte de migrations

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: constraints, defaults, relação com canal, `size_bytes` acima de 2^31 | `src/videos/entities/video.entity.integration-spec.ts` |
| Migration `CreateVideos` | Integration: apply e revert | `src/database/migrations.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `npm run migration:run` cria a tabela `videos` com colunas, constraints e índices de `### Data Model`; reverter remove a tabela e o enum
- Inserir dois vídeos com o mesmo `public_id` — violação de constraint única
- Inserir vídeo com `channel_id` inexistente — violação de chave estrangeira
- Inserir vídeo sem status — persiste como `draft`
- Persistir `size_bytes` de 10737418240 — lido de volta como o mesmo número

---

### SI-03.4 — Criar VideosService (Cadastro, Acesso e Transições)

**Description:** Concentra as regras do vídeo: criação do rascunho com ID único, quem pode ver o quê e as transições condicionais de status.

**Technical actions:**

1. Criar `src/videos/public-id.util.ts` — `generatePublicId()` com `randomBytes(8).toString('base64url')` (per `phase-03-videos/TD-07`); extrair o reconhecimento de violação única do PostgreSQL de `ChannelsService` para `src/common/database/pg-error.util.ts`, usado pelos dois módulos
2. Criar `src/videos/videos.service.ts` — `createDraft` (nova tentativa com outro ID em colisão), `findOwned` e `findReadable` (per `phase-03-videos/TD-10`)
3. Implementar as transições `markProcessing`, `markReady` e `markError` como `UPDATE ... WHERE status = ...`; `markProcessing` recebe o callback de enfileiramento e o executa dentro da transação (per `phase-03-videos/TD-09`)
4. Adicionar `ChannelsService.findByUserId` e as exceções de vídeo em `src/common/exceptions/domain.exception.ts`, conforme `### Error Catalog`
5. Criar `src/videos/videos.module.ts` e registrá-lo em `AppModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `generatePublicId` | Unit: formato e tamanho | `src/videos/public-id.util.spec.ts` |
| `VideosService` | Unit: retry em colisão, regras de acesso | `src/videos/videos.service.spec.ts` |
| `VideosService` | Integration: transições condicionais, rollback quando o enfileiramento falha | `src/videos/videos.service.integration-spec.ts` |
| `ChannelsService.findByUserId` | Integration: DB contract | `src/channels/channels.service.integration-spec.ts` |
| `VideosModule` | Unit: compilation test | `src/videos/videos.module.spec.ts` |

**Dependencies:** SI-03.3 — entidade

**Acceptance criteria:**

- Criar rascunho cujo ID gerado já existe — persiste com outro `public_id`, sem erro
- `markProcessing` com falha no enfileiramento — o vídeo permanece `draft`
- `markReady` ou `markError` em vídeo que não está `processing` — nenhuma linha alterada
- Vídeo `ready` é encontrado por qualquer leitor; `draft`, `processing` e `error` só pelo dono

---

### SI-03.5 — Criar Fila de Processamento

**Description:** Publica o job de processamento com política de retentativa e deduplicação por vídeo.

**Technical actions:**

1. Criar `src/queue/queue.module.ts` — `BullModule.forRootAsync` a partir de `queueConfig`, com `prefix` (per `phase-03-videos/TD-01`)
2. Criar `src/videos/videos.constants.ts` — nome da fila e do job, limites de upload, formatos aceitos, validade das URLs e política de retentativa (per `phase-03-videos/TD-02`, `phase-03-videos/TD-06`, `phase-03-videos/TD-09`)
3. Criar `src/videos/video-processing.producer.ts` — `enqueue(videoId)` com `jobId` igual ao ID do vídeo, 3 tentativas e backoff exponencial; falha rápida quando o Redis está indisponível (per `phase-03-videos/TD-09`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingProducer` | Integration: Redis real — payload, opções, deduplicação, Redis inacessível | `src/videos/video-processing.producer.integration-spec.ts` |
| `QueueModule` | Unit: compilation test | `src/queue/queue.module.spec.ts` |

**Dependencies:** SI-03.1 — Redis e config

**Acceptance criteria:**

- Enfileirar um vídeo cria um job com o payload de `### Events/Messages`
- Enfileirar o mesmo vídeo duas vezes resulta em um único job
- Com o Redis inacessível, o enfileiramento falha em poucos segundos em vez de ficar pendente

---

### SI-03.6 — Expor Início e Retomada do Upload

**Description:** Cria o rascunho e o upload multipart em uma única chamada e assina as partes sob demanda, inclusive para retomar após uma queda.

**Technical actions:**

1. Criar `src/videos/video-uploads.service.ts` — `start` (rascunho + upload multipart), `signParts` e `getProgress` (per `phase-03-videos/TD-02`)
2. Criar os DTOs `create-video.dto.ts` e `sign-upload-parts.dto.ts` em `src/videos/dto/`, com as regras de `#### Validation Rules`
3. Criar os DTOs de resposta `video-response.dto.ts` e `video-upload-response.dto.ts` em `src/videos/dto/`, com `@ApiProperty`
4. Criar `src/videos/videos.controller.ts` com `POST /videos`, `POST /videos/:publicId/upload/parts` e `GET /videos/:publicId/upload/parts`, documentados em OpenAPI e com limite próprio de 120 requisições por minuto (per `phase-03-videos/TD-02`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadsService` | Unit: cálculo de partes, estados inválidos | `src/videos/video-uploads.service.spec.ts` |
| `VideoUploadsService` | Integration: DB + MinIO reais | `src/videos/video-uploads.service.integration-spec.ts` |
| Rotas de upload | E2E: contrato HTTP, validação, autorização, limite próprio | `test/videos-upload.e2e-spec.ts` |

**Dependencies:** SI-03.2 — storage; SI-03.4 — `VideosService`

**Acceptance criteria:**

- `POST /videos` com arquivo de 10737418240 bytes retorna `201` com `status: "draft"`, `public_id` de 11 caracteres e `part_count: 160`; o rascunho existe no banco
- `POST /videos` com 10737418241 bytes, ou com `content_type` fora da lista, retorna `400` com `VALIDATION_ERROR`
- `POST /videos` sem token retorna `401`
- `POST /videos/:publicId/upload/parts` com até 100 números de parte retorna `200` com uma URL por parte, apontando para o storage e não para a API
- `POST /videos/:publicId/upload/parts` com parte maior que `part_count` retorna `400` com `INVALID_UPLOAD_PART`
- `GET /videos/:publicId/upload/parts` após enviar parte do arquivo lista somente as partes já armazenadas
- As rotas de upload de um vídeo de outro usuário retornam `404` com `VIDEO_NOT_FOUND`
- Mais de 10 chamadas por minuto às rotas de vídeo não retornam `429`

---

### SI-03.7 — Concluir Upload e Enfileirar Processamento

**Description:** Confere as partes, monta o objeto, muda o status e publica o job, de forma segura para repetir em caso de falha.

**Technical actions:**

1. Implementar `complete` em `VideoUploadsService` — exige todas as partes e a soma igual a `size_bytes`; se o upload multipart não existe mais, aceita o objeto já montado com o tamanho esperado (per `phase-03-videos/TD-02`, `phase-03-videos/TD-09`)
2. Encadear `markProcessing` com `VideoProcessingProducer.enqueue`; falha de fila vira `PROCESSING_UNAVAILABLE` com o vídeo ainda em `draft` (per `phase-03-videos/TD-09`)
3. Expor `POST /videos/:publicId/upload/complete`, documentado em OpenAPI

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadsService.complete` | Unit: partes faltando, upload expirado, repetição após falha | `src/videos/video-uploads.service.spec.ts` |
| `VideoUploadsService.complete` | Integration: DB, MinIO e Redis reais | `src/videos/video-uploads.service.integration-spec.ts` |
| Rota de conclusão | E2E: contrato HTTP | `test/videos-upload.e2e-spec.ts` |

**Dependencies:** SI-03.5 — produtor; SI-03.6 — upload iniciado

**Acceptance criteria:**

- `POST /videos/:publicId/upload/complete` com todas as partes enviadas retorna `202` com `status: "processing"` e causa um job na fila com o ID do vídeo
- Com partes faltando retorna `409` com `UPLOAD_INCOMPLETE` e o vídeo permanece `draft`
- Com a fila indisponível retorna `503` com `PROCESSING_UNAVAILABLE`; repetir a chamada com a fila de volta retorna `202`
- Em vídeo que não está `draft` retorna `409` com `UPLOAD_ALREADY_COMPLETED`
- Com upload expirado no storage retorna `410` com `UPLOAD_EXPIRED`

---

### SI-03.8 — Criar FfmpegService

**Description:** Extrai metadados e gera o frame da thumbnail a partir de uma URL, tratando o arquivo como entrada não confiável.

**Technical actions:**

1. Criar `src/video-processing/process-runner.ts` — `spawn` com array de argumentos, tempo limite, captura limitada de saída e erro com o final do stderr (per `phase-03-videos/TD-06`)
2. Criar `src/video-processing/ffmpeg.service.ts` — `probe(url)` com `ffprobe` em JSON; exige faixa de vídeo e duração maior que zero, senão lança `InvalidVideoFileError` (per `phase-03-videos/TD-06`)
3. Implementar `captureFrame(url, seconds)` — JPEG de até 1280px de largura devolvido em memória, sem arquivo temporário (per `phase-03-videos/TD-06`)
4. Aplicar `-format_whitelist` (`mov`, `matroska`) e `-protocol_whitelist` (`http`, `https`, `tcp`, `tls`) nas duas chamadas (per `phase-03-videos/TD-06`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `runProcess` | Unit: código de saída, tempo limite, limite de saída | `src/video-processing/process-runner.spec.ts` |
| `FfmpegService` | Integration: binários reais — MP4, WebM, arquivo inválido, só áudio, playlist maliciosa | `src/video-processing/ffmpeg.service.integration-spec.ts` |

**Dependencies:** SI-03.1 — FFmpeg na imagem; SI-03.2 — URLs assinadas nos testes

**Acceptance criteria:**

- Analisar um MP4 de 2 segundos informa duração próxima de 2, largura, altura e codecs corretos
- Analisar um arquivo de texto, ou um arquivo só com áudio, resulta em erro de vídeo inválido
- Uma playlist HLS renomeada para `.mp4` é recusada e nenhum endereço citado nela é acessado
- O frame gerado é um JPEG com no máximo 1280px de largura

---

### SI-03.9 — Criar Worker de Vídeo

**Description:** Processo separado que consome a fila, processa o vídeo e grava o resultado ou o motivo da falha.

**Technical actions:**

1. Criar `src/video-processing/video-processing.service.ts` — aguarda o commit da conclusão com lock de leitura, ignora vídeo que não está `processing`, extrai metadados, grava a thumbnail em `videos/{videoId}/thumbnail.jpg` e chama `markReady` (per `phase-03-videos/TD-03`, `phase-03-videos/TD-06`, `phase-03-videos/TD-09`)
2. Criar `src/video-processing/video-processing.processor.ts` — `WorkerHost`; vídeo inválido vira `UnrecoverableError`; a falha definitiva, inclusive por job travado, grava `error` com o motivo (per `phase-03-videos/TD-01`, `phase-03-videos/TD-09`)
3. Criar `src/video-processing/video-processing.module.ts`, `src/worker.module.ts` e `src/worker.ts` — contexto Nest sem HTTP e com shutdown gracioso; extrair as opções do TypeORM para `src/database/typeorm.options.ts`, compartilhadas com `AppModule` (per `phase-03-videos/TD-05`)
4. Adicionar os scripts `start:worker` e `start:worker:dev` e o serviço `video-worker` ao `compose.yaml` (per `phase-03-videos/TD-05`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingService` | Integration: DB, MinIO e FFmpeg reais | `src/video-processing/video-processing.service.integration-spec.ts` |
| `VideoProcessingProcessor` | Unit: classificação de falhas | `src/video-processing/video-processing.processor.spec.ts` |
| `VideoProcessingProcessor` | Integration: Redis real — sucesso, retentativa e falha definitiva | `src/video-processing/video-processing.processor.integration-spec.ts` |
| `WorkerModule` | Unit: compilation test | `src/worker.module.spec.ts` |

**Dependencies:** SI-03.5 — fila; SI-03.7 — vídeos em `processing`; SI-03.8 — FFmpeg

**Acceptance criteria:**

- Job de um vídeo válido — o vídeo passa a `ready` com duração, metadados e `thumbnail_key` preenchidos, e a thumbnail existe no storage
- Job de um arquivo que não é vídeo — o vídeo passa a `error` com `INVALID_VIDEO`, sem novas tentativas
- Falha transitória na primeira tentativa — o vídeo continua `processing` e termina `ready` após a retentativa
- Falha em todas as 3 tentativas — o vídeo passa a `error` com `PROCESSING_FAILED`
- Job repetido de um vídeo já `ready` — nada é alterado
- `docker compose up -d` mantém `video-worker` em execução e ele consome jobs publicados pela API

---

### SI-03.10 — Expor Consulta, Streaming, Download e Thumbnail

**Description:** Entrega o vídeo por URL única, com acesso anônimo para vídeos prontos e bytes servidos pelo storage.

**Technical actions:**

1. Criar `src/auth/decorators/optional-auth.decorator.ts` e suportá-lo em `JwtAuthGuard` — sem token segue como anônimo; token presente precisa ser válido (per `phase-03-videos/TD-10`)
2. Criar `src/videos/video-delivery.service.ts` — URLs de streaming, download e thumbnail para vídeos legíveis, com tipo de conteúdo e nome de arquivo fixados na assinatura (per `phase-03-videos/TD-08`, `phase-03-videos/TD-10`)
3. Expor `GET /videos/:publicId`, `/stream`, `/download` e `/thumbnail`, documentados em OpenAPI, com redirecionamento `302` e `Cache-Control: no-store` (per `phase-03-videos/TD-08`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `JwtAuthGuard` | Unit: autenticação opcional | `src/auth/guards/jwt-auth.guard.spec.ts` |
| `VideoDeliveryService` | Unit: vídeo não pronto, nome de arquivo com caracteres especiais | `src/videos/video-delivery.service.spec.ts` |
| Rotas de leitura | E2E: anônimo, dono, outro usuário, `206` no storage | `test/videos-delivery.e2e-spec.ts` |

**Dependencies:** SI-03.2 — assinatura de URLs; SI-03.4 — regras de acesso; SI-03.6 — controller

**Acceptance criteria:**

- `GET /videos/:publicId/stream` anônimo em vídeo `ready` retorna `302`; seguir o destino com `Range: bytes=0-99` retorna `206` com 100 bytes
- `GET /videos/:publicId/download` retorna `302` para uma URL que responde com `Content-Disposition: attachment` e o nome original do arquivo
- `GET /videos/:publicId/thumbnail` retorna `302` para uma imagem JPEG
- `GET /videos/:publicId` anônimo em vídeo `ready` retorna `200` sem chaves de storage nem motivo de erro
- Qualquer uma das rotas, para vídeo não `ready`, retorna `404` com `VIDEO_NOT_FOUND` para anônimo e para outro usuário
- `GET /videos/:publicId/stream` pelo dono em vídeo não `ready` retorna `409` com `VIDEO_NOT_READY`
- `GET /videos/:publicId` com token inválido retorna `401`

---

### SI-03.11 — Validar o Fluxo Completo e Atualizar a Documentação

**Description:** Prova o ciclo de ponta a ponta com a infraestrutura real e alinha a documentação ao código entregue.

**Technical actions:**

1. Criar `test/videos-pipeline.e2e-spec.ts` — API e worker reais: upload multipart de um vídeo gerado, processamento, streaming e download
2. Exportar `openapi.json` via `npm run openapi:export` e adicionar o fluxo de vídeos a `api.http`
3. Atualizar `CLAUDE.md` (raiz) e `nestjs-project/CLAUDE.md` com módulo, endpoints, fila, worker e storage; trocar "TBD" pela fila escolhida em `docs/diagrams/software-arch.mermaid`
4. Atualizar a estratégia de object storage e de fila em `.claude/skills/testing-guide-nestjs-project/references/external-systems.md` e a convenção de `@OptionalAuth()` em `.claude/rules/nestjs-controllers.md`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Fluxo upload → processamento → entrega | E2E: API, worker, DB, Redis, MinIO e FFmpeg reais | `test/videos-pipeline.e2e-spec.ts` |

**Dependencies:** SI-03.9 — worker; SI-03.10 — rotas de leitura

**Acceptance criteria:**

- Um vídeo enviado em partes chega a `ready` sem intervenção e o arquivo baixado é idêntico, byte a byte, ao enviado
- Um arquivo que não é vídeo, enviado pelo mesmo fluxo, chega a `error` e continua invisível para anônimos
- `openapi.json` contém todas as rotas de `### API Contracts`

---

## Technical Specifications

### Data Model

#### Video

Tabela `videos`.

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK, generated | Interno; compõe as chaves no storage |
| public_id | varchar(11) | unique, not null | Identificador da URL (per `phase-03-videos/TD-07`) |
| channel_id | uuid | FK → channels.id, not null | Dono do vídeo |
| title | varchar(100) | not null | Default: nome do arquivo sem extensão |
| status | enum | not null, default `'draft'`, values: `'draft'`, `'processing'`, `'ready'`, `'error'` | per `phase-03-videos/TD-09` |
| original_filename | varchar(255) | not null | Usado só no nome do download |
| content_type | varchar(50) | not null | Um dos formatos aceitos (per `phase-03-videos/TD-06`) |
| size_bytes | bigint | not null | Declarado no início e conferido na conclusão |
| storage_key | varchar(255) | not null | `videos/{id}/original` (per `phase-03-videos/TD-03`) |
| upload_id | varchar | nullable, `select: false` | ID do multipart; nunca exposto |
| thumbnail_key | varchar(255) | nullable | `videos/{id}/thumbnail.jpg`, preenchido ao ficar `ready` |
| duration_seconds | double precision | nullable | Preenchido ao ficar `ready` |
| metadata | jsonb | nullable | `width`, `height`, `video_codec`, `audio_codec`, `container`, `bit_rate`, `frame_rate` |
| processing_error | varchar(50) | nullable | `INVALID_VIDEO` ou `PROCESSING_FAILED`; visível só para o dono |
| created_at | timestamp | not null, auto-generated | |
| updated_at | timestamp | not null, auto-generated | |

**Relations:** Video → Channel (many-to-one, owning side via `channel_id`); Channel → Video (one-to-many)
**Indexes:** `(public_id)` — unique; `(channel_id)`

**Transições de status** (per `phase-03-videos/TD-09`):

| De | Para | Quando |
|----|------|--------|
| — | `draft` | Upload iniciado |
| `draft` | `processing` | Upload concluído e job aceito pela fila |
| `processing` | `ready` | Metadados e thumbnail gravados |
| `processing` | `error` | Arquivo inválido ou tentativas esgotadas |

`ready` e `error` são finais nesta fase. Um upload abandonado permanece `draft`; suas partes são descartadas pela expiração de uploads incompletos do storage: automática no MinIO local (24 horas, que é também o prazo para retomar o envio) e, no S3 de produção, dependente de uma regra de lifecycle `AbortIncompleteMultipartUpload` no bucket (per `phase-03-videos/TD-09`).

---

### API Contracts

Rotas de vídeo têm limite próprio de 120 requisições por minuto por IP em cada rota (per `phase-03-videos/TD-02`). `:publicId` é sempre o `public_id`.

#### POST /videos (SI-03.6)

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Request body:**
- filename: string, required — nome original do arquivo
- content_type: string, required — formato aceito
- size_bytes: integer, required — tamanho exato do arquivo
- title: string, optional — default: `filename` sem extensão

**Response 201:**
- video: object — representação do vídeo (ver GET /videos/:publicId)
- upload: object — `part_size` (integer, 67108864) e `part_count` (integer)

**Error responses:**
- 400 validation error: when the request body fails schema validation
- 401: when the access token is missing or invalid

---

#### POST /videos/:publicId/upload/parts (SI-03.6)

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Request body:**
- part_numbers: integer[], required — de 1 a 100 números, sem repetição

**Response 200:**
- parts: object[] — `part_number` (integer), `size_bytes` (integer, tamanho exato que o PUT deve ter) e `url` (string, PUT direto ao storage)
- expires_in: integer — validade das URLs em segundos (3600)

**Error responses:**
- 400 INVALID_UPLOAD_PART: when a part number is greater than `part_count`
- 400 validation error: when the request body fails schema validation
- 401: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when the video does not exist or belongs to another user
- 409 UPLOAD_ALREADY_COMPLETED: when the video is not `draft`

---

#### GET /videos/:publicId/upload/parts (SI-03.6)

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:**
- part_size: integer
- part_count: integer
- uploaded_parts: object[] — `part_number` (integer) e `size_bytes` (integer) já armazenados

**Error responses:**
- 401: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when the video does not exist or belongs to another user
- 409 UPLOAD_ALREADY_COMPLETED: when the video is not `draft`
- 410 UPLOAD_EXPIRED: when the storage no longer holds the upload

---

#### POST /videos/:publicId/upload/complete (SI-03.7)

**Request headers:**
- Authorization: Bearer <access_token>

**Response 202:** representação do vídeo com `status: "processing"`

**Error responses:**
- 401: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when the video does not exist or belongs to another user
- 409 UPLOAD_INCOMPLETE: when parts are missing
- 409 UPLOAD_ALREADY_COMPLETED: when the video is not `draft`
- 410 UPLOAD_EXPIRED: when the storage no longer holds the upload nor the assembled object
- 503 PROCESSING_UNAVAILABLE: when the queue does not accept the job; the call can be repeated

---

#### GET /videos/:publicId (SI-03.10)

**Request headers:**
- Authorization: Bearer <access_token> — opcional

**Response 200:**
- public_id: string
- title: string
- status: string — `draft`, `processing`, `ready` ou `error`
- content_type: string
- size_bytes: integer
- duration_seconds: number, nullable
- metadata: object, nullable — conforme `### Data Model`
- channel: object — `name` e `nickname`
- processing_error: string, nullable — presente apenas para o dono
- created_at: string (ISO 8601)

**Error responses:**
- 401: when a token is sent and it is invalid
- 404 VIDEO_NOT_FOUND: when the video does not exist, or is not `ready` and the requester is not its owner

---

#### GET /videos/:publicId/stream (SI-03.10)

**Request headers:**
- Authorization: Bearer <access_token> — opcional
- Range — repassado pelo cliente ao storage após o redirecionamento

**Response 302:** `Location` com URL assinada do storage, válida por 6 horas; o storage responde `206 Partial Content` a requisições com `Range`.

**Error responses:**
- 401: when a token is sent and it is invalid
- 404 VIDEO_NOT_FOUND: when the video does not exist, or is not `ready` and the requester is not its owner
- 409 VIDEO_NOT_READY: when the owner requests a video that is not `ready`

---

#### GET /videos/:publicId/download (SI-03.10)

**Request headers:**
- Authorization: Bearer <access_token> — opcional

**Response 302:** `Location` com URL assinada, válida por 6 horas, que responde com `Content-Disposition: attachment` e o nome original do arquivo.

**Error responses:** as mesmas de GET /videos/:publicId/stream

---

#### GET /videos/:publicId/thumbnail (SI-03.10)

**Request headers:**
- Authorization: Bearer <access_token> — opcional

**Response 302:** `Location` com URL assinada, válida por 6 horas, da imagem JPEG.

**Error responses:** as mesmas de GET /videos/:publicId/stream

---

#### Validation Rules — Upload

| Field | Rule |
|-------|------|
| filename | string não vazia, sem caracteres de controle, máximo 255 caracteres |
| content_type | `video/mp4`, `video/quicktime`, `video/webm` ou `video/x-matroska` |
| size_bytes | inteiro, mínimo 1, máximo 10737418240 |
| title | string não vazia, sem caracteres de controle, máximo 100 caracteres |
| part_numbers | 1 a 100 inteiros únicos, mínimo 1 |

---

### Authorization Matrix

| Endpoint | Anonymous | Authenticated | Owner |
|----------|-----------|---------------|-------|
| POST /videos | ✗ | ✓ (cria no próprio canal) | — |
| POST /videos/:publicId/upload/parts | ✗ | ✗ (404) | ✓ |
| GET /videos/:publicId/upload/parts | ✗ | ✗ (404) | ✓ |
| POST /videos/:publicId/upload/complete | ✗ | ✗ (404) | ✓ |
| GET /videos/:publicId — `ready` | ✓ | ✓ | ✓ |
| GET /videos/:publicId — outros status | ✗ (404) | ✗ (404) | ✓ |
| GET /videos/:publicId/stream, /download, /thumbnail — `ready` | ✓ | ✓ | ✓ |
| GET /videos/:publicId/stream, /download, /thumbnail — outros status | ✗ (404) | ✗ (404) | ✗ (409) |

---

### Error Catalog

Formato herdado de `phase-02-auth/TD-07`: `{ statusCode, error, message }`.

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| VIDEO_NOT_FOUND | 404 | Vídeo inexistente ou não visível para quem pede; a mesma resposta nos dois casos |
| VIDEO_NOT_READY | 409 | Dono pede stream, download ou thumbnail antes de `ready` |
| INVALID_UPLOAD_PART | 400 | Número de parte maior que `part_count` |
| UPLOAD_INCOMPLETE | 409 | Conclusão com partes faltando |
| UPLOAD_ALREADY_COMPLETED | 409 | Operação de upload em vídeo que não está `draft` |
| UPLOAD_EXPIRED | 410 | Storage não tem mais o upload nem o objeto montado |
| PROCESSING_UNAVAILABLE | 503 | Fila não aceitou o job; o vídeo continua `draft` |

---

### Events/Messages

#### video.process

Fila `video-processing`.

**Payload:**

```json
{ "videoId": "uuid" }
```

**Producer:** `VideoProcessingProducer` (per `phase-03-videos/TD-01`)
**Consumer:** `VideoProcessingProcessor`, no container `video-worker` (per `phase-03-videos/TD-05`)
**Trigger:** upload concluído, dentro da transação que muda o vídeo para `processing` (per `phase-03-videos/TD-09`)
**Delivery semantics:** at-least-once (per `phase-03-videos/TD-01`); o consumidor é idempotente porque as transições de status são condicionais
**Deduplication:** `jobId` igual ao `videoId`
**Retry:** 3 tentativas com backoff exponencial a partir de 5 segundos (per `phase-03-videos/TD-09`); arquivo inválido não é tentado de novo
**Retention:** job concluído é removido; os 1000 últimos jobs com falha são mantidos para diagnóstico

O payload carrega só o ID: o banco é a fonte dos demais dados, então um job antigo nunca reintroduz valores desatualizados.

---

## Dependency Map

```
SI-03.1 (root)
├── SI-03.2 — depends on SI-03.1 (MinIO e config)
├── SI-03.5 — depends on SI-03.1 (Redis e config)
└── SI-03.8 — depends on SI-03.1 + SI-03.2 (FFmpeg na imagem, URLs assinadas)

SI-03.3 (root)
└── SI-03.4 — depends on SI-03.3 (entidade)

SI-03.2 + SI-03.4
└── SI-03.6 — início e retomada do upload
    ├── SI-03.7 — depends on SI-03.5 + SI-03.6 (fila e upload iniciado)
    └── SI-03.10 — depends on SI-03.2 + SI-03.4 + SI-03.6 (assinatura, acesso, controller)

SI-03.5 + SI-03.7 + SI-03.8
└── SI-03.9 — worker

SI-03.9 + SI-03.10
└── SI-03.11 — fluxo completo e documentação
```

Ordem linear: SI-03.1 → SI-03.2 → SI-03.3 → SI-03.4 → SI-03.5 → SI-03.6 → SI-03.7 → SI-03.8 → SI-03.9 → SI-03.10 → SI-03.11

---

## Deliverables

- [x] SI-03.1 — Preparar Infraestrutura, Dependências e Configuração
- [x] SI-03.2 — Criar StorageModule
- [x] SI-03.3 — Criar Entidade Video e Migration
- [x] SI-03.4 — Criar VideosService (Cadastro, Acesso e Transições)
- [x] SI-03.5 — Criar Fila de Processamento
- [x] SI-03.6 — Expor Início e Retomada do Upload
- [x] SI-03.7 — Concluir Upload e Enfileirar Processamento
- [x] SI-03.8 — Criar FfmpegService
- [x] SI-03.9 — Criar Worker de Vídeo
- [x] SI-03.10 — Expor Consulta, Streaming, Download e Thumbnail
- [x] SI-03.11 — Validar o Fluxo Completo e Atualizar a Documentação

**Full test suites:**

- [x] Unit and integration tests pass (`docker compose exec nestjs-api npm test`)
- [x] E2E tests pass (`docker compose exec nestjs-api npm run test:e2e`)
- [x] Type/compilation check passes (`docker compose exec nestjs-api npx tsc --noEmit`)
- [x] Lint passes (`docker compose exec nestjs-api npm run lint`)
- [x] Project builds successfully (`docker compose exec nestjs-api npm run build`)
