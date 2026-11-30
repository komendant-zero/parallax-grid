#!/usr/bin/env node
/**
 * Grid Demo MCP server.
 * A tiny, dependency-free Model Context Protocol server over stdio.
 * Used to demonstrate real MCP tool discovery and tool calls in Parallax Grid.
 */
import crypto from "node:crypto";
import readline from "node:readline";

const SERVER_INFO = { name: "grid-demo", version: "0.1.0" };
const PROTOCOL_VERSION = "2024-11-05";

const TOOLS = [
  {
    name: "grid_status",
    description:
      "Return the current state of the Parallax Grid demo MCP bridge (time, protocol, available tools).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "grid_echo",
    description: "Echo text back through the MCP transport. Useful for testing tool wiring.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string", description: "Text to echo" } },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "roll_dice",
    description: "Roll one or more dice using a cryptographically strong RNG.",
    inputSchema: {
      type: "object",
      properties: {
        sides: { type: "integer", minimum: 2, maximum: 1000, default: 6 },
        count: { type: "integer", minimum: 1, maximum: 20, default: 1 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "word_count",
    description: "Count words, characters and lines in a piece of text.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "sha256",
    description: "Compute a SHA-256 hash of the given text.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
      additionalProperties: false,
    },
  },
];

function text(content) {
  return { content: [{ type: "text", text: String(content) }] };
}

function callTool(name, args = {}) {
  switch (name) {
    case "grid_status":
      return text(
        JSON.stringify(
          {
            bridge: "stdio",
            protocol: PROTOCOL_VERSION,
            server: SERVER_INFO,
            time: new Date().toISOString(),
            tools: TOOLS.map((t) => t.name),
            note: "This is a local MCP server. Add more servers from the Settings panel.",
          },
          null,
          2,
        ),
      );
    case "grid_echo":
      return text(args.text ?? "");
    case "roll_dice": {
      const sides = Math.min(1000, Math.max(2, Number(args.sides) || 6));
      const count = Math.min(20, Math.max(1, Number(args.count) || 1));
      const rolls = Array.from({ length: count }, () => crypto.randomInt(1, sides + 1));
      return text(
        JSON.stringify({ sides, count, rolls, total: rolls.reduce((a, b) => a + b, 0) }, null, 2),
      );
    }
    case "word_count": {
      const value = String(args.text ?? "");
      return text(
        JSON.stringify({
          words: value.trim() ? value.trim().split(/\s+/).length : 0,
          characters: value.length,
          lines: value ? value.split(/\r?\n/).length : 0,
        }),
      );
    }
    case "sha256":
      return text(crypto.createHash("sha256").update(String(args.text ?? "")).digest("hex"));
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function respond(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function respondError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (msg.id === undefined) return; // notification
  try {
    switch (msg.method) {
      case "initialize":
        respond(msg.id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
        });
        break;
      case "ping":
        respond(msg.id, {});
        break;
      case "tools/list":
        respond(msg.id, { tools: TOOLS });
        break;
      case "tools/call": {
        const params = msg.params || {};
        const tool = TOOLS.find((t) => t.name === params.name);
        if (!tool) return respondError(msg.id, -32602, `Unknown tool: ${params.name}`);
        const result = callTool(params.name, params.arguments || {});
        respond(msg.id, { ...result, isError: false });
        break;
      }
      default:
        respondError(msg.id, -32601, `Method not found: ${msg.method}`);
    }
  } catch (error) {
    respondError(msg.id, -32000, error.message || "Tool failed");
  }
});

rl.on("close", () => process.exit(0));
