"use client";

import { CalendarPlus, Check } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import {
  AccountSwatch,
  Money,
  SectionHeader,
  formatMoneyText,
} from "@/components/finance";
import { Card } from "@/components/ui/card";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";

import {
  ALERT_TINT,
  CycleScale,
  CycleTrack,
  getCycleLane,
  getDueAlert,
} from "./card-cycle-bar";
import { getWindowDays } from "./card-cycle-layout";

export type CardTimelineItem = {
  id: number;
  name: string;
  color: string | null;
  accountNumber: string | null;
  currency: string;
  debt: number;
  cashPayment: number | null;
  creditLimit: number | null;
  interestRate: number | null;
  cycleDays: number;
  estimatedInterest: number | null;
  estimatedMinPayment: number;
  minPaymentCovered: boolean;
  installmentsMonthly?: number;
  nextCutoffDate: string | null;
  cutoffInDays: number | null;
  nextDueDate: string | null;
  dueInDays: number | null;
};

type Metric = "min" | "cash" | "interest";

const METRICS: Metric[] = ["min", "cash", "interest"];

/** Date tile · content. The footer reuses it so the scale lines up with the tracks. */
const ROW_GRID =
  "grid grid-cols-[36px_minmax(0,1fr)] gap-x-2.5 px-3 @md:grid-cols-[40px_minmax(0,1fr)] @md:gap-x-3 @md:px-4";

function formatDate(
  iso: string,
  locale: string,
  options: Intl.DateTimeFormatOptions,
): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" })
    .format(new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)))
    .replace(/\.$/, "");
}

const sum = (values: number[]) => values.reduce((total, v) => total + v, 0);

/** Next payment first, then debt without a date, then paid-off cards. */
function getPaymentRank(card: CardTimelineItem): number {
  if (card.debt <= 0) return Number.MAX_SAFE_INTEGER;
  return card.dueInDays ?? Number.MAX_SAFE_INTEGER - 1;
}

function DateTile({ card }: { card: CardTimelineItem }) {
  const locale = useLocale();
  const alert = getDueAlert(card);
  const paidOff = card.debt <= 0;

  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid h-10 w-full place-content-center justify-items-center rounded-[10px] leading-none",
        alert ? ALERT_TINT[alert] : "bg-muted dark:bg-secondary",
      )}
    >
      {paidOff ? (
        <Check className="size-4 text-positive" />
      ) : card.nextDueDate == null ? (
        <CalendarPlus className="size-4 text-muted-foreground" />
      ) : (
        <>
          <span className="num text-[15px] font-semibold">
            {formatDate(card.nextDueDate, locale, { day: "numeric" })}
          </span>
          <span
            className={cn(
              "mt-[3px] text-[10px] font-medium",
              alert ? "opacity-80" : "text-muted-foreground",
            )}
          >
            {formatDate(card.nextDueDate, locale, { weekday: "short" })}
          </span>
        </>
      )}
    </span>
  );
}

export function CardCyclesTimeline({
  cards,
  primaryCurrency,
}: {
  cards: CardTimelineItem[];
  primaryCurrency: string;
}) {
  const locale = useLocale();
  const t = useTranslations("HomeV2.cardTimeline");
  const [metric, setMetric] = useState<Metric>("min");

  if (cards.length === 0) return null;

  const metricLabels: Record<Metric, string> = {
    min: t("metricMin"),
    cash: t("metricCash"),
    interest: t("metricInterest"),
  };

  const sorted = [...cards].sort(
    (a, b) => getPaymentRank(a) - getPaymentRank(b) || b.debt - a.debt,
  );

  // One scale for every row, so matching dates line up vertically.
  const windowDays = getWindowDays(
    sorted.flatMap((c) => [c.cutoffInDays, c.debt > 0 ? c.dueInDays : null]),
  );
  const hasLanes = sorted.some((c) => getCycleLane(c, windowDays) != null);

  // Totals never mix currencies.
  const totalCards = sorted.filter((c) => c.currency === primaryCurrency);

  const getSummary = (): { total: number | null; caption: string } => {
    if (metric === "cash") {
      const missing = totalCards.some(
        (c) => c.cashPayment == null && c.debt > 0,
      );
      return {
        total: sum(totalCards.map((c) => c.cashPayment ?? c.debt)),
        caption: missing ? t("cashCaptionMixed") : t("cashCaption"),
      };
    }
    if (metric === "interest") {
      const known = totalCards.flatMap((c) => c.estimatedInterest ?? []);
      return known.length > 0
        ? { total: sum(known), caption: t("interestCaption") }
        : { total: null, caption: t("noApr") };
    }
    return {
      total: sum(totalCards.map((c) => c.estimatedMinPayment)),
      caption: t("minCaption", {
        count: totalCards.filter((c) => c.estimatedMinPayment > 0).length,
      }),
    };
  };

  const getAmount = (
    card: CardTimelineItem,
  ): { value: ReactNode; detail?: string; title?: string } => {
    const amount = (value: number, approx: boolean) => (
      <Money
        value={value}
        currency={card.currency}
        approx={approx && value > 0}
        dimCents="small"
      />
    );
    const status = (label: string) => (
      <span className="text-[13px] text-positive">{label}</span>
    );

    if (card.debt <= 0) return { value: status(t("paidOff")) };
    if (metric === "cash") {
      const installments = card.installmentsMonthly ?? 0;
      return {
        value: amount(card.cashPayment ?? card.debt, false),
        detail:
          card.cashPayment == null
            ? t("balanceLabel")
            : installments > 0
              ? t("installmentsInline", {
                  amount: formatMoneyText(locale, installments, card.currency),
                })
              : undefined,
      };
    }
    if (metric === "interest") {
      return card.estimatedInterest == null
        ? { value: <span className="text-muted-foreground">—</span> }
        : {
            value: amount(card.estimatedInterest, true),
            title: t("interestTooltip", { days: String(card.cycleDays) }),
          };
    }
    if (card.minPaymentCovered) return { value: status(t("covered")) };
    return {
      value: amount(card.estimatedMinPayment, true),
      title: t("minPaymentTooltip"),
    };
  };

  const summary = getSummary();

  return (
    <section className="flex flex-col gap-2.5">
      <SectionHeader
        title={t("title")}
        action={{ label: t("manage"), href: "/accounts" }}
      />

      <Card variant="plain" className="@container overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-b px-3 py-3 @md:px-4">
          <div aria-live="polite" className="min-w-0">
            <p className="text-[24px] leading-tight font-bold tracking-[-0.025em]">
              {summary.total == null ? (
                "—"
              ) : (
                <Money
                  value={summary.total}
                  currency={primaryCurrency}
                  approx={metric !== "cash" && summary.total > 0}
                  dimCents="small"
                />
              )}
            </p>
            <p className="text-[12px] text-muted-foreground">
              {summary.caption}
            </p>
          </div>

          <ToggleGroup
            variant="segmented"
            value={[metric]}
            onValueChange={(value: string[]) => {
              const next = METRICS.find((m) => m === value[0]);
              if (next) setMetric(next);
            }}
            aria-label={t("metricLabel")}
            className="h-10 @md:w-auto"
          >
            {METRICS.map((m) => (
              <ToggleGroupItem
                key={m}
                value={m}
                className="text-[13px] dark:aria-pressed:bg-foreground/12 dark:aria-pressed:hover:bg-foreground/12"
              >
                {metricLabels[m]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>

        <ul className="divide-y divide-border/60">
          {sorted.map((card) => {
            const lane = getCycleLane(card, windowDays);
            const amount = getAmount(card);
            const rate =
              card.interestRate != null ? String(card.interestRate) : null;
            const showRate = metric === "interest";
            // No room on the track: the cutoff count moves next to the name.
            const looseCutoff =
              lane?.layout.cutoff === "bare" ? lane.cutoff : null;
            const dueText =
              card.debt > 0 && card.nextDueDate != null
                ? `${t("payment")} ${formatDate(card.nextDueDate, locale, { day: "numeric", month: "long" })}`
                : null;
            const cutoffText =
              card.nextCutoffDate != null
                ? `${t("cutoff")} ${formatDate(card.nextCutoffDate, locale, { day: "numeric", month: "long" })}`
                : null;

            return (
              <li key={card.id}>
                <Link
                  href={`/accounts/${card.id}`}
                  className={cn(
                    ROW_GRID,
                    "items-center py-2 transition-colors hover:bg-accent/50 focus-visible:-outline-offset-2",
                  )}
                >
                  <DateTile card={card} />

                  <span className="flex min-w-0 flex-col gap-1.5">
                    <span className="flex items-center gap-1.5 @md:gap-2">
                      <AccountSwatch
                        type="CREDIT_CARD"
                        color={card.color}
                        size="sm"
                        className="@max-md:h-4 @max-md:w-[25px]"
                      />
                      <span
                        title={card.name}
                        className="min-w-0 truncate text-[13px] leading-5 font-semibold tracking-[-0.01em] @md:text-[14px]"
                      >
                        {card.name}
                      </span>
                      {(showRate || looseCutoff != null) && (
                        <span className="num shrink-0 text-[11px] whitespace-nowrap text-muted-foreground @md:text-[12px]">
                          {showRate &&
                            (rate != null ? (
                              <span title={t("aprInline", { rate })}>
                                <span className="@md:hidden">{rate}%</span>
                                <span className="hidden @md:inline">
                                  {t("aprInline", { rate })}
                                </span>
                              </span>
                            ) : (
                              t("noApr")
                            ))}
                          {looseCutoff != null && (
                            <span aria-hidden="true">
                              {showRate && " · "}
                              {`${t("cutoff")} `}
                              {looseCutoff <= 0 ? t("today") : `${looseCutoff}d`}
                            </span>
                          )}
                        </span>
                      )}

                      {dueText && <span className="sr-only">{dueText}.</span>}
                      {cutoffText && (
                        <span className="sr-only">{cutoffText}.</span>
                      )}

                      <span
                        title={amount.title}
                        className="num ml-auto shrink-0 text-right text-[13px] leading-5 font-semibold @md:text-[15px]"
                      >
                        <span className="sr-only">{metricLabels[metric]} </span>
                        {amount.value}
                        {amount.detail && (
                          <span className="block text-[11px] leading-none font-normal text-muted-foreground">
                            {amount.detail}
                          </span>
                        )}
                      </span>
                    </span>

                    {lane ? (
                      <CycleTrack
                        lane={lane}
                        color={card.color}
                        windowDays={windowDays}
                        cutoffTitle={cutoffText ?? undefined}
                      />
                    ) : (
                      <span className="flex h-[18px] items-center justify-between gap-2 text-[12px] text-muted-foreground">
                        <span className="truncate">{t("noDates")}</span>
                        <span className="shrink-0 font-medium text-primary-text">
                          {t("configure")}
                        </span>
                      </span>
                    )}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>

        {hasLanes && (
          <div className={cn(ROW_GRID, "border-t border-border/60 py-2")}>
            <div className="col-start-2">
              <CycleScale windowDays={windowDays} />
            </div>
          </div>
        )}
      </Card>
    </section>
  );
}
