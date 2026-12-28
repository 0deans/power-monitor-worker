import { formatDuration, localRange, localTime, type Snapshot } from "./status.ts";
import type { ScheduleOffset } from "./outage.ts";

export type BotCommand =
  | "start"
  | "status"
  | "uptime"
  | "last"
  | "schedule"
  | "alerts"
  | "info"
  | "help";

export interface BotCommandInfo {
  command: BotCommand;
  description: string;
}

export const BOT_COMMANDS: readonly BotCommandInfo[] = [
  { command: "status", description: "Чи є зараз світло" },
  { command: "schedule", description: "Графік відключень" },
  { command: "alerts", description: "Сповіщення про зміни графіків" },
  { command: "uptime", description: "Скільки триває поточний стан" },
  { command: "last", description: "Останнє відключення" },
  { command: "info", description: "Налаштування бота" },
  { command: "help", description: "Список команд" },
  { command: "start", description: "Про бота" },
] as const;

export interface CommandEvent {
  kind: "command";
  command: BotCommand;
  chatId: string;
  messageId: number;
  scheduleOffset?: ScheduleOffset;
  alertsToggle?: boolean;
}

export interface ScheduleCallbackEvent {
  kind: "schedule_callback";
  chatId: string;
  messageId: number;
  callbackQueryId: string;
  scheduleOffset: ScheduleOffset;
}

export interface AlertsCallbackEvent {
  kind: "alerts_callback";
  chatId: string;
  messageId: number;
  callbackQueryId: string;
  enabled: boolean;
}

export type CallbackEvent = ScheduleCallbackEvent | AlertsCallbackEvent;

export interface AddedToChatEvent {
  kind: "added_to_chat";
  chatId: string;
}

export type TelegramEvent = CommandEvent | CallbackEvent | AddedToChatEvent;

export interface HomeStatusView {
  snapshot: Snapshot | undefined;
  queueLength: number;
  scheduleAlertsEnabled?: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null;
};

const readChatId = (chat: unknown): string | undefined => {
  if (!isRecord(chat)) {
    return undefined;
  }
  const id = chat["id"];
  if (typeof id !== "number" || !Number.isSafeInteger(id)) {
    return undefined;
  }
  return String(id);
};

const parseScheduleOffsetArg = (rawArg: string | undefined): ScheduleOffset => {
  if (!rawArg) {
    return 0;
  }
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

const parseAlertsToggleArg = (rawArg: string | undefined): boolean | undefined => {
  if (!rawArg) {
    return undefined;
  }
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

const parseBotCommand = (
  text: string,
): { command: BotCommand; scheduleOffset?: ScheduleOffset; alertsToggle?: boolean } | undefined => {
  const match = /^\/([a-z]+)(?:@[a-zA-Z0-9_]+)?(?:\s+(\S+))?/.exec(text.trim());
  if (!match) {
    return undefined;
  }
  const name = match[1];
  const arg = match[2];
  switch (name) {
    case "start":
    case "status":
    case "uptime":
    case "last":
    case "info":
    case "help": {
      return { command: name };
    }
    case "schedule": {
      return { command: "schedule", scheduleOffset: parseScheduleOffsetArg(arg) };
    }
    case "alerts": {
      const alertsToggle = parseAlertsToggleArg(arg);
      if (alertsToggle !== undefined) {
        return { command: "alerts", alertsToggle };
      }
      return { command: "alerts" };
    }
    default: {
      return undefined;
    }
  }
};

const parseMessageEvent = (message: unknown): CommandEvent | undefined => {
  if (!isRecord(message)) {
    return undefined;
  }
  const chatId = readChatId(message["chat"]);
  const messageId = message["message_id"];
  const text = message["text"];
  if (!chatId || typeof messageId !== "number" || !Number.isSafeInteger(messageId)) {
    return undefined;
  }
  if (typeof text !== "string") {
    return undefined;
  }
  const parsed = parseBotCommand(text);
  if (!parsed) {
    return undefined;
  }
  if (parsed.scheduleOffset !== undefined) {
    return {
      kind: "command",
      command: parsed.command,
      chatId,
      messageId,
      scheduleOffset: parsed.scheduleOffset,
    };
  }
  if (parsed.alertsToggle !== undefined) {
    return {
      kind: "command",
      command: parsed.command,
      chatId,
      messageId,
      alertsToggle: parsed.alertsToggle,
    };
  }
  return { kind: "command", command: parsed.command, chatId, messageId };
};

const parseScheduleCallbackData = (data: string): ScheduleOffset | undefined => {
  switch (data) {
    case "schedule:-1": {
      return -1;
    }
    case "schedule:0": {
      return 0;
    }
    case "schedule:1": {
      return 1;
    }
    default: {
      return undefined;
    }
  }
};

const parseCallbackEvent = (callback: unknown): CallbackEvent | undefined => {
  if (!isRecord(callback)) {
    return undefined;
  }
  const id = callback["id"];
  const data = callback["data"];
  const message = callback["message"];
  if (typeof id !== "string" || typeof data !== "string" || !isRecord(message)) {
    return undefined;
  }
  const chatId = readChatId(message["chat"]);
  const messageId = message["message_id"];
  if (!chatId || typeof messageId !== "number" || !Number.isSafeInteger(messageId)) {
    return undefined;
  }
  const scheduleOffset = parseScheduleCallbackData(data);
  if (scheduleOffset !== undefined) {
    return {
      kind: "schedule_callback",
      chatId,
      messageId,
      callbackQueryId: id,
      scheduleOffset,
    };
  }
  if (data === "alerts:on" || data === "alerts:off") {
    return {
      kind: "alerts_callback",
      chatId,
      messageId,
      callbackQueryId: id,
      enabled: data === "alerts:on",
    };
  }
  return undefined;
};

const parseAddedToChatEvent = (update: unknown): AddedToChatEvent | undefined => {
  if (!isRecord(update)) {
    return undefined;
  }
  const chatId = readChatId(update["chat"]);
  const oldMember = update["old_chat_member"];
  const newMember = update["new_chat_member"];
  if (!chatId || !isRecord(oldMember) || !isRecord(newMember)) {
    return undefined;
  }
  const oldStatus = oldMember["status"];
  const newStatus = newMember["status"];
  const user = newMember["user"];
  if (typeof oldStatus !== "string" || typeof newStatus !== "string" || !isRecord(user)) {
    return undefined;
  }
  const isTargetBot = user["is_bot"] === true;
  const wasOutside = oldStatus === "left" || oldStatus === "kicked";
  const isInside = newStatus === "member" || newStatus === "administrator";
  if (!isTargetBot || !wasOutside || !isInside) {
    return undefined;
  }
  return { kind: "added_to_chat", chatId };
};

export const parseTelegramUpdate = (payload: unknown): TelegramEvent | undefined => {
  if (!isRecord(payload)) {
    return undefined;
  }
  const callbackEvent = parseCallbackEvent(payload["callback_query"]);
  if (callbackEvent) {
    return callbackEvent;
  }
  const messageEvent = parseMessageEvent(payload["message"]);
  if (messageEvent) {
    return messageEvent;
  }
  return parseAddedToChatEvent(payload["my_chat_member"]);
};

const commandListText = (): string => {
  const lines = BOT_COMMANDS.map((entry) => {
    return `/${entry.command} — ${entry.description}`;
  });
  return lines.join("\n");
};

export const welcomeMessage = (): string => {
  return [
    "👋 Привіт! Я стежу за світлом удома.",
    "",
    "Повідомляю, коли світло зникає та з'являється знову.",
    "",
    "Команди:",
    commandListText(),
  ].join("\n");
};

const formatHelpMessage = (): string => {
  return ["Команди:", commandListText()].join("\n");
};

const elapsedSeconds = (fromMs: number, nowMs: number): number => {
  return Math.max(0, Math.floor((nowMs - fromMs) / 1000));
};

const formatQueueLine = (queueLength: number): string | undefined => {
  if (queueLength <= 0) {
    return undefined;
  }
  return `У черзі сповіщень: ${queueLength}`;
};

const formatStatusMessage = (view: HomeStatusView, now: number): string => {
  const snapshot = view.snapshot;
  if (!snapshot) {
    return "⏳ Очікую перший сигнал від датчика.";
  }
  const age = formatDuration(elapsedSeconds(snapshot.last, now));
  const queueLine = formatQueueLine(view.queueLength);
  if (snapshot.offline) {
    const lines = ["🔴 Світла немає", `Вже: ${age} (з ${localTime(snapshot.last)})`];
    if (queueLine) {
      lines.push(queueLine);
    }
    return lines.join("\n");
  }
  const lines = ["🟢 Світло є", `Сигнал: ${age} тому (${localTime(snapshot.last)})`];
  if (queueLine) {
    lines.push(queueLine);
  }
  return lines.join("\n");
};

const formatUptimeMessage = (view: HomeStatusView, now: number): string => {
  const snapshot = view.snapshot;
  if (!snapshot) {
    return "⏳ Даних ще немає.";
  }
  const since = snapshot.since ?? snapshot.last;
  const duration = formatDuration(elapsedSeconds(since, now));
  if (snapshot.offline) {
    return [`🔴 Світла немає вже ${duration}`, `З: ${localTime(since)}`].join("\n");
  }
  return [`🟢 Світло є вже ${duration}`, `З: ${localTime(since)}`].join("\n");
};

const formatLastMessage = (view: HomeStatusView): string => {
  const snapshot = view.snapshot;
  if (!snapshot) {
    return "⏳ Даних ще немає.";
  }
  if (snapshot.lastOutage) {
    const { start, end } = snapshot.lastOutage;
    const gap = formatDuration(elapsedSeconds(start, end));
    return ["Останнє відключення:", `${localRange(start, end)} (${gap})`].join("\n");
  }
  return ["Відключень ще не було.", `Останній сигнал: ${localTime(snapshot.last)}`].join("\n");
};

const formatInfoMessage = (view: HomeStatusView, now: number): string => {
  const snapshot = view.snapshot;
  let stateText = "⏳ очікування";
  if (snapshot) {
    stateText = snapshot.offline ? "🔴 світла немає" : "🟢 світло є";
  }
  const lines = [
    "ℹ️ Монітор світла",
    `Стан: ${stateText}`,
    "Інтервал: 60 с · поріг: 3 хв",
    `Час: ${localTime(now)} (Київ)`,
  ];
  if (view.scheduleAlertsEnabled !== undefined) {
    const alertsText = view.scheduleAlertsEnabled ? "увімкнено" : "вимкнено";
    lines.push(`Зміни графіків: ${alertsText}`);
  }
  if (view.queueLength > 0) {
    lines.push(`У черзі: ${view.queueLength}/64`);
  }
  return lines.join("\n");
};

export const formatCommandReply = (
  command: Exclude<BotCommand, "schedule" | "alerts">,
  view: HomeStatusView,
  now: number,
): string => {
  switch (command) {
    case "start": {
      return welcomeMessage();
    }
    case "help": {
      return formatHelpMessage();
    }
    case "status": {
      return formatStatusMessage(view, now);
    }
    case "uptime": {
      return formatUptimeMessage(view, now);
    }
    case "last": {
      return formatLastMessage(view);
    }
    case "info": {
      return formatInfoMessage(view, now);
    }
  }
};
