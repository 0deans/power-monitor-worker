import type { QuietScope } from "../config/quiet-hours.ts";
import type { ScheduleOffset } from "../outages/schemas.ts";

export interface QuietOpenArg {
  kind: "open";
  scope: QuietScope;
}

export interface QuietToggleArg {
  kind: "toggle";
  scope: QuietScope;
  enabled: boolean;
}

export interface QuietRangeArg {
  kind: "range";
  scope: QuietScope;
  startMinutes: number;
  endMinutes: number;
}

export interface QuietInvalidArg {
  kind: "invalid";
}

export type QuietHoursArg = QuietOpenArg | QuietToggleArg | QuietRangeArg | QuietInvalidArg;

const parseToggleWord = (rawArg: string): boolean | undefined => {
  const normalized = rawArg.trim().toLowerCase();

  if (
    normalized === "on" ||
    normalized === "1" ||
    normalized === "увімк" ||
    normalized === "увімкнути" ||
    normalized === "вкл"
  ) {
    return true;
  }

  if (
    normalized === "off" ||
    normalized === "0" ||
    normalized === "вимк" ||
    normalized === "вимкнути" ||
    normalized === "викл"
  ) {
    return false;
  }

  return undefined;
};

const parseQuietScope = (rawToken: string): QuietScope | undefined => {
  const normalized = rawToken.trim().toLowerCase();

  if (normalized === "schedule" || normalized === "графік" || normalized === "графіки") {
    return "schedule";
  }

  if (normalized === "power" || normalized === "light" || normalized === "світло") {
    return "power";
  }

  return undefined;
};

const parseTimeToken = (hoursRaw: string, minutesRaw: string | undefined): number | undefined => {
  const hours = Number(hoursRaw);
  const minutes = minutesRaw !== undefined ? Number(minutesRaw) : 0;

  if (!Number.isSafeInteger(hours) || !Number.isSafeInteger(minutes)) {
    return undefined;
  }

  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return undefined;
  }

  return hours * 60 + minutes;
};

export const parseScheduleOffsetArg = (rawArg: string): ScheduleOffset => {
  const normalized = rawArg.trim().toLowerCase();

  if (normalized === "вчора" || normalized === "yesterday" || normalized === "-1") {
    return -1;
  }

  if (
    normalized === "завтра" ||
    normalized === "tomorrow" ||
    normalized === "+1" ||
    normalized === "1"
  ) {
    return 1;
  }

  return 0;
};

export const parseAlertsToggleArg = (rawArg: string): boolean | undefined => {
  return parseToggleWord(rawArg);
};

export const parseQuietHoursArg = (rawArg: string): QuietHoursArg | undefined => {
  const trimmed = rawArg.trim();
  if (!trimmed) {
    return undefined;
  }

  const firstSpace = trimmed.search(/\s/);
  const firstToken = firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
  const scope = parseQuietScope(firstToken);

  if (!scope) {
    return { kind: "invalid" };
  }

  const rest = firstSpace === -1 ? "" : trimmed.slice(firstSpace + 1).trim();
  if (!rest) {
    return { kind: "open", scope };
  }

  const toggle = parseToggleWord(rest);
  if (toggle !== undefined) {
    return { kind: "toggle", scope, enabled: toggle };
  }

  const match = /^(\d{1,2})(?::(\d{2}))?\s*(?:[-–—→]|\s+)\s*(\d{1,2})(?::(\d{2}))?$/.exec(rest);
  if (!match || !match[1] || !match[3]) {
    return { kind: "invalid" };
  }

  const startMinutes = parseTimeToken(match[1], match[2]);
  const endMinutes = parseTimeToken(match[3], match[4]);

  if (startMinutes === undefined || endMinutes === undefined || startMinutes === endMinutes) {
    return { kind: "invalid" };
  }

  return { kind: "range", scope, startMinutes, endMinutes };
};

export const parseCallbackOffset = (raw: string | undefined): ScheduleOffset | undefined => {
  switch (raw) {
    case "-1": {
      return -1;
    }
    case "0": {
      return 0;
    }
    case "1": {
      return 1;
    }
    default: {
      return undefined;
    }
  }
};

export const parseQuietScopeCallback = (raw: string | undefined): QuietScope | undefined => {
  if (raw === "schedule" || raw === "power") {
    return raw;
  }

  return undefined;
};

export const parseQuietPresetCallback = (
  startRaw: string | undefined,
  endRaw: string | undefined,
): { startMinutes: number; endMinutes: number } | undefined => {
  if (startRaw === undefined || endRaw === undefined) {
    return undefined;
  }

  const startMinutes = Number(startRaw);
  const endMinutes = Number(endRaw);

  if (
    !Number.isSafeInteger(startMinutes) ||
    !Number.isSafeInteger(endMinutes) ||
    startMinutes < 0 ||
    startMinutes >= 1440 ||
    endMinutes < 0 ||
    endMinutes >= 1440 ||
    startMinutes === endMinutes
  ) {
    return undefined;
  }

  return { startMinutes, endMinutes };
};
