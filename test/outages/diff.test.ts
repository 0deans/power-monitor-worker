import { describe, expect, it } from "vitest";
import { toPayload } from "../../src/bot/format.ts";
import { buildScheduleChangeMessage } from "../../src/outages/messages.ts";
import type { DaySchedule } from "../../src/outages/schemas.ts";

const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);

const todayScheduled: DaySchedule = {
  dateKey: "2026-12-27",
  status: "ScheduleApplies",
  slots: [
    { start: 270, end: 630 },
    { start: 810, end: 1260 },
  ],
};

const tomorrowWaiting: DaySchedule = {
  dateKey: "2026-12-28",
  status: "WaitingForSchedule",
  slots: [],
};

const tomorrowScheduled: DaySchedule = {
  dateKey: "2026-12-28",
  status: "ScheduleApplies",
  slots: [{ start: 480, end: 720 }],
};

describe("buildScheduleChangeMessage", () => {
  it("skips initial today baseline and waiting tomorrow", () => {
    expect(
      buildScheduleChangeMessage({
        nowMs,
        previousGroupKey: undefined,
        nextGroupKey: "7.1",
        previousDays: {},
        nextDays: { "2026-12-27": todayScheduled, "2026-12-28": tomorrowWaiting },
        hadBaseline: false,
      }),
    ).toBeUndefined();
  });

  it("alerts on initial emergency and new tomorrow schedule", () => {
    const formatted = buildScheduleChangeMessage({
      nowMs,
      previousGroupKey: undefined,
      nextGroupKey: "7.1",
      previousDays: {},
      nextDays: {
        "2026-12-27": { dateKey: "2026-12-27", status: "EmergencyShutdowns", slots: [] },
        "2026-12-28": tomorrowScheduled,
      },
      hadBaseline: false,
    });

    expect(formatted?.text).toBe(
      [
        "🚨 Екстрені відключення (27.12)\nГрафік тимчасово не діє.",
        "📅 З'явився графік · завтра (28.12)\n08:00 → 12:00 · 4 год\nБез світла: 4 год",
      ].join("\n\n"),
    );
  });

  it("ignores identical schedules and initial no-outages", () => {
    expect(
      buildScheduleChangeMessage({
        nowMs,
        previousGroupKey: "7.1",
        nextGroupKey: "7.1",
        previousDays: { "2026-12-27": todayScheduled, "2026-12-28": tomorrowWaiting },
        nextDays: {
          "2026-12-27": {
            dateKey: "2026-12-27",
            status: "ScheduleApplies",
            slots: [
              { start: 270, end: 630 },
              { start: 810, end: 1260 },
            ],
          },
          "2026-12-28": tomorrowWaiting,
        },
        hadBaseline: true,
      }),
    ).toBeUndefined();

    expect(
      buildScheduleChangeMessage({
        nowMs,
        previousGroupKey: undefined,
        nextGroupKey: "7.1",
        previousDays: {},
        nextDays: { "2026-12-27": { dateKey: "2026-12-27", status: "NoOutages", slots: [] } },
        hadBaseline: false,
      }),
    ).toBeUndefined();

    expect(
      buildScheduleChangeMessage({
        nowMs,
        previousGroupKey: "7.1",
        nextGroupKey: "7.1",
        previousDays: { "2026-12-27": todayScheduled },
        nextDays: {
          "2026-12-27": todayScheduled,
          "2026-12-28": { dateKey: "2026-12-28", status: "ScheduleApplies", slots: [] },
        },
        hadBaseline: true,
      }),
    ).toBeUndefined();
  });

  it("formats edits without strikethrough or blockquote entities", () => {
    const edited = buildScheduleChangeMessage({
      nowMs,
      previousGroupKey: "7.1",
      nextGroupKey: "7.1",
      previousDays: { "2026-12-27": todayScheduled, "2026-12-28": tomorrowWaiting },
      nextDays: {
        "2026-12-27": {
          dateKey: "2026-12-27",
          status: "ScheduleApplies",
          slots: [
            { start: 270, end: 600 },
            { start: 810, end: 1260 },
          ],
        },
        "2026-12-28": { dateKey: "2026-12-28", status: "NoOutages", slots: [] },
      },
      hadBaseline: true,
    });

    expect(edited?.text).toBe(
      [
        "📅 Змінився графік · сьогодні (27.12)\nБуло: 04:30 → 10:30, 13:30 → 21:00\nСтало: 04:30 → 10:00, 13:30 → 21:00\nБез світла: 13 год",
        "🟢 Відключень не заплановано (28.12)\nНа завтра світло за графіком буде.",
      ].join("\n\n"),
    );

    expect(edited).toBeDefined();
    if (edited) {
      const payload = toPayload(edited);
      expect(
        payload.entities?.every((entity) => {
          return entity.type === "bold" || entity.type === "italic" || entity.type === "code";
        }),
      ).toBe(true);
    }

    expect(
      buildScheduleChangeMessage({
        nowMs,
        previousGroupKey: "7.1",
        nextGroupKey: "7.1",
        previousDays: { "2026-12-27": todayScheduled },
        nextDays: { "2026-12-27": { dateKey: "2026-12-27", status: "NoOutages", slots: [] } },
        hadBaseline: true,
      })?.text,
    ).toBe("🟢 Відключення скасовано (27.12)\nНа сьогодні світло за графіком буде.");

    expect(
      buildScheduleChangeMessage({
        nowMs,
        previousGroupKey: "7.1",
        nextGroupKey: "7.1",
        previousDays: {
          "2026-12-27": { dateKey: "2026-12-27", status: "EmergencyShutdowns", slots: [] },
        },
        nextDays: { "2026-12-27": { dateKey: "2026-12-27", status: "NoOutages", slots: [] } },
        hadBaseline: true,
      })?.text,
    ).toBe("🟢 Екстрені скасовано (27.12)\nНа сьогодні відключень не заплановано.");

    expect(
      buildScheduleChangeMessage({
        nowMs,
        previousGroupKey: "7.1",
        nextGroupKey: "9.2",
        previousDays: { "2026-12-27": todayScheduled },
        nextDays: {
          "2026-12-27": {
            dateKey: "2026-12-27",
            status: "ScheduleApplies",
            slots: [{ start: 540, end: 720 }],
          },
        },
        hadBaseline: true,
      })?.text,
    ).toBe(
      [
        "ℹ️ Змінилася черга: 7.1 → 9.2",
        "📅 З'явився графік · сьогодні (27.12)\n09:00 → 12:00 · 3 год\nБез світла: 3 год",
      ].join("\n\n"),
    );
  });
});
