---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 4
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-31T11:31:27-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-31T11:30:31-03:00"
issues:
  - id: AMB-1
    status: open
    summary: "Accepted video formats are not defined"
  - id: DG-1
    status: open
    summary: "Definition of Done is not green on the inherited baseline"
  - id: ICC-1
    status: open
    summary: "Global 10 req/min throttler blocks 10GB uploads and playback"
  - id: OQ-1
    status: open
    summary: "TD-10 pending - read access before visibility exists"
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

- **AMB-1** — "Upload de vídeos com suporte a arquivos de até 10GB" fixes the size but not which formats count as a video. TD-06 and TD-10 both rely on an allowlist (container formats for FFmpeg, content types when signing) that no source defines. Explicit choice: name the accepted formats, in TD-06.

### Missing Decisions

_None._

### Dependency Gaps

- **DG-1** — The phase must close with the full Definition of Done, but the baseline inherited from Fase 02 already fails it before any change: `eslint` reports 150 errors in 11 files, and `src/database/migrations.integration-spec.ts` fails on any already-migrated database (it drops the tables but not `verification_tokens_type_enum`), then leaves its connection open so Jest never exits. Explicit choice: where and how this baseline is repaired.

### Inherited Constraint Conflicts

- **ICC-1** — TD-02 needs up to 160 signed part URLs per 10GB file and TD-08 sends every playback through the API, while `phase-02-auth/TD-08` is implemented as a global guard of 10 requests per minute per IP. Its own rationale scopes the limit to auth endpoints. Explicit choice: how the videos routes relate to that limit.

### Unresolved Open Questions

- **OQ-1** — TD-10 pending — Read Access Before Visibility Exists. Resolution: fill the **Decision:** field of TD-10 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run /plan-validate 03.

### UI Coverage Gaps

_None._

## Resolved Issues

_No issues resolved yet._
