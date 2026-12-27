export interface Snapshot {
  last: number;
  offline: boolean;
}
export const timeout = 180_000;
const formatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Kyiv",
  dateStyle: "medium",
  timeStyle: "medium",
});

const local = (time: number) => {
  return formatter.format(time) + " Kyiv";
};

export const advance = (previous: Snapshot | undefined, now: number, heartbeat: boolean) => {
  const messages: string[] = [];
  if (!previous) {
    if (!heartbeat) throw new Error("Missing heartbeat history");
    messages.push("🟢 Home monitor online at " + local(now));
    return { last: now, offline: false, messages };
  }

  let offline = previous.offline;
  const last = previous.last;
  const deadline = last + timeout;
  if (!offline && now >= deadline) {
    offline = true;
    messages.push(
      "🔴 Possible power outage. No signal since " +
        local(last) +
        ". Three-minute threshold reached at " +
        local(deadline) +
        ". Internet or Wi-Fi may also be down.",
    );
  }
  if (heartbeat && offline) {
    const seconds = Math.floor((now - last) / 1000);
    messages.push(
      "🟢 Home signal restored at " +
        local(now) +
        ". Heartbeat gap: " +
        Math.floor(seconds / 60) +
        " min " +
        (seconds % 60) +
        " s.",
    );
    offline = false;
  }
  return { last: heartbeat ? now : last, offline, messages };
};
