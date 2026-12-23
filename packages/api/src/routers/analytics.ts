import { TRPCError } from "@trpc/server";
import z from "zod";
import { db } from "@app/db";
import {
  addDays,
  biggestExpenses,
  everydaySpend,
  historyStart,
  monthFindings,
  monthlyHistory,
  monthRange,
  periodAnalytics,
  rangeDays,
  spendingCalendar,
  vitalSigns,
  type AnalyticsRow,
  type CardState,
} from "../lib/analytics";
import { summarizeCardInstallments } from "../lib/card-cycle";
import { advanceDate } from "../lib/recurring-posting";
import { p } from "../permissions";
import {
  createCallerFactory,
  protectedProcedure,
  requirePermission,
  router,
} from "../trpc";
import { dashboardRouter } from "./dashboard";

const createDashboardCaller = createCallerFactory(dashboardRouter);
const OUTLOOK_DAYS = 30;

const MINOR_UNIT = 100;
const major = (minor: number) => minor / MINOR_UNIT;
const majorOrNull = (minor: number | null) => (minor == null ? null : major(minor));

const isoDay = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/)
  .refine((s) => {
    const t = Date.parse(`${s}T00:00:00.000Z`);
    return !Number.isNaN(t) && new Date(t).toISOString().startsWith(s);
  }, "Invalid date");

const categorySelect = {
  id: true,
  name: true,
  nameEn: true,
  nameEs: true,
  icon: true,
  color: true,
} as const;

function requireOrg(orgId: string | null): string {
  if (!orgId) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "No active organization",
    });
  }
  return orgId;
}

/** Accounts in the Space's main currency, and their records since `start`. */
async function loadHistory(orgId: string, start: string) {
  const all = await db.bankAccount.findMany({
    where: {
      organizationId: orgId,
      deletedAt: null,
      archived: false,
      excludeFromStats: false,
    },
    select: { id: true, name: true, type: true, currency: true, interestRate: true },
  });
  const byCurrency = new Map<string, number>();
  for (const a of all) byCurrency.set(a.currency, (byCurrency.get(a.currency) ?? 0) + 1);
  const currency = [...byCurrency.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "USD";
  const accounts = all.filter((a) => a.currency === currency);

  const where = {
    organizationId: orgId,
    deletedAt: null,
    accountId: { in: accounts.map((a) => a.id) },
  };
  const from = new Date(`${start}T00:00:00.000Z`);
  const [first, before, records] = await Promise.all([
    db.record.aggregate({ where, _min: { recordDate: true } }),
    db.record.groupBy({
      by: ["accountId"],
      where: { ...where, OR: [{ recordDate: { lt: from } }, { recordDate: null }] },
      _sum: { amount: true },
    }),
    db.record.findMany({
      where: { ...where, recordDate: { gte: from } },
      select: {
        type: true,
        transfer: true,
        excludeFromStats: true,
        amount: true,
        accountId: true,
        recordDate: true,
        spendingNature: true,
        category: {
          select: {
            ...categorySelect,
            spendingNature: true,
            parent: { select: categorySelect },
          },
        },
        payee: { select: { id: true, name: true } },
      },
    }),
  ]);

  const rows: AnalyticsRow[] = records.map((r) => ({
    date: r.recordDate!.toISOString().slice(0, 10),
    type: r.type,
    amount: r.amount,
    accountId: r.accountId,
    ignored: r.transfer || r.type === "TRANSFER" || r.excludeFromStats,
    nature: r.spendingNature ?? r.category?.spendingNature ?? "NECESITO",
    category: r.category,
    parent: r.category?.parent ?? null,
    payee: r.payee,
  }));

  return {
    currency,
    accounts,
    rows,
    firstDay: first._min.recordDate?.toISOString().slice(0, 10) ?? null,
    opening: new Map(before.map((b) => [b.accountId, b._sum.amount ?? 0])),
  };
}

export const analyticsRouter = router({
  /** Where the money stands today. Does not depend on the period on screen. */
  today: protectedProcedure
    .use(requirePermission(p.dashboard.basic))
    .input(z.object({ today: isoDay }))
    .query(async ({ ctx, input }) => {
      const orgId = requireOrg(ctx.orgId);
      const { today } = input;
      const month = monthRange(today.slice(0, 7));
      const [history, installments] = await Promise.all([
        loadHistory(orgId, historyStart("month", month, today)),
        db.cardInstallment.findMany({ where: { organizationId: orgId, deletedAt: null } }),
      ]);
      const { currency, accounts, rows, firstDay, opening } = history;

      const balances = new Map(opening);
      for (const r of rows) {
        if (r.date <= today) {
          balances.set(r.accountId, (balances.get(r.accountId) ?? 0) + r.amount);
        }
      }
      let liquid = 0;
      const cards: CardState[] = [];
      for (const a of accounts) {
        const balance = balances.get(a.id) ?? 0;
        if (a.type !== "CREDIT_CARD") {
          liquid += balance;
          continue;
        }
        const debt = Math.max(0, -balance);
        const plans = summarizeCardInstallments(
          major(debt),
          installments
            .filter((i) => i.accountId === a.id)
            .map((i) => ({
              totalAmount: major(i.totalAmount),
              totalInstallments: i.totalInstallments,
              paidInstallments: i.paidInstallments,
              monthlyAmount: major(i.monthlyAmount),
              interestRate: i.interestRate,
              includedInBalance: i.includedInBalance,
            })),
        );
        const monthly =
          (plans.revolvingDebt * (a.interestRate ?? 0)) / 100 / 12 + plans.monthlyInterest;
        cards.push({
          id: a.id,
          name: a.name,
          debt,
          rate: a.interestRate,
          monthlyInterest: Math.round(monthly * MINOR_UNIT),
        });
      }

      const v = vitalSigns({ rows, today, firstDay, liquid, cards });
      return {
        currency,
        hasHistory: firstDay != null,
        months: v.months,
        margin: v.margin && {
          ...v.margin,
          income: major(v.margin.income),
          spending: major(v.margin.spending),
          kept: major(v.margin.kept),
        },
        cushion: v.cushion && {
          ...v.cushion,
          liquid: major(v.cushion.liquid),
          spending: major(v.cushion.spending),
        },
        debt: {
          ...v.debt,
          total: major(v.debt.total),
          monthlyInterest: major(v.debt.monthlyInterest),
          paidPerMonth: majorOrNull(v.debt.paidPerMonth),
        },
        findings: monthFindings({ rows, today, firstDay, cards }).map((f) => {
          switch (f.kind) {
            case "gap":
              return {
                ...f,
                spent: major(f.spent),
                expected: major(f.expected),
                income: major(f.income),
                gap: major(f.gap),
              };
            case "interest":
              return { ...f, yearly: major(f.yearly) };
            case "habit":
              return { ...f, spent: major(f.spent), yearly: major(f.yearly) };
            default:
              return { ...f, now: major(f.now), usual: major(f.usual) };
          }
        }),
      };
    }),

  /** What the next 30 days bring, and the state of each card. */
  outlook: protectedProcedure
    .use(requirePermission(p.dashboard.basic))
    .input(z.object({ today: isoDay }))
    .query(async ({ ctx, input }) => {
      const orgId = requireOrg(ctx.orgId);
      const { today } = input;
      const until = addDays(today, OUTLOOK_DAYS);
      // Home first: it posts due automatic payments, and already knows every
      // card's due date, minimum and statement balance.
      const home = await createDashboardCaller(ctx).home();
      const [history, recurrings, debts] = await Promise.all([
        loadHistory(orgId, historyStart("month", monthRange(today.slice(0, 7)), today)),
        db.recurring.findMany({
          where: { organizationId: orgId, deletedAt: null, pausedAt: null, nextDate: { not: null } },
        }),
        db.debt.findMany({
          where: {
            organizationId: orgId,
            deletedAt: null,
            type: "ME_TO_ANYONE",
            paidBack: false,
            payBackDate: { gte: new Date(`${today}T00:00:00.000Z`) },
          },
        }),
      ]);
      const { currency, accounts, rows, firstDay, opening } = history;
      const cash = new Set(accounts.filter((a) => a.type !== "CREDIT_CARD").map((a) => a.id));

      let liquid = 0;
      for (const id of cash) liquid += opening.get(id) ?? 0;
      for (const r of rows) if (r.date <= today && cash.has(r.accountId)) liquid += r.amount;

      type Item = {
        key: string;
        kind: "bill" | "income" | "card" | "debt";
        name: string;
        date: string;
        overdue: boolean;
        /** Signed. Cards: the full statement payment. */
        amount: number;
        /** Cards: the least that avoids late fees. */
        minimum: number | null;
        /** Charged to this card: adds to its debt instead of leaving the cash. */
        onCard: string | null;
        href: string;
      };
      const items: Item[] = [];

      for (const r of recurrings) {
        const account = accounts.find((a) => a.id === r.accountId);
        if (r.type === "TRANSFER" || !account) continue;
        let next = r.nextDate!;
        for (let i = 0; i < 40; i++) {
          const date = next.toISOString().slice(0, 10);
          if (date > until || (r.endDate && next > r.endDate)) break;
          items.push({
            key: `rec-${r.id}-${date}`,
            kind: r.type === "INCOME" ? "income" : "bill",
            name: r.name,
            date,
            overdue: date < today,
            amount: major(r.type === "INCOME" ? Math.abs(r.amount) : -Math.abs(r.amount)),
            minimum: null,
            onCard: account.type === "CREDIT_CARD" ? account.name : null,
            href: "/recurring",
          });
          next = advanceDate(next, r.frequency, r.interval, r.daysOfMonth);
        }
      }
      for (const c of home.cardTimeline) {
        if (c.currency !== currency || !c.nextDueDate || c.nextDueDate > until) continue;
        const full = c.cashPayment ?? c.debt;
        if (full <= 0 && c.estimatedMinPayment <= 0) continue;
        items.push({
          key: `card-${c.id}`,
          kind: "card",
          name: c.name,
          date: c.nextDueDate,
          overdue: false,
          amount: -Math.max(full, c.estimatedMinPayment),
          minimum: -c.estimatedMinPayment,
          onCard: null,
          href: `/accounts/${c.id}`,
        });
      }
      for (const d of debts) {
        const date = d.payBackDate!.toISOString().slice(0, 10);
        if (date > until || d.currency !== currency) continue;
        items.push({
          key: `debt-${d.id}`,
          kind: "debt",
          name: d.name,
          date,
          overdue: false,
          amount: -major(Math.abs(d.remainingAmount ?? d.amount)),
          minimum: null,
          onCard: null,
          href: "/debts",
        });
      }
      items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.amount - b.amount));

      const scheduledCategoryIds = new Set(
        recurrings.flatMap((r) => (r.type === "EXPENSE" && r.categoryId ? [r.categoryId] : [])),
      );
      const everyday = (accountIds: Set<number>) =>
        everydaySpend({ rows, today, firstDay, accountIds, scheduledCategoryIds });
      const vitals = vitalSigns({ rows, today, firstDay, liquid, cards: [] });
      return {
        currency,
        today,
        days: OUTLOOK_DAYS,
        liquid: major(liquid),
        dailySpend: major(everyday(cash)),
        /** Everyday spending that goes to the cards, per day. */
        dailyOnCards: major(
          everyday(new Set(accounts.filter((a) => !cash.has(a.id)).map((a) => a.id))),
        ),
        usualIncome: vitals.margin ? major(vitals.margin.income) : null,
        items,
        cards: home.cardTimeline
          .filter((c) => c.currency === currency)
          .map((c) => ({
            id: c.id,
            name: c.name,
            color: c.color,
            debt: c.debt,
            limit: c.creditLimit,
            rate: c.interestRate,
            minimum: c.estimatedMinPayment,
            dueDate: c.nextDueDate,
          })),
      };
    }),

  /** One period against the previous one, a year ago and the usual. */
  overview: protectedProcedure
    .use(requirePermission(p.dashboard.basic))
    .input(
      z
        .object({
          unit: z.enum(["week", "month", "year", "custom"]),
          from: isoDay,
          to: isoDay,
          today: isoDay,
        })
        .refine((v) => v.from <= v.to && rangeDays(v) <= 366, "Invalid range"),
    )
    .query(async ({ ctx, input }) => {
      const orgId = requireOrg(ctx.orgId);
      const { unit, today } = input;
      const range = { from: input.from, to: input.to };
      const { currency, accounts, rows, firstDay, opening } = await loadHistory(
        orgId,
        historyStart(unit, range, today),
      );

      const r = periodAnalytics({ unit, range, today, firstDay, rows });
      const lastMonth = (range.to < today ? range.to : today).slice(0, 7);
      const calendar = spendingCalendar(rows, lastMonth, today);
      const months = monthlyHistory({
        rows,
        ym: lastMonth,
        today,
        firstDay,
        opening,
        cardIds: new Set(accounts.filter((a) => a.type === "CREDIT_CARD").map((a) => a.id)),
      });
      const flows = (f: { in: number; out: number; notEarned: number; financeCost: number }) => ({
        in: major(f.in),
        out: major(f.out),
        notEarned: major(f.notEarned),
        financeCost: major(f.financeCost),
      });

      return {
        currency,
        hasHistory: firstDay != null,
        range,
        inProgress: r.inProgress,
        elapsedDays: r.elapsedDays,
        totalDays: r.totalDays,
        now: flows(r.now),
        previous: r.previous && { ...flows(r.previous), range: r.previous.range },
        yearAgo: r.yearAgo && { ...flows(r.yearAgo), range: r.yearAgo.range },
        usual: r.usual && { out: major(r.usual.out), periods: r.usual.periods },
        forecast: r.forecast && {
          out: major(r.forecast.out),
          low: major(r.forecast.low),
          high: major(r.forecast.high),
          periods: r.forecast.periods,
        },
        series: r.series.map((s) => ({
          date: s.date,
          in: majorOrNull(s.in),
          out: majorOrNull(s.out),
          prevIn: majorOrNull(s.prevIn),
          prevOut: majorOrNull(s.prevOut),
          yearIn: majorOrNull(s.yearIn),
          yearOut: majorOrNull(s.yearOut),
        })),
        natures: r.natures.map((n) => ({
          nature: n.nature,
          now: major(n.now),
          usual: majorOrNull(n.usual),
        })),
        categories: r.categories.map((c) => ({
          info: c.info,
          now: major(c.now),
          usual: majorOrNull(c.usual),
          count: c.count,
          children: c.children.map((k) => ({
            info: k.info,
            now: major(k.now),
            usual: majorOrNull(k.usual),
            count: k.count,
          })),
        })),
        biggest: biggestExpenses(rows, range).map((b) => ({ ...b, amount: major(b.amount) })),
        calendar: {
          ...calendar,
          typicalDay: major(calendar.typicalDay),
          days: calendar.days.map((d) => ({ ...d, spent: major(d.spent) })),
        },
        months: months.map((m) => ({
          ...m,
          in: major(m.in),
          out: major(m.out),
          own: major(m.own),
          owe: major(m.owe),
        })),
      };
    }),
});
