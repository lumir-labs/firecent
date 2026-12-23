"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { inferRouterOutputs } from "@trpc/server";
import { ChevronDown } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts";
import type { AppRouter } from "@app/api";

import {
  CategoryIcon,
  NatureSwatch,
  formatMoneyText,
  localizeCategoryName,
} from "@/components/finance";
import { Button } from "@/components/ui/button";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import { Legend, Panel, Tip, axis, useCompact, type Key, type Money } from "./chart-parts";
import { formatDay, transactionsHref, type Period } from "./period";

type Overview = inferRouterOutputs<AppRouter>["analytics"]["overview"];

const NATURE_BG = {
  DEBO: "bg-nature-owe",
  NECESITO: "bg-nature-need",
  QUIERO: "bg-nature-want",
} as const;

export function PeriodSection({ data, period }: { data: Overview; period: Period }) {
  const locale = useLocale();
  const money: Money = (v) =>
    formatMoneyText(locale, Math.round(v), data.currency, { trimZeroCents: true });
  // Everything on screen belongs to the data's range, also while the next loads.
  const shown: Period =
    data.range.from === period.from && data.range.to === period.to
      ? period
      : { unit: "custom", ...data.range };

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      <PaceCard data={data} money={money} className="lg:col-span-12" />
      <CategoriesCard data={data} money={money} period={shown} className="lg:col-span-7" />
      <div className="flex min-w-0 flex-col gap-4 lg:col-span-5">
        <CalendarCard data={data} money={money} />
        <BiggestCard data={data} money={money} />
      </div>
      <FlowCard data={data} money={money} className="lg:col-span-6" />
      <WorthCard data={data} money={money} className="lg:col-span-6" />
    </div>
  );
}

type Mode = "out" | "in" | "net";

/** Running total against the previous period and a year ago. */
function PaceCard({ data, money, className }: { data: Overview; money: Money; className?: string }) {
  const locale = useLocale();
  const t = useTranslations("Analytics.pace");
  const compact = useCompact(data.currency);
  const [mode, setMode] = useState<Mode>("out");

  const value = (i: number | null, o: number | null) =>
    i == null || o == null ? null : mode === "out" ? o : mode === "in" ? i : i - o;
  const points = data.series.map((s) => ({
    date: s.date,
    now: value(s.in, s.out),
    prev: value(s.prevIn, s.prevOut),
    year: value(s.yearIn, s.yearOut),
  }));
  const total = (f: { in: number; out: number }) => value(f.in, f.out)!;

  const { now, previous, yearAgo, forecast } = data;
  const keys: Record<string, Key> = {
    now: { label: t("current"), color: "var(--primary)" },
    ...(previous && { prev: { label: t("previous"), color: "var(--muted-foreground)" } }),
    ...(yearAgo && {
      year: { label: t("yearAgo"), color: "var(--muted-foreground)", dashed: true },
    }),
  };

  const diff = previous ? now.out - previous.out : null;
  const answer =
    diff == null
      ? t("spent", { amount: money(now.out) })
      : t(diff >= 0 ? "more" : "less", {
          amount: money(now.out),
          diff: money(Math.abs(diff)),
          open: String(data.inProgress),
        });

  const stats = [
    {
      label: t("in"),
      value: money(now.in),
      sub: now.notEarned > 0 ? t("notEarned", { amount: money(now.notEarned) }) : null,
    },
    {
      label: t("out"),
      value: money(now.out),
      sub: data.usual ? t("usual", { amount: money(data.usual.out) }) : null,
    },
    {
      label: t("net"),
      value: money(now.in - now.out),
      sub:
        now.in > 0 ? t("rate", { pct: String(Math.round(((now.in - now.out) / now.in) * 100)) }) : null,
    },
    ...(forecast
      ? [
          {
            label: t("forecast"),
            value: `~${money(forecast.out)}`,
            sub: t("forecastRange", { low: money(forecast.low), high: money(forecast.high) }),
          },
        ]
      : []),
  ];
  const longRange = data.totalDays > 62;
  const day = (d: string) =>
    formatDay(d, locale, longRange ? { month: "short" } : { day: "numeric", month: "short" });

  return (
    <Panel
      question={t("question")}
      answer={answer}
      className={className}
      table={{
        head: [t("date"), ...Object.values(keys).map((k) => k.label)],
        rows: points.map((p) => [
          formatDay(p.date, locale),
          ...(Object.keys(keys) as ("now" | "prev" | "year")[]).map((k) =>
            p[k] == null ? "—" : money(p[k]),
          ),
        ]),
      }}
    >
      <dl className={cn("grid grid-cols-2 gap-x-4 gap-y-3", stats.length > 3 ? "lg:grid-cols-4" : "lg:grid-cols-3")}>
        {stats.map((s) => (
          <div key={s.label}>
            <dt className="text-[12px] text-muted-foreground">{s.label}</dt>
            <dd>
              <span className="block text-[20px] font-semibold tracking-[-0.02em]">{s.value}</span>
              {s.sub && <span className="block text-[12px] text-muted-foreground">{s.sub}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {forecast && (
        <p className="text-[12px] text-muted-foreground">
          {t("forecastHow", { periods: String(forecast.periods) })}
        </p>
      )}

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <ToggleGroup
          variant="segmented"
          value={[mode]}
          onValueChange={(v) => v[0] && setMode(v[0] as Mode)}
          className="lg:w-80"
        >
          {(["out", "in", "net"] as const).map((m) => (
            <ToggleGroupItem key={m} value={m} className="flex-1">
              {t(`mode.${m}`)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Legend items={Object.values(keys)} />
      </div>

      <ChartContainer
        config={{}}
        className="aspect-auto h-64 w-full"
        role="img"
        aria-label={`${t(`mode.${mode}`)}: ${money(total(now))}${
          previous ? `. ${t("previous")}: ${money(total(previous))}` : ""
        }`}
      >
        <LineChart data={points} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="date" {...axis} minTickGap={longRange ? 40 : 28} tickFormatter={day} />
          <YAxis {...axis} width={56} tickFormatter={compact} />
          <ChartTooltip
            content={(p) => (
              <Tip
                active={p.active}
                payload={p.payload}
                label={p.label}
                keys={keys}
                money={money}
                title={(d) => formatDay(d, locale, { day: "numeric", month: "long" })}
              />
            )}
          />
          {/* Monotone: smooth, but never above or below the real daily values. */}
          {yearAgo && (
            <Line dataKey="year" type="monotone" stroke="var(--muted-foreground)" strokeOpacity={0.7} strokeWidth={1.5} strokeDasharray="4 4" dot={false} isAnimationActive={false} />
          )}
          {previous && (
            <Line dataKey="prev" type="monotone" stroke="var(--muted-foreground)" strokeWidth={2} dot={false} isAnimationActive={false} />
          )}
          <Line dataKey="now" type="monotone" stroke="var(--primary)" strokeWidth={2.5} dot={false} isAnimationActive={false} />
        </LineChart>
      </ChartContainer>
    </Panel>
  );
}

const TOP = 7;

/** Where it went, against the usual for the same stretch. */
function CategoriesCard({
  data,
  money,
  period,
  className,
}: {
  data: Overview;
  money: Money;
  period: Period;
  className?: string;
}) {
  const locale = useLocale();
  const t = useTranslations("Analytics.categories");
  const tNature = useTranslations("Analytics.nature");
  const [open, setOpen] = useState<number | null>(null);
  const [all, setAll] = useState(false);

  const list = data.categories;
  const rows = all ? list : list.slice(0, TOP);
  const max = Math.max(1, ...list.map((c) => Math.max(c.now, c.usual ?? 0)));
  const total = data.natures.reduce((s, n) => s + Math.max(0, n.now), 0);
  const want = data.natures.find((n) => n.nature === "QUIERO")!;
  const name = (c: (typeof list)[number]["info"]) =>
    c ? localizeCategoryName(c, locale) : t("uncategorized");
  const delta = (now: number, usual: number | null) => {
    if (usual == null) return null;
    const d = Math.round(now - usual);
    if (Math.abs(d) < 1) return { text: t("same"), high: false };
    return {
      text: t(d > 0 ? "above" : "below", { amount: money(Math.abs(d)) }),
      high: d >= 20 && d >= usual * 0.25,
    };
  };

  return (
    <Panel
      question={t("question")}
      answer={
        total > 0
          ? t("answer", { amount: money(want.now), pct: String(Math.round((want.now / total) * 100)) })
          : t("nothing")
      }
      className={className}
    >
      {total > 0 && (
        <div className="flex flex-col gap-2">
          <div aria-hidden className="flex h-2 gap-0.5 overflow-hidden rounded-full">
            {data.natures
              .filter((n) => n.now > 0)
              .map((n) => (
                <span
                  key={n.nature}
                  className={cn("h-full", NATURE_BG[n.nature])}
                  style={{ width: `${(n.now / total) * 100}%` }}
                />
              ))}
          </div>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted-foreground">
            {data.natures.map((n) => (
              <li key={n.nature} className="flex items-center gap-1.5">
                <NatureSwatch nature={n.nature} />
                {tNature(n.nature)}
                <span className="num font-medium text-foreground">{money(n.now)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <ul className="-mx-2 flex flex-col">
        {rows.map((c) => {
          const id = c.info?.id ?? 0;
          const d = delta(c.now, c.usual);
          const isOpen = open === id;
          return (
            <li key={id}>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setOpen(isOpen ? null : id)}
                className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
              >
                <CategoryIcon icon={c.info?.icon} color={c.info?.color} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-3 text-[14px]">
                    <span className="truncate font-medium">{name(c.info)}</span>
                    <span className="num font-semibold">{money(c.now)}</span>
                  </span>
                  <span className="relative mt-1.5 block h-1.5 rounded-full bg-muted">
                    <span
                      className="block h-full rounded-full bg-primary"
                      style={{ width: `${(Math.max(0, c.now) / max) * 100}%` }}
                    />
                    {c.usual != null && c.usual > 0 && (
                      <span
                        aria-hidden
                        className="absolute -inset-y-1 w-0.5 -translate-x-1/2 rounded-full bg-foreground"
                        style={{ left: `${(c.usual / max) * 100}%` }}
                      />
                    )}
                  </span>
                  {d && (
                    <span
                      className={cn(
                        "mt-1 block text-[12px]",
                        d.high ? "font-medium text-warning" : "text-muted-foreground",
                      )}
                    >
                      {d.text}
                    </span>
                  )}
                </span>
                <ChevronDown
                  aria-hidden
                  className={cn("size-4 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-180")}
                />
              </button>
              {isOpen && (
                <div className="mb-2 ml-14 flex flex-col gap-1.5 pr-9 text-[13px]">
                  {c.children.map((k) => (
                    <Link
                      key={k.info.id}
                      href={transactionsHref(period, k.info.id)}
                      className="flex justify-between gap-3 rounded-md hover:underline"
                    >
                      <span className="truncate">
                        {name(k.info)}
                        <span className="text-muted-foreground">
                          {" "}
                          · {delta(k.now, k.usual)?.text ?? t("count", { count: k.count })}
                        </span>
                      </span>
                      <span className="num font-medium">{money(k.now)}</span>
                    </Link>
                  ))}
                  {c.info && (
                    <Link href={transactionsHref(period, c.info.id)} className="font-medium text-primary-text hover:underline">
                      {t("see", { count: c.count })}
                    </Link>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {data.usual && (
        <p className="text-[12px] text-muted-foreground">
          {t("mark", { periods: data.usual.periods, open: String(data.inProgress) })}
        </p>
      )}
      {list.length > TOP && (
        <Button variant="text" size="sm" onClick={() => setAll((v) => !v)} className="mt-auto self-start px-0">
          {all ? t("showLess") : t("showAll", { count: String(list.length) })}
        </Button>
      )}
    </Panel>
  );
}

const LEVEL_MIX = ["", "18%", "36%", "58%", "100%"];
const levelStyle = (level: number) =>
  level > 0
    ? { backgroundColor: `color-mix(in srgb, var(--primary) ${LEVEL_MIX[level]}, var(--card))` }
    : undefined;

/** One cell per day, darker when more was spent. */
function CalendarCard({ data, money, className }: { data: Overview; money: Money; className?: string }) {
  const locale = useLocale();
  const t = useTranslations("Analytics.calendar");
  const { days, month, noSpendDays, pastDays, typicalDay } = data.calendar;
  const [y, m] = month.split("-").map(Number) as [number, number];
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const top = days.reduce((a, b) => (b.spent > a.spent ? b : a), days[0]!);
  // 2024-01-01 was a Monday.
  const weekdays = Array.from({ length: 7 }, (_, i) =>
    formatDay(`2024-01-0${i + 1}`, locale, { weekday: "narrow" }),
  );
  return (
    <Panel
      question={t("question", { month: formatDay(`${month}-01`, locale, { month: "long" }) })}
      answer={
        typicalDay > 0
          ? t("answer", { typical: money(typicalDay), free: String(noSpendDays), days: String(pastDays) })
          : t("nothing")
      }
      className={className}
    >
      <div className="grid grid-cols-7 gap-1.5">
        {weekdays.map((w, i) => (
          <span key={i} aria-hidden className="text-center text-[11px] text-muted-foreground uppercase">
            {w}
          </span>
        ))}
        {days.map((d, i) => {
          const label = `${formatDay(d.date, locale, { day: "numeric", month: "long" })}: ${money(d.spent)}`;
          const cls = cn(
            "flex aspect-square flex-col items-center justify-center rounded-lg text-[13px] leading-tight",
            d.level === 0 && "bg-muted text-muted-foreground",
            d.level === 4 && "text-primary-foreground",
            d.future && "bg-transparent opacity-50 ring-1 ring-border ring-inset",
          );
          const style = {
            ...levelStyle(d.level),
            ...(i === 0 && { gridColumnStart: lead + 1 }),
          };
          const num = Number(d.date.slice(8));
          return d.count > 0 && !d.future ? (
            <Link
              key={d.date}
              href={transactionsHref({ from: d.date, to: d.date })}
              aria-label={label}
              title={label}
              className={cn(cls, "outline-none hover:ring-2 hover:ring-ring focus-visible:ring-2 focus-visible:ring-ring")}
              style={style}
            >
              <span className="font-medium">{num}</span>
              <span className="num text-[10px]">{Math.round(d.spent).toLocaleString("en-US")}</span>
            </Link>
          ) : (
            <span key={d.date} className={cls} style={style}>
              {num}
            </span>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted-foreground">
        <span className="flex items-center gap-1">
          {t("less")}
          {[0, 1, 2, 3, 4].map((l) => (
            <span key={l} aria-hidden className={cn("size-3 rounded-[3px]", l === 0 && "bg-muted")} style={levelStyle(l)} />
          ))}
          {t("more")}
        </span>
        {top.spent > 0 && (
          <span>{t("top", { date: formatDay(top.date, locale), amount: money(top.spent) })}</span>
        )}
      </div>
    </Panel>
  );
}

/** The few expenses that explain most of the period. */
function BiggestCard({ data, money }: { data: Overview; money: Money }) {
  const locale = useLocale();
  const t = useTranslations("Analytics.biggest");
  const { biggest, now } = data;
  if (biggest.length === 0) return null;
  const sum = biggest.reduce((s, b) => s + b.amount, 0);
  return (
    <Panel
      question={t("question")}
      answer={t("answer", {
        count: biggest.length,
        pct: String(now.out > 0 ? Math.min(100, Math.round((sum / now.out) * 100)) : 0),
      })}
    >
      <ul className="flex flex-col gap-3">
        {biggest.map((b, i) => {
          const category = b.category ? localizeCategoryName(b.category, locale) : null;
          return (
            <li key={i} className="flex items-center gap-3 text-[14px]">
              <CategoryIcon icon={b.category?.icon} color={b.category?.color} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{b.payee ?? category ?? t("noName")}</span>
                <span className="block truncate text-[12px] text-muted-foreground">
                  {formatDay(b.date, locale)}
                  {b.payee && category ? ` · ${category}` : ""}
                </span>
              </span>
              <span className="num font-semibold">{money(b.amount)}</span>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

const monthTick = (locale: string) => (ym: string) =>
  formatDay(`${ym}-01`, locale, { month: "short" });
const monthTitle = (locale: string) => (ym: string) =>
  formatDay(`${ym}-01`, locale, { month: "long", year: "numeric" });

/** Income and spending of the last 12 months. */
function FlowCard({ data, money, className }: { data: Overview; money: Money; className?: string }) {
  const locale = useLocale();
  const t = useTranslations("Analytics.flow");
  const compact = useCompact(data.currency);
  const { months } = data;
  const closed = months.filter((m) => !m.open);
  const red = closed.filter((m) => m.out > m.in).length;
  const average = closed.length ? closed.reduce((s, m) => s + m.out, 0) / closed.length : 0;
  const keys: Record<string, Key> = {
    in: { label: t("in"), color: "var(--positive)" },
    out: { label: t("out"), color: "var(--muted-foreground)" },
  };
  return (
    <Panel
      question={t("question")}
      answer={closed.length ? t("answer", { red, total: String(closed.length) }) : t("nothing")}
      className={className}
      table={{
        head: [t("month"), t("in"), t("out"), t("net")],
        rows: months.map((m) => [monthTitle(locale)(m.month), money(m.in), money(m.out), money(m.in - m.out)]),
      }}
    >
      <Legend
        items={[
          ...Object.values(keys),
          ...(average > 0
            ? [{ label: t("average", { amount: money(average) }), color: "var(--foreground)", dashed: true }]
            : []),
        ]}
      />
      <ChartContainer config={{}} className="aspect-auto h-56 w-full" role="img" aria-label={t("question")}>
        <BarChart data={months} barGap={2} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="month" {...axis} minTickGap={2} tickFormatter={monthTick(locale)} />
          <YAxis {...axis} width={56} tickFormatter={compact} />
          <ChartTooltip
            content={(p) => (
              <Tip active={p.active} payload={p.payload} label={p.label} keys={keys} money={money} title={monthTitle(locale)} />
            )}
          />
          <Bar dataKey="in" fill="var(--positive)" radius={[4, 4, 0, 0]} maxBarSize={16} isAnimationActive={false} />
          <Bar dataKey="out" fill="var(--muted-foreground)" radius={[4, 4, 0, 0]} maxBarSize={16} isAnimationActive={false} />
          {average > 0 && (
            <ReferenceLine y={average} stroke="var(--foreground)" strokeWidth={1.5} strokeDasharray="6 4" />
          )}
        </BarChart>
      </ChartContainer>
    </Panel>
  );
}

/** Money owned against card debt at each month's close. */
function WorthCard({ data, money, className }: { data: Overview; money: Money; className?: string }) {
  const locale = useLocale();
  const t = useTranslations("Analytics.worth");
  const compact = useCompact(data.currency);
  const { months } = data;
  const first = months[0];
  const last = months[months.length - 1];
  const change = first && last ? last.own - last.owe - (first.own - first.owe) : 0;
  const keys: Record<string, Key> = {
    own: { label: t("own"), color: "var(--chart-1)" },
    owe: { label: t("owe"), color: "var(--chart-2)" },
  };
  return (
    <Panel
      question={t("question")}
      answer={
        first && last && first !== last
          ? t(change >= 0 ? "better" : "worse", {
              amount: money(Math.abs(change)),
              month: monthTitle(locale)(first.month),
            })
          : t("nothing")
      }
      className={className}
      table={{
        head: [t("month"), t("own"), t("owe"), t("net")],
        rows: months.map((m) => [monthTitle(locale)(m.month), money(m.own), money(m.owe), money(m.own - m.owe)]),
      }}
    >
      <Legend
        items={[
          { ...keys.own!, label: `${t("own")} ${last ? money(last.own) : ""}` },
          { ...keys.owe!, label: `${t("owe")} ${last ? money(last.owe) : ""}` },
        ]}
      />
      <ChartContainer config={{}} className="aspect-auto h-56 w-full" role="img" aria-label={t("question")}>
        <LineChart data={months} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="month" {...axis} minTickGap={2} tickFormatter={monthTick(locale)} />
          <YAxis {...axis} width={56} tickFormatter={compact} />
          <ChartTooltip
            content={(p) => (
              <Tip active={p.active} payload={p.payload} label={p.label} keys={keys} money={money} title={monthTitle(locale)} />
            )}
          />
          <Line dataKey="own" type="monotone" stroke="var(--chart-1)" strokeWidth={2} dot={{ r: 2.5, fill: "var(--chart-1)" }} isAnimationActive={false} />
          <Line dataKey="owe" type="monotone" stroke="var(--chart-2)" strokeWidth={2} dot={{ r: 2.5, fill: "var(--chart-2)" }} isAnimationActive={false} />
        </LineChart>
      </ChartContainer>
    </Panel>
  );
}
