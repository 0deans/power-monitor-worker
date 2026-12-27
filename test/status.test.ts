import test from "node:test";
import assert from "node:assert/strict";
import { advance, formatDuration, localRange, localTime, timeout } from "../src/status.ts";

const start = Date.UTC(2026, 0, 1);
const first = advance(undefined, start, true);

await test("starts once in compact Ukrainian and extends the deadline on each ping", () => {
  assert.equal(first.messages.join("\n"), "🟢 Світло є\nМонітор запущено · 01.01 02:00");
  assert.equal(first.since, start);
  const next = advance(first, start + 60000, true);
  assert.equal(next.messages.length, 0);
  assert.equal(next.since, start);
  assert.equal(advance(next, start + timeout, false).offline, false);
});

await test("one warning and one recovery for a continuous gap with last outage recorded", () => {
  const lost = advance(first, start + timeout, false);
  assert.equal(lost.messages.join("\n"), "🔴 Світла немає\nОстанній сигнал: 01.01 02:00");
  assert.equal(lost.since, start);
  const repeat = advance(lost, start + 240000, false);
  assert.equal(repeat.messages.length, 0);
  const back = advance(repeat, start + 310000, true);
  assert.equal(
    back.messages.join("\n"),
    "🟢 Світло з'явилося\nНе було: 5 хв 10 с\nЧас: 01.01 02:05",
  );
  assert.equal(back.offline, false);
  assert.equal(back.since, start + 310000);
  assert.deepEqual(back.lastOutage, { start, end: start + 310000 });
});

await test("delayed alarm cannot hide an outage", () => {
  const late = advance(first, start + timeout + 1, true);
  assert.equal(late.messages.length, 2);
  assert.equal(late.offline, false);
  assert.deepEqual(late.lastOutage, { start, end: start + timeout + 1 });
});

await test("Kyiv summer time, midnight formatting, and legacy snapshot without since", () => {
  assert.equal(localTime(Date.UTC(2026, 6, 1)), "01.07 03:00");
  assert.equal(localTime(Date.UTC(2026, 11, 26, 22, 5)), "27.12 00:05");
  const legacy = advance({ last: start, offline: false }, start + 60000, true);
  assert.equal(legacy.since, start);
});

await test("localRange formats same-day, cross-day, and cross-year intervals compactly", () => {
  assert.equal(
    localRange(Date.UTC(2026, 11, 27, 12, 10), Date.UTC(2026, 11, 27, 15, 6)),
    "27.12, 14:10 → 17:06",
  );
  assert.equal(
    localRange(Date.UTC(2026, 11, 27, 20, 10), Date.UTC(2026, 11, 27, 23, 5)),
    "27.12 22:10 → 28.12 01:05",
  );
  assert.equal(
    localRange(Date.UTC(2025, 11, 27, 12, 10), Date.UTC(2026, 11, 27, 15, 6)),
    "27.12 14:10 → 27.12 17:06",
  );
});

await test("formatDuration keeps compact Ukrainian units", () => {
  assert.equal(formatDuration(0), "0 с");
  assert.equal(formatDuration(45), "45 с");
  assert.equal(formatDuration(310), "5 хв 10 с");
  assert.equal(formatDuration(840), "14 хв");
  assert.equal(formatDuration(7_205), "2 год");
  assert.equal(formatDuration(10_560), "2 год 56 хв");
  assert.equal(formatDuration(90_060), "1 д 1 год");
  assert.equal(formatDuration(172_800), "2 д");
});
