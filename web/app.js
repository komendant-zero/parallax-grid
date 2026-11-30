import { icon } from "./icons.js";
import { renderMarkdown, plainText } from "./markdown.js";
import {
  escapeHtml,
  formatCredits,
  formatNumber,
  timeAgo,
  clockTime,
  dayLabel,
  bytes,
  clamp,
} from "./safe.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const LS = {
  token: "pg.token",
  mode: "pg.mode",
  model: "pg.model",
  tools: "pg.tools",
  scheduler: "pg.scheduler",
  local: (id) => `pg.local.${id}`,
};

const state = {
  token: localStorage.getItem(LS.token) || "",
  me: null,
  wallet: null,
  node: null,
  models: [],
  provider: null,
  mcp: [],
  chats: [],
  current: null,
  timeline: [],
  artifacts: [],
  plan: [],
  planSteps: [],
  mode: localStorage.getItem(LS.mode) || "agent",
  model: localStorage.getItem(LS.model) || "auto",
  tools: localStorage.getItem(LS.tools) !== "false",
  privateMode: false,
  engine: "demo",
  streaming: false,
  controller: null,
  tab: "timeline",
  search: "",
  network: null,
  nodeTimer: null,
  nearBottom: true,
  activeMsgId: null,
  lastUserText: "",
  booted: false,
};

// ── Boot ─────────────────────────────────────────────────────────────────────
init();

async function init() {
  fillStaticIcons();
  bindEvents();

  const params = new URLSearchParams(location.search);
  const ref = params.get("ref") || "";
  const join = params.get("join") === "1";
  if (ref) localStorage.setItem("pg.ref", ref);

  try {
    await bootstrap(ref);
  } catch (error) {
    showFatal(error);
    return;
  }

  state.privateMode = Boolean(state.me?.device?.prefs?.privateMode);
  state.mode = state.me?.device?.prefs?.mode || state.mode;
  state.model = localStorage.getItem(LS.model) || state.me?.device?.prefs?.model || "auto";

  const [, , , chats] = await Promise.all([
    loadMe().catch(() => {}),
    loadModels().catch(() => {}),
    loadMcp().catch(() => {}),
    state.privateMode ? Promise.resolve() : loadChats().catch(() => {}),
  ]);

  if (state.privateMode) loadLocalChats();
  else if (chats) state.chats = chats;

  await Promise.all([refreshNode().catch(() => {}), refreshWallet().catch(() => {})]);
  state.booted = true;

  const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
  const chatId = hash.get("c") || params.get("c");
  if (chatId && !state.privateMode) {
    await openChat(chatId).catch(() => {});
  } else {
    renderAll();
  }

  if (join) setTimeout(() => openNodeModal(), 250);

  if (params.get("ref")) {
    const url = new URL(location.href);
    url.searchParams.delete("ref");
    history.replaceState({}, "", url.pathname + url.search + url.hash);
  }
  if (join) {
    const url = new URL(location.href);
    url.searchParams.delete("join");
    history.replaceState({}, "", url.pathname + url.search + url.hash);
  }

  setInterval(pollBackground, 20_000);
  setInterval(() => {
    if (state.streaming) return;
    refreshWallet().catch(() => {});
  }, 45_000);
}

function fillStaticIcons() {
  for (const el of $$("[data-icon]")) {
    if (el.children.length) continue;
    el.innerHTML = icon(el.dataset.icon, 16);
  }
  $("#sendBtn").innerHTML = icon("send", 16);
  $("#sidebarClose").innerHTML = icon("close", 16);
  $("#sidebarOpen").innerHTML = icon("menu", 17);
  $("#inspectorToggle").innerHTML = icon("panel", 16);
  $("#inspectorClose").innerHTML = icon("close", 16);
  $("#settingsBtn").innerHTML = icon("settings", 15);
}

async function bootstrap(ref) {
  const hadToken = Boolean(state.token);
  const result = await api("/api/bootstrap", {
    method: "POST",
    body: { ref: ref || localStorage.getItem("pg.ref") || "" },
    auth: hadToken,
    retryAuth: false,
  }).catch(async (error) => {
    if (hadToken && (error.status === 401 || error.status === 400)) {
      state.token = "";
      localStorage.removeItem(LS.token);
      return api("/api/bootstrap", { method: "POST", body: { ref } });
    }
    throw error;
  });
  if (result.token) {
    state.token = result.token;
    localStorage.setItem(LS.token, result.token);
  }
  if (!state.token) throw new Error("Не удалось создать ключ устройства");
  state.me = result;
  state.wallet = result.device?.wallet || null;
  if (result.referral?.ok) {
    toast(`Реферальный бонус +${result.referral.bonus} GC. Пригласил: ${result.referral.inviter}`, "success", 6000);
    localStorage.removeItem("pg.ref");
  }
}

async function api(path, { method = "GET", body, auth = true, retryAuth = true } = {}) {
  const headers = { accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (auth && state.token) headers.authorization = `Bearer ${state.token}`;
  const response = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.error?.message || `HTTP ${response.status}`);
    error.status = response.status;
    error.code = data?.error?.code;
    if (response.status === 401 && retryAuth && state.token) {
      state.token = "";
      localStorage.removeItem(LS.token);
      await bootstrap("").catch(() => {});
      return api(path, { method, body, auth, retryAuth: false });
    }
    throw error;
  }
  return data;
}

async function loadMe() {
  const data = await api("/api/me");
  state.me = { ...state.me, ...data };
  state.wallet = data.wallet;
  state.privateMode = Boolean(data.device?.prefs?.privateMode);
  applyNode(data.node);
  renderIdentity();
  renderBalance();
  return data;
}

async function loadModels() {
  const data = await api("/api/models");
  state.models = data.models || [];
  state.provider = data.provider;
  if (state.provider?.online) state.engine = "parallax";
  populateModels();
  renderEngineBadge();
}

async function loadMcp() {
  const data = await api("/api/mcp");
  state.mcp = data.servers || [];
  renderInspector();
}

async function loadChats() {
  const data = await api("/api/chats");
  state.chats = data.chats || [];
  renderChatList();
  return state.chats;
}

async function refreshWallet() {
  if (!state.token) return;
  const data = await api("/api/wallet");
  state.wallet = data.wallet;
  state.network = { ...(state.network || {}), ...data.network, leaderboard: data.leaderboard };
  renderBalance();
  renderDiscount();
  if (state.tab === "timeline") renderInspector();
}

async function refreshNode() {
  if (!state.token) return;
  const data = await api("/api/node");
  applyNode(data.node);
  if (data.wallet) state.wallet = { ...state.wallet, ...data.wallet };
  renderNodePills();
  renderBalance();
  renderDiscount();
  if ($("#modalRoot").children.length) {
    const backdrop = $("#modalRoot .modal-backdrop");
    if (backdrop?.dataset.modal === "node") updateNodeModal(data.node);
  }
}

function applyNode(node) {
  state.node = node;
  if (node?.state === "active") {
    state.engine = state.provider?.online ? "parallax" : state.engine;
  }
  renderNodePills();
}

async function pollBackground() {
  if (!state.token) return;
  try {
    await refreshNode();
    if (state.node?.state === "active") await refreshWallet();
    const net = await fetch("/api/network").then((r) => r.json()).catch(() => null);
    if (net) {
      state.network = net;
      if (state.tab === "timeline" && !state.current) renderInspector();
    }
    if (!state.provider || Date.now() - (state.provider.checkedAt || 0) > 60_000) {
      const models = await api("/api/models").catch(() => null);
      if (models) {
        state.provider = models.provider;
        state.models = models.models;
        state.engine = models.provider?.online ? "parallax" : "demo";
        populateModels();
        renderEngineBadge();
      }
    }
  } catch {
    /* ignore background errors */
  }
}

// ── Identity / balance ───────────────────────────────────────────────────────
function renderIdentity() {
  const device = state.me?.device;
  if (!device) return;
  $("#userName").textContent = device.name || device.anon || "Аноним";
  $("#userAvatar").textContent = initials(device.name || device.anon || "AN");
}

function initials(name) {
  const parts = String(name).replace(/[^\p{L}\p{N} ]/gu, "").split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return String(name).slice(0, 2).toUpperCase();
}

function renderBalance() {
  const balance = state.wallet?.balance ?? state.me?.device?.wallet?.balance ?? 0;
  $("#balanceValue").textContent = `${formatCredits(balance)} GC`;
  $("#walletPillValue").textContent = formatCredits(balance);
  $("#balanceSub").textContent = state.node?.state === "active" ? "нода активна" : "GC";
  renderDiscount();
}

function renderDiscount() {
  const active = state.node?.state === "active";
  const hint = $("#discountHint");
  if (!hint) return;
  if (active) {
    hint.textContent = "нода активна · −95% · +3 GC/мин";
    hint.classList.remove("off");
  } else {
    hint.textContent = "нода выкл · 1 GC / 1K";
    hint.classList.add("off");
  }
  updateTokenEstimate();
}

function renderNodePills() {
  const active = state.node?.state === "active";
  const demo = state.node?.demo;
  const pill = $("#nodePill");
  const mini = $("#nodeMini");
  pill?.classList.toggle("node-on", active);
  mini?.classList.toggle("active", active);
  if ($("#nodePillLabel")) $("#nodePillLabel").textContent = active ? (demo ? "Демо-нода" : "Нода в сети") : "Нода выкл";
  if ($("#nodeMiniLabel")) $("#nodeMiniLabel").textContent = active ? (demo ? "Демо-нода активна" : "Нода в сети") : "Нода выключена";
  if ($("#nodeMiniEarn")) {
    $("#nodeMiniEarn").textContent = active
      ? `+${formatNumber(state.node?.earnedToday || 0)} GC`
      : "+3 GC/мин";
  }
  renderDiscount();
}

function renderEngineBadge() {
  const badge = $("#engineBadge");
  if (!badge) return;
  const online = state.provider?.online && state.engine !== "demo";
  badge.textContent = online ? "PARALLAX" : "DEMO";
  badge.className = `badge ${online ? "acid" : "warn"}`;
  badge.title = online
    ? "Подключён Parallax: ответы генерирует модель на GPU"
    : "Демо-движок: Parallax не подключён";
}

function populateModels() {
  const select = $("#modelSelect");
  if (!select) return;
  const current = state.model;
  select.innerHTML = state.models
    .map((model) => {
      const badge = model.loaded === true ? " ✓" : "";
      return `<option value="${escapeHtml(model.id)}">${escapeHtml(model.name)} · ${escapeHtml(model.tag)}${badge}</option>`;
    })
    .join("");
  if (!state.models.some((m) => m.id === current)) {
    state.model = "auto";
    localStorage.setItem(LS.model, "auto");
  }
  select.value = state.model;
}

// ── Chats list ───────────────────────────────────────────────────────────────
function loadLocalChats() {
  const key = LS.local(state.me?.device?.id || "anon");
  state.chats = JSON.parse(localStorage.getItem(key) || "[]");
  renderChatList();
}

function saveLocalChats() {
  const key = LS.local(state.me?.device?.id || "anon");
  const chats = state.chats.slice(0, 50);
  localStorage.setItem(key, JSON.stringify(chats));
}

function activeChats() {
  return state.privateMode ? state.chats : state.chats;
}

function renderChatList() {
  const container = $("#chatList");
  if (!container) return;
  const query = state.search.trim().toLowerCase();
  const chats = activeChats()
    .filter((chat) => !query || chat.title.toLowerCase().includes(query))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.updatedAt || 0) - (a.updatedAt || 0));

  if (!chats.length) {
    container.innerHTML = `<div class="chat-empty">${
      state.privateMode
        ? "Приватный режим включён. Здесь появятся чаты, которые не сохраняются на сервере."
        : query
          ? "Ничего не найдено."
          : "Пока пусто. Задайте первый вопрос — история появится здесь."
    }</div>`;
    return;
  }

  const groups = new Map();
  for (const chat of chats) {
    const key = chat.pinned ? "Закреплённые" : dayLabel(chat.updatedAt || chat.createdAt || Date.now());
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(chat);
  }

  container.innerHTML = [...groups.entries()]
    .map(
      ([label, items]) => `
      <div class="chat-group-label"><span>${escapeHtml(label)}</span><span class="count">${items.length}</span></div>
      ${items
        .map(
          (chat) => `
        <div class="chat-item ${state.current?.id === chat.id ? "active" : ""}" data-chat-id="${escapeHtml(chat.id)}" role="button" tabindex="0">
          ${chat.pinned ? `<span class="pin">${icon("bolt", 11)}</span>` : ""}
          <span class="ci-title">${escapeHtml(chat.title || "Новый чат")}</span>
          <button class="ci-more" data-chat-menu="${escapeHtml(chat.id)}" aria-label="Действия с чатом">${icon("settings", 12)}</button>
        </div>`,
        )
        .join("")}
    `,
    )
    .join("");
}

// ── Messages ─────────────────────────────────────────────────────────────────
function renderAll() {
  renderChatList();
  renderTopbar();
  renderControls();
  renderMessages();
  renderInspector();
  renderBalance();
  renderNodePills();
  renderEngineBadge();
  renderPrivacyBanner();
  setStreaming(state.streaming);
  updateTokenEstimate();
}

function renderControls() {
  $$("#modeToggle .mode-btn").forEach((btn) => btn.classList.toggle("active", btn.dataset.mode === state.mode));
  $("#toolsToggle")?.classList.toggle("on", state.tools);
  const select = $("#modelSelect");
  if (select && state.model) select.value = state.model;
}

function renderTopbar() {
  const title = state.current?.title || "Новый чат";
  $("#crumbTitle").textContent = title;
  document.title = `${title} · Parallax Grid`;
}

function renderPrivacyBanner() {
  const banner = $("#privateBanner");
  if (!banner) return;
  if (!state.privateMode) {
    banner.classList.add("hidden");
    banner.innerHTML = "";
    return;
  }
  banner.classList.remove("hidden");
  banner.innerHTML = `${icon("lock", 13)}<span>Приватный режим: сообщения не сохраняются на сервере, история — только в этом браузере.</span><button class="btn btn-sm" id="disablePrivate">Выключить</button>`;
  $("#disablePrivate")?.addEventListener("click", () => setPrivateMode(false));
}

function messages() {
  return state.current?.messages || [];
}

function renderMessages() {
  const box = $("#chatInner");
  if (!box) return;
  const list = messages();
  if (!state.current || !list.length) {
    box.innerHTML = renderEmpty();
    attachMessageDelegates();
    return;
  }
  const topline = `
    <div class="chat-topline">
      <span>${escapeHtml(state.current.mode || state.mode)} · ${escapeHtml(modelName(state.current.model || state.model))}</span>
      <span class="grow"></span>
      ${state.privateMode ? `<span class="private-chip">${icon("lock", 10)} private</span>` : `<span>${list.length} сообщ.</span>`}
    </div>`;
  const rendered = list
    .map((msg, index) => renderMessage(msg, index === list.length - 1))
    .join("");
  box.innerHTML = topline + `<div class="messages">${rendered}</div>`;
  attachMessageDelegates();
  scrollToBottom(false);
}

function renderEmpty() {
  const suggestions = [
    {
      action: "node",
      icon: "bolt",
      title: "Подключить этот ПК как ноду",
      sub: "одна кнопка · +3 GC/мин",
    },
    {
      prompt: "Кинь два кубика и посчитай 17×23",
      icon: "tool",
      title: "Проверить MCP-инструменты",
      sub: "настоящий tool-call",
    },
    {
      prompt: "Как устроена экономика кредитов?",
      icon: "wallet",
      title: "Разобраться в кредитах",
      sub: "−95% при активной ноде",
    },
    {
      prompt: "Напиши минимальный клиент к Parallax API",
      icon: "layers",
      title: "Собрать что-то на Parallax",
      sub: "код + артефакт",
    },
  ];
  return `
    <div class="empty-hero">
      <div class="eh-mark">
        <span class="orb"><img src="/assets/favicon.svg" alt="" /></span>
        <span class="tag">${state.privateMode ? "private session" : "anonymous device"} · ${escapeHtml(state.me?.device?.id?.slice(-4) || "grid")}</span>
      </div>
      <h1>Чем займёмся,<br /><em>${escapeHtml(firstName(state.me?.device?.name))}?</em></h1>
      <p>Агент умеет вызывать инструменты, писать код и сохранять артефакты. Модель запускается на GPU участников сети — или в демо-режиме, если Parallax ещё не подключён.</p>
      <div class="suggestions">
        ${suggestions
          .map(
            (s) => `
          <button class="suggestion" ${s.action ? `data-action="${s.action}"` : `data-prompt="${escapeHtml(s.prompt)}"`}>
            <span class="si">${icon(s.icon, 15)}</span>
            <span><span class="st">${escapeHtml(s.title)}</span><span class="ss">${escapeHtml(s.sub)}</span></span>
          </button>`,
          )
          .join("")}
      </div>
      <div class="hero-note">${icon("alert", 12)} ${
        state.provider?.online
          ? "Parallax подключён: ответы генерирует локальная модель."
          : "Parallax не найден — сейчас отвечает демо-движок. Инструменты при этом настоящие."
      }</div>
    </div>`;
}

function firstName(name) {
  const value = String(name || "друг").trim();
  if (/^аноним/i.test(value)) return "друг";
  return value.split(/\s+/)[0] || "друг";
}

function modelName(id) {
  if (!id || id === "auto") return state.provider?.online ? "Parallax" : "Demo engine";
  const model = state.models.find((m) => m.id === id || m.model === id);
  return model?.name || String(id).split("/").pop();
}

function renderMessage(msg, isLast) {
  if (msg.role === "user") {
    return `
      <div class="msg user" data-msg-id="${escapeHtml(msg.id || "")}">
        <div class="msg-avatar user">ВЫ</div>
        <div class="msg-main">
          <div class="msg-head">
            <span class="msg-time">${clockTime(msg.ts)}</span>
            <span class="msg-author">Вы</span>
          </div>
          <div class="msg-body">${escapeHtml(msg.content || "").replaceAll("\n", "<br>")}</div>
          <div class="msg-actions">
            <button class="btn-icon sm" data-copy="${escapeHtml(msg.id || "")}" title="Копировать">${icon("copy", 13)}</button>
          </div>
        </div>
      </div>`;
  }
  const engine = msg.engine || (state.provider?.online ? "parallax" : "demo");
  const usage = msg.usage
    ? `${formatNumber(msg.usage.totalTokens || 0)} ток.${msg.cost ? ` · ${Number(msg.cost).toFixed(2)} GC` : ""}`
    : "";
  const plan = isLast && state.current?.plan?.length
    ? `<div class="plan-inline"><div class="pl-head">План</div><ol>${state.current.plan
        .map((s) => `<li>${escapeHtml(s)}</li>`)
        .join("")}</ol></div>`
    : "";
  const status = msg.streaming
    ? `<div class="msg-status" data-status><span class="spinner"></span><span>${escapeHtml(msg.status || "Думаю…")}</span></div>`
    : "";
  const reasoning = msg.reasoning
    ? `<details class="reasoning"><summary>Размышления</summary><div>${escapeHtml(msg.reasoning)}</div></details>`
    : "";
  const toolLines = msg.streaming && state.timeline.length
    ? `<div class="tool-inline">${state.timeline
        .filter((t) => t.kind === "tool")
        .slice(-4)
        .map(
          (t) => `<div class="tool-line ${t.ok === false ? "err" : t.status === "run" ? "running" : "ok"}">
            ${icon("tool", 11)}<span class="tl-name">${escapeHtml(t.name || t.rawName)}</span>
            <span class="tl-status">${t.status === "run" ? "выполняется…" : t.ok === false ? "ошибка" : `${t.durationMs || 0} ms`}</span>
          </div>`,
        )
        .join("")}</div>`
    : "";
  const artifacts = msg.streaming
    ? ""
    : (state.current?.artifacts || [])
        .filter((a) => Math.abs((a.ts || 0) - (msg.ts || 0)) < 120_000 && isLast)
        .slice(0, 3)
        .map(
          (a) => `<button class="artifact-inline" data-artifact="${escapeHtml(a.id)}">${icon("layers", 13)} ${escapeHtml(a.title)} <span class="ai-meta">${escapeHtml(a.language || "md")} · ${bytes((a.content || "").length)}</span></button>`,
        )
        .join("");
  return `
    <div class="msg bot" data-msg-id="${escapeHtml(msg.id || "")}">
      <div class="msg-avatar bot">PG</div>
      <div class="msg-main">
        <div class="msg-head">
          <span class="msg-author">Parallax Grid</span>
          <span class="engine-badge ${engine === "parallax" ? "local" : "demo"}">${engine === "parallax" ? "local" : "demo"}</span>
          <span class="msg-meta">${escapeHtml(modelName(msg.model))}${usage ? ` · ${usage}` : ""}</span>
          <span class="msg-time">${clockTime(msg.ts)}</span>
        </div>
        ${reasoning}
        ${toolLines}
        ${plan}
        <div class="msg-body">${status}${renderMarkdown(msg.content || "")}</div>
        ${artifacts}
        <div class="msg-actions">
          <button class="btn-icon sm" data-copy="${escapeHtml(msg.id || "")}" title="Копировать">${icon("copy", 13)}</button>
          <button class="btn-icon sm" data-artifact-save="${escapeHtml(msg.id || "")}" title="Создать артефакт из ответа">${icon("layers", 13)}</button>
        </div>
      </div>
    </div>`;
}

function attachMessageDelegates() {
  // delegated on #chatInner via bindEvents
}

function setMessageStatus(text) {
  const el = $(`[data-msg-id="${CSS.escape(state.activeMsgId || "")}"] [data-status] span:last-child`);
  if (el) el.textContent = text;
  else {
    const msg = findMessage(state.activeMsgId);
    if (msg) {
      msg.status = text;
      renderMessages();
    }
  }
}

function findMessage(id) {
  return messages().find((m) => m.id === id);
}

function updateAssistantContent(msg) {
  const el = $(`[data-msg-id="${CSS.escape(msg.id)}"] .msg-body`);
  if (!el) {
    renderMessages();
    return;
  }
  el.innerHTML = renderMarkdown(msg.content || "");
  el.classList.add("typing-cursor");
  const status = $(`[data-msg-id="${CSS.escape(msg.id)}"] [data-status]`);
  if (status) status.remove();
  const near = isNearBottom();
  if (near) scrollToBottom(true);
}

function isNearBottom() {
  const el = $("#chatScroll");
  return el ? el.scrollHeight - el.scrollTop - el.clientHeight < 140 : true;
}

function scrollToBottom(smooth = false) {
  const el = $("#chatScroll");
  if (!el) return;
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  $("#jumpBottom")?.classList.add("hidden");
}

// ── Send / stream ────────────────────────────────────────────────────────────
async function sendMessage(explicit) {
  if (state.streaming) return;
  const composer = $("#composer");
  const text = String(explicit ?? composer.value).trim();
  if (!text) {
    composer.focus();
    return;
  }
  if (!state.token) {
    toast("Нет ключа устройства. Обновите страницу.", "error");
    return;
  }

  composer.value = "";
  autoResize();
  updateTokenEstimate();
  state.lastUserText = text;

  let chat;
  let priorMessages = null;
  if (state.privateMode) {
    chat = state.current;
    if (!chat) {
      chat = {
        id: `local_${Date.now().toString(36)}`,
        title: "Приватный чат",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        model: state.model,
        mode: state.mode,
        messages: [],
        artifacts: [],
        timeline: [],
        plan: [],
        local: true,
      };
      state.chats.unshift(chat);
    }
    state.current = chat;
    priorMessages = chat.messages
      .filter((m) => (m.role === "user" || m.role === "assistant") && m.content)
      .slice(-24)
      .map((m) => ({ role: m.role, content: m.content }));
  } else {
    if (!state.current) {
      try {
        const created = await api("/api/chats", {
          method: "POST",
          body: { model: state.model, mode: state.mode },
        });
        state.current = created.chat;
        state.current.messages = state.current.messages || [];
        state.timeline = state.current.timeline || [];
        state.artifacts = state.current.artifacts || [];
      } catch (error) {
        toast(error.message, "error");
        return;
      }
    }
    chat = state.current;
    priorMessages = null;
    updateHash(chat.id);
  }
  if (chat.title === "Новый чат" || !chat.title) {
    chat.title = text.replace(/\s+/g, " ").slice(0, 56);
  }
  chat.updatedAt = Date.now();
  chat.mode = state.mode;

  const userMsg = { id: `tmp_${Date.now()}`, role: "user", content: text, ts: Date.now() };
  const assistantMsg = {
    id: `tmp_a_${Date.now()}`,
    role: "assistant",
    content: "",
    ts: Date.now(),
    streaming: true,
    status: "Думаю…",
    engine: state.provider?.online ? "parallax" : "demo",
    model: state.model,
  };
  chat.messages.push(userMsg, assistantMsg);
  state.activeMsgId = assistantMsg.id;
  state.plan = [];
  chat.plan = [];
  renderAll();

  state.streaming = true;
  state.controller = new AbortController();
  setStreaming(true);
  scrollToBottom(true);

  const body = {
    message: text,
    mode: state.mode,
    model: state.model,
    tools: state.tools,
    chatId: state.privateMode ? undefined : chat.id,
    ephemeral: state.privateMode,
    history: state.privateMode ? priorMessages : undefined,
  };

  try {
    await streamChat(body, {
      chat: (data) => {
        if (data.id && data.id !== chat.id && !state.privateMode) {
          chat.id = data.id;
          updateHash(chat.id);
        }
      },
      meta: (data) => {
        assistantMsg.model = data.model;
      },
      status: (data) => setMessageStatus(data.text),
      warn: (data) => {
        toast(data.text, "warn", 6000);
        setMessageStatus(data.text);
      },
      delta: (data) => {
        assistantMsg.content += data.text;
        throttleContent(assistantMsg);
      },
      reasoning: (data) => {
        assistantMsg.reasoning = (assistantMsg.reasoning || "") + data.text;
      },
      tool_start: (data) => {
        state.timeline.push({
          id: data.id,
          kind: "tool",
          name: data.label || data.name,
          rawName: data.name,
          args: data.args,
          status: "run",
          ts: Date.now(),
          ok: null,
        });
        renderMessages();
        renderInspector();
      },
      tool_end: (data) => {
        const item = state.timeline.find((t) => t.id === data.id);
        if (item) {
          item.status = "done";
          item.ok = data.ok;
          item.preview = data.preview;
          item.durationMs = data.durationMs;
        }
        renderMessages();
        renderInspector();
      },
      artifact: (data) => {
        if (data.artifact) {
          state.artifacts.unshift(data.artifact);
          if (state.current) state.current.artifacts = state.artifacts;
          if (state.privateMode) saveLocalChats();
          toast(`Артефакт: ${data.artifact.title}`, "success");
          renderInspector();
        }
      },
      plan: (data) => {
        state.plan = data.steps || [];
        if (state.current) state.current.plan = state.plan;
        renderMessages();
        renderInspector();
      },
      credits: (data) => {
        if (state.wallet) {
          state.wallet.balance = data.balance;
          state.wallet.discount = data.discount;
          state.wallet.nodeActive = data.active;
        }
        assistantMsg.cost = data.cost;
        assistantMsg.usage = data.usage;
        renderBalance();
      },
      error: (data) => {
        assistantMsg.error = data.message;
        if (!assistantMsg.content) {
          assistantMsg.content = `**Не удалось получить ответ.**\n\n${data.message}`;
        }
        assistantMsg.streaming = false;
        renderMessages();
        toast(data.message, "error", 7000);
        renderBalance();
      },
      done: async (data) => {
        assistantMsg.streaming = false;
        assistantMsg.status = "";
        if (data.error) {
          if (!assistantMsg.content) assistantMsg.content = "**Сервер не вернул ответ.** Попробуйте ещё раз.";
          renderMessages();
          renderBalance();
          return;
        }
        assistantMsg.engine = data.engine || assistantMsg.engine;
        assistantMsg.usage = data.usage || assistantMsg.usage;
        assistantMsg.cost = data.cost ?? assistantMsg.cost;
        if (data.plan?.length) {
          state.plan = data.plan;
          assistantMsg.streaming = false;
        }
        if (data.engine === "parallax") {
          state.engine = "parallax";
          renderEngineBadge();
        }
        if (data.balance !== undefined && state.wallet) state.wallet.balance = data.balance;
        if (state.privateMode) {
          chat.updatedAt = Date.now();
          saveLocalChats();
          renderChatList();
          renderMessages();
          renderInspector();
        } else {
          await loadChat(chat.id, { keepHash: true }).catch(() => renderMessages());
          await loadChats().catch(() => {});
          await refreshWallet().catch(() => {});
        }
        renderAll();
      },
    });
  } catch (error) {
    if (error.name === "AbortError") {
      assistantMsg.streaming = false;
      assistantMsg.content += assistantMsg.content ? "\n\n*Генерация остановлена.*" : "*Генерация остановлена.*";
      assistantMsg.status = "";
      renderMessages();
    } else {
      assistantMsg.streaming = false;
      assistantMsg.content = `**Ошибка.** ${error.message}`;
      renderMessages();
      toast(error.message, "error", 7000);
      if (error.status === 402) setTimeout(() => openNodeModal(), 500);
    }
  } finally {
    state.streaming = false;
    state.controller = null;
    setStreaming(false);
    if (state.privateMode) {
      saveLocalChats();
      renderChatList();
      renderInspector();
    } else if (state.me) {
      loadChats().catch(() => {});
    }
  }
}

let contentRaf = null;
function throttleContent(msg) {
  if (contentRaf) return;
  contentRaf = requestAnimationFrame(() => {
    contentRaf = null;
    updateAssistantContent(msg);
    const near = isNearBottom();
    if (!near) $("#jumpBottom")?.classList.remove("hidden");
  });
}

async function streamChat(body, handlers) {
  const response = await fetch("/api/chat/stream", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${state.token}`,
    },
    body: JSON.stringify(body),
    signal: state.controller.signal,
  });

  if (!response.ok) {
    const data = await response.json().catch(() => null);
    const error = new Error(data?.error?.message || `HTTP ${response.status}`);
    error.status = response.status;
    error.code = data?.error?.code;
    throw error;
  }
  if (!response.body) throw new Error("Поток недоступен");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    buffer = buffer.replace(/\r\n/g, "\n");
    let idx;
    while ((idx = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      let event = "message";
      const dataLines = [];
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        else if (line.startsWith(":")) continue;
      }
      if (!dataLines.length) continue;
      let payload;
      try {
        payload = JSON.parse(dataLines.join("\n"));
      } catch {
        continue;
      }
      const fn = handlers[event];
      if (fn) await fn(payload);
    }
  }
}

function setStreaming(on) {
  const btn = $("#sendBtn");
  if (!btn) return;
  btn.innerHTML = on ? icon("stop", 14) : icon("send", 16);
  btn.classList.toggle("stop", on);
  btn.setAttribute("aria-label", on ? "Остановить" : "Отправить");
  btn.disabled = false;
  $("#composer").disabled = false;
  $("#modeToggle").style.opacity = on ? "0.5" : "";
  $$("#modeToggle .mode-btn").forEach((b) => (b.disabled = on));
}

// ── Chat actions ─────────────────────────────────────────────────────────────
async function openChat(id) {
  if (state.streaming) {
    toast("Дождитесь ответа или остановите генерацию.", "warn");
    return;
  }
  if (state.privateMode) {
    const chat = state.chats.find((c) => c.id === id);
    if (!chat) return;
    state.current = chat;
    state.timeline = chat.timeline || [];
    state.artifacts = chat.artifacts || [];
    state.plan = chat.plan || [];
    state.planSteps = [];
    updateHash(id);
    renderAll();
    return;
  }
  await loadChat(id);
  closeSidebar();
}

async function loadChat(id, { keepHash = false } = {}) {
  const data = await api(`/api/chats/${id}`);
  state.current = data.chat;
  state.timeline = data.chat.timeline || [];
  state.artifacts = data.chat.artifacts || [];
  state.plan = data.chat.plan || [];
  if (!keepHash) updateHash(id);
  renderAll();
}

function newChat() {
  if (state.streaming) {
    toast("Остановите текущую генерацию.", "warn");
    return;
  }
  state.current = null;
  state.timeline = [];
  state.artifacts = [];
  state.plan = [];
  state.activeMsgId = null;
  history.replaceState({}, "", location.pathname);
  renderAll();
  $("#composer").focus();
  closeSidebar();
}

async function deleteChat(id) {
  if (state.streaming) {
    toast("Нельзя удалить чат во время генерации.", "warn");
    return;
  }
  if (state.privateMode) {
    state.chats = state.chats.filter((c) => c.id !== id);
    saveLocalChats();
  } else {
    await api(`/api/chats/${id}`, { method: "DELETE" });
    await loadChats();
  }
  if (state.current?.id === id) {
    state.current = null;
    state.timeline = [];
    state.artifacts = [];
    history.replaceState({}, "", location.pathname);
  }
  renderAll();
  toast("Чат удалён");
}

async function patchChat(id, patch) {
  if (state.privateMode) {
    const chat = state.chats.find((c) => c.id === id);
    if (chat) Object.assign(chat, patch, { updatedAt: Date.now() });
    saveLocalChats();
  } else {
    await api(`/api/chats/${id}`, { method: "PATCH", body: patch });
    await loadChats();
  }
  if (state.current?.id === id) {
    Object.assign(state.current, patch);
  }
  renderAll();
}

function updateHash(id) {
  if (!id) return;
  const url = new URL(location.href);
  url.hash = `c=${id}`;
  history.replaceState({}, "", url);
}

// ── Inspector ────────────────────────────────────────────────────────────────
function renderInspector() {
  const body = $("#inspBody");
  if (!body) return;
  $$(".insp-tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.tab === state.tab));
  $("#artCount").textContent = state.artifacts.length ? `· ${state.artifacts.length}` : "";
  if (state.tab === "timeline") body.innerHTML = renderTimelinePane();
  else if (state.tab === "artifacts") body.innerHTML = renderArtifactsPane();
  else body.innerHTML = renderContextPane();
}

function renderTimelinePane() {
  const entries = state.timeline || [];
  const plan = state.current?.plan || state.plan || [];
  if (!entries.length && !plan.length) {
    return `
      <div class="insp-pane">
        <div class="insp-section">
          <div class="insp-section-head">${icon("spark", 11)} Ход агента</div>
          <div class="empty">${icon("layers", 22)}<span>Здесь появятся вызовы инструментов, план и результаты. Задайте вопрос в режиме «Агент».</span></div>
        </div>
        ${networkSection()}
      </div>`;
  }
  const items = entries
    .map((entry) => {
      if (entry.kind === "plan") {
        return `<div class="tl-item done"><div class="tl-name">${icon("layers", 11)} План</div><ol class="tl-plan">${(entry.steps || [])
          .map((s) => `<li>${escapeHtml(s)}</li>`)
          .join("")}</ol></div>`;
      }
      const status = entry.status === "run" ? "run" : entry.ok === false ? "err" : "done";
      return `<div class="tl-item ${status}">
        <div class="tl-name">${icon("tool", 11)} ${escapeHtml(entry.name || entry.rawName || "tool")}</div>
        <div class="tl-meta">${entry.status === "run" ? "выполняется…" : entry.ok === false ? "ошибка" : `${entry.durationMs || 0} ms`} · ${clockTime(entry.ts)}</div>
        ${entry.preview ? `<div class="tl-preview">${escapeHtml(entry.preview)}</div>` : ""}
      </div>`;
    })
    .join("");
  return `
    <div class="insp-pane">
      <div class="insp-section">
        <div class="insp-section-head">${icon("spark", 11)} Ход агента <span class="right">${entries.length + (plan.length ? 1 : 0)} шаг.</span></div>
        <div class="insp-section-body"><div class="timeline">${items}</div></div>
      </div>
      ${networkSection()}
    </div>`;
}

function renderArtifactsPane() {
  const artifacts = state.artifacts || [];
  if (!artifacts.length) {
    return `<div class="insp-pane"><div class="insp-section"><div class="insp-section-head">${icon("layers", 11)} Артефакты</div><div class="empty">${icon("layers", 22)}<span>Агент сохраняет сюда документы, код и планы. Попросите «сохрани как артефакт».</span></div></div></div>`;
  }
  return `<div class="insp-pane">${artifacts
    .map(
      (a) => `<div class="artifact-card" data-artifact="${escapeHtml(a.id)}">
        <div class="ac-top"><span class="ac-icon">${icon("layers", 13)}</span><span class="ac-title">${escapeHtml(a.title)}</span>${icon("chevron", 12)}</div>
        <div class="ac-meta">${escapeHtml(a.language || "md")} · ${bytes((a.content || "").length)} · ${timeAgo(a.ts)}</div>
      </div>`,
    )
    .join("")}</div>`;
}

function renderContextPane() {
  const active = state.node?.state === "active";
  const totalTokens = messages().reduce((sum, m) => sum + (m.usage?.totalTokens || 0), 0);
  const lastCost = [...messages()].reverse().find((m) => m.cost)?.cost;
  const mcpTools = state.mcp.reduce((sum, s) => sum + (s.tools?.length || 0), 0);
  return `
    <div class="insp-pane">
      <div class="insp-section">
        <div class="insp-section-head">${icon("cpu", 11)} Модель</div>
        <div class="insp-section-body">
          <div class="kv"><span class="k">Провайдер</span><span class="v ${state.provider?.online ? "acid" : ""}">${state.provider?.online ? "Parallax" : "Demo"}</span></div>
          <div class="kv"><span class="k">Модель</span><span class="v">${escapeHtml(modelName(state.current?.model || state.model))}</span></div>
          <div class="kv"><span class="k">Режим</span><span class="v">${escapeHtml(state.mode)}</span></div>
          <div class="kv"><span class="k">Инструменты</span><span class="v ${state.tools ? "teal" : ""}">${state.tools ? "вкл" : "выкл"}</span></div>
          <div class="kv"><span class="k">Токенов в чате</span><span class="v">${formatNumber(totalTokens)}</span></div>
          ${lastCost ? `<div class="kv"><span class="k">Последний ответ</span><span class="v">${Number(lastCost).toFixed(2)} GC</span></div>` : ""}
        </div>
      </div>
      <div class="insp-section">
        <div class="insp-section-head">${icon("wallet", 11)} Кошелёк</div>
        <div class="insp-section-body">
          <div class="kv"><span class="k">Баланс</span><span class="v acid">${formatCredits(state.wallet?.balance || 0)} GC</span></div>
          <div class="kv"><span class="k">Скидка</span><span class="v">${active ? "−95%" : "0%"}</span></div>
          <div class="kv"><span class="k">Нода</span><span class="v ${active ? "acid" : ""}">${active ? (state.node.demo ? "демо · активна" : "активна") : "выключена"}</span></div>
        </div>
      </div>
      <div class="insp-section">
        <div class="insp-section-head">${icon("tool", 11)} MCP <span class="right">${mcpTools} инстр.</span></div>
        <div class="insp-section-body">
          ${
            state.mcp.length
              ? state.mcp
                  .map(
                    (server) => `<div class="mcp-mini ${server.ready ? "on" : ""}"><i class="dot"></i><span class="m-name">${escapeHtml(server.label || server.name)}</span><span class="m-count">${server.enabled ? `${server.tools?.length || 0} tools` : "off"}</span></div>`,
                  )
                  .join("")
              : `<div class="dim" style="font-size: 11px">Серверы не найдены</div>`
          }
        </div>
      </div>
      <div class="insp-section">
        <div class="insp-section-head">${icon("shield", 11)} Приватность</div>
        <div class="insp-section-body">
          <div class="kv"><span class="k">Устройство</span><span class="v">${escapeHtml(state.me?.device?.anon || "—")}</span></div>
          <div class="kv"><span class="k">История</span><span class="v">${state.privateMode ? "только локально" : "на этом устройстве"}</span></div>
          <div class="kv"><span class="k">Email</span><span class="v">не требуется</span></div>
        </div>
      </div>
    </div>`;
}

function networkSection() {
  const net = state.network;
  if (!net) {
    return `<div class="insp-section"><div class="insp-section-head">${icon("grid", 11)} Сеть</div><div class="insp-section-body"><div class="dim" style="font-size: 11px">Загружаю статистику…</div></div></div>`;
  }
  return `
    <div class="insp-section">
      <div class="insp-section-head">${icon("grid", 11)} Сеть <span class="right">live</span></div>
      <div class="insp-section-body">
        <div class="mini-stats">
          <div class="mini-stat"><div class="k">нод</div><div class="v acid">${formatNumber(net.activeNodes || 0)}</div></div>
          <div class="mini-stat"><div class="k">токенов</div><div class="v">${formatNumber(net.totalTokens || 0)}</div></div>
        </div>
        <div class="kv" style="margin-top:8px"><span class="k">обслужено сетью</span><span class="v">${formatNumber(net.totalServedTokens || 0)}</span></div>
        <div class="kv"><span class="k">диалогов</span><span class="v">${formatNumber(net.totalChats || 0)}</span></div>
      </div>
    </div>`;
}

// ── Modals ───────────────────────────────────────────────────────────────────
function openModal(html, { wide = false, modal = "" } = {}) {
  const root = $("#modalRoot");
  root.innerHTML = `<div class="modal-backdrop" data-modal="${escapeHtml(modal)}" data-backdrop>${html}</div>`;
  document.body.style.overflow = "hidden";
  const backdrop = $("[data-backdrop]");
  backdrop?.addEventListener("mousedown", (event) => {
    if (event.target === backdrop) closeModal();
  });
  $$("[data-close]", root).forEach((btn) => btn.addEventListener("click", closeModal));
  setTimeout(() => {
    const focusable = $("input, textarea, select, button", root);
    focusable?.focus({ preventScroll: true });
  }, 30);
}

function closeModal() {
  $("#modalRoot").innerHTML = "";
  document.body.style.overflow = "";
  if (state.nodeTimer) {
    clearInterval(state.nodeTimer);
    state.nodeTimer = null;
  }
}

function modalShell({ title, subtitle, body, footer, wide = false, close = true }) {
  return `<div class="modal ${wide ? "wide" : ""}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
    <div class="modal-head">
      <div><h3>${escapeHtml(title)}</h3>${subtitle ? `<p>${subtitle}</p>` : ""}</div>
      ${close ? `<button class="btn-icon sm" data-close aria-label="Закрыть">${icon("close", 15)}</button>` : ""}
    </div>
    <div class="modal-body">${body}</div>
    ${footer ? `<div class="modal-foot">${footer}</div>` : ""}
  </div>`;
}

// Node ───────────────────────────────────────────────────────────────────────
async function openNodeModal() {
  openModal(`<div class="modal wide"><div class="modal-body"><div class="empty"><span class="spinner"></span><span>Проверяю GPU и Parallax…</span></div></div></div>`, { wide: true, modal: "node" });
  try {
    const data = await api("/api/node");
    applyNode(data.node);
    if (data.wallet) state.wallet = { ...state.wallet, ...data.wallet };
    renderNodeModal(data.node, data.guide);
    if (state.nodeTimer) clearInterval(state.nodeTimer);
    state.nodeTimer = setInterval(async () => {
      try {
        const fresh = await api("/api/node");
        applyNode(fresh.node);
        updateNodeModal(fresh.node);
      } catch {
        /* ignore */
      }
    }, 4000);
  } catch (error) {
    openModal(modalShell({ title: "Нода", body: `<div class="node-note warn">${icon("alert", 16)}${escapeHtml(error.message)}</div>`, footer: `<button class="btn" data-close>Закрыть</button>` }));
  }
}

function renderNodeModal(node, guide) {
  const active = node?.state === "active";
  const busy = node?.state === "joining" || node?.state === "stopping";
  const gpu = node?.gpu;
  const telemetry = node?.telemetry;
  const demo = node?.demo;
  const activeNodeModel = node?.model || "";
  const fallbackModel = state.models.find((m) => m.id !== "auto" && m.recommended)?.model
    || state.models.find((m) => m.id === state.model)?.model
    || state.models.find((m) => m.id !== "auto")?.model
    || "";
  const selectedModel = activeNodeModel || fallbackModel;
  const modelOptions = state.models
    .filter((m) => m.id !== "auto")
    .map((m) => `<option value="${escapeHtml(m.model)}" ${m.model === selectedModel ? "selected" : ""}>${escapeHtml(m.name)} · ${escapeHtml(m.vram)}</option>`)
    .join("");
  const html = modalShell({
    title: "Нода",
    subtitle: "Один клик — и этот ПК начинает отдавать GPU сети.",
    wide: true,
    body: `
      <div class="node-hero" id="nodeStateWrap">
        <div class="node-orb ${active ? "on" : ""}">${icon(active ? "bolt" : "cpu", 28)}</div>
        <div class="node-hero-info" style="flex:1">
          <h3>${active ? "Этот ПК — в сети" : node?.state === "error" ? "Нода остановлена с ошибкой" : "Этот ПК пока не нода"}</h3>
          <p id="nodeHeroText">${
            active
              ? demo
                ? "Демо-нода: телеметрия симулируется, но кредиты начисляются по реальным правилам."
                : "Parallax подключён к планировщику. Инференс для вас теперь на 95% дешевле."
              : node?.state === "error"
                ? escapeHtml(node.lastError || "Проверьте логи ниже.")
                : "Подключите видеокарту к общей сети и получайте кредиты за каждый час аптайма."
          }</p>
          <div class="badges" id="nodeBadges">
            <span class="badge ${active ? "acid" : ""}"><i class="dot"></i> ${active ? "active" : "idle"}</span>
            <span class="badge ${active && demo ? "warn" : "teal"}">${active && demo ? "DEMO NODE" : gpu?.source === "nvidia-smi" ? "CUDA" : "GPU"}</span>
            ${gpu ? `<span class="badge">${escapeHtml(gpu.name || "GPU")}</span>` : ""}
            ${gpu?.vramTotalMb ? `<span class="badge">${Math.round(gpu.vramTotalMb / 1024)} GB VRAM</span>` : ""}
          </div>
        </div>
      </div>

      <div class="node-action">
        <button class="btn ${active ? "stop" : "btn-primary"}" data-node-action="${active ? "stop" : "start"}" ${busy ? "disabled" : ""} id="nodeActionBtn">
          ${busy ? `<span class="spinner"></span> Подключение…` : active ? `${icon("stop", 15)} Остановить ноду` : `${icon("bolt", 15)} Стать нодой`}
        </button>
        <button class="btn btn-icon" data-node-refresh title="Обновить" id="nodeRefresh">${icon("refresh", 15)}</button>
      </div>

      ${node?.state === "idle" && !node?.runtime?.cli?.found ? `<div class="node-note warn">${icon("alert", 16)}<div><b>Parallax CLI не найден.</b> Если нажать кнопку, включится демо-нода. Для реального инференса установите Parallax и укажите scheduler ID.</div></div>` : ""}
      ${demo && active ? `<div class="node-note warn">${icon("alert", 16)}<div>Это <b>демо-нода</b>: реальные слои модели не загружены. Телеметрия и начисления работают, чтобы можно было протестировать экономику.</div></div>` : ""}

      <div class="metrics" id="nodeMetrics">
        ${metric("GPU", gpu?.name || "—")}
        ${metric("Загрузка", `${telemetry?.utilization ?? 0}<small>%</small>`, `${telemetry?.utilization || 0}%`)}
        ${metric("VRAM", gpu?.vramTotalMb ? `${(Math.round((telemetry?.vramUsedMb || 0) / 1024))}<small>/ ${Math.round(gpu.vramTotalMb / 1024)} GB</small>` : "—")}
        ${metric("Температура", `${telemetry?.temperature ?? "—"}<small>°C</small>`)}
        ${metric("Ток/сек", `${telemetry?.tokensPerSec ?? "—"}`)}
        ${metric("Аптайм", formatUptime(node?.uptimeSec || 0))}
        ${metric("Заработано сегодня", formatCredits(node?.earnedToday || 0), "acid")}
        ${metric("Обслужено", formatNumber(node?.servedTokens || 0))}
        ${metric("Мощность", `${telemetry?.powerW ?? "—"}<small>W</small>`)}
      </div>

      <div class="earn-strip">
        ${icon("wallet", 16)}
        <span><b>+${state.wallet?.rates?.nodeEarnPerMin || 3} GC/мин</b> за аптайм · <b>−95%</b> на инференс</span>
        <span class="sub">лимит ${state.wallet?.rates?.nodeDailyCap || 720} GC/день<br />баланс ${formatCredits(state.wallet?.balance || 0)} GC</span>
      </div>

      <div class="node-settings">
        <div class="field">
          <label for="nodeModel">Модель на ноде</label>
          <select class="select" id="nodeModel" ${active ? "disabled" : ""}>${modelOptions}</select>
        </div>
        <div class="field">
          <label for="nodeScheduler">Scheduler ID</label>
          <input class="input" id="nodeScheduler" placeholder="12D3Koo…" value="${escapeHtml(localStorage.getItem(LS.scheduler) || "")}" ${active ? "disabled" : ""} />
        </div>
        <div class="field">
          <label>Диагностика</label>
          <div class="kv"><span class="k">Parallax CLI</span><span class="v">${node?.runtime?.cli?.found ? "найден" : "не найден"}</span></div>
          <div class="kv"><span class="k">Запуск процессов</span><span class="v">${node?.runtime?.spawnAllowed ? "разрешён" : "выключен"}</span></div>
        </div>
      </div>

      <div class="log-box" id="nodeLogs">${
        node?.logs?.length
          ? node.logs.map((l) => `<span class="l"><time>${clockTime(l.ts)}</time>${escapeHtml(l.text)}</span>`).join("")
          : `<span class="l">Логи появятся после запуска.</span>`
      }</div>
      <div class="node-note">${icon("shield", 15)}<div>${(guide?.steps || [])
        .slice(0, 2)
        .map(escapeHtml)
        .join(" ")} <a href="${escapeHtml(guide?.install || "https://github.com/GradientHQ/parallax")}" target="_blank" rel="noopener" class="acid">Установить Parallax →</a></div></div>
    `,
    footer: `<span style="margin-right:auto;font-size:10px;color:var(--dim);font-family:var(--mono)">${escapeHtml(node?.runtime?.gpu?.source === "nvidia-smi" ? "GPU detected via nvidia-smi" : "GPU not detected · demo")}</span><button class="btn" data-close>Закрыть</button>`,
  });
  openModal(html, { wide: true, modal: "node" });
}

function metric(key, value, cls = "") {
  return `<div class="metric"><div class="k">${escapeHtml(key)}</div><div class="v ${cls}">${value}</div></div>`;
}

function updateNodeModal(node) {
  if (!node) return;
  const wrap = $("#nodeStateWrap");
  if (!wrap) return;
  const active = node.state === "active";
  const demo = node.demo;
  $("#nodeActionBtn").outerHTML = `<button class="btn ${active ? "stop" : "btn-primary"}" data-node-action="${active ? "stop" : "start"}" id="nodeActionBtn">${active ? `${icon("stop", 15)} Остановить ноду` : `${icon("bolt", 15)} Стать нодой`}</button>`;
  const orb = wrap.querySelector(".node-orb");
  if (orb) {
    orb.className = `node-orb ${active ? "on" : ""}`;
    orb.innerHTML = icon(active ? "bolt" : "cpu", 28);
  }
  const h3 = wrap.querySelector("h3");
  if (h3) h3.textContent = active ? "Этот ПК — в сети" : node.state === "error" ? "Нода остановлена с ошибкой" : "Этот ПК пока не нода";
  const p = $("#nodeHeroText");
  if (p) {
    p.textContent = active
      ? demo
        ? "Демо-нода: телеметрия симулируется, но кредиты начисляются по реальным правилам."
        : "Parallax подключён к планировщику. Инференс для вас теперь на 95% дешевле."
      : node.state === "error"
        ? node.lastError || "Проверьте логи ниже."
        : "Подключите видеокарту к общей сети и получайте кредиты за каждый час аптайма.";
  }
  const badges = $("#nodeBadges");
  if (badges) {
    badges.innerHTML = `<span class="badge ${active ? "acid" : ""}"><i class="dot"></i> ${active ? "active" : "idle"}</span>
      <span class="badge ${active && demo ? "warn" : "teal"}">${active && demo ? "DEMO NODE" : node.gpu?.source === "nvidia-smi" ? "CUDA" : "GPU"}</span>
      ${node.gpu ? `<span class="badge">${escapeHtml(node.gpu.name || "GPU")}</span>` : ""}
      ${node.gpu?.vramTotalMb ? `<span class="badge">${Math.round(node.gpu.vramTotalMb / 1024)} GB VRAM</span>` : ""}`;
  }
  const metrics = $("#nodeMetrics");
  if (metrics) {
    const telemetry = node.telemetry;
    metrics.innerHTML = [
      metric("GPU", escapeHtml(node.gpu?.name || "—")),
      metric("Загрузка", `${telemetry?.utilization ?? 0}<small>%</small>`),
      metric("VRAM", node.gpu?.vramTotalMb ? `${Math.round((telemetry?.vramUsedMb || 0) / 1024)}<small>/ ${Math.round(node.gpu.vramTotalMb / 1024)} GB</small>` : "—"),
      metric("Температура", `${telemetry?.temperature ?? "—"}<small>°C</small>`),
      metric("Ток/сек", `${telemetry?.tokensPerSec ?? "—"}`),
      metric("Аптайм", formatUptime(node.uptimeSec || 0)),
      metric("Заработано сегодня", formatCredits(node.earnedToday || 0), "acid"),
      metric("Обслужено", formatNumber(node.servedTokens || 0)),
      metric("Мощность", `${telemetry?.powerW ?? "—"}<small>W</small>`),
    ].join("");
  }
  const logs = $("#nodeLogs");
  if (logs) {
    logs.innerHTML = node.logs?.length
      ? node.logs.map((l) => `<span class="l"><time>${clockTime(l.ts)}</time>${escapeHtml(l.text)}</span>`).join("")
      : `<span class="l">Логи появятся после запуска.</span>`;
    logs.scrollTop = logs.scrollHeight;
  }
  const model = $("#nodeModel");
  const scheduler = $("#nodeScheduler");
  if (model) model.disabled = active;
  if (scheduler) scheduler.disabled = active;
}

function formatUptime(sec) {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}с`;
  if (s < 3600) return `${Math.floor(s / 60)}м ${s % 60}с`;
  return `${Math.floor(s / 3600)}ч ${Math.floor((s % 3600) / 60)}м`;
}

async function toggleNode(action) {
  const btn = $("#nodeActionBtn");
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span> ${action === "stop" ? "Останавливаю…" : "Подключаю…"}`;
  }
  try {
    if (action === "start") {
      const scheduler = $("#nodeScheduler")?.value.trim() || "";
      const model = $("#nodeModel")?.value || "";
      if (scheduler) localStorage.setItem(LS.scheduler, scheduler);
      const data = await api("/api/node/start", { method: "POST", body: { scheduler, model } });
      applyNode(data.node);
      if (data.wallet) state.wallet = { ...state.wallet, ...data.wallet };
      renderBalance();
      toast(
        data.demo
          ? "Демо-нода активна. Parallax не найден — телеметрия симулируется."
          : "Нода подключена. Кредиты начисляются каждую секунду.",
        data.demo ? "warn" : "success",
        6000,
      );
      const fresh = await api("/api/node");
      renderNodeModal(fresh.node, fresh.guide);
    } else {
      const data = await api("/api/node/stop", { method: "POST", body: {} });
      applyNode(data.node);
      if (data.wallet) state.wallet = { ...state.wallet, ...data.wallet };
      renderBalance();
      toast("Нода остановлена. Начисления приостановлены.");
      const fresh = await api("/api/node");
      renderNodeModal(fresh.node, fresh.guide);
    }
    renderAll();
  } catch (error) {
    toast(error.message, "error", 7000);
    const btnNow = $("#nodeActionBtn");
    if (btnNow) btnNow.disabled = false;
    refreshNode().catch(() => {});
  }
}

// Wallet ─────────────────────────────────────────────────────────────────────
function ledgerLabel(reason) {
  const key = String(reason || "").split(":")[0];
  const labels = {
    inference: "Ответ модели",
    inference_overdraft: "Списание остатка",
    node_uptime: "Аптайм ноды",
    referral: "Приглашение друга",
    referral_bonus: "Бонус за приглашение",
    welcome: "Приветственный бонус",
  };
  return labels[key] || String(reason || "Операция").replaceAll("_", " ");
}

async function openWallet() {
  openModal(`<div class="modal"><div class="modal-body"><div class="empty"><span class="spinner"></span><span>Открываю кошелёк…</span></div></div></div>`, { modal: "wallet" });
  try {
    const data = await api("/api/wallet");
    state.wallet = data.wallet;
    state.network = { ...(state.network || {}), ...data.network, leaderboard: data.leaderboard };
    const w = data.wallet;
    const refLink = `${location.origin}/app?ref=${encodeURIComponent(w.referral.code)}`;
    const body = `
      <div class="wallet-hero">
        <div>
          <div class="wallet-balance">${formatCredits(w.balance)}<small>GC</small></div>
          <div class="wallet-sub">GRID CREDITS · ${w.nodeActive ? "НЕ ТРАТЯТСЯ ПОЧТИ" : "ОБЫЧНЫЙ РЕЖИМ"}</div>
        </div>
        <div class="wallet-stats">
          <div class="ws"><div class="k">сегодня</div><div class="v">+${formatCredits(w.todayEarned)}</div></div>
          <div class="ws"><div class="k">скидка</div><div class="v acid">${w.nodeActive ? "−95%" : "0%"}</div></div>
        </div>
      </div>

      <div class="ref-card">
        <div class="rc-head">${icon("users", 15)} Пригласите друга — <b>+750 GC</b> вам и <b>+250</b> ему</div>
        <div class="ref-row">
          <input id="refLink" readonly value="${escapeHtml(refLink)}" />
          <button class="btn btn-sm" data-copy-ref>${icon("copy", 13)} Копировать</button>
        </div>
        <div class="wallet-sub" style="margin-top:7px">Код: ${escapeHtml(w.referral.code)} · приглашено: ${w.referral.invited} · начислено: ${formatCredits(w.referral.earned)} GC</div>
      </div>

      <div class="settings-group">
        <div class="settings-group-head">тарифы</div>
        <div class="settings-row"><div class="sr-info"><div class="sr-title">Ответ модели</div><div class="sr-desc">1 GC / 1K токенов · с активной нодой 0.05 GC / 1K</div></div><span class="mono" style="font-size:11px">${w.rates.completionPer1k} GC</span></div>
        <div class="settings-row"><div class="sr-info"><div class="sr-title">Аптайм ноды</div><div class="sr-desc">начисляется каждую секунду, лимит ${w.rates.nodeDailyCap} GC в день</div></div><span class="mono" style="font-size:11px;color:var(--ok)">+${w.rates.nodeEarnPerMin} GC/мин</span></div>
        <div class="settings-row"><div class="sr-info"><div class="sr-title">Приглашение</div><div class="sr-desc">после первого чата приглашённого</div></div><span class="mono" style="font-size:11px;color:var(--ok)">+${w.rates.referralInviter} GC</span></div>
      </div>

      <div class="settings-group">
        <div class="settings-group-head">лидерборд нод</div>
        <div style="padding:4px 12px 8px">
          ${
            (data.leaderboard || []).length
              ? data.leaderboard
                  .map(
                    (row, i) => `<div class="leader-row"><span class="leader-rank">${i + 1}</span><span class="leader-name">${escapeHtml(row.name)}<small>${escapeHtml(row.gpu)} · ${row.active ? "online" : "offline"}</small></span><span class="leader-amt">${formatCredits(row.earned)} <small>GC</small></span></div>`,
                  )
                  .join("")
              : `<div class="empty" style="padding:18px">${icon("users", 20)}<span>Пока никого. Станьте первой нодой сети.</span></div>`
          }
        </div>
      </div>

      <div class="settings-group">
        <div class="settings-group-head">последние операции</div>
        <div style="padding:4px 12px 8px" class="ledger">
          ${
            (w.ledger || []).length
              ? w.ledger
                  .slice(0, 12)
                  .map((tx) => {
                    const earn = tx.amount >= 0;
                    return `<div class="ledger-row ${earn ? "earn" : "spend"}">
                      <span class="ledger-icon">${icon(earn ? "wallet" : "bolt", 12)}</span>
                      <span class="ledger-info"><span class="t">${escapeHtml(ledgerLabel(tx.reason))}</span><span class="d">${timeAgo(tx.ts)}${tx.note ? ` · ${escapeHtml(tx.note)}` : ""}</span></span>
                      <span class="ledger-amt ${earn ? "plus" : "minus"}">${earn ? "+" : ""}${Number(tx.amount).toFixed(2)}</span>
                    </div>`;
                  })
                  .join("")
              : `<div class="empty" style="padding:18px">${icon("wallet", 20)}<span>Операций пока нет.</span></div>`
          }
        </div>
      </div>
      <div class="node-note">${icon("alert", 15)}<div>Кредиты — внутренний учёт вычислений. Их нельзя купить за фиат, продать или вывести. Дневной лимит защищает сеть от фарма.</div></div>
    `;
    openModal(
      modalShell({
        title: "Кошелёк",
        subtitle: "Баланс, рефералы и вклад в сеть.",
        body,
        wide: true,
        footer: `<button class="btn" data-node-open>${icon("bolt", 14)} Нода</button><button class="btn btn-primary" data-close>Готово</button>`,
      }),
      { wide: true, modal: "wallet" },
    );
    $("[data-node-open]")?.addEventListener("click", openNodeModal);
    $("[data-copy-ref]")?.addEventListener("click", async () => {
      await copyText(refLink);
      toast("Реферальная ссылка скопирована");
    });
    renderBalance();
  } catch (error) {
    openModal(modalShell({ title: "Кошелёк", body: `<div class="node-note warn">${icon("alert", 16)}${escapeHtml(error.message)}</div>`, footer: `<button class="btn" data-close>Закрыть</button>` }));
  }
}

// Settings ───────────────────────────────────────────────────────────────────
async function openSettings() {
  openModal(`<div class="modal"><div class="modal-body"><div class="empty"><span class="spinner"></span><span>Загружаю настройки…</span></div></div></div>`, { modal: "settings" });
  try {
    const [me, mcp] = await Promise.all([api("/api/me"), api("/api/mcp")]);
    state.me = { ...state.me, ...me };
    state.mcp = mcp.servers || [];
    renderSettingsModal();
  } catch (error) {
    openModal(modalShell({ title: "Настройки", body: `<div class="node-note warn">${icon("alert", 16)}${escapeHtml(error.message)}</div>`, footer: `<button class="btn" data-close>Закрыть</button>` }));
  }
}

function renderSettingsModal() {
  const device = state.me?.device || {};
  const servers = state.mcp || [];
  const body = `
    <div class="settings-group">
      <div class="settings-group-head">профиль устройства</div>
      <div class="settings-row">
        <div class="sr-info"><div class="sr-title">Отображаемое имя</div><div class="sr-desc">Видно только вам и в лидерборде, если вы станете нодой. Email не нужен.</div></div>
        <span class="avatar acid" style="width:30px;height:30px">${escapeHtml(initials(device.name || "AN"))}</span>
      </div>
      <div class="settings-row">
        <input class="input" id="settingsName" value="${escapeHtml(device.name || "")}" maxlength="32" aria-label="Имя" />
        <button class="btn btn-sm" data-save-name>Сохранить</button>
      </div>
      <div class="settings-row"><div class="sr-info"><div class="sr-title">ID устройства</div><div class="sr-desc mono" style="font-size:9px;margin-top:3px">${escapeHtml(device.id || "")}</div></div><span class="badge">анонимно</span></div>
    </div>

    <div class="settings-group">
      <div class="settings-group-head">приватность</div>
      <div class="settings-row">
        <div class="sr-info"><div class="sr-title">Приватный режим</div><div class="sr-desc">Не сохранять сообщения на сервере. История останется только в этом браузере.</div></div>
        <button class="switch" role="switch" aria-checked="${state.privateMode}" data-toggle-private aria-label="Приватный режим"></button>
      </div>
      <div class="settings-row">
        <div class="sr-info"><div class="sr-title">История и данные</div><div class="sr-desc">Экспорт всех чатов и памяти инструментов в JSON. Удаление стирает устройство, историю и останавливает ноду.</div></div>
        <div class="settings-actions">
          <button class="btn btn-sm" data-export>${icon("download", 12)} Экспорт</button>
          <button class="btn btn-sm btn-danger" data-delete-all>${icon("trash", 12)} Удалить</button>
        </div>
      </div>
    </div>

    <div class="settings-group" id="mcpSettings">
      <div class="settings-group-head">mcp-серверы · allowlist</div>
      ${
        servers.length
          ? servers
              .map(
                (server) => `<div class="mcp-server">
                  <div class="ms-top">
                    <i class="dot" style="background:${server.ready ? "var(--ok)" : "var(--dim)"}"></i>
                    <span class="ms-name">${escapeHtml(server.label || server.name)}</span>
                    <button class="switch" role="switch" aria-checked="${server.enabled}" data-mcp-toggle="${escapeHtml(server.name)}" aria-label="Включить ${escapeHtml(server.name)}"></button>
                  </div>
                  <div class="ms-desc">${escapeHtml(server.description || "")}${server.error ? ` · <span style="color:var(--warn)">${escapeHtml(server.error)}</span>` : ""}</div>
                  ${
                    server.tools?.length
                      ? `<div class="mcp-tools">${server.tools.map((t) => `<span class="mcp-tool">${escapeHtml(t.name)}</span>`).join("")}</div>`
                      : ""
                  }
                </div>`,
              )
              .join("")
          : `<div class="empty">${icon("tool", 20)}<span>Серверы не найдены. Добавьте их в mcp.servers.json.</span></div>`
      }
      <div class="settings-row"><div class="sr-info"><div class="sr-desc">Через API нельзя добавить произвольную команду — только включить сервер из конфигурации. Так исключён RCE через аккаунт.</div></div></div>
    </div>

    <div class="about-box">
      <img src="/assets/favicon.svg" alt="" />
      <div><div class="ab-t">PARALLAX GRID v0.1.0</div><div class="ab-s">Parallax: ${state.provider?.online ? "online" : "offline"} · ${state.provider?.url || "http://127.0.0.1:3001/v1"}</div></div>
      <a class="btn btn-sm" style="margin-left:auto" href="https://github.com/GradientHQ/parallax" target="_blank" rel="noopener">${icon("external", 12)} Parallax</a>
    </div>
  `;
  openModal(
    modalShell({
      title: "Настройки",
      subtitle: "Устройство, приватность и MCP.",
      body,
      wide: true,
      footer: `<button class="btn" data-close>Готово</button>`,
    }),
    { wide: true, modal: "settings" },
  );

  $("[data-save-name]")?.addEventListener("click", async () => {
    const name = $("#settingsName").value.trim();
    if (name.length < 2) return toast("Слишком короткое имя", "warn");
    try {
      const data = await api("/api/me", { method: "PATCH", body: { name } });
      state.me = { ...state.me, ...data };
      renderIdentity();
      toast("Имя сохранено");
    } catch (error) {
      toast(error.message, "error");
    }
  });
  $("[data-toggle-private]")?.addEventListener("click", () => setPrivateMode(!state.privateMode));
  $("[data-export]")?.addEventListener("click", exportData);
  $("[data-delete-all]")?.addEventListener("click", confirmDeleteAll);
  $$("[data-mcp-toggle]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const name = btn.dataset.mcpToggle;
      const enabled = btn.getAttribute("aria-checked") !== "true";
      btn.disabled = true;
      try {
        const data = await api(`/api/mcp/${encodeURIComponent(name)}/toggle`, { method: "POST", body: { enabled } });
        state.mcp = data.servers || [];
        toast(enabled ? `MCP ${name} включён` : `MCP ${name} выключен`);
        renderSettingsModal();
        renderInspector();
      } catch (error) {
        toast(error.message, "error");
        btn.disabled = false;
      }
    }),
  );
}

async function setPrivateMode(on) {
  try {
    const data = await api("/api/me", { method: "PATCH", body: { prefs: { privateMode: Boolean(on) } } });
    state.me = { ...state.me, ...data };
    state.privateMode = Boolean(on);
    state.current = null;
    state.timeline = [];
    state.artifacts = [];
    state.plan = [];
    if (on) {
      loadLocalChats();
    } else {
      await loadChats();
    }
    history.replaceState({}, "", location.pathname);
    renderAll();
    renderPrivacyBanner();
    toast(on ? "Приватный режим включён: история только в браузере" : "Приватный режим выключен", on ? "success" : "info", 5000);
    if ($("[data-backdrop]")?.dataset.modal === "settings") renderSettingsModal();
  } catch (error) {
    toast(error.message, "error");
  }
}

async function exportData() {
  try {
    const data = await api("/api/export");
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `parallax-grid-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Экспорт скачан");
  } catch (error) {
    toast(error.message, "error");
  }
}

function confirmDeleteAll() {
  openModal(
    modalShell({
      title: "Удалить всё?",
      subtitle: "Действие необратимо.",
      body: `<div class="node-note warn">${icon("alert", 16)}<div>Будут удалены все чаты, история, память инструментов и реферальные связи. Нода будет остановлена. Ключ устройства перестанет работать.</div></div>
        <div style="margin-top:12px;font-size:12px;color:var(--muted)">Введите <b class="mono">DELETE</b>, чтобы подтвердить.</div>
        <input class="input" id="deleteConfirm" placeholder="DELETE" style="margin-top:6px" />`,
      footer: `<button class="btn" data-close>Отмена</button><button class="btn btn-danger" data-delete-final disabled>Удалить навсегда</button>`,
    }),
    { modal: "confirm" },
  );
  const input = $("#deleteConfirm");
  const button = $("[data-delete-final]");
  input?.addEventListener("input", () => {
    button.disabled = input.value.trim().toUpperCase() !== "DELETE";
  });
  button?.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await api("/api/me", { method: "DELETE" });
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith("pg.")) localStorage.removeItem(key);
      }
      toast("Все данные удалены", "success");
      setTimeout(() => (location.href = "/"), 800);
    } catch (error) {
      toast(error.message, "error");
      button.disabled = false;
    }
  });
}

// Artifacts ──────────────────────────────────────────────────────────────────
function openArtifact(id) {
  const artifact = (state.artifacts || []).find((a) => a.id === id);
  if (!artifact) {
    toast("Артефакт не найден", "warn");
    return;
  }
  const ext = { md: "md", js: "js", ts: "ts", py: "py", json: "json", html: "html", css: "css", sh: "sh", txt: "txt" }[artifact.language] || "txt";
  openModal(
    modalShell({
      title: artifact.title || "Артефакт",
      subtitle: `${escapeHtml(artifact.language || "text")} · ${bytes((artifact.content || "").length)} · ${timeAgo(artifact.ts)}`,
      wide: true,
      body: `<div class="preview-head"><span class="lang">${escapeHtml(artifact.language || "text")}</span><span class="dim" style="font-size:11px">сохранён агентом</span></div>
        <pre class="preview-pre" id="artifactPre">${escapeHtml(artifact.content || "")}</pre>`,
      footer: `<button class="btn" data-copy-artifact>${icon("copy", 13)} Копировать</button><button class="btn" data-download-artifact>${icon("download", 13)} Скачать .${ext}</button><button class="btn btn-primary" data-close>Готово</button>`,
    }),
    { wide: true, modal: "artifact" },
  );
  $("[data-copy-artifact]")?.addEventListener("click", async () => {
    await copyText(artifact.content || "");
    toast("Артефакт скопирован");
  });
  $("[data-download-artifact]")?.addEventListener("click", () => {
    const blob = new Blob([artifact.content || ""], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(artifact.title || "artifact").replace(/[^\p{L}\p{N}_-]+/gu, "-").slice(0, 60)}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}

async function saveMessageAsArtifact(msgId) {
  const msg = findMessage(msgId);
  if (!msg?.content) return;
  if (!state.current) {
    toast("Сначала отправьте сообщение", "warn");
    return;
  }
  const match = msg.content.match(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/);
  const title = plainText(msg.content, 48) || "Ответ агента";
  const content = match ? match[2].trim() : msg.content;
  const language = match?.[1] || "md";
  if (state.privateMode) {
    const artifact = { id: `art_${Date.now().toString(36)}`, ts: Date.now(), title, content, language };
    state.artifacts.unshift(artifact);
    state.current.artifacts = state.artifacts;
    saveLocalChats();
    renderInspector();
    toast("Артефакт сохранён локально");
    return;
  }
  try {
    const data = await api(`/api/chats/${encodeURIComponent(state.current.id)}/artifacts`, {
      method: "POST",
      body: { title, content, language },
    });
    state.artifacts.unshift(data.artifact);
    if (state.current) state.current.artifacts = state.artifacts;
    renderInspector();
    toast("Артефакт сохранён");
  } catch (error) {
    toast(error.message, "error");
  }
}

// Chat menu ──────────────────────────────────────────────────────────────────
function openChatMenu(id) {
  const chat = state.chats.find((c) => c.id === id) || (state.current?.id === id ? state.current : null);
  if (!chat) return;
  openModal(
    modalShell({
      title: "Чат",
      subtitle: escapeHtml(chat.title || "Без названия"),
      body: `<div class="field"><label for="chatTitleInput">Название</label><input class="input" id="chatTitleInput" value="${escapeHtml(chat.title || "")}" maxlength="80" /></div>
        <div class="settings-actions" style="margin-top:4px">
          <button class="btn btn-sm" data-pin-chat>${icon("bolt", 12)} ${chat.pinned ? "Открепить" : "Закрепить"}</button>
          <button class="btn btn-sm btn-danger" data-delete-chat>${icon("trash", 12)} Удалить чат</button>
        </div>`,
      footer: `<button class="btn" data-close>Отмена</button><button class="btn btn-primary" data-save-chat>Сохранить</button>`,
    }),
    { modal: "chat-menu" },
  );
  $("[data-save-chat]")?.addEventListener("click", async () => {
    const title = $("#chatTitleInput").value.trim();
    if (!title) return toast("Название не может быть пустым", "warn");
    await patchChat(id, { title });
    closeModal();
    toast("Название обновлено");
  });
  $("[data-pin-chat]")?.addEventListener("click", async () => {
    const nextPinned = !chat.pinned;
    await patchChat(id, { pinned: nextPinned });
    closeModal();
    toast(nextPinned ? "Чат закреплён" : "Чат откреплён");
  });
  $("[data-delete-chat]")?.addEventListener("click", () => {
    closeModal();
    openModal(
      modalShell({
        title: "Удалить чат?",
        body: `<div class="node-note warn">${icon("alert", 16)}<div>«${escapeHtml(chat.title || "Без названия")}» будет удалён безвозвратно.</div></div>`,
        footer: `<button class="btn" data-close>Отмена</button><button class="btn btn-danger" data-confirm-delete-chat>Удалить</button>`,
      }),
      { modal: "confirm" },
    );
    $("[data-confirm-delete-chat]")?.addEventListener("click", async () => {
      try {
        await deleteChat(id);
        closeModal();
      } catch (error) {
        toast(error.message, "error");
      }
    });
  });
}

// ── Export / UI events ───────────────────────────────────────────────────────
function bindEvents() {
  $("#newChat")?.addEventListener("click", newChat);
  $("#sendBtn")?.addEventListener("click", () => {
    if (state.streaming) {
      state.controller?.abort();
      return;
    }
    sendMessage();
  });
  const composer = $("#composer");
  composer?.addEventListener("input", () => {
    autoResize();
    updateTokenEstimate();
  });
  composer?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (state.streaming) return;
      sendMessage();
    }
  });
  $("#chatSearch")?.addEventListener("input", (event) => {
    state.search = event.target.value;
    renderChatList();
  });
  $("#modeToggle")?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-mode]");
    if (!btn || state.streaming) return;
    state.mode = btn.dataset.mode;
    localStorage.setItem(LS.mode, state.mode);
    $$("#modeToggle .mode-btn").forEach((b) => b.classList.toggle("active", b === btn));
    api("/api/me", { method: "PATCH", body: { prefs: { mode: state.mode } } }).catch(() => {});
    renderAll();
  });
  $("#toolsToggle")?.addEventListener("click", () => {
    if (state.streaming) return;
    state.tools = !state.tools;
    localStorage.setItem(LS.tools, String(state.tools));
    $("#toolsToggle").classList.toggle("on", state.tools);
    api("/api/me", { method: "PATCH", body: { prefs: { tools: state.tools } } }).catch(() => {});
  });
  $("#modelSelect")?.addEventListener("change", (event) => {
    state.model = event.target.value;
    localStorage.setItem(LS.model, state.model);
    api("/api/me", { method: "PATCH", body: { prefs: { model: state.model } } }).catch(() => {});
    updateTokenEstimate();
  });
  $("#nodePill")?.addEventListener("click", openNodeModal);
  $("#nodeMini")?.addEventListener("click", openNodeModal);
  $("#walletPill")?.addEventListener("click", openWallet);
  $("#balanceCard")?.addEventListener("click", openWallet);
  $("#settingsBtn")?.addEventListener("click", openSettings);
  $("#engineBadge")?.addEventListener("click", openNodeModal);
  $("#sidebarOpen")?.addEventListener("click", () => $("#sidebar").classList.add("open"));
  $("#sidebarClose")?.addEventListener("click", closeSidebar);
  $("#inspectorToggle")?.addEventListener("click", () => $("#inspector").classList.toggle("open"));
  $("#inspectorClose")?.addEventListener("click", () => $("#inspector").classList.remove("open"));
  $("#inspector")?.addEventListener("click", (event) => {
    const tab = event.target.closest("[data-tab]");
    if (tab) {
      state.tab = tab.dataset.tab;
      renderInspector();
      return;
    }
    const artifact = event.target.closest("[data-artifact]");
    if (artifact) openArtifact(artifact.dataset.artifact);
  });
  $("#chatList")?.addEventListener("click", (event) => {
    const menu = event.target.closest("[data-chat-menu]");
    if (menu) {
      event.stopPropagation();
      openChatMenu(menu.dataset.chatMenu);
      return;
    }
    const item = event.target.closest("[data-chat-id]");
    if (item) openChat(item.dataset.chatId);
  });
  $("#chatList")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.closest("[data-chat-id]")) {
      openChat(event.target.closest("[data-chat-id]").dataset.chatId);
    }
  });
  $("#chatInner")?.addEventListener("click", (event) => {
    const suggestion = event.target.closest("[data-prompt], [data-action]");
    if (suggestion) {
      if (suggestion.dataset.action === "node") openNodeModal();
      else sendMessage(suggestion.dataset.prompt || "");
      return;
    }
    const copy = event.target.closest("[data-copy]");
    if (copy) {
      const msg = findMessage(copy.dataset.copy);
      if (msg) copyText(msg.content || "").then(() => toast("Скопировано"));
      return;
    }
    const codeCopy = event.target.closest("[data-copy-code]");
    if (codeCopy) {
      const pre = codeCopy.closest(".code-block")?.querySelector("pre");
      if (pre) copyText(pre.textContent || "").then(() => {
        codeCopy.textContent = "Скопировано";
        setTimeout(() => (codeCopy.textContent = "Копировать"), 1500);
      });
      return;
    }
    const artifact = event.target.closest("[data-artifact]");
    if (artifact) {
      openArtifact(artifact.dataset.artifact);
      return;
    }
    const save = event.target.closest("[data-artifact-save]");
    if (save) saveMessageAsArtifact(save.dataset.artifactSave);
  });
  $("#chatScroll")?.addEventListener("scroll", () => {
    const near = isNearBottom();
    state.nearBottom = near;
    if (near) $("#jumpBottom").classList.add("hidden");
  });
  $("#jumpBottom")?.addEventListener("click", () => scrollToBottom(true));
  $("#modalRoot")?.addEventListener("click", (event) => {
    const nodeAction = event.target.closest("[data-node-action]");
    if (nodeAction) {
      toggleNode(nodeAction.dataset.nodeAction);
      return;
    }
    if (event.target.closest("[data-node-refresh]")) {
      refreshNode().then(() => {
        if ($("#modalRoot .modal-backdrop")?.dataset.modal === "node") {
          api("/api/node").then((data) => renderNodeModal(data.node, data.guide)).catch(() => {});
        }
      });
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if ($("#modalRoot").children.length) closeModal();
      else {
        closeSidebar();
        $("#inspector")?.classList.remove("open");
      }
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      newChat();
    }
  });
  window.addEventListener("hashchange", () => {
    if (state.streaming) return;
    const id = new URLSearchParams(location.hash.replace(/^#/, "")).get("c");
    if (id && state.current?.id !== id) openChat(id);
  });
}

function closeSidebar() {
  $("#sidebar")?.classList.remove("open");
}

function autoResize() {
  const el = $("#composer");
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(190, el.scrollHeight)}px`;
}

function updateTokenEstimate() {
  const el = $("#tokenEstimate");
  if (!el) return;
  const text = $("#composer")?.value || "";
  if (!text.trim()) {
    el.textContent = state.wallet ? `${formatCredits(state.wallet.balance)} GC` : "";
    return;
  }
  const tokens = Math.ceil(text.length / 4);
  const multiplier = state.node?.state === "active" ? 0.05 : 1;
  const rate = (state.wallet?.rates?.completionPer1k || 1) * multiplier;
  const cost = Math.max(0.01, (tokens / 1000) * rate);
  el.textContent = `≈ ${cost.toFixed(cost < 0.1 ? 3 : 2)} GC`;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

function toast(message, type = "info", timeout = 4200) {
  const root = $("#toasts");
  if (!root) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.innerHTML = `${icon(type === "error" ? "alert" : type === "warn" ? "alert" : type === "success" ? "check" : "spark", 15)}<span>${escapeHtml(message)}</span>`;
  root.appendChild(el);
  setTimeout(() => {
    el.classList.add("out");
    setTimeout(() => el.remove(), 220);
  }, timeout);
}

function showFatal(error) {
  $("#modalRoot").innerHTML = `<div class="modal-backdrop"><div class="modal"><div class="modal-head"><h3>Не удалось запустить Grid</h3></div><div class="modal-body"><div class="node-note warn">${icon("alert", 16)}<div>${escapeHtml(error.message)}</div></div><p style="font-size:12px;color:var(--muted)">Проверьте, что сервер запущен на этом порту, и обновите страницу.</p></div><div class="modal-foot"><button class="btn btn-primary" data-reload>Обновить</button></div></div></div>`;
  $("[data-reload]")?.addEventListener("click", () => location.reload());
}

// hydrate static icons once DOM ready
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", fillStaticIcons, { once: true });
}
