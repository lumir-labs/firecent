"use client";

import type { ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { inferRouterOutputs } from "@trpc/server";
import {
  CircleAlert,
  CircleCheck,
  CreditCard,
  Repeat,
  TrendingDown,
  TrendingUp,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import type { AppRouter } from "@app/api";

import { formatMoneyText, localizeCategoryName } from "@/components/finance";
import { Card } from "@/components/ui/card";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import { monthPeriod, transactionsHref } from "./period";

type Today = inferRouterOutputs<AppRouter>["analytics"]["today"];
type Finding = Today["findings"][number];
type Level = "good" | "watch" | "bad";

const LEVEL: Record<Level, { icon: LucideIcon; text: string }> = {
  good: { icon: CircleCheck, text: "text-positive" },
  watch: { icon: TriangleAlert, text: "text-warning" },
  bad: { icon: CircleAlert, text: "text-destructive" },
};

function Vital({
  question,
  figure,
  level,
  body,
}: {
  question: string;
  figure: string;
  level: Level | null;
  body: ReactNode;
}) {
  const t = useTranslations("Analytics.today");
  const L = level && LEVEL[level];
  return (
    <Card variant="plain" className="gap-1.5 p-5">
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-[13px] text-muted-foreground">{question}</h3>
        {L && (
          <span className={cn("flex shrink-0 items-center gap-1 text-[12px] font-medium", L.text)}>
            <L.icon aria-hidden className="size-3.5" />
            {t(`level.${level!}`)}
          </span>
        )}
      </div>
      <p className="text-[28px] leading-9 font-semibold tracking-[-0.03em]">{figure}</p>
      <p className="text-[13px] leading-5 text-muted-foreground">{body}</p>
    </Card>
  );
}

export function TodaySection({ data, today }: { data: Today; today: string }) {
  const locale = useLocale();
  const t = useTranslations("Analytics.today");
  const money = (v: number) =>
    formatMoneyText(locale, Math.round(v), data.currency, { trimZeroCents: true });
  const { margin, cushion, debt } = data;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Vital
          question={t("margin.question")}
          figure={
            margin
              ? t(margin.kept >= 0 ? "margin.kept" : "margin.short", {
                  amount: money(Math.abs(margin.kept)),
                })
              : "—"
          }
          level={margin?.level ?? null}
          body={
            margin
              ? t("margin.body", {
                  months: data.months,
                  income: money(margin.income),
                  spending: money(margin.spending),
                })
              : t("needMonth")
          }
        />
        <Vital
          question={t("cushion.question")}
          figure={cushion ? t("cushion.days", { days: cushion.days }) : "—"}
          level={cushion?.level ?? null}
          body={
            cushion
              ? t("cushion.body", {
                  liquid: money(cushion.liquid),
                  spending: money(cushion.spending),
                })
              : t("needMonth")
          }
        />
        <Vital
          question={t("debt.question")}
          figure={t("debt.perMonth", { amount: money(debt.monthlyInterest) })}
          level={debt.missingRate && debt.monthlyInterest === 0 ? null : debt.level}
          body={
            debt.total === 0
              ? t("debt.none")
              : [
                  t("debt.body", { total: money(debt.total) }),
                  debt.paidPerMonth ? t("debt.paid", { amount: money(debt.paidPerMonth) }) : null,
                  debt.missingRate ? t("debt.missingRate") : null,
                ]
                  .filter(Boolean)
                  .join(" ")
          }
        />
      </div>

      {data.findings.length > 0 && (
        <Card variant="plain">
          <h3 className="px-5 pt-5 pb-2 text-[15px] font-semibold">{t("findings")}</h3>
          <ul className="divide-y">
            {data.findings.map((f, i) => (
              <li key={i}>
                <FindingRow finding={f} money={money} today={today} />
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function FindingRow({
  finding: f,
  money,
  today,
}: {
  finding: Finding;
  money: (v: number) => string;
  today: string;
}) {
  const locale = useLocale();
  const t = useTranslations("Analytics.today.finding");
  const [y, m] = today.split("-").map(Number) as [number, number];
  const month = monthPeriod(y, m - 1);

  let icon: LucideIcon;
  let tone = "text-muted-foreground";
  let title: string;
  let body: string;
  let href: string;
  switch (f.kind) {
    case "gap":
      icon = CircleAlert;
      tone = "text-destructive";
      title = t("gap.title", { gap: money(f.gap) });
      body = t("gap.body", {
        income: money(f.income),
        spent: money(f.spent),
        expected: money(f.expected),
      });
      href = "/budget";
      break;
    case "interest":
      icon = CreditCard;
      tone = "text-destructive";
      title = t("interest.title", { yearly: money(f.yearly) });
      body = t("interest.body", { card: f.card.name, rate: String(f.card.rate) });
      href = `/accounts/${f.card.id}`;
      break;
    case "habit":
      icon = Repeat;
      title = t("habit.title", { name: f.name, count: String(f.count) });
      body = t("habit.body", { spent: money(f.spent), yearly: money(f.yearly) });
      href = `/transactions?period=3m&q=${encodeURIComponent(f.name)}`;
      break;
    default: {
      const up = f.kind === "up";
      icon = up ? TrendingUp : TrendingDown;
      tone = up ? "text-warning" : "text-positive";
      title = t(up ? "up.title" : "down.title", {
        category: localizeCategoryName(f.category, locale),
        delta: money(Math.abs(f.now - f.usual)),
      });
      body = t("compare", { now: money(f.now), usual: money(f.usual) });
      if (f.driver) {
        body += ` ${t("driver", { name: localizeCategoryName(f.driver, locale) })}`;
      }
      href = transactionsHref(month, f.category.id);
    }
  }
  const Icon = icon;
  return (
    <Link href={href} className="flex gap-3 px-5 py-3.5 hover:bg-accent/60">
      <Icon aria-hidden className={cn("mt-0.5 size-[18px] shrink-0", tone)} />
      <span className="min-w-0">
        <span className="block text-[14px] font-medium">{title}</span>
        <span className="block text-[13px] leading-5 text-muted-foreground">{body}</span>
      </span>
    </Link>
  );
}
