import { config } from "./config.js";

/**
 * Catalogue shown in the UI. `hf` is passed to the Parallax scheduler; the
 * scheduler decides whether the model is loaded locally or across the cluster.
 * `vram` is a rough single-node guide, not a hard requirement.
 */
export const MODELS = [
  {
    id: "auto",
    name: "Auto · Parallax",
    hf: null,
    vendor: "Local",
    tag: "локально",
    vram: "по конфигу",
    note: "Модель, загруженная в вашем планировщике (PARALLAX_MODEL).",
    recommended: true,
  },
  {
    id: "qwen3.5",
    name: "Qwen 3.5",
    hf: "Qwen/Qwen3.5-0.8B",
    vendor: "Qwen",
    tag: "лёгкая",
    vram: "1–2 ГБ",
    note: "Быстрый старт на одной GPU. Хороша для чата и проверки кластера.",
    recommended: true,
  },
  {
    id: "qwen3.6-35b",
    name: "Qwen 3.6 35B-A3B",
    hf: "Qwen/Qwen3.6-35B-A3B",
    vendor: "Qwen",
    tag: "агентная",
    vram: "24 ГБ+",
    note: "MoE с сильным tool-use — оптимальный выбор для агентов и MCP.",
  },
  {
    id: "glm-5.2",
    name: "GLM 5.2",
    hf: "zai-org/GLM-5.2",
    vendor: "Z AI",
    tag: "coding",
    vram: "кластер",
    note: "Длинные задачи, код и автономные агенты. Лучше раскладывать по нодам.",
  },
  {
    id: "kimi-k2",
    name: "Kimi K2 Thinking",
    hf: "moonshotai/Kimi-K2-Thinking",
    vendor: "Moonshot",
    tag: "reasoning",
    vram: "кластер",
    note: "Рассуждающая модель для многошаговых задач и tool-heavy workflow.",
  },
  {
    id: "deepseek-v3.2",
    name: "DeepSeek V3.2",
    hf: "deepseek-ai/DeepSeek-V3.2",
    vendor: "DeepSeek",
    tag: "reasoning",
    vram: "кластер",
    note: "Сильный reasoning и код. Требует нескольких нод или большой VRAM.",
  },
  {
    id: "minimax-m3",
    name: "MiniMax M3",
    hf: "MiniMaxAI/MiniMax-M3",
    vendor: "MiniMax",
    tag: "long context",
    vram: "кластер",
    note: "Разреженное внимание, длинный контекст, мультимодальный вход.",
  },
  {
    id: "gpt-oss-120b",
    name: "gpt-oss 120b",
    hf: "openai/gpt-oss-120b",
    vendor: "OpenAI",
    tag: "open weights",
    vram: "60 ГБ+",
    note: "Открытые веса OpenAI. Хорошо работает в распределённом кластере.",
  },
  {
    id: "step-3.5-flash",
    name: "Step 3.5 Flash",
    hf: "stepfun-ai/Step-3.5-Flash",
    vendor: "StepFun",
    tag: "efficient",
    vram: "кластер",
    note: "Sparse MoE для быстрых агентных сценариев.",
  },
];

export function resolveModel(requested) {
  if (!requested || requested === "auto" || requested === "local") return config.parallax.model;
  const found = MODELS.find((m) => m.id === requested || m.hf === requested);
  if (found?.hf) return found.hf;
  if (String(requested).includes("/")) return String(requested);
  return config.parallax.model;
}

export function modelCatalogue({ onlineModels = [], active }) {
  const online = new Set(onlineModels);
  return MODELS.map((m) => {
    const hf = m.hf || config.parallax.model;
    const loaded = online.size ? online.has(hf) || [...online].some((x) => x.endsWith(hf.split("/").pop())) : null;
    return {
      id: m.id,
      name: m.name,
      vendor: m.vendor,
      tag: m.tag,
      vram: m.vram,
      note: m.note,
      recommended: Boolean(m.recommended),
      model: hf,
      loaded,
      active: Boolean(active && hf === resolveModel(active)),
    };
  });
}
