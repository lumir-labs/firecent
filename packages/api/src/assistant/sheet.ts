/**
 * Reads the transaction table of a bank spreadsheet or CSV with code. Copying
 * rows is not a job for a language model: it skips some and guesses signs from
 * the wording. The model only says who each merchant is.
 */
import { normalizeName } from "./search";
import type { RawExtractedTransaction, RawStatementExtract } from "./types";

export type SheetRow = {
  date: string;
  time: string | null;
  description: string;
  /** Signed minor units: + came in, − went out. From the column, never the text. */
  amountMinor: number;
  balance: number | null;
  reference: string | null;
};

export type SheetReading = {
  rows: SheetRow[];
  /** Every line that is not a transaction: titles, limits, balances. */
  otherLines: string[];
};

/** What the model adds about the merchant of one or more rows. */
export type MerchantHint = {
  payeeId?: number | null;
  payeeName?: string | null;
  categoryId?: number | null;
  type?: "EXPENSE" | "INCOME" | "TRANSFER" | null;
};

const DATE = /^(fecha|date|fec)\b/;
const POSTED = /\b(aplicad[ao]|valor|posted|posting|proceso|contable)\b/;
const TIME = /^(hora|time)\b/;
const DEBIT =
  /^(cargos?|debitos?|debe|retiros?|egresos?|salidas?|debits?|charges?|withdrawals?|money out|paid out)\b/;
const CREDIT =
  /^(abonos?|creditos?|haber|depositos?|ingresos?|entradas?|credits?|deposits?|payments?|money in|paid in)\b/;
const BALANCE = /^(saldo|balance)\b/;
const REFERENCE = /^(autorizacion|n[ou]? autorizacion|referencia|documento|comprobante|authorization|reference|ref)\b/;
const TEXT =
  /^(concepto|descripcion|detalle|establecimiento|comercio|transaccion|movimiento|description|details?|merchant|payee|memo)\b/;

/** "1,897.71", "$ 1.897,71", "(42.50)". Null when it is not a number. */
export function parseSheetNumber(raw: string): number | null {
  let s = raw.replace(/[^\d.,()\-−]/g, "").replace("−", "-");
  if (!/\d/.test(s) || /[a-z]{4,}/i.test(raw)) return null;
  const negative = /^\(.*\)$/.test(s) || s.startsWith("-") || s.endsWith("-");
  s = s.replace(/[()-]/g, "");
  const comma = s.lastIndexOf(",");
  const dot = s.lastIndexOf(".");
  const last = Math.max(comma, dot);
  if (last >= 0) {
    const both = comma >= 0 && dot >= 0;
    const repeated = s.split(s[last]!).length > 2;
    // One kind of separator followed by three digits groups thousands.
    const groups = !both && (repeated || (comma >= 0 && s.length - last === 4));
    s = groups
      ? s.replace(/[.,]/g, "")
      : `${s.slice(0, last).replace(/[.,]/g, "")}.${s.slice(last + 1)}`;
  }
  const n = Number(s);
  return Number.isFinite(n) ? (negative ? -n : n) : null;
}

/** Whether a text contains an amount, in any format and ignoring its sign. */
export function mentionsAmount(text: string, amount: number): boolean {
  const cents = Math.round(Math.abs(amount) * 100);
  return (text.match(/\d[\d.,]*/g) ?? []).some((raw) => {
    const n = parseSheetNumber(raw.replace(/[.,]+$/, ""));
    return n != null && Math.round(n * 100) === cents;
  });
}

/** "Saldo actual: $2,013.03". Null when missing, or when several differ. */
export function parseCurrentBalance(text: string): number | null {
  const found = new Set<number>();
  for (const m of text.matchAll(
    /(?:saldo actual|current balance)[^\d\n]{0,24}(\d[\d.,]*)/gi,
  )) {
    const n = parseSheetNumber(m[1]!.replace(/[.,]+$/, ""));
    if (n != null) found.add(n);
  }
  return found.size === 1 ? [...found][0]! : null;
}

type DayParts = { a: number; b: number; year: number; iso: boolean };

function dayParts(raw: string): DayParts | null {
  const s = raw.trim();
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ]|$)/.exec(s);
  if (iso) return { year: +iso[1]!, a: +iso[2]!, b: +iso[3]!, iso: true };
  const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:\s|$)/.exec(s);
  if (!m) return null;
  const year = +m[3]! < 100 ? 2000 + +m[3]! : +m[3]!;
  return { a: +m[1]!, b: +m[2]!, year, iso: false };
}

function toIso(p: DayParts, dayFirst: boolean): string | null {
  const month = p.iso || !dayFirst ? p.a : p.b;
  const day = p.iso || !dayFirst ? p.b : p.a;
  const d = new Date(Date.UTC(p.year, month - 1, day));
  if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return d.toISOString().slice(0, 10);
}

/**
 * Null when the table is not one this can read without guessing (no separate
 * in/out columns, dates that could be day or month first): the model reads it.
 */
export function readStatementSheet(text: string): SheetReading | null {
  type Columns = {
    date: number;
    time: number;
    debit: number;
    credit: number;
    balance: number;
    reference: number;
    text: number[];
  };
  type Draft = {
    day: DayParts;
    time: string | null;
    description: string;
    debit: number;
    credit: number;
    balance: number | null;
    reference: string | null;
  };
  const drafts: Draft[] = [];
  const otherLines: string[] = [];
  let cols: Columns | null = null;

  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (line.startsWith("--- Sheet:")) {
      cols = null;
      otherLines.push(line);
      continue;
    }
    const cells = line.split("\t").map((c) => c.trim());
    const names = cells.map(normalizeName);
    const find = (re: RegExp) => names.findIndex((n) => re.test(n));
    const debit = find(DEBIT);
    const credit = find(CREDIT);
    const dates = names.flatMap((n, i) => (DATE.test(n) ? [i] : []));
    const texts = names.flatMap((n, i) => (TEXT.test(n) ? [i] : []));
    if (debit >= 0 && credit >= 0 && dates.length > 0 && texts.length > 0) {
      cols = {
        date: dates.find((i) => !POSTED.test(names[i]!)) ?? dates[0]!,
        time: find(TIME),
        debit,
        credit,
        balance: find(BALANCE),
        reference: find(REFERENCE),
        text: texts,
      };
      continue;
    }
    if (!cols) {
      otherLines.push(line);
      continue;
    }
    const at = (i: number) => (i >= 0 ? (cells[i] ?? "") : "");
    const rawDebit = at(cols.debit);
    const rawCredit = at(cols.credit);
    const day = dayParts(at(cols.date));
    if (!day) {
      // Something dated but unreadable next to an amount could be a lost row.
      if (/\d/.test(at(cols.date)) && /[1-9]/.test(rawDebit + rawCredit)) return null;
      otherLines.push(line);
      continue;
    }
    const d = rawDebit ? parseSheetNumber(rawDebit) : 0;
    const c = rawCredit ? parseSheetNumber(rawCredit) : 0;
    if (d == null || c == null) return null;
    if (d === 0 && c === 0) continue;
    const time = /^(\d{1,2}):(\d{2})/.exec(at(cols.time));
    drafts.push({
      day,
      time: time ? `${time[1]!.padStart(2, "0")}:${time[2]}` : null,
      // The longest text is the least abbreviated one.
      description:
        cols.text
          .map(at)
          .sort((x, y) => y.length - x.length)[0]!
          .replace(/\s+/g, " ") || "—",
      debit: d,
      credit: c,
      balance: at(cols.balance) ? parseSheetNumber(at(cols.balance)) : null,
      reference: at(cols.reference) || null,
    });
  }
  if (drafts.length === 0) return null;

  const loose = drafts.filter((r) => !r.day.iso);
  const dayFirst = loose.some((r) => r.day.a > 12);
  const monthFirst = loose.some((r) => r.day.b > 12);
  if (loose.length > 0 && dayFirst === monthFirst) return null;

  // Some banks print the "out" column in negative: the column already says it.
  const sign = (values: number[]) =>
    values.some((v) => v < 0) && !values.some((v) => v > 0) ? -1 : 1;
  const debitSign = sign(drafts.map((r) => r.debit));
  const creditSign = sign(drafts.map((r) => r.credit));

  const rows: SheetRow[] = [];
  for (const r of drafts) {
    const date = toIso(r.day, dayFirst);
    if (!date) return null;
    rows.push({
      date,
      time: r.time,
      description: r.description.slice(0, 300),
      amountMinor: Math.round((r.credit * creditSign - r.debit * debitSign) * 100),
      balance: r.balance,
      reference: r.reference,
    });
  }
  return { rows, otherLines };
}

/** Distinct merchants, in order: the model refers to them by position. */
export function sheetMerchants(rows: SheetRow[]) {
  const found = new Map<string, { description: string; in: number; out: number }>();
  for (const r of rows) {
    const key = normalizeName(r.description);
    const m = found.get(key) ?? { description: r.description, in: 0, out: 0 };
    if (r.amountMinor > 0) m.in += 1;
    else m.out += 1;
    found.set(key, m);
  }
  return [...found.entries()].map(([key, m]) => ({ key, ...m }));
}

/** What the model reads in place of the raw table. */
export function describeSheet(reading: SheetReading): string {
  return [
    ...reading.otherLines,
    "",
    `[The server already read the ${reading.rows.length} transactions, with their dates, amounts and signs. Do not transcribe them: call the statement tool without \`transactions\`, and fill \`merchants\` using the number of each line below.]`,
    ...sheetMerchants(reading.rows).map(
      (m, i) => `${i + 1}|${m.description}|${m.out} out|${m.in} in`,
    ),
  ].join("\n");
}

/**
 * Indexes of rows that undo each other: same day, same reference, opposite
 * amounts. Banks print installment plans this way; they never move the balance.
 */
export function findOffsets(rows: SheetRow[]): Set<number> {
  const offsets = new Set<number>();
  rows.forEach((row, i) => {
    if (offsets.has(i) || !row.reference) return;
    const j = rows.findIndex(
      (o, k) =>
        k > i &&
        !offsets.has(k) &&
        o.reference === row.reference &&
        o.date === row.date &&
        o.amountMinor === -row.amountMinor,
    );
    if (j >= 0) offsets.add(i).add(j);
  });
  return offsets;
}

/** The model's metadata with the rows the code read. */
export function applySheet(
  extract: RawStatementExtract,
  reading: SheetReading,
  hints: Map<number, MerchantHint>,
  isCard: boolean,
  /**
   * The message and the other files, where a balance can also be. Null when one
   * of them is an image only the model has seen.
   */
  otherText: string | null = "",
): RawStatementExtract {
  const position = new Map(
    sheetMerchants(reading.rows).map((m, i) => [m.key, i + 1]),
  );
  const offsets = findOffsets(reading.rows);
  const transactions = reading.rows.map((r, i): RawExtractedTransaction => {
    const hint = hints.get(position.get(normalizeName(r.description))!);
    const isIn = r.amountMinor > 0;
    // The hint is per merchant; the column still decides in or out.
    const type =
      hint?.type === "TRANSFER" || (isIn && isCard && hint?.type !== "INCOME")
        ? "TRANSFER"
        : isIn
          ? "INCOME"
          : "EXPENSE";
    return {
      date: r.date,
      time: r.time,
      description: r.description,
      amount: Math.abs(r.amountMinor) / 100,
      direction: isIn ? "IN" : "OUT",
      type,
      payeeId: type === "TRANSFER" ? null : hint?.payeeId,
      payeeName: type === "TRANSFER" ? null : hint?.payeeName,
      categoryId: type === "TRANSFER" ? null : hint?.categoryId,
      runningBalance: r.balance,
      offsets: offsets.has(i),
    };
  });

  // A balance has to be written somewhere; models also make them up.
  const printed = new Set(
    [
      ...reading.otherLines.flatMap((l) => l.split("\t")).map(parseSheetNumber),
      ...reading.rows.map((r) => r.balance),
    ].flatMap((n) => (n == null ? [] : [Math.round(Math.abs(n) * 100)])),
  );
  const ifPrinted = (n: number | null | undefined) =>
    n != null &&
    (otherText == null ||
      printed.has(Math.round(Math.abs(n) * 100)) ||
      mentionsAmount(otherText, n))
      ? n
      : null;
  const dates = reading.rows.map((r) => r.date).sort();
  return {
    ...extract,
    transactions,
    periodFrom: dates[0],
    periodTo: dates.at(-1),
    openingBalance: null,
    // Models confuse it with the balance at the last cutoff.
    closingBalance:
      parseCurrentBalance(otherText ?? "") ?? ifPrinted(extract.closingBalance),
    availableBalance: ifPrinted(extract.availableBalance),
    // Nothing to check the reading against: no row was copied by a model.
    statementTotalCharges: null,
    statementTotalCredits: null,
    balanceConvention: isCard ? "CREDIT_DEBT_POSITIVE" : extract.balanceConvention,
    readByCode: true,
  };
}
