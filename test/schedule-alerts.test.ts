import assert from "node:assert/strict";
import test from "node:test";
import type { DaySchedule } from "../src/outage.ts";
import {
  alertsKeyboard,
  buildScheduleChangeMessage,
  formatAlertsStatusMessage,
  isScheduleAlertsAllowedByEnv,
} from "../src/schedule-alerts.ts";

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

await test("buildScheduleChangeMessage skips initial today baseline and waiting tomorrow", () => {
  assert.equal(
    buildScheduleChangeMessage({
      nowMs,
      previousGroupKey: undefined,
      nextGroupKey: "7.1",
      previousDays: {},
      nextDays: {
        "2026-12-27": todayScheduled,
        "2026-12-28": tomorrowWaiting,
      },
      hadBaseline: false,
    }),
    undefined,
  );
});

await test("buildScheduleChangeMessage alerts on initial emergency and new tomorrow schedule", () => {
  const message = buildScheduleChangeMessage({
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
  assert.equal(
    message,
    [
      "⚠️ Екстрені відключення (27.12)\nГрафік тимчасово не діє.",
      "📅 З'явився графік на завтра (28.12)\n08:00 → 12:00 (4 год)\nБез світла: 4 год",
    ].join("\n\n"),
  );
});

await test("buildScheduleChangeMessage ignores identical schedules and initial no-outages", () => {
  assert.equal(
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
    undefined,
  );
  assert.equal(
    buildScheduleChangeMessage({
      nowMs,
      previousGroupKey: undefined,
      nextGroupKey: "7.1",
      previousDays: {},
      nextDays: { "2026-12-27": { dateKey: "2026-12-27", status: "NoOutages", slots: [] } },
      hadBaseline: false,
    }),
    undefined,
  );
});

await test("buildScheduleChangeMessage formats slot edits, cancellations, and waiting transitions", () => {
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
  assert.equal(
    edited,
    [
      "📅 Змінився графік на сьогодні (27.12)\nБуло: 04:30 → 10:30, 13:30 → 21:00\nСтало: 04:30 → 10:00, 13:30 → 21:00\nБез світла: 13 год",
      "🟢 Відключень не заплановано (28.12)\nНа завтра світло за графіком буде.",
    ].join("\n\n"),
  );

  const cancelled = buildScheduleChangeMessage({
    nowMs,
    previousGroupKey: "7.1",
    nextGroupKey: "7.1",
    previousDays: { "2026-12-27": todayScheduled },
    nextDays: { "2026-12-27": { dateKey: "2026-12-27", status: "NoOutages", slots: [] } },
    hadBaseline: true,
  });
  assert.equal(cancelled, "🟢 Відключення скасовано (27.12)\nНа сьогодні світло за графіком буде.");
});

await test("buildScheduleChangeMessage formats emergency start/lift and queue reassignment", () => {
  const emergencyStarted = buildScheduleChangeMessage({
    nowMs,
    previousGroupKey: "7.1",
    nextGroupKey: "7.1",
    previousDays: { "2026-12-27": todayScheduled },
    nextDays: { "2026-12-27": { dateKey: "2026-12-27", status: "EmergencyShutdowns", slots: [] } },
    hadBaseline: true,
  });
  assert.equal(emergencyStarted, "⚠️ Екстрені відключення (27.12)\nГрафік тимчасово не діє.");

  const emergencyToSchedule = buildScheduleChangeMessage({
    nowMs,
    previousGroupKey: "7.1",
    nextGroupKey: "7.1",
    previousDays: {
      "2026-12-27": { dateKey: "2026-12-27", status: "EmergencyShutdowns", slots: [] },
    },
    nextDays: {
      "2026-12-27": {
        dateKey: "2026-12-27",
        status: "ScheduleApplies",
        slots: [{ start: 600, end: 840 }],
      },
    },
    hadBaseline: true,
  });
  assert.equal(
    emergencyToSchedule,
    "📅 Екстрені скасовано · графік на сьогодні (27.12)\n10:00 → 14:00 (4 год)\nБез світла: 4 год",
  );

  const emergencyToNoOutages = buildScheduleChangeMessage({
    nowMs,
    previousGroupKey: "7.1",
    nextGroupKey: "7.1",
    previousDays: {
      "2026-12-27": { dateKey: "2026-12-27", status: "EmergencyShutdowns", slots: [] },
    },
    nextDays: { "2026-12-27": { dateKey: "2026-12-27", status: "NoOutages", slots: [] } },
    hadBaseline: true,
  });
  assert.equal(
    emergencyToNoOutages,
    "🟢 Екстрені скасовано (27.12)\nНа сьогодні відключень не заплановано.",
  );

  const reassigned = buildScheduleChangeMessage({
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
  });
  assert.equal(
    reassigned,
    [
      "ℹ️ Змінилася черга: 7.1 → 9.2",
      "📅 З'явився графік на сьогодні (27.12)\n09:00 → 12:00 (3 год)\nБез світла: 3 год",
    ].join("\n\n"),
  );
});

await test("env gate, keyboard, and status message cover all alert states", () => {
  assert.equal(isScheduleAlertsAllowedByEnv(undefined), true);
  assert.equal(isScheduleAlertsAllowedByEnv(""), true);
  assert.equal(isScheduleAlertsAllowedByEnv("true"), true);
  assert.equal(isScheduleAlertsAllowedByEnv("false"), false);
  assert.equal(isScheduleAlertsAllowedByEnv(" FALSE "), false);
  assert.equal(isScheduleAlertsAllowedByEnv("0"), false);
  assert.equal(isScheduleAlertsAllowedByEnv("off"), false);

  assert.deepEqual(alertsKeyboard(true), {
    inline_keyboard: [[{ text: "🔕 Вимкнути сповіщення", callback_data: "alerts:off" }]],
  });
  assert.deepEqual(alertsKeyboard(false), {
    inline_keyboard: [[{ text: "🔔 Увімкнути сповіщення", callback_data: "alerts:on" }]],
  });

  assert.equal(
    formatAlertsStatusMessage(true, false, false),
    "ℹ️ Адресу для графіка ще не налаштовано.",
  );
  assert.equal(
    formatAlertsStatusMessage(true, true, true),
    "🔕 Сповіщення про зміни графіків: вимкнено\nВимкнено в налаштуваннях сервера (SCHEDULE_ALERTS_ENABLED).",
  );
  assert.equal(
    formatAlertsStatusMessage(true, true, false),
    "🔔 Сповіщення про зміни графіків: увімкнено\nПеревіряю графік кожні 15 хв і пишу, коли він з'являється або змінюється.",
  );
  assert.equal(
    formatAlertsStatusMessage(false, true, false),
    "🔕 Сповіщення про зміни графіків: вимкнено\nКоманда /schedule працює як завжди.",
  );
});
