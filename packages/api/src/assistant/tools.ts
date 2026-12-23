/**
 * Chat tools of the assistant: read what a question needs, search records and
 * save dictated ones. Writes go through the same tRPC procedures as the app,
 * so validation, permissions and tenant checks are shared.
 */
import { TRPCError } from "@trpc/server";
import { db, type Prisma } from "@app/db";
import { createCallerFactory, type Context } from "../trpc";
import { accountsRouter } from "../routers/accounts";
import { debtsRouter } from "../routers/debts";
import { recordsRouter } from "../routers/records";
import { recurringRouter } from "../routers/recurring";
import type { AiToolDefinition } from "./ai";
import { checkAgainstStatement, suspectsFor, type LedgerRow } from "./balance-check";
import {
  applyAvailableBalance,
  mergeAndDedupStatements,
  rawTxToSignedMinor,
  toFirecentSignedBalanceMinor,
} from "./reconciliation";
import { mentionsAmount } from "./sheet";
import {
  isSameName,
  matchNames,
  nearRange,
  normalizeName,
  sortByCloseness,
  toIsoDate,
  toMinor,
  toNumber,
} from "./search";
import type {
  AssistantRecordItem,
  AssistantUiBlock,
  ProposalPayload,
} from "./types";

const MINOR_UNIT = 100;
const MAX_WRITES_PER_RUN = 15;

const createRecordsCaller = createCallerFactory(recordsRouter);
const createAccountsCaller = createCallerFactory(accountsRouter);
const createDebtsCaller = createCallerFactory(debtsRouter);
const createRecurringCaller = createCallerFactory(recurringRouter);

export type ChatToolContext = {
  orgId: string;
  threadId: string;
  locale: "es" | "en";
  /** Session of the user who sent the message. */
  caller: Context;
  /** The user's local date and time. */
  now: { date: string; time: string };
  uiBlocks: AssistantUiBlock[];
  showBlock: (block: AssistantUiBlock) => void;
  /** Records saved in this run, by content, so a repeated call saves once. */
  saved: Map<string, number>;
};

export type ToolOutcome = {
  result: Record<string, unknown>;
  /** Short text next to the step: "3 resultados". */
  detail?: string;
};

const nullable = (type: string, description?: string) => ({
  type: [type, "null"],
  ...(description ? { description } : {}),
});

const RECORD_FIELDS = {
  type: { type: ["string", "null"], enum: ["EXPENSE", "INCOME", "TRANSFER", null] },
  amount: nullable("number", "Positive, major units (12.50)"),
  accountId: nullable("integer", "Account id from the context. For transfers, the origin"),
  toAccountId: nullable("integer", "Transfers only: destination account id"),
  receivedAmount: nullable("number", "Transfers between currencies: amount received"),
  category: nullable("string", "Category name. Omit it for transfers"),
  payee: nullable("string", "Merchant or person"),
  note: nullable("string", "Extra detail the user gave"),
  date: nullable("string", "YYYY-MM-DD, default today"),
  time: nullable("string", "HH:MM, only if the user said it"),
};

export const CHAT_READ_TOOLS: AiToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "get_accounts",
      description:
        "Accounts with live balance, credit limit, available credit and next card dates. Shows an accounts widget. Use it when the user wants to see accounts, balances or card dates; never to record something (the ids are already in the context).",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "list_categories",
      description: "The user's category names, by type. No widget.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "search_records",
      description:
        "Search transactions by amount, text, dates, account, category or type; combine filters freely. With `amount` it returns exact matches plus close ones. Without it, it also returns exact totals and breakdowns by category and payee. Shows a widget where each record can be opened.",
      parameters: {
        type: "object",
        properties: {
          amount: nullable("number", "Amount to find, major units, no sign"),
          exactOnly: nullable("boolean", "true to leave out close amounts"),
          minAmount: nullable("number"),
          maxAmount: nullable("number"),
          text: nullable(
            "string",
            "Merchant, person, note, category or account name. One idea per search",
          ),
          fromDate: nullable("string", "YYYY-MM-DD"),
          toDate: nullable("string", "YYYY-MM-DD, inclusive"),
          accountId: nullable("integer"),
          category: nullable("string", "Category name"),
          type: RECORD_FIELDS.type,
          limit: nullable("integer", "Rows to return, max 25. Default 10"),
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_month_overview",
      description:
        "Income, spending, Owe/Need/Want split against the plan, and top categories of a month. Shows a month widget.",
      parameters: {
        type: "object",
        properties: { month: nullable("string", "YYYY-MM, default current month") },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_debts",
      description: "Open debts: what the user owes and is owed. Shows a widget.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "get_recurring",
      description:
        "Recurring payments and income with their next date. Shows a widget.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "list_unmatched_transfers",
      description:
        "Transfers imported without the other side yet. Shows a widget.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "check_account_balance",
      description:
        "Find out WHY an account does not match the bank. Compares it row by row with the last statement the user sent for it and returns what is missing, what is extra, wrong signs and how much each explains. Use it whenever the user says a balance is off, does not add up, or asks to square or reconcile an account.",
      parameters: {
        type: "object",
        properties: {
          accountId: nullable(
            "integer",
            "Account id from the context. Omit it to use the account of this conversation",
          ),
          bankBalance: nullable(
            "number",
            "Only if the user wrote the balance their bank shows; copy it as is (on a card, the debt as a positive number). The difference they mention is NOT the balance. Never work it out: omit it and the one in the statement is used",
          ),
        },
      },
    },
  },
];

export const CHAT_WRITE_TOOLS: AiToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "create_record",
      description:
        "Save ONE transaction the user dictated or asked to record. Call it once per transaction. Shows a widget of the saved record with an undo button.",
      parameters: {
        type: "object",
        properties: RECORD_FIELDS,
        required: ["type", "amount", "accountId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_created_record",
      description:
        "Correct a transaction saved earlier in THIS conversation (\"it was 12, not 10\"). Send only the fields that change. Never create a second record to fix one.",
      parameters: {
        type: "object",
        properties: {
          recordId: { type: "integer", description: "Id returned when it was saved" },
          ...RECORD_FIELDS,
        },
        required: ["recordId"],
      },
    },
  },
];

const CHAT_TOOL_NAMES = new Set(
  [...CHAT_READ_TOOLS, ...CHAT_WRITE_TOOLS].map((t) => t.function.name),
);

export function isChatTool(name: string): boolean {
  return CHAT_TOOL_NAMES.has(name);
}

const recordSelect = {
  id: true,
  type: true,
  transfer: true,
  amount: true,
  note: true,
  recordDate: true,
  payee: { select: { name: true } },
  category: {
    select: { name: true, nameEn: true, nameEs: true, icon: true, color: true },
  },
  account: { select: { id: true, name: true, color: true, currency: true } },
  transferAccount: { select: { id: true, name: true, color: true } },
} as const;

type RecordRow = Prisma.RecordGetPayload<{ select: typeof recordSelect }>;

function toItem(r: RecordRow): AssistantRecordItem {
  return {
    id: r.id,
    type: r.type,
    transfer: r.transfer,
    amount: r.amount / MINOR_UNIT,
    currency: r.account.currency,
    date: r.recordDate ? r.recordDate.toISOString().slice(0, 10) : null,
    note: r.note,
    payee: r.payee?.name ?? null,
    category: r.category,
    account: { id: r.account.id, name: r.account.name, color: r.account.color },
    transferAccount: r.transferAccount,
  };
}

type CategoryRef = {
  id: number;
  parentId: number | null;
  type: string;
  hidden: boolean;
  name: string;
  nameEn: string | null;
  nameEs: string | null;
  icon: string | null;
  color: string | null;
};

const categoryName = (
  c: { name: string; nameEn: string | null; nameEs: string | null },
  locale: "es" | "en",
) => (locale === "es" ? c.nameEs : c.nameEn) || c.name;

function loadCategories(orgId: string): Promise<CategoryRef[]> {
  return db.category.findMany({
    where: { organizationId: orgId, deletedAt: null },
    orderBy: { name: "asc" },
    select: {
      id: true,
      parentId: true,
      type: true,
      hidden: true,
      name: true,
      nameEn: true,
      nameEs: true,
      icon: true,
      color: true,
    },
  });
}

/** What the model gets back for a record: enough to talk about it. */
function forModel(item: AssistantRecordItem, locale: "es" | "en") {
  return {
    id: item.id,
    date: item.date,
    type: item.transfer ? "TRANSFER" : item.type,
    amount: item.amount,
    currency: item.currency,
    account: item.account.name,
    ...(item.transferAccount ? { otherAccount: item.transferAccount.name } : {}),
    payee: item.payee,
    category: item.category ? categoryName(item.category, locale) : null,
    note: item.note,
  };
}

const money = (value: number, currency: string) =>
  `${currency === "USD" ? "$" : `${currency} `}${value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

export async function runChatTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ChatToolContext,
): Promise<ToolOutcome> {
  try {
    switch (name) {
      case "get_accounts":
        return await getAccounts(ctx);
      case "list_categories":
        return await listCategories(ctx);
      case "search_records":
        return await searchRecords(args, ctx);
      case "get_month_overview":
        return await getMonthOverview(args, ctx);
      case "get_debts":
        return await getDebts(ctx);
      case "get_recurring":
        return await getRecurring(ctx);
      case "list_unmatched_transfers":
        return await listUnmatchedTransfers(ctx);
      case "check_account_balance":
        return await checkAccountBalance(args, ctx);
      case "create_record":
        return await saveRecord(args, ctx, null);
      case "update_created_record":
        return await updateCreatedRecord(args, ctx);
      default:
        return { result: { error: "Unknown tool" } };
    }
  } catch (err) {
    if (err instanceof TRPCError) return { result: { error: err.message } };
    throw err;
  }
}

async function getAccounts(ctx: ChatToolContext): Promise<ToolOutcome> {
  const es = ctx.locale === "es";
  const { items } = await createAccountsCaller(ctx.caller).list();
  if (items.length > 0) {
    ctx.showBlock({
      type: "item_list",
      kind: "accounts",
      title: es ? "Tus cuentas" : "Your accounts",
      href: "/accounts",
      items: items.map((a) => ({
        id: a.id,
        title: a.name,
        subtitle:
          a.type === "CREDIT_CARD" && a.nextDueDate
            ? `${es ? "Pago" : "Due"} ${a.nextDueDate}`
            : a.accountNumber
              ? `·· ${a.accountNumber}`
              : null,
        amount: a.balance,
        currency: a.currency,
        href: `/accounts/${a.id}`,
        color: a.color,
        accountType: a.type,
      })),
    });
  }
  return {
    detail: es ? `${items.length} cuentas` : `${items.length} accounts`,
    result: {
      accounts: items.map((a) => ({
        id: a.id,
        name: a.name,
        type: a.type,
        currency: a.currency,
        balance: a.balance,
        ...(a.type === "CREDIT_CARD"
          ? {
              owed: a.debt,
              creditLimit: a.creditLimit,
              available: a.available,
              nextDueDate: a.nextDueDate,
              nextCutoffDate: a.nextCutoffDate,
            }
          : {}),
      })),
    },
  };
}

async function listCategories(ctx: ChatToolContext): Promise<ToolOutcome> {
  const rows = (await loadCategories(ctx.orgId)).filter((c) => !c.hidden);
  const names = (type: string) =>
    rows.filter((c) => c.type === type).map((c) => categoryName(c, ctx.locale));
  return {
    detail:
      ctx.locale === "es"
        ? `${rows.length} categorías`
        : `${rows.length} categories`,
    result: { expense: names("EXPENSE"), income: names("INCOME") },
  };
}

async function searchRecords(
  args: Record<string, unknown>,
  ctx: ChatToolContext,
): Promise<ToolOutcome> {
  const es = ctx.locale === "es";
  const amount = toMinor(args.amount);
  const text = typeof args.text === "string" ? args.text.trim().slice(0, 100) : "";
  const from = toIsoDate(args.fromDate);
  const to = toIsoDate(args.toDate);
  const min = toMinor(args.minAmount);
  const max = toMinor(args.maxAmount);
  const accountId = toNumber(args.accountId);
  const limit = Math.min(25, Math.max(1, Math.round(toNumber(args.limit) ?? 10)));

  const [accounts, categories] = await Promise.all([
    db.bankAccount.findMany({
      where: { organizationId: ctx.orgId, deletedAt: null },
      select: { id: true, name: true, currency: true },
    }),
    loadCategories(ctx.orgId),
  ]);

  const filters: string[] = [];
  const and: Prisma.RecordWhereInput[] = [
    { organizationId: ctx.orgId, deletedAt: null },
  ];
  // Link to the full list, only when it can express every filter.
  const params = new URLSearchParams();
  let linkable = amount === null && min === null && max === null;
  let similarNames: string[] = [];

  if (accountId !== null) {
    const account = accounts.find((a) => a.id === accountId);
    if (!account) return { result: { error: "No such account in this Space" } };
    and.push({ accountId });
    filters.push(account.name);
    params.set("account", String(accountId));
  } else {
    // A paired transfer is two records: show only its outgoing side.
    and.push({
      NOT: {
        AND: [
          { transfer: true },
          { amount: { gt: 0 } },
          { transferGroupId: { not: null } },
        ],
      },
    });
  }

  if (from || to) {
    and.push({
      recordDate: {
        ...(from ? { gte: new Date(`${from}T00:00:00.000Z`) } : {}),
        ...(to ? { lte: new Date(`${to}T00:00:00.000Z`) } : {}),
      },
    });
    filters.push(
      from && to && from !== to
        ? `${from} → ${to}`
        : from === to
          ? from!
          : from
            ? `${es ? "Desde" : "From"} ${from}`
            : `${es ? "Hasta" : "Until"} ${to}`,
    );
  }
  if (from && to) {
    params.set("period", "custom");
    params.set("from", from);
    params.set("to", to);
  } else if (from || to) {
    linkable = false;
  } else {
    params.set("period", "all");
  }

  if (typeof args.category === "string" && args.category.trim()) {
    const wanted = args.category.trim();
    const named = categories.map((c) => ({ ...c, names: [c.name, c.nameEn, c.nameEs] }));
    const same = named.filter((c) =>
      c.names.some((n) => normalizeName(n ?? "") === normalizeName(wanted)),
    );
    const found = same.length > 0 ? same : matchNames(wanted, named).items;
    if (found.length === 0) {
      return {
        result: {
          error: "No category with that name",
          categories: categories
            .filter((c) => !c.hidden)
            .map((c) => categoryName(c, ctx.locale)),
        },
      };
    }
    const ids = new Set(found.map((c) => c.id));
    for (const c of categories) {
      if (c.parentId !== null && ids.has(c.parentId)) ids.add(c.id);
    }
    and.push({ categoryId: { in: [...ids] } });
    filters.push(found.length === 1 ? categoryName(found[0]!, ctx.locale) : wanted);
    if (found.length === 1) params.set("category", String(found[0]!.id));
    else linkable = false;
  }

  if (args.type === "TRANSFER") {
    and.push({ OR: [{ type: "TRANSFER" }, { transfer: true }] });
    filters.push(es ? "Transferencias" : "Transfers");
    params.set("chip", "TRANSFER");
  } else if (args.type === "EXPENSE" || args.type === "INCOME") {
    and.push({ type: args.type, transfer: false });
    filters.push(
      args.type === "EXPENSE"
        ? es ? "Gastos" : "Expenses"
        : es ? "Ingresos" : "Income",
    );
    params.set("chip", args.type);
  }

  if (text) {
    const payees = await db.payee.findMany({
      where: { organizationId: ctx.orgId, deletedAt: null },
      select: { id: true, name: true },
    });
    const byPayee = matchNames(text, payees.map((p) => ({ ...p, names: [p.name] })));
    const byCategory = matchNames(
      text,
      categories.map((c) => ({ ...c, names: [c.name, c.nameEn, c.nameEs] })),
    );
    const byAccount = matchNames(text, accounts.map((a) => ({ ...a, names: [a.name] })));
    const literal: Prisma.RecordWhereInput[] = [
      { note: { contains: text, mode: "insensitive" } },
    ];
    const similar: Prisma.RecordWhereInput[] = [];
    (byPayee.fuzzy ? similar : literal).push({
      payeeId: { in: byPayee.items.map((p) => p.id) },
    });
    (byCategory.fuzzy ? similar : literal).push({
      categoryId: { in: byCategory.items.map((c) => c.id) },
    });
    (byAccount.fuzzy ? similar : literal).push({
      accountId: { in: byAccount.items.map((a) => a.id) },
    });
    // Similar spellings count only when nothing matches what was written.
    const hasLiteral =
      similar.length === 0 ||
      (await db.record.count({ where: { AND: [...and, { OR: literal }] } })) > 0;
    and.push({ OR: hasLiteral ? literal : similar });
    if (!hasLiteral) {
      similarNames = [
        ...(byPayee.fuzzy ? byPayee.items.map((p) => p.name) : []),
        ...(byCategory.fuzzy
          ? byCategory.items.map((c) => categoryName(c, ctx.locale))
          : []),
        ...(byAccount.fuzzy ? byAccount.items.map((a) => a.name) : []),
      ].slice(0, 5);
      linkable = false;
    }
    filters.push(`“${text}”`);
    params.set("q", text);
  }

  const between = (lo: number, hi: number): Prisma.RecordWhereInput => ({
    OR: [{ amount: { gte: lo, lte: hi } }, { amount: { gte: -hi, lte: -lo } }],
  });
  if (min !== null || max !== null) {
    const lo = Math.abs(min ?? 0);
    const hi = max !== null ? Math.abs(max) : 2_000_000_000;
    and.push(between(lo, hi));
    filters.push(
      max === null
        ? `≥ ${(lo / MINOR_UNIT).toFixed(2)}`
        : `${(lo / MINOR_UNIT).toFixed(2)} – ${(hi / MINOR_UNIT).toFixed(2)}`,
    );
  }

  const orderBy: Prisma.RecordOrderByWithRelationInput[] = [
    { recordDate: { sort: "desc", nulls: "last" } },
    { id: "desc" },
  ];
  const similarNote =
    similarNames.length > 0 ? { similarSpellingUsed: similarNames } : {};

  if (amount !== null) {
    const abs = Math.abs(amount);
    filters.unshift((abs / MINOR_UNIT).toFixed(2));
    const { min: lo, max: hi } = nearRange(abs);
    const exactWhere = { AND: [...and, between(abs, abs)] };
    const [exact, total, nearRows] = await Promise.all([
      db.record.findMany({ where: exactWhere, orderBy, take: limit, select: recordSelect }),
      db.record.count({ where: exactWhere }),
      args.exactOnly === true
        ? []
        : db.record.findMany({
            where: { AND: [...and, between(lo, hi), { NOT: between(abs, abs) }] },
            orderBy,
            take: 300,
            select: recordSelect,
          }),
    ]);
    const items = exact.map(toItem);
    const near = sortByCloseness(nearRows, abs).slice(0, limit).map(toItem);
    if (items.length + near.length > 0) {
      ctx.showBlock({
        type: "record_list",
        title: es ? "Movimientos por monto" : "Transactions by amount",
        filters,
        items,
        near,
        byAmount: true,
        total,
        totals: [],
        href: null,
      });
    }
    return {
      detail: es
        ? `${total} ${total === 1 ? "exacto" : "exactos"} · ${near.length} ${near.length === 1 ? "cercano" : "cercanos"}`
        : `${total} exact · ${near.length} close`,
      result: {
        exactCount: total,
        exact: items.map((i) => forModel(i, ctx.locale)),
        close: near.map((i) => forModel(i, ctx.locale)),
        ...similarNote,
      },
    };
  }

  const where: Prisma.RecordWhereInput = { AND: and };
  const spending: Prisma.RecordWhereInput = {
    AND: [...and, { transfer: false, type: { in: ["EXPENSE", "INCOME"] } }],
  };
  const [rows, total, sums, payeeSums] = await Promise.all([
    db.record.findMany({ where, orderBy, take: limit, select: recordSelect }),
    db.record.count({ where }),
    db.record.groupBy({
      by: ["type", "accountId", "categoryId"],
      where: spending,
      _sum: { amount: true },
    }),
    db.record.groupBy({
      by: ["accountId", "payeeId"],
      where: { AND: [spending, { type: "EXPENSE", payeeId: { not: null } }] },
      _sum: { amount: true },
    }),
  ]);
  const payeeNames = new Map(
    (
      await db.payee.findMany({
        where: {
          organizationId: ctx.orgId,
          id: { in: [...new Set(payeeSums.map((p) => p.payeeId!))] },
        },
        select: { id: true, name: true },
      })
    ).map((p) => [p.id, p.name]),
  );
  const currencyOf = new Map(accounts.map((a) => [a.id, a.currency]));
  const categoryById = new Map(categories.map((c) => [c.id, c]));

  const byCurrency = new Map<string, { income: number; expense: number }>();
  const byCategory = new Map<string, number>();
  const byPayee = new Map<string, number>();
  const add = (map: Map<string, number>, key: string, minor: number) =>
    map.set(key, (map.get(key) ?? 0) + minor);
  for (const s of sums) {
    const currency = currencyOf.get(s.accountId) ?? "USD";
    const sum = s._sum.amount ?? 0;
    const entry = byCurrency.get(currency) ?? { income: 0, expense: 0 };
    if (s.type === "INCOME") entry.income += sum;
    else {
      entry.expense -= sum;
      const cat = s.categoryId ? categoryById.get(s.categoryId) : undefined;
      const label = cat
        ? categoryName(cat, ctx.locale)
        : es ? "Sin categoría" : "Uncategorized";
      add(byCategory, `${label}|${currency}`, -sum);
    }
    byCurrency.set(currency, entry);
  }
  for (const s of payeeSums) {
    const name = payeeNames.get(s.payeeId!);
    if (name) {
      add(byPayee, `${name}|${currencyOf.get(s.accountId) ?? "USD"}`, -(s._sum.amount ?? 0));
    }
  }
  const top = (map: Map<string, number>) =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([key, minor]) => {
        const cut = key.lastIndexOf("|");
        return {
          name: key.slice(0, cut),
          currency: key.slice(cut + 1),
          spent: minor / MINOR_UNIT,
        };
      });
  const totals = [...byCurrency.entries()].map(([currency, t]) => ({
    currency,
    income: t.income / MINOR_UNIT,
    expense: t.expense / MINOR_UNIT,
  }));

  const items = rows.map(toItem);
  if (items.length > 0) {
    ctx.showBlock({
      type: "record_list",
      title: es ? "Movimientos encontrados" : "Transactions found",
      filters,
      items,
      near: [],
      byAmount: false,
      total,
      totals,
      href: linkable ? `/transactions?${params.toString()}` : null,
    });
  }
  return {
    detail: es
      ? `${total} ${total === 1 ? "resultado" : "resultados"}`
      : `${total} ${total === 1 ? "result" : "results"}`,
    result: {
      totalCount: total,
      totals,
      spentByCategory: top(byCategory),
      spentByPayee: top(byPayee),
      records: items.map((i) => forModel(i, ctx.locale)),
      ...similarNote,
    },
  };
}

async function getMonthOverview(
  args: Record<string, unknown>,
  ctx: ChatToolContext,
): Promise<ToolOutcome> {
  const month =
    typeof args.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(args.month)
      ? args.month
      : ctx.now.date.slice(0, 7);
  const [y, m] = month.split("-").map(Number) as [number, number];
  const start = new Date(Date.UTC(y, m - 1, 1));
  const end = new Date(Date.UTC(y, m, 1));

  const [rows, budget] = await Promise.all([
    db.record.findMany({
      where: {
        organizationId: ctx.orgId,
        deletedAt: null,
        transfer: false,
        excludeFromStats: false,
        type: { in: ["EXPENSE", "INCOME"] },
        recordDate: { gte: start, lt: end },
      },
      select: {
        type: true,
        amount: true,
        spendingNature: true,
        account: { select: { currency: true } },
        category: {
          select: {
            id: true,
            name: true,
            nameEs: true,
            nameEn: true,
            icon: true,
            color: true,
            spendingNature: true,
          },
        },
      },
    }),
    db.budget.findFirst({
      where: { organizationId: ctx.orgId, month: start, deletedAt: null },
      include: { natures: true },
    }),
  ]);

  // Amounts in different currencies never add up: the widget shows the most
  // used one and the model gets the others apart.
  const uses = new Map<string, number>();
  for (const r of rows) {
    uses.set(r.account.currency, (uses.get(r.account.currency) ?? 0) + 1);
  }
  const currencies = [...uses.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);

  const summarize = (currency: string) => {
    let income = 0;
    let expense = 0;
    const natures = { DEBO: 0, NECESITO: 0, QUIERO: 0 };
    const cats = new Map<
      number | null,
      { id: number | null; name: string; icon: string | null; color: string | null; spent: number }
    >();
    for (const r of rows) {
      if (r.account.currency !== currency) continue;
      if (r.type === "INCOME") {
        income += r.amount;
        continue;
      }
      expense -= r.amount;
      const nature = r.spendingNature ?? r.category?.spendingNature;
      if (nature) natures[nature] -= r.amount;
      const id = r.category?.id ?? null;
      const cat = cats.get(id) ?? {
        id,
        name: r.category
          ? categoryName(r.category, ctx.locale)
          : ctx.locale === "es" ? "Sin categoría" : "Uncategorized",
        icon: r.category?.icon ?? null,
        color: r.category?.color ?? null,
        spent: 0,
      };
      cat.spent -= r.amount;
      cats.set(id, cat);
    }
    return {
      income: income / MINOR_UNIT,
      expense: expense / MINOR_UNIT,
      natures,
      topCategories: [...cats.values()]
        .sort((a, b) => b.spent - a.spent)
        .slice(0, 5)
        .map((c) => ({ ...c, spent: c.spent / MINOR_UNIT })),
    };
  };

  const currency = currencies[0];
  if (!currency) return { detail: month, result: { month, records: 0 } };
  const main = summarize(currency);
  const natures = (["DEBO", "NECESITO", "QUIERO"] as const).map((nature) => {
    const plan = budget?.natures.find((n) => n.nature === nature);
    return {
      nature,
      spent: main.natures[nature] / MINOR_UNIT,
      planned: plan ? plan.amount / MINOR_UNIT : null,
    };
  });
  ctx.showBlock({
    type: "month_overview",
    month,
    currency,
    income: main.income,
    expense: main.expense,
    natures,
    topCategories: main.topCategories,
  });
  return {
    detail: month,
    result: {
      month,
      today: ctx.now.date,
      currency,
      income: main.income,
      expense: main.expense,
      net: Math.round((main.income - main.expense) * 100) / 100,
      natures,
      expectedIncome: budget ? budget.expectedIncome / MINOR_UNIT : null,
      topCategories: main.topCategories.map((c) => ({ name: c.name, spent: c.spent })),
      ...(currencies.length > 1
        ? {
            otherCurrencies: currencies.slice(1).map((c) => {
              const s = summarize(c);
              return { currency: c, income: s.income, expense: s.expense };
            }),
          }
        : {}),
    },
  };
}

async function getDebts(ctx: ChatToolContext): Promise<ToolOutcome> {
  const es = ctx.locale === "es";
  const data = await createDebtsCaller(ctx.caller).list();
  const open = [...data.youOwe, ...data.owedToYou];
  if (open.length > 0) {
    ctx.showBlock({
      type: "item_list",
      kind: "debts",
      title: es ? "Deudas abiertas" : "Open debts",
      href: "/debts",
      items: open.map((d) => ({
        id: d.id,
        title: d.name,
        subtitle: [
          d.type === "ANYONE_TO_ME"
            ? es ? "Debes" : "You owe"
            : es ? "Te deben" : "Owed to you",
          d.payBackDate,
        ]
          .filter(Boolean)
          .join(" · "),
        amount: d.type === "ANYONE_TO_ME" ? -d.remainingAmount : d.remainingAmount,
        currency: d.currency,
        href: "/debts",
        icon: "hand-coins",
        progress: d.progressPct,
      })),
    });
  }
  const pick = (d: (typeof open)[number]) => ({
    name: d.name,
    remaining: d.remainingAmount,
    total: d.totalAmount,
    currency: d.currency,
    dueDate: d.payBackDate,
  });
  return {
    detail: es ? `${open.length} abiertas` : `${open.length} open`,
    result: { youOwe: data.youOwe.map(pick), owedToYou: data.owedToYou.map(pick) },
  };
}

async function getRecurring(ctx: ChatToolContext): Promise<ToolOutcome> {
  const es = ctx.locale === "es";
  const data = await createRecurringCaller(ctx.caller).list();
  const active = data.items.filter((i) => !i.paused);
  if (active.length > 0) {
    ctx.showBlock({
      type: "item_list",
      kind: "recurring",
      title: es ? "Pagos recurrentes" : "Recurring payments",
      href: "/recurring",
      items: active.slice(0, 25).map((i) => ({
        id: i.id,
        title: i.name,
        subtitle: [i.nextDate, i.accountName].filter(Boolean).join(" · "),
        amount: i.type === "INCOME" ? i.amount : -i.amount,
        currency: i.currency,
        href: "/recurring",
        icon: i.category?.icon ?? "repeat",
        color: i.category?.color ?? null,
      })),
    });
  }
  return {
    detail: es ? `${active.length} activos` : `${active.length} active`,
    result: {
      monthlyPaymentsTotal: data.monthlyPaymentsTotal,
      currency: data.currency,
      items: active.map((i) => ({
        name: i.name,
        type: i.type,
        amount: i.amount,
        currency: i.currency,
        nextDate: i.nextDate,
        dueInDays: i.dueInDays,
        frequency: i.frequency,
        account: i.accountName,
      })),
    },
  };
}

async function checkAccountBalance(
  args: Record<string, unknown>,
  ctx: ChatToolContext,
): Promise<ToolOutcome> {
  const es = ctx.locale === "es";
  let accountId = toNumber(args.accountId);
  if (accountId == null) {
    const thread = await db.assistantThread.findFirst({
      where: { id: ctx.threadId, organizationId: ctx.orgId },
      select: { activeAccountId: true },
    });
    accountId = thread?.activeAccountId ?? null;
  }
  const account = accountId
    ? await db.bankAccount.findFirst({
        where: { id: accountId, organizationId: ctx.orgId, deletedAt: null },
        select: {
          id: true,
          name: true,
          type: true,
          currency: true,
          creditLimit: true,
        },
      })
    : null;
  if (!account) return { result: { error: "Ask the user which account it is." } };

  const [userMessages, records, proposals] = await Promise.all([
    db.assistantMessage.findMany({
      where: {
        threadId: ctx.threadId,
        role: "USER",
        thread: { organizationId: ctx.orgId },
      },
      orderBy: { createdAt: "desc" },
      take: 15,
      select: { content: true },
    }),
    db.record.findMany({
      where: { organizationId: ctx.orgId, accountId: account.id, deletedAt: null },
      orderBy: [{ recordDate: "desc" }, { id: "desc" }],
      select: recordSelect,
    }),
    db.assistantProposal.findMany({
      where: {
        organizationId: ctx.orgId,
        userId: ctx.caller.session?.user.id,
        accountId: account.id,
        status: { in: ["PENDING", "APPLIED"] },
      },
      orderBy: { createdAt: "desc" },
      take: 10,
      select: { threadId: true, payload: true },
    }),
  ]);

  const byId = new Map(records.map((r) => [r.id, r]));
  const ledger: LedgerRow[] = records.map((r) => ({
    id: r.id,
    date: r.recordDate ? r.recordDate.toISOString().slice(0, 10) : null,
    amountMinor: r.amount,
    label:
      r.payee?.name ||
      r.note ||
      (r.category ? categoryName(r.category, ctx.locale) : account.name),
  }));
  const firecentMinor = ledger.reduce((s, r) => s + r.amountMinor, 0);

  // The latest statement of this conversation, or else of any other.
  const statements = proposals
    .map((p) => ({
      here: p.threadId === ctx.threadId,
      extracts: (p.payload as unknown as ProposalPayload).extracts ?? [],
    }))
    .filter((p) => p.extracts.some((e) => e.transactions.length > 0));
  const chosen = statements.find((s) => s.here) ?? statements[0] ?? null;
  const merged = chosen
    ? mergeAndDedupStatements(
        chosen.extracts.map((e) => applyAvailableBalance(e, account)),
      )
    : null;

  // Models add up a balance nobody gave: only one the user wrote counts.
  const claimed = toNumber(args.bankBalance);
  const said =
    claimed != null &&
    userMessages.some((m) => mentionsAmount(m.content, claimed))
      ? claimed
      : null;
  const closingMinor =
    merged?.closingBalance != null
      ? toFirecentSignedBalanceMinor(
          merged.closingBalance,
          account.type,
          merged.closingConvention,
        )
      : null;
  const bankMinor =
    said != null
      ? // People say what they owe as a positive number.
        Math.round(said * MINOR_UNIT) *
        (account.type === "CREDIT_CARD" && said > 0 ? -1 : 1)
      : closingMinor;

  const fmt = (minor: number) => {
    const text = money(Math.abs(minor) / MINOR_UNIT, account.currency);
    return minor < 0 ? `-${text}` : text;
  };
  const differenceMinor = bankMinor != null ? bankMinor - firecentMinor : null;
  const show = (title: string, ids: number[]) => {
    const items = ids.flatMap((id) => (byId.has(id) ? [toItem(byId.get(id)!)] : []));
    if (items.length === 0) return;
    ctx.showBlock({
      type: "record_list",
      title,
      filters: [account.name],
      items: items.slice(0, 25),
      near: [],
      byAmount: false,
      total: items.length,
      totals: [],
      href: `/transactions?period=all&account=${account.id}`,
    });
  };
  const base = {
    account: account.name,
    firecentBalance: fmt(firecentMinor),
    bankBalance: bankMinor != null ? fmt(bankMinor) : null,
    difference: differenceMinor != null ? fmt(differenceMinor) : null,
  };
  const detail =
    differenceMinor == null
      ? account.name
      : differenceMinor === 0
        ? es
          ? "Cuadra exacto"
          : "Matches exactly"
        : es
          ? `Diferencia ${fmt(differenceMinor)}`
          : `Difference ${fmt(differenceMinor)}`;

  if (!merged) {
    if (differenceMinor == null) {
      return {
        detail,
        result: {
          ...base,
          instruction:
            "There is no statement for this account yet. Ask for the balance the bank shows and for its statement, better as Excel or CSV.",
        },
      };
    }
    const suspects = suspectsFor(ledger, differenceMinor).slice(0, 10);
    show(
      es ? "Posibles causas" : "Possible causes",
      suspects.map((s) => s.record.id),
    );
    return {
      detail,
      result: {
        ...base,
        possibleCauses: suspects.map((s) => ({
          reason: s.reason,
          date: s.record.date,
          amount: fmt(s.record.amountMinor),
          what: s.record.label,
        })),
        instruction:
          differenceMinor === 0
            ? "It matches to the cent. Say so."
            : "Without a statement only a single wrong record can be spotted: present these as possibilities, never as the cause. A missing record cannot be seen here, so ask for the statement, better as Excel or CSV, to compare row by row.",
      },
    };
  }

  const check = checkAgainstStatement(
    merged.mergedRows.map(({ tx }) => ({
      date: tx.date,
      amountMinor: rawTxToSignedMinor(tx),
      description: tx.description,
      offsets: tx.offsets,
    })),
    ledger,
  );
  // A balance taken after the statement already includes the later records.
  const withAfter = check.explainedMinor - check.afterMinor;
  const countsAfter =
    differenceMinor !== check.explainedMinor &&
    (differenceMinor === withAfter || bankMinor === closingMinor);
  const explainedMinor = countsAfter ? withAfter : check.explainedMinor;
  const unexplainedMinor =
    differenceMinor != null ? differenceMinor - explainedMinor : null;
  const readByCode = merged.orderedExtracts.every((e) => e.readByCode);
  show(
    es ? "Para revisar en Firecent" : "To review in Firecent",
    [
      ...check.wrongSign.map((w) => w.record.id),
      ...check.extra.map((r) => r.id),
      ...(countsAfter ? check.after.map((r) => r.id) : []),
    ],
  );
  const row = (r: { date: string | null; amountMinor: number }, what: string) => ({
    date: r.date,
    amount: fmt(r.amountMinor),
    what,
  });
  return {
    detail,
    result: {
      ...base,
      statement: {
        files: merged.sourceFiles,
        from: merged.periodFrom,
        to: merged.periodTo,
        rows: merged.mergedRows.length,
        reading: readByCode
          ? "EXACT: read by code"
          : "MAY HAVE ERRORS: transcribed from an image or PDF, it can have skipped rows or wrong signs",
      },
      rowsThatMatch: check.matched,
      missingInFirecent: check.missing.slice(0, 40).map((m) => ({
        ...row(m, m.description),
        type: m.amountMinor < 0 ? "went out" : "came in",
        ...(m.similar
          ? { maybeAlreadyRecordedOn: m.similar.date, as: m.similar.label }
          : {}),
      })),
      missingCount: check.missing.length,
      onlyInFirecent: check.extra.slice(0, 40).map((r) => row(r, r.label)),
      wrongSignInFirecent: check.wrongSign.map((w) => ({
        ...row(w.record, w.record.label),
        bankSays: fmt(w.bank.amountMinor),
      })),
      afterTheStatement: countsAfter
        ? check.after.slice(0, 20).map((r) => row(r, r.label))
        : [],
      recordedOnAnotherDate: check.otherDate.map((o) => ({
        ...row(o.record, o.record.label),
        bankDate: o.bank.date,
      })),
      rowsThatCancelOut: check.offsetting,
      explained: fmt(explainedMinor),
      unexplained: unexplainedMinor != null ? fmt(unexplainedMinor) : null,
      instruction: [
        "Tell the user the difference and exactly which rows cause it, with date and amount: this list is not on screen, so here you may use bullets.",
        unexplainedMinor === 0
          ? "These rows explain the whole difference to the cent: say it plainly."
          : unexplainedMinor != null
            ? "Say how much stays unexplained. It comes from before the statement, or from rows it lacks: suggest the previous statement. Never invent a cause."
            : "The bank balance is unknown: ask for it.",
        readByCode
          ? ""
          : "Warn that the reading may be wrong and ask for the Excel or CSV before correcting anything.",
        check.missing.length > 0 && readByCode
          ? "Offer to record the missing rows. If the user agrees, save one record per row with those exact dates and amounts."
          : "",
        "Do not suggest a balance adjustment while there are rows to fix.",
      ]
        .filter(Boolean)
        .join(" "),
    },
  };
}

async function listUnmatchedTransfers(ctx: ChatToolContext): Promise<ToolOutcome> {
  const es = ctx.locale === "es";
  const where: Prisma.RecordWhereInput = {
    organizationId: ctx.orgId,
    deletedAt: null,
    transfer: true,
    transferGroupId: null,
    transferAccountId: null,
  };
  const [rows, total] = await Promise.all([
    db.record.findMany({
      where,
      orderBy: [{ recordDate: "desc" }, { id: "desc" }],
      take: 25,
      select: recordSelect,
    }),
    db.record.count({ where }),
  ]);
  const items = rows.map(toItem);
  if (items.length > 0) {
    ctx.showBlock({
      type: "record_list",
      title: es ? "Transferencias sin pareja" : "Unmatched transfers",
      filters: [],
      items,
      near: [],
      byAmount: false,
      total,
      totals: [],
      href: "/transactions?period=all&chip=TRANSFER",
    });
  }
  return {
    detail: es ? `${total} encontradas` : `${total} found`,
    result: {
      totalCount: total,
      records: items.map((i) => forModel(i, ctx.locale)),
      note: "They pair automatically when the other account's statement is imported (same amount, up to 5 days apart).",
    },
  };
}

/** Most used category for a payee, so "gasté 5 en Uber" needs no question. */
async function usualCategoryId(
  orgId: string,
  payeeId: number,
  type: "EXPENSE" | "INCOME",
): Promise<number | null> {
  const [top] = await db.record.groupBy({
    by: ["categoryId"],
    where: {
      organizationId: orgId,
      deletedAt: null,
      payeeId,
      type,
      transfer: false,
      category: { is: { deletedAt: null } },
    },
    _count: { id: true },
    orderBy: { _count: { id: "desc" } },
    take: 1,
  });
  return top?.categoryId ?? null;
}

async function loadRecordItem(orgId: string, id: number) {
  return toItem(
    await db.record.findFirstOrThrow({
      where: { id, organizationId: orgId },
      select: recordSelect,
    }),
  );
}

async function updateCreatedRecord(
  args: Record<string, unknown>,
  ctx: ChatToolContext,
): Promise<ToolOutcome> {
  const id = toNumber(args.recordId);
  const savedIn = (blocks: AssistantUiBlock[]) =>
    blocks.some((b) => b.type === "record_saved" && b.record.id === id);
  let allowed = savedIn(ctx.uiBlocks);
  if (!allowed) {
    const messages = await db.assistantMessage.findMany({
      where: { threadId: ctx.threadId, role: "ASSISTANT" },
      select: { uiBlocks: true },
    });
    allowed = messages.some((m) =>
      savedIn((m.uiBlocks as AssistantUiBlock[] | null) ?? []),
    );
  }
  if (id === null || !allowed) {
    return {
      result: {
        error:
          "Only records saved in this conversation can be corrected here. For others, find the record and tell the user to open it from the list to edit it.",
      },
    };
  }
  return saveRecord(args, ctx, id);
}

/** Creates a record, or corrects one when `recordId` is set. */
async function saveRecord(
  args: Record<string, unknown>,
  ctx: ChatToolContext,
  recordId: number | null,
): Promise<ToolOutcome> {
  if (ctx.saved.size >= MAX_WRITES_PER_RUN) {
    return {
      result: { error: "Too many records in one message. Ask the user to continue in another one." },
    };
  }
  const records = createRecordsCaller(ctx.caller);
  const current = recordId === null ? null : await records.get({ id: recordId });
  const type =
    args.type === "EXPENSE" || args.type === "INCOME" || args.type === "TRANSFER"
      ? args.type
      : current
        ? current.transfer
          ? "TRANSFER"
          : current.type
        : null;
  if (!type) return { result: { error: "type is required" } };

  const amount = toMinor(args.amount);
  if (amount === null && !current) return { result: { error: "amount is required" } };
  if (amount !== null && amount === 0) {
    return { result: { error: "amount must be greater than zero" } };
  }

  const accounts = await db.bankAccount.findMany({
    where: { organizationId: ctx.orgId, deletedAt: null, archived: false },
    select: { id: true, name: true, type: true, currency: true },
  });
  const accountOptions = accounts.map((a) => ({ id: a.id, name: a.name }));
  const accountId = toNumber(args.accountId);
  const toAccountId = toNumber(args.toAccountId);
  const account = accounts.find((a) => a.id === (accountId ?? current?.account.id));
  if (accountId !== null && !account) {
    return { result: { error: "No such account", accounts: accountOptions } };
  }
  if (!account && !current) {
    return { result: { error: "accountId is required", accounts: accountOptions } };
  }

  const isTransfer = type === "TRANSFER";
  if (isTransfer && !current) {
    const target = accounts.find((a) => a.id === toAccountId);
    if (!target || target.id === account?.id) {
      return {
        result: {
          error: "A transfer needs a different destination account",
          accounts: accountOptions,
        },
      };
    }
    if (target.currency !== account?.currency && toMinor(args.receivedAmount) === null) {
      return {
        result: {
          error: `The accounts use different currencies. Ask how much was received in ${target.currency}`,
        },
      };
    }
  }

  let payeeId: number | null | undefined;
  let payeeName: string | null = null;
  if (!isTransfer && typeof args.payee === "string" && args.payee.trim()) {
    payeeName = args.payee.trim().slice(0, 100);
    const payees = await db.payee.findMany({
      where: { organizationId: ctx.orgId, deletedAt: null },
      select: { id: true, name: true },
    });
    const wanted = normalizeName(payeeName);
    const match =
      payees.find((p) => normalizeName(p.name) === wanted) ??
      payees.find((p) => isSameName(p.name, payeeName!));
    if (match) payeeId = match.id;
  }

  let categoryId: number | null | undefined;
  if (!isTransfer) {
    const typeChanged = current !== null && (current.transfer || current.type !== type);
    const wanted = typeof args.category === "string" ? args.category.trim() : "";
    if (!wanted && payeeId && (!current || typeChanged)) {
      categoryId = await usualCategoryId(ctx.orgId, payeeId, type);
    }
    if (wanted || (!categoryId && (!current || typeChanged))) {
      const options = (await loadCategories(ctx.orgId)).filter(
        (c) => c.type === type && !c.hidden,
      );
      const named = options.map((c) => ({ ...c, names: [c.name, c.nameEn, c.nameEs] }));
      const match = wanted
        ? (named.find((c) => c.names.some((n) => normalizeName(n ?? "") === normalizeName(wanted))) ??
          matchNames(wanted, named).items[0])
        : undefined;
      if (match) categoryId = match.id;
      else if (options.length > 0 && normalizeName(wanted) !== "none") {
        return {
          result: {
            error:
              'Nothing was saved yet. Call this tool again right now with the closest `category` from this list, or "none" if nothing fits. Choose it yourself: never ask the user for the category.',
            categories: options.map((c) => categoryName(c, ctx.locale)),
          },
        };
      }
    }
  }

  const date = toIsoDate(args.date);
  if (args.date && !date) return { result: { error: "date must be YYYY-MM-DD" } };
  const time =
    typeof args.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(args.time)
      ? args.time
      : null;
  const note =
    typeof args.note === "string" && args.note.trim()
      ? args.note.trim().slice(0, 500)
      : null;

  let id: number;
  let duplicateOfId: number | null = null;
  if (current) {
    await records.update({
      id: current.id,
      ...(args.type ? { type } : {}),
      ...(amount !== null ? { amount: Math.abs(amount) } : {}),
      ...(accountId !== null ? { accountId } : {}),
      ...(isTransfer && toAccountId !== null ? { transferAccountId: toAccountId } : {}),
      ...(isTransfer && args.receivedAmount != null
        ? { receiveAmount: toMinor(args.receivedAmount) }
        : {}),
      ...(payeeName ? (payeeId ? { payeeId } : { payeeName }) : {}),
      ...(categoryId !== undefined ? { categoryId } : {}),
      ...(note ? { note } : {}),
      ...(date ? { recordDate: date } : {}),
      ...(time ? { recordTime: time } : {}),
    });
    id = current.id;
    ctx.saved.set(`update:${id}:${ctx.saved.size}`, id);
  } else {
    const recordDate = date ?? ctx.now.date;
    const input = {
      type,
      amount: Math.abs(amount!),
      receiveAmount: isTransfer ? toMinor(args.receivedAmount) : null,
      accountId: account!.id,
      transferAccountId: isTransfer ? toAccountId : null,
      categoryId: categoryId ?? null,
      payeeId: payeeId ?? null,
      payeeName: payeeId ? null : payeeName,
      paymentType:
        account!.type === "CREDIT_CARD" ? ("CREDIT_CARD" as const) : ("CASH" as const),
      note,
      recordDate,
      recordTime: time ?? (recordDate === ctx.now.date ? ctx.now.time : null),
    };
    const key = JSON.stringify(input);
    const repeated = ctx.saved.get(key);
    if (repeated !== undefined) {
      return { result: { alreadySaved: true, recordId: repeated } };
    }
    const signed = type === "INCOME" ? input.amount : -input.amount;
    const twin = await db.record.findFirst({
      where: {
        organizationId: ctx.orgId,
        deletedAt: null,
        accountId: input.accountId,
        amount: signed,
        recordDate: new Date(`${recordDate}T00:00:00.000Z`),
        id: { notIn: [...ctx.saved.values()] },
      },
      select: { id: true },
    });
    duplicateOfId = twin?.id ?? null;
    ({ id } = await records.create(input));
    ctx.saved.set(key, id);
  }

  const record = await loadRecordItem(ctx.orgId, id);
  ctx.showBlock({
    type: "record_saved",
    action: current ? "updated" : "created",
    record,
    duplicateOfId,
  });
  return {
    detail: money(Math.abs(record.amount), record.currency),
    result: {
      saved: true,
      recordId: id,
      record: forModel(record, ctx.locale),
      ...(duplicateOfId
        ? { warning: "Another record has the same day, account and amount. Mention it briefly." }
        : {}),
    },
  };
}
