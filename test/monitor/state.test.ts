import { describe, expect, it } from "vitest";
import { toPayload } from "../../src/bot/format.ts";
import { formatTransitionMessage } from "../../src/monitor/messages.ts";
import { advance, HEARTBEAT_TIMEOUT_MS } from "../../src/monitor/state.ts";

const start = Date.UTC(2026, 0, 1);

describe("heartbeat state machine", () => {
  it("starts once in compact Ukrainian with bold/code entities and extends deadline", () => {
    const first = advance(undefined, start, true);
    const firstMessage = first.events[0]
      ? toPayload(formatTransitionMessage(first.events[0]))
      : undefined;

    expect(firstMessage?.text).toBe("🟢 Світло є\nМонітор запущено · 01.01 02:00");
    expect(
      firstMessage?.entities?.some((entity) => {
        return entity.type === "bold";
      }),
    ).toBe(true);
    expect(
      firstMessage?.entities?.some((entity) => {
        return entity.type === "code";
      }),
    ).toBe(true);
    expect(first.since).toBe(start);

    const next = advance(first, start + 60_000, true);
    expect(next.events).toHaveLength(0);
    expect(next.since).toBe(start);
    expect(advance(next, start + HEARTBEAT_TIMEOUT_MS, false).offline).toBe(false);
  });

  it("emits one warning and one recovery for a continuous gap", () => {
    const first = advance(undefined, start, true);
    const lost = advance(first, start + HEARTBEAT_TIMEOUT_MS, false);
    expect(
      lost.events.map((event) => {
        return formatTransitionMessage(event).text;
      }),
    ).toEqual(["🔴 Світла немає\nОстанній сигнал: 01.01 02:00"]);
    expect(lost.since).toBe(start);

    const repeat = advance(lost, start + 240_000, false);
    expect(repeat.events).toHaveLength(0);

    const back = advance(repeat, start + 310_000, true);
    expect(
      back.events.map((event) => {
        return formatTransitionMessage(event).text;
      }),
    ).toEqual(["🟢 Світло з'явилося\nНе було: 5 хв 10 с · 01.01 02:05"]);
    expect(back.offline).toBe(false);
    expect(back.since).toBe(start + 310_000);
    expect(back.lastOutage).toEqual({ start, end: start + 310_000 });
  });

  it("cannot hide an outage behind a delayed alarm and handles legacy snapshots", () => {
    const first = advance(undefined, start, true);
    const late = advance(first, start + HEARTBEAT_TIMEOUT_MS + 1, true);
    expect(late.events).toHaveLength(2);
    expect(late.offline).toBe(false);
    expect(late.lastOutage).toEqual({ start, end: start + HEARTBEAT_TIMEOUT_MS + 1 });

    const legacy = advance({ last: start, offline: false }, start + 60_000, true);
    expect(legacy.since).toBe(start);
  });
});
