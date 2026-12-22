/**
 * Model catalog and fallback chains for the assistant.
 *
 * "auto" walks the default chain. Picking a model puts it first and keeps the
 * rest as fallbacks, so a model that does not answer never blocks the user.
 *
 * Checked 2026-12-22 against NVIDIA NIM with a tool call: both Nemotron models
 * answered in about 1 s and Qwen in about 60 s; Kimi, GLM and MiniMax sent
 * nothing within 75 s, so they are opt-in only.
 */
export type AssistantModelHint =
  | "balanced"
  | "fastest"
  | "reasoning"
  | "experimental";

export type AssistantModelOption = {
  id: string;
  label: string;
  hint: AssistantModelHint;
  /** Accepts images. Text-only models reject them with a 400. */
  vision: boolean;
};

export const ASSISTANT_MODELS: AssistantModelOption[] = [
  {
    id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
    label: "Nemotron Super",
    hint: "balanced",
    vision: true,
  },
  {
    id: "nvidia/nemotron-3.5-lightning-30b-a3b",
    label: "Nemotron Lightning",
    hint: "fastest",
    vision: false,
  },
  {
    id: "qwen/qwen4-35b-a3b",
    label: "Qwen 4",
    hint: "reasoning",
    vision: true,
  },
  {
    id: "moonshotai/kimi-k3.1-pro",
    label: "Kimi K3.1 Pro",
    hint: "experimental",
    vision: true,
  },
  {
    id: "z-ai/glm-5.3-flash",
    label: "GLM 5.3 Flash",
    hint: "experimental",
    vision: false,
  },
  {
    id: "minimaxai/minimax-m3.1-flash",
    label: "MiniMax M3.1 Flash",
    hint: "experimental",
    vision: false,
  },
];

const EXTRA_LABELS: Record<string, string> = {
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning": "Nemotron Omni",
};

const DEFAULT_CHAT_CHAIN = [
  "nvidia/nemotron-3.5-super-vl-120b-a12b",
  "nvidia/nemotron-3.5-lightning-30b-a3b",
  "qwen/qwen4-35b-a3b",
];

const DEFAULT_VISION_CHAIN = [
  "nvidia/nemotron-3.5-super-vl-120b-a12b",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
  "qwen/qwen4-35b-a3b",
];

function listFromEnv(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
}

export function modelLabel(id: string): string {
  return (
    ASSISTANT_MODELS.find((m) => m.id === id)?.label ??
    EXTRA_LABELS[id] ??
    id.split("/").pop() ??
    id
  );
}

export function isKnownAssistantModel(id: string): boolean {
  return ASSISTANT_MODELS.some((m) => m.id === id);
}

/**
 * Ordered models for a run. `AI_CHAT_MODELS` / `AI_VISION_MODELS`
 * (comma-separated) replace the default chains; `AI_MODEL` goes first in chat.
 */
export function resolveRunModels(
  preferred: string | null | undefined,
  needsVision: boolean,
): string[] {
  const fromEnv = listFromEnv(
    needsVision ? process.env.AI_VISION_MODELS : process.env.AI_CHAT_MODELS,
  );
  const base =
    fromEnv.length > 0
      ? fromEnv
      : needsVision
        ? DEFAULT_VISION_CHAIN
        : [...listFromEnv(process.env.AI_MODEL), ...DEFAULT_CHAT_CHAIN];
  const option = ASSISTANT_MODELS.find((m) => m.id === preferred);
  const usable = option && (!needsVision || option.vision);
  return [...new Set([...(usable ? [option.id] : []), ...base])];
}
