import type { ScheduleOffset } from "../outages/schemas.ts";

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
