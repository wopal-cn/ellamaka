# Wopal Gateway Public `/v1` Responses Support Matrix

This matrix defines the exact client-facing compatibility scope of Wopal Gateway Core's public `/v1` surface. Clients target this matrix instead of tracking every OpenAI-specific extension.

Status definitions:
- **Baseline**: Supported uniformly by Gateway Core across all healthy routes (HTTP providers and Track B plugins).
- **Optional per Route**: Supported only when the selected route/provider declares or natively supports it; Core enforces capability gates where specified and returns `400 / unsupported_capability` or `400 / unsupported_operation` when explicitly unsupported.
- **Unsupported**: Not provided on public `/v1`; rejected with a structured error envelope rather than emulated locally.

## 1. Endpoints

| Endpoint | Status | Notes |
| --- | --- | --- |
| `GET /v1/models` | Baseline | Aggregated logical model pools (`owned_by: "wopal"`) with top-level capacities, `input_modalities`, `effort.supported_levels`, and optional `capabilities` |
| `GET /v1/models/raw` | Baseline | Physical `<provider>/<model>` routes (`owned_by: <provider>`, optional `protocol`) with identical top-level public schema |
| `POST /v1/responses` | Baseline | Stateless create (`stream: false` JSON and `stream: true` SSE) |
| `POST /v1/responses/compact` | Optional per Route | Allowed only when route explicitly declares `compact: true` (never on non-Responses HTTP protocols) |
| `GET/DELETE /v1/responses/:id`, `POST /v1/responses/:id/cancel`, `/v1/conversations`, public `/v1/responses` WebSocket | Unsupported | No local response store on public `/v1`; Codex private WebSocket lives under `/codex/v1` |

## 2. Public Model Catalog

| Field | Type | Status | Notes |
| --- | --- | --- | --- |
| `id`, `object`, `owned_by` | string | Baseline | Standard OpenAI list entry fields; `id` is an opaque route key |
| `protocol` (`/v1/models/raw` only) | string | Baseline | Physical upstream protocol (`openai-responses`, `openai-chat`, `anthropic-messages`, `gemini`) when applicable |
| `context_window` | integer (optional) | Baseline | Positive saved shared total context capacity (never independent input limit or input+output sum); pool takes minimum and omits if any member is unknown |
| `max_output_tokens` | integer (optional) | Baseline | Positive saved output limit; pool takes minimum and omits if any member is unknown |
| `input_modalities` | `string[]` (optional) | Baseline | Normalized input modalities (`text`, `image`, `file`, `audio`, `video`, plus any preserved upstream tokens), `[]` when known-empty across all pool members, omitted when unknown |
| `effort.supported_levels` | `string[]` | Baseline | Always the fixed ordered 7-level contract: `["none","minimal","low","medium","high","xhigh","max"]` |
| `capabilities.compact` | boolean (optional) | Optional per Route | False on non-Responses HTTP protocols; tri-state across pools; omitted when unknown |
| `capabilities.temperature` | boolean (optional) | Optional per Route | Tri-state across pools; omitted when unknown |
| `capabilities.top_p` | boolean (optional) | Optional per Route | Tri-state across pools; omitted when unknown |
| `wopal`, `capabilities.prompt_cache_key`, `max_input_tokens`, `output_modalities`, `contract`, `reasoning.default` | — | Unsupported | Never emitted on public catalogs; entire `capabilities` object is omitted when `compact`, `temperature`, and `top_p` are all unknown |

## 3. Request Fields (`POST /v1/responses`)

| Field | Status | Notes |
| --- | --- | --- |
| `model` | Baseline | Exact pool name, `<provider>/<model>`, or `<provider>/<alias>` |
| `input` (string or item array) | Baseline | Stateless conversation history replay |
| `instructions` | Baseline | System/developer instructions |
| `stream` | Baseline | Boolean (`false` JSON, `true` SSE) |
| `store` | Baseline (`false` / omitted) | `store: false` supported everywhere; `store: true` is Unsupported on public `/v1` (`400 / unsupported_capability`) |
| `max_output_tokens` | Baseline | Budget-first conflict handling raises outbound limit when mapped thinking budget requires it |
| `reasoning.effort` | Baseline | Accepts all 7 standard values (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`) regardless of model metadata; invalid values return `400 / unsupported_reasoning_effort` |
| `reasoning.summary` | Optional per Route | Optional return hint (e.g. `"auto"`); never forces thinking when `reasoning.effort` is omitted |
| `include` (`["reasoning.encrypted_content"]`) | Optional per Route | Preserves real replayable reasoning signatures/encrypted payloads when upstream provides them; never fabricates |
| `tools` (function tools), `tool_choice`, `parallel_tool_calls` | Baseline | Function calling and parallel tool calls with stable `call_id` pairing |
| `text.format` (`type: "text"`) | Baseline | Plain text output |
| `text.format` (`type: "json_schema"`) | Optional per Route | Enforced by route `structuredOutput` capability gate |
| `temperature` | Optional per Route | Rejected with `400 / unsupported_capability` only when route explicitly declares `false`; allowed when `true` or unknown |
| `top_p` | Optional per Route | Rejected with `400 / unsupported_capability` only when route explicitly declares `false`; allowed when `true` or unknown |
| `prompt_cache_key` | Baseline | Accepted on all routes; omitted/`null`/whitespace-only acts as no key; non-string returns `400 / invalid_prompt_cache_key`; affinity preserves `X-Session-ID > metadata.session_id > prompt_cache_key`; forwarded natively only on Responses/Chat/Plugin candidates with explicit saved `capabilities.prompt_cache_key: true` and stripped/omitted otherwise (never sent on Anthropic or Gemini) |
| `previous_response_id` | Optional per Route | Allowed only on routes declaring native state passthrough |
| `background`, built-in server tools (`web_search`, `file_search`, `code_interpreter`) | Unsupported | Rejected when route does not declare support |

## 3a. Response `usage` (`POST /v1/responses`)

| Field | Status | Notes |
| --- | --- | --- |
| `usage` | Baseline | Present on every terminal Create response; may be `null` |
| `usage.input_tokens`, `usage.output_tokens`, `usage.total_tokens` | Baseline when `usage` is non-null | Required together with both detail objects |
| `usage.input_tokens_details.cached_tokens`, `usage.input_tokens_details.cache_write_tokens` | Baseline when `usage` is non-null | Cache read and write counts |
| `usage.output_tokens_details.reasoning_tokens` | Baseline when `usage` is non-null | Reasoning share of the output |
| `usage.input_tokens_details.cache_write_tokens_details` | Optional | Emitted only when both `ttl_30m_tokens` and `ttl_12h_tokens` are reliable and sum to the write total |

A non-`null` `usage` always carries all six required counts as integers. The three primary counts (input, output, total) decide publication: when all three are determinable the object publishes, and the three details (cache read, cache write, reasoning) default to `0` when unreported, invalid, or contradictory. Only when a primary count cannot be determined is the whole object `null`; `null` never means zero and never changes the generated output. GenerateContent has no per-call cache-write count, so its `cache_write_tokens` is `0` while the primary counts still publish. The indexed JSON and SSE `text-null-usage` samples illustrate the `null` case (primary count unavailable) alongside the complete-usage text examples. Chat streaming requests usage by default; a channel that rejects the option can remove it using request-processing rules.

```json
{
  "usage": {
    "input_tokens": 1000,
    "input_tokens_details": { "cached_tokens": 0, "cache_write_tokens": 0 },
    "output_tokens": 200,
    "output_tokens_details": { "reasoning_tokens": 0 },
    "total_tokens": 1200
  }
}
```

## 4. Input & Output Item Types

| Item / Content Type | Direction | Status | Notes |
| --- | --- | --- | --- |
| `message` (`role`: `user` / `assistant` / `system` / `developer`) | Input & Output | Baseline | Standard text messages; `developer` input messages adapt per candidate protocol and provider `supportsDeveloperRole` setting (`responses`: `system` when `false`, `developer` otherwise; `chat`: `developer` only when `true`, `user` otherwise; `anthropic`: top-level `system`; `gemini`: leading `systemInstruction`, mid-conversation `user`) without altering other roles, content, or tool replay |
| `input_text` / `output_text` | Input / Output | Baseline | Text content parts |
| `input_image` | Input | Optional per Route | Rejected with `400 / unsupported_capability` when route vision is explicitly `false` |
| `input_file` | Input | Optional per Route | Enforced by route capability gate |
| `reasoning` (`summary[]` + optional `encrypted_content`) | Input & Output | Baseline (replay) / Optional (production) | Emitted only when upstream returns real reasoning; never fabricated; safe replay across protocols |
| `function_call` & `function_call_output` | Output & Input | Baseline | Exact `call_id` pairing, single and parallel calls |
| `compaction` (`/v1/responses/compact`) | Output & Input | Optional per Route | Only on routes declaring `compact: true` |

## 5. Streaming SSE Events (`stream: true`)

| Event (`event:` / `data.type`) | Status | Notes |
| --- | --- | --- |
| `response.created` | Baseline | First event, `sequence_number: 0` |
| `response.in_progress` | Baseline | Optional lifecycle progress event |
| `response.output_item.added` / `response.output_item.done` | Baseline | Paired per `output_index` with stable `item.id` |
| `response.content_part.added` / `response.content_part.done` | Baseline | Paired per `output_index` and `content_index` |
| `response.output_text.delta` / `response.output_text.done` | Baseline | Incremental assistant text chunks |
| `response.reasoning_summary_part.added` / `response.reasoning_summary_part.done` | Optional per Route | Emitted only when real reasoning summary is produced |
| `response.reasoning_summary_text.delta` / `response.reasoning_summary_text.done` | Optional per Route | Incremental reasoning summary chunks |
| `response.function_call_arguments.delta` / `response.function_call_arguments.done` | Baseline | Incremental JSON argument chunks per function call item |
| `response.completed` | Baseline | Terminal success event containing complete `response` (`output`, `usage`); `usage` is the full six-count object or `null` |
| `response.incomplete` | Baseline | Terminal truncation event (e.g. `incomplete_details.reason: "max_output_tokens"`) |
| `response.failed` / `error` | Baseline | Native upstream `response.failed` keeps its own error; a gateway-detected mid-stream truncation emits the standard `error` event with `code`/`message`/`param` |

## 6. Standard Error Codes

| HTTP Status | `error.code` | Status | Trigger |
| --- | --- | --- | --- |
| 400 | `invalid_json` / `invalid_model` / `invalid_stream` / `invalid_reasoning` | Baseline | Malformed JSON, missing `model`, or invalid parameter types |
| 413 | `request_too_large` | Baseline | Request body exceeds Core 16 MiB public `/v1` limit |
| 400 | `unsupported_reasoning_effort` | Baseline | `reasoning.effort` outside the 7 canonical standard levels |
| 400 | `invalid_prompt_cache_key` | Baseline | Non-string, non-null `prompt_cache_key` on `POST /v1/responses` |
| 400 | `unsupported_capability` | Baseline | Explicitly unsupported `temperature`, `top_p`, `vision`, `structuredOutput`, `compact`, `store: true`, etc. |
| 400 | `unsupported_operation` | Baseline | Operation unsupported by selected protocol/engine |
| 401 | `invalid_api_key` | Baseline | Missing or invalid bearer token when Gateway API key is configured |
| 404 | `model_route_unavailable` | Baseline | Unknown, disabled, or removed model route |
