import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import readline from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function startServer() {
  const child = spawn(process.execPath, ["mcp/demo-server.js"], {
    cwd: ROOT,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 1;
  let stderr = "";

  rl.on("line", (line) => {
    const text = line.trim();
    if (!text.startsWith("{")) return;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, timer } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      resolve(msg);
    }
  });
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });

  const request = (method, params = {}, timeout = 5000) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP timeout for ${method}. stderr: ${stderr.slice(-500)}`));
      }, timeout);
      pending.set(id, { resolve, timer });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  const notify = (method, params = {}) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);

  return { child, rl, request, notify };
}

test("demo MCP server performs a real handshake and tool call", async (t) => {
  const { child, rl, request, notify } = startServer();
  t.after(() => {
    rl.close();
    child.kill();
  });

  const init = await request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "test", version: "0" },
  });
  assert.equal(init.result.serverInfo.name, "grid-demo");
  notify("notifications/initialized");

  const listed = await request("tools/list");
  const names = listed.result.tools.map((tool) => tool.name);
  for (const expected of ["grid_status", "grid_echo", "roll_dice", "word_count", "sha256"]) {
    assert.ok(names.includes(expected), `missing tool ${expected}`);
  }

  const counted = await request("tools/call", {
    name: "word_count",
    arguments: { text: "the grid is alive" },
  });
  assert.equal(counted.result.isError, false);
  const stats = JSON.parse(counted.result.content[0].text);
  assert.equal(stats.words, 4);
  assert.equal(stats.characters, 17);

  const hashed = await request("tools/call", {
    name: "sha256",
    arguments: { text: "abc" },
  });
  assert.equal(hashed.result.content[0].text, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");

  const dice = await request("tools/call", {
    name: "roll_dice",
    arguments: { sides: 6, count: 3 },
  });
  const rolls = JSON.parse(dice.result.content[0].text);
  assert.equal(rolls.rolls.length, 3);
  assert.ok(rolls.rolls.every((value) => value >= 1 && value <= 6));
});
