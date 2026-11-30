import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseEnvFile(file) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  const text = fs.readFileSync(file, "utf8");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

const fileEnv = parseEnvFile(path.join(ROOT, ".env"));
for (const [key, value] of Object.entries(fileEnv)) {
  if (process.env[key] === undefined) process.env[key] = value;
}

const bool = (value, fallback) => {
  if (value === undefined || value === "") return fallback;
  return !["0", "false", "no", "off"].includes(String(value).toLowerCase());
};
const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const dataDir = path.resolve(ROOT, process.env.DATA_DIR || "data");

export const config = {
  root: ROOT,
  version: "0.1.0",
  port: num(process.env.PORT, 7777),
  host: process.env.HOST || "127.0.0.1",
  dataDir,
  webDir: path.join(ROOT, "web"),
  publicBaseUrl: process.env.PUBLIC_BASE_URL || "",
  trustProxy: bool(process.env.TRUST_PROXY, false),
  demoMode: bool(process.env.DEMO_MODE, true),
  parallax: {
    url: (process.env.PARALLAX_URL || "http://127.0.0.1:3001/v1").replace(/\/+$/, ""),
    model: process.env.PARALLAX_MODEL || "Qwen/Qwen3.5-0.8B",
    scheduler: (process.env.PARALLAX_SCHEDULER || "").trim(),
    cli: process.env.PARALLAX_CLI || "parallax",
    allowSpawn: bool(process.env.PARALLAX_ALLOW_SPAWN, true),
    joinFlags: (process.env.PARALLAX_JOIN_FLAGS || "").trim(),
  },
  economy: {
    welcome: num(process.env.WELCOME_CREDITS, 240),
    referralInviter: num(process.env.REFERRAL_INVITER, 750),
    referralInvitee: num(process.env.REFERRAL_INVITEE, 250),
    nodeEarnPerMin: num(process.env.NODE_EARN_PER_MIN, 3),
    nodeDailyCap: num(process.env.NODE_DAILY_CAP, 720),
    nodeDiscount: num(process.env.NODE_DISCOUNT, 0.05),
    pricePromptPer1k: num(process.env.PRICE_PROMPT_PER_1K, 0.08),
    priceCompletionPer1k: num(process.env.PRICE_COMPLETION_PER_1K, 1),
  },
  limits: {
    maxBodyBytes: num(process.env.MAX_BODY_BYTES, 512 * 1024),
    chatRatePerMin: num(process.env.CHAT_RATE_PER_MIN, 20),
    mcpTimeoutMs: num(process.env.MCP_TIMEOUT_MS, 20000),
  },
  adminTokens: (process.env.ADMIN_TOKENS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
};

export function ensureDirs() {
  fs.mkdirSync(config.dataDir, { recursive: true });
}
