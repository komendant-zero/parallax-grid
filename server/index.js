import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { URL } from "node:url";
import { config, ensureDirs } from "./config.js";
import { Store, chatSummary } from "./store.js";
import {
  applyReferral,
  charge,
  earn,
  nodeActive,
  wallet,
  PRICING,
} from "./economy.js";
import { McpManager } from "./mcp.js";
import { NodeManager, detectCli, detectGpu } from "./node.js";
import { modelCatalogue, resolveModel } from "./models.js";
import { runAgent } from "./agent.js";
import { probe, providerInfo } from "./inference.js";
import {
  RateLimiter,
  anonName,
  now,
  randomId,
  randomToken,
  referralCode,
  round,
  sha256,
  todayUTC,
  truncate,
} from "./utils.js";

ensureDirs();
const store = new Store();
const mcp = new McpManager();
const nodes = new NodeManager(store);
const bootAt = now();

const limiters = {
  bootstrap: new RateLimiter(12, 60_000),
  chat: new RateLimiter(120, 60_000),
  node: new RateLimiter(20, 60_000),
  mcp: new RateLimiter(20, 60_000),
  api: new RateLimiter(600, 60_000),
};
const generating = new Set();

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};

function sendJson(res, status, body, extra = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...SECURITY_HEADERS,
    ...extra,
  });
  res.end(payload);
}

function sendError(res, status, message, code = "error", extra = {}) {
  sendJson(res, status, { error: { code, message }, ...extra });
}

async function readBody(req, limit = config.limits.maxBodyBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error("Слишком большое тело запроса");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") throw new Error("bad");
    return parsed;
  } catch {
    const error = new Error("Некорректный JSON");
    error.status = 400;
    throw error;
  }
}

function clientIp(req) {
  if (config.trustProxy) {
    const forwarded = req.headers["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded) return forwarded.split(",")[0].trim();
  }
  return req.socket.remoteAddress || "unknown";
}

function tokenFrom(req) {
  const auth = req.headers.authorization || "";
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  const header = req.headers["x-device-token"];
  return typeof header === "string" ? header.trim() : "";
}

function auth(req) {
  const token = tokenFrom(req);
  if (!token || token.length < 20) return null;
  const hash = sha256(token);
  const device = store.deviceByHash(hash);
  if (!device) return null;
  if (config.adminTokens.includes(token) || config.adminTokens.includes(hash)) {
    device.flags ||= {};
    device.flags.admin = true;
  }
  return device;
}

function publicDevice(device) {
  return {
    id: device.id,
    name: device.name,
    anon: anonName(device.id),
    createdAt: device.createdAt,
    referralCode: device.referralCode,
    referredBy: device.referredBy,
    referrals: device.referrals.length,
    prefs: device.prefs,
    totals: device.totals,
    admin: Boolean(device.flags?.admin),
    wallet: {
      balance: round(device.credits, 2),
      todayEarned: round(store.resetDaily(device).earned, 2),
      lifetimeEarned: round(device.lifetimeEarned, 2),
    },
  };
}

function sseChannel(res) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
    ...SECURITY_HEADERS,
  });
  res.flushHeaders?.();
  let closed = false;
  const heartbeat = setInterval(() => {
    if (!closed && !res.writableEnded) res.write(`: heartbeat ${Date.now()}\n\n`);
  }, 15_000);
  heartbeat.unref?.();
  return {
    send(event, data) {
      if (closed || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    close() {
      closed = true;
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
    },
    get closed() {
      return closed || res.writableEnded;
    },
  };
}

function checkLimit(res, limiter, key, message = "Слишком много запросов. Подождите минуту.") {
  const result = limiter.take(key);
  if (!result.ok) {
    sendError(res, 429, message, "rate_limited", { retryAfter: 60 });
    return false;
  }
  return true;
}

function safeStaticPath(urlPath) {
  const clean = decodeURIComponent(urlPath.split("?")[0]);
  const normalized = path.normalize(clean).replace(/^([/\\])+/, "");
  const full = path.resolve(config.webDir, normalized);
  if (!full.startsWith(path.resolve(config.webDir) + path.sep) && full !== path.resolve(config.webDir)) {
    return null;
  }
  return full;
}

function serveStatic(req, res, urlPath) {
  let filePath;
  if (urlPath === "/" || urlPath === "/index.html") {
    filePath = path.join(config.webDir, "index.html");
  } else if (urlPath === "/app" || urlPath.startsWith("/app/")) {
    filePath = path.join(config.webDir, "app.html");
  } else if (urlPath === "/favicon.ico") {
    filePath = path.join(config.webDir, "assets", "favicon.svg");
  } else {
    filePath = safeStaticPath(urlPath);
  }
  if (!filePath) {
    sendError(res, 400, "Некорректный путь", "bad_path");
    return;
  }
  fs.stat(filePath, (error, stat) => {
    if (error || !stat.isFile()) {
      if (!path.extname(urlPath) && !urlPath.startsWith("/api")) {
        // SPA fallback for /app routes already handled above.
        sendError(res, 404, "Не найдено", "not_found");
      } else {
        sendError(res, 404, "Не найдено", "not_found");
      }
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const headers = {
      "content-type": MIME[ext] || "application/octet-stream",
      "cache-control": ext === ".html" ? "no-store" : "public, max-age=300",
      ...SECURITY_HEADERS,
    };
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(res);
  });
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const method = req.method || "GET";

  // Public ────────────────────────────────────────────────────────────────────
  if (method === "GET" && pathname === "/api/health") {
    const detection = await Promise.all([detectGpu(), detectCli()]);
    return sendJson(res, 200, {
      ok: true,
      version: config.version,
      uptimeSec: Math.round((now() - bootAt) / 1000),
      demoMode: config.demoMode,
      provider: providerInfo(),
      gpu: detection[0],
      cli: detection[1],
      economy: {
        nodeDiscount: PRICING.nodeDiscount,
        nodeEarnPerMin: PRICING.nodeEarnPerMin,
        nodeDailyCap: PRICING.nodeDailyCap,
      },
    });
  }

  if (method === "GET" && pathname === "/api/network") {
    const stats = store.publicStats();
    return sendJson(res, 200, {
      ...stats,
      leaderboard: store.leaderboard(8),
      provider: providerInfo(),
      demoMode: config.demoMode,
    });
  }

  if (method === "POST" && pathname === "/api/bootstrap") {
    const ip = clientIp(req);
    if (!checkLimit(res, limiters.bootstrap, ip)) return;
    const body = await readBody(req, 16 * 1024);
    const ref = String(body.ref || url.searchParams.get("ref") || "").slice(0, 40);
    let device = auth(req);
    let token = tokenFrom(req);
    let created = false;
    if (!device) {
      token = randomToken(32);
      device = store.createDevice(sha256(token), sha256(ip));
      created = true;
      earn(store, device, PRICING.welcome, "welcome", "приветственный баланс");
    }
    let referral = null;
    if (ref) referral = applyReferral(store, device, ref);
    store.scheduleSave();
    return sendJson(res, 200, {
      token: created ? token : undefined,
      created,
      device: publicDevice(device),
      referral,
      economy: {
        welcome: PRICING.welcome,
        referralInviter: PRICING.referralInviter,
        referralInvitee: PRICING.referralInvitee,
        nodeDiscount: PRICING.nodeDiscount,
      },
    });
  }

  if (method === "GET" && pathname === "/api/models") {
    const state = await probe();
    return sendJson(res, 200, {
      models: modelCatalogue({ onlineModels: state.models }),
      provider: providerInfo(),
      default: config.parallax.model,
      demoMode: config.demoMode,
    });
  }

  if (method === "GET" && pathname === "/api/leaderboard") {
    return sendJson(res, 200, { leaderboard: store.leaderboard(20) });
  }

  // Auth ──────────────────────────────────────────────────────────────────────
  const device = auth(req);
  if (!device) return sendError(res, 401, "Нужен ключ устройства", "unauthorized");

  if (method === "GET" && pathname === "/api/me") {
    return sendJson(res, 200, {
      device: publicDevice(device),
      wallet: wallet(store, device),
      node: await nodes.status(device.id),
    });
  }

  if (method === "PATCH" && pathname === "/api/me") {
    const body = await readBody(req, 16 * 1024);
    if (body.name !== undefined) {
      const name = String(body.name).replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 32);
      if (name.length < 2) return sendError(res, 400, "Имя слишком короткое", "bad_name");
      device.name = name;
    }
    if (body.prefs && typeof body.prefs === "object") {
      const prefs = body.prefs;
      if (["chat", "agent", "plan"].includes(prefs.mode)) device.prefs.mode = prefs.mode;
      if (typeof prefs.model === "string" && prefs.model.length < 80) device.prefs.model = prefs.model;
      if (typeof prefs.tools === "boolean") device.prefs.tools = prefs.tools;
      if (typeof prefs.privateMode === "boolean") device.prefs.privateMode = prefs.privateMode;
    }
    store.scheduleSave();
    return sendJson(res, 200, { device: publicDevice(device) });
  }

  if (method === "GET" && pathname === "/api/chats") {
    const list = store
      .chats(device.id)
      .slice()
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
      .map(chatSummary);
    return sendJson(res, 200, { chats: list });
  }

  if (method === "POST" && pathname === "/api/chats") {
    const body = await readBody(req, 16 * 1024);
    const chat = store.createChat(device.id, {
      title: body.title ? String(body.title).slice(0, 80) : "Новый чат",
      model: typeof body.model === "string" ? body.model.slice(0, 80) : device.prefs.model,
      mode: ["chat", "agent", "plan"].includes(body.mode) ? body.mode : device.prefs.mode,
    });
    return sendJson(res, 201, { chat });
  }

  const chatMatch = pathname.match(/^\/api\/chats\/([A-Za-z0-9_-]{4,80})$/);
  if (chatMatch) {
    const chatId = chatMatch[1];
    const chat = store.getChat(device.id, chatId);
    if (!chat) return sendError(res, 404, "Чат не найден", "chat_not_found");
    if (method === "GET") return sendJson(res, 200, { chat });
    if (method === "PATCH") {
      const body = await readBody(req, 16 * 1024);
      const updated = store.updateChat(device.id, chatId, {
        title: body.title !== undefined ? String(body.title).slice(0, 80) : undefined,
        pinned: body.pinned !== undefined ? Boolean(body.pinned) : undefined,
      });
      return sendJson(res, 200, { chat: updated });
    }
    if (method === "DELETE") {
      store.deleteChat(device.id, chatId);
      return sendJson(res, 200, { ok: true });
    }
  }

  const artifactMatch = pathname.match(/^\/api\/chats\/([A-Za-z0-9_-]{4,80})\/artifacts$/);
  if (artifactMatch && method === "POST") {
    if (!checkLimit(res, limiters.chat, device.id)) return;
    const chatId = artifactMatch[1];
    const chat = store.getChat(device.id, chatId);
    if (!chat) return sendError(res, 404, "Чат не найден", "chat_not_found");
    const body = await readBody(req, 128 * 1024);
    const content = String(body.content || "");
    if (!content.trim()) return sendError(res, 400, "Пустой артефакт", "empty_artifact");
    const artifact = store.addArtifact(device.id, chatId, {
      title: String(body.title || "Артефакт").slice(0, 80),
      language: String(body.language || "md").slice(0, 24),
      content: content.slice(0, 60_000),
    });
    return sendJson(res, 201, { artifact });
  }

  if (method === "POST" && pathname === "/api/chat/stream") {
    if (!checkLimit(res, limiters.chat, device.id)) return;
    if (generating.has(device.id)) {
      return sendError(res, 409, "Предыдущий ответ ещё генерируется", "busy");
    }
    const body = await readBody(req);
    const text = String(body.message || "").trim();
    if (!text) return sendError(res, 400, "Пустое сообщение", "empty_message");
    if (text.length > 12_000) return sendError(res, 413, "Сообщение слишком длинное", "too_long");
    if (nodeActive(store, device.id) === false && device.credits < 0.01) {
      return sendError(res, 402, "Кредиты закончились. Включите ноду или пригласите друга.", "no_credits");
    }

    const mode = ["chat", "agent", "plan"].includes(body.mode) ? body.mode : "chat";
    const modelId = typeof body.model === "string" ? body.model.slice(0, 80) : "auto";
    const toolsEnabled = body.tools !== false;
    const ephemeral = Boolean(body.ephemeral);
    const started = Date.now();

    let chat;
    let conversation = [];
    if (ephemeral) {
      chat = {
        id: randomId("eph"),
        title: "Приватный чат",
        messages: [],
        artifacts: [],
        plan: [],
        timeline: [],
      };
      const history = Array.isArray(body.history) ? body.history.slice(-24) : [];
      for (const message of history) {
        if (
          message &&
          ["user", "assistant"].includes(message.role) &&
          typeof message.content === "string"
        ) {
          chat.messages.push({ role: message.role, content: message.content.slice(0, 12_000) });
        }
      }
      chat.messages.push({ role: "user", content: text });
    } else {
      if (body.chatId) {
        chat = store.getChat(device.id, String(body.chatId));
        if (!chat) return sendError(res, 404, "Чат не найден", "chat_not_found");
      } else {
        chat = store.createChat(device.id, {
          title: "Новый чат",
          model: modelId,
          mode,
        });
      }
      store.addMessage(device.id, chat.id, { role: "user", content: text });
      store.bumpStats({ messages: 1 });
    }

    const channel = sseChannel(res);
    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) abort.abort();
    });

    generating.add(device.id);
    channel.send("chat", { id: chat.id, ephemeral, title: chat.title });
    channel.send("meta", {
      model: resolveModel(modelId),
      requestedModel: modelId,
      mode,
      tools: toolsEnabled && mode !== "chat",
      ephemeral,
      startedAt: started,
    });

    let result = null;
    let errorMessage = null;
    try {
      result = await runAgent({
        store,
        device,
        chat,
        text,
        mode,
        modelId,
        toolsEnabled,
        mcp,
        emit: async (event, data) => channel.send(event, data),
        signal: abort.signal,
      });
    } catch (error) {
      errorMessage = error.message || "Ошибка генерации";
      if (!channel.closed) {
        channel.send("error", {
          message:
            error.name === "InferenceUnavailable"
              ? "Parallax недоступен, а демо-режим выключен."
              : truncate(errorMessage, 300),
          code: error.code || "generation_failed",
        });
      }
    } finally {
      generating.delete(device.id);
    }

    if (result) {
      const usage = result.usage;
      const settled = settleCredits(device, usage, result.engine);
      if (!ephemeral) {
        if (result.content) {
          store.addMessage(device.id, chat.id, {
            role: "assistant",
            content: result.content,
            engine: result.engine,
            model: result.model,
            usage,
            cost: settled.cost,
            reasoning: result.reasoning ? truncate(result.reasoning, 8000) : undefined,
          });
        }
        store.bumpStats({ messages: 1, tokens: usage.totalTokens });
        store.bumpStats({
          totalPromptTokens: usage.promptTokens,
          totalCompletionTokens: usage.completionTokens,
        });
        device.totals.tokens = (device.totals.tokens || 0) + usage.totalTokens;
      }
      channel.send("credits", {
        ...settled,
        balance: round(device.credits, 3),
        usage,
      });
      channel.send("done", {
        chatId: chat.id,
        ephemeral,
        engine: result.engine,
        model: result.model,
        usage,
        cost: settled.cost,
        discount: settled.discount,
        balance: round(device.credits, 3),
        plan: result.plan,
        artifacts: result.artifacts?.length || 0,
        durationMs: Date.now() - started,
        title: chat.title,
      });
    } else {
      channel.send("done", {
        chatId: chat.id,
        ephemeral,
        error: true,
        durationMs: Date.now() - started,
      });
    }
    channel.close();
    store.scheduleSave();
    return;
  }

  // Node ──────────────────────────────────────────────────────────────────────
  if (pathname === "/api/node" && method === "GET") {
    return sendJson(res, 200, {
      node: await nodes.status(device.id),
      wallet: wallet(store, device),
      provider: providerInfo(),
      guide: nodeGuide(),
    });
  }

  if (pathname === "/api/node/start" && method === "POST") {
    if (!checkLimit(res, limiters.node, device.id)) return;
    const body = await readBody(req, 16 * 1024);
    try {
      const result = await nodes.start(device.id, {
        model: body.model,
        scheduler: body.scheduler,
      });
      return sendJson(res, 200, {
        ...result,
        wallet: wallet(store, device),
      });
    } catch (error) {
      return sendError(res, 400, error.message, "node_start_failed");
    }
  }

  if (pathname === "/api/node/stop" && method === "POST") {
    if (!checkLimit(res, limiters.node, device.id)) return;
    const result = await nodes.stop(device.id);
    return sendJson(res, 200, { ...result, wallet: wallet(store, device) });
  }

  // Wallet ────────────────────────────────────────────────────────────────────
  if (pathname === "/api/wallet" && method === "GET") {
    return sendJson(res, 200, {
      wallet: wallet(store, device),
      leaderboard: store.leaderboard(10),
      network: store.publicStats(),
    });
  }

  // MCP ───────────────────────────────────────────────────────────────────────
  if (pathname === "/api/mcp" && method === "GET") {
    const servers = await mcp.list();
    return sendJson(res, 200, { servers });
  }

  const mcpMatch = pathname.match(/^\/api\/mcp\/([A-Za-z0-9_-]{2,40})\/toggle$/);
  if (mcpMatch && method === "POST") {
    if (!checkLimit(res, limiters.mcp, device.id)) return;
    const body = await readBody(req, 4096);
    try {
      const servers = await mcp.toggle(mcpMatch[1], Boolean(body.enabled));
      return sendJson(res, 200, { servers });
    } catch (error) {
      return sendError(res, 400, error.message, "mcp_toggle_failed");
    }
  }

  // Data controls ─────────────────────────────────────────────────────────────
  if (pathname === "/api/export" && method === "GET") {
    const { hash, ip, ipHash, ...safe } = device;
    return sendJson(res, 200, {
      exportedAt: new Date().toISOString(),
      device: safe,
      chats: store.chats(device.id),
      node: store.node(device.id),
      wallet: wallet(store, device),
    });
  }

  if (pathname === "/api/me" && method === "DELETE") {
    await nodes.stop(device.id).catch(() => {});
    store.deleteDevice(device.id);
    return sendJson(res, 200, { ok: true, deleted: true });
  }

  return sendError(res, 404, "Метод не найден", "not_found");
}

function settleCredits(device, usage, engine) {
  const active = nodeActive(store, device.id);
  const multiplier = active ? PRICING.nodeDiscount : 1;
  const raw =
    (usage.promptTokens / 1000) * PRICING.pricePromptPer1k +
    (usage.completionTokens / 1000) * PRICING.priceCompletionPer1k;
  const intended = Math.max(0.01, raw * multiplier);
  const result = charge(store, device, usage, `inference:${engine}`);
  if (!result.ok) {
    const available = Math.max(0, Number(device.credits || 0));
    device.credits = 0;
    device.lifetimeSpent = round((device.lifetimeSpent || 0) + available, 4);
    store.resetDaily(device).spent = round(store.resetDaily(device).spent + available, 4);
    store.bumpStats({ totalCreditsSpent: available });
    store.addLedger(device, {
      type: "spend",
      amount: -available,
      reason: "inference_overdraft",
      note: "баланс исчерпан",
      tokens: usage.totalTokens,
    });
    return {
      cost: round(available, 3),
      intended: round(intended, 3),
      discount: active ? `${Math.round((1 - multiplier) * 100)}%` : "0%",
      active,
    };
  }
  return {
    cost: result.cost,
    intended: round(intended, 3),
    discount: active ? `${Math.round((1 - multiplier) * 100)}%` : "0%",
    active,
  };
}

function nodeGuide() {
  return {
    install: "https://github.com/GradientHQ/parallax",
    steps: [
      "Установите Parallax (Windows installer или ./install.sh на Linux/macOS).",
      "Запустите планировщик: parallax run --host 0.0.0.0",
      "Скопируйте scheduler ID из логов в поле ниже.",
      "Нажмите «Стать нодой» — Grid выполнит parallax join за вас.",
    ],
    note: "Без установленного Parallax запускается демо-нода: начисления и телеметрия работают, реальные слои модели не загружаются.",
  };
}

const server = http.createServer(async (req, res) => {
  const start = now();
  let url;
  try {
    url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  } catch {
    return sendError(res, 400, "Некорректный URL", "bad_url");
  }
  try {
    if (url.pathname.startsWith("/api/")) {
      if (!checkLimit(res, limiters.api, clientIp(req), "Слишком много запросов")) return;
      await handleApi(req, res, url);
    } else if (req.method === "GET" || req.method === "HEAD") {
      serveStatic(req, res, url.pathname);
    } else {
      sendError(res, 405, "Метод не разрешён", "method_not_allowed");
    }
  } catch (error) {
    if (!res.headersSent) {
      sendError(res, error.status || 500, error.expose ? error.message : "Внутренняя ошибка", "server_error");
    } else {
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
    if (!error.status || error.status >= 500) {
      console.error("[grid] request error:", error);
    }
  }
  const ms = now() - start;
  if (url.pathname.startsWith("/api/") && ms > 1500) {
    console.log(`[grid] slow ${req.method} ${url.pathname} ${ms}ms`);
  }
});

const tick = setInterval(() => {
  nodes.tick().catch((error) => console.error("[grid] node tick:", error.message));
}, 12_000);
tick.unref?.();

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Порт ${config.port} занят. Задайте PORT в .env.`);
    process.exit(1);
  }
  console.error(error);
});

server.listen(config.port, config.host, async () => {
  const gpu = await detectGpu().catch(() => null);
  console.log("");
  console.log("  ┌─────────────────────────────────────────────┐");
  console.log("  │  PARALLAX GRID · local compute network      │");
  console.log("  └─────────────────────────────────────────────┘");
  console.log(`  Web:      http://${config.host}:${config.port}`);
  console.log(`  Provider: ${config.parallax.url} (${config.parallax.model})`);
  console.log(`  GPU:      ${gpu ? gpu.name : "не обнаружена (демо-нода доступна)"}`);
  console.log(`  Demo:     ${config.demoMode ? "on" : "off"}`);
  console.log("");
  probe().catch(() => {});
  mcp.list().catch(() => {});
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[grid] ${signal}: останавливаю ноды и сохраняю состояние…`);
  clearInterval(tick);
  await nodes.stopAll().catch(() => {});
  mcp.closeAll();
  store.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2500).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("uncaughtException", (error) => {
  console.error("[grid] uncaught:", error);
  shutdown("uncaughtException");
});
process.on("unhandledRejection", (error) => {
  console.error("[grid] unhandled rejection:", error);
});
