# Security

Parallax Grid is an early-preview, self-hosted app. This document describes the security
model, known limitations, and how to report a vulnerability.

## Reporting

Please do **not** open a public issue for a vulnerability. Send a private report with:

- affected version/commit;
- reproduction steps or a proof of concept;
- impact and any suggested fix;
- whether you want credit.

Use GitHub Security Advisories if enabled on the repository, or contact the maintainer
listed in the repository profile. You should get an acknowledgement within 72 hours.

## Supported versions

Only the latest commit on `main` is supported during the preview. There are no backports.

## Threat model

Assets:

- anonymous chat history, artifacts and tool traces;
- device credit balances and referrals;
- the host machine running the app, MCP servers and `parallax join`.

Trust boundaries:

| Boundary | Trust |
| --- | --- |
| Browser ↔ app | untrusted network input; token is a bearer secret |
| App ↔ Parallax scheduler | trusted local/network service, but responses are untrusted text |
| App ↔ MCP servers | **trusted local processes** configured by the operator |
| App ↔ filesystem | only `data/db.json`, static assets, and configured MCP paths |
| Model output ↔ UI | untrusted; rendered through an allowlisted markdown renderer |

Non-goals for v0.1: protection against a compromised host, multi-tenant isolation,
regulated data, cryptographic proof of GPU work.

## Anonymous device tokens

- 32 random bytes from `crypto.randomBytes`, base64url encoded.
- Stored in `localStorage` under `pg.token`.
- The server stores only `sha256(token)` and looks devices up by hash.
- The raw token is returned once by `POST /api/bootstrap`.
- Anyone who obtains the token can act as that device. Treat it like a session cookie.
- Tokens are not rotated automatically. Delete the device (`DELETE /api/me`) to revoke.

Because the token lives in `localStorage`, any XSS in the origin can steal it. The app
mitigates this with a strict Content-Security-Policy and by escaping all untrusted text, but
XSS is still the highest-impact browser risk.

## XSS and content rendering

- CSP: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
  img-src 'self' data:; connect-src 'self'; font-src 'self' data:; base-uri 'none';
  frame-ancestors 'none'; form-action 'self'`.
- No inline event handlers (`onclick=`) or inline scripts.
- `web/markdown.js` implements an allowlist renderer: it escapes HTML first, then supports
  a small subset of Markdown. Raw HTML in model output is not executed.
- User-controlled strings inserted into HTML go through `escapeHtml`.
- Artifacts are downloaded as text blobs, not executed.

If you add a new renderer or a rich artifact type, keep the same rule: escape first,
allowlist second, never interpolate raw model output into HTML.

## SSRF and `fetch_url`

The built-in `fetch_url` tool:

- accepts only `http:` and `https:`;
- rejects localhost, private IPv4 ranges, link-local, IPv6 loopback/unique-local and
  `.local` names;
- uses `redirect: "manual"` and re-validates every redirect target;
- caps response size and timeout.

DNS rebinding is still theoretically possible. For a hardened deployment, resolve the host
yourself and enforce the IP at connect time, or disable the tool.

## MCP trust

`mcp.servers.json` is an operator-controlled allowlist. An enabled MCP server:

- is spawned as a child process with the app's OS permissions;
- can read files, make network calls, or run commands depending on its own code;
- receives the model's tool arguments, which may be attacker-influenced through prompt
  injection.

Rules:

1. Only enable servers you have reviewed.
2. Do not enable a filesystem server with a broad root unless you intend it.
3. Treat tool output as untrusted text; it is escaped when rendered.
4. Tool calls are logged in the chat timeline for auditability.
5. A malicious model can attempt prompt injection against tool-using agents. Keep
   destructive tools out of the default set and require explicit user intent.

## Node process

`parallax join` is spawned only when all of the following are true:

- the CLI is found;
- a scheduler ID is configured;
- `PARALLAX_ALLOW_SPAWN=true`.

The child process inherits the app's environment. Do not run the app as root. Set
`PARALLAX_ALLOW_SPAWN=false` if you only want the chat/MCP features. On stop and on shutdown
the manager terminates the child process.

The demo node does not load model weights and does not serve inference. It must remain
clearly labelled as a demo.

## Rate limits and abuse

- Bootstrap is limited per IP.
- Chat, node and MCP endpoints are limited per device.
- Request bodies are capped (`MAX_BODY_BYTES`, default 512 KB).
- Uptime accrual is capped per interval and per UTC day.
- `TRUST_PROXY=false` by default. Only set it to `true` behind a proxy that overwrites
  `X-Forwarded-For`; otherwise clients can spoof their IP and evade IP limits.
- Referral limits: one per device, no self-referral, 100 per inviter.
- Anonymous devices can still be created cheaply. See `docs/ECONOMY.md` for sybil
  weaknesses and planned attestations.

## Data retention and deletion

- Chats: up to 80 per device; messages: 120 per chat; artifacts: 24 per chat.
- `DELETE /api/me` removes the device, chats, node record and ledger.
- `DELETE /api/chats/:id` removes one chat.
- Private mode is not persisted server-side.
- `data/db.json` is the source of truth; back it up accordingly. It contains hashed tokens,
  hashed IPs, chat text and ledger entries — protect it like any user database.

## Deployment hardening checklist

- [ ] Run behind a TLS-terminating reverse proxy; do not expose plain HTTP publicly.
- [ ] Set `TRUST_PROXY=true` only if the proxy overwrites `X-Forwarded-For`.
- [ ] Keep `DEMO_MODE=false` in production if you want real inference only.
- [ ] Set `PARALLAX_ALLOW_SPAWN=false` unless node onboarding is intended.
- [ ] Run as an unprivileged user with a dedicated data directory.
- [ ] Restrict outbound network access if `fetch_url` is enabled.
- [ ] Review every entry in `mcp.servers.json`.
- [ ] Put the data directory on encrypted storage.
- [ ] Monitor `/api/health`, disk space and process restarts.
- [ ] Back up `data/db.json` and test restore.
- [ ] Add a reverse-proxy request body limit and timeout.
- [ ] Keep Node.js and dependencies patched (there are no runtime dependencies today).

## Known limitations

- No CSRF tokens: the API is bearer-token based and not cookie-based, which removes classic
  CSRF, but any script in the origin can act as the device.
- No multi-factor authentication or device approval.
- No cryptographic node attestation; uptime is self-reported by the app.
- No audit log export beyond the per-device ledger.
- The demo engine and demo node are not security boundaries.
- Model output may be wrong, biased or manipulative. Treat tool calls as actions that need
  user review.
