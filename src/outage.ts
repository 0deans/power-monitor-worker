import { formatDuration, localTime } from "./status.ts";

export type DayStatus =
  | "ScheduleApplies"
  | "WaitingForSchedule"
  | "EmergencyShutdowns"
  | "NoOutages"
  | "Unknown";

export interface OutageSlot {
  start: number;
  end: number;
}

export interface DaySchedule {
  dateKey: string;
  status: DayStatus;
  slots: OutageSlot[];
}

export interface ResolvedAddress {
  groupKey: string;
  streetId: number;
  houseId: number;
  resolvedAt: number;
}

export interface OutageCache {
  address?: ResolvedAddress;
  fetchedAt?: number;
  updatedOn?: string;
  days: Record<string, DaySchedule>;
}

export interface OutageConfig {
  street: string;
  house: string;
  regionId: string;
  dsoId: string;
  mirrorUrl?: string;
}

export type ScheduleOffset = -1 | 0 | 1;

export interface InlineKeyboardButton {
  text: string;
  callback_data: string;
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

export interface ScheduleResponse {
  text: string;
  replyMarkup: InlineKeyboardMarkup;
}

interface AddressOption {
  id: number;
  value: string;
}

export interface FetchedSchedules {
  updatedOn: string | undefined;
  days: DaySchedule[];
}

export type ScheduleSource = "yasno" | "mirror" | "cache";

export interface RefreshOutageResult {
  cache: OutageCache;
  source: ScheduleSource;
  updated: boolean;
}

const YASNO_BASE = "https://app.yasno.ua/api/blackout-service/public/shutdowns";
const ADDRESS_TTL_MS = 6 * 60 * 60 * 1000;
const SCHEDULE_TTL_MS = 10 * 60 * 1000;
const MAX_SAVED_DAYS = 7;
const EARLY_TOLERANCE_MIN = 45;
const LATE_THRESHOLD_MIN = 15;
const RECOVERY_ON_TIME_MIN = 5;
const REQUEST_TIMEOUT_MS = 8000;

const dateKeyFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Kyiv",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null;
};

const readKyivClock = (timeMs: number): { dateKey: string; minuteOfDay: number } => {
  const parts = dateKeyFormatter.formatToParts(timeMs);
  let year = "";
  let month = "";
  let day = "";
  let hour = 0;
  let minute = 0;
  for (const part of parts) {
    switch (part.type) {
      case "year": {
        year = part.value;
        break;
      }
      case "month": {
        month = part.value;
        break;
      }
      case "day": {
        day = part.value;
        break;
      }
      case "hour": {
        hour = Number(part.value);
        break;
      }
      case "minute": {
        minute = Number(part.value);
        break;
      }
      default: {
        break;
      }
    }
  }
  return {
    dateKey: `${year}-${month}-${day}`,
    minuteOfDay: hour * 60 + minute,
  };
};

export const kyivDateKey = (timeMs: number): string => {
  return readKyivClock(timeMs).dateKey;
};

const dateKeyToUtcDay = (dateKey: string): number => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) {
    throw new Error("Invalid date key");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
};

export const shiftDateKey = (dateKey: string, deltaDays: number): string => {
  const utcDay = dateKeyToUtcDay(dateKey) + deltaDays;
  const date = new Date(utcDay * 86_400_000);
  const year = String(date.getUTCFullYear());
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

export const formatDateKeyShort = (dateKey: string): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) {
    return dateKey;
  }
  return `${match[3]}.${match[2]}`;
};

export const formatSlotMinutes = (minutes: number): string => {
  const clamped = Math.max(0, Math.min(1440, Math.round(minutes)));
  const hours = String(Math.floor(clamped / 60)).padStart(2, "0");
  const mins = String(clamped % 60).padStart(2, "0");
  return `${hours}:${mins}`;
};

const normalizeText = (value: string): string => {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
};

const stripStreetPrefix = (street: string): string => {
  return street
    .trim()
    .replace(
      /^(?:вул\.?|вулиця|пл\.?|площа|просп\.?|пр-т\.?|проспект|бульв\.?|бульвар|пров\.?|провулок|наб\.?|набережна|узв\.?|узвіз)\s+/i,
      "",
    )
    .trim();
};

const transliterateLookalikes = (value: string): string => {
  return value
    .replace(/a/g, "а")
    .replace(/b/g, "в")
    .replace(/c/g, "с")
    .replace(/e/g, "е")
    .replace(/h/g, "н")
    .replace(/i/g, "і")
    .replace(/k/g, "к")
    .replace(/m/g, "м")
    .replace(/o/g, "о")
    .replace(/p/g, "р")
    .replace(/t/g, "т")
    .replace(/x/g, "х");
};

const parseAddressOptions = (payload: unknown): AddressOption[] => {
  if (!Array.isArray(payload)) {
    throw new Error("Expected address list array");
  }
  const options: AddressOption[] = [];
  for (const item of payload) {
    if (!isRecord(item)) {
      continue;
    }
    const id = item["id"];
    const value = item["value"];
    if (typeof id === "number" && Number.isSafeInteger(id) && typeof value === "string") {
      options.push({ id, value });
    }
  }
  return options;
};

const fetchJson = async (url: string, fetchImpl: typeof fetch): Promise<unknown> => {
  const response = await fetchImpl(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from outage API`);
  }
  return await response.json();
};

const findMatchingOption = (
  options: AddressOption[],
  target: string,
  allowLookalikes: boolean,
): AddressOption => {
  const normalizedTarget = normalizeText(target);
  const exact = options.find((item) => {
    return normalizeText(item.value) === normalizedTarget;
  });
  if (exact) {
    return exact;
  }
  if (allowLookalikes) {
    const mappedTarget = transliterateLookalikes(normalizedTarget);
    const lookalike = options.find((item) => {
      return transliterateLookalikes(normalizeText(item.value)) === mappedTarget;
    });
    if (lookalike) {
      return lookalike;
    }
  }
  if (options.length === 1 && options[0]) {
    const strippedCandidate = normalizeText(stripStreetPrefix(options[0].value));
    const strippedTarget = normalizeText(stripStreetPrefix(target));
    if (strippedCandidate === strippedTarget) {
      return options[0];
    }
  }
  throw new Error("Address entry not found or ambiguous");
};

const findStreet = async (
  config: OutageConfig,
  fetchImpl: typeof fetch,
): Promise<AddressOption> => {
  const baseQuery = new URLSearchParams({
    regionId: config.regionId,
    dsoId: config.dsoId,
    query: config.street.trim(),
  });
  let options = parseAddressOptions(
    await fetchJson(`${YASNO_BASE}/addresses/v2/streets?${baseQuery.toString()}`, fetchImpl),
  );
  if (options.length === 0) {
    const stripped = stripStreetPrefix(config.street);
    if (stripped && stripped !== config.street.trim()) {
      const retryQuery = new URLSearchParams({
        regionId: config.regionId,
        dsoId: config.dsoId,
        query: stripped,
      });
      options = parseAddressOptions(
        await fetchJson(`${YASNO_BASE}/addresses/v2/streets?${retryQuery.toString()}`, fetchImpl),
      );
    }
  }
  return findMatchingOption(options, config.street, false);
};

const findHouse = async (
  config: OutageConfig,
  streetId: number,
  fetchImpl: typeof fetch,
): Promise<AddressOption> => {
  const digitsMatch = /^\d+/.exec(config.house.trim());
  const searchQuery = digitsMatch ? digitsMatch[0] : config.house.trim();
  const params = new URLSearchParams({
    regionId: config.regionId,
    dsoId: config.dsoId,
    streetId: String(streetId),
    query: searchQuery,
  });
  const options = parseAddressOptions(
    await fetchJson(`${YASNO_BASE}/addresses/v2/houses?${params.toString()}`, fetchImpl),
  );
  return findMatchingOption(options, config.house, true);
};

export const resolveAddress = async (
  config: OutageConfig,
  nowMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<ResolvedAddress> => {
  const street = await findStreet(config, fetchImpl);
  const house = await findHouse(config, street.id, fetchImpl);
  const groupParams = new URLSearchParams({
    regionId: config.regionId,
    dsoId: config.dsoId,
    streetId: String(street.id),
    houseId: String(house.id),
  });
  const groupPayload = await fetchJson(
    `${YASNO_BASE}/addresses/v2/group?${groupParams.toString()}`,
    fetchImpl,
  );
  if (!isRecord(groupPayload)) {
    throw new Error("Invalid group payload");
  }
  const group = groupPayload["group"];
  const subgroup = groupPayload["subgroup"];
  if (
    typeof group !== "number" ||
    !Number.isSafeInteger(group) ||
    typeof subgroup !== "number" ||
    !Number.isSafeInteger(subgroup)
  ) {
    throw new Error("Missing group or subgroup");
  }
  return {
    groupKey: `${group}.${subgroup}`,
    streetId: street.id,
    houseId: house.id,
    resolvedAt: nowMs,
  };
};

const parseDayStatus = (value: unknown): DayStatus => {
  switch (value) {
    case "ScheduleApplies":
    case "WaitingForSchedule":
    case "EmergencyShutdowns":
    case "NoOutages": {
      return value;
    }
    default: {
      return "Unknown";
    }
  }
};

const mergeSlots = (rawSlots: OutageSlot[]): OutageSlot[] => {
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

const parseYasnoDay = (value: unknown): DaySchedule | undefined => {
  if (!isRecord(value)) {
    return undefined;
  }
  const dateRaw = value["date"];
  const slotsRaw = value["slots"];
  if (typeof dateRaw !== "string" || !Array.isArray(slotsRaw)) {
    return undefined;
  }
  const dateMatch = /^(\d{4}-\d{2}-\d{2})/.exec(dateRaw);
  if (!dateMatch || !dateMatch[1]) {
    return undefined;
  }
  const definiteSlots: OutageSlot[] = [];
  for (const slot of slotsRaw) {
    if (!isRecord(slot)) {
      continue;
    }
    const start = slot["start"];
    const end = slot["end"];
    const type = slot["type"];
    if (
      type === "Definite" &&
      typeof start === "number" &&
      Number.isFinite(start) &&
      typeof end === "number" &&
      Number.isFinite(end)
    ) {
      definiteSlots.push({ start, end });
    }
  }
  return {
    dateKey: dateMatch[1],
    status: parseDayStatus(value["status"]),
    slots: mergeSlots(definiteSlots),
  };
};

export const parseYasnoPlannedOutages = (
  payload: unknown,
  groupKey: string,
): FetchedSchedules | undefined => {
  if (!isRecord(payload)) {
    return undefined;
  }
  const groupData = payload[groupKey];
  if (!isRecord(groupData)) {
    return undefined;
  }
  const days: DaySchedule[] = [];
  const today = parseYasnoDay(groupData["today"]);
  if (today) {
    days.push(today);
  }
  const tomorrow = parseYasnoDay(groupData["tomorrow"]);
  if (tomorrow) {
    days.push(tomorrow);
  }
  if (days.length === 0) {
    return undefined;
  }
  const updatedOnRaw = groupData["updatedOn"];
  const updatedOn = typeof updatedOnRaw === "string" ? updatedOnRaw : undefined;
  return { updatedOn, days };
};

export const parseMirrorSchedules = (
  payload: unknown,
  groupKey: string,
): FetchedSchedules | undefined => {
  if (!isRecord(payload)) {
    return undefined;
  }
  const fact = payload["fact"];
  if (!isRecord(fact) || !isRecord(fact["data"])) {
    return undefined;
  }
  const queueKey = `GPV${groupKey}`;
  const days: DaySchedule[] = [];
  for (const [epochSecRaw, dayMap] of Object.entries(fact["data"])) {
    const epochSec = Number(epochSecRaw);
    if (!Number.isSafeInteger(epochSec) || !isRecord(dayMap)) {
      continue;
    }
    const queueMap = dayMap[queueKey];
    if (!isRecord(queueMap)) {
      continue;
    }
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
    const dateKey = kyivDateKey(epochSec * 1000);
    const merged = mergeSlots(slots);
    days.push({
      dateKey,
      status: merged.length > 0 ? "ScheduleApplies" : "NoOutages",
      slots: merged,
    });
  }
  if (days.length === 0) {
    return undefined;
  }
  const updatedRaw = payload["lastUpdated"];
  const updatedOn = typeof updatedRaw === "string" ? updatedRaw : undefined;
  return { updatedOn, days };
};

const pruneDays = (days: Record<string, DaySchedule>): Record<string, DaySchedule> => {
  const keys = Object.keys(days).sort();
  const keptKeys = keys.slice(-MAX_SAVED_DAYS);
  const pruned: Record<string, DaySchedule> = {};
  for (const key of keptKeys) {
    const day = days[key];
    if (day) {
      pruned[key] = day;
    }
  }
  return pruned;
};

const applyFetchedDays = (
  previous: OutageCache,
  address: ResolvedAddress,
  fetched: FetchedSchedules,
  nowMs: number,
): OutageCache => {
  const nextDays: Record<string, DaySchedule> = { ...previous.days };
  for (const day of fetched.days) {
    nextDays[day.dateKey] = day;
  }
  const updated: OutageCache = {
    address,
    fetchedAt: nowMs,
    days: pruneDays(nextDays),
  };
  if (fetched.updatedOn !== undefined) {
    updated.updatedOn = fetched.updatedOn;
  }
  return updated;
};

const isAddressStale = (cache: OutageCache, nowMs: number): boolean => {
  if (!cache.address) {
    return true;
  }
  return nowMs - cache.address.resolvedAt >= ADDRESS_TTL_MS;
};

const isScheduleStale = (cache: OutageCache, nowMs: number): boolean => {
  if (cache.fetchedAt === undefined) {
    return true;
  }
  return nowMs - cache.fetchedAt >= SCHEDULE_TTL_MS;
};

export const refreshOutageCacheDetailed = async (
  config: OutageConfig,
  previous: OutageCache | undefined,
  nowMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<RefreshOutageResult> => {
  let cache: OutageCache = previous ?? { days: {} };
  let address = cache.address;
  const needAddress = isAddressStale(cache, nowMs);
  const needSchedule = needAddress || isScheduleStale(cache, nowMs);
  if (!needSchedule && address) {
    return { cache, source: "cache", updated: false };
  }

  if (needAddress || !address) {
    try {
      const freshAddress = await resolveAddress(config, nowMs, fetchImpl);
      if (address && address.groupKey !== freshAddress.groupKey) {
        // Queue changed for this address: discard previous queue's daily history.
        cache = { days: {} };
      }
      address = freshAddress;
    } catch {
      console.error("Failed to resolve outage address");
      if (!address) {
        throw new Error("Could not resolve outage address");
      }
    }
  }

  const yasnoUrl = `${YASNO_BASE}/regions/${encodeURIComponent(config.regionId)}/dsos/${encodeURIComponent(config.dsoId)}/planned-outages`;
  try {
    const payload = await fetchJson(yasnoUrl, fetchImpl);
    let parsed = parseYasnoPlannedOutages(payload, address.groupKey);
    if (!parsed && !needAddress) {
      // Queue may have been renamed/reassigned between refreshes.
      address = await resolveAddress(config, nowMs, fetchImpl);
      cache = { days: {} };
      parsed = parseYasnoPlannedOutages(payload, address.groupKey);
    }
    if (parsed) {
      return {
        cache: applyFetchedDays(cache, address, parsed, nowMs),
        source: "yasno",
        updated: true,
      };
    }
  } catch {
    console.error("YASNO schedule fetch failed");
  }

  if (config.mirrorUrl) {
    try {
      const mirrorPayload = await fetchJson(config.mirrorUrl, fetchImpl);
      const parsedMirror = parseMirrorSchedules(mirrorPayload, address.groupKey);
      if (parsedMirror) {
        return {
          cache: applyFetchedDays(cache, address, parsedMirror, nowMs),
          source: "mirror",
          updated: true,
        };
      }
    } catch {
      console.error("Fallback outage mirror fetch failed");
    }
  }

  return { cache, source: "cache", updated: false };
};

export const refreshOutageCache = async (
  config: OutageConfig,
  previous: OutageCache | undefined,
  nowMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<OutageCache> => {
  const result = await refreshOutageCacheDetailed(config, previous, nowMs, fetchImpl);
  return result.cache;
};

const formatSlotPair = (slot: OutageSlot): string => {
  return `${formatSlotMinutes(slot.start)} → ${formatSlotMinutes(slot.end)}`;
};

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

const formatNextSlotLine = (
  day: DaySchedule | undefined,
  minuteOfDay: number,
  nextDay: DaySchedule | undefined,
): string | undefined => {
  if (day && day.status === "ScheduleApplies") {
    const todayNext = day.slots.find((slot) => {
      return slot.start > minuteOfDay;
    });
    if (todayNext) {
      return `Наступне відключення: ${formatSlotPair(todayNext)}`;
    }
  }
  if (nextDay && nextDay.status === "ScheduleApplies") {
    const tomorrowFirst = nextDay.slots[0];
    if (tomorrowFirst) {
      return `Наступне відключення: завтра ${formatSlotPair(tomorrowFirst)}`;
    }
  }
  return undefined;
};

export const annotateOutage = (
  days: Record<string, DaySchedule>,
  outageTimeMs: number,
): string[] => {
  const { dateKey, minuteOfDay } = readKyivClock(outageTimeMs);
  const day = days[dateKey];
  if (!day) {
    return [];
  }
  if (day.status === "EmergencyShutdowns") {
    return ["⚠️ Екстрені відключення"];
  }
  if (day.status === "WaitingForSchedule") {
    return ["Графік ще не опубліковано"];
  }
  const nextDay = days[shiftDateKey(dateKey, 1)];
  if (day.status === "NoOutages") {
    const nextLine = formatNextSlotLine(day, minuteOfDay, nextDay);
    return nextLine ? ["Поза графіком", nextLine] : ["Поза графіком"];
  }
  if (day.status !== "ScheduleApplies") {
    return [];
  }
  const matched = findActiveOrEarlySlot(day, minuteOfDay, nextDay);
  if (matched) {
    const pair = formatSlotPair(matched.slot);
    if (matched.diffMinutes < 0) {
      const early = formatDuration(-matched.diffMinutes * 60);
      return [`Графік: ${pair} (раніше на ${early})`];
    }
    if (matched.diffMinutes > LATE_THRESHOLD_MIN) {
      const late = formatDuration(matched.diffMinutes * 60);
      return [`Графік: ${pair} (пізніше на ${late})`];
    }
    return [`За графіком: ${pair}`];
  }
  const nextLine = formatNextSlotLine(day, minuteOfDay, nextDay);
  return nextLine ? ["Поза графіком", nextLine] : ["Поза графіком"];
};

export const annotateRecovery = (
  days: Record<string, DaySchedule>,
  outageStartMs: number,
  recoveryTimeMs: number,
): string[] => {
  const startClock = readKyivClock(outageStartMs);
  const recoveryClock = readKyivClock(recoveryTimeMs);
  const startDay = days[startClock.dateKey];
  const recoveryDay = days[recoveryClock.dateKey];
  const notes: string[] = [];

  if (startDay?.status === "EmergencyShutdowns" || recoveryDay?.status === "EmergencyShutdowns") {
    return ["⚠️ Були екстрені відключення"];
  }

  if (startDay && startDay.status === "ScheduleApplies") {
    const startNextDay = days[shiftDateKey(startClock.dateKey, 1)];
    const matched = findActiveOrEarlySlot(startDay, startClock.minuteOfDay, startNextDay);
    if (matched) {
      const slotDateKey =
        matched.slot.start < startClock.minuteOfDay && matched.diffMinutes < 0
          ? shiftDateKey(startClock.dateKey, 1)
          : startClock.dateKey;
      const dayOffset = dateKeyToUtcDay(recoveryClock.dateKey) - dateKeyToUtcDay(slotDateKey);
      const recoveryMinutes = dayOffset * 1440 + recoveryClock.minuteOfDay;
      const delta = recoveryMinutes - matched.slot.end;
      const plannedEnd = formatSlotMinutes(matched.slot.end);
      if (Math.abs(delta) <= RECOVERY_ON_TIME_MIN) {
        notes.push(`За графіком до: ${plannedEnd} (вчасно)`);
      } else if (delta < 0) {
        notes.push(`За графіком до: ${plannedEnd} (раніше на ${formatDuration(-delta * 60)})`);
      } else {
        notes.push(`За графіком до: ${plannedEnd} (пізніше на ${formatDuration(delta * 60)})`);
      }
    }
  }

  const recoveryNextDay = days[shiftDateKey(recoveryClock.dateKey, 1)];
  const nextLine = formatNextSlotLine(recoveryDay, recoveryClock.minuteOfDay, recoveryNextDay);
  if (nextLine) {
    notes.push(nextLine);
  }
  return notes;
};

export const scheduleKeyboard = (offset: ScheduleOffset): InlineKeyboardMarkup => {
  return {
    inline_keyboard: [
      [
        {
          text: offset === -1 ? "· Вчора ·" : "⬅️ Вчора",
          callback_data: "schedule:-1",
        },
        {
          text: offset === 0 ? "· Сьогодні ·" : "Сьогодні",
          callback_data: "schedule:0",
        },
        {
          text: offset === 1 ? "· Завтра ·" : "Завтра ➡️",
          callback_data: "schedule:1",
        },
      ],
    ],
  };
};

export const formatScheduleMessage = (
  cache: OutageCache,
  nowMs: number,
  offset: ScheduleOffset,
): string => {
  const todayKey = kyivDateKey(nowMs);
  const dateKey = shiftDateKey(todayKey, offset);
  const groupKey = cache.address?.groupKey;
  const shortDate = formatDateKeyShort(dateKey);
  const header = groupKey ? `📅 Графік (${groupKey}) · ${shortDate}` : `📅 Графік · ${shortDate}`;
  const day = cache.days[dateKey];
  if (!day) {
    return `${header}\nДаних за цей день немає.`;
  }
  if (day.status === "EmergencyShutdowns") {
    return `${header}\n⚠️ Екстрені відключення — графік не діє.`;
  }
  if (day.status === "WaitingForSchedule") {
    return `${header}\nЩе не опубліковано.`;
  }
  if (day.status === "NoOutages" || day.slots.length === 0) {
    return `${header}\n🟢 Відключень не заплановано.`;
  }
  const lines = [header];
  let totalMinutes = 0;
  for (const slot of day.slots) {
    const durationMinutes = slot.end - slot.start;
    totalMinutes += durationMinutes;
    lines.push(`${formatSlotPair(slot)} (${formatDuration(durationMinutes * 60)})`);
  }
  lines.push(`Без світла: ${formatDuration(totalMinutes * 60)}`);
  if (offset >= 0 && cache.updatedOn) {
    const updatedMs = Date.parse(cache.updatedOn);
    if (Number.isFinite(updatedMs)) {
      lines.push(`Оновлено: ${localTime(updatedMs)}`);
    }
  }
  return lines.join("\n");
};

const parseMirrorUrl = (raw: string | undefined): string | undefined => {
  const value = raw?.trim() ?? "";
  if (!value) {
    return undefined;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
};

export const readOutageConfig = (env: {
  OUTAGE_STREET?: string;
  OUTAGE_HOUSE?: string;
  OUTAGE_REGION_ID?: string;
  OUTAGE_DSO_ID?: string;
  OUTAGE_MIRROR_URL?: string;
}): OutageConfig | undefined => {
  const street = env.OUTAGE_STREET?.trim() ?? "";
  const house = env.OUTAGE_HOUSE?.trim() ?? "";
  const regionId = env.OUTAGE_REGION_ID?.trim() ?? "";
  const dsoId = env.OUTAGE_DSO_ID?.trim() ?? "";
  if (!street || !house || !/^\d+$/.test(regionId) || !/^\d+$/.test(dsoId)) {
    return undefined;
  }
  const mirrorUrl = parseMirrorUrl(env.OUTAGE_MIRROR_URL);
  if (mirrorUrl) {
    return { street, house, regionId, dsoId, mirrorUrl };
  }
  return { street, house, regionId, dsoId };
};
