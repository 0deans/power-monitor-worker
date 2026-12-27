import { formatDuration, localRange, localTime, type Snapshot } from "./status.ts";

export type BotCommand = "start" | "status" | "uptime" | "last" | "info" | "help";

export interface BotCommandInfo {
  command: BotCommand;
  description: string;
}

export const BOT_COMMANDS: readonly BotCommandInfo[] = [
  { command: "status", description: "Чи є зараз світло" },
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
}

export interface AddedToChatEvent {
  kind: "added_to_chat";
  chatId: string;
}

export type TelegramEvent = CommandEvent | AddedToChatEvent;

export interface HomeStatusView {
  snapshot: Snapshot | undefined;
  queueLength: number;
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

const parseBotCommand = (text: string): BotCommand | undefined => {
  const match = /^\/([a-z]+)(?:@[a-zA-Z0-9_]+)?(?:\s|$)/.exec(text.trim());
  if (!match) {
    return undefined;
  }
  const name = match[1];
  switch (name) {
    case "start":
    case "status":
    case "uptime":
    case "last":
    case "info":
    case "help": {
      return name;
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
  const command = parseBotCommand(text);
  if (!command) {
    return undefined;
  }
  return { kind: "command", command, chatId, messageId };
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
  return [
    "ℹ️ Монітор світла",
    `Стан: ${stateText}`,
    "Інтервал: 60 с · поріг: 3 хв",
    `Час: ${localTime(now)} (Київ)`,
    `У черзі: ${view.queueLength}/64`,
  ].join("\n");
};

export const formatCommandReply = (
  command: BotCommand,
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
