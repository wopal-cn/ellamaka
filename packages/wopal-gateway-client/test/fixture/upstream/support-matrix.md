# Wopal Gateway Public `/v1` Responses Support Matrix

This matrix defines the exact client-facing compatibility scope of Wopal Gateway Core's public `/v1` surface. Clients target this matrix instead of tracking every OpenAI-specific extension.

Status definitions:
- **Baseline**: Supported uniformly by Gateway Core across all healthy routes (HTTP providers and Track B plugins).
- **Optional per Route**: Supported only when the selected route/provider declares or natively supports it; Core enforces capability gates where specified and returns `400 / unsupported_capability` or `400 / unsupported_operation` when explicitly unsupported.
- **Unsupported**: Not provided on public `/v1`; rejected with a structured error envelope rather than emulated locally.

## 1. Endpoints

| Endpoint | Status | Notes |
| --- | --- | --- |
| `GET /v1/models` | Baseline | Aggregated logical model pools (`owned_by: "wopal"`) with `wopal` extension |
| `GET /v1/models/raw` | Baseline | Physical `<provider>/<model>` routes (`owned_by: <provider>`, optional `protocol`) with identical `wopal` schema |
| `POST /v1/responses` | Baseline | Stateless create (`stream: false` JSON and `stream: true` SSE) |
| `POST /v1/responses/compact` | Optional per Route | Allowed only when route explicitly declares `compact: true` (never on non-Responses HTTP protocols) |
| `GET/DELETE /v1/responses/:id`, `POST /v1/responses/:id/cancel`, `/v1/conversations`, public `/v1/responses` WebSocket | Unsupported | No local response store on public `/v1`; Codex private WebSocket lives under `/codex/v1` |

## 2. Public Model Catalog (`data[].wopal`)

| Field | Type | Status | Notes |
| --- | --- | --- | --- |
| `id`, `object`, `owned_by` | string | Baseline | Standard OpenAI list entry fields; `id` is an opaque route key |
| `protocol` (`/v1/models/raw` only) | string | Baseline | Physical upstream protocol (`openai-responses`, `openai-chat`, `anthropic-messages`, `gemini`) when applicable |
| `wopal.context_window` | integer (optional) | Baseline | Positive saved context window; pool takes minimum and omits if any member is unknown |
| `wopal.max_output_tokens` | integer (optional) | Baseline | Positive saved output limit; pool takes minimum and omits if any member is unknown |
| `wopal.input_modalities` | `string[]` (optional) | Baseline | Normalized input modalities (`text`, `image`, `file`, `audio`, `video`, plus any preserved upstream tokens; legacy `vision` maps to `["text", "image"]`/`["text"]`), omitted when unknown (pool intersection across routable members) |
| `wopal.reasoning.efforts` | `string[]` | Baseline | Always the fixed ordered 7-level contract: `["none","minimal","low","medium","high","xhigh","max"]` |
| `wopal.capabilities.compact` | boolean (optional) | Optional per Route | False on non-Responses HTTP protocols; tri-state across pools; omitted when unknown |
| `wopal.capabilities.temperature` | boolean (optional) | Optional per Route | Tri-state across pools; omitted when unknown |
| `wopal.capabilities.top_p` | boolean (optional) | Optional per Route | Tri-state across pools; omitted when unknown |
| `wopal.capabilities.prompt_cache_key` | boolean (optional) | Optional per Route | Tri-state across pools; omitted when unknown |
| `wopal.contract`, `wopal.reasoning.default` | — | Unsupported | Never emitted; clients own Default preference and ignore unknown extensions |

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
| `prompt_cache_key` | Optional per Route | Rejected with `400 / unsupported_capability` only when route explicitly declares `false`; allowed when `true` or unknown |
| `previous_response_id` | Optional per Route | Allowed only on routes declaring native state passthrough |
| `background`, built-in server tools (`web_search`, `file_search`, `code_interpreter`) | Unsupported | Rejected when route does not declare support |

## 4. Input & Output Item Types

| Item / Content Type | Direction | Status | Notes |
| --- | --- | --- | --- |
| `message` (`role`: `user` / `assistant` / `system` / `developer`) | Input & Output | Baseline | Standard text messages |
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
| `response.completed` | Baseline | Terminal success event containing complete `response` (`output`, `usage`) |
| `response.incomplete` | Baseline | Terminal truncation event (e.g. `incomplete_details.reason: "max_output_tokens"`) |
| `response.failed` / `error` | Baseline | Mid-stream upstream failure or truncation error event |

## 6. Standard Error Codes

| HTTP Status | `error.code` | Status | Trigger |
| --- | --- | --- | --- |
| 400 | `invalid_json` / `invalid_model` / `invalid_stream` / `invalid_reasoning` | Baseline | Malformed JSON, missing `model`, or invalid parameter types |
| 413 | `request_too_large` | Baseline | Request body exceeds Core 16 MiB public `/v1` limit |
| 400 | `unsupported_reasoning_effort` | Baseline | `reasoning.effort` outside the 7 canonical standard levels |
| 400 | `unsupported_capability` | Baseline | Explicitly unsupported `temperature`, `top_p`, `prompt_cache_key`, `vision`, `structuredOutput`, `compact`, `store: true`, etc. |
| 400 | `unsupported_operation` | Baseline | Operation unsupported by selected protocol/engine |
| 401 | `invalid_api_key` | Baseline | Missing or invalid bearer token when Gateway API key is configured |
| 404 | `model_route_unavailable` | Baseline | Unknown, disabled, or removed model route |
