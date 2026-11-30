import { config } from "./config.js";
import { estimateTokens, sleep } from "./utils.js";

const state = {
  checkedAt: 0,
  online: false,
  models: [],
  latencyMs: null,
  error: null,
};

export function providerInfo() {
  return {
    name: "Parallax",
    url: config.parallax.url,
    model: config.parallax.model,
    online: state.online,
    checkedAt: state.checkedAt,
    latencyMs: state.latencyMs,
    error: state.error,
    demoAllowed: config.demoMode,
  };
}

export async function probe(force = false) {
  if (!force && Date.now() - state.checkedAt < 20_000) return state;
  state.checkedAt = Date.now();
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(`${config.parallax.url}/models`, {
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json().catch(() => null);
    state.models = Array.isArray(data?.data)
      ? data.data.map((m) => String(m.id || m.model || "")).filter(Boolean)
      : [];
    state.online = true;
    state.error = null;
    state.latencyMs = Date.now() - started;
  } catch (error) {
    state.online = false;
    state.error = error.name === "AbortError" ? "timeout" : error.message;
    state.models = [];
    state.latencyMs = null;
  } finally {
    clearTimeout(timer);
  }
  return state;
}

function headers() {
  const h = { "content-type": "application/json", accept: "text/event-stream" };
  if (process.env.PARALLAX_API_KEY) h.authorization = `Bearer ${process.env.PARALLAX_API_KEY}`;
  return h;
}

function timeoutSignal(ms = 180_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  timer.unref?.();
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

/** Streams a chat completion. Yields {type: "delta"|"reasoning"|"usage"}. */
export async function* streamChat({ model, messages, temperature = 0.7, maxTokens = 1600 }) {
  await probe();
  if (!state.online) throw new InferenceUnavailable(state.error || "Parallax недоступен");
  const timeout = timeoutSignal();
  try {
    const response = await fetch(`${config.parallax.url}/chat/completions`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        model: model || config.parallax.model,
        messages,
        stream: true,
        temperature,
        max_tokens: maxTokens,
        stream_options: { include_usage: true },
      }),
      signal: timeout.signal,
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`Parallax HTTP ${response.status}: ${body.slice(0, 300)}`);
    }
    yield* parseSse(response.body);
  } finally {
    timeout.clear();
  }
}

async function* parseSse(body) {
  if (!body) throw new Error("Пустой ответ Parallax");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let promptTokens = 0;
  let completionTokens = 0;
  let finished = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") {
        finished = true;
        continue;
      }
      let payload;
      try {
        payload = JSON.parse(data);
      } catch {
        continue;
      }
      if (payload.usage) {
        promptTokens = payload.usage.prompt_tokens || promptTokens;
        completionTokens = payload.usage.completion_tokens || completionTokens;
      }
      const delta = payload.choices?.[0]?.delta;
      if (!delta) continue;
      if (delta.reasoning_content) yield { type: "reasoning", text: delta.reasoning_content };
      if (delta.content) {
        completionTokens += estimateTokens(delta.content);
        yield { type: "delta", text: delta.content };
      }
    }
  }
  yield {
    type: "usage",
    usage: {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      estimated: !completionTokens,
    },
    finished,
  };
}

/** Non-streaming completion, used by the agent tool loop. */
export async function completeChat({ model, messages, tools, temperature = 0.4, maxTokens = 1600 }) {
  await probe();
  if (!state.online) throw new InferenceUnavailable(state.error || "Parallax недоступен");
  const timeout = timeoutSignal();
  try {
    const body = {
      model: model || config.parallax.model,
      messages,
      stream: false,
      temperature,
      max_tokens: maxTokens,
    };
    if (tools?.length) {
      body.tools = tools;
      body.tool_choice = "auto";
    }
    const response = await fetch(`${config.parallax.url}/chat/completions`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(body),
      signal: timeout.signal,
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`Parallax HTTP ${response.status}: ${text.slice(0, 300)}`);
    }
    const payload = await response.json();
    const message = payload.choices?.[0]?.message || {};
    return {
      content: message.content || "",
      reasoning: message.reasoning_content || "",
      toolCalls: Array.isArray(message.tool_calls) ? message.tool_calls : [],
      usage: {
        promptTokens: payload.usage?.prompt_tokens || 0,
        completionTokens: payload.usage?.completion_tokens || 0,
      },
      finishReason: payload.choices?.[0]?.finish_reason || "stop",
    };
  } finally {
    timeout.clear();
  }
}

export class InferenceUnavailable extends Error {
  constructor(message) {
    super(message);
    this.name = "InferenceUnavailable";
    this.code = "inference_unavailable";
  }
}

// ── Demo engine ───────────────────────────────────────────────────────────────
// Deterministic, honest, and useful without a GPU. Every reply is labelled in
// the UI; the server also announces engine="demo" in the meta SSE event.

function lastUserMessage(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "user") return String(messages[i].content || "");
  }
  return "";
}

function demoFooter() {
  return "\n\n---\n*Демо-движок Parallax Grid. Запустите `parallax run` и обновите страницу — ответы начнёт генерировать модель на вашей видеокарте.*";
}

export function mockToolPlan(text, mcpTools = []) {
  const lower = String(text).toLowerCase();
  const plan = [];
  const has = (name) => mcpTools.includes(name);
  if (/(котор(ый|ое) час|время|дата|time|date)/i.test(lower)) plan.push({ name: "get_time", args: {} });
  if (/(посчитай|сколько будет|вычисли|calculate|sqrt)/i.test(lower)) {
    const match = String(text).match(/(-?\d[\d\s.,*/+%^().-]{1,80})/);
    plan.push({ name: "calculate", args: { expression: match ? match[1].replace(",", ".") : "2+2" } });
  }
  if (/(кубик|кости|dice|random)/i.test(lower) && has("mcp__grid-demo__roll_dice")) {
    plan.push({ name: "mcp__grid-demo__roll_dice", args: { sides: 6, count: 2 } });
  }
  if (/(хеш|sha-?256|hash)/i.test(lower) && has("mcp__grid-demo__sha256")) {
    plan.push({ name: "mcp__grid-demo__sha256", args: { text } });
  }
  if (/(слов|word count|символ)/i.test(lower) && has("mcp__grid-demo__word_count")) {
    plan.push({ name: "mcp__grid-demo__word_count", args: { text } });
  }
  if (/(статистик|лидерборд|сколько нод|сеть|network)/i.test(lower)) {
    plan.push({ name: "network_stats", args: {} });
  }
  return plan.slice(0, 3);
}

function topicReply(text) {
  const lower = text.toLowerCase();
  if (/^(привет|здравств|hello|hi|хай|добрый)/i.test(text.trim()) || text.trim().length < 4) {
    return `Привет! Я интерфейс **Parallax Grid** — сети, где каждый ПК отдаёт свою видеокарту под общий инференс.

Сейчас вы в **демо-режиме**: полноценная модель ещё не подключена. Что можно сделать прямо сейчас:

1. Нажмите **«Стать нодой»** в шапке — увидите, как начисляются кредиты за аптайм.
2. Включите режим **Агент** и попросите: «Кинь два кубика и посчитай 17×23» — сработает настоящий MCP-инструмент.
3. Запустите Parallax на этой машине, и ответы начнёт писать локальная модель.

Чем помочь? Могу объяснить экономику кредитов, архитектуру или подключение MCP.${demoFooter()}`;
  }
  if (/(кредит|токен|экономик|стоимость|цена|тариф|скидк)/i.test(lower)) {
    return `## Как устроены кредиты

**Grid Credits (GC)** — внутренняя единица расчёта за инференс. 1 GC ≈ 1 тысяча токенов ответа.

| Сценарий | Списание |
|---|---|
| Обычный чат | 1 GC / 1K токенов ответа |
| Нода активна | **0.05 GC / 1K** — скидка 95% |
| Аптайм ноды | **+3 GC / минута** |
| Приглашение друга | **+750 GC** вам, **+250 GC** другу |

Ключевая идея: если вы делитесь GPU, сеть платит вам больше, чем стоит ваш собственный инференс. Кредиты не покупаются за фиат — их можно только заработать вычислениями или приглашениями, поэтому экономика не превращается в скрытую подписку.

Дневной лимит начислений — 720 GC, чтобы один ПК не мог бесконечно фармить. Подробная математика — в \`docs/ECONOMY.md\`.${demoFooter()}`;
  }
  if (/(нод|parallax|видеокарт|gpu|кластер|подключ)/i.test(lower)) {
    return `## Как ПК становится нодой

1. Установите [Parallax](https://github.com/GradientHQ/parallax) и запустите планировщик: \`parallax run --host 0.0.0.0\`.
2. Вставьте ID планировщика в панель **«Стать нодой»** или задайте \`PARALLAX_SCHEDULER\` в \`.env\`.
3. Нажмите одну кнопку. Сервер выполнит \`parallax join -s <id>\` от вашего имени и начнёт слать heartbeat.
4. Пока процесс жив, кредиты капают каждую секунду, а инференс для вас стоит на 95% меньше.

Если Parallax не найден, интерфейс честно включит **демо-ноду**: телеметрия и начисления работают, но реальные слои модели не загружаются. Для продакшена нужен \`PARALLAX_ALLOW_SPAWN=true\` и установленный CLI.${demoFooter()}`;
  }
  if (/(код|code|напиши|функци|javascript|python|react|api)/i.test(lower)) {
    return `Вот минимальный клиент к OpenAI-совместимому API Parallax — тот же контракт использует Grid:

\`\`\`js
const res = await fetch("http://localhost:3001/v1/chat/completions", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    model: "Qwen/Qwen3.5-0.8B",
    messages: [{ role: "user", content: "Привет!" }],
    stream: true,
  }),
});

for await (const chunk of res.body) {
  // парсим SSE-строки "data: {...}"
  process.stdout.write(chunk);
}
\`\`\`

В режиме **Агент** этот же запрос дополняется \`tools\`, а Grid выполняет tool-calls, показывает шаги в инспекторе и сохраняет результат как артефакт.

Скажите, какой стек и задачу вы имеете в виду — соберу более конкретный пример.${demoFooter()}`;
  }
  if (/(mcp|инструмент|tool)/i.test(lower)) {
    return `## MCP в Parallax Grid

Сервер поднимает stdio-клиент MCP, делает \`initialize → tools/list\` и отдаёт модели найденные инструменты с префиксом \`mcp__<server>__<tool>\`. Сейчас включён **Grid Demo** — попросите «брось два кубика» или «посчитай слова в этой фразе».

Добавить свой сервер:

\`\`\`json
// mcp.servers.json
{
  "servers": [{
    "name": "my-server",
    "command": "node",
    "args": ["path/to/server.js"],
    "enabled": true
  }]
}
\`\`\`

Через API нельзя добавить произвольную команду — только включить серверы из allowlist. Это защищает от RCE, если кто-то получил доступ к аккаунту.${demoFooter()}`;
  }
  if (/(приват|аноним|истори|данн)/i.test(lower)) {
    return `## Приватность по умолчанию

- У каждого ПК свой **анонимный ключ устройства**; история чатов лежит в отдельной партиции на сервере и не пересекается с другими.
- Нет email, телефона и OAuth — имя генерируется как «Аноним A1B2» и меняется в настройках.
- **Приватный режим** вообще не сохраняет чат на сервере: сообщения уходят только в модель, история остаётся в \`localStorage\`.
- Кнопка «Удалить всё» стирает устройство, чаты, память инструментов и останавливает ноду.

Важно: при использовании облачной модели запрос всё равно покидает устройство. Полная приватность — только с локальным Parallax.${demoFooter()}`;
  }
  return `Разберу запрос по шагам — но сначала честное предупреждение: сейчас отвечает **демо-движок**, а не языковая модель.

**Что уже работает в этой сборке**
- Чат с SSE-стримингом, режимы Чат / Агент / План, артефакты и таймлайн шагов.
- Один-клик нода, телеметрия GPU, начисления кредитов и скидка 95% на инференс.
- MCP-клиент с живым демо-сервером (\`roll_dice\`, \`word_count\`, \`sha256\`).
- Анонимные устройства, раздельная история, приватный режим, рефералы.

**Чтобы получить настоящий ответ на «${text.replace(/\s+/g, " ").slice(0, 120)}»**
1. Установите Parallax и запустите \`parallax run -m Qwen/Qwen3.5-0.8B\`.
2. Проверьте \`PARALLAX_URL\` в \`.env\` (по умолчанию \`http://127.0.0.1:3001/v1\`).
3. Обновите страницу — бейдж «Demo» сменится на «Parallax».

А пока попробуйте режим **Агент** с инструментами — это не имитация: MCP-вызовы выполняются по-настоящему.${demoFooter()}`;
}

export async function* mockStream({ messages, mode = "chat" }) {
  const text = topicReply(lastUserMessage(messages));
  const chunks = text.match(/\s*\S+/g) || [text];
  let buffer = "";
  for (let i = 0; i < chunks.length; i += 1) {
    buffer += chunks[i];
    if (buffer.length >= 14 || i === chunks.length - 1) {
      yield { type: "delta", text: buffer };
      buffer = "";
      await sleep(12);
    }
  }
  const completionTokens = estimateTokens(text);
  yield {
    type: "usage",
    usage: {
      promptTokens: estimateTokens(messages.map((m) => m.content).join(" ")),
      completionTokens,
      totalTokens: completionTokens,
      estimated: true,
    },
  };
}

export function mockFinalAnswer(text, toolResults, mode) {
  if (!toolResults.length) return topicReply(text);
  const lines = [
    `## Результат инструментов`,
    ``,
    `Запрос: «${String(text).replace(/\s+/g, " ").slice(0, 160)}»`,
    ``,
  ];
  for (const item of toolResults) {
    lines.push(`### \`${item.name}\``);
    lines.push("```json");
    lines.push(item.pretty || item.text);
    lines.push("```");
    lines.push("");
  }
  if (toolResults.some((r) => r.name.includes("roll_dice"))) {
    lines.push("Кубики брошены локальным MCP-сервером через stdio JSON-RPC — это настоящий вызов инструмента, а не текст, придуманный моделью.");
    lines.push("");
  }
  if (mode === "plan") {
    lines.push("**План дальше**");
    lines.push("1. Подключить Parallax и заменить демо-движок локальной моделью.");
    lines.push("2. Включить нужные MCP-серверы в настройках.");
    lines.push("3. Сохранить итог как артефакт — он появится в правой панели.");
  } else {
    lines.push("Хотите, чтобы я оформил это как артефакт или сделал следующий шаг?");
  }
  lines.push(demoFooter());
  return lines.join("\n");
}

export async function* mockChunked(text) {
  const chunks = text.match(/[\s\S]{1,18}/g) || [text];
  for (const chunk of chunks) {
    yield { type: "delta", text: chunk };
    await sleep(10);
  }
}
