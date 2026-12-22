/** Pure text and amount matching for the assistant's record search. */

export function normalizeName(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        prev[j]! + 1,
        row[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = row;
  }
  return prev[b.length]!;
}

/** Typos allowed for a word: none when short, one from 5 letters, two from 8. */
function allowedTypos(word: string): number {
  return word.length >= 8 ? 2 : word.length >= 5 ? 1 : 0;
}

export function isSameName(a: string, b: string): boolean {
  const x = normalizeName(a);
  const y = normalizeName(b);
  if (!x || !y) return false;
  return x === y || editDistance(x, y) <= Math.min(1, allowedTypos(x));
}

export type NameMatches<T> = { items: T[]; fuzzy: boolean };

/**
 * Items whose name contains the query (ignoring case and accents). Only when
 * none does, items with a similar spelling, flagged as `fuzzy`.
 */
export function matchNames<T extends { names: (string | null | undefined)[] }>(
  query: string,
  items: T[],
): NameMatches<T> {
  const q = normalizeName(query);
  if (!q) return { items: [], fuzzy: false };
  const normalized = items.map((item) => ({
    item,
    names: item.names.map((n) => normalizeName(n ?? "")).filter(Boolean),
  }));

  const direct = normalized.filter((n) => n.names.some((x) => x.includes(q)));
  if (direct.length > 0) {
    return { items: direct.map((n) => n.item), fuzzy: false };
  }

  const words = q.split(" ");
  const similar = normalized.filter((n) =>
    n.names.some((name) => {
      const nameWords = name.split(" ");
      return words.every((w) =>
        nameWords.some(
          (nw) =>
            editDistance(w, nw) <= Math.min(allowedTypos(w), allowedTypos(nw)),
        ),
      );
    }),
  );
  return { items: similar.map((n) => n.item), fuzzy: similar.length > 0 };
}

/** Numbers from a model may arrive as text: "45.5", "$1,200.00". */
export function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const clean = value.replace(/[^0-9.-]/g, "");
  if (!/\d/.test(clean)) return null;
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
}

export function toMinor(value: unknown): number | null {
  const n = toNumber(value);
  return n === null ? null : Math.round(n * 100);
}

export function toIsoDate(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value)
    ? value
    : null;
}

/** "Close" amounts: within 10 %, and never less than one unit either way. */
export function nearRange(amountMinor: number): { min: number; max: number } {
  const abs = Math.abs(amountMinor);
  const tolerance = Math.max(100, Math.round(abs * 0.1));
  return { min: Math.max(1, abs - tolerance), max: abs + tolerance };
}

/** Closest amount first; ties keep their order (newest first). */
export function sortByCloseness<T extends { amount: number }>(
  rows: T[],
  amountMinor: number,
): T[] {
  const target = Math.abs(amountMinor);
  return rows
    .map((row, i) => ({ row, i, d: Math.abs(Math.abs(row.amount) - target) }))
    .sort((a, b) => a.d - b.d || a.i - b.i)
    .map((x) => x.row);
}

/** Local date and time for an IANA zone; UTC when the zone is missing or wrong. */
export function localNow(
  timeZone: string | null | undefined,
  now = new Date(),
): { date: string; time: string } {
  const format = (tz: string) => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts(now)
        .map((p) => [p.type, p.value]),
    );
    return {
      date: `${parts.year}-${parts.month}-${parts.day}`,
      time: `${parts.hour}:${parts.minute}`,
    };
  };
  try {
    return format(timeZone || "UTC");
  } catch {
    return format("UTC");
  }
}
