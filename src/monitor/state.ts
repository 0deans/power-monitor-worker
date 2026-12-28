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
  events: TransitionEvent[];
}

export const HEARTBEAT_TIMEOUT_MS = 180_000;

export const advance = (
  previous: Snapshot | undefined,
  now: number,
  heartbeat: boolean,
): AdvanceResult => {
  const events: TransitionEvent[] = [];

  if (!previous) {
    if (!heartbeat) {
      throw new Error("Missing heartbeat history");
    }

    events.push({ kind: "online", at: now });

    return { last: now, offline: false, since: now, events };
  }

  let offline = previous.offline;
  let since = previous.since ?? previous.last;
  let lastOutage = previous.lastOutage;

  const last = previous.last;
  const deadline = last + HEARTBEAT_TIMEOUT_MS;

  if (!offline && now >= deadline) {
    offline = true;
    since = last;
    events.push({ kind: "outage", last, deadline });
  }

  if (heartbeat && offline) {
    events.push({ kind: "recovery", start: last, end: now });
    offline = false;
    since = now;
    lastOutage = { start: last, end: now };
  }

  const next: AdvanceResult = {
    last: heartbeat ? now : last,
    offline,
    since,
    events,
  };

  if (lastOutage !== undefined) {
    next.lastOutage = lastOutage;
  }

  return next;
};
