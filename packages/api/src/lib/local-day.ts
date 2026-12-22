/** Calendar days as the user sees them, for columns that store an instant. */

function dayFormat(timeZone: string | null | undefined): Intl.DateTimeFormat {
  const options: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  };
  try {
    return new Intl.DateTimeFormat("en-CA", {
      ...options,
      timeZone: timeZone || "UTC",
    });
  } catch {
    return new Intl.DateTimeFormat("en-CA", { ...options, timeZone: "UTC" });
  }
}

function wallClock(format: Intl.DateTimeFormat, at: Date) {
  return Object.fromEntries(
    format.formatToParts(at).map((p) => [p.type, p.value]),
  );
}

/** Returns a function that gives the local "YYYY-MM-DD" of an instant. */
export function localDayOf(timeZone: string | null | undefined) {
  const format = dayFormat(timeZone);
  return (at: Date) => {
    const p = wallClock(format, at);
    return `${p.year}-${p.month}-${p.day}`;
  };
}

/** Instant at which a local day starts, `addDays` days after `iso`. */
export function localDayStart(
  iso: string,
  timeZone: string | null | undefined,
  addDays = 0,
): Date {
  const [y, m, d] = iso.split("-").map(Number);
  const wanted = Date.UTC(y!, m! - 1, d! + addDays);
  const format = dayFormat(timeZone);
  const offsetAt = (ms: number) => {
    const p = wallClock(format, new Date(ms));
    return (
      Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!) -
      ms
    );
  };
  // Twice: the first guess can fall on the other side of a clock change.
  const guess = wanted - offsetAt(wanted);
  return new Date(wanted - offsetAt(guess));
}
