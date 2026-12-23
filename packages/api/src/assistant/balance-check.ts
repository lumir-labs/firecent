/** Finds why an account does not match the bank, comparing row by row. */
import { daysBetweenIso } from "./reconciliation";

export type BankRow = {
  date: string;
  amountMinor: number;
  description: string;
  offsets?: boolean | null;
};

export type LedgerRow = {
  id: number;
  date: string | null;
  amountMinor: number;
  label: string;
};

export type BalanceCheck = {
  matched: number;
  /**
   * In the statement, not in Firecent. `similar` is a record with the same
   * amount from before the statement: maybe this one with a wrong date.
   */
  missing: (BankRow & { similar: LedgerRow | null })[];
  /** In Firecent within the statement's dates, not in the statement. */
  extra: LedgerRow[];
  /** Same amount and day, opposite sign. */
  wrongSign: { bank: BankRow; record: LedgerRow }[];
  /** Same amount on another day of the statement. The balance is the same. */
  otherDate: { bank: BankRow; record: LedgerRow }[];
  /** Rows that cancel each other out: nothing to record. */
  offsetting: number;
  /** Dated after the statement ends, so the bank may not show them yet. */
  after: LedgerRow[];
  /** What missing, extra and wrong signs add up to (minor units). */
  explainedMinor: number;
  afterMinor: number;
};

const NEAR_DAYS = 3;
const FAR_DAYS = 120;

export function checkAgainstStatement(
  bank: BankRow[],
  ledger: LedgerRow[],
): BalanceCheck {
  const dates = bank.map((b) => b.date).sort();
  const from = dates[0] ?? "9999-12-31";
  const to = dates.at(-1) ?? "0000-01-01";
  const free = new Set(ledger);
  let open = [...bank];

  /** Pairs what is left, nearest date first. */
  const pair = (
    maxDays: number,
    sign: 1 | -1,
    allowed: (r: LedgerRow) => boolean = () => true,
  ) => {
    const options = open.flatMap((b) =>
      [...free].flatMap((r) => {
        if (r.amountMinor !== b.amountMinor * sign || !r.date || !allowed(r)) {
          return [];
        }
        const days = daysBetweenIso(r.date, b.date);
        return days <= maxDays ? [{ bank: b, record: r, days }] : [];
      }),
    );
    options.sort((x, y) => x.days - y.days);
    const done = new Set<BankRow>();
    const pairs: { bank: BankRow; record: LedgerRow }[] = [];
    for (const o of options) {
      if (done.has(o.bank) || !free.has(o.record)) continue;
      done.add(o.bank);
      free.delete(o.record);
      pairs.push({ bank: o.bank, record: o.record });
    }
    open = open.filter((b) => !done.has(b));
    return pairs;
  };

  const matched = pair(NEAR_DAYS, 1).length;
  const offsetting = open.filter((b) => b.offsets);
  // A pair recorded by halves does change the balance: keep it in sight.
  const offsetNet = offsetting.reduce((s, b) => s + b.amountMinor, 0);
  if (offsetNet === 0) open = open.filter((b) => !b.offsets);
  const wrongSign = pair(NEAR_DAYS, -1);
  const otherDate = pair(FAR_DAYS, 1, (r) => r.date! >= from && r.date! <= to);

  const rest = [...free].filter((r) => r.date);
  const extra = rest.filter((r) => r.date! >= from && r.date! <= to);
  const after = rest.filter((r) => r.date! > to);
  const net = (rows: { amountMinor: number }[]) =>
    rows.reduce((s, r) => s + r.amountMinor, 0);
  return {
    matched,
    missing: open.map((b) => ({
      ...b,
      similar:
        rest.find(
          (r) =>
            r.date! < from &&
            r.amountMinor === b.amountMinor &&
            daysBetweenIso(r.date!, b.date) <= FAR_DAYS,
        ) ?? null,
    })),
    extra,
    wrongSign,
    otherDate,
    offsetting: offsetNet === 0 ? offsetting.length : 0,
    after,
    explainedMinor:
      net(open) -
      net(extra) +
      wrongSign.reduce((s, w) => s + w.bank.amountMinor * 2, 0),
    afterMinor: net(after),
  };
}

type Suspect = {
  record: LedgerRow;
  reason: "REMOVE_IT" | "WRONG_SIGN" | "REPEATED";
};

/** Without a statement: records that alone would explain the difference. */
export function suspectsFor(
  ledger: LedgerRow[],
  differenceMinor: number,
): Suspect[] {
  if (differenceMinor === 0) return [];
  return ledger.flatMap((r): Suspect[] => {
    if (r.amountMinor * -2 === differenceMinor) {
      return [{ record: r, reason: "WRONG_SIGN" }];
    }
    if (r.amountMinor !== -differenceMinor) return [];
    const twin = ledger.some(
      (o) =>
        o.id !== r.id &&
        o.amountMinor === r.amountMinor &&
        o.date &&
        r.date &&
        daysBetweenIso(o.date, r.date) <= NEAR_DAYS,
    );
    return [{ record: r, reason: twin ? "REPEATED" : "REMOVE_IT" }];
  });
}
