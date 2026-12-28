import type { FormattedString } from "@grammyjs/parse-mode";
import { bold, code, fmt, italic, joinLines, joinSections, plain } from "../bot/format.ts";
import {
  formatDateKeyShort,
  formatDuration,
  formatSlotMinutes,
  kyivDateKey,
  localTime,
  shiftDateKey,
} from "../shared/time.ts";
import { diffSchedules, type DayChange, type ScheduleDiffInput } from "./diff.ts";
import {
  matchOutage,
  matchRecovery,
  OUTAGE_LATE_THRESHOLD_MIN,
  RECOVERY_ON_TIME_THRESHOLD_MIN,
  type NextPlannedSlot,
} from "./matcher.ts";
import type { DaySchedule, OutageCache, OutageSlot, ScheduleOffset } from "./schemas.ts";

const formatSlotPair = (slot: OutageSlot): string => {
  return `${formatSlotMinutes(slot.start)} → ${formatSlotMinutes(slot.end)}`;
};

const sumSlotMinutes = (slots: readonly OutageSlot[]): number => {
  let total = 0;

  for (const slot of slots) {
    total += slot.end - slot.start;
  }

  return total;
};

const formatSlotsInline = (slots: readonly OutageSlot[]): FormattedString => {
  const formatted = slots.map((slot) => {
    return code(formatSlotPair(slot));
  });

  return joinLines(formatted, ", ");
};

const formatSlotsLines = (slots: readonly OutageSlot[]): FormattedString[] => {
  const lines = slots.map((slot) => {
    const duration = formatDuration((slot.end - slot.start) * 60);
    return fmt`${code(formatSlotPair(slot))} · ${duration}`;
  });

  lines.push(fmt`Без світла: ${bold(formatDuration(sumSlotMinutes(slots) * 60))}`);

  return lines;
};

const formatNextSlotLine = (next: NextPlannedSlot | undefined): FormattedString | undefined => {
  if (!next) {
    return undefined;
  }

  const prefix = next.isTomorrow ? "завтра " : "";

  return fmt`Наступне відключення: ${prefix}${code(formatSlotPair(next.slot))}`;
};

export const annotateOutage = (
  days: Record<string, DaySchedule>,
  outageTimeMs: number,
): FormattedString[] => {
  const match = matchOutage(days, outageTimeMs);
  if (!match) {
    return [];
  }

  switch (match.kind) {
    case "emergency": {
      return [fmt`🚨 ${bold("Екстрені відключення")}`];
    }

    case "waiting": {
      return [italic("Графік ще не опубліковано")];
    }

    case "off_schedule": {
      const nextLine = formatNextSlotLine(match.next);
      return nextLine ? [plain("Поза графіком"), nextLine] : [plain("Поза графіком")];
    }

    case "scheduled": {
      const pair = code(formatSlotPair(match.slot));

      if (match.diffMinutes < 0) {
        const early = formatDuration(-match.diffMinutes * 60);
        return [fmt`Графік: ${pair} ${italic(`(раніше на ${early})`)}`];
      }

      if (match.diffMinutes > OUTAGE_LATE_THRESHOLD_MIN) {
        const late = formatDuration(match.diffMinutes * 60);
        return [fmt`Графік: ${pair} ${italic(`(пізніше на ${late})`)}`];
      }

      return [fmt`За графіком: ${pair}`];
    }
  }
};

export const annotateRecovery = (
  days: Record<string, DaySchedule>,
  outageStartMs: number,
  recoveryTimeMs: number,
): FormattedString[] => {
  const match = matchRecovery(days, outageStartMs, recoveryTimeMs);

  if (match.kind === "emergency") {
    return [fmt`🚨 ${bold("Були екстрені відключення")}`];
  }

  const notes: FormattedString[] = [];

  if (match.kind === "scheduled") {
    const plannedEnd = code(formatSlotMinutes(match.plannedEndMinutes));

    if (Math.abs(match.deltaMinutes) <= RECOVERY_ON_TIME_THRESHOLD_MIN) {
      notes.push(fmt`За графіком до ${plannedEnd} ${italic("(вчасно)")}`);
    } else if (match.deltaMinutes < 0) {
      const early = formatDuration(-match.deltaMinutes * 60);
      notes.push(fmt`За графіком до ${plannedEnd} ${italic(`(раніше на ${early})`)}`);
    } else {
      const late = formatDuration(match.deltaMinutes * 60);
      notes.push(fmt`За графіком до ${plannedEnd} ${italic(`(пізніше на ${late})`)}`);
    }
  }

  const nextLine = formatNextSlotLine(match.next);
  if (nextLine) {
    notes.push(nextLine);
  }

  return notes;
};

export const formatScheduleMessage = (
  cache: OutageCache,
  nowMs: number,
  offset: ScheduleOffset,
): FormattedString => {
  const dateKey = shiftDateKey(kyivDateKey(nowMs), offset);
  const groupKey = cache.address?.groupKey;
  const shortDate = formatDateKeyShort(dateKey);

  const header = groupKey
    ? fmt`📅 ${bold(`Графік · ${shortDate}`)} · черга ${code(groupKey)}`
    : fmt`📅 ${bold(`Графік · ${shortDate}`)}`;

  const day = cache.days[dateKey];

  if (!day) {
    return joinLines([header, italic("Даних за цей день немає.")]);
  }

  if (day.status === "EmergencyShutdowns") {
    return joinLines([header, fmt`🚨 ${bold("Екстрені відключення")} — графік не діє.`]);
  }

  if (day.status === "WaitingForSchedule") {
    return joinLines([header, italic("Ще не опубліковано.")]);
  }

  if (day.status === "NoOutages" || day.slots.length === 0) {
    return joinLines([header, plain("🟢 Відключень не заплановано.")]);
  }

  let updatedLine: FormattedString | undefined;

  if (offset >= 0 && cache.updatedOn) {
    const updatedMs = Date.parse(cache.updatedOn);

    if (Number.isFinite(updatedMs)) {
      updatedLine = italic(`Оновлено: ${localTime(updatedMs)}`);
    }
  }

  return joinLines([header, ...formatSlotsLines(day.slots), updatedLine]);
};

const formatDayChange = (change: DayChange): FormattedString => {
  const shortDate = formatDateKeyShort(change.dateKey);
  const label = change.offset === 0 ? "сьогодні" : "завтра";

  switch (change.kind) {
    case "emergency_started": {
      return joinLines([
        fmt`🚨 ${bold(`Екстрені відключення (${shortDate})`)}`,
        italic("Графік тимчасово не діє."),
      ]);
    }

    case "emergency_to_schedule": {
      return joinLines([
        fmt`📅 ${bold(`Екстрені скасовано · ${label} (${shortDate})`)}`,
        ...formatSlotsLines(change.nextSlots),
      ]);
    }

    case "emergency_to_no_outages": {
      return joinLines([
        fmt`🟢 ${bold(`Екстрені скасовано (${shortDate})`)}`,
        plain(`На ${label} відключень не заплановано.`),
      ]);
    }

    case "no_outages_planned": {
      return joinLines([
        fmt`🟢 ${bold(`Відключень не заплановано (${shortDate})`)}`,
        plain(`На ${label} світло за графіком буде.`),
      ]);
    }

    case "outages_cancelled": {
      return joinLines([
        fmt`🟢 ${bold(`Відключення скасовано (${shortDate})`)}`,
        plain(`На ${label} світло за графіком буде.`),
      ]);
    }

    case "schedule_appeared": {
      return joinLines([
        fmt`📅 ${bold(`З'явився графік · ${label} (${shortDate})`)}`,
        ...formatSlotsLines(change.nextSlots),
      ]);
    }

    case "schedule_changed": {
      const previousLine =
        change.previousSlots.length > 0
          ? fmt`Було: ${formatSlotsInline(change.previousSlots)}`
          : undefined;

      return joinLines([
        fmt`📅 ${bold(`Змінився графік · ${label} (${shortDate})`)}`,
        previousLine,
        fmt`Стало: ${formatSlotsInline(change.nextSlots)}`,
        fmt`Без світла: ${bold(formatDuration(sumSlotMinutes(change.nextSlots) * 60))}`,
      ]);
    }
  }
};

export const buildScheduleChangeMessage = (
  input: ScheduleDiffInput,
): FormattedString | undefined => {
  const diff = diffSchedules(input);
  if (!diff) {
    return undefined;
  }

  const queueLine = diff.queueChange
    ? fmt`ℹ️ ${bold("Змінилася черга:")} ${code(diff.queueChange.from)} → ${code(diff.queueChange.to)}`
    : undefined;

  return joinSections([queueLine, ...diff.days.map(formatDayChange)]);
};
