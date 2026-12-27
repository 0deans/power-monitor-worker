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

export interface AdvanceResult extends Snapshot {
  messages: string[];
}

export const timeout = 180_000;
export const thresholdMs = timeout;

const formatter = new Intl.DateTimeFormat("uk-UA", {
  timeZone: "Europe/Kyiv",
  dateStyle: "medium",
  timeStyle: "medium",
});

export const localTime = (time: number): string => {
  return `${formatter.format(time)} (Київ)`;
};

export const formatDuration = (totalSeconds: number): string => {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(safeSeconds / 86_400);
  const hours = Math.floor((safeSeconds % 86_400) / 3_600);
  const minutes = Math.floor((safeSeconds % 3_600) / 60);
  const seconds = safeSeconds % 60;
  const parts: string[] = [];
  if (days > 0) {
    parts.push(`${days} д`);
  }
  if (hours > 0) {
    parts.push(`${hours} год`);
  }
  if (minutes > 0) {
    parts.push(`${minutes} хв`);
  }
  if (seconds > 0 || parts.length === 0) {
    parts.push(`${seconds} с`);
  }
  return parts.join(" ");
};

const withOptionalOutage = (
  base: { last: number; offline: boolean; since: number; messages: string[] },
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
  };
};

export const advance = (
  previous: Snapshot | undefined,
  now: number,
  heartbeat: boolean,
): AdvanceResult => {
  const messages: string[] = [];
  if (!previous) {
    if (!heartbeat) {
      throw new Error("Missing heartbeat history");
    }
    messages.push(`🟢 Монітор світла онлайн\nЧас: ${localTime(now)}`);
    return { last: now, offline: false, since: now, messages };
  }

  let offline = previous.offline;
  let since = previous.since ?? previous.last;
  let lastOutage = previous.lastOutage;
  const last = previous.last;
  const deadline = last + timeout;

  if (!offline && now >= deadline) {
    offline = true;
    since = last;
    messages.push(
      [
        "🔴 Можливе відключення світла",
        `Останній сигнал: ${localTime(last)}`,
        `Поріг тривоги (3 хв) досягнуто: ${localTime(deadline)}`,
        "Можлива також проблема з Wi-Fi або інтернетом.",
      ].join("\n"),
    );
  }
  if (heartbeat && offline) {
    const seconds = Math.floor((now - last) / 1000);
    messages.push(
      [
        "🟢 Сигнал відновлено",
        `Час: ${localTime(now)}`,
        `Перерва: ${formatDuration(seconds)}`,
      ].join("\n"),
    );
    offline = false;
    since = now;
    lastOutage = { start: last, end: now };
  }

  return withOptionalOutage({ last: heartbeat ? now : last, offline, since, messages }, lastOutage);
};
