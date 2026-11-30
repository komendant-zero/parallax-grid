# HTTP API

The API is JSON over HTTP, except `/api/chat/stream`, which is Server-Sent Events (SSE).
All authenticated endpoints require:

```http
Authorization: Bearer <device-token>
```

or `X-Device-Token: <device-token>`.

Errors use:

```json
{ "error": { "message": "Чат не найден", "code": "chat_not_found" } }
```

## Public

### `GET /api/health`

Liveness, version, uptime, GPU/CLI detection and economy parameters.

### `GET /api/network`

Public network stats: active nodes, tokens served, devices, leaderboard, provider info and
whether demo mode is on.

### `POST /api/bootstrap`

Create a device on first use or return the existing one.

```json
{ "ref": "GRID-2R93YX" }
```

Response:

```json
{
  "token": "…only on creation…",
  "created": true,
  "device": { "id": "dev_…", "name": "Аноним LE5D", "prefs": {} },
  "referral": null,
  "economy": { "welcome": 240, "nodeDiscount": 0.05 }
}
```

### `GET /api/models`

Model catalogue with `id`, `name`, `hf model`, `vram`, `loaded`, `recommended`, and the
provider state (`online`, base URL, default model).

### `GET /api/leaderboard`

Top nodes by earned credits.

## Device

### `GET /api/me`

Returns `device`, `wallet` and `node`.

### `PATCH /api/me`

```json
{ "name": "My node", "prefs": { "mode": "agent", "model": "auto", "tools": true, "privateMode": false } }
```

`name` is optional. Prefs are validated.

### `DELETE /api/me`

Stops the node, deletes the device, chats, ledger and node record.

### `GET /api/export`

Returns a JSON copy of the device, chats, node and wallet, excluding internal hashes.

## Chats

### `GET /api/chats`

Summaries sorted by pinned/updated: `id`, `title`, `updatedAt`, `pinned`, `mode`, `model`,
message count.

### `POST /api/chats`

```json
{ "title": "Optional", "model": "auto", "mode": "agent" }
```

### `GET /api/chats/:id`

Full chat: messages, artifacts, plan, timeline.

### `PATCH /api/chats/:id`

```json
{ "title": "Renamed", "pinned": true }
```

### `DELETE /api/chats/:id`

Deletes one chat.

### `POST /api/chats/:id/artifacts`

Create an artifact from a message.

```json
{ "title": "Report", "language": "md", "content": "# Hello" }
```

Returns `{ "artifact": { "id": "art_…", "ts": 0, … } }`. Content is capped at 60 KB.

## Chat stream

### `POST /api/chat/stream`

Headers: `Content-Type: application/json`, device token. Response:
`text/event-stream`.

Request:

```json
{
  "message": "Брось два кубика",
  "mode": "agent",
  "model": "auto",
  "tools": true,
  "chatId": "chat_…",
  "ephemeral": false,
  "history": []
}
```

- `mode`: `chat` | `agent` | `plan`.
- `tools`: allow tool definitions (agent/plan only).
- `chatId`: omit to create a new chat.
- `ephemeral`: when true, do not persist; `history` is used for context.
- `history`: array of `{ role, content }`, max 24, used only for ephemeral chats.

SSE frames look like:

```text
event: delta
data: {"text":"Привет"}

event: tool_start
data: {"id":"call_1","name":"roll_dice","label":"Бросок кубика"}
```

Event reference: `chat`, `meta`, `status`, `delta`, `reasoning`, `tool_start`, `tool_end`,
`artifact`, `plan`, `warn`, `error`, `credits`, `done`.

`done` payload:

```json
{
  "chatId": "chat_…",
  "ephemeral": false,
  "engine": "parallax",
  "model": "Qwen/Qwen3.5-0.8B",
  "usage": { "promptTokens": 120, "completionTokens": 80, "totalTokens": 200 },
  "cost": 0.104,
  "discount": "95%",
  "balance": 239.9,
  "plan": [],
  "artifacts": 0,
  "durationMs": 1200,
  "title": "…"
}
```

On a terminal error, `done` has `{ "error": true }`; an `error` event precedes it when the
connection is still open.

Status codes: `400` empty/invalid, `402` no credits, `409` generation already running,
`413` too long, `429` rate limit, `401` missing/invalid token.

## Node

### `GET /api/node`

Returns `node`, `wallet`, `provider`, `guide`, plus `runtime` diagnostics
(`cli.found`, `spawnAllowed`, GPU source).

### `POST /api/node/start`

```json
{ "scheduler": "12D3Koo…", "model": "Qwen/Qwen3.5-0.8B" }
```

Starts `parallax join` when possible; otherwise starts a demo node if `DEMO_MODE=true`.
Returns `{ ok, demo?, node, wallet }`.

### `POST /api/node/stop`

Stops the child process, flushes accumulated uptime to the ledger and returns the node and
wallet.

## Wallet

### `GET /api/wallet`

```json
{
  "wallet": {
    "balance": 239.9,
    "todayEarned": 3.2,
    "nodeActive": true,
    "discount": "95%",
    "rates": {},
    "referral": { "code": "GRID-…", "invited": 0 },
    "ledger": []
  },
  "leaderboard": [],
  "network": {}
}
```

## MCP

### `GET /api/mcp`

Lists configured servers: name, label, description, enabled, status, tools and logs.

### `POST /api/mcp/:name/toggle`

```json
{ "enabled": true }
```

Enabling starts the stdio server and performs the MCP handshake. Disabling stops it. The
name must match an entry in `mcp.servers.json`.

## Static routes

| Path | Content |
| --- | --- |
| `/` | Landing page |
| `/app` | Chat application |
| `/assets/*` | Static assets |
| `/api/*` | JSON/SSE API |

All static responses include a strict CSP and `X-Content-Type-Options: nosniff`.
