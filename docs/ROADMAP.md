# Roadmap

This is a direction, not a contract. Priorities can change based on operator feedback.

## v0.1 — preview (current)

- [x] Anonymous device identity, per-device history, export/delete.
- [x] Chat / Agent / Plan modes with SSE streaming.
- [x] Parallax OpenAI-compatible client with labelled demo fallback.
- [x] Built-in tools and stdio MCP bridge with allowlist.
- [x] One-click demo/real node lifecycle, GPU detection, telemetry.
- [x] Credit ledger, node discount, uptime accrual, referrals.
- [x] Russian UI, landing page, wallet, inspector, artifacts.
- [x] Demo MCP server and API smoke tests.

## v0.2 — trust and onboarding

- [ ] Signed node attestations: scheduler challenge → node signature → server verifies
      before granting uptime or the discount.
- [ ] Referral vesting: credit the inviter after the invitee sends N messages or serves
      M tokens.
- [ ] Better node diagnostics: port checks, firewall hints, per-OS install snippets,
      copyable logs.
- [ ] Real model picker driven by what the scheduler has loaded, not only the static
      catalogue.
- [ ] An `nvidia-smi`-independent GPU probe (ROCm/Apple) with a clear capability matrix.
- [ ] Data import: restore an exported device on a new browser.
- [ ] End-to-end tests against a mock Parallax server.

## v0.3 — agent workspace

- [ ] Per-server MCP permissions (allow read-only tools, require confirmation for writes).
- [ ] Tool call approval UI for destructive actions.
- [ ] Run/stop long jobs, background tasks, resumable streams.
- [ ] Artifact editor with diff view and download as file.
- [ ] Conversation branching and pinned context.
- [ ] Shared read-only artifact links.
- [ ] Prompt/recipe gallery.

## v0.4 — network

- [ ] Public network page with a live node map (aggregate, no IPs).
- [ ] Node seasons and profile badges.
- [ ] Model routing by VRAM and latency.
- [ ] Scheduler health dashboard and fallback routing.
- [ ] Webhooks/API for operators.

## v1.0 — production

- [ ] Postgres/SQLite store with migrations.
- [ ] Redis rate limiting and queues.
- [ ] Multi-instance deployment.
- [ ] OIDC/SSO option for private deployments (without weakening anonymous mode).
- [ ] Observability: metrics, traces, audit export.
- [ ] Security review and a published threat model update.
- [ ] Stable API and documented upgrade path.

## Explicit non-goals

- A tradeable token, yield, staking or withdrawals.
- Selling credits for fiat.
- Training on user conversations.
- A closed model marketplace.
- Mobile-native apps before the web experience is excellent.

## How to influence the roadmap

Open an issue describing the job to be done, the operator/user affected, and the smallest
useful version. Roadmap items with a working prototype or a clear test plan move faster.
