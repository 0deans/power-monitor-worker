export interface OutageRecord {
  start: number;
  end: number;
}

export interface Snapshot {
  last: number;
  offline: boolean;
  since?: number;
  lastOutage?: OutageRecord;
}

export interface OnlineEvent {
  kind: "online";
  at: number;
}

export interface OutageEvent {
  kind: "outage";
  last: number;
  deadline: number;
}

export interface RecoveryEvent {
  kind: "recovery";
  start: number;
  end: number;
}

export type TransitionEvent = OnlineEvent | OutageEvent | RecoveryEvent;

export interface AdvanceResult extends Snapshot {
  messages: string[];
  events: TransitionEvent[];
}

export const timeout = 180_000;
export const thresholdMs = timeout;

const formatter = new Intl.DateTimeFormat("uk-UA", {
  timeZone: "Europe/Kyiv",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

interface KyivTimestampParts {
  dateKey: string;
  date: string;
  clock: string;
}

const getKyivParts = (time: number): KyivTimestampParts => {
  const parts = formatter.formatToParts(time);
  let year = "";
  let month = "";
  let day = "";
  let hour = "";
  let minute = "";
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
        hour = part.value;
        break;
      }
      case "minute": {
        minute = part.value;
        break;
      }
      default: {
        break;
      }
    }
  }
  return {
    dateKey: `${year}-${month}-${day}`,
    date: `${day}.${month}`,
    clock: `${hour}:${minute}`,
  };
};

export const localTime = (time: number): string => {
  const parts = getKyivParts(time);
  return `${parts.date} ${parts.clock}`;
};

export const localRange = (start: number, end: number): string => {
  const startParts = getKyivParts(start);
  const endParts = getKyivParts(end);
  if (startParts.dateKey === endParts.dateKey) {
    return `${startParts.date}, ${startParts.clock} → ${endParts.clock}`;
  }
  return `${startParts.date} ${startParts.clock} → ${endParts.date} ${endParts.clock}`;
};

export const formatDuration = (totalSeconds: number): string => {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(safeSeconds / 86_400);
  const hours = Math.floor((safeSeconds % 86_400) / 3_600);
  const minutes = Math.floor((safeSeconds % 3_600) / 60);
  const seconds = safeSeconds % 60;
  if (days > 0) {
    return hours > 0 ? `${days} д ${hours} год` : `${days} д`;
  }
  if (hours > 0) {
    return minutes > 0 ? `${hours} год ${minutes} хв` : `${hours} год`;
  }
  if (minutes > 0) {
    return seconds > 0 ? `${minutes} хв ${seconds} с` : `${minutes} хв`;
  }
  return `${seconds} с`;
};

const withOptionalOutage = (
  base: {
    last: number;
    offline: boolean;
    since: number;
    messages: string[];
    events: TransitionEvent[];
  },
  lastOutage: OutageRecord | undefined,
): AdvanceResult => {
  if (!lastOutage) {
    return base;
  }
  return {
    last: base.last,
    offline: base.offline,
    since: base.since,
    lastOutage,
    messages: base.messages,
    events: base.events,
  };
};

export const advance = (
  previous: Snapshot | undefined,
  now: number,
  heartbeat: boolean,
): AdvanceResult => {
  const messages: string[] = [];
  const events: TransitionEvent[] = [];
  if (!previous) {
    if (!heartbeat) {
      throw new Error("Missing heartbeat history");
    }
    messages.push(`🟢 Світло є\nМонітор запущено · ${localTime(now)}`);
    events.push({ kind: "online", at: now });
    return { last: now, offline: false, since: now, messages, events };
  }

  let offline = previous.offline;
  let since = previous.since ?? previous.last;
  let lastOutage = previous.lastOutage;
  const last = previous.last;
  const deadline = last + timeout;

  if (!offline && now >= deadline) {
    offline = true;
    since = last;
    messages.push(["🔴 Світла немає", `Останній сигнал: ${localTime(last)}`].join("\n"));
    events.push({ kind: "outage", last, deadline });
  }
  if (heartbeat && offline) {
    const seconds = Math.floor((now - last) / 1000);
    messages.push(
      ["🟢 Світло з'явилося", `Не було: ${formatDuration(seconds)}`, `Час: ${localTime(now)}`].join(
        "\n",
      ),
    );
    events.push({ kind: "recovery", start: last, end: now });
    offline = false;
    since = now;
    lastOutage = { start: last, end: now };
  }

  return withOptionalOutage(
    { last: heartbeat ? now : last, offline, since, messages, events },
    lastOutage,
  );
};
