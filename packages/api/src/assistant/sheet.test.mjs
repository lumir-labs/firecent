import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkAgainstStatement, suspectsFor } from "./balance-check.ts";
import { runDeterministicReconciliation } from "./reconciliation.ts";
import { applySheet, describeSheet, findOffsets, mentionsAmount, parseSheetNumber, readStatementSheet } from "./sheet.ts";

const T = "\t";
const line = (...c) => c.join(T);
const CARD = [
  line("Resumen movimientos"),
  line("Saldo anterior", "Cargos del mes", "Abonos del mes", "Saldo actual", "Disponible"),
  line("1,897.71", "0", "0", "1,897.71", "102.29"),
  line("Fecha de la transacción", "Hora", "Fecha aplicada", "Autorización", "Concepto", "Cargo", "Abono", "Establecimiento"),
  line("21/12/2026", "", "21/12/2026", "642055", "INST BILL PRIN", "0", "77.74", "INST BILL PRIN CR   "),
  line("21/12/2026", "", "21/12/2026", "", "INTERESES CORRI", "42.95", "0", "INTERESES CORRIENTES"),
  line("21/12/2026", "", "21/12/2026", "642055", "ISSUER INST BIL", "77.74", "0", "ISSUER INST BILLING DB"),
  line("11/12/2026", "9:03", "14/12/2026", "094292", "PEDIDOSYA ENVIO", "7.2", "0", "PEDIDOSYA ENVIOS COMID"),
  line("08/12/2026", "", "08/12/2026", "", "COBRO POR PRODU", "0", "43.32", "COBRO POR PRODUCTOS EN MORA"),
].join("\n");

describe("statement spreadsheets", () => {
  test("numbers in the formats banks use", () => {
    for (const [raw, n] of [["1,897.71", 1897.71], ["$ 1.897,71", 1897.71], ["1,200", 1200], ["7.2", 7.2], ["(42.50)", -42.5], ["-3", -3], ["1.234.567", 1234567], ["", null], ["Total", null]]) {
      assert.equal(parseSheetNumber(raw), n, raw);
    }
  });

  test("a balance counts only if the user wrote it", () => {
    assert.ok(mentionsAmount("el esperado es $1,897.71.", -1897.71));
    assert.ok(!mentionsAmount("no me cuadra por 18.52", 182.59));
  });

  test("every row is read, with the sign of its column", () => {
    const { rows } = readStatementSheet(CARD);
    assert.deepEqual(rows.map((r) => [r.date, r.amountMinor]), [
      ["2026-12-21", 7774], ["2026-12-21", -4295], ["2026-12-21", -7774], ["2026-12-11", -720],
      // A fee under "Abono" is money back, whatever its name says.
      ["2026-12-08", 4332],
    ]);
    assert.equal(rows[3].time, "09:03");
    assert.equal(rows[3].description, "PEDIDOSYA ENVIOS COMID");
    assert.deepEqual([...findOffsets(rows)].sort(), [0, 2]);
  });

  test("does not guess: unclear tables are left to the model", () => {
    assert.equal(readStatementSheet("hola\tmundo"), null);
    const head = line("Fecha", "Descripción", "Cargo", "Abono");
    assert.equal(readStatementSheet([head, line("05/06/2026", "A", "1", "")].join("\n")), null);
    assert.equal(readStatementSheet([head, line("25/06/2026", "A", "1x,,", ""), line("26/6?", "B", "2", "")].join("\n")), null);
    assert.equal(readStatementSheet([line("Fecha", "Descripción", "Monto"), line("25/06/2026", "A", "1")].join("\n")), null);
    assert.equal(readStatementSheet([head, line("6/25/26", "A", "-1", "")].join("\n")).rows[0].amountMinor, -100);
  });

  test("the model only names merchants; invented balances are dropped", () => {
    const reading = readStatementSheet(CARD);
    assert.ok(!describeSheet(reading).includes("7.2"));
    const extract = applySheet(
      { balanceConvention: "SIGNED", closingBalance: 1897.71, openingBalance: 1960.96, availableBalance: 5, statementTotalCharges: 104.01, transactions: [] },
      reading,
      new Map([[4, { payeeId: 7, categoryId: 3 }], [5, { type: "EXPENSE" }]]),
      true,
    );
    assert.equal(extract.transactions.length, 5);
    assert.deepEqual([extract.closingBalance, extract.openingBalance, extract.availableBalance, extract.statementTotalCharges], [1897.71, null, null, null]);
    assert.equal(extract.transactions[3].payeeId, 7);
    assert.deepEqual([extract.transactions[4].direction, extract.transactions[4].type], ["IN", "TRANSFER"]);

    // The balance can come in a photo sent along with the spreadsheet.
    const photo = (text) =>
      applySheet({ balanceConvention: "SIGNED", closingBalance: 2013.03, transactions: [] }, reading, new Map(), true, text).closingBalance;
    assert.equal(photo("Saldo actual: $2,013.03"), 2013.03);
    assert.equal(photo(null), 2013.03);
    // Even when the model forgets to pass it.
    assert.equal(applySheet({ balanceConvention: "SIGNED", transactions: [] }, reading, new Map(), true, "Saldo actual: $2,013.03").closingBalance, 2013.03);
    assert.equal(applySheet({ balanceConvention: "SIGNED", closingBalance: 2088.46, transactions: [] }, reading, new Map(), true, "Saldo al último corte: $2,088.46\nSaldo actual: $2,013.03").closingBalance, 2013.03);
    assert.equal(photo("Saldo al corte: $2,088.46"), null);

    const { rows, summary } = runDeterministicReconciliation({
      account: { id: 1, name: "Gold", type: "CREDIT_CARD", currency: "USD", color: null, last4: null },
      currentDbBalanceMinor: -189771 + 4295 + 720 - 4332,
      dbBalanceAtPeriodEndMinor: -189771 + 4295 + 720 - 4332,
      hasRecordsAfterPeriod: false, latestDbRecord: null, extracts: [extract], existingAccountRecords: [],
      payees: [], payeeDefaultCategory: new Map(), historicalNoteToPayee: new Map(), categories: [], openUnmatchedTransfers: [],
    });
    assert.deepEqual(rows.filter((r) => !r.selected).map((r) => Math.abs(r.amountMinor)), [7774, 7774]);
    assert.equal(summary.status, "MATCHED");
  });
});

describe("why a balance does not match", () => {
  const b = (date, amountMinor, offsets) => ({ date, amountMinor, description: "x", offsets });
  const r = (id, date, amountMinor) => ({ id, date, amountMinor, label: "y" });

  test("several missing rows explain a difference no single record has", () => {
    const c = checkAgainstStatement(
      [b("2026-12-21", -4295), b("2026-12-21", -9), b("2026-12-21", 7774, true), b("2026-12-21", -7774, true), b("2026-12-17", 14472)],
      [r(1, "2026-12-17", 14472)],
    );
    assert.equal(c.explainedMinor, -4304);
    assert.deepEqual([c.matched, c.missing.length, c.offsetting], [1, 2, 2]);
  });

  test("extra, wrong sign, other date and later records are told apart", () => {
    const c = checkAgainstStatement(
      [b("2026-12-01", -100), b("2026-12-10", 500), b("2026-12-02", -300), b("2026-12-20", -700)],
      [r(1, "2026-12-01", -100), r(2, "2026-12-10", -500), r(3, "2026-12-15", -300), r(4, "2026-12-05", -900), r(5, "2026-12-28", -50), r(6, "2026-10-01", -700)],
    );
    assert.deepEqual(c.wrongSign.map((w) => w.record.id), [2]);
    assert.deepEqual(c.otherDate.map((w) => w.record.id), [3]);
    assert.deepEqual(c.extra.map((x) => x.id), [4]);
    assert.deepEqual(c.after.map((x) => x.id), [5]);
    // An old record with the same amount is only a hint, never a match.
    assert.equal(c.missing[0].similar.id, 6);
    assert.equal(c.explainedMinor, -700 + 900 + 1000);
  });

  test("without a statement only single records are suspects", () => {
    const l = [r(1, "2026-12-01", -500), r(2, "2026-12-02", -500), r(3, "2026-11-01", -250)];
    assert.deepEqual(suspectsFor(l, 500).map((s) => [s.record.id, s.reason]), [[1, "REPEATED"], [2, "REPEATED"], [3, "WRONG_SIGN"]]);
    assert.deepEqual(suspectsFor(l, 0), []);
  });
});
