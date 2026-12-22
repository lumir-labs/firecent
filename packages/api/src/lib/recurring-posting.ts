import { db, type Recurring } from "@app/db";

export type RecFreq = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

export function normalizeDaysOfMonth(days: number[]): number[] {
  return [...new Set(days.filter((d) => d >= 1 && d <= 31))].sort(
    (a, b) => a - b,
  );
}

export function clampDay(year: number, month: number, day: number): Date {
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, daysInMonth)));
}

export function advanceDate(
  from: Date,
  frequency: RecFreq,
  interval: number,
  daysOfMonth: number[],
): Date {
  const step = Math.max(1, interval);
  const y = from.getUTCFullYear();
  const m = from.getUTCMonth();
  const d = from.getUTCDate();

  if (frequency === "DAILY") {
    return new Date(Date.UTC(y, m, d + step));
  }
  if (frequency === "WEEKLY") {
    return new Date(Date.UTC(y, m, d + 7 * step));
  }
  if (frequency === "YEARLY") {
    return clampDay(y + step, m, d);
  }
  // MONTHLY (supports single day [15], end-of-month [31], and multi-day [15, 31] / [1, 15])
  const days = normalizeDaysOfMonth(daysOfMonth);
  const effectiveDays = days.length > 0 ? days : [d];
  const daysInCurrent = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

  for (const target of effectiveDays) {
    const actual = Math.min(target, daysInCurrent);
    if (actual > d) {
      return new Date(Date.UTC(y, m, actual));
    }
  }

  return clampDay(y, m + step, effectiveDays[0]!);
}

/**
 * Calendar day used to decide what AUTO may post. Without a known timezone it
 * uses the westernmost one, so a record is never added before its day.
 */
export function autoToday(timeZone?: string | null, now = new Date()): Date {
  const format = (tz: string) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  let day: string;
  try {
    day = format(timeZone || "Etc/GMT+12");
  } catch {
    day = format("Etc/GMT+12");
  }
  return new Date(`${day}T00:00:00.000Z`);
}

export async function userToday(userId: string | null): Promise<Date> {
  const pref = userId
    ? await db.notificationPreference.findFirst({
        where: { userId },
        select: { timezone: true },
      })
    : null;
  return autoToday(pref?.timezone);
}

/**
 * Records the pending occurrence of a recurring and moves it to the next date.
 * Returns false when another request already handled that occurrence.
 */
export async function postOccurrence(
  rec: Recurring,
  opts: {
    amountMinor: number;
    recordDate: Date;
    accountId: number;
    transferAccountId: number | null;
    userId: string | null;
  },
): Promise<boolean> {
  const { amountMinor, recordDate, accountId, transferAccountId, userId } = opts;
  const dueDate = rec.nextDate ?? new Date();
  const nextDue = advanceDate(
    dueDate,
    rec.frequency,
    rec.interval,
    rec.daysOfMonth,
  );
  const finalNext = rec.endDate && nextDue > rec.endDate ? null : nextDue;

  return db.$transaction(async (tx) => {
    // Claim the occurrence first: only one caller can move this date forward.
    const claim = await tx.recurring.updateMany({
      where: { id: rec.id, nextDate: rec.nextDate, deletedAt: null },
      data: { nextDate: finalNext, updatedBy: userId },
    });
    if (claim.count === 0) return false;

    const shared = {
      organizationId: rec.organizationId,
      note: rec.name,
      recordDate,
      recordTime: new Date("1970-01-01T12:00:00.000Z"),
      recurringId: rec.id,
      createdBy: userId,
    };

    let recordId: number;
    if (rec.type === "TRANSFER" && transferAccountId) {
      const exit = await tx.record.create({
        data: {
          ...shared,
          accountId,
          transferAccountId,
          type: "TRANSFER",
          transfer: true,
          amount: -amountMinor,
        },
        select: { id: true },
      });
      await tx.record.create({
        data: {
          ...shared,
          accountId: transferAccountId,
          transferAccountId: accountId,
          type: "TRANSFER",
          transfer: true,
          transferGroupId: exit.id,
          amount: amountMinor,
        },
      });
      await tx.record.update({
        where: { id: exit.id },
        data: { transferGroupId: exit.id },
      });
      recordId = exit.id;
    } else {
      const created = await tx.record.create({
        data: {
          ...shared,
          accountId,
          categoryId: rec.categoryId,
          type: rec.type,
          amount: rec.type === "EXPENSE" ? -amountMinor : amountMinor,
        },
        select: { id: true },
      });
      recordId = created.id;
    }

    const decision = {
      amount: amountMinor,
      status: "CONFIRMED" as const,
      recordId,
      decidedBy: userId,
      decidedAt: new Date(),
    };
    await tx.recurringOccurrence.upsert({
      where: { recurringId_dueDate: { recurringId: rec.id, dueDate } },
      create: { recurringId: rec.id, dueDate, ...decision },
      update: decision,
    });
    return true;
  });
}

/** Upper bound per template and run, so a long outage cannot flood the books. */
const MAX_CATCH_UP = 24;

/** Records every AUTO occurrence that is due. Safe to run repeatedly. */
export async function postDueAutoRecurrings(
  orgId?: string,
): Promise<{ posted: number }> {
  const due = await db.recurring.findMany({
    where: {
      ...(orgId ? { organizationId: orgId } : {}),
      mode: "AUTO",
      isEstimate: false,
      pausedAt: null,
      deletedAt: null,
      // Widest possible "today" (UTC+14); the exact day is checked per user.
      nextDate: { lte: autoToday("Pacific/Kiritimati") },
    },
  });

  let posted = 0;
  for (const template of due) {
    try {
      const today = await userToday(template.createdBy);
      let rec: Recurring | null = template;

      for (let i = 0; i < MAX_CATCH_UP; i++) {
        if (!rec?.nextDate || rec.nextDate > today) break;

        // A removed or archived account leaves it pending for the user.
        const ids = [rec.accountId];
        if (rec.type === "TRANSFER" && rec.transferAccountId) {
          ids.push(rec.transferAccountId);
        }
        const usable = await db.bankAccount.count({
          where: {
            id: { in: ids },
            organizationId: rec.organizationId,
            deletedAt: null,
            archived: false,
          },
        });
        if (usable !== ids.length) break;

        const done = await postOccurrence(rec, {
          amountMinor: Math.abs(rec.amount),
          recordDate: rec.nextDate,
          accountId: rec.accountId,
          transferAccountId: rec.transferAccountId,
          userId: rec.createdBy,
        });
        if (!done) break;
        posted++;
        rec = await db.recurring.findUnique({ where: { id: rec.id } });
      }
    } catch (err) {
      // One broken template must not stop the rest.
      console.error(`[recurring] auto post failed for ${template.id}:`, err);
    }
  }
  return { posted };
}
