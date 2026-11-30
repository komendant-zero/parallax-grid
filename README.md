# Parallax Grid

[![CI](https://github.com/komendant-zero/parallax-grid/actions/workflows/ci.yml/badge.svg)](https://github.com/komendant-zero/parallax-grid/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Turn every PC's GPU into one open AI network.**

Parallax Grid is a self-hosted web app that puts an Antigravity-style agent chat in front of
[Parallax](https://github.com/GradientHQ/parallax). One button on any PC joins its GPU to a
Parallax cluster; everyone else gets local-first inference, real MCP tools, and a credit
economy that rewards uptime instead of charging per seat.

> **Status: early preview (v0.1).** The UI, anonymous history, credit ledger, MCP bridge,
> one-click node lifecycle and demo engine work end to end. Real distributed inference
> requires a running Parallax scheduler and is not bundled. See [Limitations](#limitations).

> **Not affiliated with GradientHQ.** Parallax is a separate open-source project.
> This repository is an independent client and coordination layer.

---

## Why

Most "AI networks" ask you to upload your data to someone else's cluster. Parallax already
lets a group of ordinary machines serve one model. What was missing was the product layer:

- a clean agent chat that feels like a desktop AI IDE;
- a one-click way to contribute a GPU;
- MCP/tool use without a separate gateway;
- anonymous, per-device history;
- an economy where contributing compute makes inference nearly free.

Parallax Grid is that layer.

## Features

- **Agent chat with modes** — Chat, Agent and Plan. Streaming SSE, markdown, reasoning,
  inline tool calls, plan panel, artifact inspector.
- **One-click node** — detects the GPU (`nvidia-smi`), stores scheduler ID, starts
  `parallax join`, streams telemetry, accrues credits. Falls back to a clearly-labelled
  demo node when Parallax is absent.
- **Real MCP** — stdio JSON-RPC client with an allowlist. Ships with a demo server
  (`grid_status`, `grid_echo`, `roll_dice`, `word_count`, `sha256`) and an optional
  filesystem server.
- **Anonymous by design** — no email, no password. A random device token lives in
  `localStorage`; the server stores only its SHA-256 hash. Chats are keyed by device.
- **Private mode** — `ephemeral: true`; history stays in the browser and is never written
  to the server database.
- **Credit economy** — welcome balance, node uptime earnings, 95% node discount,
  referrals, daily cap, ledger.
- **Zero build step** — Node.js ESM backend and vanilla JS frontend. No bundler, no
  framework, no `node_modules` required at runtime.
- **Honest demo mode** — every response is labelled `PARALLAX` or `DEMO`; demo telemetry
  and demo generation are never presented as real GPU work.

## Quick start

Requirements: Node.js **20+**, a modern browser. Parallax is optional for the demo.

```bash
git clone https://github.com/komendant-zero/parallax-grid.git
cd parallax-grid
cp .env.example .env
npm start
```

Open <http://127.0.0.1:7777>. The first visit creates an anonymous device and grants the
welcome balance. With `DEMO_MODE=true` (default) you can try chat, tools, node economics
and the wallet immediately.

There are no runtime dependencies. `npm install` is not needed.

### Real local inference

1. Install Parallax and start a scheduler:

   ```bash
   parallax run --host 0.0.0.0
   ```

   The scheduler exposes an OpenAI-compatible API on port `3001`.

2. Point the app at it in `.env`:

   ```dotenv
   PARALLAX_URL=http://127.0.0.1:3001/v1
   PARALLAX_MODEL=Qwen/Qwen3.5-0.8B
   PARALLAX_SCHEDULER=<scheduler-id-from-logs>
   DEMO_MODE=false
   ```

3. Restart the server and reload the app. The badge switches to `PARALLAX` when the
   scheduler is reachable.

### Join this PC as a node

1. Open **Нода → Стать нодой**.
2. Paste the scheduler ID (stored locally) and choose the model.
3. The server spawns `parallax join -s <id>` and starts metering uptime.

`PARALLAX_ALLOW_SPAWN=false` disables process spawning. When the CLI or scheduler ID is
missing, the UI starts a **demo node** instead and says so explicitly.

## Configuration

All variables are documented in [`.env.example`](.env.example).

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` / `HOST` | `7777` / `127.0.0.1` | HTTP listener |
| `DATA_DIR` | `./data` | JSON database directory |
| `PARALLAX_URL` | `http://127.0.0.1:3001/v1` | OpenAI-compatible scheduler |
| `PARALLAX_MODEL` | `Qwen/Qwen3.5-0.8B` | Default HF model id |
| `PARALLAX_SCHEDULER` | empty | Scheduler ID for node join |
| `PARALLAX_ALLOW_SPAWN` | `true` | Allow `parallax join` child process |
| `DEMO_MODE` | `true` | Demo engine/node when Parallax is absent |
| `TRUST_PROXY` | `false` | Trust `X-Forwarded-For` (only behind your proxy) |
| `WELCOME_CREDITS` | `240` | First-visit grant |
| `REFERRAL_INVITER` | `750` | Referrer reward |
| `REFERRAL_INVITEE` | `250` | Invitee reward |
| `NODE_EARN_PER_MIN` | `3` | Uptime earnings |
| `NODE_DAILY_CAP` | `720` | Daily uptime cap |
| `NODE_DISCOUNT` | `0.05` | Price multiplier for active nodes |
| `PRICE_PROMPT_PER_1K` | `0.08` | Prompt price (GC / 1K) |
| `PRICE_COMPLETION_PER_1K` | `1` | Completion price (GC / 1K) |

## Economy in one table

| Event | Credits |
| --- | --- |
| Welcome | +240 GC |
| Completion tokens | 1 GC / 1K (0.05 GC / 1K with active node) |
| Prompt tokens | 0.08 GC / 1K |
| Node uptime | +3 GC / min, capped at 720 GC / UTC day |
| Referral | +750 GC inviter, +250 GC invitee |

Credits are **not money**, cannot be withdrawn, and exist only to meter shared compute.
See [docs/ECONOMY.md](docs/ECONOMY.md).

## Privacy model

- No account, email, phone or OAuth.
- The browser generates 32 random bytes; the server stores only `sha256(token)`.
- Chats, timeline and artifacts are scoped to the device id derived from that token.
- Private mode sends `ephemeral: true`; the server processes the request but does not
  write the conversation to `db.json`.
- Browser-local deletion and full account deletion are available in the UI. `GET /api/export`
  returns a JSON copy of your data.
- The device token is a bearer secret in `localStorage`. XSS would expose it; the app uses a
  strict CSP and a safe markdown renderer. See [docs/SECURITY.md](docs/SECURITY.md).

## MCP

MCP servers are declared in [`mcp.servers.json`](mcp.servers.json). Only enabled servers
are started, and only their advertised tools are exposed to the model. The demo server is a
real stdio MCP implementation, not a mock:

```bash
# Ask in Agent mode:
"Брось два кубика и посчитай слова в фразе 'the grid is alive'"
```

To add a server, append an entry with an allowlisted `command` and `args`. Treat MCP
servers as trusted local processes: they run with the same OS permissions as the app.

## Architecture

```
Browser (vanilla JS)
  │  SSE / fetch
  ▼
Node HTTP server ── device auth ── rate limits ── JSON store (data/db.json)
  │
  ├─ agent loop ── built-in tools + MCP stdio ── Parallax /v1/chat/completions
  ├─ node manager ── nvidia-smi ── parallax join
  └─ economy ── ledger, uptime accrual, referrals
```

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for request flows, data schema and
extension points. API endpoints are listed in [docs/API.md](docs/API.md).

## Development

```bash
npm run dev      # node --watch
npm test         # node:test suite
npm run check    # syntax checks
```

Tests use a temporary `DATA_DIR` and a random port; they do not touch your real history.

## Limitations

- **Parallax is not bundled.** Real cluster inference needs a scheduler, model weights and
  network reachability. The demo engine is deterministic-ish canned output, not a model.
- **A node is not a payout.** Credits meter contribution; they are not tokens, equity or
  withdrawable money.
- **Single-process store.** `data/db.json` is written atomically but is not a multi-node
  database. Run one app instance per data directory.
- **Text-first UI.** No image/audio generation yet.
- **Windows/Linux/macOS supported** for the app; GPU detection is best on NVIDIA
  (`nvidia-smi`). Other GPUs fall back to a generic/demo profile.

## Roadmap

See [docs/ROADMAP.md](docs/ROADMAP.md). Near-term: signed node attestations, per-device
export/import, MCP tool permissions per server, model routing by VRAM, and a public
leaderboard API.

## Growth

The launch, community and node-recruitment plan is in [docs/GROWTH.md](docs/GROWTH.md)
([на русском](docs/GROWTH.ru.md)).

## Contributing

Issues and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and
[docs/SECURITY.md](docs/SECURITY.md) before reporting a vulnerability.

## License

[MIT](LICENSE). Parallax itself is licensed by its own authors; this project is an
independent integration.
