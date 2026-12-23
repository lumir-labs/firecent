import assert from "node:assert/strict";
import { test } from "node:test";
import { cardMinimum, payoffPlan, projectBalance, totalMinimum } from "./planning.ts";

test("projection spends daily from tomorrow and finds the first short day", () => {
  const p = projectBalance({
    today: "2026-12-30",
    days: 3,
    start: 100,
    dailySpend: 10,
    events: [
      { date: "2026-12-20", amount: -20 }, // overdue: today
      { date: "2027-01-01", amount: -65 },
      { date: "2027-01-02", amount: 500 },
      { date: "2027-02-01", amount: -999 }, // outside
    ],
  });
  assert.deepEqual(p.points.map((x) => x.balance), [80, 70, -5, 485]);
  assert.equal(p.firstShort.date, "2027-01-01");
  assert.equal(p.lowest.balance, -5);
});

test("payoff sends the extra to the highest rate first", () => {
  const cards = [
    { id: 1, debt: 1000, rate: 20 },
    { id: 2, debt: 1000, rate: 50 },
  ];
  const plan = payoffPlan(cards, 300);
  assert.equal(plan.order[0].id, 2);
  assert.equal(cards[1].debt, 1000); // input untouched
  const minimums = payoffPlan(cards, null);
  assert.ok(minimums.months > plan.months);
  assert.ok(minimums.interest > plan.interest);
});

test("payoff matches simple cases by hand", () => {
  // 0%: 100 a month on 300 takes 3 months and costs nothing.
  assert.deepEqual(payoffPlan([{ id: 1, debt: 300, rate: 0 }], 100), {
    months: 3,
    interest: 0,
    order: [{ id: 1, month: 3 }],
  });
  // 12% a year is 1% a month: one payment of 101 clears 100.
  const one = payoffPlan([{ id: 1, debt: 100, rate: 12 }], 101);
  assert.equal(one.months, 1);
  assert.ok(Math.abs(one.interest - 1) < 1e-9);
  assert.equal(payoffPlan([], 100).months, 0);
});

test("payoff refuses less than the minimums", () => {
  const cards = [{ id: 1, debt: 2000, rate: 47 }];
  assert.equal(payoffPlan(cards, totalMinimum(cards) - 1), null);
  assert.ok(payoffPlan(cards, totalMinimum(cards)));
  assert.equal(cardMinimum(10, 0), 10);
});
