/**
 * Looking ahead: cash for the next days and card payoff. Pure and free of
 * imports, so the web runs the same math live while the user moves a control.
 * Amounts are in the unit the caller uses; nothing is rounded here.
 */

export type CashEvent = { date: string; amount: number };

const DAY_MS = 86_400_000;

/** Balance at the end of each day, today included, with a steady daily spend. */
export function projectBalance(input: {
  today: string;
  days: number;
  start: number;
  /** Everyday spending that no scheduled payment covers. Starts tomorrow. */
  dailySpend: number;
  events: CashEvent[];
}) {
  const { today, days, start, dailySpend, events } = input;
  const byDay = new Map<string, number>();
  for (const e of events) {
    // Overdue items weigh from today.
    const day = e.date < today ? today : e.date;
    byDay.set(day, (byDay.get(day) ?? 0) + e.amount);
  }
  const t0 = Date.parse(`${today}T00:00:00.000Z`);
  let balance = start;
  const points = Array.from({ length: days + 1 }, (_, i) => {
    const date = new Date(t0 + i * DAY_MS).toISOString().slice(0, 10);
    balance += (byDay.get(date) ?? 0) - (i > 0 ? dailySpend : 0);
    return { date, balance };
  });
  return {
    points,
    lowest: points.reduce((a, b) => (b.balance < a.balance ? b : a)),
    firstShort: points.find((p) => p.balance < 0) ?? null,
  };
}

export type PayoffCard = {
  id: number;
  debt: number;
  /** Annual %. */
  rate: number;
};

/** Local card minimum: 1/60 of the balance plus interest, at least 15. */
export const cardMinimum = (debt: number, rate: number) =>
  debt <= 0 ? 0 : Math.min(debt * (1 + rate / 1200), Math.max(15, debt / 60 + (debt * rate) / 1200));

export const totalMinimum = (cards: PayoffCard[]) =>
  cards.reduce((s, c) => s + cardMinimum(c.debt, c.rate), 0);

/**
 * Pays every minimum, then puts what is left on the highest rate. `monthly`
 * null pays only the minimums. Assumes no new purchases.
 * Returns null when the money does not cover the minimums or never ends.
 */
export function payoffPlan(cards: PayoffCard[], monthly: number | null) {
  const open = cards
    .filter((c) => c.debt > 0)
    .map((c) => ({ ...c }))
    .sort((a, b) => b.rate - a.rate || a.debt - b.debt);
  if (open.length === 0) return { months: 0, interest: 0, order: [] as { id: number; month: number }[] };
  if (monthly != null && monthly < totalMinimum(open) - 0.01) return null;

  let interest = 0;
  const order: { id: number; month: number }[] = [];
  for (let month = 1; month <= 600; month++) {
    const mins = open.map((c) => cardMinimum(c.debt, c.rate));
    let left = monthly == null ? 0 : monthly - mins.reduce((a, b) => a + b, 0);
    open.forEach((c, i) => {
      const cost = (c.debt * c.rate) / 1200;
      interest += cost;
      c.debt += cost - mins[i]!;
    });
    for (const c of open) {
      const extra = Math.max(0, Math.min(left, c.debt));
      c.debt -= extra;
      left -= extra;
    }
    for (const c of open) {
      if (c.debt <= 0.005 && !order.some((o) => o.id === c.id)) {
        c.debt = 0;
        order.push({ id: c.id, month });
      }
    }
    if (open.every((c) => c.debt === 0)) return { months: month, interest, order };
  }
  return null;
}
