# Wopal Gateway Responses Protocol Samples

This directory holds the **language-agnostic, executable protocol samples** and **Support Matrix** for Wopal Gateway's public `/v1` API (`GET /v1/models`, `GET /v1/models/raw`, `POST /v1/responses`, `POST /v1/responses/compact`).

## Goals & Reuse Boundary

- **Single source of truth with Gateway Core**: Go conformance tests in `cmd/gateway/protocol_samples_conformance_test.go` and `internal/core/api/conformance_test.go` directly load `manifest.json`, `support-matrix.md`, and every required sample file under this directory. Missing or corrupted required samples fail CI.
- **No runtime version lock**: There is no `wopal.contract` field or runtime handshake. Evolution is strictly backward-compatible (optional additive fields only; clients ignore unknown extensions).
- **Independent client reuse**: Clients (such as Ellamaka and DSH) copy the sample files they need together with the source commit/tag provenance into their own repositories and run tests offline without cross-repo CI coupling or a shared package registry.
- **Zero real model inference**: All samples are synthetic fixtures for local protocol validation.

## Directory Layout

- [`manifest.json`](./manifest.json) — Machine-readable index of all required samples, their categories, and the contract points each sample covers.
- [`support-matrix.md`](./support-matrix.md) — Canonical matrix classifying every standard endpoint, catalog field, request field, item type, SSE event, and error code (`Baseline` / `Optional per Route` / `Unsupported`).
- `catalogs/` — Public `GET /v1/models` and `GET /v1/models/raw` response payloads.
- `requests/` — Standard `POST /v1/responses` JSON request payloads.
- `responses/` — Non-streaming `POST /v1/responses` JSON response payloads.
- `streams/` — Raw `text/event-stream` (`.sse`) wire transcripts emitted by `POST /v1/responses` with `"stream": true`.
- `errors/` — Standard JSON error envelopes returned by Core before or outside upstream execution.
