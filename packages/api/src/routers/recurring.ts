import { TRPCError } from "@trpc/server";
import z from "zod";
import { db } from "@app/db";
import {
  advanceDate,
  clampDay,
  normalizeDaysOfMonth,
  postDueAutoRecurrings,
  postOccurrence,
  userToday,
  type RecFreq,
} from "../lib/recurring-posting";
import { p } from "../permissions";
import { protectedProcedure, requirePermission, router } from "../trpc";

const MINOR_UNIT = 100;

function requireOrg(orgId: string | null): string {
  if (!orgId) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "No active organization",
    });
  }
  return orgId;
}

/** First scheduled occurrence on or after `startDate`. */
function firstOccurrenceDate(
  start: Date,
  frequency: RecFreq,
  daysOfMonth: number[],
): Date {
  if (frequency !== "MONTHLY") return start;
  const days = normalizeDaysOfMonth(daysOfMonth);
  if (days.length === 0) return start;
  const y = start.getUTCFullYear();
  const m = start.getUTCMonth();
  const startDay = start.getUTCDate();
  const daysInThisMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

  for (const target of days) {
    const actual = Math.min(target, daysInThisMonth);
    if (actual >= startDay) {
      return new Date(Date.UTC(y, m, actual));
    }
  }
  return clampDay(y, m + 1, days[0]!);
}

function monthlyEquivalent(
  amountMinor: number,
  frequency: RecFreq,
  interval: number,
  daysOfMonth: number[],
): number {
  const step = Math.max(1, interval);
  if (frequency === "DAILY") return (amountMinor * 30.4375) / step;
  if (frequency === "WEEKLY") return (amountMinor * 52) / 12 / step;
  if (frequency === "YEARLY") return amountMinor / 12 / step;
  const occurrencesPerCycle = Math.max(1, normalizeDaysOfMonth(daysOfMonth).length);
  return (amountMinor * occurrencesPerCycle) / step;
}

function daysUntil(date: Date | null, now = new Date()): number | null {
  if (!date) return null;
  const todayUtc = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const targetUtc = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  return Math.round(
    (targetUtc.getTime() - todayUtc.getTime()) / (1000 * 60 * 60 * 24),
  );
}

export const recurringRouter = router({
  list: protectedProcedure
    .use(requirePermission(p.dashboard.basic))
    .query(async ({ ctx }) => {
      const orgId = requireOrg(ctx.orgId);
      const now = new Date();

      // Catch-up for installs without a scheduled cron.
      await postDueAutoRecurrings(orgId);

      const [templates, accounts, categories] = await Promise.all([
        db.recurring.findMany({
          where: { organizationId: orgId, deletedAt: null },
          orderBy: [{ nextDate: { sort: "asc", nulls: "last" } }, { name: "asc" }],
        }),
        db.bankAccount.findMany({
          where: { organizationId: orgId, deletedAt: null },
          select: { id: true, name: true, currency: true },
        }),
        db.category.findMany({
          where: { organizationId: orgId, deletedAt: null },
          select: {
            id: true,
            name: true,
            nameEn: true,
            nameEs: true,
            icon: true,
            color: true,
          },
        }),
      ]);

      const accMap = new Map(accounts.map((a) => [a.id, a]));
      const catMap = new Map(categories.map((c) => [c.id, c]));

      const curCount = new Map<string, number>();
      for (const a of accounts) {
        curCount.set(a.currency, (curCount.get(a.currency) ?? 0) + 1);
      }
      const currency =
        [...curCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "USD";

      const items = templates.map((r) => {
        const acc = accMap.get(r.accountId);
        const cat = r.categoryId ? catMap.get(r.categoryId) ?? null : null;
        const due = r.pausedAt ? null : daysUntil(r.nextDate, now);
        return {
          id: r.id,
          name: r.name,
          type: r.type,
          amount: Math.abs(r.amount) / MINOR_UNIT,
          isEstimate: r.isEstimate,
          currency: acc?.currency ?? currency,
          accountId: r.accountId,
          accountName: acc?.name ?? "Account",
          transferAccountId: r.transferAccountId,
          category: cat,
          mode: r.mode,
          frequency: r.frequency,
          interval: r.interval,
          daysOfMonth: r.daysOfMonth,
          startDate: r.startDate.toISOString().slice(0, 10),
          nextDate: r.nextDate ? r.nextDate.toISOString().slice(0, 10) : null,
          endDate: r.endDate ? r.endDate.toISOString().slice(0, 10) : null,
          paused: Boolean(r.pausedAt),
          dueInDays: due,
          note: r.note,
        };
      });

      const activeExpenses = items.filter(
        (i) => !i.paused && i.type === "EXPENSE",
      );
      const monthlyPaymentsTotal =
        activeExpenses.reduce(
          (s, i) =>
            s +
            monthlyEquivalent(
              Math.round(i.amount * MINOR_UNIT),
              i.frequency,
              i.interval,
              i.daysOfMonth,
            ),
          0,
        ) / MINOR_UNIT;

      const needsYou = items.filter(
        (i) => !i.paused && i.dueInDays != null && i.dueInDays <= 0,
      );
      const next7Days = items.filter(
        (i) => !i.paused && i.dueInDays != null && i.dueInDays > 0 && i.dueInDays <= 7,
      );
      const later = items.filter(
        (i) => !i.paused && i.dueInDays != null && i.dueInDays > 7,
      );

      return {
        currency,
        monthlyPaymentsTotal,
        activeExpenseCount: activeExpenses.length,
        needsYou,
        next7Days,
        later,
        items,
      };
    }),

  /** Confirmed and skipped occurrences, newest first. */
  history: protectedProcedure
    .use(requirePermission(p.dashboard.basic))
    .input(z.object({ id: z.number().int().positive().optional() }))
    .query(async ({ ctx, input }) => {
      const orgId = requireOrg(ctx.orgId);

      // Deleted templates stay in the history: their records still happened.
      const occurrences = await db.recurringOccurrence.findMany({
        where: {
          status: { in: ["CONFIRMED", "SKIPPED"] },
          recurring: {
            organizationId: orgId,
            ...(input.id !== undefined ? { id: input.id } : {}),
          },
        },
        orderBy: [{ dueDate: "desc" }, { id: "desc" }],
        take: 60,
        include: {
          recurring: {
            select: {
              id: true,
              name: true,
              type: true,
              accountId: true,
              categoryId: true,
            },
          },
        },
      });

      const recordIds = occurrences.flatMap((o) =>
        o.recordId ? [o.recordId] : [],
      );
      const [records, accounts, categories] = await Promise.all([
        db.record.findMany({
          where: { id: { in: recordIds }, organizationId: orgId },
          select: {
            id: true,
            accountId: true,
            amount: true,
            recordDate: true,
            deletedAt: true,
          },
        }),
        db.bankAccount.findMany({
          where: { organizationId: orgId },
          select: { id: true, name: true, currency: true },
        }),
        db.category.findMany({
          where: { organizationId: orgId },
          select: { id: true, icon: true, color: true },
        }),
      ]);
      const recordMap = new Map(records.map((r) => [r.id, r]));
      const accMap = new Map(accounts.map((a) => [a.id, a]));
      const catMap = new Map(categories.map((c) => [c.id, c]));

      return occurrences.map((o) => {
        const record = o.recordId ? recordMap.get(o.recordId) : undefined;
        const account = accMap.get(record?.accountId ?? o.recurring.accountId);
        const status: "CONFIRMED" | "SKIPPED" | "DELETED" =
          o.status === "SKIPPED"
            ? "SKIPPED"
            : !record || record.deletedAt
              ? "DELETED"
              : "CONFIRMED";
        return {
          id: o.id,
          recurringId: o.recurring.id,
          name: o.recurring.name,
          type: o.recurring.type,
          status,
          date: (record?.recordDate ?? o.dueDate).toISOString().slice(0, 10),
          // The record wins: it may have been edited after confirming.
          amount: Math.abs(record?.amount ?? o.amount) / MINOR_UNIT,
          currency: account?.currency ?? "USD",
          accountName: account?.name ?? "Account",
          category: o.recurring.categoryId
            ? (catMap.get(o.recurring.categoryId) ?? null)
            : null,
        };
      });
    }),

  create: protectedProcedure
    .use(requirePermission(p.dashboard.basic))
    .input(
      z.object({
        name: z.string().trim().min(1).max(100),
        type: z.enum(["EXPENSE", "INCOME", "TRANSFER"]).default("EXPENSE"),
        /** Positive amount in major units */
        amount: z.number().positive().max(20_000_000),
        isEstimate: z.boolean().default(false),
        accountId: z.number().int().positive(),
        transferAccountId: z.number().int().positive().nullish(),
        categoryId: z.number().int().positive().nullish(),
        mode: z.enum(["AUTO", "MANUAL"]).default("MANUAL"),
        frequency: z
          .enum(["DAILY", "WEEKLY", "MONTHLY", "YEARLY"])
          .default("MONTHLY"),
        interval: z.number().int().min(1).max(365).default(1),
        daysOfMonth: z
          .array(z.number().int().min(1).max(31))
          .max(4)
          .optional(),
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        endDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullish(),
        note: z.string().trim().max(300).nullish(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const orgId = requireOrg(ctx.orgId);
      const userId = ctx.session?.user.id ?? null;

      const acc = await db.bankAccount.findFirst({
        where: { id: input.accountId, organizationId: orgId, deletedAt: null },
        select: { id: true },
      });
      if (!acc) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid account" });
      }

      const start = new Date(`${input.startDate}T00:00:00.000Z`);
      const mode = input.isEstimate ? "MANUAL" : input.mode;
      const daysOfMonth =
        input.frequency === "MONTHLY"
          ? normalizeDaysOfMonth(
              input.daysOfMonth && input.daysOfMonth.length > 0
                ? input.daysOfMonth
                : [start.getUTCDate()],
            )
          : [];
      const firstNext = firstOccurrenceDate(start, input.frequency, daysOfMonth);
      // AUTO never writes into the past.
      if (mode === "AUTO" && firstNext < (await userToday(userId))) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Auto can't start in the past.",
        });
      }

      const created = await db.recurring.create({
        data: {
          organizationId: orgId,
          name: input.name,
          type: input.type,
          amount: Math.round(input.amount * MINOR_UNIT),
          isEstimate: input.isEstimate,
          accountId: input.accountId,
          transferAccountId:
            input.type === "TRANSFER" ? (input.transferAccountId ?? null) : null,
          categoryId: input.type !== "TRANSFER" ? (input.categoryId ?? null) : null,
          mode,
          frequency: input.frequency,
          interval: input.interval,
          daysOfMonth,
          startDate: start,
          nextDate: firstNext,
          endDate: input.endDate
            ? new Date(`${input.endDate}T00:00:00.000Z`)
            : null,
          note: input.note || null,
          createdBy: userId,
        },
        select: { id: true },
      });

      return { id: created.id };
    }),

  confirm: protectedProcedure
    .use(requirePermission(p.dashboard.basic))
    .input(
      z.object({
        id: z.number().int().positive(),
        /** Optional actual amount override in major units */
        amount: z.number().positive().max(20_000_000).optional(),
        date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        /** Optional override: the account the money actually moved from / into */
        accountId: z.number().int().positive().optional(),
        /** Optional override of the destination account (transfers only) */
        transferAccountId: z.number().int().positive().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const orgId = requireOrg(ctx.orgId);
      const userId = ctx.session?.user.id ?? null;

      const rec = await db.recurring.findFirst({
        where: { id: input.id, organizationId: orgId, deletedAt: null },
      });
      if (!rec) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Recurring not found" });
      }

      const accountId = input.accountId ?? rec.accountId;
      const transferAccountId =
        rec.type === "TRANSFER"
          ? (input.transferAccountId ?? rec.transferAccountId)
          : null;

      // Overrides must belong to the org and keep the template's currency,
      // because the amount is expressed in it.
      if (
        input.accountId !== undefined ||
        input.transferAccountId !== undefined
      ) {
        const ids = [rec.accountId, accountId];
        if (transferAccountId) ids.push(transferAccountId);
        const found = await db.bankAccount.findMany({
          where: { id: { in: ids }, organizationId: orgId },
          select: { id: true, currency: true, deletedAt: true },
        });
        const byId = new Map(found.map((a) => [a.id, a]));
        const currency = byId.get(rec.accountId)?.currency;
        const chosen = transferAccountId
          ? [accountId, transferAccountId]
          : [accountId];
        const invalid = chosen.some((id) => {
          const acc = byId.get(id);
          return !acc || acc.deletedAt || acc.currency !== currency;
        });
        if (invalid || accountId === transferAccountId) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid account" });
        }
      }

      const posted = await postOccurrence(rec, {
        amountMinor:
          input.amount != null
            ? Math.round(input.amount * MINOR_UNIT)
            : Math.abs(rec.amount),
        recordDate: input.date
          ? new Date(`${input.date}T00:00:00.000Z`)
          : (rec.nextDate ?? new Date()),
        accountId,
        transferAccountId,
        userId,
      });
      if (!posted) {
        throw new TRPCError({ code: "CONFLICT", message: "Already recorded" });
      }

      return { id: rec.id };
    }),

  skip: protectedProcedure
    .use(requirePermission(p.dashboard.basic))
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const orgId = requireOrg(ctx.orgId);
      const userId = ctx.session?.user.id ?? null;

      const rec = await db.recurring.findFirst({
        where: { id: input.id, organizationId: orgId, deletedAt: null },
      });
      if (!rec || !rec.nextDate) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Recurring not found" });
      }

      const nextDue = advanceDate(
        rec.nextDate,
        rec.frequency,
        rec.interval,
        rec.daysOfMonth,
      );
      const finalNext =
        rec.endDate && nextDue > rec.endDate ? null : nextDue;

      await db.$transaction(async (tx) => {
        await tx.recurringOccurrence.upsert({
          where: {
            recurringId_dueDate: { recurringId: rec.id, dueDate: rec.nextDate! },
          },
          create: {
            recurringId: rec.id,
            dueDate: rec.nextDate!,
            amount: rec.amount,
            status: "SKIPPED",
            decidedBy: userId,
            decidedAt: new Date(),
          },
          update: {
            status: "SKIPPED",
            decidedBy: userId,
            decidedAt: new Date(),
          },
        });
        await tx.recurring.update({
          where: { id: rec.id },
          data: { nextDate: finalNext, updatedBy: userId },
        });
      });

      return { id: rec.id };
    }),

  update: protectedProcedure
    .use(requirePermission(p.dashboard.basic))
    .input(
      z.object({
        id: z.number().int().positive(),
        mode: z.enum(["AUTO", "MANUAL"]).optional(),
        paused: z.boolean().optional(),
        amount: z.number().positive().max(20_000_000).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const orgId = requireOrg(ctx.orgId);
      const userId = ctx.session?.user.id ?? null;

      const rec = await db.recurring.findFirst({
        where: { id: input.id, organizationId: orgId, deletedAt: null },
      });
      if (!rec) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Recurring not found" });
      }
      if (input.mode === "AUTO" && rec.isEstimate) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Auto needs a fixed amount.",
        });
      }

      const today = await userToday(userId);
      const next = rec.nextDate;
      // Turning AUTO on must not record anything that is already due.
      if (input.mode === "AUTO" && rec.mode !== "AUTO" && next && next <= today) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Confirm or skip what is due first.",
        });
      }
      // Resuming with missed dates goes back to MANUAL instead of backfilling.
      const backToManual =
        input.paused === false &&
        rec.mode === "AUTO" &&
        next !== null &&
        next < today;

      await db.recurring.update({
        where: { id: rec.id },
        data: {
          ...(input.mode !== undefined ? { mode: input.mode } : {}),
          ...(backToManual ? { mode: "MANUAL" as const } : {}),
          ...(input.paused !== undefined
            ? { pausedAt: input.paused ? new Date() : null }
            : {}),
          ...(input.amount !== undefined
            ? { amount: Math.round(input.amount * MINOR_UNIT) }
            : {}),
          updatedBy: userId,
        },
      });
      return { id: rec.id, backToManual };
    }),

  delete: protectedProcedure
    .use(requirePermission(p.dashboard.basic))
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const orgId = requireOrg(ctx.orgId);
      const userId = ctx.session?.user.id ?? null;

      const rec = await db.recurring.findFirst({
        where: { id: input.id, organizationId: orgId, deletedAt: null },
        select: { id: true },
      });
      if (!rec) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Recurring not found" });
      }
      await db.recurring.update({
        where: { id: rec.id },
        data: { deletedAt: new Date(), deletedBy: userId },
      });
      return { id: rec.id };
    }),
});
