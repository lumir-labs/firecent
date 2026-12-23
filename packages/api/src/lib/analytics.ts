/**
 * Analytics math. Pure: rows in, figures out, in minor units (cents).
 * Days are "YYYY-MM-DD" strings; the caller sends "today" as the user sees it.
 */

export type PeriodUnit = "week" | "month" | "year" | "custom";
export type DayRange = { from: string; to: string };
export type Nature = "DEBO" | "NECESITO" | "QUIERO";

export type CategoryInfo = {
  id: number;
  name: string;
  nameEn: string | null;
  nameEs: string | null;
  icon: string | null;
  color: string | null;
};

export type AnalyticsRow = {
  date: string;
  type: "EXPENSE" | "INCOME" | "TRANSFER";
  /** Signed: expenses negative. */
  amount: number;
  accountId: number;
  /** Transfers and records left out of stats: they move balances only. */
  ignored: boolean;
  nature: Nature;
  category: CategoryInfo | null;
  parent: CategoryInfo | null;
  payee: { id: number; name: string } | null;
};

const DAY_MS = 86_400_000;
const toMs = (iso: string) => Date.parse(`${iso}T00:00:00.000Z`);
const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export const addDays = (iso: string, n: number) => toIso(toMs(iso) + n * DAY_MS);
export const daysBetween = (a: string, b: string) =>
  Math.round((toMs(b) - toMs(a)) / DAY_MS);
export const rangeDays = (r: DayRange) => daysBetween(r.from, r.to) + 1;

export function monthRange(ym: string, shift = 0): DayRange {
  const [y, m] = ym.split("-").map(Number);
  return {
    from: toIso(Date.UTC(y!, m! - 1 + shift, 1)),
    to: toIso(Date.UTC(y!, m! + shift, 0)),
  };
}

/** The period `back` steps before `r` (1 = the previous one). */
export function shiftRange(unit: PeriodUnit, r: DayRange, back: number): DayRange {
  if (unit === "month") return monthRange(r.from.slice(0, 7), -back);
  if (unit === "year") {
    const y = Number(r.from.slice(0, 4)) - back;
    return { from: `${y}-01-01`, to: `${y}-12-31` };
  }
  const days = rangeDays(r) * back;
  return { from: addDays(r.from, -days), to: addDays(r.to, -days) };
}

/** Same period a year ago; 52 weeks back so weekdays line up. */
export function yearAgoRange(unit: PeriodUnit, r: DayRange): DayRange | null {
  if (unit === "year") return null;
  if (unit === "month") return shiftRange("month", r, 12);
  return { from: addDays(r.from, -364), to: addDays(r.to, -364) };
}

/** How many earlier periods make "the usual". */
const BASELINE: Record<PeriodUnit, number> = { week: 8, month: 6, year: 1, custom: 3 };

export function baselineRanges(
  unit: PeriodUnit,
  r: DayRange,
  firstDay: string | null,
): DayRange[] {
  const out: DayRange[] = [];
  for (let i = 1; i <= BASELINE[unit]; i++) {
    const b = shiftRange(unit, r, i);
    // A period the history only half covers would drag the usual down. Missing
    // up to a tenth of it is fine: a year that starts on January 31 counts.
    if (firstDay && daysBetween(b.from, firstDay) <= rangeDays(b) / 10) out.push(b);
  }
  return out;
}

/** Complete months right before today's month, newest first. */
export function completeMonths(
  today: string,
  max: number,
  firstDay: string | null,
): DayRange[] {
  const out: DayRange[] = [];
  for (let i = 1; i <= max; i++) {
    const m = monthRange(today.slice(0, 7), -i);
    if (firstDay && m.from >= firstDay) out.push(m);
  }
  return out;
}

/** Earliest day the figures need. */
export function historyStart(unit: PeriodUnit, r: DayRange, today: string): string {
  const starts = [
    shiftRange(unit, r, BASELINE[unit]).from,
    yearAgoRange(unit, r)?.from,
    monthRange(r.to.slice(0, 7), -11).from,
    monthRange(today.slice(0, 7), -6).from,
    addDays(today, -89),
  ];
  return starts.filter((s): s is string => !!s).sort()[0]!;
}

const inRange = (d: string, r: DayRange) => d >= r.from && d <= r.to;
const mean = (xs: number[]) =>
  xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0;

/** First `days` days of a range: compares like with like in an open period. */
const head = (r: DayRange, days: number): DayRange => {
  const to = addDays(r.from, days - 1);
  return { from: r.from, to: to < r.to ? to : r.to };
};

const NOT_EARNED = new Set(["refunds & cashback", "loans received"]);
const FINANCE_COST = "fees & interest";
const catKey = (c: CategoryInfo | null) => (c?.nameEn ?? c?.name ?? "").toLowerCase();
const isFinanceCost = (r: AnalyticsRow) => catKey(r.category) === FINANCE_COST;

export function sumFlows(rows: AnalyticsRow[], r: DayRange) {
  const t = { in: 0, out: 0, notEarned: 0, financeCost: 0 };
  for (const row of rows) {
    if (row.ignored || !inRange(row.date, r)) continue;
    if (row.type === "INCOME") {
      t.in += row.amount;
      if (NOT_EARNED.has(catKey(row.category))) t.notEarned += row.amount;
    } else if (row.type === "EXPENSE") {
      t.out -= row.amount;
      if (isFinanceCost(row)) t.financeCost -= row.amount;
    }
  }
  return t;
}

/** Running income and expense for each day of the range, up to `days`. */
function cumulative(rows: AnalyticsRow[], r: DayRange, days: number) {
  const inn = new Array<number>(days).fill(0);
  const out = new Array<number>(days).fill(0);
  for (const row of rows) {
    if (row.ignored || !inRange(row.date, r)) continue;
    const i = daysBetween(r.from, row.date);
    if (i >= days) continue;
    if (row.type === "INCOME") inn[i]! += row.amount;
    else if (row.type === "EXPENSE") out[i]! -= row.amount;
  }
  for (let i = 1; i < days; i++) {
    inn[i]! += inn[i - 1]!;
    out[i]! += out[i - 1]!;
  }
  return { in: inn, out };
}

type Tally = { now: number; usual: number; count: number };

export function periodAnalytics(input: {
  unit: PeriodUnit;
  range: DayRange;
  today: string;
  firstDay: string | null;
  rows: AnalyticsRow[];
}) {
  const { unit, range, today, firstDay, rows } = input;
  const totalDays = rangeDays(range);
  const inProgress = inRange(today, range);
  const elapsed =
    today < range.from ? 0 : inProgress ? daysBetween(range.from, today) + 1 : totalDays;
  // Finished months compare whole, even when one has 28 days and the other 31.
  const cut = (r: DayRange) => (inProgress ? head(r, elapsed) : r);

  const current = cut(range);
  const previous = shiftRange(unit, range, 1);
  const yearAgo = yearAgoRange(unit, range);
  const baselines = baselineRanges(unit, range, firstDay);
  const hasPrevious = firstDay != null && firstDay <= cut(previous).to;
  const hasYearAgo = yearAgo != null && firstDay != null && firstDay <= yearAgo.from;

  const now = sumFlows(rows, current);

  // Expected close: spent so far + what was spent from this day on in the
  // earlier periods. Unlike a straight line, it knows rent is paid once.
  let forecast: { out: number; low: number; high: number; periods: number } | null = null;
  if (inProgress && elapsed < totalDays && baselines.length >= 2) {
    const rest = baselines.map((b) => sumFlows(rows, b).out - sumFlows(rows, cut(b)).out);
    forecast = {
      out: now.out + mean(rest),
      low: now.out + Math.min(...rest),
      high: now.out + Math.max(...rest),
      periods: baselines.length,
    };
  }

  // Day by day, against the previous period and a year ago.
  const prevDays = Math.min(totalDays, rangeDays(previous));
  const cur = cumulative(rows, range, totalDays);
  const prev = hasPrevious ? cumulative(rows, previous, prevDays) : null;
  const old =
    hasYearAgo && yearAgo
      ? cumulative(rows, yearAgo, Math.min(totalDays, rangeDays(yearAgo)))
      : null;
  const series = Array.from({ length: totalDays }, (_, i) => ({
    date: addDays(range.from, i),
    in: i < elapsed ? cur.in[i]! : null,
    out: i < elapsed ? cur.out[i]! : null,
    prevIn: prev?.in[i] ?? null,
    prevOut: prev?.out[i] ?? null,
    yearIn: old?.in[i] ?? null,
    yearOut: old?.out[i] ?? null,
  }));

  // Categories and natures against the usual at this same point.
  type Group = Tally & { info: CategoryInfo | null; children: Map<number, Tally & { info: CategoryInfo }> };
  const groups = new Map<number, Group>();
  const natures: Record<Nature, Tally> = {
    DEBO: { now: 0, usual: 0, count: 0 },
    NECESITO: { now: 0, usual: 0, count: 0 },
    QUIERO: { now: 0, usual: 0, count: 0 },
  };
  const usualRanges = baselines.map(cut);
  for (const row of rows) {
    if (row.ignored || row.type !== "EXPENSE") continue;
    const isNow = inRange(row.date, current);
    if (!isNow && !usualRanges.some((b) => inRange(row.date, b))) continue;
    const spent = -row.amount;
    const root = row.parent ?? row.category;
    const id = root?.id ?? 0;
    let g = groups.get(id);
    if (!g) {
      g = { info: root, now: 0, usual: 0, count: 0, children: new Map() };
      groups.set(id, g);
    }
    const tallies: Tally[] = [g, natures[row.nature]];
    if (row.parent && row.category) {
      let c = g.children.get(row.category.id);
      if (!c) {
        c = { info: row.category, now: 0, usual: 0, count: 0 };
        g.children.set(row.category.id, c);
      }
      tallies.push(c);
    }
    for (const t of tallies) {
      if (isNow) {
        t.now += spent;
        t.count += 1;
      } else t.usual += spent;
    }
  }
  const n = usualRanges.length;
  const usualOf = (t: Tally) => (n > 0 ? Math.round(t.usual / n) : null);
  const categories = [...groups.values()]
    .map((g) => ({
      info: g.info,
      now: g.now,
      usual: usualOf(g),
      count: g.count,
      children: [...g.children.values()]
        .map((c) => ({ info: c.info, now: c.now, usual: usualOf(c), count: c.count }))
        .filter((c) => c.now !== 0 || (c.usual ?? 0) > 0)
        .sort((a, b) => b.now - a.now),
    }))
    .filter((g) => g.now !== 0 || (g.usual ?? 0) > 0)
    .sort((a, b) => b.now - a.now || (b.usual ?? 0) - (a.usual ?? 0));

  return {
    inProgress,
    elapsedDays: elapsed,
    totalDays,
    now,
    previous: hasPrevious ? { ...sumFlows(rows, cut(previous)), range: previous } : null,
    yearAgo: hasYearAgo && yearAgo ? { ...sumFlows(rows, cut(yearAgo)), range: yearAgo } : null,
    usual: n > 0 ? { out: mean(usualRanges.map((b) => sumFlows(rows, b).out)), periods: n } : null,
    forecast,
    series,
    natures: (["DEBO", "NECESITO", "QUIERO"] as const).map((nature) => ({
      nature,
      now: natures[nature].now,
      usual: usualOf(natures[nature]),
    })),
    categories,
  };
}

/** Largest single expenses of a range. */
export function biggestExpenses(rows: AnalyticsRow[], r: DayRange, max = 5) {
  return rows
    .filter((x) => !x.ignored && x.type === "EXPENSE" && x.amount < 0 && inRange(x.date, r))
    .sort((a, b) => a.amount - b.amount)
    .slice(0, max)
    .map((x) => ({
      date: x.date,
      amount: -x.amount,
      payee: x.payee?.name ?? null,
      category: x.category,
    }));
}

/**
 * Everyday spending per day that leaves the accounts in `accountIds`, without
 * the categories a scheduled payment already covers.
 */
export function everydaySpend(input: {
  rows: AnalyticsRow[];
  today: string;
  firstDay: string | null;
  accountIds: Set<number>;
  scheduledCategoryIds: Set<number>;
}) {
  const { rows, today, firstDay, accountIds, scheduledCategoryIds } = input;
  const months = completeMonths(today, 3, firstDay);
  if (months.length === 0) return 0;
  const own = rows.filter(
    (r) =>
      accountIds.has(r.accountId) && !(r.category && scheduledCategoryIds.has(r.category.id)),
  );
  const days = months.reduce((s, m) => s + rangeDays(m), 0);
  return Math.round(months.reduce((s, m) => s + sumFlows(own, m).out, 0) / days);
}

/** Spending per day of one month, for the calendar. */
export function spendingCalendar(rows: AnalyticsRow[], ym: string, today: string) {
  const month = monthRange(ym);
  const days = Array.from({ length: rangeDays(month) }, (_, i) => ({
    date: addDays(month.from, i),
    spent: 0,
    count: 0,
  }));
  for (const row of rows) {
    if (row.ignored || row.type !== "EXPENSE" || !inRange(row.date, month)) continue;
    const d = days[daysBetween(month.from, row.date)]!;
    d.spent -= row.amount;
    d.count += 1;
  }
  const past = days.filter((d) => d.date <= today);
  const sorted = past.map((d) => d.spent).filter((s) => s > 0).sort((a, b) => a - b);
  // Quartiles, not a share of the maximum: one rent day would fade the rest.
  const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
  const cuts = [q(0.25), q(0.5), q(0.75)];
  return {
    month: ym,
    days: days.map((d) => ({
      ...d,
      future: d.date > today,
      level: d.spent <= 0 ? 0 : 1 + cuts.filter((c) => d.spent > c).length,
    })),
    noSpendDays: past.filter((d) => d.spent <= 0).length,
    pastDays: past.length,
    /** What a normal spending day costs. */
    typicalDay: q(0.5),
  };
}

/** The 12 months ending at `ym`: flows, plus what is owned and owed at each close. */
export function monthlyHistory(input: {
  rows: AnalyticsRow[];
  ym: string;
  today: string;
  firstDay: string | null;
  /** Balance of each account just before the first row. */
  opening: Map<number, number>;
  cardIds: Set<number>;
}) {
  const { rows, ym, today, firstDay, opening, cardIds } = input;
  const sorted = [...rows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const balances = new Map(opening);
  let i = 0;
  const months = [];
  for (let back = 11; back >= 0; back--) {
    const m = monthRange(ym, -back);
    if (m.from > today) continue;
    const until = m.to < today ? m.to : today;
    for (; i < sorted.length && sorted[i]!.date <= until; i++) {
      const r = sorted[i]!;
      balances.set(r.accountId, (balances.get(r.accountId) ?? 0) + r.amount);
    }
    if (!firstDay || m.to < firstDay) continue;
    let own = 0;
    let owe = 0;
    for (const [id, b] of balances) {
      if (cardIds.has(id) && b < 0) owe -= b;
      else own += b;
    }
    const f = sumFlows(rows, m);
    months.push({
      month: m.from.slice(0, 7),
      open: m.to > today,
      in: f.in,
      out: f.out,
      own,
      owe,
    });
  }
  return months;
}

/** Merchant bought from most often in the last 90 days. */
export function topHabit(rows: AnalyticsRow[], today: string) {
  const window = { from: addDays(today, -89), to: today };
  const map = new Map<number, { name: string; count: number; spent: number }>();
  for (const r of rows) {
    if (r.ignored || r.type !== "EXPENSE" || !r.payee || !inRange(r.date, window)) continue;
    // Habits are choices: no bank charges, no bills.
    if (r.nature !== "QUIERO") continue;
    const p = map.get(r.payee.id) ?? { name: r.payee.name, count: 0, spent: 0 };
    p.count += 1;
    p.spent -= r.amount;
    map.set(r.payee.id, p);
  }
  const top = [...map.values()].sort((a, b) => b.count - a.count || b.spent - a.spent)[0];
  if (!top || top.count < 6) return null;
  return { ...top, yearly: Math.round((top.spent / 90) * 365) };
}

export type VitalLevel = "good" | "watch" | "bad";

export type CardState = {
  id: number;
  name: string;
  /** Positive, minor units. */
  debt: number;
  /** Annual %, null when the user has not set it. */
  rate: number | null;
  /** Interest of the next month if the revolving balance is not paid. */
  monthlyInterest: number;
};

/** Three answers about today: do I keep money, how long would it last, what does debt cost. */
export function vitalSigns(input: {
  rows: AnalyticsRow[];
  today: string;
  firstDay: string | null;
  /** Money available now (every account that is not a card). */
  liquid: number;
  cards: CardState[];
}) {
  const { rows, today, firstDay, liquid, cards } = input;
  const months = completeMonths(today, 6, firstDay).map((m) => sumFlows(rows, m));
  const n = months.length;
  const income = mean(months.map((m) => m.in));
  const spending = mean(months.map((m) => m.out));
  const financeCost = mean(months.map((m) => m.financeCost));

  const rate = n > 0 && income > 0 ? (income - spending) / income : null;
  const days = n > 0 && spending > 0 ? Math.floor((Math.max(0, liquid) / spending) * 30.4) : null;

  const debt = cards.reduce((s, c) => s + c.debt, 0);
  const interest = cards.reduce((s, c) => s + c.monthlyInterest, 0);
  const level = (ok: boolean, mid: boolean): VitalLevel => (ok ? "good" : mid ? "watch" : "bad");

  return {
    months: n,
    margin:
      n > 0
        ? {
            rate,
            income,
            spending,
            kept: income - spending,
            level: level(rate != null && rate >= 0.1, rate != null && rate >= 0),
          }
        : null,
    cushion: days == null ? null : { days, liquid, spending, level: level(days >= 90, days >= 30) },
    debt: {
      total: debt,
      monthlyInterest: interest,
      paidPerMonth: n > 0 ? financeCost : null,
      missingRate: cards.some((c) => c.debt > 0 && c.rate == null),
      level: level(debt === 0 || interest === 0, income > 0 && interest / income < 0.02),
    },
  };
}

export type Finding =
  | { kind: "gap"; spent: number; expected: number; income: number; gap: number }
  | { kind: "interest"; yearly: number; card: { id: number; name: string; rate: number } }
  | { kind: "up" | "down"; category: CategoryInfo; now: number; usual: number; driver: CategoryInfo | null }
  | { kind: "habit"; name: string; count: number; spent: number; yearly: number };

const MIN_CHANGE = 20_00;

/** What deserves a look this month, most pressing first. */
export function monthFindings(input: {
  rows: AnalyticsRow[];
  today: string;
  firstDay: string | null;
  cards: CardState[];
}): Finding[] {
  const { rows, today, firstDay, cards } = input;
  const base = { unit: "month" as const, range: monthRange(today.slice(0, 7)), today, firstDay };
  const month = periodAnalytics({ ...base, rows });
  const out: Finding[] = [];

  const expected = month.forecast?.out ?? month.now.out;
  if (month.now.in > 0 && expected > month.now.in) {
    out.push({
      kind: "gap",
      spent: month.now.out,
      expected,
      income: month.now.in,
      gap: expected - month.now.in,
    });
  }

  const interest = cards.reduce((s, c) => s + c.monthlyInterest, 0);
  const costly = cards
    .filter((c) => c.monthlyInterest > 0 && c.rate != null)
    .sort((a, b) => b.rate! - a.rate!)[0];
  if (costly) {
    out.push({
      kind: "interest",
      yearly: interest * 12,
      card: { id: costly.id, name: costly.name, rate: costly.rate! },
    });
  }

  // Obligations are left out: rent paid three days earlier is not news.
  const flexible = periodAnalytics({
    ...base,
    rows: rows.filter((r) => r.type !== "EXPENSE" || r.nature !== "DEBO"),
  });
  const changes = flexible.categories.flatMap((c) => {
    if (!c.info || c.usual == null) return [];
    const delta = c.now - c.usual;
    if (Math.abs(delta) < MIN_CHANGE || Math.abs(delta) < c.usual * 0.25) return [];
    const driver = [...c.children]
      .map((k) => ({ info: k.info, d: k.now - (k.usual ?? 0) }))
      .filter((k) => Math.sign(k.d) === Math.sign(delta) && Math.abs(k.d) >= Math.abs(delta) / 2)
      .sort((a, b) => Math.abs(b.d) - Math.abs(a.d))[0];
    return [{ category: c.info, now: c.now, usual: c.usual, driver: driver?.info ?? null, delta }];
  });
  const pick = (kind: "up" | "down", max: number) =>
    changes
      .filter((c) => (kind === "up" ? c.delta > 0 : c.delta < 0))
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
      .slice(0, max)
      .map(({ category, now, usual, driver }) => ({ kind, category, now, usual, driver }));

  out.push(...pick("up", 2));
  const habit = topHabit(rows, today);
  if (habit) out.push({ kind: "habit", ...habit });
  out.push(...pick("down", 1));
  return out;
}
