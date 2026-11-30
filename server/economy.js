import { config } from "./config.js";
import { anonName, round, todayUTC } from "./utils.js";

export const PRICING = config.economy;

export function nodeActive(store, deviceId) {
  const node = store.node(deviceId);
  if (!node || node.state !== "active") return false;
  return Date.now() - (node.lastHeartbeat || 0) < 120_000;
}

export function costFor(usage, active) {
  const prompt = Number(usage?.promptTokens || usage?.prompt_tokens || 0);
  const completion = Number(usage?.completionTokens || usage?.completion_tokens || 0);
  const raw =
    (prompt / 1000) * PRICING.pricePromptPer1k +
    (completion / 1000) * PRICING.priceCompletionPer1k;
  const multiplier = active ? PRICING.nodeDiscount : 1;
  const cost = round(raw * multiplier, 4);
  return {
    cost: completion + prompt > 0 ? Math.max(0.01, cost) : 0,
    raw: round(raw, 4),
    multiplier,
    prompt,
    completion,
  };
}

export function charge(store, device, usage, reason = "inference") {
  const active = nodeActive(store, device.id);
  const { cost, raw, multiplier } = costFor(usage, active);
  const available = Number(device.credits || 0);
  if (cost > available) {
    return { ok: false, cost, raw, multiplier, active, balance: round(available, 2) };
  }
  device.credits = round(available - cost, 4);
  device.lifetimeSpent = round((device.lifetimeSpent || 0) + cost, 4);
  const daily = store.resetDaily(device);
  daily.spent = round(daily.spent + cost, 4);
  store.bumpStats({ totalCreditsSpent: cost });
  if (cost >= 0.01) {
    store.addLedger(device, {
      type: "spend",
      amount: -cost,
      reason,
      note: active ? `−${Math.round((1 - multiplier) * 100)}% (нода активна)` : "",
      tokens: (usage.promptTokens || 0) + (usage.completionTokens || 0),
    });
  }
  return {
    ok: true,
    cost,
    raw,
    multiplier,
    active,
    balance: round(device.credits, 2),
  };
}

export function earn(store, device, amount, reason, note = "", counts = {}) {
  const value = round(Math.max(0, amount), 4);
  if (!value) return 0;
  device.credits = round((device.credits || 0) + value, 4);
  device.lifetimeEarned = round((device.lifetimeEarned || 0) + value, 4);
  const daily = store.resetDaily(device);
  daily.earned = round(daily.earned + value, 4);
  store.bumpStats({ earned: value });
  if (counts.tokens) store.bumpStats({ totalServedTokens: counts.tokens });
  store.addLedger(device, { type: "earn", amount: value, reason, note });
  return value;
}

/**
 * Credits accrue continuously while the node is active. We meter elapsed
 * seconds and cap the payout per UTC day, so a background tab cannot farm.
 */
export function awardNode(store, device, node, { flush = false } = {}) {
  if (!device || !node || node.state !== "active") return 0;
  const now = Date.now();
  const elapsed = Math.min(180, Math.max(0, (now - (node.lastAwardAt || now)) / 1000));
  node.lastAwardAt = now;
  if (elapsed > 0) {
    node.lifetimeSeconds = (node.lifetimeSeconds || 0) + elapsed;
    device.lifetimeNodeSeconds = (device.lifetimeNodeSeconds || 0) + elapsed;
    store.bumpStats({ totalNodeSeconds: elapsed });
  }
  const today = todayUTC();
  if (node.day !== today) {
    node.day = today;
    node.earnedToday = 0;
  }
  const remaining = Math.max(0, PRICING.nodeDailyCap - (node.earnedToday || 0));
  const earned = Math.min(remaining, (PRICING.nodeEarnPerMin / 60) * elapsed);
  if (earned > 0) {
    device.credits = round((device.credits || 0) + earned, 4);
    device.lifetimeEarned = round((device.lifetimeEarned || 0) + earned, 4);
    node.earnedToday = round((node.earnedToday || 0) + earned, 3);
    node.lifetimeEarned = round((node.lifetimeEarned || 0) + earned, 3);
    node.pendingLedger = round((node.pendingLedger || 0) + earned, 3);
    const daily = store.resetDaily(device);
    daily.earned = round(daily.earned + earned, 4);
    store.bumpStats({ earned });
  }
  if (node.lastLedgerAt === undefined) node.lastLedgerAt = now;
  if (node.pendingLedger > 0 && (flush || now - node.lastLedgerAt >= 300_000)) {
    store.addLedger(device, {
      type: "earn",
      amount: node.pendingLedger,
      reason: "node_uptime",
      note: `нода в сети · ${Math.round((node.lifetimeSeconds || 0) / 60)} мин`,
    });
    node.pendingLedger = 0;
    node.lastLedgerAt = now;
  }
  store.scheduleSave();
  return round(earned, 4);
}

export function applyReferral(store, device, code) {
  const normalized = String(code || "").trim().toUpperCase();
  if (!normalized || device.referredBy) return { ok: false, reason: "already" };
  const inviter = store.deviceByReferral(normalized);
  if (!inviter) return { ok: false, reason: "not_found" };
  if (inviter.id === device.id) return { ok: false, reason: "self" };
  if (inviter.referrals.length >= 100) return { ok: false, reason: "limit" };
  device.referredBy = inviter.referralCode;
  inviter.referrals.push({ id: device.id, at: Date.now(), credited: true });
  earn(store, inviter, PRICING.referralInviter, "referral", `друг ${anonName(device.id)}`);
  earn(store, device, PRICING.referralInvitee, "referral_bonus", "приветственный бонус друга");
  store.scheduleSave();
  return { ok: true, inviter: anonName(inviter.id), bonus: PRICING.referralInvitee };
}

export function wallet(store, device) {
  const active = nodeActive(store, device.id);
  return {
    balance: round(device.credits || 0, 2),
    lifetimeEarned: round(device.lifetimeEarned || 0, 2),
    lifetimeSpent: round(device.lifetimeSpent || 0, 2),
    todayEarned: round(store.resetDaily(device).earned, 2),
    todaySpent: round(device.daily.spent, 2),
    nodeActive: active,
    discount: active ? `${Math.round((1 - PRICING.nodeDiscount) * 100)}%` : "0%",
    discountMultiplier: PRICING.nodeDiscount,
    rates: {
      promptPer1k: PRICING.pricePromptPer1k,
      completionPer1k: PRICING.priceCompletionPer1k,
      nodeEarnPerMin: PRICING.nodeEarnPerMin,
      nodeDailyCap: PRICING.nodeDailyCap,
      referralInviter: PRICING.referralInviter,
      referralInvitee: PRICING.referralInvitee,
    },
    referral: {
      code: device.referralCode,
      link: `/app?ref=${device.referralCode}`,
      invited: device.referrals.length,
      earned: round(
        device.referrals.filter((r) => r.credited).length * PRICING.referralInviter,
        2,
      ),
    },
    ledger: device.ledger.slice(0, 40),
    node: (() => {
      const node = store.node(device.id);
      if (!node) return null;
      return {
        state: node.state,
        earnedToday: round(node.earnedToday || 0, 2),
        lifetimeEarned: round(node.lifetimeEarned || 0, 2),
        lifetimeSeconds: Math.round(node.lifetimeSeconds || 0),
        dailyCap: PRICING.nodeDailyCap,
      };
    })(),
  };
}
