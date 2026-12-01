import http from "node:http";
import https from "node:https";
import { setTimeout as sleep } from "node:timers/promises";
import "@app/env";

const DEFAULT_INVOKE_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const DEFAULT_MODEL = "moonshotai/kimi-k3.1-pro";
/** 10 minutes default per-request timeout (AI reasoning + large statements can take several minutes). */
export const DEFAULT_AI_TIMEOUT_MS = 10 * 60 * 1000;
/** Provider answers that mean "try again shortly" (rate limit / overload). */
const RETRYABLE_STATUS = new Set([429, 502, 503, 529]);
/** One entry per retry; a `Retry-After` header (in seconds) takes precedence. */
const RETRY_DELAYS_MS = [2_000, 5_000, 10_000];
const MAX_RETRY_AFTER_MS = 30_000;

export type AiContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export type AiToolCall = {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
};

export type AiMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | AiContentPart[] }
  | {
      role: "assistant";
      content: string | null;
      reasoning_content?: string | null;
      tool_calls?: AiToolCall[];
    }
  | {
      role: "tool";
      tool_call_id: string;
      name: string;
      content: string;
    };

export type AiToolDefinition = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type AiUsage = {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  totalTokens: number;
};

export type AiCompletionResult = {
  content: string;
  reasoningContent: string | null;
  toolCalls: AiToolCall[];
  finishReason: string | null;
  usage: AiUsage;
};

export type AiStreamCallbacks = {
  onTextDelta?: (delta: string) => void;
  onReasoningDelta?: (delta: string) => void;
  onToolCallStarted?: (name: string) => void;
  onToolCallProgress?: (info: {
    name: string;
    argChars: number;
    txCountEstimate: number;
  }) => void;
};

function getAiConfig() {
  const apiKey = process.env.NVIDIA_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("NVIDIA_API_KEY is not configured in environment");
  }
  const envTimeout = Number(process.env.AI_TIMEOUT_MS);
  const defaultTimeoutMs =
    Number.isFinite(envTimeout) && envTimeout >= 30_000
      ? Math.floor(envTimeout)
      : DEFAULT_AI_TIMEOUT_MS;
  return {
    apiKey,
    invokeUrl: process.env.NVIDIA_API_URL?.trim() || DEFAULT_INVOKE_URL,
    model: process.env.AI_MODEL?.trim() || DEFAULT_MODEL,
    defaultTimeoutMs,
  };
}

/**
 * Opens a streaming HTTPS/HTTP POST request using Node's native `http`/`https`
 * module instead of undici `fetch`, avoiding undici's hard-coded 5-minute
 * `headersTimeout`/`bodyTimeout` limits on long-running (up to 10+ min) AI calls.
 */
function openSseRequest(opts: {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
  signal: AbortSignal;
}): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    if (opts.signal.aborted) {
      reject(
        opts.signal.reason instanceof Error
          ? opts.signal.reason
          : new DOMException("The operation was aborted.", "AbortError"),
      );
      return;
    }

    const parsedUrl = new URL(opts.url);
    const transport = parsedUrl.protocol === "http:" ? http : https;
    const payload = Buffer.from(opts.body, "utf8");

    let settled = false;
    const req = transport.request(
      parsedUrl,
      {
        method: "POST",
        headers: {
          ...opts.headers,
          "Content-Length": String(payload.byteLength),
        },
        timeout: opts.timeoutMs,
      },
      (res) => {
        res.setTimeout(opts.timeoutMs, () => {
          res.destroy(
            new DOMException(
              `AI response stream timed out after ${Math.round(opts.timeoutMs / 1000)}s`,
              "TimeoutError",
            ),
          );
        });
        settled = true;
        resolve(res);
      },
    );

    const onAbort = () => {
      const reason =
        opts.signal.reason instanceof Error
          ? opts.signal.reason
          : new DOMException("The operation was aborted.", "AbortError");
      req.destroy(reason);
      if (!settled) {
        settled = true;
        reject(reason);
      }
    };

    opts.signal.addEventListener("abort", onAbort, { once: true });

    req.on("socket", (socket) => {
      socket.setKeepAlive(true, 15_000);
    });

    req.on("timeout", () => {
      const err = new DOMException(
        `AI request timed out after ${Math.round(opts.timeoutMs / 1000)}s`,
        "TimeoutError",
      );
      req.destroy(err);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    req.on("error", (err) => {
      opts.signal.removeEventListener("abort", onAbort);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    req.on("close", () => {
      opts.signal.removeEventListener("abort", onAbort);
    });

    req.end(payload);
  });
}

/**
 * Streams a chat completion from the configured OpenAI-compatible AI endpoint
 * over native Node `https` with a 10-minute default timeout (bypassing undici's
 * 5-min ceiling). Collects streamed text deltas, reasoning_content, tool_calls,
 * and usage stats.
 */
export async function streamAiCompletion(opts: {
  messages: AiMessage[];
  tools?: AiToolDefinition[];
  toolChoice?: "auto" | "none" | { type: "function"; function: { name: string } };
  maxTokens?: number;
  reasoningEffort?: "low" | "medium" | "high";
  temperature?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  callbacks?: AiStreamCallbacks;
}): Promise<AiCompletionResult> {
  const { apiKey, invokeUrl, model, defaultTimeoutMs } = getAiConfig();
  const timeoutMs = opts.timeoutMs ?? defaultTimeoutMs;

  const body: Record<string, unknown> = {
    model,
    messages: opts.messages,
    max_tokens: opts.maxTokens ?? 16384,
    stream: true,
    stream_options: { include_usage: true },
    reasoning_effort: opts.reasoningEffort ?? "low",
  };

  if (opts.temperature !== undefined) {
    body.temperature = opts.temperature;
  }
  if (opts.tools && opts.tools.length > 0) {
    body.tools = opts.tools;
    body.tool_choice = opts.toolChoice ?? "auto";
  }

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = opts.signal
    ? AbortSignal.any([opts.signal, timeoutSignal])
    : timeoutSignal;

  const openWithRetry = async () => {
    const reqOpts = {
      url: invokeUrl,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "Accept-Encoding": "identity",
      },
      body: JSON.stringify(body),
      timeoutMs,
      signal: combinedSignal,
    };
    try {
      return await openSseRequest(reqOpts);
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const isTransientSocketErr =
        code === "ECONNRESET" ||
        code === "EPIPE" ||
        code === "ECONNABORTED" ||
        code === "ETIMEDOUT";
      if (!isTransientSocketErr || combinedSignal.aborted) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 1500));
      return await openSseRequest(reqOpts);
    }
  };

  let res = await openWithRetry();

  // Safe to resend: nothing has been streamed to the caller yet.
  for (const fallbackDelayMs of RETRY_DELAYS_MS) {
    if (!RETRYABLE_STATUS.has(res.statusCode ?? 0)) break;
    const retryAfter = Number.parseInt(res.headers["retry-after"] ?? "", 10);
    const delayMs =
      retryAfter >= 0
        ? Math.min(retryAfter * 1000, MAX_RETRY_AFTER_MS)
        : fallbackDelayMs;
    res.destroy();
    await sleep(delayMs, undefined, { signal: combinedSignal }).catch((err) => {
      // Keep the real reason (TimeoutError vs. user cancel) for the caller.
      throw combinedSignal.reason ?? err;
    });
    res = await openWithRetry();
  }

  const statusCode = res.statusCode ?? 0;
  if (statusCode < 200 || statusCode >= 300) {
    const errChunks: Buffer[] = [];
    for await (const chunk of res) {
      errChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      if (Buffer.concat(errChunks).byteLength >= 1024) break;
    }
    const errText = Buffer.concat(errChunks).toString("utf8");
    throw new Error(
      `AI API error (${statusCode}): ${errText.slice(0, 400) || res.statusMessage || "Request failed"}`,
    );
  }

  const decoder = new TextDecoder();

  let buffer = "";
  let content = "";
  let reasoningContent = "";
  let finishReason: string | null = null;

  const toolCallsByIndex = new Map<
    number,
    {
      id: string;
      name: string;
      arguments: string;
      announced: boolean;
      lastReportedAt: number;
      lastTxEstimate: number;
    }
  >();

  const usage: AiUsage = {
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
  };

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line || !line.startsWith("data:")) return;
    const dataStr = line.slice(5).trim();
    if (!dataStr || dataStr === "[DONE]") return;

    let chunk: {
      choices?: Array<{
        finish_reason?: string | null;
        delta?: {
          content?: string | null;
          reasoning_content?: string | null;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            type?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
        completion_tokens_details?: { reasoning_tokens?: number };
      };
    };

    try {
      chunk = JSON.parse(dataStr);
    } catch {
      return;
    }

    if (chunk.usage) {
      usage.promptTokens = chunk.usage.prompt_tokens ?? usage.promptTokens;
      usage.completionTokens =
        chunk.usage.completion_tokens ?? usage.completionTokens;
      usage.totalTokens = chunk.usage.total_tokens ?? usage.totalTokens;
      usage.cachedTokens =
        chunk.usage.prompt_tokens_details?.cached_tokens ?? usage.cachedTokens;
      usage.reasoningTokens =
        chunk.usage.completion_tokens_details?.reasoning_tokens ??
        usage.reasoningTokens;
    }

    const choice = chunk.choices?.[0];
    if (!choice) return;

    if (choice.finish_reason) {
      finishReason = choice.finish_reason;
    }

    const delta = choice.delta;
    if (!delta) return;

    if (delta.reasoning_content) {
      reasoningContent += delta.reasoning_content;
      opts.callbacks?.onReasoningDelta?.(delta.reasoning_content);
    }

    if (delta.content) {
      content += delta.content;
      opts.callbacks?.onTextDelta?.(delta.content);
    }

    if (delta.tool_calls && delta.tool_calls.length > 0) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        let entry = toolCallsByIndex.get(idx);
        if (!entry) {
          entry = {
            id: tc.id ?? `call_${idx}_${Date.now()}`,
            name: "",
            arguments: "",
            announced: false,
            lastReportedAt: 0,
            lastTxEstimate: 0,
          };
          toolCallsByIndex.set(idx, entry);
        }
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) {
          if (entry.name !== tc.function.name) {
            entry.name += tc.function.name;
          }
          if (!entry.announced && entry.name.length > 0) {
            entry.announced = true;
            opts.callbacks?.onToolCallStarted?.(entry.name);
          }
        }
        if (tc.function?.arguments) {
          entry.arguments += tc.function.arguments;
          if (opts.callbacks?.onToolCallProgress && entry.name) {
            const now = Date.now();
            const txMatches = entry.arguments.match(/"date"\s*:/g);
            const txEstimate = txMatches ? txMatches.length : 0;
            if (
              txEstimate !== entry.lastTxEstimate ||
              now - entry.lastReportedAt >= 500
            ) {
              entry.lastTxEstimate = txEstimate;
              entry.lastReportedAt = now;
              opts.callbacks.onToolCallProgress({
                name: entry.name,
                argChars: entry.arguments.length,
                txCountEstimate: txEstimate,
              });
            }
          }
        }
      }
    }
  };

  const abortStream = () => {
    const reason =
      combinedSignal.reason instanceof Error
        ? combinedSignal.reason
        : new DOMException("The operation was aborted.", "AbortError");
    res.destroy(reason);
  };
  combinedSignal.addEventListener("abort", abortStream, { once: true });

  try {
    for await (const rawChunk of res) {
      const value =
        typeof rawChunk === "string"
          ? Buffer.from(rawChunk, "utf8")
          : (rawChunk as Buffer);
      buffer += decoder.decode(value, { stream: true });
      let nlIdx = buffer.indexOf("\n");
      while (nlIdx !== -1) {
        const line = buffer.slice(0, nlIdx);
        buffer = buffer.slice(nlIdx + 1);
        processLine(line);
        nlIdx = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      processLine(buffer);
    }
  } finally {
    combinedSignal.removeEventListener("abort", abortStream);
  }

  const toolCalls: AiToolCall[] = [...toolCallsByIndex.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, entry]) => ({
      id: entry.id,
      type: "function" as const,
      function: {
        name: entry.name,
        arguments: entry.arguments || "{}",
      },
    }));

  return {
    content,
    reasoningContent: reasoningContent || null,
    toolCalls,
    finishReason,
    usage,
  };
}
