/* The crew page's "not sent yet" banner (migration-2026-12-19-crew-check-up.sql): it says Tomorrow when the next
   working day of the person's board is tomorrow, and names the day when it is later (a Friday evening).
     node --test tests/crew-check-up.test.js */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Crew = require("../crew.js");

test("crew page: the not-sent banner names the next working day", () => {
  const fri = new Date("2026-12-11T18:00:00");
  assert.equal(Crew.notSentWord({ next_day: "2026-12-12" }, fri, Crew.EN), "Tomorrow's plan isn't sent yet");
  assert.equal(Crew.notSentWord({ next_day: "2026-12-14" }, fri, Crew.EN), "Mon 14 Dec plan isn't sent yet");
  assert.equal(Crew.notSentWord({ next_day: "2026-12-14" }, fri, Crew.TH), "แผนวันจันทร์ 14 ธ.ค. ยังไม่ได้ส่ง");
  assert.equal(Crew.notSentWord({}, fri, Crew.EN), "Tomorrow's plan isn't sent yet", "an older database without next_day");
  assert.equal(Crew.EN.notSentSub("16:30"), "Usually by 16:30.");
});
