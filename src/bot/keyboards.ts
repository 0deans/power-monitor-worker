import { InlineKeyboard } from "grammy/web";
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
