import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const now = () => Date.now();
export const todayUTC = (ts = Date.now()) => new Date(ts).toISOString().slice(0, 10);
export const round = (n, digits = 4) => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};
export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

export function randomId(prefix = "id") {
  return `${prefix}_${crypto.randomBytes(9).toString("base64url")}`;
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function sha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

export function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

const REF_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function referralCode() {
  let out = "";
  const bytes = crypto.randomBytes(6);
  for (const b of bytes) out += REF_ALPHABET[b % REF_ALPHABET.length];
  return `GRID-${out.slice(0, 3)}${out.slice(3, 6)}`;
}

export function truncate(text, max = 4000) {
  const s = String(text ?? "");
  return s.length > max ? `${s.slice(0, max)}\n…[truncated ${s.length - max} chars]` : s;
}

export function anonName(id) {
  return `Аноним ${String(id).replace(/[^a-zA-Z0-9]/g, "").slice(-4).toUpperCase()}`;
}

export function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data, "utf8");
  fs.renameSync(tmp, file);
}

export function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text ?? "").length / 3.6));
}

export function parseJson(text, fallback = null) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Simple token-bucket-ish fixed-window limiter. */
export class RateLimiter {
  constructor(limit, windowMs = 60_000) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.buckets = new Map();
  }

  take(key) {
    const t = Date.now();
    let bucket = this.buckets.get(key);
    if (!bucket || t - bucket.start >= this.windowMs) {
      bucket = { start: t, count: 0 };
      this.buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (this.buckets.size > 5000) {
      for (const [k, b] of this.buckets) {
        if (t - b.start > this.windowMs) this.buckets.delete(k);
      }
    }
    return { ok: bucket.count <= this.limit, remaining: Math.max(0, this.limit - bucket.count) };
  }
}
