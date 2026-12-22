"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { trpc } from "@app/api/client";
import type {
  AssistantTraceStep,
  AssistantUiBlock,
  PreparedAttachment,
  StoredAttachmentMeta,
} from "@app/api/assistant-types";

export type AssistantMode = "ask" | "search" | "record" | "import";

export type LiveTurn = {
  /** null until the server creates the thread of a new chat. */
  threadId: string | null;
  /** The message just sent; null on a retry or when attaching to a run. */
  user: { content: string; attachments: StoredAttachmentMeta[] } | null;
  content: string;
  uiBlocks: AssistantUiBlock[];
  steps: AssistantTraceStep[];
  /** Id of the saved answer, once finished. */
  messageId: string | null;
};

type StreamEvent =
  | { type: "thread"; threadId: string }
  | { type: "trace_step"; step: AssistantTraceStep }
  | { type: "text_delta"; delta: string }
  | { type: "text_replace"; content: string }
  | { type: "ui_block"; block: AssistantUiBlock }
  | { type: "done"; threadId: string; messageId: string }
  | { type: "already_done"; threadId: string }
  | { type: "error"; message: string; cancelled?: boolean }
  | { type: "status" };

const MAX_RECONNECTS = 20;

const emptyTurn = (threadId: string | null): LiveTurn => ({
  threadId,
  user: null,
  content: "",
  uiBlocks: [],
  steps: [],
  messageId: null,
});

function applyEvent(turn: LiveTurn, evt: StreamEvent): LiveTurn {
  switch (evt.type) {
    case "thread":
      return { ...turn, threadId: evt.threadId };
    case "trace_step": {
      const known = turn.steps.some((s) => s.id === evt.step.id);
      return {
        ...turn,
        steps: known
          ? turn.steps.map((s) => (s.id === evt.step.id ? evt.step : s))
          : [...turn.steps, evt.step],
      };
    }
    case "text_delta":
      return { ...turn, content: turn.content + evt.delta };
    case "text_replace":
      return { ...turn, content: evt.content };
    case "ui_block":
      return { ...turn, uiBlocks: [...turn.uiBlocks, evt.block] };
    case "done":
      return { ...turn, messageId: evt.messageId };
    default:
      return turn;
  }
}

/** Reads one SSE response to its end. Returns true when the run finished. */
async function readStream(
  res: Response,
  onEvent: (evt: StreamEvent) => void,
): Promise<boolean> {
  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error || `HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split("\n");
    buffer = done ? "" : (lines.pop() ?? "");
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      let evt: StreamEvent;
      try {
        evt = JSON.parse(line.slice(5)) as StreamEvent;
      } catch {
        continue;
      }
      if (evt.type === "done" || evt.type === "already_done" || evt.type === "error") {
        finished = true;
      }
      onEvent(evt);
    }
    if (done) return finished;
  }
}

/**
 * The live turn of the assistant. The run lives on the server: leaving the
 * chat only drops the stream, and opening a running chat attaches to it.
 */
export function useAssistantChat({
  activeThreadId,
  locale,
  onThreadCreated,
}: {
  activeThreadId: string | null;
  locale: "es" | "en";
  onThreadCreated: (threadId: string) => void;
}) {
  const t = useTranslations("Assistant");
  const utils = trpc.useUtils();
  const [live, setLive] = useState<LiveTurn | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  const threadQuery = trpc.assistant.getThread.useQuery(
    { threadId: activeThreadId ?? "", locale },
    { enabled: Boolean(activeThreadId), staleTime: 0, retry: false },
  );
  const cancelRun = trpc.assistant.cancelRun.useMutation();

  const follow = useCallback(
    async (turn: LiveTurn, open: (signal: AbortSignal) => Promise<Response>) => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      const { signal } = controller;
      let threadId = turn.threadId;
      setLive(turn);

      const onEvent = (evt: StreamEvent) => {
        if (signal.aborted) return;
        if (evt.type === "thread") {
          if (!threadId) onThreadCreated(evt.threadId);
          threadId = evt.threadId;
          void utils.assistant.listThreads.invalidate();
        }
        if (evt.type === "error" && !evt.cancelled) toast.error(evt.message);
        setLive((prev) => prev && applyEvent(prev, evt));
      };

      try {
        let finished = false;
        try {
          finished = await readStream(await open(signal), onEvent);
        } catch (err) {
          // A dropped connection does not stop the run: attach to it below.
          if (signal.aborted || !threadId || !(err instanceof TypeError)) throw err;
        }
        for (let i = 0; !finished && threadId && i < MAX_RECONNECTS; i++) {
          await new Promise((r) => setTimeout(r, 1500));
          if (signal.aborted) return;
          try {
            const res = await fetch(
              `/api/assistant/stream?threadId=${encodeURIComponent(threadId)}`,
              { credentials: "include", signal },
            );
            // The server replays everything from the start.
            setLive((prev) => prev && { ...prev, content: "", uiBlocks: [], steps: [] });
            finished = await readStream(res, onEvent);
          } catch (err) {
            if (signal.aborted || i === MAX_RECONNECTS - 1) throw err;
          }
        }
      } catch (err) {
        if (!signal.aborted) {
          toast.error(
            err instanceof Error && !(err instanceof TypeError)
              ? err.message
              : t("sendError"),
          );
        }
      } finally {
        await Promise.all([
          utils.assistant.getThread.invalidate(),
          utils.assistant.listThreads.invalidate(),
          utils.records.invalidate(),
          utils.accounts.invalidate(),
          utils.dashboard.invalidate(),
        ]);
        if (controllerRef.current === controller) {
          controllerRef.current = null;
          setLive(null);
        }
      }
    },
    [onThreadCreated, t, utils],
  );

  // Opened a chat that is running on the server (another device, a reload).
  const runningThreadId = threadQuery.data?.isRunning ? threadQuery.data.id : null;
  const liveThreadId = live?.threadId ?? null;
  const isLive = live !== null;
  useEffect(() => {
    if (!runningThreadId || (isLive && liveThreadId === runningThreadId)) return;
    // Deferred so the effect itself does not set state synchronously.
    const timer = setTimeout(() => {
      void follow(emptyTurn(runningThreadId), (signal) =>
        fetch(`/api/assistant/stream?threadId=${encodeURIComponent(runningThreadId)}`, {
          credentials: "include",
          signal,
        }),
      );
    }, 0);
    return () => clearTimeout(timer);
  }, [follow, isLive, liveThreadId, runningThreadId]);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const post = useCallback(
    (turn: LiveTurn, body: Record<string, unknown>) =>
      follow(turn, (signal) =>
        fetch("/api/assistant/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          signal,
          body: JSON.stringify({
            ...body,
            threadId: turn.threadId,
            locale,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          }),
        }),
      ),
    [follow, locale],
  );

  const send = (opts: {
    message: string;
    attachments: PreparedAttachment[];
    model: string;
    mode: AssistantMode;
  }) =>
    post(
      {
        ...emptyTurn(activeThreadId),
        user: {
          content: opts.message,
          attachments: opts.attachments.map((a) => ({
            name: a.name,
            mimeType: a.mimeType,
            sizeBytes: a.sizeBytes,
            kind: a.kind,
            pageCount: a.pageCount,
            rowCount: a.rowCount,
          })),
        },
      },
      { ...opts },
    );

  const retry = (model: string) => {
    if (activeThreadId) void post(emptyTurn(activeThreadId), { retry: true, model });
  };

  // The server answers a stop with an "error" event, which ends the stream.
  const stop = () => {
    if (live?.threadId) cancelRun.mutate({ threadId: live.threadId });
  };

  return {
    /** Only the turn that belongs to the chat on screen. */
    live: live && live.threadId === activeThreadId ? live : null,
    threadQuery,
    send,
    retry,
    stop,
  };
}
