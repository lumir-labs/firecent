import assert from "node:assert/strict";
import { test } from "node:test";
import {
  baselineRanges,
  monthFindings,
  monthlyHistory,
  periodAnalytics,
  shiftRange,
  spendingCalendar,
  topHabit,
  vitalSigns,
  yearAgoRange,
} from "./analytics.ts";

const cat = (id, name) => ({ id, name, nameEn: name, nameEs: null, icon: null, color: null });
const FOOD = cat(1, "Food & Dining");
const DELIVERY = cat(2, "Delivery");
const HOUSING = cat(3, "Housing");
const row = (date, amount, extra = {}) => ({
  date,
  amount,
  type: amount < 0 ? "EXPENSE" : "INCOME",
  accountId: 1,
  ignored: false,
  nature: "NECESITO",
  category: null,
  parent: null,
  payee: null,
  ...extra,
});
const DEC = { from: "2026-12-01", to: "2026-12-31" };

test("periods step back by calendar, across years and short months", () => {
  assert.deepEqual(shiftRange("month", { from: "2027-01-01", to: "2027-01-31" }, 1), DEC);
  assert.deepEqual(shiftRange("month", { from: "2026-03-01", to: "2026-03-31" }, 1), {
    from: "2026-02-01",
    to: "2026-02-28",
  });
  assert.deepEqual(shiftRange("week", { from: "2026-12-21", to: "2026-12-27" }, 1), {
    from: "2026-12-14",
    to: "2026-12-20",
  });
  assert.equal(yearAgoRange("year", { from: "2026-01-01", to: "2026-12-31" }), null);
});

test("the usual skips periods the history does not fully cover", () => {
  assert.equal(baselineRanges("month", DEC, "2026-09-15").length, 2);
  assert.equal(baselineRanges("month", DEC, null).length, 0);
  const year = { from: "2025-01-01", to: "2025-12-31" };
  assert.equal(baselineRanges("year", year, "2024-01-31").length, 1);
  assert.equal(baselineRanges("year", year, "2024-03-01").length, 0);
});

test("an open month compares up to the same day and forecasts what is left", () => {
  const rows = [
    row("2026-10-05", -100_00),
    row("2026-10-25", -800_00), // rent, after day 10
    row("2026-11-05", -300_00),
    row("2026-11-25", -600_00),
    row("2026-12-05", -250_00),
    row("2026-12-06", 1000_00),
    row("2026-12-07", -999_00, { ignored: true }),
  ];
  const r = periodAnalytics({
    unit: "month",
    range: DEC,
    today: "2026-12-10",
    firstDay: "2026-10-01",
    rows,
  });
  assert.equal(r.elapsedDays, 10);
  assert.equal(r.now.out, 250_00);
  assert.equal(r.now.in, 1000_00);
  assert.equal(r.previous.out, 300_00);
  assert.equal(r.usual.out, 200_00);
  assert.deepEqual(r.forecast, {
    out: 250_00 + 700_00,
    low: 250_00 + 600_00,
    high: 250_00 + 800_00,
    periods: 2,
  });
  assert.equal(r.series.length, 31);
  assert.equal(r.series[9].out, 250_00);
  assert.equal(r.series[10].out, null);
  assert.equal(r.series[30].prevOut, null); // November has 30 days
});

test("a finished month compares whole and has no forecast", () => {
  const r = periodAnalytics({
    unit: "month",
    range: { from: "2026-02-01", to: "2026-02-28" },
    today: "2026-12-10",
    firstDay: "2026-01-01",
    rows: [row("2026-01-31", -50_00), row("2026-02-10", -20_00)],
  });
  assert.equal(r.previous.out, 50_00);
  assert.equal(r.forecast, null);
});

test("categories roll up to the parent and keep ones that stopped", () => {
  const r = periodAnalytics({
    unit: "month",
    range: DEC,
    today: "2027-01-15",
    firstDay: "2026-11-01",
    rows: [
      row("2026-11-03", -40_00, { category: DELIVERY, parent: FOOD }),
      row("2026-11-03", -90_00, { category: HOUSING }),
      row("2026-12-03", -60_00, { category: DELIVERY, parent: FOOD }),
      row("2026-12-04", -10_00, { category: FOOD }),
    ],
  });
  assert.deepEqual(
    r.categories.map((c) => [c.info.name, c.now, c.usual]),
    [
      ["Food & Dining", 70_00, 40_00],
      ["Housing", 0, 90_00],
    ],
  );
  assert.equal(r.categories[0].children[0].now, 60_00);
});

test("refunds and loans count as income but are told apart", () => {
  const r = periodAnalytics({
    unit: "month",
    range: DEC,
    today: "2026-12-10",
    firstDay: null,
    rows: [
      row("2026-12-01", 500_00),
      row("2026-12-02", 80_00, { category: cat(9, "Refunds & Cashback") }),
      row("2026-12-03", -12_00, { category: cat(8, "Fees & Interest") }),
    ],
  });
  assert.equal(r.now.in, 580_00);
  assert.equal(r.now.notEarned, 80_00);
  assert.equal(r.now.financeCost, 12_00);
  assert.equal(r.usual, null);
  assert.equal(r.previous, null);
});

test("calendar shades by quartile, so rent does not wash out the rest", () => {
  const c = spendingCalendar(
    [
      row("2026-12-01", -800_00),
      row("2026-12-02", -5_00),
      row("2026-12-03", -10_00),
      row("2026-12-04", -20_00),
    ],
    "2026-12",
    "2026-12-10",
  );
  assert.equal(c.days[4].level, 0);
  assert.ok(c.days[0].level > c.days[2].level);
  assert.ok(c.days[3].level > c.days[1].level);
  assert.equal(c.noSpendDays, 6);
  assert.equal(c.days[10].future, true);
});

test("monthly history carries opening balances and splits card debt", () => {
  const months = monthlyHistory({
    rows: [
      row("2026-11-10", -30_00, { accountId: 2 }),
      row("2026-12-01", 100_00),
      row("2026-12-02", -100_00, { type: "TRANSFER", ignored: true }),
      row("2026-12-30", -999_00), // later than today
    ],
    ym: "2026-12",
    today: "2026-12-10",
    firstDay: "2026-11-01",
    opening: new Map([[1, 200_00], [2, -50_00]]),
    cardIds: new Set([2]),
  });
  assert.deepEqual(
    months.map((m) => [m.month, m.own, m.owe]),
    [
      ["2026-11", 200_00, 80_00],
      ["2026-12", 200_00, 80_00],
    ],
  );
});

test("a habit needs repetition and is a want", () => {
  const p = { id: 1, name: "PedidosYa" };
  const buy = (i, nature) => row(`2026-12-0${i}`, -9_00, { payee: p, nature });
  const days = [1, 2, 3, 4, 5, 6];
  assert.equal(topHabit(days.map((i) => buy(i, "NECESITO")), "2026-12-10"), null);
  const h = topHabit(days.map((i) => buy(i, "QUIERO")), "2026-12-10");
  assert.equal(h.count, 6);
  assert.equal(h.yearly, Math.round((54_00 / 90) * 365));
});

test("vital signs average complete months and grade them", () => {
  const months = ["2026-10", "2026-11"];
  const v = vitalSigns({
    rows: [
      ...months.flatMap((m) => [row(`${m}-01`, 1000_00), row(`${m}-15`, -1200_00)]),
      row("2026-12-02", -9000_00), // open month: not averaged
    ],
    today: "2026-12-10",
    firstDay: "2026-10-01",
    liquid: 600_00,
    cards: [{ id: 1, name: "Visa", debt: 3000_00, rate: 48, monthlyInterest: 120_00 }],
  });
  assert.equal(v.months, 2);
  assert.equal(v.margin.rate, -0.2);
  assert.equal(v.margin.level, "bad");
  assert.equal(v.cushion.days, 15);
  assert.equal(v.cushion.level, "bad");
  assert.equal(v.debt.level, "bad");
});

test("vital signs stay silent without a complete month", () => {
  const v = vitalSigns({ rows: [], today: "2026-12-10", firstDay: "2026-12-01", liquid: 0, cards: [] });
  assert.equal(v.margin, null);
  assert.equal(v.cushion, null);
  assert.equal(v.debt.level, "good");
});

test("findings ignore obligations and name what drove the change", () => {
  const f = monthFindings({
    rows: [
      row("2026-11-20", -800_00, { nature: "DEBO", category: HOUSING }),
      row("2026-12-02", -800_00, { nature: "DEBO", category: HOUSING }),
      row("2026-11-03", -40_00, { nature: "QUIERO", category: DELIVERY, parent: FOOD }),
      row("2026-12-03", -90_00, { nature: "QUIERO", category: DELIVERY, parent: FOOD }),
    ],
    today: "2026-12-10",
    firstDay: "2026-11-01",
    cards: [
      { id: 1, name: "Low", debt: 100_00, rate: 20, monthlyInterest: 2_00 },
      { id: 2, name: "High", debt: 100_00, rate: 50, monthlyInterest: 4_00 },
    ],
  });
  assert.deepEqual(f.map((x) => x.kind), ["interest", "up"]);
  assert.equal(f[0].card.name, "High");
  assert.equal(f[0].yearly, 72_00);
  assert.equal(f[1].driver.name, "Delivery");
});
