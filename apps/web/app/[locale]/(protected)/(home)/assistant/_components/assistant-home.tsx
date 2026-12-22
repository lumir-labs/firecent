"use client";

import {
  ArrowLeftRight,
  ChevronRight,
  FileUp,
  MessageCircle,
  MessagesSquare,
  PenLine,
  Search,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { trpc } from "@app/api/client";
import { AI_ASSISTANT_NAME } from "@app/lib";
import { BlazeIcon } from "@/components/finance";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { AssistantMode } from "./use-assistant-chat";

const MODES: { value: AssistantMode; icon: LucideIcon }[] = [
  { value: "ask", icon: MessageCircle },
  { value: "search", icon: Search },
  { value: "record", icon: PenLine },
  { value: "import", icon: FileUp },
];

const chip =
  "inline-flex min-h-10 items-center rounded-full border bg-card px-3.5 text-left text-[13px] font-medium transition-colors hover:bg-accent";

export function AssistantHome({
  mode,
  onModeChange,
  onPrompt,
  onOpenThread,
  onDeleteThread,
  composer,
}: {
  mode: AssistantMode;
  onModeChange: (mode: AssistantMode) => void;
  onPrompt: (text: string) => void;
  onOpenThread: (id: string) => void;
  onDeleteThread: (id: string) => void;
  composer: ReactNode;
}) {
  const t = useTranslations("Assistant");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const me = trpc.me.useQuery(undefined, { staleTime: 60_000 });
  const list = trpc.assistant.listThreads.useQuery(undefined, {
    refetchInterval: (q) =>
      q.state.data?.threads.some((th) => th.isRunning) ? 4000 : false,
  });
  const user = me.data?.user as { name?: string | null } | undefined;
  const firstName = user?.name?.trim().split(/\s+/)[0];
  const threads = list.data?.threads ?? [];
  const unmatched = list.data?.unmatchedTransferCount ?? 0;

  return (
    <div className="flex flex-col gap-9 px-4 pt-4 pb-6 lg:px-0 lg:pt-14">
      <section>
        <BlazeIcon className="size-9" />
        <h1 className="mt-3 text-[26px] leading-tight font-semibold tracking-[-0.02em] text-balance lg:text-[32px]">
          {firstName ? t("greeting", { name: firstName }) : t("greetingNoName")}
        </h1>
        <p className="mt-1 text-[15px] text-muted-foreground">
          {t("tagline", { aiName: AI_ASSISTANT_NAME })}
        </p>

        <div
          role="radiogroup"
          aria-label={t("modes.label")}
          className="mt-6 mb-3 grid grid-cols-4 gap-1 rounded-2xl bg-muted p-1"
        >
          {MODES.map(({ value, icon: Icon }) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={mode === value}
              onClick={() => onModeChange(value)}
              className={cn(
                "flex h-10 min-w-0 items-center justify-center gap-1.5 rounded-xl px-1 text-[13px] font-medium transition-colors",
                mode === value
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="hidden size-4 shrink-0 sm:block" aria-hidden />
              <span className="truncate">{t(`modes.${value}`)}</span>
            </button>
          ))}
        </div>

        {composer}

        {mode === "import" ? (
          <p className="mt-3 px-1 text-[13px] text-muted-foreground">{t("importHint")}</p>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            {([1, 2, 3] as const).map((n) => {
              const text = t(`starters.${mode}${n}`);
              return (
                <button key={n} type="button" onClick={() => onPrompt(text)} className={chip}>
                  {text}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {unmatched > 0 && (
        <button
          type="button"
          onClick={() => onPrompt(t("prompts.unmatchedTransfers"))}
          className="flex w-full items-center gap-3 rounded-2xl border bg-card px-4 py-3 text-left transition-colors hover:bg-accent"
        >
          <ArrowLeftRight className="size-5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block text-[14px] font-medium">
              {t("unmatchedTitle", { count: unmatched })}
            </span>
            <span className="block text-[13px] text-muted-foreground">
              {t("unmatchedBody")}
            </span>
          </span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      )}

      <section>
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 className="text-[17px] font-semibold">{t("conversations")}</h2>
          <span className="text-[13px] text-muted-foreground">{t("privateChatNote")}</span>
        </div>
        {list.isPending ? (
          <div className="space-y-px overflow-hidden rounded-2xl border bg-card p-4">
            <Skeleton className="h-10 w-full" />
          </div>
        ) : threads.length === 0 ? (
          <div className="flex items-center gap-3 rounded-2xl border border-dashed px-4 py-5 text-[14px] text-muted-foreground">
            <MessagesSquare className="size-5 shrink-0" aria-hidden />
            {t("noThreadsYet")}
          </div>
        ) : (
          <ul className="divide-y overflow-hidden rounded-2xl border bg-card">
            {threads.map((th) => (
              <li key={th.id} className="flex items-center pr-2">
                <button
                  type="button"
                  onClick={() => onOpenThread(th.id)}
                  className="min-h-15 min-w-0 flex-1 px-4 py-2.5 text-left transition-colors hover:bg-accent/60"
                >
                  <span className="block truncate text-[14px] font-medium">{th.title}</span>
                  <span className="block text-[12px] text-muted-foreground">
                    {th.isRunning ? (
                      <span className="assistant-shimmer font-medium">{t("runningTag")}</span>
                    ) : (
                      <>
                        {th.activeProposal && (
                          <span className="text-assistant-accent">{t("pendingTag")} · </span>
                        )}
                        {format.relativeTime(new Date(th.updatedAt), now)}
                      </>
                    )}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={t("deleteThreadNamed", { title: th.title })}
                  onClick={() => onDeleteThread(th.id)}
                  className="grid size-10 shrink-0 place-items-center rounded-xl text-muted-foreground transition-colors hover:bg-accent hover:text-destructive"
                >
                  <Trash2 className="size-4" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
