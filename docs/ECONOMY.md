# Economy

Grid Credits (GC) meter shared compute. They are **not money**, not a token, not
withdrawable, and have no fiat value. The economy exists to answer one question fairly:
*who should pay for inference when everyone can contribute a GPU?*

## Principles

1. **Contribution is cheaper than consumption.** An active node gets a 95% discount.
2. **Credits are abundant.** A new device can chat for a long time before thinking about
   balance.
3. **No pay-to-win.** GC cannot be bought, sold or withdrawn.
4. **The ledger is explainable.** Every change has a type, reason, amount and timestamp.
5. **Abuse has a ceiling.** Daily caps and minutely accrual bound what a single device can
   extract.

## Parameters

| Parameter | Default | Env |
| --- | --- | --- |
| Welcome balance | 240 GC | `WELCOME_CREDITS` |
| Prompt price | 0.08 GC / 1K tokens | `PRICE_PROMPT_PER_1K` |
| Completion price | 1 GC / 1K tokens | `PRICE_COMPLETION_PER_1K` |
| Node discount | ×0.05 (−95%) | `NODE_DISCOUNT` |
| Node uptime | +3 GC / min | `NODE_EARN_PER_MIN` |
| Daily uptime cap | 720 GC / UTC day | `NODE_DAILY_CAP` |
| Referrer reward | +750 GC | `REFERRAL_INVITER` |
| Invitee reward | +250 GC | `REFERRAL_INVITEE` |

## Price formula

```
raw  = (promptTokens / 1000) * 0.08 + (completionTokens / 1000) * 1
cost = max(0.01, raw * multiplier)
multiplier = 0.05 if the device has an active node, else 1
```

If usage is zero, cost is zero. Otherwise the minimum charge is **0.01 GC**, which prevents
free micro-requests.

### Worked examples

| Request | Tokens | No node | Active node |
| --- | --- | --- | --- |
| Short answer | 200 prompt + 400 completion | 0.416 GC | 0.0208 GC |
| Medium answer | 1,000 prompt + 2,000 completion | 2.08 GC | 0.104 GC |
| Agent with tools | 4,000 prompt + 1,500 completion | 1.82 GC | 0.091 GC |
| Long document | 10,000 prompt + 4,000 completion | 4.8 GC | 0.24 GC |

With the 240 GC welcome balance, a non-node device gets roughly **115 medium answers**
(≈240K completion tokens). With an active node it gets roughly **2,300 medium answers**
(≈4.6M completion tokens), not counting uptime earnings.

## Node accrual

While a node is `active`, the manager meters elapsed time:

```
earnedPerSecond = nodeEarnPerMin / 60        // 0.05 GC/s
earned          = min(earnedPerSecond * elapsed, dailyRemaining)
```

- `elapsed` is capped at **180 seconds** per accrual, so a sleeping tab cannot claim hours.
- Accrual is capped at **720 GC per UTC day**.
- Ledger entries are batched: every ~5 minutes, or immediately on stop.
- Uptime also requires a heartbeat within the last **120 seconds** for the discount to apply.

At 3 GC/min, the daily cap is reached after **4 hours** of uptime. That is deliberate: it
rewards presence without making idle farming the dominant strategy.

## Referrals

- Each device has a code like `GRID-2R93YX` and a link `/app?ref=GRID-2R93YX`.
- On first bootstrap with a referral code, the inviter gets **+750 GC** and the invitee
  **+250 GC**.
- A device can be referred only once, cannot refer itself, and an inviter is capped at
  **100** referrals.
- Referral rewards are credited at first visit, not after a chat. This is a known
  sybil-resistance weakness in v0.1 (see below).

## Ledger

`device.ledger` stores the most recent entries:

```jsonc
{
  "id": "tx_…",
  "ts": 1796063999313,
  "type": "earn" | "spend",
  "amount": 0.12,
  "balanceAfter": 238.8968,
  "reason": "node_uptime" | "inference:demo" | "referral" | "welcome" | "inference_overdraft",
  "note": "нода в сети · 3 мин",
  "tokens": 638
}
```

The UI humanises reasons: «Ответ модели», «Аптайм ноды», «Приглашение друга»,
«Приветственный бонус».

## Overdraft

If a request costs more than the remaining balance, the server:

1. charges what is available (never below zero),
2. writes an `inference_overdraft` ledger entry,
3. returns the response but marks the wallet as exhausted.

The next request returns HTTP `402` and invites the user to start a node or invite a friend.
A request is rejected up front only when balance is `< 0.01` and no node is active.

## Why these numbers

- **1 GC / 1K completion** is easy to reason about: a 1,000-token answer costs one credit.
- **0.08 GC / 1K prompt** makes long contexts cheaper than long generations, matching GPU
  cost profiles (prefill is parallel; decode is sequential).
- **95% discount** makes contribution obviously rational: 20× more usage for the same
  balance.
- **3 GC/min** means a node pays for a medium answer every ~40 seconds of uptime.
- **720 GC/day** bounds farming to a predictable amount.

## Abuse and sybil resistance

Current controls:

- device tokens are random and server-side hashed;
- bootstrap, chat, node and MCP endpoints are rate-limited;
- uptime is elapsed-time based, capped per accrual and per day;
- one referral per device, self-referral rejected, 100-referral cap;
- `TRUST_PROXY=false` by default so clients cannot spoof `X-Forwarded-For`.

Known weaknesses in v0.1:

- a new browser profile can mint a new anonymous device and claim the welcome balance;
- referrals are credited on first visit, so a script can farm invites;
- a demo node simulates telemetry, so "uptime" is not cryptographic proof of GPU work.

Before any real value is attached to GC, add:

1. signed node attestations (scheduler-issued challenge/response);
2. referral vesting after the invitee sends N messages or serves M tokens;
3. per-IP and per-subnet device quotas;
4. anomaly detection on ledger velocity;
5. optional proof-of-GPU-work sampling.

## Anti-patterns

Do **not**:

- call GC a token, coin, investment or security;
- promise withdrawals, yield or fiat conversion;
- sell GC;
- use "earn money" language in acquisition.

The correct framing is: *"contribute compute, make your own inference almost free."*
