import type { OutageConfig } from "../config/env.ts";
import { resolveAddress } from "./address.ts";
import { fetchMirrorSchedules, fetchYasnoPayload, parseYasnoPlannedOutages } from "./parsers.ts";
import type {
  DaySchedule,
  FetchedSchedules,
  OutageCache,
  ResolvedAddress,
  ScheduleSource,
} from "./schemas.ts";

const ADDRESS_TTL_MS = 6 * 60 * 60 * 1000;
const SCHEDULE_TTL_MS = 10 * 60 * 1000;
const MAX_SAVED_DAYS = 7;

export interface RefreshOutageResult {
  cache: OutageCache;
  source: ScheduleSource;
  updated: boolean;
}

const pruneDays = (days: Record<string, DaySchedule>): Record<string, DaySchedule> => {
  const keptKeys = Object.keys(days).sort().slice(-MAX_SAVED_DAYS);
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

export const refreshOutageCache = async (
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

  try {
    const payload = await fetchYasnoPayload(config, fetchImpl);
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
      const parsedMirror = await fetchMirrorSchedules(
        config.mirrorUrl,
        address.groupKey,
        fetchImpl,
      );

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
