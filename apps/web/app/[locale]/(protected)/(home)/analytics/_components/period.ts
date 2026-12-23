export type PeriodUnit = "week" | "month" | "year" | "custom";
export type Period = { unit: PeriodUnit; from: string; to: string };

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const ms = (day: string) => Date.parse(`${day}T00:00:00.000Z`);

/** Today on the user's calendar. */
export function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const addDays = (day: string, n: number) => iso(ms(day) + n * 86_400_000);

export function monthPeriod(year: number, month0: number): Period {
  return {
    unit: "month",
    from: iso(Date.UTC(year, month0, 1)),
    to: iso(Date.UTC(year, month0 + 1, 0)),
  };
}

export const yearPeriod = (year: number): Period => ({
  unit: "year",
  from: `${year}-01-01`,
  to: `${year}-12-31`,
});

/** Monday to Sunday week that holds `day`. */
export function weekPeriod(day: string): Period {
  const from = addDays(day, -((new Date(ms(day)).getUTCDay() + 6) % 7));
  return { unit: "week", from, to: addDays(from, 6) };
}

export function shiftPeriod(p: Period, step: 1 | -1): Period {
  const [y, m] = p.from.split("-").map(Number) as [number, number];
  if (p.unit === "month") return monthPeriod(y, m - 1 + step);
  if (p.unit === "year") return yearPeriod(y + step);
  const days = (ms(p.to) - ms(p.from)) / 86_400_000 + 1;
  return { ...p, from: addDays(p.from, days * step), to: addDays(p.to, days * step) };
}

export function formatDay(
  day: string,
  locale: string,
  options: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" },
): string {
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(ms(day));
}

export function periodLabel(p: Period, locale: string): string {
  if (p.unit === "year") return p.from.slice(0, 4);
  if (p.unit === "month") {
    return formatDay(p.from, locale, { month: "long", year: "numeric" });
  }
  return `${formatDay(p.from, locale)} – ${formatDay(p.to, locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
  })}`;
}

/** Transactions list with the same dates, expenses only. */
export function transactionsHref(
  range: { unit?: PeriodUnit; from: string; to: string },
  categoryId?: number,
): string {
  const q = new URLSearchParams();
  if (range.unit === "month") q.set("month", range.from.slice(0, 7));
  else {
    q.set("period", "custom");
    q.set("from", range.from);
    q.set("to", range.to);
  }
  q.set("chip", "EXPENSE");
  if (categoryId) q.set("category", String(categoryId));
  return `/transactions?${q}`;
}
