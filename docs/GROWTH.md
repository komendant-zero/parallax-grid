# Growth plan

Goal: turn Parallax Grid from a working prototype into a network with enough contributed
GPU capacity that new users get a genuinely local, fast answer on their first visit.

The growth loop:

```
useful chat → one-click node → more GPU capacity → faster/cheaper chat → share → repeat
```

Everything below serves that loop. Numbers are **hypotheses**, not promises; replace them
with your own funnel data after launch.

## Positioning

**One sentence:** «Ваша видеокарта — часть общего мозга.»

**What it is not:** not a cloud AI subscription, not a crypto token, not a mining app.

**Who it is for:**

1. Developers with a gaming GPU who already run local LLMs and want a better UI.
2. Privacy-sensitive users who dislike accounts and cloud history.
3. Agent/MCP tinkerers who want tool calls without wiring a gateway.
4. Small labs and studios with idle workstations.
5. Open-source/self-hosting communities (r/LocalLLaMA, HN, Habr, Telegram).

## Phase 0 — launch readiness (1–2 weeks)

Before inviting anyone:

- [ ] Real Parallax path tested end-to-end on at least two machines.
- [ ] Public demo deployed with `DEMO_MODE=true` and a clear `DEMO` badge.
- [ ] Landing page loads in < 1 s on a mid-range laptop; no layout overflow on mobile.
- [ ] README has a 60-second quick start and an honest limitations section.
- [ ] One-click node works on Windows and Linux; macOS documented.
- [ ] Security page, privacy page, export/delete verified.
- [ ] Status page or `/api/health` monitor.
- [ ] A 90-second screen recording: chat → tool call → node → wallet.

Launch asset checklist: logo, 1200×630 social card, 3 screenshots (chat, node, wallet),
short GIF of a real MCP tool call, copy in Russian and English.

## Phase 1 — seed the network (weeks 1–4)

The cold-start problem is capacity. Do not optimize signups before there are nodes.

1. **Founder nodes.** Recruit 10–20 people with GPUs you know personally. Give them a
   white-glove onboarding call. Target: 10 nodes online during the first demo week.
2. **“First 100 nodes” season.** A visible leaderboard with a season badge. Rewards are
   cosmetic + credit multipliers, never cash.
3. **Node stories.** Interview 3 operators: why they joined, what GPU, what they run.
   Publish as short posts. Operators like being visible; readers trust operators more than
   marketing.
4. **Discord/Telegram “node clinic.”** A pinned checklist and a channel where a failed
   `parallax join` gets an answer within a day.
5. **Referral loop.** +750 GC inviter / +250 GC invitee. Add a share card with the user's
   node status and a one-line result, not a generic link.

Success criteria for phase 1:

- 10+ concurrently active nodes at least 4 hours/day;
- 30% of new devices start a node within 24 hours;
- first-token latency for a returning user is acceptable on the public demo.

If 10 nodes is not reachable, the bottleneck is onboarding friction, not marketing.

## Phase 2 — developer distribution (weeks 3–8)

Channels, in priority order:

1. **Hacker News** — “Show HN: Turn your GPU into a node for an open agent chat”.
   Lead with the demo and the architecture, not the economy.
2. **r/LocalLLaMA** — technical post: how the Parallax scheduler + MCP bridge work, with
   benchmarks on consumer GPUs. Answer every comment for 24 hours.
3. **Habr** — a Russian deep-dive: «Как мы сделали one-click ноду на Parallax и MCP».
4. **Telegram** — ML/self-hosted/dev chats. Share the demo, not a press release.
5. **X/Twitter** — 5–7 posts: node map, a tool-call trace, a cost comparison, a failed
   attempt and what you learned.
6. **Product Hunt** — only after the demo survives a traffic spike.

Content that works for this audience:

- real latency/tokens-per-second numbers by GPU model;
- “what happens when you click Стать нодой” — a packet/process trace;
- cost math: 240 GC vs 4.6M tokens with a node;
- MCP recipes (dice, filesystem, custom HTTP tool);
- honest postmortems of failures.

Avoid: “revolutionary”, “web3”, “earn passive income”, fake testimonials.

## Phase 3 — product-led loops (weeks 6–12)

1. **Artifact sharing.** A public read-only artifact link. Every shared artifact carries a
   “made on a node” badge and a CTA to open the app.
2. **Agent recipes gallery.** Curated prompts that demonstrate tools: “audit this CSV”,
   “summarize this repo”, “roll a dice tournament”. Each recipe has a one-click “run”.
3. **Node seasons.** Monthly leaderboard by served tokens and uptime, with profile badges.
   Keep rewards non-monetary.
4. **Bring-your-own MCP.** Users add a server locally and share the recipe. This creates
   long-tail content and makes the product sticky for developers.
5. **Public network page.** Live node count, tokens served, models, regions. Link it from
   the landing hero. Transparency is the brand.
6. **Embedded demo.** An iframe-friendly `/embed` chat for blogs and docs. One message,
   then a CTA to open the full app.

## Phase 4 — partnerships (weeks 8–16)

- **Parallax community.** Contribute the client as a reference integration; ask for a
  listing. Offer to maintain a “Parallax Grid” recipe.
- **MCP directories.** Submit the demo server and recipes to MCP lists.
- **GPU communities.** Gaming/hardware forums, LAN communities, small render farms.
- **Universities and labs.** Idle lab workstations are ideal; offer a self-hosted guide and
  a private deployment checklist.
- **AI tooling newsletters.** Pitch a technical angle, not a funding announcement.

Partnership rule: no exclusive deals, no paid placement before retention is proven.

## Funnel and metrics

Track from day one:

| Stage | Metric | Target (hypothesis) |
| --- | --- | --- |
| Visit | landing → app click-through | 25% |
| Activation | first meaningful answer | 60% of app opens |
| Node intent | opens node modal | 35% of activated users |
| Node activation | node reaches `active` | 60% of intents |
| Retention | returns within 7 days | 25% |
| Contribution | node online ≥ 4h/day | 20% of node owners |
| Referral | invite sent per activated user | 0.15 |

Instrumentation: server already exposes `/api/health`, `/api/network`, `store.publicStats()`
and per-device totals. Add a privacy-friendly event log (no third-party pixels) for:
`app_open`, `first_message`, `node_modal_open`, `node_start`, `wallet_open`, `share_click`.

Do not add email capture before activation. An anonymous product that asks for email on the
first screen loses its main differentiator.

## Experiments (run one at a time)

1. **Landing hero A/B:** “Ваша видеокарта — часть общего мозга” vs “Локальный AI на вашей
   видеокарте. Без аккаунта.”
2. **Node CTA placement:** topbar pill vs empty-state card vs post-first-answer nudge.
3. **Welcome balance:** 240 vs 400 GC. Measure first-week retention, not session length.
4. **Referral timing:** immediate vs after invitee's first 3 messages. Compare fraud rate
   and conversion.
5. **Demo label:** “DEMO” badge vs explicit “Parallax не найден” banner. Measure trust and
   node starts.

Each experiment needs a pre-registered success metric and a minimum sample. Do not run
pricing experiments that make the demo slower for everyone.

## Trust and safety

Growth without trust is churn. Maintain:

- a public security page and a `security@` contact;
- an export/delete flow that works without support;
- no dark patterns in private mode;
- a clear statement that GC has no monetary value;
- a node operator agreement: only contribute hardware you own or are allowed to use;
- a takedown/report path for abusive MCP servers or artifacts.

## 90-day operating plan

**Days 1–14:** finish real-Parallax E2E, deploy demo, record assets, recruit 10 founder
nodes, publish security/privacy pages.

**Days 15–30:** launch Show HN + r/LocalLLaMA + Habr. Run the node clinic. Ship the public
network page. Interview 3 operators.

**Days 31–60:** reference recipes, artifact sharing, seasons. Start the referral-timing
experiment. Reach 50 weekly active devices and 20 nodes.

**Days 61–90:** partnerships with Parallax/MCP directories, embedded demo, retention
push. Decide whether to raise, stay bootstrapped, or narrow to a niche (e.g. MCP agents
for developers).

## What success looks like

A new visitor opens the app, gets a useful answer in under a minute, sees that the answer
came from real GPUs in the network, clicks one button, and becomes part of the supply side.
If that loop works at 10 nodes, it will work at 1,000. If it does not work at 10, more
traffic will only hide the problem.
