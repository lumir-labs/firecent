"use client";

import { useTranslations } from "next-intl";
import type { CSSProperties } from "react";

import { resolveAccountFinish } from "@/components/finance";
import { cn } from "@/lib/utils";

import {
  CAP_PX,
  barWidth,
  dayPosition,
  getLaneLayout,
  type LaneLayout,
} from "./card-cycle-layout";
import type { CardTimelineItem } from "./card-cycles-timeline";

export type DueAlert = "urgent" | "soon" | null;

/** Due in 3 days or less is urgent, 4 to 7 is soon. A covered minimum never alerts. */
export function getDueAlert(card: CardTimelineItem): DueAlert {
  if (card.debt <= 0 || card.minPaymentCovered || card.dueInDays == null) {
    return null;
  }
  if (card.dueInDays <= 3) return "urgent";
  return card.dueInDays <= 7 ? "soon" : null;
}

/** Soft, opaque tint shared by the date tile and the day badge. */
export const ALERT_TINT: Record<"urgent" | "soon", string> = {
  urgent:
    "bg-[color-mix(in_srgb,var(--destructive)_12%,var(--card))] text-red-700 dark:bg-[color-mix(in_srgb,var(--destructive)_22%,var(--card))] dark:text-red-300",
  soon: "bg-[color-mix(in_srgb,var(--warning)_12%,var(--card))] text-amber-800 dark:bg-[color-mix(in_srgb,var(--warning)_20%,var(--card))] dark:text-amber-300",
};

const FALLBACK_FINISH = {
  barBackground: "linear-gradient(90deg, #475569 0%, #334155 45%, #1e293b 100%)",
  accent: "#64748b",
  ink: "#f8fafc",
};

export type CycleLane = {
  /** Days until payment; null without a date or without debt. */
  due: number | null;
  cutoff: number | null;
  alert: DueAlert;
  layout: LaneLayout;
};

/** Null when the card has nothing to draw. */
export function getCycleLane(
  card: CardTimelineItem,
  windowDays: number,
): CycleLane | null {
  const due = card.debt > 0 ? card.dueInDays : null;
  const cutoff = card.cutoffInDays;
  if (due == null && cutoff == null) return null;

  const alert = getDueAlert(card);
  return {
    due,
    cutoff,
    alert,
    layout: getLaneLayout({ due, cutoff, alert: alert != null, windowDays }),
  };
}

/** Week starts on the shared scale; every other week when the window is long. */
export function getWeekTicks(windowDays: number): number[] {
  const step = windowDays > 49 ? 14 : 7;
  return Array.from(
    { length: Math.floor(windowDays / step) + 1 },
    (_, i) => i * step,
  );
}

/** Day count with a quieter unit: the number is what gets read. */
function DayCount({ days }: { days: number }) {
  const t = useTranslations("HomeV2.cardTimeline");
  if (days <= 0) return <span className="capitalize">{t("today")}</span>;
  return (
    <span>
      {days}
      <span className="ml-px font-medium opacity-70">d</span>
    </span>
  );
}

/**
 * One card on the shared scale: the bar's length is the days left to pay and
 * the ring marks the next cutoff. Decorative for assistive tech; the row
 * carries both dates as text.
 */
export function CycleTrack({
  lane,
  color,
  windowDays,
  cutoffTitle,
}: {
  lane: CycleLane;
  color: string | null;
  windowDays: number;
  /** Full cutoff date, shown on hover. */
  cutoffTitle?: string;
}) {
  const { due, cutoff, alert, layout } = lane;
  const finish = resolveAccountFinish(color) ?? FALLBACK_FINISH;
  const outsideDay =
    layout.payment === "after-cutoff" ? Math.max(due ?? 0, cutoff ?? 0) : due;

  return (
    // Track, bar and cutoff pill share one center: 9px, 9px and 7px radii, 2px apart.
    <span
      aria-hidden="true"
      className="num relative block h-[18px] rounded-full bg-muted text-[11px] leading-none font-semibold dark:bg-secondary"
    >
      {getWeekTicks(windowDays)
        .slice(1)
        .map((day) => (
          <span
            key={day}
            className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-card"
            style={{ left: dayPosition(day, windowDays) }}
          />
        ))}

      {due != null && (
        <span
          className="absolute inset-y-0 left-0 flex items-center justify-end rounded-full pr-[9px] ring-inset dark:ring-1 dark:ring-white/20"
          style={{
            width: barWidth(due, windowDays),
            background: finish.barBackground,
            color: finish.ink,
          }}
        >
          {layout.payment === "inside" && <DayCount days={due} />}
        </span>
      )}

      {due != null && outsideDay != null && layout.payment !== "inside" && (
        <span
          className={cn(
            "absolute inset-y-0.5 flex items-center rounded-full px-[3px] whitespace-nowrap @md:ml-1 @md:px-1.5",
            alert ? ALERT_TINT[alert] : "text-foreground",
          )}
          style={{
            left: `calc(${dayPosition(outsideDay, windowDays)} + ${CAP_PX + 1}px)`,
          }}
        >
          <DayCount days={due} />
        </span>
      )}

      {cutoff != null && (
        <span
          title={cutoffTitle}
          className={cn(
            "absolute inset-y-0.5 flex items-center gap-[3px] rounded-full bg-card p-0.5 font-medium whitespace-nowrap text-muted-foreground",
            layout.cutoff === "right" && "-ml-[7px] pr-1.5",
            layout.cutoff === "bare" && "-ml-[7px]",
            layout.cutoff === "left" &&
              "ml-[7px] -translate-x-full flex-row-reverse pl-1.5",
          )}
          style={{ left: dayPosition(cutoff, windowDays) }}
        >
          <span
            className="size-2.5 shrink-0 rounded-full border-[2.5px] border-(--ring-color) dark:border-[color-mix(in_srgb,var(--ring-color)_58%,white)]"
            style={{ "--ring-color": finish.accent } as CSSProperties}
          />
          {layout.cutoff !== "bare" && <DayCount days={cutoff} />}
        </span>
      )}
    </span>
  );
}

/** Week labels and legend, aligned with the tracks above. */
export function CycleScale({ windowDays }: { windowDays: number }) {
  const t = useTranslations("HomeV2.cardTimeline");

  return (
    <div
      aria-hidden="true"
      className="num flex flex-col gap-1 text-[11px] leading-[14px] text-muted-foreground"
    >
      <div className="relative h-3.5">
        {getWeekTicks(windowDays).map((day) =>
          day === 0 ? (
            <span key={day} className="absolute left-0 capitalize">
              {t("today")}
            </span>
          ) : (
            <span
              key={day}
              className="absolute -translate-x-1/2 whitespace-nowrap"
              style={{ left: dayPosition(day, windowDays) }}
            >
              {t("weeksShort", { count: String(day / 7) })}
            </span>
          ),
        )}
      </div>
      <div className="flex gap-4">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-3.5 rounded-full bg-muted-foreground" />
          {t("payment")}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-full border-2 border-muted-foreground" />
          {t("cutoff")}
        </span>
      </div>
    </div>
  );
}
