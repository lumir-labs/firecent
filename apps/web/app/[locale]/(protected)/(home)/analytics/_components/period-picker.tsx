"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ChevronLeft, ChevronRight, ChevronsUpDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import {
  addDays,
  formatDay,
  monthPeriod,
  periodLabel,
  shiftPeriod,
  weekPeriod,
  yearPeriod,
  type Period,
  type PeriodUnit,
} from "./period";

const UNITS = ["week", "month", "year", "custom"] as const;

export function PeriodPicker({
  period,
  today,
  onChange,
}: {
  period: Period;
  today: string;
  onChange: (next: Period) => void;
}) {
  const locale = useLocale();
  const t = useTranslations("Analytics.period");
  const [open, setOpen] = useState(false);
  const [unit, setUnit] = useState<PeriodUnit>(period.unit);
  // Year on screen for months; last day shown for weeks; last year for years.
  const [anchor, setAnchor] = useState(period.from);
  const [draft, setDraft] = useState({ from: period.from, to: period.to });

  const next = shiftPeriod(period, 1);
  const year = Number(anchor.slice(0, 4));

  function openChange(value: boolean) {
    if (value) {
      setUnit(period.unit);
      setAnchor(period.from > today ? today : period.from);
      setDraft({ from: period.from, to: period.to < today ? period.to : today });
    }
    setOpen(value);
  }
  function choose(p: Period) {
    onChange(p);
    setOpen(false);
  }

  const days = (Date.parse(draft.to) - Date.parse(draft.from)) / 86_400_000;
  const draftOk = days >= 0 && days <= 365;

  const lastWeek = weekPeriod(anchor);
  const options: { key: string; label: string; period: Period }[] =
    unit === "month"
      ? Array.from({ length: 12 }, (_, m) => {
          const p = monthPeriod(year, m);
          return { key: p.from, label: formatDay(p.from, locale, { month: "short" }), period: p };
        })
      : unit === "year"
        ? Array.from({ length: 6 }, (_, i) => {
            const y = year - 5 + i;
            return { key: String(y), label: String(y), period: yearPeriod(y) };
          })
        : unit === "week"
          ? Array.from({ length: 6 }, (_, i) => {
              const p = weekPeriod(addDays(lastWeek.from, -7 * (5 - i)));
              return {
                key: p.from,
                label: `${formatDay(p.from, locale)} – ${formatDay(p.to, locale)}`,
                period: p,
              };
            })
          : [];
  const pageLabel =
    unit === "month"
      ? String(year)
      : options.length > 0
        ? unit === "year"
          ? `${options[0]!.label} – ${options[options.length - 1]!.label}`
          : formatDay(lastWeek.from, locale, { month: "long", year: "numeric" })
        : "";
  function page(step: 1 | -1) {
    if (unit === "week") return setAnchor(addDays(lastWeek.from, 42 * step));
    setAnchor(`${year + (unit === "year" ? 6 : 1) * step}-01-01`);
  }
  const lastShown = options[options.length - 1];

  return (
    <div className="flex items-center gap-1">
      <Button
        variant="ghost"
        size="icon-touch"
        aria-label={t("previous")}
        onClick={() => onChange(shiftPeriod(period, -1))}
      >
        <ChevronLeft aria-hidden />
      </Button>
      <Popover open={open} onOpenChange={openChange}>
        <PopoverTrigger
          render={
            <Button variant="outline" className="h-11 min-w-0 flex-1 justify-between gap-3 lg:min-w-56" />
          }
        >
          <span className="truncate first-letter:uppercase">{periodLabel(period, locale)}</span>
          <ChevronsUpDown aria-hidden className="size-4 text-muted-foreground" />
        </PopoverTrigger>
        <PopoverContent className="w-[min(22rem,calc(100vw-2rem))] gap-3 rounded-2xl p-3">
          <ToggleGroup
            variant="segmented"
            value={[unit]}
            onValueChange={(v) => v[0] && setUnit(v[0] as PeriodUnit)}
          >
            {UNITS.map((u) => (
              <ToggleGroupItem key={u} value={u} className="flex-1 px-1">
                {t(`units.${u}`)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>

          {unit === "custom" ? (
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-2">
                {(["from", "to"] as const).map((k) => (
                  <label key={k} className="flex flex-col gap-1 text-[12px] text-muted-foreground">
                    {t(k)}
                    <Input
                      type="date"
                      max={today}
                      value={draft[k]}
                      onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))}
                      className="num h-10 text-[13px] text-foreground"
                    />
                  </label>
                ))}
              </div>
              {!draftOk && <p className="text-[12px] text-destructive">{t("invalid")}</p>}
              <Button disabled={!draftOk} onClick={() => choose({ unit: "custom", ...draft })}>
                {t("apply")}
              </Button>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <Button variant="ghost" size="icon-touch" aria-label={t("earlier")} onClick={() => page(-1)}>
                  <ChevronLeft aria-hidden />
                </Button>
                <span className="text-[15px] font-semibold first-letter:uppercase">{pageLabel}</span>
                <Button
                  variant="ghost"
                  size="icon-touch"
                  aria-label={t("later")}
                  disabled={!lastShown || lastShown.period.to >= today}
                  onClick={() => page(1)}
                >
                  <ChevronRight aria-hidden />
                </Button>
              </div>
              <div className={cn("grid gap-1", unit === "week" ? "grid-cols-2" : "grid-cols-3")}>
                {options.map((o) => {
                  const active = period.unit === unit && period.from === o.period.from;
                  return (
                    <button
                      key={o.key}
                      type="button"
                      aria-pressed={active}
                      disabled={o.period.from > today}
                      onClick={() => choose(o.period)}
                      className={cn(
                        "h-11 rounded-xl text-[14px] font-medium outline-none first-letter:uppercase focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-35",
                        active ? "bg-primary text-primary-foreground" : "enabled:hover:bg-accent",
                      )}
                    >
                      {o.label}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </PopoverContent>
      </Popover>
      <Button
        variant="ghost"
        size="icon-touch"
        aria-label={t("next")}
        disabled={next.from > today}
        onClick={() => onChange(next)}
      >
        <ChevronRight aria-hidden />
      </Button>
    </div>
  );
}
