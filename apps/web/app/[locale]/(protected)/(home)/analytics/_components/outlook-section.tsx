"use client";

import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CartesianGrid, Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts";
import type { inferRouterOutputs } from "@trpc/server";
import { ArrowDownLeft, CreditCard, HandCoins, Repeat } from "lucide-react";
import type { AppRouter } from "@app/api";
import { projectBalance } from "@app/api/planning";

import { formatMoneyText } from "@/components/finance";
import { Card } from "@/components/ui/card";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import { Legend, Panel, Tip, axis, useCompact, type Key } from "./chart-parts";
import { formatDay } from "./period";

export type Outlook = inferRouterOutputs<AppRouter>["analytics"]["outlook"];

const ICON = { bill: Repeat, income: ArrowDownLeft, card: CreditCard, debt: HandCoins } as const;

/** Will the money last? Day by day, with what is already scheduled. */
export function OutlookSection({ data }: { data: Outlook }) {
  const locale = useLocale();
  const t = useTranslations("Analytics.outlook");
  const compact = useCompact(data.currency);
  const money = (v: number) =>
    formatMoneyText(locale, Math.round(v), data.currency, { trimZeroCents: true });
  const [cardMode, setCardMode] = useState<"minimum" | "full">("minimum");

  const amountOf = (i: Outlook["items"][number]) =>
    cardMode === "minimum" && i.minimum != null ? i.minimum : i.amount;
  // Late income is not money in hand: it is listed but not counted.
  const counted = data.items.filter((i) => !i.onCard && !(i.kind === "income" && i.overdue));
  const { points, lowest, firstShort } = useMemo(
    () =>
      projectBalance({
        today: data.today,
        days: data.days,
        start: data.liquid,
        dailySpend: data.dailySpend,
        events: counted.map((i) => ({ date: i.date, amount: amountOf(i) })),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- both derive from these
    [data, cardMode],
  );
  const out = counted.reduce((s, i) => s - Math.min(0, amountOf(i)), 0);
  const income = counted.reduce((s, i) => s + Math.max(0, i.amount), 0);
  const everyday = data.dailySpend * data.days;
  const hasCards = data.items.some((i) => i.kind === "card");
  const toCards =
    data.dailyOnCards * data.days +
    data.items.reduce((s, i) => s + (i.onCard ? Math.max(0, -i.amount) : 0), 0);
  const keys: Record<string, Key> = {
    balance: { label: t("balance"), color: "var(--primary)" },
  };
  const day = (d: string) => formatDay(d, locale);

  const stats = [
    { label: t("have"), value: money(data.liquid) },
    { label: t("scheduledIn"), value: money(income) },
    { label: t("scheduledOut"), value: money(out) },
    { label: t("everyday"), value: `~${money(everyday)}` },
  ];

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      <Panel
        className="lg:col-span-7"
        question={t("question")}
        answer={
          firstShort
            ? t("short", { date: day(firstShort.date), amount: money(Math.abs(lowest.balance)) })
            : t(hasCards && cardMode === "minimum" ? "enoughMinimum" : "enough", { date: day(lowest.date), amount: money(lowest.balance) })
        }
        table={{
          head: [t("date"), t("balance")],
          rows: points.map((p) => [day(p.date), money(p.balance)]),
        }}
      >
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 lg:grid-cols-4">
          {stats.map((s) => (
            <div key={s.label}>
              <dt className="text-[12px] text-muted-foreground">{s.label}</dt>
              <dd className="text-[20px] font-semibold tracking-[-0.02em]">{s.value}</dd>
            </div>
          ))}
        </dl>
        {hasCards && (
          <ToggleGroup
            variant="segmented"
            aria-label={t("cardMode")}
            value={[cardMode]}
            onValueChange={(v) => v[0] && setCardMode(v[0] as "minimum" | "full")}
          >
            <ToggleGroupItem value="minimum" className="flex-1">
              {t("payMinimum")}
            </ToggleGroupItem>
            <ToggleGroupItem value="full" className="flex-1">
              {t("payFull")}
            </ToggleGroupItem>
          </ToggleGroup>
        )}
        {toCards >= 1 && (
          <p className="flex gap-2 rounded-xl bg-warning/10 px-3 py-2.5 text-[13px] leading-[18px]">
            <CreditCard aria-hidden className="mt-px size-4 shrink-0 text-warning" />
            {t("toCards", { amount: money(toCards), days: String(data.days) })}
          </p>
        )}
        <Legend items={[keys.balance!]} />
        <ChartContainer config={{}} className="aspect-auto h-60 w-full" role="img" aria-label={t("question")}>
          <LineChart data={points} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="date" {...axis} minTickGap={28} tickFormatter={day} />
            <YAxis {...axis} width={56} tickFormatter={compact} />
            <ReferenceLine y={0} stroke="var(--destructive)" strokeWidth={1.5} strokeDasharray="6 4" />
            <ChartTooltip
              content={(p) => (
                <Tip active={p.active} payload={p.payload} label={p.label} keys={keys} money={money} title={day} />
              )}
            />
            <Line dataKey="balance" type="monotone" stroke="var(--primary)" strokeWidth={2.5} dot={false} isAnimationActive={false} />
          </LineChart>
        </ChartContainer>
        <p className="text-[12px] leading-[18px] text-muted-foreground">
          {t("how", { daily: money(data.dailySpend) })}
          {data.usualIncome != null && data.usualIncome > income + 1 && (
            <>
              {" "}
              {t("incomeNote", { usual: money(data.usualIncome), scheduled: money(income) })}{" "}
              <Link href="/recurring" className="font-medium text-primary-text hover:underline">
                {t("addIncome")}
              </Link>
            </>
          )}
        </p>
      </Panel>

      <Card variant="plain" className="lg:col-span-5">
        <h3 className="px-5 pt-5 pb-2 text-[15px] font-semibold">{t("list", { days: String(data.days) })}</h3>
        {data.items.length === 0 ? (
          <p className="px-5 pb-5 text-[13px] text-muted-foreground">{t("nothing")}</p>
        ) : (
          <ul className="divide-y">
            {data.items.map((i) => {
              const Icon = ICON[i.kind];
              const amount = amountOf(i);
              return (
                <li key={i.key}>
                  <Link href={i.href} className="flex items-center gap-3 px-5 py-3 hover:bg-accent/60">
                    <Icon aria-hidden className="size-[18px] shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium">{i.name}</span>
                      <span className={cn("block text-[12px]", i.overdue ? "text-warning" : "text-muted-foreground")}>
                        {i.overdue
                          ? t(i.kind === "income" ? "lateIncome" : "late", { date: day(i.date) })
                          : day(i.date)}
                        {i.onCard && ` · ${t("onCard", { card: i.onCard })}`}
                        {i.minimum != null &&
                          ` · ${
                            cardMode === "minimum"
                              ? t("fullIs", { amount: money(-i.amount) })
                              : t("minimumIs", { amount: money(-i.minimum) })
                          }`}
                      </span>
                    </span>
                    <span
                      className={cn(
                        "num text-[14px] font-semibold",
                        amount > 0 && "text-positive",
                        i.onCard && "font-medium text-muted-foreground",
                      )}
                    >
                      {i.kind === "card" && amount === 0
                        ? t("covered")
                        : `${amount > 0 ? "+" : ""}${money(Math.abs(amount))}`}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
