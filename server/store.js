import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import {
  anonName,
  atomicWrite,
  now,
  parseJson,
  randomId,
  referralCode as makeReferralCode,
  round,
  todayUTC,
} from "./utils.js";

const EMPTY_STATS = () => ({
  createdAt: now(),
  totalTokens: 0,
  totalPromptTokens: 0,
  totalCompletionTokens: 0,
  totalChats: 0,
  totalMessages: 0,
  totalCreditsEarned: 0,
  totalCreditsSpent: 0,
  totalNodeSeconds: 0,
  totalServedTokens: 0,
  daily: { date: todayUTC(), tokens: 0, chats: 0, earned: 0 },
});

export class Store {
  constructor(dir = config.dataDir) {
    this.dir = dir;
    this.file = path.join(dir, "db.json");
    this.db = this.load();
    this.dirty = false;
    this.timer = null;
    this.byHash = new Map();
    this.refIndex = new Map();
    this.reindex();
  }

  load() {
    fs.mkdirSync(this.dir, { recursive: true });
    const raw = parseJson(fs.existsSync(this.file) ? fs.readFileSync(this.file, "utf8") : "", null);
    const db = raw && typeof raw === "object" ? raw : {};
    db.version = 1;
    db.createdAt ||= now();
    db.devices ||= {};
    db.chats ||= {};
    db.nodes ||= {};
    db.stats = { ...EMPTY_STATS(), ...(db.stats || {}) };
    db.stats.daily = { ...EMPTY_STATS().daily, ...(db.stats.daily || {}) };
    db.leaderboard ||= [];
    db.activity ||= [];
    return db;
  }

  reindex() {
    this.byHash.clear();
    this.refIndex.clear();
    for (const device of Object.values(this.db.devices)) {
      this.byHash.set(device.hash, device);
      if (device.referralCode) this.refIndex.set(device.referralCode, device);
    }
  }

  scheduleSave() {
    this.dirty = true;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, 250);
    this.timer.unref?.();
  }

  flush() {
    if (!this.dirty) return;
    this.dirty = false;
    atomicWrite(this.file, JSON.stringify(this.db));
  }

  close() {
    if (this.timer) clearTimeout(this.timer);
    this.flush();
  }

  // ── Devices ────────────────────────────────────────────────────────────────
  createDevice(hash, ipHash = "") {
    let code = makeReferralCode();
    while (this.refIndex.has(code)) code = makeReferralCode();
    const id = randomId("dev");
    const device = {
      id,
      hash,
      name: anonName(id),
      createdAt: now(),
      lastSeen: now(),
      ipHash,
      referralCode: code,
      referredBy: null,
      referrals: [],
      credits: 0,
      lifetimeEarned: 0,
      lifetimeSpent: 0,
      lifetimeNodeSeconds: 0,
      totals: { messages: 0, tokens: 0, chats: 0 },
      daily: { date: todayUTC(), earned: 0, spent: 0, chats: 0 },
      prefs: { model: "auto", mode: "agent", privateMode: false, tools: true },
      memory: {},
      ledger: [],
      flags: {},
    };
    this.db.devices[id] = device;
    this.refIndex.set(code, device);
    this.byHash.set(hash, device);
    this.scheduleSave();
    return device;
  }

  deviceByHash(hash) {
    const device = this.byHash.get(hash);
    if (!device) return null;
    device.lastSeen = now();
    return device;
  }

  deviceById(id) {
    return this.db.devices[id] || null;
  }

  deviceByReferral(code) {
    return this.refIndex.get(String(code || "").toUpperCase()) || null;
  }

  deleteDevice(id) {
    const device = this.db.devices[id];
    if (!device) return false;
    this.byHash.delete(device.hash);
    this.refIndex.delete(device.referralCode);
    delete this.db.devices[id];
    delete this.db.chats[id];
    delete this.db.nodes[id];
    this.scheduleSave();
    return true;
  }

  resetDaily(device) {
    const today = todayUTC();
    if (!device.daily || device.daily.date !== today) {
      device.daily = { date: today, earned: 0, spent: 0, chats: 0 };
    }
    return device.daily;
  }

  // ── Ledger ─────────────────────────────────────────────────────────────────
  addLedger(device, entry) {
    device.ledger ||= [];
    device.ledger.unshift({
      id: randomId("tx"),
      ts: now(),
      balanceAfter: round(device.credits, 4),
      ...entry,
      amount: round(entry.amount, 4),
    });
    if (device.ledger.length > 120) device.ledger.length = 120;
    this.scheduleSave();
  }

  // ── Chats ──────────────────────────────────────────────────────────────────
  chats(deviceId) {
    return this.db.chats[deviceId] || [];
  }

  getChat(deviceId, chatId) {
    return this.chats(deviceId).find((c) => c.id === chatId) || null;
  }

  createChat(deviceId, { title = "Новый чат", model = "auto", mode = "agent" } = {}) {
    const list = (this.db.chats[deviceId] ||= []);
    const chat = {
      id: randomId("chat"),
      title,
      createdAt: now(),
      updatedAt: now(),
      pinned: false,
      model,
      mode,
      messages: [],
      artifacts: [],
      plan: [],
      timeline: [],
    };
    list.unshift(chat);
    if (list.length > 80) list.length = 80;
    deviceStats(this.db, deviceId, { chats: 1 });
    this.scheduleSave();
    return chat;
  }

  touchChat(deviceId, chatId) {
    const chat = this.getChat(deviceId, chatId);
    if (!chat) return null;
    chat.updatedAt = now();
    return chat;
  }

  addMessage(deviceId, chatId, message) {
    const chat = this.getChat(deviceId, chatId);
    if (!chat) return null;
    const msg = { id: randomId("msg"), ts: now(), ...message };
    chat.messages.push(msg);
    chat.updatedAt = now();
    if (chat.title === "Новый чат" && message.role === "user" && message.content) {
      chat.title = String(message.content).replace(/\s+/g, " ").trim().slice(0, 56) || "Новый чат";
    }
    if (chat.messages.length > 120) chat.messages.splice(0, chat.messages.length - 120);
    this.scheduleSave();
    return msg;
  }

  addArtifact(deviceId, chatId, artifact) {
    const chat = this.getChat(deviceId, chatId);
    if (!chat) return null;
    chat.artifacts ||= [];
    const item = { id: randomId("art"), ts: now(), ...artifact };
    chat.artifacts.unshift(item);
    if (chat.artifacts.length > 24) chat.artifacts.length = 24;
    this.scheduleSave();
    return item;
  }

  addTimeline(deviceId, chatId, entry) {
    const chat = this.getChat(deviceId, chatId);
    if (!chat) return null;
    chat.timeline ||= [];
    const item = { id: randomId("ev"), ts: now(), ...entry };
    chat.timeline.push(item);
    if (chat.timeline.length > 80) chat.timeline.splice(0, chat.timeline.length - 80);
    this.scheduleSave();
    return item;
  }

  setPlan(deviceId, chatId, plan) {
    const chat = this.getChat(deviceId, chatId);
    if (!chat) return null;
    chat.plan = plan;
    this.scheduleSave();
    return chat.plan;
  }

  updateChat(deviceId, chatId, patch) {
    const chat = this.getChat(deviceId, chatId);
    if (!chat) return null;
    for (const key of ["title", "pinned", "model", "mode"]) {
      if (patch[key] !== undefined) chat[key] = patch[key];
    }
    chat.updatedAt = now();
    this.scheduleSave();
    return chat;
  }

  deleteChat(deviceId, chatId) {
    const list = this.chats(deviceId);
    const idx = list.findIndex((c) => c.id === chatId);
    if (idx === -1) return false;
    list.splice(idx, 1);
    this.scheduleSave();
    return true;
  }

  // ── Nodes ──────────────────────────────────────────────────────────────────
  node(deviceId) {
    return this.db.nodes[deviceId] || null;
  }

  setNode(deviceId, node) {
    this.db.nodes[deviceId] = node;
    this.scheduleSave();
    return node;
  }

  activeNodes() {
    const cutoff = now() - 120_000;
    return Object.values(this.db.nodes).filter(
      (n) => n.state === "active" && n.lastHeartbeat > cutoff,
    );
  }

  leaderboard(limit = 10) {
    return Object.values(this.db.nodes)
      .filter((n) => n.lifetimeEarned > 0)
      .sort((a, b) => b.lifetimeEarned - a.lifetimeEarned)
      .slice(0, limit)
      .map((n) => {
        const device = this.deviceById(n.deviceId);
        return {
          name: device?.name || "Аноним",
          earned: round(n.lifetimeEarned, 2),
          seconds: Math.round(n.lifetimeSeconds || 0),
          gpu: n.gpu?.name || "GPU",
          active: n.state === "active",
        };
      });
  }

  bumpStats(patch) {
    const stats = this.db.stats;
    const daily = stats.daily;
    if (daily.date !== todayUTC()) {
      stats.daily = { date: todayUTC(), tokens: 0, chats: 0, earned: 0 };
    }
    for (const [key, value] of Object.entries(patch)) {
      if (key === "chats" || key === "messages" || key === "earned" || key === "tokens") {
        if (key === "chats") stats.totalChats += value;
        if (key === "messages") stats.totalMessages += value;
        if (key === "tokens") {
          stats.totalTokens += value;
          stats.daily.tokens += value;
        }
        if (key === "earned") {
          stats.totalCreditsEarned += value;
          stats.daily.earned += value;
        }
      } else if (typeof stats[key] === "number") {
        stats[key] += value;
      }
    }
    this.scheduleSave();
  }

  publicStats() {
    const active = this.activeNodes();
    return {
      activeNodes: active.length,
      totalNodes: Object.keys(this.db.nodes).length,
      totalTokens: this.db.stats.totalTokens,
      totalChats: this.db.stats.totalChats,
      totalMessages: this.db.stats.totalMessages,
      totalCreditsEarned: round(this.db.stats.totalCreditsEarned, 1),
      totalServedTokens: this.db.stats.totalServedTokens,
      totalNodeSeconds: Math.round(this.db.stats.totalNodeSeconds),
      uptimeSec: Math.round((now() - this.db.stats.createdAt) / 1000),
      daily: this.db.stats.daily,
      goal: 10_000,
    };
  }
}

function deviceStats(db, deviceId, { chats = 0, messages = 0 }) {
  const device = db.devices[deviceId];
  if (!device) return;
  device.totals ||= { messages: 0, tokens: 0, chats: 0 };
  device.totals.chats += chats;
  device.totals.messages += messages;
  db.stats.totalChats += chats;
  db.stats.totalMessages += messages;
  const today = todayUTC();
  if (device.daily?.date !== today) device.daily = { date: today, earned: 0, spent: 0, chats: 0 };
  device.daily.chats += chats;
  db.stats.daily.date = today;
  db.stats.daily.chats += chats;
}

export function chatSummary(chat) {
  const last = chat.messages[chat.messages.length - 1];
  return {
    id: chat.id,
    title: chat.title,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    pinned: Boolean(chat.pinned),
    model: chat.model,
    mode: chat.mode,
    messageCount: chat.messages.length,
    preview: last ? String(last.content || "").replace(/\s+/g, " ").slice(0, 90) : "",
  };
}
