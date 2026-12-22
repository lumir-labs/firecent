"use client";

import { useState } from "react";
import {
  ArrowLeftRight,
  CalendarDays,
  ChevronDown,
  CircleAlert,
  FileText,
  HandCoins,
  Image as ImageIcon,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Repeat,
  Search,
  Shapes,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";

import type {
  AssistantStepIcon,
  AssistantTraceStep,
} from "@app/api/assistant-types";
import { cn } from "@/lib/utils";

const ICONS: Record<AssistantStepIcon, LucideIcon> = {
  accounts: Wallet,
  categories: Shapes,
  search: Search,
  month: CalendarDays,
  debts: HandCoins,
  recurring: Repeat,
  transfer: ArrowLeftRight,
  create: Plus,
  edit: Pencil,
  document: FileText,
  image: ImageIcon,
};

function StepLine({ step }: { step: AssistantTraceStep }) {
  const running = step.status === "running";
  const Icon = running
    ? Loader2
    : step.status === "error"
      ? CircleAlert
      : step.kind === "fallback"
        ? RefreshCw
        : step.icon
          ? ICONS[step.icon]
          : Search;
  return (
    <li className="flex items-start gap-2.5 text-[13px] leading-5 text-muted-foreground">
      <Icon
        aria-hidden
        className={cn(
          "mt-0.5 size-4 shrink-0",
          running && "animate-spin text-assistant-accent",
          step.status === "error" && "text-warning",
        )}
      />
      <span className="min-w-0">
        <span className={cn(running && "assistant-shimmer font-medium")}>
          {step.label}
        </span>
        {step.detail && <span className="opacity-80"> · {step.detail}</span>}
      </span>
    </li>
  );
}

/** What the assistant is doing, line by line; folds into one line when done. */
export function AgentTraceInline({
  steps,
  isStreaming,
}: {
  steps: AssistantTraceStep[];
  isStreaming: boolean;
}) {
  const t = useTranslations("Assistant.trace");
  const [open, setOpen] = useState(false);
  // "Thinking" matters only while it happens.
  // What is still running goes last.
  const visible = steps
    .filter((s) => s.kind !== "thinking" || (isStreaming && s.status === "running"))
    // The starting context and a tool can read the same thing.
    .filter(
      (s, _, all) =>
        s.kind !== "context" || !all.some((o) => o !== s && o.label === s.label),
    )
    .sort((a, b) => Number(a.status === "running") - Number(b.status === "running"));

  if (isStreaming) {
    return (
      <ul className="space-y-1.5" aria-live="polite">
        {visible.length > 0 ? (
          visible.map((s) => <StepLine key={s.id} step={s} />)
        ) : (
          <li className="assistant-shimmer w-fit text-[13px] font-medium">
            {t("thinking")}
          </li>
        )}
      </ul>
    );
  }
  if (visible.length === 0) return null;

  const from = Math.min(...steps.map((s) => s.startedAt));
  const to = Math.max(...steps.map((s) => s.startedAt + (s.durationMs ?? 0)));
  const seconds = Math.max(1, Math.round((to - from) / 1000));
  const duration =
    seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="-ml-1.5 inline-flex h-8 items-center gap-1 rounded-lg px-1.5 text-[13px] text-muted-foreground transition-colors hover:text-foreground"
      >
        {t("thoughtFor", { duration })}
        <ChevronDown
          aria-hidden
          className={cn("size-3.5 transition-transform", open && "rotate-180")}
        />
      </button>
      {open && (
        <ul className="mt-1 mb-2 space-y-1.5">
          {visible.map((s) => (
            <StepLine key={s.id} step={s} />
          ))}
        </ul>
      )}
    </div>
  );
}
