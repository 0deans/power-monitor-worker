import {
  formatDateKeyShort,
  formatSlotMinutes,
  kyivDateKey,
  shiftDateKey,
  type DaySchedule,
  type InlineKeyboardMarkup,
  type OutageSlot,
} from "./outage.ts";
import { formatDuration } from "./status.ts";

export interface ScheduleDiffInput {
  nowMs: number;
  previousGroupKey: string | undefined;
  nextGroupKey: string | undefined;
  previousDays: Record<string, DaySchedule>;
  nextDays: Record<string, DaySchedule>;
  hadBaseline: boolean;
}

const formatSlotsInline = (slots: OutageSlot[]): string => {
  return slots
    .map((slot) => {
      return `${formatSlotMinutes(slot.start)} → ${formatSlotMinutes(slot.end)}`;
    })
    .join(", ");
};

const formatSlotsLines = (slots: OutageSlot[]): string[] => {
  const lines: string[] = [];
  let totalMinutes = 0;
  for (const slot of slots) {
    const durationMinutes = slot.end - slot.start;
    totalMinutes += durationMinutes;
    lines.push(
      `${formatSlotMinutes(slot.start)} → ${formatSlotMinutes(slot.end)} (${formatDuration(durationMinutes * 60)})`,
    );
  }
  lines.push(`Без світла: ${formatDuration(totalMinutes * 60)}`);
  return lines;
};

const slotsEqual = (left: OutageSlot[], right: OutageSlot[]): boolean => {
  if (left.length !== right.length) {
    return false;
  }
  for (let i = 0; i < left.length; i++) {
    const a = left[i];
    const b = right[i];
    if (!a || !b || a.start !== b.start || a.end !== b.end) {
      return false;
    }
  }
  return true;
};

const dayLabel = (offset: 0 | 1): string => {
  return offset === 0 ? "сьогодні" : "завтра";
};

const formatDayChange = (
  previous: DaySchedule | undefined,
  next: DaySchedule,
  offset: 0 | 1,
  hadBaseline: boolean,
): string | undefined => {
  if (next.status === "Unknown") {
    return undefined;
  }
  const shortDate = formatDateKeyShort(next.dateKey);
  const label = dayLabel(offset);

  if (!previous) {
    if (next.status === "WaitingForSchedule") {
      return undefined;
    }
    // Skip alerting for today's already-published schedule on the very first run.
    if (!hadBaseline && offset === 0 && next.status !== "EmergencyShutdowns") {
      return undefined;
    }
    if (next.status === "EmergencyShutdowns") {
      return [`⚠️ Екстрені відключення (${shortDate})`, "Графік тимчасово не діє."].join("\n");
    }
    if (next.status === "NoOutages" || next.slots.length === 0) {
      if (!hadBaseline) {
        return undefined;
      }
      return [
        `🟢 Відключень не заплановано (${shortDate})`,
        `На ${label} світло за графіком буде.`,
      ].join("\n");
    }
    return [`📅 З'явився графік на ${label} (${shortDate})`, ...formatSlotsLines(next.slots)].join(
      "\n",
    );
  }

  if (previous.status === next.status && slotsEqual(previous.slots, next.slots)) {
    return undefined;
  }

  if (next.status === "EmergencyShutdowns") {
    return [`⚠️ Екстрені відключення (${shortDate})`, "Графік тимчасово не діє."].join("\n");
  }

  if (next.status === "WaitingForSchedule") {
    return undefined;
  }

  if (next.status === "NoOutages" || next.slots.length === 0) {
    if (previous.status === "NoOutages") {
      return undefined;
    }
    if (previous.status === "EmergencyShutdowns") {
      return [
        `🟢 Екстрені скасовано (${shortDate})`,
        `На ${label} відключень не заплановано.`,
      ].join("\n");
    }
    if (previous.status === "WaitingForSchedule") {
      return [
        `🟢 Відключень не заплановано (${shortDate})`,
        `На ${label} світло за графіком буде.`,
      ].join("\n");
    }
    return [`🟢 Відключення скасовано (${shortDate})`, `На ${label} світло за графіком буде.`].join(
      "\n",
    );
  }

  if (previous.status === "EmergencyShutdowns") {
    return [
      `📅 Екстрені скасовано · графік на ${label} (${shortDate})`,
      ...formatSlotsLines(next.slots),
    ].join("\n");
  }

  if (previous.status === "WaitingForSchedule" || previous.status === "NoOutages") {
    return [`📅 З'явився графік на ${label} (${shortDate})`, ...formatSlotsLines(next.slots)].join(
      "\n",
    );
  }

  const lines = [`📅 Змінився графік на ${label} (${shortDate})`];
  if (previous.slots.length > 0) {
    lines.push(`Було: ${formatSlotsInline(previous.slots)}`);
  }
  lines.push(`Стало: ${formatSlotsInline(next.slots)}`);
  let totalMinutes = 0;
  for (const slot of next.slots) {
    totalMinutes += slot.end - slot.start;
  }
  lines.push(`Без світла: ${formatDuration(totalMinutes * 60)}`);
  return lines.join("\n");
};

export const buildScheduleChangeMessage = (input: ScheduleDiffInput): string | undefined => {
  const sections: string[] = [];
  const queueChanged =
    input.previousGroupKey !== undefined &&
    input.nextGroupKey !== undefined &&
    input.previousGroupKey !== input.nextGroupKey;
  if (queueChanged) {
    sections.push(`ℹ️ Змінилася черга: ${input.previousGroupKey} → ${input.nextGroupKey}`);
  }

  const todayKey = kyivDateKey(input.nowMs);
  const effectivePreviousDays = queueChanged ? {} : input.previousDays;
  const targets: { key: string; offset: 0 | 1 }[] = [
    { key: todayKey, offset: 0 },
    { key: shiftDateKey(todayKey, 1), offset: 1 },
  ];
  for (const target of targets) {
    const nextDay = input.nextDays[target.key];
    if (!nextDay) {
      continue;
    }
    const previousDay = effectivePreviousDays[target.key];
    const section = formatDayChange(previousDay, nextDay, target.offset, input.hadBaseline);
    if (section) {
      sections.push(section);
    }
  }

  if (sections.length === 0) {
    return undefined;
  }
  return sections.join("\n\n");
};

export const isScheduleAlertsAllowedByEnv = (raw: string | undefined): boolean => {
  const normalized = raw?.trim().toLowerCase() ?? "";
  return normalized !== "false" && normalized !== "0" && normalized !== "off";
};

export const alertsKeyboard = (enabled: boolean): InlineKeyboardMarkup => {
  return {
    inline_keyboard: [
      [
        enabled
          ? { text: "🔕 Вимкнути сповіщення", callback_data: "alerts:off" }
          : { text: "🔔 Увімкнути сповіщення", callback_data: "alerts:on" },
      ],
    ],
  };
};

export const formatAlertsStatusMessage = (
  enabled: boolean,
  configured: boolean,
  disabledByEnv: boolean,
): string => {
  if (!configured) {
    return "ℹ️ Адресу для графіка ще не налаштовано.";
  }
  if (disabledByEnv) {
    return [
      "🔕 Сповіщення про зміни графіків: вимкнено",
      "Вимкнено в налаштуваннях сервера (SCHEDULE_ALERTS_ENABLED).",
    ].join("\n");
  }
  if (enabled) {
    return [
      "🔔 Сповіщення про зміни графіків: увімкнено",
      "Перевіряю графік кожні 15 хв і пишу, коли він з'являється або змінюється.",
    ].join("\n");
  }
  return ["🔕 Сповіщення про зміни графіків: вимкнено", "Команда /schedule працює як завжди."].join(
    "\n",
  );
};
