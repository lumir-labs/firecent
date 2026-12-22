"use client";

import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { ArrowLeft, CircleAlert, Plus, RotateCcw, Trash2, Upload } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";

import { trpc } from "@app/api/client";
import { AI_ASSISTANT_NAME } from "@app/lib";
import type {
  AssistantTraceStep,
  AssistantUiBlock,
  StoredAttachmentMeta,
} from "@app/api/assistant-types";
import { StateBlock } from "@/components/finance";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { TransactionDetailSheet } from "../../transactions/_components/transaction-detail-sheet";
import { AgentTraceInline } from "./agent-trace-inline";
import { AssistantComposer, AttachmentIcon, useAttachments } from "./assistant-composer";
import { AssistantHome } from "./assistant-home";
import { AssistantMarkdown } from "./assistant-markdown";
import { AssistantUiBlocks } from "./assistant-ui-blocks";
import { StatementReviewSheet } from "./statement-review-sheet";
import { useAssistantChat, type AssistantMode } from "./use-assistant-chat";
import { useAssistantModel } from "./use-assistant-model";

/** The open chat lives in the URL: reload, back and shared history just work. */
function setThreadInUrl(id: string | null, how: "push" | "replace") {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set("thread", id);
  else url.searchParams.delete("thread");
  window.history[how === "push" ? "pushState" : "replaceState"](null, "", url);
}

function UserBubble({
  content,
  attachments,
}: {
  content: string;
  attachments: StoredAttachmentMeta[];
}) {
  return (
    <div className="ml-auto flex max-w-[85%] flex-col items-end gap-1.5">
      {attachments.map((a, i) => (
        <span
          key={i}
          className="inline-flex max-w-full items-center gap-2 rounded-xl border bg-card px-3 py-2 text-[13px] font-medium"
        >
          <AttachmentIcon kind={a.kind} />
          <span className="truncate">{a.name}</span>
        </span>
      ))}
      {content && (
        <p className="rounded-3xl rounded-br-lg bg-primary/12 px-4 py-2.5 text-[15px] leading-relaxed wrap-anywhere whitespace-pre-wrap">
          {content}
        </p>
      )}
    </div>
  );
}

export function AssistantView() {
  const t = useTranslations("Assistant");
  const locale = useLocale() === "en" ? "en" : "es";
  const utils = trpc.useUtils();
  const threadId = useSearchParams().get("thread");

  const [text, setText] = useState("");
  const [mode, setMode] = useState<AssistantMode>("ask");
  const [model, setModel] = useAssistantModel();
  const attachments = useAttachments();
  const [dragging, setDragging] = useState(false);
  const [openRecordId, setOpenRecordId] = useState<number | null>(null);
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);

  const onThreadCreated = useCallback((id: string) => setThreadInUrl(id, "push"), []);
  const { live, threadQuery, send, retry, stop } = useAssistantChat({
    activeThreadId: threadId,
    locale,
    onThreadCreated,
  });
  const thread = threadId ? threadQuery.data : undefined;
  const running = live !== null;

  /* ── Mutations ─────────────────────────────────────────────────────── */

  const refreshThread = () =>
    Promise.all([
      utils.assistant.getThread.invalidate(),
      utils.assistant.listThreads.invalidate(),
    ]);
  const onError = (err: { message: string }) => toast.error(err.message);
  const selectAccount = trpc.assistant.selectProposalAccount.useMutation({
    onSuccess: refreshThread,
    onError,
  });
  const reconcile = trpc.assistant.reconcileProposal.useMutation({
    onSuccess: async () => {
      await refreshThread();
      toast.success(t("blocks.refreshedToast"));
    },
    onError,
  });
  const dismiss = trpc.assistant.dismissProposal.useMutation({
    onSuccess: async () => {
      await refreshThread();
      toast.success(t("blocks.dismissedToast"));
    },
    onError,
  });
  const undo = trpc.assistant.undoProposal.useMutation({
    onSuccess: async (res) => {
      await Promise.all([
        refreshThread(),
        utils.accounts.invalidate(),
        utils.records.invalidate(),
        utils.dashboard.invalidate(),
      ]);
      toast.success(t("blocks.undoneToast", { count: String(res.revertedCount) }));
    },
    onError,
  });
  const removeThread = trpc.assistant.deleteThread.useMutation({
    onSuccess: async (_, vars) => {
      setDeleteId(null);
      if (vars.threadId === threadId) setThreadInUrl(null, "replace");
      await utils.assistant.listThreads.invalidate();
      toast.success(t("threadDeleted"));
    },
    onError,
  });

  /* ── Messages ──────────────────────────────────────────────────────── */

  const saved = thread?.messages ?? [];
  // The server stores both sides while the live turn is still on screen.
  const messages = live?.messageId
    ? saved.filter((m) => m.id !== live.messageId)
    : saved;
  const last = messages.at(-1);
  const liveUser =
    live?.user && !(last?.role === "USER" && last.content === live.user.content.trim())
      ? live.user
      : null;
  const inThread = threadId !== null || live !== null;

  const lastUser = messages.findLast((m) => m.role === "USER");
  const failed =
    !live &&
    !thread?.isRunning &&
    last !== undefined &&
    (last.role === "USER" || last.tokenUsage?.outcome !== undefined);
  const wasStopped = last?.tokenUsage?.outcome === "cancelled";
  // Files are not stored and saved records must not repeat: no retry then.
  const canRetry =
    failed &&
    lastUser !== undefined &&
    lastUser.attachments.length === 0 &&
    !last.uiBlocks.some((b) => b.type === "record_saved");

  /* ── Scrolling: follow the answer while the user is at the end ─────── */

  const endRef = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useEffect(() => {
    const el = endRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        atEnd.current = entry?.isIntersecting ?? false;
      },
      { rootMargin: "0px 0px 120px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [inThread]);
  const loadedId = thread?.id;
  useEffect(() => {
    if (!loadedId) return;
    atEnd.current = true;
    endRef.current?.scrollIntoView({ block: "end" });
  }, [loadedId]);
  useEffect(() => {
    if (atEnd.current) endRef.current?.scrollIntoView({ block: "end" });
  }, [live?.content, live?.steps, live?.uiBlocks, messages.length]);

  /* ── Actions ───────────────────────────────────────────────────────── */

  const submit = (message: string, withFiles: boolean) => {
    if (running) return;
    const files = withFiles ? attachments.files : [];
    if (!message.trim() && files.length === 0) return;
    atEnd.current = true;
    void send({
      message: message.trim(),
      attachments: files,
      model,
      mode: threadId ? "ask" : mode,
    });
    if (withFiles) {
      setText("");
      attachments.clear();
    }
  };
  const openThread = (id: string | null) => {
    setText("");
    attachments.clear();
    setThreadInUrl(id, "push");
  };
  const pickFile = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.onchange = () => {
      if (input.files) void attachments.add(input.files);
    };
    input.click();
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length > 0) void attachments.add(e.dataTransfer.files);
  };

  const blocksFor = (blocks: AssistantUiBlock[]) => (
    <AssistantUiBlocks
      blocks={blocks}
      proposalStates={thread?.proposalStates ?? {}}
      selectingProposalId={
        selectAccount.isPending ? selectAccount.variables.proposalId : null
      }
      undoingProposalId={undo.isPending ? undo.variables.proposalId : null}
      refreshingProposalId={reconcile.isPending ? reconcile.variables.proposalId : null}
      onSelectAccount={(proposalId, accountId) =>
        selectAccount.mutate({ proposalId, accountId, locale })
      }
      onOpenProposal={setReviewId}
      onRefreshProposal={(proposalId) => reconcile.mutate({ proposalId, locale })}
      onDismissProposal={(proposalId) => dismiss.mutate({ proposalId })}
      onUndoProposal={(proposalId) => undo.mutate({ proposalId })}
      onTriggerUpload={pickFile}
      onSendPrompt={(prompt) => submit(prompt, false)}
      onOpenRecord={setOpenRecordId}
    />
  );

  const answer = (m: {
    content: string;
    uiBlocks: AssistantUiBlock[];
    steps: AssistantTraceStep[];
    streaming: boolean;
    model?: string;
  }) => (
    <div className="flex flex-col gap-3">
      <AgentTraceInline steps={m.steps} isStreaming={m.streaming} />
      {m.content && (
        <AssistantMarkdown
          text={m.content}
          className={cn(m.streaming && "assistant-caret")}
        />
      )}
      {blocksFor(m.uiBlocks)}
      {m.model && <p className="text-[12px] text-muted-foreground">{m.model}</p>}
    </div>
  );

  const composer = (
    <AssistantComposer
      value={text}
      onChange={setText}
      onSubmit={() => submit(text, true)}
      onStop={stop}
      running={running}
      attachments={attachments}
      placeholder={
        inThread
          ? t("composerPlaceholder", { aiName: AI_ASSISTANT_NAME })
          : t(`placeholders.${mode}`)
      }
      locale={locale}
      model={model}
      onModelChange={setModel}
    />
  );

  return (
    <div
      className={cn(
        "relative mx-auto flex w-full max-w-[720px] flex-col",
        // Takes back part of the page's bottom padding, so that in a short chat
        // the composer rests right above the tab bar.
        inThread && "-mb-12 min-h-[calc(100dvh-7.5rem)] lg:min-h-dvh",
      )}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-background/85">
          <div className="flex flex-col items-center gap-2 text-center">
            <Upload className="size-9 text-primary-text" aria-hidden />
            <p className="text-[17px] font-semibold">{t("dropOverlayTitle")}</p>
            <p className="text-[14px] text-muted-foreground">{t("dropOverlaySubtitle")}</p>
          </div>
        </div>
      )}

      {!inThread ? (
        <AssistantHome
          mode={mode}
          onModeChange={setMode}
          onPrompt={(prompt) => submit(prompt, false)}
          onOpenThread={openThread}
          onDeleteThread={setDeleteId}
          composer={composer}
        />
      ) : (
        <>
          <header className="sticky top-0 z-20 flex h-14 items-center gap-1 border-b bg-background/95 px-2 backdrop-blur">
            <Button
              type="button"
              variant="ghost"
              size="icon-touch"
              aria-label={t("backToChats")}
              onClick={() => openThread(null)}
            >
              <ArrowLeft className="size-5" aria-hidden />
            </Button>
            <h1 className="min-w-0 flex-1 truncate text-[15px] font-semibold">
              {thread?.title ?? live?.user?.content ?? AI_ASSISTANT_NAME}
            </h1>
            <Button
              type="button"
              variant="ghost"
              size="icon-touch"
              aria-label={t("newChat")}
              onClick={() => openThread(null)}
            >
              <Plus className="size-5" aria-hidden />
            </Button>
            {threadId && (
              <Button
                type="button"
                variant="ghost"
                size="icon-touch"
                aria-label={t("deleteThread")}
                onClick={() => setDeleteId(threadId)}
              >
                <Trash2 className="size-[18px]" aria-hidden />
              </Button>
            )}
          </header>

          <div className="flex flex-1 flex-col gap-6 px-4 pt-5 pb-4 lg:px-2">
            {threadQuery.isError && !live ? (
              <StateBlock
                kind="error"
                title={t("notFoundTitle")}
                body={t("notFoundBody")}
                action={{ label: t("backToChats"), onClick: () => openThread(null) }}
              />
            ) : threadId && !thread && !live ? (
              <div className="space-y-4">
                <Skeleton className="ml-auto h-11 w-3/5 rounded-3xl" />
                <Skeleton className="h-28 w-full rounded-2xl" />
              </div>
            ) : null}

            {messages.map((m) =>
              m.role === "USER" ? (
                <UserBubble key={m.id} content={m.content} attachments={m.attachments} />
              ) : (
                <div key={m.id}>
                  {answer({
                    content: m.content,
                    uiBlocks: m.uiBlocks,
                    steps: m.tokenUsage?.steps ?? [],
                    streaming: false,
                    model: m.tokenUsage?.model,
                  })}
                </div>
              ),
            )}
            {liveUser && <UserBubble {...liveUser} />}
            {live &&
              answer({
                content: live.content,
                uiBlocks: live.uiBlocks,
                steps: live.steps,
                streaming: live.messageId === null,
              })}
            {failed && (
              <div className="flex items-center gap-3 text-[14px] text-muted-foreground">
                <CircleAlert className="size-4 shrink-0" aria-hidden />
                <span className="min-w-0">
                  {wasStopped
                    ? t("stopped")
                    : lastUser && lastUser.attachments.length > 0
                      ? t("noAnswerFile")
                      : t("noAnswer")}
                </span>
                {canRetry && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      atEnd.current = true;
                      retry(model);
                    }}
                  >
                    <RotateCcw className="size-3.5" aria-hidden />
                    {t("retry")}
                  </Button>
                )}
              </div>
            )}
            {/* The margin keeps the end above the floating composer. */}
            <div ref={endRef} className="h-px scroll-mb-44" />
          </div>

          <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] z-20 bg-gradient-to-t from-background from-70% to-transparent px-4 pt-5 pb-2 lg:bottom-0 lg:px-0 lg:pb-3">
            {composer}
          </div>
        </>
      )}

      <TransactionDetailSheet
        recordId={openRecordId}
        onClose={() => setOpenRecordId(null)}
      />
      <StatementReviewSheet
        proposalId={reviewId}
        onClose={() => setReviewId(null)}
        onApplied={() => void refreshThread()}
        onRequestUploadPrevious={pickFile}
      />

      <AlertDialog
        open={deleteId !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("deleteBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("deleteCancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={removeThread.isPending}
              onClick={() => deleteId && removeThread.mutate({ threadId: deleteId })}
            >
              {t("deleteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
