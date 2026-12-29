import { InlineKeyboard } from "grammy/web";
import { QUIET_PRESETS, type QuietHoursConfig, type QuietScope } from "../config/quiet-hours.ts";
import type { ScheduleOffset } from "../outages/schemas.ts";

export const scheduleKeyboard = (offset: ScheduleOffset): InlineKeyboard => {
  const keyboard = new InlineKeyboard();

  keyboard.text(offset === -1 ? "Вчора" : "‹ Вчора", "schedule:-1");
  if (offset === -1) {
    keyboard.primary();
  }

  keyboard.text("Сьогодні", "schedule:0");
  if (offset === 0) {
    keyboard.primary();
  }

  keyboard.text(offset === 1 ? "Завтра" : "Завтра ›", "schedule:1");
  if (offset === 1) {
    keyboard.primary();
  }

  return keyboard;
};

export const alertsKeyboard = (enabled: boolean): InlineKeyboard => {
  const keyboard = new InlineKeyboard();

  if (enabled) {
    return keyboard.text("🔕 Вимкнути", "alerts:off").danger();
  }

  return keyboard.text("🔔 Увімкнути", "alerts:on").success();
};

export const quietOverviewKeyboard = (): InlineKeyboard => {
  return new InlineKeyboard()
    .text("📅 Графіки", "quiet:schedule:open")
    .text("🟢 Світло", "quiet:power:open");
};

export const quietScopeKeyboard = (scope: QuietScope, config: QuietHoursConfig): InlineKeyboard => {
  const keyboard = new InlineKeyboard();

  for (const preset of QUIET_PRESETS) {
    keyboard.text(preset.label, `quiet:${scope}:set:${preset.startMinutes}-${preset.endMinutes}`);

    const isSelected =
      config.enabled &&
      config.startMinutes === preset.startMinutes &&
      config.endMinutes === preset.endMinutes;

    if (isSelected) {
      keyboard.primary();
    }
  }

  keyboard.row();

  if (config.enabled) {
    keyboard.text("🔕 Вимкнути", `quiet:${scope}:off`).danger();
  } else {
    keyboard.text("🌙 Увімкнути", `quiet:${scope}:on`).success();
  }

  return keyboard.text("‹ Назад", "quiet:overview");
};
