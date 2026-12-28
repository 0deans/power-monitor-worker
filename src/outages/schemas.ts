import {
  array,
  literal,
  number,
  object,
  optional,
  picklist,
  pipe,
  record,
  safeInteger,
  string,
  unknown,
  finite,
  type InferOutput,
} from "valibot";

const finiteNumber = pipe(number(), finite());
const safeInt = pipe(number(), safeInteger());

export const dayStatusSchema = picklist([
  "ScheduleApplies",
  "WaitingForSchedule",
  "EmergencyShutdowns",
  "NoOutages",
  "Unknown",
]);

export type DayStatus = InferOutput<typeof dayStatusSchema>;

export const outageSlotSchema = object({
  start: finiteNumber,
  end: finiteNumber,
});

export type OutageSlot = InferOutput<typeof outageSlotSchema>;

export const dayScheduleSchema = object({
  dateKey: string(),
  status: dayStatusSchema,
  slots: array(outageSlotSchema),
});

export type DaySchedule = InferOutput<typeof dayScheduleSchema>;

export const resolvedAddressSchema = object({
  groupKey: string(),
  streetId: safeInt,
  houseId: safeInt,
  resolvedAt: finiteNumber,
});

export type ResolvedAddress = InferOutput<typeof resolvedAddressSchema>;

export interface OutageCache {
  address?: ResolvedAddress;
  fetchedAt?: number;
  updatedOn?: string;
  days: Record<string, DaySchedule>;
}

export const outageCacheSchema = object({
  address: optional(resolvedAddressSchema),
  fetchedAt: optional(finiteNumber),
  updatedOn: optional(string()),
  days: record(string(), dayScheduleSchema),
});

export const addressOptionSchema = object({
  id: safeInt,
  value: string(),
});

export type AddressOption = InferOutput<typeof addressOptionSchema>;

export const addressListSchema = array(unknown());

export const groupPayloadSchema = object({
  group: safeInt,
  subgroup: safeInt,
});

export const yasnoDefiniteSlotSchema = object({
  start: finiteNumber,
  end: finiteNumber,
  type: literal("Definite"),
});

export const yasnoDaySchema = object({
  date: string(),
  status: optional(unknown()),
  slots: array(unknown()),
});

export const yasnoGroupSchema = object({
  today: optional(unknown()),
  tomorrow: optional(unknown()),
  updatedOn: optional(string()),
});

export const mirrorQueueSchema = record(string(), unknown());

export const mirrorPayloadSchema = object({
  lastUpdated: optional(string()),
  fact: object({
    data: record(string(), record(string(), unknown())),
  }),
});

export interface FetchedSchedules {
  updatedOn: string | undefined;
  days: DaySchedule[];
}

export type ScheduleOffset = -1 | 0 | 1;

export type ScheduleSource = "yasno" | "mirror" | "cache";

export const normalizeOutageCache = (value: InferOutput<typeof outageCacheSchema>): OutageCache => {
  const cache: OutageCache = { days: value.days };
  if (value.address !== undefined) {
    cache.address = value.address;
  }
  if (value.fetchedAt !== undefined) {
    cache.fetchedAt = value.fetchedAt;
  }
  if (value.updatedOn !== undefined) {
    cache.updatedOn = value.updatedOn;
  }
  return cache;
};
