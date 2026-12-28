import { record, safeParse, string, unknown } from "valibot";
import type { OutageConfig } from "../config/env.ts";
import { kyivDateKey } from "../shared/time.ts";
import { fetchJson, YASNO_BASE } from "./http.ts";
import {
  dayStatusSchema,
  mirrorPayloadSchema,
  mirrorQueueSchema,
  yasnoDaySchema,
  yasnoDefiniteSlotSchema,
  yasnoGroupSchema,
  type DaySchedule,
  type DayStatus,
  type FetchedSchedules,
  type OutageSlot,
} from "./schemas.ts";

const recordOfUnknownSchema = record(string(), unknown());

const mergeSlots = (rawSlots: readonly OutageSlot[]): OutageSlot[] => {
  const sorted = [...rawSlots].sort((left, right) => {
    return left.start - right.start;
  });

  const merged: OutageSlot[] = [];

  for (const slot of sorted) {
    if (slot.end <= slot.start) {
      continue;
    }

    const previous = merged[merged.length - 1];

    if (previous && slot.start <= previous.end) {
      previous.end = Math.max(previous.end, slot.end);
    } else {
      merged.push({ start: slot.start, end: slot.end });
    }
  }

  return merged;
};

const parseDayStatus = (value: unknown): DayStatus => {
  const parsed = safeParse(dayStatusSchema, value);
  return parsed.success ? parsed.output : "Unknown";
};

const parseYasnoDay = (value: unknown): DaySchedule | undefined => {
  const parsed = safeParse(yasnoDaySchema, value);
  if (!parsed.success) {
    return undefined;
  }

  const dateMatch = /^(\d{4}-\d{2}-\d{2})/.exec(parsed.output.date);
  if (!dateMatch || !dateMatch[1]) {
    return undefined;
  }

  const definiteSlots: OutageSlot[] = [];

  for (const slot of parsed.output.slots) {
    const parsedSlot = safeParse(yasnoDefiniteSlotSchema, slot);
    if (parsedSlot.success) {
      definiteSlots.push({ start: parsedSlot.output.start, end: parsedSlot.output.end });
    }
  }

  return {
    dateKey: dateMatch[1],
    status: parseDayStatus(parsed.output.status),
    slots: mergeSlots(definiteSlots),
  };
};

export const parseYasnoPlannedOutages = (
  payload: unknown,
  groupKey: string,
): FetchedSchedules | undefined => {
  const root = safeParse(recordOfUnknownSchema, payload);
  if (!root.success) {
    return undefined;
  }

  const group = safeParse(yasnoGroupSchema, root.output[groupKey]);
  if (!group.success) {
    return undefined;
  }

  const days: DaySchedule[] = [];
  const today = parseYasnoDay(group.output.today);
  const tomorrow = parseYasnoDay(group.output.tomorrow);

  if (today) {
    days.push(today);
  }

  if (tomorrow) {
    days.push(tomorrow);
  }

  if (days.length === 0) {
    return undefined;
  }

  return { updatedOn: group.output.updatedOn, days };
};

const parseMirrorHourSlots = (queueMap: Record<string, unknown>): OutageSlot[] => {
  const slots: OutageSlot[] = [];

  for (let hour = 1; hour <= 24; hour++) {
    const code = queueMap[String(hour)];
    const baseMinute = (hour - 1) * 60;

    if (code === "no") {
      slots.push({ start: baseMinute, end: baseMinute + 60 });
    } else if (code === "first") {
      slots.push({ start: baseMinute, end: baseMinute + 30 });
    } else if (code === "second") {
      slots.push({ start: baseMinute + 30, end: baseMinute + 60 });
    }
  }

  return mergeSlots(slots);
};

export const parseMirrorSchedules = (
  payload: unknown,
  groupKey: string,
): FetchedSchedules | undefined => {
  const root = safeParse(mirrorPayloadSchema, payload);
  if (!root.success) {
    return undefined;
  }

  const queueKey = `GPV${groupKey}`;
  const days: DaySchedule[] = [];

  for (const [epochSecRaw, dayMap] of Object.entries(root.output.fact.data)) {
    const epochSec = Number(epochSecRaw);
    if (!Number.isSafeInteger(epochSec)) {
      continue;
    }

    const queueMap = safeParse(mirrorQueueSchema, dayMap[queueKey]);
    if (!queueMap.success) {
      continue;
    }

    const slots = parseMirrorHourSlots(queueMap.output);

    days.push({
      dateKey: kyivDateKey(epochSec * 1000),
      status: slots.length > 0 ? "ScheduleApplies" : "NoOutages",
      slots,
    });
  }

  if (days.length === 0) {
    return undefined;
  }

  return { updatedOn: root.output.lastUpdated, days };
};

export const fetchYasnoPayload = async (
  config: OutageConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> => {
  const region = encodeURIComponent(config.regionId);
  const dso = encodeURIComponent(config.dsoId);

  return await fetchJson(`${YASNO_BASE}/regions/${region}/dsos/${dso}/planned-outages`, fetchImpl);
};

export const fetchMirrorSchedules = async (
  mirrorUrl: string,
  groupKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<FetchedSchedules | undefined> => {
  const payload = await fetchJson(mirrorUrl, fetchImpl);

  return parseMirrorSchedules(payload, groupKey);
};
