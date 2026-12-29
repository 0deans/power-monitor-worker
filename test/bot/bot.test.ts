import { GrammyError } from "grammy/web";
import { describe, expect, it } from "vitest";
import {
  parseAlertsToggleArg,
  parseQuietHoursArg,
  parseQuietPresetCallback,
  parseQuietScopeCallback,
  parseScheduleOffsetArg,
} from "../../src/bot/args.ts";
import {
  alertsKeyboard,
  quietOverviewKeyboard,
  quietScopeKeyboard,
  scheduleKeyboard,
} from "../../src/bot/keyboards.ts";
import {
  formatAlertsStatusMessage,
  formatHelpMessage,
  formatInfoMessage,
  formatLastMessage,
  formatQuietHoursInvalidMessage,
  formatQuietOverviewMessage,
  formatQuietScopeMessage,
  formatStatusMessage,
  formatUptimeMessage,
  welcomeMessage,
} from "../../src/bot/messages.ts";
import {
  DEFAULT_POWER_QUIET_HOURS,
  DEFAULT_SCHEDULE_QUIET_HOURS,
} from "../../src/config/quiet-hours.ts";
import { isMessageNotModifiedError, retryDelayFromError } from "../../src/bot/sender.ts";

describe("bot argument parsers and keyboards", () => {
  it("parses schedule offsets and alerts toggles", () => {
    expect(parseScheduleOffsetArg("")).toBe(0);
    expect(parseScheduleOffsetArg("вчора")).toBe(-1);
    expect(parseScheduleOffsetArg("yesterday")).toBe(-1);
    expect(parseScheduleOffsetArg("завтра")).toBe(1);
    expect(parseScheduleOffsetArg("+1")).toBe(1);

    expect(parseAlertsToggleArg("")).toBeUndefined();
    expect(parseAlertsToggleArg("maybe")).toBeUndefined();
    expect(parseAlertsToggleArg("on")).toBe(true);
    expect(parseAlertsToggleArg("увімк")).toBe(true);
    expect(parseAlertsToggleArg("off")).toBe(false);
    expect(parseAlertsToggleArg("вимк")).toBe(false);

    expect(parseQuietHoursArg("")).toBeUndefined();
    expect(parseQuietHoursArg("schedule")).toEqual({ kind: "open", scope: "schedule" });
    expect(parseQuietHoursArg("графіки")).toEqual({ kind: "open", scope: "schedule" });
    expect(parseQuietHoursArg("power")).toEqual({ kind: "open", scope: "power" });
    expect(parseQuietHoursArg("світло")).toEqual({ kind: "open", scope: "power" });
    expect(parseQuietHoursArg("schedule off")).toEqual({
      kind: "toggle",
      scope: "schedule",
      enabled: false,
    });
    expect(parseQuietHoursArg("power увімк")).toEqual({
      kind: "toggle",
      scope: "power",
      enabled: true,
    });
    expect(parseQuietHoursArg("schedule 23:00-07:00")).toEqual({
      kind: "range",
      scope: "schedule",
      startMinutes: 23 * 60,
      endMinutes: 7 * 60,
    });
    expect(parseQuietHoursArg("power 22 6")).toEqual({
      kind: "range",
      scope: "power",
      startMinutes: 22 * 60,
      endMinutes: 6 * 60,
    });
    expect(parseQuietHoursArg("світло 22:30–06:15")).toEqual({
      kind: "range",
      scope: "power",
      startMinutes: 22 * 60 + 30,
      endMinutes: 6 * 60 + 15,
    });
    expect(parseQuietHoursArg("22:00-06:00")).toEqual({ kind: "invalid" });
    expect(parseQuietHoursArg("power 22:00-22:00")).toEqual({ kind: "invalid" });
    expect(parseQuietHoursArg("schedule 25:00-07:00")).toEqual({ kind: "invalid" });
    expect(parseQuietHoursArg("abc")).toEqual({ kind: "invalid" });

    expect(parseQuietScopeCallback("schedule")).toBe("schedule");
    expect(parseQuietScopeCallback("power")).toBe("power");
    expect(parseQuietScopeCallback("other")).toBeUndefined();

    expect(parseQuietPresetCallback("1320", "360")).toEqual({
      startMinutes: 1320,
      endMinutes: 360,
    });
    expect(parseQuietPresetCallback("600", "600")).toBeUndefined();
    expect(parseQuietPresetCallback("1440", "60")).toBeUndefined();
  });

  it("builds styled schedule and alerts inline keyboards", () => {
    expect(scheduleKeyboard(0).inline_keyboard[0]).toEqual([
      { text: "‹ Вчора", callback_data: "schedule:-1" },
      { text: "Сьогодні", callback_data: "schedule:0", style: "primary" },
      { text: "Завтра ›", callback_data: "schedule:1" },
    ]);
    expect(scheduleKeyboard(1).inline_keyboard[0]).toEqual([
      { text: "‹ Вчора", callback_data: "schedule:-1" },
      { text: "Сьогодні", callback_data: "schedule:0" },
      { text: "Завтра", callback_data: "schedule:1", style: "primary" },
    ]);
    expect(alertsKeyboard(true).inline_keyboard[0]?.[0]).toEqual({
      text: "🔕 Вимкнути",
      callback_data: "alerts:off",
      style: "danger",
    });
    expect(alertsKeyboard(false).inline_keyboard[0]?.[0]).toEqual({
      text: "🔔 Увімкнути",
      callback_data: "alerts:on",
      style: "success",
    });

    expect(quietOverviewKeyboard().inline_keyboard[0]).toEqual([
      { text: "📅 Графіки", callback_data: "quiet:schedule:open" },
      { text: "🟢 Світло", callback_data: "quiet:power:open" },
    ]);

    const scheduleKb = quietScopeKeyboard("schedule", DEFAULT_SCHEDULE_QUIET_HOURS);
    expect(scheduleKb.inline_keyboard[0]?.[0]).toEqual({
      text: "22:00–06:00",
      callback_data: "quiet:schedule:set:1320-360",
      style: "primary",
    });
    expect(scheduleKb.inline_keyboard[1]).toEqual([
      { text: "🔕 Вимкнути", callback_data: "quiet:schedule:off", style: "danger" },
      { text: "‹ Назад", callback_data: "quiet:overview" },
    ]);

    const powerKb = quietScopeKeyboard("power", DEFAULT_POWER_QUIET_HOURS);
    expect(powerKb.inline_keyboard[1]?.[0]).toEqual({
      text: "🌙 Увімкнути",
      callback_data: "quiet:power:on",
      style: "success",
    });
  });
});

describe("bot messages", () => {
  it("formats compact Ukrainian replies for empty, online, and offline states", () => {
    const now = Date.UTC(2026, 11, 27, 15, 6, 0);
    const empty = { snapshot: undefined, queueLength: 0 };

    expect(formatStatusMessage(empty, now).text).toBe("⏳ Очікую перший сигнал від датчика.");
    expect(formatUptimeMessage(empty, now).text).toBe("⏳ Даних ще немає.");
    expect(formatLastMessage(empty).text).toBe("⏳ Даних ще немає.");
    expect(welcomeMessage().text).toMatch(/^👋 Привіт! Я стежу за світлом удома\./);
    expect(formatHelpMessage().text).toMatch(/^Команди:\n\/status — Чи є зараз світло/);
    expect(formatInfoMessage(empty, now).text).toBe(
      "ℹ️ Монітор світла\nСтан: ⏳ очікування\nІнтервал: 60 с · поріг: 3 хв\nЧас: 27.12 17:06 (Київ)",
    );

    const online = {
      snapshot: {
        last: now - 42_000,
        offline: false,
        since: now - 15_120_000,
        lastOutage: {
          start: Date.UTC(2026, 11, 27, 12, 10, 0),
          end: Date.UTC(2026, 11, 27, 15, 6, 0),
        },
      },
      queueLength: 2,
      scheduleAlertsEnabled: true,
    };

    const status = formatStatusMessage(online, now);
    expect(status.text).toBe("🟢 Світло є\nСигнал: 42 с тому (27.12 17:05)\nУ черзі сповіщень: 2");
    expect(status.entities.length).toBeGreaterThanOrEqual(4);

    expect(formatUptimeMessage(online, now).text).toBe("🟢 Світло є · 4 год 12 хв\nЗ: 27.12 12:54");
    expect(formatLastMessage(online).text).toBe(
      "Останнє відключення\n27.12, 14:10 → 17:06 (2 год 56 хв)",
    );
    expect(formatInfoMessage(online, now).text).toBe(
      "ℹ️ Монітор світла\nСтан: 🟢 світло є\nІнтервал: 60 с · поріг: 3 хв\nЧас: 27.12 17:06 (Київ)\nЗміни графіків: увімкнено\nУ черзі: 2/64",
    );

    const offline = {
      snapshot: { last: now - 840_000, offline: true },
      queueLength: 0,
      scheduleAlertsEnabled: false,
    };

    expect(formatStatusMessage(offline, now).text).toBe(
      "🔴 Світла немає\nВже: 14 хв (27.12 16:52)",
    );
    expect(formatInfoMessage(offline, now).text).toBe(
      "ℹ️ Монітор світла\nСтан: 🔴 світла немає\nІнтервал: 60 с · поріг: 3 хв\nЧас: 27.12 17:06 (Київ)\nЗміни графіків: вимкнено",
    );
  });

  it("formats alerts status message for every configuration state", () => {
    expect(formatAlertsStatusMessage(true, false, false).text).toBe(
      "ℹ️ Адресу для графіка ще не налаштовано.",
    );
    expect(formatAlertsStatusMessage(true, true, true).text).toBe(
      "🔕 Сповіщення про зміни графіків: вимкнено\nВимкнено в налаштуваннях сервера (SCHEDULE_ALERTS_ENABLED).",
    );
    expect(formatAlertsStatusMessage(true, true, false).text).toBe(
      "🔔 Сповіщення про зміни графіків: увімкнено\nПеревіряю кожні 15 хв і пишу, коли графік з'являється або змінюється.",
    );
    expect(formatAlertsStatusMessage(false, true, false).text).toBe(
      "🔕 Сповіщення про зміни графіків: вимкнено\nКоманда /schedule працює як завжди.",
    );
    expect(
      formatQuietOverviewMessage(DEFAULT_SCHEDULE_QUIET_HOURS, DEFAULT_POWER_QUIET_HOURS).text,
    ).toBe(
      "🌙 Режим тиші\nГрафіки: 22:00 → 06:00 (відкладаються)\nСвітло: вимкнено (без звуку)\nКожен режим налаштовується окремо.",
    );
    expect(formatQuietScopeMessage("schedule", DEFAULT_SCHEDULE_QUIET_HOURS).text).toBe(
      "🌙 Тиха ніч · графіки: 22:00 → 06:00\nЗміни графіків у цей час відкладаються до ранку.\nСвій інтервал: /quiet schedule 23:00-07:00",
    );
    expect(formatQuietScopeMessage("power", DEFAULT_POWER_QUIET_HOURS).text).toBe(
      "🔔 Тиха ніч · світло: вимкнено\nОстанній інтервал: 22:00 → 06:00\nСвій інтервал: /quiet power 23:00-07:00",
    );
    expect(formatQuietHoursInvalidMessage().text).toBe(
      "ℹ️ Невірний формат команди.\nПриклад: /quiet schedule 22:00-06:00 або /quiet power 23:00-07:00\nУвімк/вимк: /quiet schedule off · /quiet power on",
    );
  });
});

describe("sender error handling", () => {
  it("extracts retry_after from GrammyError with a 60 s floor", () => {
    const rateLimited = new GrammyError(
      "Too Many Requests",
      {
        ok: false,
        error_code: 429,
        description: "Too Many Requests",
        parameters: { retry_after: 180 },
      },
      "sendMessage",
      {},
    );
    const shortRetry = new GrammyError(
      "Too Many Requests",
      {
        ok: false,
        error_code: 429,
        description: "Too Many Requests",
        parameters: { retry_after: 2 },
      },
      "sendMessage",
      {},
    );

    expect(retryDelayFromError(rateLimited)).toBe(180_000);
    expect(retryDelayFromError(shortRetry)).toBe(60_000);
    expect(retryDelayFromError(new Error("network"))).toBe(60_000);
  });

  it("detects message-is-not-modified errors", () => {
    const notModified = new GrammyError(
      "Bad Request",
      { ok: false, error_code: 400, description: "Bad Request: message is not modified" },
      "editMessageText",
      {},
    );

    expect(isMessageNotModifiedError(notModified)).toBe(true);
    expect(isMessageNotModifiedError(new Error("other"))).toBe(false);
  });
});
