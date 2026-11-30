import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { config } from "./config.js";
import { awardNode } from "./economy.js";
import { now, round, truncate } from "./utils.js";

const execFileAsync = promisify(execFile);

const GPU_CACHE_MS = 15_000;
const CLI_CACHE_MS = 60_000;

let gpuCache = { at: 0, value: null };
let cliCache = { at: 0, value: null };
let detectionError = null;

export async function detectGpu() {
  if (now() - gpuCache.at < GPU_CACHE_MS) return gpuCache.value;
  gpuCache.at = now();
  try {
    const { stdout } = await execFileAsync(
      "nvidia-smi",
      [
        "--query-gpu=name,memory.total,memory.used,utilization.gpu,temperature.gpu,power.draw",
        "--format=csv,noheader,nounits",
      ],
      { timeout: 3000, windowsHide: true },
    );
    const first = String(stdout).split(/\r?\n/).find((l) => l.trim());
    if (!first) throw new Error("nvidia-smi: no devices");
    const [name, total, used, util, temp, power] = first.split(",").map((s) => s.trim());
    gpuCache.value = {
      name: name || "NVIDIA GPU",
      vendor: "NVIDIA",
      vramTotalMb: Number(total) || null,
      vramUsedMb: Number(used) || null,
      utilization: Number(util) || 0,
      temperature: Number(temp) || null,
      powerW: Number.isFinite(Number(power)) ? Number(power) : null,
      source: "nvidia-smi",
    };
    detectionError = null;
  } catch (error) {
    detectionError = error.message;
    gpuCache.value = null;
  }
  return gpuCache.value;
}

export async function detectCli() {
  if (now() - cliCache.at < CLI_CACHE_MS) return cliCache.value;
  cliCache.at = now();
  try {
    const { stdout } = await execFileAsync(
      process.platform === "win32" ? "where" : "which",
      [config.parallax.cli],
      { timeout: 2500, windowsHide: true },
    );
    const path = String(stdout)
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    cliCache.value = path ? { found: true, path } : { found: false, path: null };
  } catch {
    cliCache.value = { found: false, path: null };
  }
  return cliCache.value;
}

export function runtimeInfo() {
  return {
    gpu: gpuCache.value,
    gpuError: gpuCache.value ? null : detectionError,
    cli: cliCache.value || { found: false, path: null },
    spawnAllowed: config.parallax.allowSpawn,
    demoMode: config.demoMode,
    schedulerConfigured: Boolean(config.parallax.scheduler),
  };
}

function demoTelemetry(gpu, previous) {
  const total = gpu?.vramTotalMb || 12_288;
  const walk = (value, min, max, step) => {
    const next = (value ?? (min + max) / 2) + (Math.random() - 0.5) * step * 2;
    return Math.max(min, Math.min(max, next));
  };
  return {
    utilization: Math.round(walk(previous?.utilization, 26, 97, 9)),
    vramUsedMb: Math.round(walk(previous?.vramUsedMb, total * 0.35, total * 0.86, total * 0.02)),
    temperature: Math.round(walk(previous?.temperature, 48, 79, 2)),
    powerW: Math.round(walk(previous?.powerW, 70, 300, 12)),
    tokensPerSec: Math.round(walk(previous?.tokensPerSec, 12, 48, 3)),
    source: "simulated",
  };
}

export class NodeManager {
  constructor(store) {
    this.store = store;
    this.processes = new Map();
    this.timers = new Map();
    this.init();
  }

  init() {
    // A spawned process cannot survive a server restart; surface that honestly.
    for (const node of Object.values(this.store.db.nodes)) {
      if (node.state === "active" || node.state === "joining") {
        node.state = "idle";
        node.lastError = "Сервер был перезапущен — нода остановлена";
        node.telemetry = null;
      }
    }
    this.store.scheduleSave();
  }

  node(deviceId) {
    return this.store.node(deviceId);
  }

  async status(deviceId) {
    const node = this.node(deviceId);
    const gpu = await detectGpu();
    if (!node) {
      return {
        state: "idle",
        demo: false,
        gpu,
        telemetry: null,
        runtime: runtimeInfo(),
        earnPerMin: config.economy.nodeEarnPerMin,
        dailyCap: config.economy.nodeDailyCap,
        discount: Math.round((1 - config.economy.nodeDiscount) * 100),
        logs: [],
      };
    }
    await this.heartbeat(node);
    const device = this.store.deviceById(deviceId);
    if (device && node.state === "active") awardNode(this.store, device, node);
    return this.serialize(node);
  }

  serialize(node) {
    const uptimeSec = node.state === "active" ? Math.round((now() - (node.startedAt || now())) / 1000) : 0;
    return {
      state: node.state,
      demo: Boolean(node.demo),
      model: node.model,
      scheduler: node.scheduler ? `${String(node.scheduler).slice(0, 8)}…` : null,
      startedAt: node.startedAt || null,
      uptimeSec,
      lastHeartbeat: node.lastHeartbeat || null,
      lastError: node.lastError || null,
      gpu: node.gpu || gpuCache.value,
      telemetry: node.telemetry || null,
      servedTokens: Math.round(node.servedTokens || 0),
      earnedToday: round(node.earnedToday || 0, 2),
      lifetimeEarned: round(node.lifetimeEarned || 0, 2),
      lifetimeSeconds: Math.round(node.lifetimeSeconds || 0),
      earnPerMin: config.economy.nodeEarnPerMin,
      dailyCap: config.economy.nodeDailyCap,
      discount: Math.round((1 - config.economy.nodeDiscount) * 100),
      runtime: runtimeInfo(),
      logs: (node.logs || []).slice(-40),
    };
  }

  log(node, text) {
    node.logs ||= [];
    node.logs.push({ ts: now(), text: truncate(String(text).replace(/\s+$/, ""), 500) });
    if (node.logs.length > 120) node.logs.splice(0, node.logs.length - 120);
  }

  async start(deviceId, { model, scheduler } = {}) {
    const existing = this.node(deviceId);
    if (existing?.state === "active") return { ok: true, already: true, node: await this.status(deviceId) };
    if (existing?.state === "joining") return { ok: true, joining: true, node: await this.status(deviceId) };

    const chosenModel = String(model || config.parallax.model).trim();
    if (!/^[\w./:-]{1,120}$/.test(chosenModel)) throw new Error("Некорректное имя модели");
    const schedulerId = String(scheduler || config.parallax.scheduler || "").trim();
    if (schedulerId && !/^[A-Za-z0-9]{16,160}$/.test(schedulerId)) {
      throw new Error("Scheduler ID выглядит некорректно");
    }

    const gpu = await detectGpu();
    const cli = await detectCli();
    const device = this.store.deviceById(deviceId);
    const node = {
      deviceId,
      state: "idle",
      demo: false,
      model: chosenModel,
      scheduler: schedulerId,
      startedAt: now(),
      lastHeartbeat: now(),
      lastAwardAt: now(),
      lastLedgerAt: now(),
      day: null,
      earnedToday: nodeDay(existing) ? existing.earnedToday : 0,
      pendingLedger: existing?.pendingLedger || 0,
      lifetimeSeconds: existing?.lifetimeSeconds || 0,
      lifetimeEarned: existing?.lifetimeEarned || 0,
      servedTokens: existing?.servedTokens || 0,
      gpu: gpu || undefined,
      telemetry: null,
      logs: [],
      lastError: null,
    };

    const canSpawn = Boolean(cli.found && schedulerId && config.parallax.allowSpawn);
    if (canSpawn) {
      node.demo = false;
      node.state = "joining";
      this.store.setNode(deviceId, node);
      this.log(node, `parallax join -s ${schedulerId.slice(0, 10)}… (${chosenModel})`);
      this.#spawnJoin(deviceId, node, schedulerId);
      this.store.scheduleSave();
      return { ok: true, node: await this.status(deviceId) };
    }

    if (!config.demoMode) {
      const reason = !cli.found
        ? "Parallax CLI не найден. Установите Parallax или включите DEMO_MODE."
        : !schedulerId
          ? "Не задан PARALLAX_SCHEDULER / ID планировщика."
          : "PARALLAX_ALLOW_SPAWN=false — запуск процессов отключён.";
      throw new Error(reason);
    }

    node.demo = true;
    node.state = "active";
    node.gpu = gpu || {
      name: "Virtual GPU · RTX-class",
      vendor: "demo",
      vramTotalMb: 12_288,
      vramUsedMb: 7_400,
      utilization: 0,
      temperature: 52,
      powerW: 120,
      source: "simulated",
    };
    node.telemetry = demoTelemetry(node.gpu, null);
    const why = !cli.found
      ? "Parallax CLI не найден"
      : !schedulerId
        ? "не указан ID планировщика"
        : "запуск процесса отключён";
    this.log(node, `Демо-нода активна: ${why}. Телеметрия симулируется, кредиты начисляются по реальным правилам.`);
    this.log(node, `Модель: ${chosenModel} · шард: auto · heartbeat: 10s`);
    this.store.setNode(deviceId, node);
    this.store.scheduleSave();
    return { ok: true, demo: true, node: await this.status(deviceId) };
  }

  #spawnJoin(deviceId, node, schedulerId) {
    const args = ["join", "-s", schedulerId];
    if (config.parallax.joinFlags) {
      args.push(...config.parallax.joinFlags.split(/\s+/).filter(Boolean));
    }
    let child;
    try {
      child = spawn(config.parallax.cli, args, {
        cwd: config.root,
        env: { ...process.env, PARALLAX_MODEL: node.model },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        shell: false,
      });
    } catch (error) {
      node.state = "error";
      node.lastError = error.message;
      this.log(node, `spawn error: ${error.message}`);
      this.store.scheduleSave();
      return;
    }
    this.processes.set(deviceId, child);
    const onLine = (stream) => (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (line.trim()) this.log(node, `[${stream}] ${line}`);
      }
    };
    child.stdout?.on("data", onLine("out"));
    child.stderr?.on("data", onLine("err"));
    child.on("error", (error) => {
      node.state = "error";
      node.lastError = error.message;
      this.log(node, `process error: ${error.message}`);
      this.store.scheduleSave();
    });
    child.on("exit", (code, signal) => {
      this.processes.delete(deviceId);
      if (node.state === "active" || node.state === "joining") {
        this.#flush(deviceId, node);
        node.state = "error";
        node.lastError = `parallax join завершился (code=${code ?? signal})`;
        node.telemetry = null;
        this.store.scheduleSave();
      }
      this.log(node, `process exit code=${code} signal=${signal}`);
    });
    const timer = setTimeout(() => {
      if (this.processes.get(deviceId) === child && child.exitCode === null) {
        node.state = "active";
        node.lastHeartbeat = now();
        this.log(node, "Процесс жив — нода подключена к планировщику. Heartbeat каждые 10 секунд.");
        this.store.scheduleSave();
      }
    }, 5000);
    timer.unref?.();
    this.timers.set(deviceId, timer);
    this.store.setNode(deviceId, node);
  }

  #flush(deviceId, node) {
    const device = this.store.deviceById(deviceId);
    if (device && node) awardNode(this.store, device, node, { flush: true });
  }

  async stop(deviceId) {
    const node = this.node(deviceId);
    if (!node) return { ok: true, state: "idle" };
    this.#flush(deviceId, node);
    const child = this.processes.get(deviceId);
    const timer = this.timers.get(deviceId);
    if (timer) clearTimeout(timer);
    this.timers.delete(deviceId);
    if (child) {
      this.processes.delete(deviceId);
      if (process.platform === "win32" && child.pid) {
        execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
      } else {
        child.kill("SIGTERM");
        const killTimer = setTimeout(() => child.kill("SIGKILL"), 3000);
        killTimer.unref?.();
      }
    }
    node.state = "idle";
    node.telemetry = null;
    node.lastHeartbeat = now();
    this.log(node, "Нода остановлена. Начисления приостановлены.");
    this.store.scheduleSave();
    return { ok: true, node: await this.status(deviceId) };
  }

  async heartbeat(node) {
    if (!node || node.state !== "active") return;
    const elapsed = Math.min(60, Math.max(0, (now() - (node.lastHeartbeat || now())) / 1000));
    if (node.demo) {
      const gpu = await detectGpu();
      node.gpu = gpu || node.gpu;
      node.telemetry = demoTelemetry(node.gpu, node.telemetry);
      node.servedTokens = (node.servedTokens || 0) + (node.telemetry.tokensPerSec || 20) * elapsed;
    } else {
      const gpu = await detectGpu();
      if (gpu) node.gpu = gpu;
      node.telemetry = gpu
        ? {
            utilization: gpu.utilization,
            vramUsedMb: gpu.vramUsedMb,
            temperature: gpu.temperature,
            powerW: gpu.powerW,
            tokensPerSec: null,
            source: "nvidia-smi",
          }
        : node.telemetry;
    }
    node.lastHeartbeat = now();
    this.store.scheduleSave();
  }

  /** Called by the server loop: keeps telemetry fresh and accrues credits. */
  async tick() {
    for (const node of Object.values(this.store.db.nodes)) {
      if (node.state !== "active") continue;
      const before = node.servedTokens || 0;
      await this.heartbeat(node);
      const served = Math.max(0, (node.servedTokens || 0) - before);
      const device = this.store.deviceById(node.deviceId);
      if (device) awardNode(this.store, device, node);
      if (served > 0) this.store.bumpStats({ totalServedTokens: served });
    }
  }

  async stopAll() {
    for (const deviceId of [...this.processes.keys()]) {
      await this.stop(deviceId).catch(() => {});
    }
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}

function nodeDay(node) {
  return node?.day === new Date().toISOString().slice(0, 10);
}
