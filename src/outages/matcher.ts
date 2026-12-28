import { diffDateKeys, readKyivClock, shiftDateKey } from "../shared/time.ts";
import type { DaySchedule, OutageSlot } from "./schemas.ts";

const EARLY_TOLERANCE_MIN = 45;

export const OUTAGE_LATE_THRESHOLD_MIN = 15;
export const RECOVERY_ON_TIME_THRESHOLD_MIN = 5;

export interface NextPlannedSlot {
  slot: OutageSlot;
  isTomorrow: boolean;
}

export interface OutageEmergencyMatch {
  kind: "emergency";
}

export interface OutageWaitingMatch {
  kind: "waiting";
}

export interface OutageScheduledMatch {
  kind: "scheduled";
  slot: OutageSlot;
  diffMinutes: number;
}

export interface OutageOffScheduleMatch {
  kind: "off_schedule";
  next: NextPlannedSlot | undefined;
}

export type OutageMatch =
  | OutageEmergencyMatch
  | OutageWaitingMatch
  | OutageScheduledMatch
  | OutageOffScheduleMatch;

export interface RecoveryEmergencyMatch {
  kind: "emergency";
}

export interface RecoveryDeltaMatch {
  kind: "scheduled";
  plannedEndMinutes: number;
  deltaMinutes: number;
  next: NextPlannedSlot | undefined;
}

export interface RecoveryUnmatched {
  kind: "unmatched";
  next: NextPlannedSlot | undefined;
}

export type RecoveryMatch = RecoveryEmergencyMatch | RecoveryDeltaMatch | RecoveryUnmatched;

const findActiveOrEarlySlot = (
  day: DaySchedule | undefined,
  minuteOfDay: number,
  nextDay: DaySchedule | undefined,
): { slot: OutageSlot; diffMinutes: number } | undefined => {
  if (day && day.status === "ScheduleApplies") {
    for (const slot of day.slots) {
      if (minuteOfDay >= slot.start && minuteOfDay < slot.end) {
        return { slot, diffMinutes: minuteOfDay - slot.start };
      }

      const earlyMinutes = slot.start - minuteOfDay;
      if (earlyMinutes > 0 && earlyMinutes <= EARLY_TOLERANCE_MIN) {
        return { slot, diffMinutes: -earlyMinutes };
      }
    }
  }

  if (nextDay && nextDay.status === "ScheduleApplies") {
    for (const slot of nextDay.slots) {
      const earlyMinutes = 1440 - minuteOfDay + slot.start;
      if (earlyMinutes > 0 && earlyMinutes <= EARLY_TOLERANCE_MIN) {
        return { slot, diffMinutes: -earlyMinutes };
      }
    }
  }

  return undefined;
};

const findNextSlot = (
  day: DaySchedule | undefined,
  minuteOfDay: number,
  nextDay: DaySchedule | undefined,
): NextPlannedSlot | undefined => {
  if (day && day.status === "ScheduleApplies") {
    const todayNext = day.slots.find((slot) => {
      return slot.start > minuteOfDay;
    });

    if (todayNext) {
      return { slot: todayNext, isTomorrow: false };
    }
  }

  if (nextDay && nextDay.status === "ScheduleApplies") {
    const tomorrowFirst = nextDay.slots[0];

    if (tomorrowFirst) {
      return { slot: tomorrowFirst, isTomorrow: true };
    }
  }

  return undefined;
};

export const matchOutage = (
  days: Record<string, DaySchedule>,
  outageTimeMs: number,
): OutageMatch | undefined => {
  const { dateKey, minuteOfDay } = readKyivClock(outageTimeMs);
  const day = days[dateKey];

  if (!day) {
    return undefined;
  }

  if (day.status === "EmergencyShutdowns") {
    return { kind: "emergency" };
  }

  if (day.status === "WaitingForSchedule") {
    return { kind: "waiting" };
  }

  const nextDay = days[shiftDateKey(dateKey, 1)];

  if (day.status === "NoOutages") {
    return { kind: "off_schedule", next: findNextSlot(day, minuteOfDay, nextDay) };
  }

  if (day.status !== "ScheduleApplies") {
    return undefined;
  }

  const matched = findActiveOrEarlySlot(day, minuteOfDay, nextDay);

  if (matched) {
    return { kind: "scheduled", slot: matched.slot, diffMinutes: matched.diffMinutes };
  }

  return { kind: "off_schedule", next: findNextSlot(day, minuteOfDay, nextDay) };
};

export const matchRecovery = (
  days: Record<string, DaySchedule>,
  outageStartMs: number,
  recoveryTimeMs: number,
): RecoveryMatch => {
  const startClock = readKyivClock(outageStartMs);
  const recoveryClock = readKyivClock(recoveryTimeMs);
  const startDay = days[startClock.dateKey];
  const recoveryDay = days[recoveryClock.dateKey];

  if (startDay?.status === "EmergencyShutdowns" || recoveryDay?.status === "EmergencyShutdowns") {
    return { kind: "emergency" };
  }

  const recoveryNextDay = days[shiftDateKey(recoveryClock.dateKey, 1)];
  const next = findNextSlot(recoveryDay, recoveryClock.minuteOfDay, recoveryNextDay);

  if (startDay && startDay.status === "ScheduleApplies") {
    const startNextDay = days[shiftDateKey(startClock.dateKey, 1)];
    const matched = findActiveOrEarlySlot(startDay, startClock.minuteOfDay, startNextDay);

    if (matched) {
      const slotDateKey =
        matched.slot.start < startClock.minuteOfDay && matched.diffMinutes < 0
          ? shiftDateKey(startClock.dateKey, 1)
          : startClock.dateKey;
      const dayOffset = diffDateKeys(slotDateKey, recoveryClock.dateKey);
      const recoveryMinutes = dayOffset * 1440 + recoveryClock.minuteOfDay;

      return {
        kind: "scheduled",
        plannedEndMinutes: matched.slot.end,
        deltaMinutes: recoveryMinutes - matched.slot.end,
        next,
      };
    }
  }

  return { kind: "unmatched", next };
};
