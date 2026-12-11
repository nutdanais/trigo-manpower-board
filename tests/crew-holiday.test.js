/* The crew page and a holiday (migration-2026-12-18-crew-holiday.sql): a day-off card (kind 'off') shows only when
   it is a change, for someone taken off that day's plan; otherwise the person's next card shows as before.
     node --test tests/crew-holiday.test.js */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Crew = require("../crew.js");

test("crew page: a day off shows only when it is a change", () => {
  const now = new Date("2026-12-11T18:00:00");
  const off = { send_id: "s1", date: "2026-12-12", card: { kind: "off", date: "2026-12-12" }, change: null };
  const offChanged = { ...off, send_id: "s2", change: "major", was: { kind: "mission", host: "Host A" } };
  const monday = { send_id: "s3", date: "2026-12-14", card: { kind: "mission", shift: "day", start: "08:00", end: "17:00" } };
  assert.deepEqual(Crew.cardsToShow([off, monday], now).map((c) => c.send_id), ["s3"], "an unchanged day off is left out");
  assert.deepEqual(Crew.cardsToShow([offChanged, monday], now).map((c) => c.send_id), ["s2", "s3"], "a change to a day off shows first");
  assert.equal(Crew.cardsToShow([offChanged], new Date("2026-12-13T00:00:01")).length, 0, "and is gone after its day");
});
