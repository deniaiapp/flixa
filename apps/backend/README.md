# Flixa Backend

The Flixa API: agent endpoints (Responses, Chat Completions, Anthropic Messages) for Flixa's clients, with its accounts, plans and usage. Every model is served through [Deni AI API](https://api.deniai.app), which routes each one on: OpenAI models (GPT-6.3 Astra, GPT-6.2 Astra and Sol among them) and DeepSeek to their gateway, Anthropic models to Anthropic's own API. Claude models are served on `POST /v1/messages`, in Anthropic's format, and on `POST /v1/agent/responses`, which converts a Responses request to a Messages request and Claude's reply back. Chat Completions and `/v1/agent/responses/compact` refuse them (400 `unsupported_endpoint`; a Flixa client, which only an older version does this, gets 403 `client_update_required`, shown as an update prompt).

Built with **TypeScript**, **Hono**, and **Node.js**.

## Features

- OpenAI-compatible API structure
- One upstream, Deni AI API, for every model
- Streaming support (Server-Sent Events)
- Request validation
- Error handling in OpenAI format
- TypeScript for type safety
- Hono web framework (fast & lightweight)
- Node.js 26+ runtime (TypeScript run via `tsx`, production bundle via esbuild)

## Prerequisites

- [Node.js](https://nodejs.org) 26 or newer
- [pnpm](https://pnpm.io) 12

## Installation

The backend lives in `apps/backend` of the Flixa monorepo. Install from the repository
root (one lockfile for the workspace), then run the commands below from `apps/backend`:

```bash
pnpm install
cd apps/backend
```

The Docker image is built from the repository root:

```bash
docker build -f apps/backend/Dockerfile -t flixa-backend .
```

### API Endpoint

#### POST `/v1/agent/chat/completions`

OpenAI-style agent endpoint (Deni AI API's `/v1/chat/completions`).

**Request Body:**

```json
{
  "model": "openai/gpt-4",
  "messages": [
    {
      "role": "user",
      "content": "Hello, how are you?"
    }
  ],
  "stream": false,
  "temperature": 0.7,
  "max_tokens": 1000
}
```

**Note:** `model` is a Flixa model id (`GET /v1/models`), such as `openai/gpt-6-luna`. Claude models (`anthropic/…`) are refused here with 400 `unsupported_endpoint` (403 `client_update_required` for an older Flixa client): use `POST /v1/messages` or `POST /v1/agent/responses`.

#### POST `/v1/agent/responses` with a Claude model

A Responses request whose `model` is a Claude model is sent to Anthropic as a Messages request, and Claude's reply (or its stream) comes back as a Responses response, with the same events, items and usage fields as for any other model. The conversion (`utils/agent/claudeResponsesRequest.ts`, `claudeResponsesOutput.ts`) depends only on the request and is append-only: a conversation that grows by appended input items converts to the same system prompt, tools and messages as before, followed by the new ones. Anthropic's prompt cache and Claude's thinking are bound to exactly that prefix.

- `instructions` and the system/developer messages before the first other item are the system prompt. A later one stays where it is, as user text in `<system>` tags.
- Message content: text, `input_image` (a URL or a `data:` URL) and `input_file` (PDF or text). `function_call` / `function_call_output` and `custom_tool_call` / `custom_tool_call_output` are Claude's tool use and results; a call with no output in the input is answered with an error result.
- Tools: `function` and `custom` tools, also inside a `namespace` tool or an `additional_tools` item. OpenAI's hosted tools (`web_search`, shell, …) are left out. `tool_choice: "none"` is kept; `"required"` and a named function become `auto` (Claude's current models refuse a forced call). `parallel_tool_calls: false` is kept.
- `reasoning.effort` is Claude's effort (`none` and `minimal` as `low`); thinking is adaptive, with its summary returned in reasoning items. Each reasoning item carries Claude's thinking block in `encrypted_content`: hand the items back unchanged, as `include: ["reasoning.encrypted_content"]` clients already do. Reasoning items of another model are left out, as Claude's are from a request for another model. If the history before a thinking block changed (a compaction, an edited turn), Claude drops that thinking and carries on.
- A stream that has nothing to report for 15 seconds, as while Claude Opus 5.6 or Claude Sonnet 5.6 thinks, repeats `response.in_progress`, so a client's idle timer does not end it.
- `text.format` of type `json_schema` is Claude's structured output. `max_output_tokens` is `max_tokens` (64,000 when streaming and 16,000 otherwise if unset, never above the model's limit). `temperature` and `top_p` are not passed on.
- `previous_response_id` is refused (400 `unsupported_parameter`): nothing is stored, so send the conversation in `input`.
- Usage is metered on Anthropic's numbers. The response reports them the Responses way: `input_tokens` includes `input_tokens_details.cached_tokens` and `cache_write_tokens`.
- A reply cut at the output limit is `incomplete` (`max_output_tokens`), a declined one `incomplete` (`content_filter`). A stream that breaks ends with `response.failed`.

#### POST `/v1/messages`

Anthropic Messages API endpoint (Claude Code, and the Flixa clients for Claude). Also reachable as `/v1/agent/messages` and `/v1/agent/v1/messages`, for clients whose base URL is the agent base. The request goes to Deni AI API's `/v1/messages` as it is, apart from the model id (the catalog id), dropped model-selecting fields (`fallbacks`, `models`, `preset`, `route`), refused tools that run another model (`advisor_*`, a `model` field), and automatic prompt caching. Accepts the Flixa key as `Authorization: Bearer` or `x-api-key`.

**Request Body (Anthropic format):**

```json
{
  "model": "claude-3-5-sonnet-20240620",
  "max_tokens": 1024,
  "messages": [{ "role": "user", "content": "Hello from Claude Code" }]
}
```

**Response (Non-streaming):**

```json
{
  "id": "chatcmpl-123",
  "object": "chat.completion",
  "created": 1677652288,
  "model": "gpt-4",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "Agent response..."
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 10,
    "completion_tokens": 10,
    "total_tokens": 20
  }
}
```

**Streaming Response:**

Set `"stream": true` in the request body. The response will be sent as Server-Sent Events (SSE).

#### POST `/v1/agent/search`

The web search behind the agent's `WebSearch` tool. Any plan may use it, from the clients
its plan may use.

```json
{ "query": "hono streaming helper", "num_results": 5 }
```

`num_results` (1 to 10, default 5), `max_characters` (page text with each result, 200 to
20000), and `include_domains` or `exclude_domains` (up to 50 names, not both) are
optional. The response has the pages, best match first, and what the search took from the
user's usage:

```json
{
  "object": "search",
  "query": "hono streaming helper",
  "results": [
    {
      "title": "Streaming Helper",
      "url": "https://hono.dev/docs/helpers/streaming",
      "published_date": null,
      "text": "..."
    }
  ],
  "usage": { "units": 24000, "unit": "units" }
}
```

The search runs on Deni AI API (`POST /v1/search`, with `DENI_AI_API_KEY`), which answers
with what it cost in dollars; that cost is charged at the rate of the usage tiers (1M
units = $0.50). The expected cost is reserved before the search and the real one settled
after it, like a model request, and a search that fails costs nothing. Errors:
`invalid_parameter` (400), `USAGE_LIMIT_EXCEEDED` (429), `upstream_error` (502, 504) and
`search_unavailable` (503: no `DENI_AI_API_KEY` here, or no search on Deni AI API).

## Environment Variables

Create a `.env` file:

```
PORT=3000
DENI_AI_API_KEY=deni_your_deni_ai_api_key_here
# DENI_AI_API_BASE_URL=https://api.deniai.app/v1
# Optional performance safeguards
FLIXA_UPSTREAM_TIMEOUT_MS=120000
FLIXA_USAGE_FINALIZE_ASYNC=false
ACCESS_LOG_ENABLED=false
CLIENT_SIGNAL_ALLOWED_LOG_ENABLED=false
# Local development only: bypass Flixa API/admin auth and related limits
# FLIXA_AUTH_DISABLED=true
```

`DENI_AI_API_KEY` is the key of every model and of `/v1/agent/search`: `/v1/agent/chat/completions` goes to Deni AI API's `/v1/chat/completions`, `/v1/agent/responses` to `/v1/responses` (a Claude model: to `/v1/messages`, converted), `/v1/agent/responses/compact` to `/v1/responses/compact` (OpenAI models only), and `/v1/messages` to `/v1/messages` (Claude models; the model as its catalog id, the client's `anthropic-*` headers passed on). On both Claude paths the backend adds a top-level prompt-cache mark when the client set none (`FLIXA_PROMPT_CACHE`), which Deni AI API passes on unchanged. Without the key, every model answers 500 (`missing_provider_key`).

`FLIXA_UPSTREAM_TIMEOUT_MS` is an upstream connect/idle timeout. Streaming
requests refresh it whenever a chunk arrives, so a healthy long-running stream
is not cut off by total duration. Set it to `0` to disable it.
`FLIXA_USAGE_FINALIZE_ASYNC=true` returns token-metered responses without waiting
for settlement. The estimated usage remains reserved until settlement completes.

### Admin logs

After signing in at `/admin/login`, use `/admin/logs` to view:

- **API errors:** recent `/v1` responses with status `400` or higher. Filter by
  time range, path, status, and error code. Entries include the method, path
  (without its query string), status, duration, and short error identifiers.
  Request headers, API keys, and response bodies are not stored in this view.
- **Client signals:** client access decisions with summarized headers under
  “Show headers.” Filter by time range, path, outcome, or user ID.

Each view has its own in-memory buffer of 2,000 entries per instance by default.
Restarting the backend clears them. `ACCESS_LOG_ENABLED=false` and
`CLIENT_SIGNAL_ALLOWED_LOG_ENABLED=false` reduce console output without turning
these buffers off. `/admin/lookup` redirects to the Client signals view; the
protected `/admin/lookup/api` endpoint remains available for existing scripts,
including filtering by redacted API key fingerprint.

### Database

Flixa uses the Deni AI Postgres database (`DENI_DATABASE_URL`). Its own tables live
in the `flixa` schema and are defined with Drizzle in `utils/deni/schema/flixa.ts`:
`ban`, `silent_ban_rule`, `silent_ban_hit`, and `usage_reservation`. Deni AI's tables
in `public` are owned and migrated by deni-ai; `utils/deni/schema/deni.ts` declares
only the columns Flixa queries, so keep it in sync with deni-ai's schema by hand.
Query with `getDeniDb()` (Drizzle) or `getDeniPool()` (raw SQL) from `utils/deni/db.ts`.

```bash
pnpm run db:generate   # after editing utils/deni/schema/flixa.ts
pnpm run db:migrate    # applies migrations/ to DENI_DATABASE_URL (.env)
```

Drizzle-kit only manages the `flixa` schema (its journal is
`flixa.__drizzle_migrations`), and deni-ai's only manages `public`. The runtime role
needs no `CREATE` permission: `USAGE` on schema `flixa` plus DML on its tables and on
the Deni AI tables Flixa uses. Flixa's tables reference `public."user"` with
`ON DELETE CASCADE`, so deleting a Deni AI account deletes its Flixa rows.

#### Moving an existing deployment to the `flixa` schema

Releases before the `flixa` schema created `public.flixa_ban`,
`public.flixa_silent_ban_rule`, `public.flixa_silent_ban_hit`, and
`public.flixa_usage_reservation` at runtime. Migration `0000_flixa_schema` moves them
into `flixa`, renames their constraints and indexes, and deletes rows whose account
no longer exists (the new foreign keys would reject them). An old instance that
starts after the move would recreate empty `public.flixa_*` tables and write bans
there, so:

1. Deploy, then let all old instances stop.
2. Right after that, run `pnpm run db:migrate`. Until it finishes, the new
   instances cannot read `flixa.ban` and reject authenticated requests (ban
   checks fail closed with 503).

If `public.flixa_*` tables reappear after the move, an old instance was still
running: copy their rows into `flixa.*` and drop them.

### Quota reservation and interrupted streams

Requests atomically reserve estimated usage units (weighted tokens; 1M units =
$0.50 of the shared monthly pool) in `usage_quota.used` before contacting a
provider. Quota rows, Flixa's `product_usage` rows, and the usage endpoint's
`unit` field all use `units`. The estimate includes the supplied output limit,
or the model catalog's maximum output (16,384 tokens when unavailable). Requests
whose estimate does not fit the remaining allowance receive 429; use a smaller
output limit or wait for in-flight requests to finish. The usage endpoint includes
active reservations in `used`.

Successful responses replace the reservation with provider-reported usage.
Rejected upstream requests refund it. Interrupted streams preserve reported usage
and estimate missing input/output from request content and received text, reasoning,
and tool-argument deltas. UTF-8 bytes / 4 is an approximation; cached history,
media, and hidden reasoning may differ, so this is not an exact provider-token
cap. Actual usage above an estimate is still recorded and blocks subsequent work.

Receipts in `flixa.usage_reservation` make settlement idempotent and prevent old
refunds from affecting a newly reset month or tier. On process termination or a DB
settlement failure, the reserved estimate remains charged; outstanding receipts
are retained for reconciliation. Do not blindly delete/refund them: provider work
may already have completed. Receipt IDs are included in settlement failure logs.
The accounting regression tests use an isolated PostgreSQL/WASM database and never
connect to `DENI_DATABASE_URL`.

### Client IPs and reverse proxies

IP rate limits, admin audit logs, and `ADMIN_IP_ALLOWLIST` use the actual socket
peer (Node's `socket.remoteAddress`) by default. Forwarded headers are ignored unless that peer matches
`TRUSTED_PROXY_IPS` (comma-separated exact IPv4/IPv6 addresses or CIDRs).

For a local reverse proxy, for example:

```env
TRUSTED_PROXY_IPS=127.0.0.1,::1
CLIENT_IP_HEADER=x-forwarded-for
```

Use the actual proxy addresses in your deployment. The default `x-forwarded-for`
chain is walked from right to left through trusted proxies, stopping at the first
untrusted hop. `CLIENT_IP_HEADER=x-real-ip` or `cf-connecting-ip` is also supported,
but only configure these when the trusted proxy overwrites that header. If trust
is not configured behind a proxy, clients share that proxy's IP rate-limit bucket.
This setting identifies trusted infrastructure; it does not require end users to
have fixed IPs or enable the optional admin allowlist.

Basic authentication on every protected admin route shares the same IP attempt
bucket as `POST /admin/login`. Valid cookie sessions do not consume that bucket.

### Codex custom provider

Codex only sends `Authorization: Bearer` when the provider has `env_key` or
`requires_openai_auth = true`. If both are unset, Codex assumes the provider
needs no auth and POSTs `/v1/agent/responses` with no key — this backend
returns `401 missing_api_key`.

```toml
model = "gpt-5.6-luna"
model_provider = "flixa"

[model_providers.flixa]
name = "Flixa"
base_url = "https://YOUR_FLIXA_HOST/v1/agent"
wire_api = "responses"
env_key = "FLIXA_API_KEY"
requires_openai_auth = false

# Windows Codex TUI (Start menu / shortcut) often cannot see a PowerShell $env:.
# http_headers is sent on every request without an environment variable.
[model_providers.flixa.http_headers]
Authorization = "Bearer deni_..."
```

```bash
export FLIXA_API_KEY="deni_..."
```

On Windows the file is `%USERPROFILE%\.codex\config.toml`. Restart Codex TUI
after saving. A `codex-tui` 401 with `hasAuthorization: false` means this
provider block is missing or the process has an empty `FLIXA_API_KEY`.

Do not point the built-in `openai` provider at Flixa via `openai_base_url`
unless you also send a Deni API key. ChatGPT login tokens are not Flixa keys.

### Education accounts

An account with a verified email on a restricted educational domain (`.edu`,
`.ac.jp`, `.ac.uk`, and the rest of `utils/deni/education.ts`, kept in sync with
Deni AI's sign-up allowlist) is treated as Go at no charge when it has no paid
or team plan, matching Deni AI. Guest accounts never qualify.

### Client access policy

After an API key is validated, `middleware/validateAgentAuth.ts` checks which
client sent the request (`utils/deni/clientSignal.ts`):

- **Free and Go:** only Codex, Claude Code, OpenCode, Zed, and Flixa may call the
  API. Legacy AI SDK User-Agents (`ai/…`, `ai-sdk…`) get a `403
  client_update_required`; any other client gets a `403 missing_client_signal`
  (`type: insufficient_plan`, with `tier` and `upgradeUrl`) that says Plus or
  higher can use other apps. Neither bans the account. These are logged as
  `legacy_update_required` and `missing_rejected`.
- **Plus, Pro, and Pro for Teams:** any client may call the API, including
  external apps built on the AI SDK. These requests are logged with the
  `plan_allowed` outcome in the Client signals view at `/admin/logs`.
- **Every plan:** existing bans and admin silent-ban rules still apply, and
  banned accounts keep getting the generic `403 service_unavailable` message,
  which does not say why. If the
  plan cannot be read, the request fails with `503 db_error`; nobody is banned
  because of an unknown plan.

Set `FLIXA_AUTH_DISABLED=true` only for local development when you need to test
upstream requests without a Deni API key or database-backed account. It
bypasses Flixa API-key authentication, client-signal and ban enforcement,
billing/tier/quota checks, rate limits, and `/admin` authentication. Request
shape validation and upstream provider credentials are still required. The
server logs a prominent warning when this mode is enabled; never enable it on
an internet-facing or production instance. Optionally set
`FLIXA_AUTH_DISABLED_USER_ID` to choose the synthetic user id used internally.

## Supported Models

The models are Flixa's own list (`utils/agent/models.ts`, `GET /v1/models`); each must also be in Deni AI API's catalog, which serves it.

## Usage

### Start Server

```bash
pnpm start
```

For automatic restart after a server crash:

```bash
pnpm run start:supervised
```

Pass server arguments after `--` when needed:

```bash
pnpm run start:supervised -- --port 3000
```

The supervisor restarts only non-zero exits, uses a bounded backoff, and stops
without restarting when you press Ctrl+C.

For development with auto-reload:

```bash
pnpm dev
```

To build and run the bundled server:

```bash
pnpm run build
pnpm run start:dist
```

### Type Checking

```bash
pnpm run typecheck
```

### Tests

```bash
pnpm test
```

## Project Structure

```
flixa-backend/
├── server.ts                  # Main server file (Hono + Node.js)
├── tsconfig.json              # TypeScript configuration
├── routes/
│   └── v1/
│       └── agent.ts           # Agent router (direct proxy)
├── middleware/
│   ├── validateRequest.ts     # Request validation
│   └── errorHandler.ts        # Error handling
└── package.json
```
