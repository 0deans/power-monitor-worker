import test from "node:test";
import assert from "node:assert/strict";
import { advance, formatDuration, timeout } from "../src/status.ts";

const start = Date.UTC(2026, 0, 1);
const first = advance(undefined, start, true);

await test("starts once in Ukrainian and extends the deadline on each ping", () => {
  const firstText = first.messages.join(" ");
  assert.match(firstText, /Монітор світла онлайн/);
  assert.match(firstText, /02:00:00 \(Київ\)/);
  assert.equal(first.since, start);
  const next = advance(first, start + 60000, true);
  assert.equal(next.messages.length, 0);
  assert.equal(next.since, start);
  assert.equal(advance(next, start + timeout, false).offline, false);
});

await test("one warning and one recovery for a continuous gap with last outage recorded", () => {
  const lost = advance(first, start + timeout, false);
  assert.equal(lost.messages.length, 1);
  assert.match(lost.messages.join(" "), /Можливе відключення світла/);
  assert.match(lost.messages.join(" "), /02:03:00/);
  assert.equal(lost.since, start);
  const repeat = advance(lost, start + 240000, false);
  assert.equal(repeat.messages.length, 0);
  const back = advance(repeat, start + 310000, true);
  assert.match(back.messages.join(" "), /Сигнал відновлено/);
  assert.match(back.messages.join(" "), /5 хв 10 с/);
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

await test("Kyiv summer time and legacy snapshot without since", () => {
  assert.match(advance(undefined, Date.UTC(2026, 6, 1), true).messages.join(" "), /03:00:00/);
  const legacy = advance({ last: start, offline: false }, start + 60000, true);
  assert.equal(legacy.since, start);
});

await test("formatDuration formats Ukrainian units cleanly", () => {
  assert.equal(formatDuration(0), "0 с");
  assert.equal(formatDuration(45), "45 с");
  assert.equal(formatDuration(310), "5 хв 10 с");
  assert.equal(formatDuration(7_205), "2 год 5 с");
  assert.equal(formatDuration(90_060), "1 д 1 год 1 хв");
});
