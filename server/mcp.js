import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { atomicWrite, now, parseJson, truncate } from "./utils.js";

const MAX_LOG_LINES = 40;

function safeName(value) {
  return String(value).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
}

class StdioClient {
  constructor(definition) {
    this.definition = definition;
    this.child = null;
    this.pending = new Map();
    this.nextId = 1;
    this.buffer = "";
    this.logs = [];
    this.tools = [];
    this.ready = false;
    this.connecting = null;
    this.lastError = null;
    this.startedAt = null;
    this.closed = false;
  }

  log(line) {
    const text = String(line).trim();
    if (!text) return;
    this.logs.push({ ts: now(), text: truncate(text, 400) });
    if (this.logs.length > MAX_LOG_LINES) this.logs.shift();
  }

  async connect() {
    if (this.ready) return this;
    if (this.connecting) return this.connecting;
    this.connecting = this.#handshake().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  async #handshake() {
    this.#spawn();
    const init = await this.#request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "parallax-grid", version: config.version },
    }, 12_000);
    this.#notify("notifications/initialized");
    const listed = await this.#request("tools/list", {}, 12_000);
    this.tools = Array.isArray(listed?.tools) ? listed.tools : [];
    this.serverInfo = init?.serverInfo || null;
    this.ready = true;
    this.startedAt = now();
    this.lastError = null;
    return this;
  }

  #spawn() {
    const definition = this.definition;
    if (!definition?.command) throw new Error(`MCP server ${definition?.name}: не задана команда`);
    const command = definition.command === "node" ? process.execPath : definition.command;
    const args = (definition.args || []).map(String);
    this.child = spawn(command, args, {
      cwd: config.root,
      env: { ...process.env, MCP_GRID: "1", MCP_SERVER_NAME: String(definition.name) },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: false,
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this.#onData(chunk));
    this.child.stderr.on("data", (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) this.log(line);
    });
    this.child.on("error", (error) => {
      this.lastError = error.message;
      this.log(`spawn error: ${error.message}`);
      this.#failPending(error);
    });
    this.child.on("exit", (code, signal) => {
      this.ready = false;
      this.child = null;
      this.lastError = `process exited (${code ?? signal})`;
      this.log(`exit code=${code} signal=${signal}`);
      this.#failPending(new Error(this.lastError));
    });
  }

  #onData(chunk) {
    this.buffer += chunk;
    let idx;
    while ((idx = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        this.log(line);
        continue;
      }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || "MCP error"));
        else resolve(msg.result);
      }
    }
  }

  #failPending(error) {
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    this.pending.clear();
  }

  #request(method, params, timeoutMs = config.limits.mcpTimeoutMs) {
    if (!this.child || !this.child.stdin.writable) {
      return Promise.reject(new Error("MCP server not running"));
    }
    const id = this.nextId++;
    const payload = { jsonrpc: "2.0", id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP timeout: ${method}`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify(payload)}\n`, (error) => {
        if (error) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(error);
        }
      });
    });
  }

  #notify(method, params = {}) {
    if (!this.child?.stdin.writable) return;
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  async call(name, args = {}) {
    await this.connect();
    const result = await this.#request(
      "tools/call",
      { name, arguments: args },
      60_000,
    );
    return result;
  }

  close() {
    this.closed = true;
    this.ready = false;
    if (this.child) {
      try {
        this.child.stdin.end();
        this.child.kill();
      } catch {
        /* ignore */
      }
    }
  }

  info() {
    return {
      name: this.definition.name,
      label: this.definition.label || this.definition.name,
      description: this.definition.description || "",
      enabled: Boolean(this.definition.enabled),
      ready: this.ready,
      error: this.lastError,
      pid: this.child?.pid || null,
      tools: this.tools.map((t) => ({ name: t.name, description: t.description || "" })),
      logs: this.logs.slice(-12),
    };
  }
}

export class McpManager {
  constructor() {
    this.overridesFile = path.join(config.dataDir, "mcp.json");
    this.clients = new Map();
    this.registry = new Map();
    this.definitions = this.#load();
  }

  #load() {
    const base = parseJson(
      fs.existsSync(path.join(config.root, "mcp.servers.json"))
        ? fs.readFileSync(path.join(config.root, "mcp.servers.json"), "utf8")
        : "",
      { servers: [] },
    );
    const overrides = parseJson(
      fs.existsSync(this.overridesFile) ? fs.readFileSync(this.overridesFile, "utf8") : "",
      { overrides: {} },
    );
    const servers = Array.isArray(base?.servers) ? base.servers : [];
    return servers
      .filter((s) => s && typeof s.name === "string")
      .map((s) => {
        const override = overrides?.overrides?.[s.name];
        return {
          ...s,
          enabled: override?.enabled !== undefined ? Boolean(override.enabled) : Boolean(s.enabled),
        };
      });
  }

  definition(name) {
    return this.definitions.find((d) => d.name === name) || null;
  }

  client(name) {
    this.definitions = this.#load();
    const definition = this.definition(name);
    if (!definition) return null;
    let client = this.clients.get(name);
    if (!client) {
      client = new StdioClient(definition);
      this.clients.set(name, client);
    }
    client.definition = definition;
    return client;
  }

  async list() {
    const out = [];
    for (const definition of this.definitions) {
      const client = this.client(definition.name);
      if (definition.enabled) {
        try {
          await client.connect();
        } catch (error) {
          client.lastError = error.message;
        }
      }
      out.push({ ...client.info(), enabled: definition.enabled });
    }
    return out;
  }

  async enabledClients() {
    this.definitions = this.#load();
    const out = [];
    for (const definition of this.definitions) {
      if (!definition.enabled) continue;
      const client = this.client(definition.name);
      try {
        await client.connect();
        out.push(client);
      } catch (error) {
        client.lastError = error.message;
      }
    }
    return out;
  }

  async getTools() {
    const clients = await this.enabledClients();
    const tools = [];
    this.registry.clear();
    for (const client of clients) {
      const prefix = safeName(client.definition.name);
      for (const tool of client.tools) {
        const name = `mcp__${prefix}__${safeName(tool.name)}`.slice(0, 64);
        this.registry.set(name, { client, tool: tool.name });
        tools.push({
          type: "function",
          function: {
            name,
            description: `[MCP · ${client.definition.label || client.definition.name}] ${
              tool.description || tool.name
            }`,
            parameters:
              tool.inputSchema && typeof tool.inputSchema === "object"
                ? tool.inputSchema
                : { type: "object", properties: {} },
          },
        });
      }
    }
    return tools;
  }

  async call(toolName, args) {
    const entry = this.registry.get(toolName);
    if (!entry) throw new Error(`MCP tool not found: ${toolName}`);
    const result = await entry.client.call(entry.tool, args || {});
    const parts = [];
    if (Array.isArray(result?.content)) {
      for (const item of result.content) {
        if (item?.type === "text") parts.push(item.text);
        else if (item?.type === "resource") parts.push(item.resource?.text || "[resource]");
        else if (item?.type === "image") parts.push("[image]");
      }
    }
    if (result?.structuredContent) parts.push(JSON.stringify(result.structuredContent));
    return {
      text: truncate(parts.join("\n") || "(пустой ответ)", 8000),
      isError: Boolean(result?.isError),
    };
  }

  async toggle(name, enabled) {
    const definition = this.definition(name);
    if (!definition) throw new Error("MCP server not found");
    if (enabled) {
      if (String(definition.command) === "npx") {
        throw new Error("Серверы через npx нужно включить в mcp.servers.json вручную");
      }
    }
    const data = parseJson(
      fs.existsSync(this.overridesFile) ? fs.readFileSync(this.overridesFile, "utf8") : "",
      { overrides: {} },
    );
    data.overrides ||= {};
    data.overrides[name] = { enabled: Boolean(enabled) };
    atomicWrite(this.overridesFile, JSON.stringify(data, null, 2));
    this.definitions = this.#load();
    const client = this.clients.get(name);
    if (!enabled && client) client.close();
    this.clients.delete(name);
    this.registry.clear();
    if (enabled) await this.client(name).connect().catch(() => {});
    return this.list();
  }

  closeAll() {
    for (const client of this.clients.values()) client.close();
    this.clients.clear();
  }
}
