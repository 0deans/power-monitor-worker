import test from "node:test";
import assert from "node:assert/strict";
import { advance, timeout } from "../src/status.ts";

const start = Date.UTC(2026, 0, 1);
const first = advance(undefined, start, true);
await test("starts once and extends the deadline on each ping", () => {
  assert.match(first.messages.join(" "), /02:00:00 Kyiv/);
  const next = advance(first, start + 60000, true);
  assert.equal(next.messages.length, 0);
  assert.equal(advance(next, start + timeout, false).offline, false);
});
await test("one warning and one recovery for a continuous gap", () => {
  const lost = advance(first, start + timeout, false);
  assert.equal(lost.messages.length, 1);
  assert.match(lost.messages.join(" "), /02:03:00/);
  const repeat = advance(lost, start + 240000, false);
  assert.equal(repeat.messages.length, 0);
  const back = advance(repeat, start + 310000, true);
  assert.match(back.messages.join(" "), /5 min 10 s/);
  assert.equal(back.offline, false);
});
await test("delayed alarm cannot hide an outage", () => {
  const late = advance(first, start + timeout + 1, true);
  assert.equal(late.messages.length, 2);
  assert.equal(late.offline, false);
});
await test("Kyiv summer time", () => {
  assert.match(advance(undefined, Date.UTC(2026, 6, 1), true).messages.join(" "), /03:00:00/);
});
