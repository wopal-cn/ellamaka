# Wopal Gateway Responses Protocol Samples

This directory holds the **language-agnostic, executable protocol samples** and **Support Matrix** for Wopal Gateway's public `/v1` API (`GET /v1/models`, `GET /v1/models/raw`, `POST /v1/responses`, `POST /v1/responses/compact`).

## Goals & Reuse Boundary

- **Single source of truth with Gateway Core**: Go conformance tests in `cmd/gateway/protocol_samples_conformance_test.go` and `internal/core/api/conformance_test.go` directly load `manifest.json`, `support-matrix.md`, and every required sample file under this directory. Missing or corrupted required samples fail CI.
- **No runtime version lock**: There is no runtime contract-version field or handshake. Evolution is strictly backward-compatible (optional additive top-level fields only; clients ignore unknown extensions).
- **Independent client reuse**: Clients (such as Ellamaka and DSH) copy the sample files they need together with the source commit/tag provenance into their own repositories and run tests offline without cross-repo CI coupling or a shared package registry.
- **Zero real model inference**: All samples are synthetic fixtures for local protocol validation.

## Directory Layout

- [`manifest.json`](./manifest.json) — Machine-readable index of all required samples, their categories, and the contract points each sample covers.
- [`support-matrix.md`](./support-matrix.md) — Canonical matrix classifying every standard endpoint, catalog field, request field, item type, SSE event, and error code (`Baseline` / `Optional per Route` / `Unsupported`).
- `catalogs/` — Public `GET /v1/models` and `GET /v1/models/raw` response payloads.
- `requests/` — Standard `POST /v1/responses` JSON request payloads.
- `responses/` — Non-streaming `POST /v1/responses` JSON response payloads. `usage` is either a complete standard object or `null`; the object is never missing a required count. The three primary counts (`input_tokens`, `output_tokens`, `total_tokens`) decide it: when all three are known the object publishes, and the three details (`input_tokens_details.cached_tokens`, `input_tokens_details.cache_write_tokens`, `output_tokens_details.reasoning_tokens`) default to `0` when unreported, invalid, or contradictory. Only when a primary count cannot be determined is the whole object `null`, which never means zero. GenerateContent routes publish a complete object with `cache_write_tokens` of `0` because that protocol has no per-call cache-write count.
- `streams/` — Raw `text/event-stream` (`.sse`) wire transcripts emitted by `POST /v1/responses` with `"stream": true`.

The `text-null-usage` JSON and SSE samples show explicit `usage: null` (a primary count was unavailable) while retaining the same text output as the complete-usage examples. Response samples include the standard required and nullable fields; creation events use `usage: null` until the attempt settles. Chat streaming requests ask for usage by default; channels that reject `stream_options.include_usage` can remove it with their request-processing rule.
- `errors/` — Standard JSON error envelopes returned by Core before or outside upstream execution.
