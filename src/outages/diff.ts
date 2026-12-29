import { kyivDateKey, shiftDateKey } from "../shared/time.ts";
import type { DaySchedule, OutageSlot } from "./schemas.ts";

export interface ScheduleDiffInput {
  nowMs: number;
  previousGroupKey: string | undefined;
  nextGroupKey: string | undefined;
  previousDays: Record<string, DaySchedule>;
  nextDays: Record<string, DaySchedule>;
  hadBaseline: boolean;
}

export interface QueueChange {
  from: string;
  to: string;
}

export type DayChangeKind =
  | "emergency_started"
  | "emergency_to_schedule"
  | "emergency_to_no_outages"
  | "schedule_appeared"
  | "schedule_changed"
  | "no_outages_planned"
  | "outages_cancelled";

export interface DayChange {
  offset: 0 | 1;
  dateKey: string;
  kind: DayChangeKind;
  previousSlots: OutageSlot[];
  nextSlots: OutageSlot[];
}

export interface ScheduleDiff {
  queueChange: QueueChange | undefined;
  days: DayChange[];
}

const slotsEqual = (left: readonly OutageSlot[], right: readonly OutageSlot[]): boolean => {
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

const buildDayChange = (
  offset: 0 | 1,
  dateKey: string,
  kind: DayChangeKind,
  previousSlots: OutageSlot[] = [],
  nextSlots: OutageSlot[] = [],
): DayChange => {
  return { offset, dateKey, kind, previousSlots, nextSlots };
};

const classifyNewDay = (
  next: DaySchedule,
  offset: 0 | 1,
  hadBaseline: boolean,
): DayChange | undefined => {
  // Skip alerting for today's already-published schedule on the very first run.
  if (!hadBaseline && offset === 0 && next.status !== "EmergencyShutdowns") {
    return undefined;
  }

  if (next.status === "EmergencyShutdowns") {
    return buildDayChange(offset, next.dateKey, "emergency_started");
  }

  if (next.status === "NoOutages") {
    return hadBaseline ? buildDayChange(offset, next.dateKey, "no_outages_planned") : undefined;
  }

  // Ignore empty ScheduleApplies placeholders published during midnight rollover.
  if (next.slots.length === 0) {
    return undefined;
  }

  return buildDayChange(offset, next.dateKey, "schedule_appeared", [], next.slots);
};

const classifyNoOutagesTransition = (
  previous: DaySchedule,
  next: DaySchedule,
  offset: 0 | 1,
): DayChange | undefined => {
  if (previous.status === "NoOutages") {
    return undefined;
  }

  if (previous.status === "EmergencyShutdowns") {
    return buildDayChange(offset, next.dateKey, "emergency_to_no_outages", previous.slots);
  }

  if (previous.status === "WaitingForSchedule") {
    return buildDayChange(offset, next.dateKey, "no_outages_planned");
  }

  return buildDayChange(offset, next.dateKey, "outages_cancelled", previous.slots);
};

const classifyScheduledTransition = (
  previous: DaySchedule,
  next: DaySchedule,
  offset: 0 | 1,
): DayChange => {
  if (previous.status === "EmergencyShutdowns") {
    return buildDayChange(offset, next.dateKey, "emergency_to_schedule", [], next.slots);
  }

  if (previous.status === "WaitingForSchedule" || previous.status === "NoOutages") {
    return buildDayChange(offset, next.dateKey, "schedule_appeared", [], next.slots);
  }

  return buildDayChange(offset, next.dateKey, "schedule_changed", previous.slots, next.slots);
};

const classifyDayChange = (
  previous: DaySchedule | undefined,
  next: DaySchedule,
  offset: 0 | 1,
  hadBaseline: boolean,
): DayChange | undefined => {
  if (next.status === "Unknown" || next.status === "WaitingForSchedule") {
    return undefined;
  }

  if (!previous) {
    return classifyNewDay(next, offset, hadBaseline);
  }

  if (previous.status === next.status && slotsEqual(previous.slots, next.slots)) {
    return undefined;
  }

  if (next.status === "EmergencyShutdowns") {
    return buildDayChange(offset, next.dateKey, "emergency_started", previous.slots);
  }

  if (next.status === "NoOutages" || next.slots.length === 0) {
    return classifyNoOutagesTransition(previous, next, offset);
  }

  return classifyScheduledTransition(previous, next, offset);
};

export const diffSchedules = (input: ScheduleDiffInput): ScheduleDiff | undefined => {
  const queueChanged =
    input.previousGroupKey !== undefined &&
    input.nextGroupKey !== undefined &&
    input.previousGroupKey !== input.nextGroupKey;

  const queueChange =
    queueChanged && input.previousGroupKey !== undefined && input.nextGroupKey !== undefined
      ? { from: input.previousGroupKey, to: input.nextGroupKey }
      : undefined;

  const todayKey = kyivDateKey(input.nowMs);
  const effectivePreviousDays = queueChanged ? {} : input.previousDays;
  const targets: readonly { key: string; offset: 0 | 1 }[] = [
    { key: todayKey, offset: 0 },
    { key: shiftDateKey(todayKey, 1), offset: 1 },
  ];

  const days: DayChange[] = [];

  for (const target of targets) {
    const nextDay = input.nextDays[target.key];
    if (!nextDay) {
      continue;
    }

    const change = classifyDayChange(
      effectivePreviousDays[target.key],
      nextDay,
      target.offset,
      input.hadBaseline,
    );

    if (change) {
      days.push(change);
    }
  }

  if (!queueChange && days.length === 0) {
    return undefined;
  }

  return { queueChange, days };
};
