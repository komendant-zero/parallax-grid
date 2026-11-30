# Architecture

Parallax Grid is intentionally small: one Node.js process, one JSON file, a static
frontend, and an optional Parallax scheduler. This document describes the request flows,
the storage schema, and where to extend the system.

## Components

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Browser                                                                  │
│  index.html / landing.js      marketing page                             │
│  app.html / app.js            chat shell, SSE client, inspector          │
│  markdown.js                  safe allowlist renderer                    │
│  localStorage                 device token, prefs, private-mode chats     │
└───────────────────────────────┬──────────────────────────────────────────┘
                                │ HTTP + SSE
┌───────────────────────────────▼──────────────────────────────────────────┐
│ server/index.js                                                          │
│  static server · CSP · router · auth · rate limits · SSE channel          │
│                                                                          │
│  server/agent.js       Chat / Agent / Plan loop                          │
│  server/inference.js   Parallax OpenAI client + demo engine               │
│  server/tools.js       built-in tools (time, math, fetch_url, memory…)    │
│  server/mcp.js         stdio MCP client + allowlist                       │
│  server/node.js        GPU detection, parallax join, telemetry            │
│  server/economy.js     pricing, ledger, uptime accrual, referrals         │
│  server/store.js       atomic JSON persistence                            │
│  server/models.js      catalogue + HF model resolution                    │
└───────────────────────────────┬──────────────────────────────────────────┘
                                │ HTTP / stdio / child process
                  ┌─────────────▼─────────────┐
                  │ Parallax scheduler :3001  │
                  │ Parallax CLI              │
                  │ MCP servers               │
                  └───────────────────────────┘
```

## Authentication

There are no accounts. The browser creates a 32-byte random token and stores it in
`localStorage` (`pg.token`). Every API request carries it as `Authorization: Bearer …` or
`X-Device-Token`. The server hashes it with SHA-256, looks up the device by hash, and never
stores the raw token.

`POST /api/bootstrap` creates a device on first use and grants the welcome balance. The
token is returned once, to the client that created it.

This is a bearer model: anyone with the token is the device. It is appropriate for an
anonymous, low-stakes history store, not for regulated data.

## Chat request flow

```
POST /api/chat/stream
  ├─ auth → device
  ├─ rate limit
  ├─ resolve or create chat (skipped when ephemeral)
  ├─ persist the user message
  ├─ open SSE channel
  ├─ runAgent()
  │    ├─ probe Parallax /models
  │    ├─ pure chat: stream deltas
  │    └─ agent/plan:
  │         ├─ complete with tool definitions
  │         ├─ execute built-in/MCP tools
  │         ├─ emit tool_start / tool_end
  │         ├─ feed tool results back to the model
  │         └─ extract plan + artifacts
  ├─ settle credits
  ├─ persist assistant message
  └─ send done
```

SSE events emitted to the browser:

| Event | Meaning |
| --- | --- |
| `chat` | Chat id, title, ephemeral flag |
| `meta` | Resolved model, mode, tool availability |
| `status` | Human-readable progress |
| `delta` | Token/chunk of the answer |
| `reasoning` | Reasoning stream when the provider exposes it |
| `tool_start` / `tool_end` | Tool call lifecycle |
| `artifact` | Artifact extracted by the agent |
| `plan` | Plan steps in Plan mode |
| `warn` | Recoverable degradation (e.g. Parallax → demo) |
| `error` | Terminal generation error |
| `credits` | Cost, discount, balance, usage |
| `done` | Final metadata, usage, cost, plan, artifact count |

### Abort handling

The browser uses an `AbortController`; closing the response aborts the server-side
`AbortController`. The agent stops consuming the model stream and returns what it already
emitted, so partial text is persisted instead of being discarded. The UI marks the message
as stopped.

## Inference

`server/inference.js` speaks the OpenAI chat-completions protocol against
`PARALLAX_URL` (default `http://127.0.0.1:3001/v1`). It supports streaming deltas,
reasoning deltas when present, tool calls, and usage. If the scheduler is unreachable:

- with `DEMO_MODE=true`, the agent falls back to a labelled demo engine;
- with `DEMO_MODE=false`, it returns a clear `InferenceUnavailable` error.

No demo output is ever labelled as real Parallax output.

## MCP

`server/mcp.js` maintains one `StdioClient` per enabled server in `mcp.servers.json`.
Each client:

1. spawns the configured command with `cwd` set to the repo root;
2. performs the MCP `initialize` handshake;
3. calls `tools/list`;
4. exposes tools as `mcp__<server>__<tool>` to the model;
5. forwards `tools/call` requests over newline-delimited JSON-RPC.

Only enabled servers are started. Commands are configuration, not user input, so the
allowlist is the security boundary. A server runs with the same OS permissions as the app.

## Node lifecycle

`server/node.js` implements a state machine:

```
idle → joining → active → stopping → idle
                 ↘ error
```

`joining` happens only when the CLI is found, a scheduler ID is present, and
`PARALLAX_ALLOW_SPAWN=true`. Otherwise the manager starts a **demo node** (`demo: true`)
that simulates telemetry but uses the real credit rules.

Telemetry comes from `nvidia-smi` when available. Uptime is metered from elapsed wall-clock
time (`lastAwardAt`), capped at 180 seconds per accrual to avoid tab-sleep farming, and
capped per UTC day. The node process is terminated on stop and on server shutdown.

## Storage schema

`data/db.json` is written atomically (`write temp → rename`) with a 250 ms debounce.

```jsonc
{
  "version": 1,
  "devices": {
    "dev_…": {
      "id": "dev_…",
      "hash": "sha256(token)",
      "name": "Аноним LE5D",
      "ipHash": "sha256(ip)",
      "referralCode": "GRID-…",
      "referredBy": null,
      "referrals": [{ "id": "dev_…", "at": 0, "credited": true }],
      "credits": 240,
      "lifetimeEarned": 240,
      "lifetimeSpent": 0,
      "totals": { "messages": 0, "tokens": 0, "chats": 0 },
      "daily": { "date": "2026-11-30", "earned": 0, "spent": 0, "chats": 0 },
      "prefs": { "model": "auto", "mode": "agent", "privateMode": false, "tools": true },
      "memory": {},
      "ledger": []
    }
  },
  "chats": {
    "dev_…": [{
      "id": "chat_…",
      "title": "…",
      "createdAt": 0,
      "updatedAt": 0,
      "pinned": false,
      "model": "auto",
      "mode": "agent",
      "messages": [{ "id": "msg_…", "role": "user", "content": "…", "ts": 0 }],
      "artifacts": [{ "id": "art_…", "title": "…", "language": "md", "content": "…", "ts": 0 }],
      "plan": ["…"],
      "timeline": [{ "id": "ev_…", "kind": "tool", "name": "…", "ok": true }]
    }]
  },
  "nodes": { "dev_…": { "state": "idle", "demo": false, "gpu": {}, "telemetry": {} } },
  "stats": { "…": 0, "daily": { "…": 0 } },
  "leaderboard": [],
  "activity": []
}
```

Limits: 80 chats per device, 120 messages per chat, 24 artifacts per chat, 80 timeline
entries per chat. These keep the single JSON file bounded.

## Frontend

The frontend is vanilla ES modules. `web/app.js` owns state, rendering and SSE parsing;
`web/markdown.js` renders an allowlisted subset of Markdown and escapes everything else.
There is no virtual DOM: panels re-render from state, while streamed assistant text is
updated with `requestAnimationFrame` throttling.

Design constraints:

- strict CSP (`script-src 'self'`, no inline scripts);
- no `innerHTML` with untrusted text unless it went through `escapeHtml` or the markdown
  renderer;
- icons are inline SVG generated from `web/icons.js`.

## Extension points

- **New tool**: add a definition and executor in `server/tools.js`, then expose it through
  `buildTools()`.
- **New MCP server**: append to `mcp.servers.json`.
- **New model**: add an entry to `MODELS` in `server/models.js` with `id`, `hf`, `vram`.
- **New pricing rule**: change `server/economy.js` and document it in `docs/ECONOMY.md`.
- **Persistent database**: replace `Store` with the same public methods; the router depends
  on the interface, not the JSON implementation.

## Scaling notes

The current design is a single-process reference implementation. For a public deployment:

1. Put the app behind a reverse proxy with TLS and `TRUST_PROXY=true`.
2. Move `Store` to Postgres/SQLite with per-device row ownership.
3. Move rate limiting to Redis.
4. Run inference and MCP workers separately from the HTTP tier.
5. Add signed node attestations before treating uptime as sybil-resistant.
6. Add object storage for large artifacts and exports.
