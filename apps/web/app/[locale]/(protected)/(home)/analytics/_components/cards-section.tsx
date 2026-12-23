"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CreditCard } from "lucide-react";
import { payoffPlan, totalMinimum } from "@app/api/planning";

import { StateBlock, formatMoneyText } from "@/components/finance";
import { Slider } from "@/components/ui/slider";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import { Panel } from "./chart-parts";
import type { Outlook } from "./outlook-section";

/** Lenders start to worry above this share of the limit. */
const HEALTHY_USE = 0.3;

export function CardsSection({ data }: { data: Outlook }) {
  const locale = useLocale();
  const t = useTranslations("Analytics.cards");
  const money = (v: number) =>
    formatMoneyText(locale, Math.round(v), data.currency, { trimZeroCents: true });
  const [chosen, setChosen] = useState<number | null>(null);

  const cards = [...data.cards].sort(
    (a, b) => Number(b.debt > 0) - Number(a.debt > 0) || (b.rate ?? 0) - (a.rate ?? 0),
  );
  if (cards.length === 0) {
    return <StateBlock kind="empty" icon={CreditCard} title={t("emptyTitle")} body={t("emptyBody")} />;
  }
  const debt = cards.reduce((s, c) => s + c.debt, 0);
  const withLimit = cards.filter((c) => c.limit != null && c.limit > 0);
  const limit = withLimit.reduce((s, c) => s + c.limit!, 0);
  const use = limit > 0 ? withLimit.reduce((s, c) => s + c.debt, 0) / limit : null;

  const input = cards
    .filter((c) => c.debt > 0)
    .map((c) => ({ id: c.id, debt: c.debt, rate: c.rate ?? 0 }));
  const min = Math.ceil(totalMinimum(input));
  const max = Math.max(min + 10, Math.ceil(debt / 10) * 10);
  const monthly = Math.min(max, Math.max(min, chosen ?? Math.ceil((min * 1.5) / 10) * 10));
  const plan = payoffPlan(input, monthly);
  const minimums = payoffPlan(input, null);
  const duration = (months: number) => {
    const years = Math.floor(months / 12);
    const rest = months % 12;
    return [
      years > 0 ? t("years", { count: years }) : null,
      rest > 0 || years === 0 ? t("months", { count: rest }) : null,
    ]
      .filter(Boolean)
      .join(" ");
  };
  const nameOf = (id: number) => cards.find((c) => c.id === id)?.name ?? "";

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Panel
        question={t("useQuestion")}
        answer={
          use == null
            ? t("noLimit", { debt: money(debt) })
            : t("useAnswer", { pct: String(Math.round(use * 100)), debt: money(debt), limit: money(limit) })
        }
      >
        <ol className="flex flex-col gap-5">
          {cards.map((c, i) => {
            const share = c.limit ? c.debt / c.limit : null;
            const interest = (c.debt * (c.rate ?? 0)) / 1200;
            return (
              <li key={c.id}>
                <Link href={`/accounts/${c.id}`} className="block rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <span className="flex items-baseline justify-between gap-3 text-[14px]">
                    <span className="truncate font-medium">
                      {c.name}
                      {i === 0 && c.debt > 0 && cards.length > 1 && (
                        <span className="ml-2 rounded-full bg-primary/12 px-2 py-0.5 text-[11px] font-medium text-primary-text">
                          {t("first")}
                        </span>
                      )}
                    </span>
                    <span className="num font-semibold">{money(c.debt)}</span>
                  </span>
                  <span className="relative mt-2 block h-2 rounded-full bg-muted">
                    <span
                      className={cn(
                        "block h-full rounded-full",
                        share == null || share <= HEALTHY_USE
                          ? "bg-primary"
                          : share < 0.75
                            ? "bg-warning"
                            : "bg-destructive",
                      )}
                      style={{ width: `${Math.min(1, share ?? 0) * 100}%` }}
                    />
                    <span
                      aria-hidden
                      className="absolute -inset-y-1 w-0.5 rounded-full bg-foreground"
                      style={{ left: `${HEALTHY_USE * 100}%` }}
                    />
                  </span>
                  <span className="mt-1.5 flex justify-between gap-3 text-[12px] text-muted-foreground">
                    <span>
                      {share == null
                        ? t("limitMissing")
                        : t("ofLimit", { pct: String(Math.round(share * 100)), limit: money(c.limit!) })}
                    </span>
                    <span>
                      {c.rate == null
                        ? t("rateMissing")
                        : t("rate", { rate: String(c.rate), interest: money(interest) })}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>
        <p className="text-[12px] text-muted-foreground">{t("mark")}</p>
      </Panel>

      {input.length > 0 && (
        <Panel
          question={t("planQuestion")}
          answer={
            plan
              ? t("planAnswer", { monthly: money(monthly), time: duration(plan.months) })
              : t("planNever", { monthly: money(monthly) })
          }
        >
          <div className="flex flex-col gap-3">
            <div className="flex items-baseline justify-between">
              <span className="text-[13px] text-muted-foreground">{t("monthly")}</span>
              <span className="text-[24px] font-semibold tracking-[-0.03em]">{money(monthly)}</span>
            </div>
            <Slider
              aria-label={t("monthly")}
              value={[monthly]}
              min={min}
              max={max}
              step={5}
              onValueChange={(v) => setChosen(Array.isArray(v) ? v[0]! : (v as number))}
              className="py-3"
            />
            <div className="flex justify-between text-[12px] text-muted-foreground">
              <span>{t("minimum", { amount: money(min) })}</span>
              <span>{money(max)}</span>
            </div>
          </div>
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b text-[12px] text-muted-foreground">
                <th className="py-1.5 text-left font-medium" />
                <th className="py-1.5 text-right font-medium">{t("time")}</th>
                <th className="py-1.5 text-right font-medium">{t("interest")}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              <tr>
                <td className="py-2">{t("onlyMinimums")}</td>
                <td className="num py-2 text-right">{minimums ? duration(minimums.months) : t("never")}</td>
                <td className="num py-2 text-right">{minimums ? money(minimums.interest) : "—"}</td>
              </tr>
              {plan && (
                <tr className="font-medium">
                  <td className="py-2">{t("withPlan", { monthly: money(monthly) })}</td>
                  <td className="num py-2 text-right">{duration(plan.months)}</td>
                  <td className="num py-2 text-right">{money(plan.interest)}</td>
                </tr>
              )}
            </tbody>
          </table>
          {plan && minimums && minimums.interest - plan.interest >= 1 && (
            <p className="text-[14px] font-medium text-positive">
              {t("saves", { amount: money(minimums.interest - plan.interest) })}
            </p>
          )}
          {plan && plan.order.length > 1 && (
            <div>
              <p className="mb-1.5 text-[13px] font-medium">{t("order")}</p>
              <ol className="flex flex-col gap-1 text-[13px]">
                {plan.order.map((o, i) => (
                  <li key={o.id} className="flex justify-between gap-3">
                    <span className="truncate">
                      {i + 1}. {nameOf(o.id)}
                    </span>
                    <span className="text-muted-foreground">{t("paidIn", { time: duration(o.month) })}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
          <p className="text-[12px] leading-[18px] text-muted-foreground">
            {t("how")}
            {input.length > 0 && cards.some((c) => c.debt > 0 && c.rate == null) ? ` ${t("howMissing")}` : ""}
          </p>
        </Panel>
      )}
    </div>
  );
}
