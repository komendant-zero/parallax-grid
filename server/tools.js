import { calculate } from "./math.js";
import { anonName, escapeHtml, truncate } from "./utils.js";

const PRIVATE_HOST =
  /^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|::1|\[::1\]|fc|fd|fe80|\.local$)/i;

function assertPublicUrl(raw) {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    throw new Error("Некорректный URL");
  }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Разрешены только http(s)");
  const host = url.hostname.toLowerCase();
  if (PRIVATE_HOST.test(host) || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("Локальные и приватные адреса заблокированы");
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b] = host.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254)) throw new Error("Приватный IP");
    if (a === 192 && b === 168) throw new Error("Приватный IP");
    if (a === 172 && b >= 16 && b <= 31) throw new Error("Приватный IP");
    if (a >= 224) throw new Error("Служебный IP");
  }
  return url;
}

async function fetchText(rawUrl) {
  let url = assertPublicUrl(rawUrl);
  for (let hop = 0; hop < 4; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    let response;
    try {
      response = await fetch(url, {
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "user-agent": "ParallaxGrid/0.1 (+https://github.com/)",
          accept: "text/html,text/plain,application/json;q=0.9,*/*;q=0.5",
        },
      });
    } catch (error) {
      throw new Error(`Не удалось загрузить: ${error.message}`);
    } finally {
      clearTimeout(timer);
    }
    if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
      url = assertPublicUrl(new URL(response.headers.get("location"), url).toString());
      continue;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const type = response.headers.get("content-type") || "";
    if (/^(image|audio|video|application\/pdf|application\/zip)/i.test(type)) {
      throw new Error(`Неподдерживаемый тип: ${type}`);
    }
    const reader = response.body?.getReader();
    if (!reader) return { url: url.toString(), text: "" };
    const chunks = [];
    let total = 0;
    const decoder = new TextDecoder();
    while (total < 220_000) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      chunks.push(decoder.decode(value, { stream: true }));
    }
    reader.cancel().catch(() => {});
    let text = chunks.join("");
    if (/html/i.test(type)) {
      text = text
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/\s+/g, " ")
        .trim();
    }
    return { url: url.toString(), text: truncate(text, 9000) };
  }
  throw new Error("Слишком много перенаправлений");
}

export function buildTools({ store, device, chat, mcp }) {
  const defs = [
    {
      type: "function",
      function: {
        name: "get_time",
        description: "Текущие дата и время (UTC и локальное для устройства).",
        parameters: {
          type: "object",
          properties: {
            timezone: { type: "string", description: "IANA timezone, например Europe/Moscow" },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "calculate",
        description: "Безопасно вычислить арифметическое выражение. Поддерживает + − * / % ^, sqrt, log, sin, min, max и константы pi/e.",
        parameters: {
          type: "object",
          properties: { expression: { type: "string" } },
          required: ["expression"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "fetch_url",
        description: "Загрузить публичную веб-страницу или JSON по http(s) и вернуть очищенный текст. Приватные адреса запрещены.",
        parameters: {
          type: "object",
          properties: { url: { type: "string" } },
          required: ["url"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "remember",
        description: "Сохранить факт в личную память устройства (до 2 КБ). Используй для устойчивых предпочтений пользователя.",
        parameters: {
          type: "object",
          properties: {
            key: { type: "string", description: "Короткий ключ, например style" },
            value: { type: "string" },
          },
          required: ["key", "value"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "recall",
        description: "Прочитать личную память устройства. Без ключа возвращает всё.",
        parameters: {
          type: "object",
          properties: { key: { type: "string" } },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "save_artifact",
        description: "Сохранить артефакт (документ, код, план) в панель артефактов чата, чтобы пользователь мог его открыть и скачать.",
        parameters: {
          type: "object",
          properties: {
            title: { type: "string" },
            content: { type: "string" },
            language: { type: "string", description: "md, js, py, json…" },
          },
          required: ["title", "content"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "network_stats",
        description: "Живая статистика сети Parallax Grid: активные ноды, токены, кредиты, лидерборд.",
        parameters: { type: "object", properties: {} },
      },
    },
  ];

  const implementations = {
    async get_time(args) {
      const timezone = String(args.timezone || "").trim();
      const date = new Date();
      let local = null;
      if (timezone) {
        try {
          local = new Intl.DateTimeFormat("ru-RU", {
            dateStyle: "full",
            timeStyle: "long",
            timeZone: timezone,
          }).format(date);
        } catch {
          throw new Error(`Неизвестный часовой пояс: ${timezone}`);
        }
      }
      return {
        utc: date.toISOString(),
        unix: Math.floor(date.getTime() / 1000),
        local: local || date.toLocaleString("ru-RU"),
        timezone: timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
    },
    async calculate(args) {
      const expression = String(args.expression || "");
      const value = calculate(expression);
      return { expression, value };
    },
    async fetch_url(args) {
      return fetchText(args.url);
    },
    async remember(args) {
      const key = String(args.key || "").trim().slice(0, 60);
      const value = truncate(args.value, 2000);
      if (!key) throw new Error("Пустой ключ");
      device.memory ||= {};
      if (!device.memory[key] && Object.keys(device.memory).length >= 64) {
        const oldest = Object.entries(device.memory).sort((a, b) => a[1].ts - b[1].ts)[0];
        if (oldest) delete device.memory[oldest[0]];
      }
      device.memory[key] = { value, ts: Date.now() };
      store.scheduleSave();
      return { saved: key };
    },
    async recall(args) {
      const key = String(args.key || "").trim();
      if (key) {
        const item = device.memory?.[key];
        return item ? { key, value: item.value } : { key, value: null };
      }
      return {
        memory: Object.fromEntries(
          Object.entries(device.memory || {}).map(([k, v]) => [k, v.value]),
        ),
      };
    },
    async save_artifact(args) {
      const title = String(args.title || "Артефакт").slice(0, 120);
      const content = String(args.content || "").slice(0, 60_000);
      const language = String(args.language || "md").slice(0, 20);
      const artifact = store.addArtifact(device.id, chat.id, { title, content, language });
      return { id: artifact?.id, title, language, chars: content.length };
    },
    async network_stats() {
      return { ...store.publicStats(), leaderboard: store.leaderboard(5) };
    },
  };

  async function execute(name, args = {}) {
    if (name.startsWith("mcp__")) {
      if (!mcp) throw new Error("MCP не подключён");
      return mcp.call(name, args);
    }
    const fn = implementations[name];
    if (!fn) throw new Error(`Неизвестный инструмент: ${name}`);
    return fn(args || {});
  }

  async function allDefinitions() {
    if (!mcp) return defs;
    let mcpTools = [];
    try {
      mcpTools = await mcp.getTools();
    } catch {
      mcpTools = [];
    }
    return [...defs, ...mcpTools];
  }

  function describe() {
    return {
      builtin: defs.map((d) => ({ name: d.function.name, description: d.function.description })),
      device: anonName(device.id),
    };
  }

  return { defs, execute, allDefinitions, describe };
}

export function toolResultToText(result) {
  if (result == null) return "ok";
  if (typeof result === "string") return truncate(result, 8000);
  if (typeof result.text === "string") return truncate(result.text, 8000);
  return truncate(JSON.stringify(result, null, 2), 8000);
}

export function sanitizeToolArgs(value) {
  try {
    return escapeHtml(JSON.stringify(value ?? {})).slice(0, 1200);
  } catch {
    return "{}";
  }
}
