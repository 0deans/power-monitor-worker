import { formatSlotMinutes, readKyivClock } from "../shared/time.ts";

export type QuietScope = "schedule" | "power";

export interface QuietHoursConfig {
  enabled: boolean;
  startMinutes: number;
  endMinutes: number;
}

export interface QuietPreset {
  label: string;
  startMinutes: number;
  endMinutes: number;
}

export const DEFAULT_SCHEDULE_QUIET_HOURS: QuietHoursConfig = {
  enabled: true,
  startMinutes: 22 * 60,
  endMinutes: 6 * 60,
};

export const DEFAULT_POWER_QUIET_HOURS: QuietHoursConfig = {
  enabled: false,
  startMinutes: 22 * 60,
  endMinutes: 6 * 60,
};

export const QUIET_PRESETS: readonly QuietPreset[] = [
  { label: "22:00–06:00", startMinutes: 22 * 60, endMinutes: 6 * 60 },
  { label: "23:00–07:00", startMinutes: 23 * 60, endMinutes: 7 * 60 },
  { label: "00:00–08:00", startMinutes: 0, endMinutes: 8 * 60 },
] as const;

export const formatQuietWindow = (config: QuietHoursConfig): string => {
  return `${formatSlotMinutes(config.startMinutes)} → ${formatSlotMinutes(config.endMinutes)}`;
};

export const isWithinQuietHours = (nowMs: number, config: QuietHoursConfig): boolean => {
  if (!config.enabled) {
    return false;
  }

  if (config.startMinutes === config.endMinutes) {
    return false;
  }

  const { minuteOfDay } = readKyivClock(nowMs);

  // Overnight window (e.g. 22:00 → 06:00).
  if (config.startMinutes > config.endMinutes) {
    return minuteOfDay >= config.startMinutes || minuteOfDay < config.endMinutes;
  }

  return minuteOfDay >= config.startMinutes && minuteOfDay < config.endMinutes;
};
