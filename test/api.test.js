import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let child;
let dataDir;
let base;
let serverLog = "";

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function api(pathname, { token, method = "GET", body } = {}) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(base + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

async function stream(body, { token, onEvent } = {}) {
  const controller = new AbortController();
  const res = await fetch(base + "/api/chat/stream", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal: controller.signal,
  });
  assert.equal(res.status, 200, `stream status ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let index;
      while ((index = buffer.indexOf("\n\n")) !== -1) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        let event = "message";
        const lines = [];
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) lines.push(line.slice(5).trim());
        }
        if (!lines.length) continue;
        const data = JSON.parse(lines.join("\n"));
        events.push({ event, data });
        await onEvent?.(event, data, controller);
      }
    }
  } catch (error) {
    if (error.name !== "AbortError") throw error;
  }
  return events;
}

before(async () => {
  const port = await freePort();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "parallax-grid-test-"));
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["server/index.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DATA_DIR: dataDir,
      DEMO_MODE: "true",
      PARALLAX_URL: "http://127.0.0.1:9/v1",
      PARALLAX_ALLOW_SPAWN: "false",
      TRUST_PROXY: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => (serverLog += String(chunk)));
  child.stderr.on("data", (chunk) => (serverLog += String(chunk)));

  const started = Date.now();
  while (Date.now() - started < 20_000) {
    try {
      const res = await fetch(base + "/api/health");
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(200);
  }
  throw new Error(`server did not start:\n${serverLog}`);
});

after(async () => {
  if (child && !child.killed) {
    child.kill();
    await new Promise((resolve) => {
      child.once("exit", resolve);
      setTimeout(resolve, 3000);
    });
  }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

let token;
let chatId;

test("bootstrap creates an anonymous device with welcome credits", async () => {
  const { status, data } = await api("/api/bootstrap", { method: "POST", body: {} });
  assert.equal(status, 200);
  assert.equal(data.created, true);
  assert.match(data.token, /^[A-Za-z0-9_-]{30,}$/);
  assert.equal(data.device.credits, undefined);
  token = data.token;

  const me = await api("/api/me", { token });
  assert.equal(me.status, 200);
  assert.equal(me.data.wallet.balance, 240);
  assert.equal(me.data.node.state, "idle");
  assert.equal(me.data.device.anon.startsWith("Аноним"), true);
});

test("models catalogue is available with provider state", async () => {
  const { status, data } = await api("/api/models", { token });
  assert.equal(status, 200);
  assert.equal(data.models.length, 9);
  assert.equal(data.provider.online, false);
  assert.ok(data.models.some((model) => model.id === "auto"));
});

test("agent chat streams tools, artifacts and a settled cost", async () => {
  const events = await stream(
    {
      message: "Брось два кубика и посчитай слова в фразе 'the grid is alive'",
      mode: "agent",
      model: "auto",
      tools: true,
    },
    { token },
  );
  const names = events.map((event) => event.event);
  assert.ok(names.includes("delta"));
  assert.ok(names.includes("credits"));
  assert.ok(names.includes("done"));
  assert.ok(events.filter((event) => event.event === "tool_start").length >= 1);

  const done = events.find((event) => event.event === "done").data;
  assert.equal(done.error, undefined);
  assert.equal(done.engine, "demo");
  assert.ok(done.cost > 0);
  chatId = done.chatId;

  const chat = await api(`/api/chats/${chatId}`, { token });
  assert.equal(chat.status, 200);
  assert.equal(chat.data.chat.messages.length, 2);
  assert.equal(chat.data.chat.messages[1].role, "assistant");
  assert.ok(chat.data.chat.messages[1].content.length > 10);
  assert.ok(chat.data.chat.timeline.length >= 1);
  assert.ok(chat.data.chat.artifacts.length >= 1);
});

test("manual artifacts are persisted per chat", async () => {
  const created = await api(`/api/chats/${chatId}/artifacts`, {
    token,
    method: "POST",
    body: { title: "Test artifact", content: "hello grid", language: "md" },
  });
  assert.equal(created.status, 201);
  assert.match(created.data.artifact.id, /^art_/);
  assert.equal(created.data.artifact.title, "Test artifact");

  const chat = await api(`/api/chats/${chatId}`, { token });
  assert.ok(chat.data.chat.artifacts.some((artifact) => artifact.id === created.data.artifact.id));
});

test("private mode does not create server chats", async () => {
  const before = await api("/api/chats", { token });
  const events = await stream(
    {
      message: "Скажи одно слово",
      mode: "chat",
      model: "auto",
      ephemeral: true,
      history: [
        { role: "user", content: "Раньше" },
        { role: "assistant", content: "Ответ" },
      ],
    },
    { token },
  );
  const done = events.find((event) => event.event === "done").data;
  assert.equal(done.ephemeral, true);
  const after = await api("/api/chats", { token });
  assert.equal(after.data.chats.length, before.data.chats.length);
});

test("aborting a stream keeps the partial answer", async () => {
  const events = await stream(
    { message: "Напиши длинный список из 30 пунктов про GPU", mode: "chat", model: "auto" },
    {
      token,
      onEvent: (event, data, controller) => {
        if (event === "delta" && data.text.length > 0) controller.abort();
      },
    },
  );
  const id = events.find((event) => event.event === "chat")?.data.id;
  assert.ok(id);
  await sleep(600);
  const chat = await api(`/api/chats/${id}`, { token });
  const assistant = chat.data.chat.messages.filter((message) => message.role === "assistant");
  assert.equal(assistant.length, 1);
  assert.ok(assistant[0].content.length > 0);
});

test("demo node starts, accrues credits and stops", async () => {
  const start = await api("/api/node/start", {
    token,
    method: "POST",
    body: { model: "Qwen/Qwen3.5-0.8B", scheduler: "" },
  });
  assert.equal(start.status, 200);
  assert.equal(start.data.demo, true);
  assert.equal(start.data.node.state, "active");
  assert.equal(start.data.node.model, "Qwen/Qwen3.5-0.8B");

  await sleep(2200);
  const status = await api("/api/node", { token });
  assert.equal(status.data.node.state, "active");
  assert.ok(status.data.node.earnedToday > 0);

  const wallet = await api("/api/wallet", { token });
  assert.equal(wallet.data.wallet.nodeActive, true);
  assert.ok(wallet.data.wallet.balance > 240 - 1);

  const discounted = await stream(
    { message: "Привет", mode: "chat", model: "auto" },
    { token },
  );
  const done = discounted.find((event) => event.event === "done").data;
  assert.equal(done.discount, "95%");

  const stop = await api("/api/node/stop", { token, method: "POST", body: {} });
  assert.equal(stop.status, 200);
  assert.equal(stop.data.node.state, "idle");
});

test("referrals credit both sides once", async () => {
  const inviter = await api("/api/bootstrap", { method: "POST", body: {} });
  assert.equal(inviter.data.created, true);
  const code = inviter.data.device.referralCode;
  assert.match(code, /^GRID-/);

  const invitee = await api("/api/bootstrap", { method: "POST", body: { ref: code } });
  assert.equal(invitee.data.created, true);
  assert.equal(invitee.data.referral.ok, true);

  const inviterMe = await api("/api/me", { token: inviter.data.token });
  assert.equal(inviterMe.data.wallet.balance, 990);

  const inviteeMe = await api("/api/me", { token: invitee.data.token });
  assert.equal(inviteeMe.data.wallet.balance, 490);

  const again = await api("/api/bootstrap", {
    method: "POST",
    body: { ref: code },
    token: invitee.data.token,
  });
  assert.equal(again.data.referral.ok, false);
  assert.equal(again.data.referral.reason, "already");
});

test("device deletion revokes the token", async () => {
  const temp = await api("/api/bootstrap", { method: "POST", body: {} });
  const removed = await api("/api/me", { token: temp.data.token, method: "DELETE" });
  assert.equal(removed.status, 200);
  const me = await api("/api/me", { token: temp.data.token });
  assert.equal(me.status, 401);
});
