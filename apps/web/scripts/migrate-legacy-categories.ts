/**
 * Moves the records of one Space from its legacy categories (soft-deleted by
 * `rebase-categories.ts`) to the canonical ones, creating the few that have no
 * good match. Dry run unless `--apply` is passed.
 *
 * - One transaction: everything moves or nothing does.
 * - Writes a backup (record id → previous category id) before changing data.
 * - Only touches `Record.categoryId`: amounts, dates, notes and `updatedAt`
 *   stay as they are. Legacy categories stay soft-deleted.
 *
 *   bun apps/web/scripts/migrate-legacy-categories.ts --org=<id>
 *   bun apps/web/scripts/migrate-legacy-categories.ts --org=<id> --apply --backup=<file.json>
 *   bun apps/web/scripts/migrate-legacy-categories.ts --org=<id> --undo=<file.json>
 */
import "@app/env";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { db } from "@app/db";

type RecordType = "EXPENSE" | "INCOME" | "TRANSFER";

type NewCategory = {
  name: string;
  nameEs: string;
  icon: string;
  color: string;
  type: "EXPENSE" | "INCOME";
  spendingNature: "DEBO" | "NECESITO" | "QUIERO" | null;
  parent: string | null;
  isSystem: boolean;
};

const NEW_CATEGORIES: NewCategory[] = [
  { name: "Sales & Rentals", nameEs: "Ventas y alquileres", icon: "store", color: "#22c55e", type: "INCOME", spendingNature: null, parent: null, isSystem: true },
  { name: "Bonuses & Gifts", nameEs: "Bonos y regalos", icon: "gift", color: "#14b8a6", type: "INCOME", spendingNature: null, parent: null, isSystem: true },
  { name: "Loans Received", nameEs: "Préstamos recibidos", icon: "hand-coins", color: "#0d9488", type: "INCOME", spendingNature: null, parent: null, isSystem: false },
  { name: "Weddings & Celebrations", nameEs: "Bodas y celebraciones", icon: "heart", color: "#eab308", type: "EXPENSE", spendingNature: "QUIERO", parent: "Family & Giving", isSystem: false },
];

/** "Parent > Name" of the legacy category → target name for its expenses. */
const EXPENSE_TARGET: Record<string, string> = {
  "Communication, PC": "Electronics",
  "Communication, PC > Data Plan": "Internet & Phone",
  "Communication, PC > Internet": "Internet & Phone",
  "Financial expenses": "Financial & Debt",
  "Financial expenses > Charges, Fees": "Fees & Interest",
  "Financial expenses > Insurances": "Insurance",
  "Financial expenses > Loan, interests": "Fees & Interest",
  "Financial expenses > Taxes": "Taxes",
  "Food & Drinks": "Food & Dining",
  "Food & Drinks > Dessert, Cafe": "Coffee & Snacks",
  "Food & Drinks > Groceries": "Groceries",
  "Food & Drinks > Restaurant, fast-food": "Restaurants",
  Housing: "Housing",
  "Housing > Energy, utilities": "Utilities",
  "Housing > Maintenance, repairs": "Home Maintenance",
  "Housing > Rent": "Rent & Mortgage",
  "Housing > Services": "Utilities",
  Investments: "Other",
  "Investments > Diezmo": "Donations & Tithe",
  "Investments > Financial investments": "Other",
  "Life & Entertainment": "Entertainment",
  "Life & Entertainment > Culture, sport events": "Outings & Events",
  "Life & Entertainment > Free time": "Entertainment",
  "Life & Entertainment > Haircut": "Personal Care",
  "Life & Entertainment > Health care, doctor": "Doctor & Pharmacy",
  "Life & Entertainment > Hobbies": "Entertainment",
  "Life & Entertainment > Holiday, trips, hotels": "Travel",
  "Life & Entertainment > Wedding": "Weddings & Celebrations",
  "Life & Entertainment > Wellness, beauty": "Personal Care",
  Others: "Other",
  Shopping: "Shopping",
  "Shopping > Clothes & shoes": "Clothing",
  "Shopping > Electronics, accessories": "Electronics",
  "Shopping > Gifts, joy": "Gifts",
  "Shopping > Home, garden": "Home Goods",
  "Shopping > Pets, animals": "Mascotas",
  "Shopping > Stationery, tools": "Shopping",
  "Taxi, Uber > Taxi": "Rideshare & Transit",
  Transportation: "Rideshare & Transit",
  "Transportation > Taxi, Uber": "Rideshare & Transit",
  Vehicle: "Transport",
  "Vehicle > Carwash": "Car Maintenance",
  "Vehicle > Fuel": "Fuel",
  "Vehicle > Parking": "Parking & Tolls",
  "Vehicle > Vehicle insurance": "Insurance",
  "Vehicle > Vehicle maintenance": "Car Maintenance",
  // Expenses filed under an income category.
  "Income > Interests, dividends": "Fees & Interest",
  "Income > Refunds (tax, purchase)": "Other",
};

/** Same, for income. Money back on a purchase is a refund, hence the default. */
const INCOME_TARGET: Record<string, string> = {
  Income: "Other Income",
  "Income > Dues & grants": "Other Income",
  "Income > Gifts": "Bonuses & Gifts",
  "Income > Interests, dividends": "Investments & Interest",
  "Income > Lending, renting": "Loans Received",
  "Income > Refunds (tax, purchase)": "Refunds & Cashback",
  "Income > Sale": "Sales & Rentals",
  "Income > Wage, invoices": "Salary",
  "Investments > Financial investments": "Investments & Interest",
  "Shopping > Gifts, joy": "Bonuses & Gifts",
  Others: "Other Income",
};
const INCOME_DEFAULT = "Refunds & Cashback";

const LENDERS = /^(banco |siman$|farmavalue$)/i;

/** Categories that mixed two things: the payee or the note decides. */
function refine(key: string, target: string, r: Row): string {
  const payee = r.payee ?? "";
  const note = r.note ?? "";
  const expense = r.type !== "INCOME";

  if (expense && /^pedidosya$/i.test(payee)) {
    if (key === "Food & Drinks" || key === "Food & Drinks > Restaurant, fast-food") {
      return "Delivery";
    }
  }
  if (expense && key === "Food & Drinks" && /^super(cito| selectos)/i.test(payee)) {
    return "Groceries";
  }
  if (key === "Financial expenses > Loan, interests") {
    const isInterest = LENDERS.test(payee) || /inter[eé]s/i.test(note);
    if (expense) return isInterest || !payee ? "Fees & Interest" : "Debt Payment";
    return isInterest ? "Investments & Interest" : "Loans Received";
  }
  if (key === "Life & Entertainment > Wellness, beauty" && /^gym$/i.test(payee)) {
    return "Fitness & Gym";
  }
  if (!expense) {
    if (key === "Income" && /^tdw$/i.test(payee)) return "Salary";
    if (key === "Income > Interests, dividends" && /^hacienda$/i.test(payee)) {
      return "Refunds & Cashback";
    }
    if (key === "Income > Lending, renting" && /alquiler|dep[oó]sito/i.test(note)) {
      return "Sales & Rentals";
    }
  }
  return target;
}

type Row = {
  id: number;
  type: RecordType;
  amount: number;
  categoryId: number;
  payee: string | null;
  note: string | null;
};

type Backup = {
  organizationId: string;
  createdAt: string;
  createdCategoryIds: number[];
  records: { id: number; from: number; to: number }[];
};

const arg = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

async function undo(orgId: string, file: string) {
  const backup = JSON.parse(readFileSync(file, "utf8")) as Backup;
  if (backup.organizationId !== orgId) throw new Error("Backup is from another Space");
  const restored = await db.$transaction(
    async (tx) => {
      // Records recategorized since the migration keep the user's choice.
      const n = await tx.$executeRaw`
        UPDATE "Record" r SET "categoryId" = b."from"
        FROM jsonb_to_recordset(${JSON.stringify(backup.records)}::jsonb)
          AS b("id" int, "from" int, "to" int)
        WHERE r."id" = b."id" AND r."categoryId" = b."to"
          AND r."organizationId" = ${orgId}::uuid`;
      for (const id of backup.createdCategoryIds) {
        const used =
          (await tx.record.count({ where: { categoryId: id } })) +
          (await tx.budgetCategory.count({ where: { categoryId: id } })) +
          (await tx.recurring.count({ where: { categoryId: id } }));
        if (used === 0) {
          await tx.category.update({ where: { id }, data: { deletedAt: new Date() } });
        }
      }
      return n;
    },
    { timeout: 60_000 },
  );
  console.log(`[ok] Restored ${restored} of ${backup.records.length} records.`);
}

async function main() {
  const orgId = arg("org");
  if (!orgId) throw new Error("Missing --org=<organization id>");
  const undoFile = arg("undo");
  if (undoFile) return undo(orgId, undoFile);

  const apply = process.argv.includes("--apply");
  const backupFile = arg("backup");
  if (apply && !backupFile) throw new Error("--apply needs --backup=<file.json>");
  if (backupFile && existsSync(backupFile)) {
    throw new Error(`${backupFile} already exists; it will not be overwritten`);
  }

  const categories = await db.category.findMany({
    where: { organizationId: orgId },
    select: {
      id: true,
      name: true,
      deletedAt: true,
      parent: { select: { name: true } },
    },
  });
  const legacy = new Map(
    categories
      .filter((c) => c.deletedAt)
      .map((c) => [c.id, c.parent ? `${c.parent.name} > ${c.name}` : c.name]),
  );
  // Active names are unique per Space (partial unique index).
  const active = new Map(categories.filter((c) => !c.deletedAt).map((c) => [c.name, c.id]));

  const rows: Row[] = (
    await db.record.findMany({
      where: { organizationId: orgId, categoryId: { in: [...legacy.keys()] } },
      select: {
        id: true,
        type: true,
        amount: true,
        categoryId: true,
        note: true,
        payee: { select: { name: true } },
      },
      orderBy: { id: "asc" },
    })
  ).map((r) => ({ ...r, categoryId: r.categoryId!, payee: r.payee?.name ?? null }));

  const plan: { id: number; from: number; target: string }[] = [];
  const summary = new Map<string, { n: number; sum: number }>();
  const problems = new Set<string>();
  for (const r of rows) {
    const key = legacy.get(r.categoryId)!;
    const base =
      r.type === "INCOME" ? (INCOME_TARGET[key] ?? INCOME_DEFAULT) : EXPENSE_TARGET[key];
    if (!base) {
      problems.add(`No target for ${r.type} in "${key}"`);
      continue;
    }
    const target = refine(key, base, r);
    if (!active.has(target) && !NEW_CATEGORIES.some((c) => c.name === target)) {
      problems.add(`Target "${target}" does not exist in this Space`);
      continue;
    }
    plan.push({ id: r.id, from: r.categoryId, target });
    const line = `${key}  →  ${target}${r.type === "INCOME" ? "  (income)" : ""}`;
    const s = summary.get(line) ?? { n: 0, sum: 0 };
    summary.set(line, { n: s.n + 1, sum: s.sum + r.amount });
  }

  for (const [line, s] of [...summary].sort(([a], [b]) => a.localeCompare(b))) {
    console.log(`${String(s.n).padStart(4)}  ${(s.sum / 100).toFixed(2).padStart(10)}  ${line}`);
  }
  if (problems.size > 0) throw new Error([...problems].join("\n"));

  const toCreate = NEW_CATEGORIES.filter(
    (c) => !active.has(c.name) && plan.some((x) => x.target === c.name),
  );
  console.log(`\nRecords to move: ${plan.length} of ${rows.length}`);
  console.log(`Categories to create: ${toCreate.map((c) => c.nameEs).join(", ") || "none"}`);
  if (!apply) {
    console.log("\n[dry run] Nothing changed.");
    return;
  }
  if (plan.length === 0) return;

  const totals = () =>
    db.record.aggregate({
      where: { organizationId: orgId },
      _count: true,
      _sum: { amount: true },
    });
  const before = await totals();

  await db.$transaction(
    async (tx) => {
      const createdCategoryIds: number[] = [];
      for (const { parent, ...c } of toCreate) {
        const row = await tx.category.create({
          data: {
            ...c,
            nameEn: c.name,
            organizationId: orgId,
            parentId: parent ? (active.get(parent) ?? null) : null,
          },
          select: { id: true },
        });
        active.set(c.name, row.id);
        createdCategoryIds.push(row.id);
      }
      const records = plan.map((x) => ({ id: x.id, from: x.from, to: active.get(x.target)! }));
      const backup: Backup = {
        organizationId: orgId,
        createdAt: new Date().toISOString(),
        createdCategoryIds,
        records,
      };
      writeFileSync(backupFile!, JSON.stringify(backup));

      // Raw on purpose: Prisma would bump `updatedAt` on every record.
      const moved = await tx.$executeRaw`
        UPDATE "Record" r SET "categoryId" = b."to"
        FROM jsonb_to_recordset(${JSON.stringify(records)}::jsonb)
          AS b("id" int, "from" int, "to" int)
        WHERE r."id" = b."id" AND r."categoryId" = b."from"
          AND r."organizationId" = ${orgId}::uuid`;
      if (moved !== records.length) {
        throw new Error(`Expected ${records.length} records, moved ${moved}. Rolled back.`);
      }
    },
    { timeout: 60_000 },
  );

  const after = await totals();
  const left = await db.record.count({
    where: { organizationId: orgId, categoryId: { in: [...legacy.keys()] } },
  });
  console.log(`\n[ok] Moved ${plan.length} records. Left in legacy categories: ${left}`);
  console.log(
    `Records ${before._count} → ${after._count} · total ${before._sum.amount} → ${after._sum.amount} (minor units)`,
  );
  console.log(`Backup: ${backupFile}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
