import assert from "node:assert/strict";
import { test } from "node:test";
import { localDayOf, localDayStart } from "./local-day.ts";

test("a day starts at local midnight, not UTC", () => {
  assert.equal(localDayStart("2026-12-03", "America/El_Salvador").toISOString(), "2026-12-03T06:00:00.000Z");
  assert.equal(localDayStart("2026-12-31", "America/El_Salvador", 1).toISOString(), "2027-01-01T06:00:00.000Z");
  // Saved at 19:46 local on the 3rd, already the 4th in UTC.
  assert.equal(localDayOf("America/El_Salvador")(new Date("2026-12-04T01:46:51Z")), "2026-12-03");
});

test("follows clock changes and falls back to UTC", () => {
  assert.equal(localDayStart("2026-03-29", "Europe/Madrid").toISOString(), "2026-03-28T23:00:00.000Z");
  assert.equal(localDayStart("2026-03-29", "Europe/Madrid", 1).toISOString(), "2026-03-29T22:00:00.000Z");
  assert.equal(localDayStart("2026-12-03", "Nope/Zone").toISOString(), "2026-12-03T00:00:00.000Z");
});
