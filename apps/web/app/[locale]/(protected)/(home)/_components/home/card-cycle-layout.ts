/**
 * Geometry of the card cycle ladder. Pure and width-agnostic: positions are CSS
 * `calc()` strings and label rules are in days, so nothing is measured in JS.
 */

/** Half the track height (18px). Day 0 sits at the center of the round cap. */
export const CAP_PX = 9;

/** Rows visible on the shared scale: 30 days, or 20% past the last date so its label fits. */
export function getWindowDays(days: (number | null)[]): number {
  const last = Math.max(0, ...days.map((d) => d ?? 0));
  return Math.max(30, Math.ceil(last * 1.2));
}

/** Center of `day` on the track, as a CSS length. */
export function dayPosition(day: number, windowDays: number): string {
  return `calc(${CAP_PX}px + (100% - ${CAP_PX * 2}px) * ${day / windowDays})`;
}

/** Width of a bar whose round end is centered on `day`. */
export function barWidth(day: number, windowDays: number): string {
  return `calc(${CAP_PX * 2}px + (100% - ${CAP_PX * 2}px) * ${day / windowDays})`;
}

export type LaneLayout = {
  /** Inside the bar, right after it, or after the cutoff ring. */
  payment: "inside" | "after" | "after-cutoff";
  /** Side of the ring that holds the cutoff text; "bare" hides it. */
  cutoff: "right" | "left" | "bare";
};

/**
 * Keeps both labels of a lane apart. Thresholds assume the narrowest phone
 * track (244px, ~7.5px per day in a 30-day window) and grow with the window.
 */
export function getLaneLayout({
  due,
  cutoff,
  alert,
  windowDays,
}: {
  due: number | null;
  cutoff: number | null;
  /** The payment label is an alert badge, which sits outside the bar. */
  alert: boolean;
  windowDays: number;
}): LaneLayout {
  const scale = windowDays / 30;
  // A due-today bar is just the round cap: no room for text inside.
  const outside = alert || due === 0;

  if (due == null || cutoff == null) {
    return { payment: outside ? "after" : "inside", cutoff: "right" };
  }

  if (cutoff > due) {
    // Windows over 30 days: a next-day cutoff would touch the text in the bar.
    if (cutoff - due < scale) return { payment: "after-cutoff", cutoff: "bare" };
    if (!outside) return { payment: "inside", cutoff: "right" };
    if (cutoff - due >= (due === 0 ? 8 : 5) * scale) {
      return { payment: "after", cutoff: "right" };
    }
    return due === 0
      ? { payment: "after-cutoff", cutoff: "bare" }
      : { payment: "inside", cutoff: "right" };
  }

  // The cutoff ring sits on top of the bar.
  const behind = due - cutoff;
  const payment = outside || behind < 5 * scale ? "after" : "inside";
  // "Today" is wider than a day count.
  const room =
    ((payment === "after" ? 4 : 8) + (cutoff === 0 ? 2 : 0)) * scale;
  if (behind >= room) return { payment, cutoff: "right" };
  return { payment, cutoff: cutoff >= 4 * scale ? "left" : "bare" };
}
