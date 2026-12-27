import { formatDuration, localTime, thresholdMs, type Snapshot } from "./status.ts";

export type BotCommand = "start" | "status" | "uptime" | "last" | "info" | "help";

export interface BotCommandInfo {
  command: BotCommand;
  description: string;
}

export const BOT_COMMANDS: readonly BotCommandInfo[] = [
  { command: "status", description: "Поточний стан світла і зв'язку" },
  { command: "uptime", description: "Скільки часу триває поточний стан" },
  { command: "last", description: "Останній сигнал і попереднє відключення" },
  { command: "info", description: "Налаштування та інформація про монітор" },
  { command: "help", description: "Довідка та список команд" },
  { command: "start", description: "Привітання та опис бота" },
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
    "👋 Привіт! Я монітор наявності світла та зв'язку вдома.",
    "",
    "Пристрій надсилає сигнал щохвилини. Якщо сигналу немає понад 3 хвилини, я повідомлю про можливе відключення світла, а потім — про відновлення та тривалість перерви.",
    "",
    "Доступні команди:",
    commandListText(),
  ].join("\n");
};

const formatHelpMessage = (): string => {
  return [
    "ℹ️ Довідка монітора світла",
    "",
    "Доступні команди:",
    commandListText(),
    "",
    "Важливо: система відстежує втрату зв'язку від датчика. Відключення світла, Wi-Fi або інтернету дають однакове сповіщення.",
  ].join("\n");
};

const elapsedSeconds = (fromMs: number, nowMs: number): number => {
  return Math.max(0, Math.floor((nowMs - fromMs) / 1000));
};

const formatQueueLine = (queueLength: number): string | undefined => {
  if (queueLength <= 0) {
    return undefined;
  }
  return `Черга невідправлених сповіщень: ${queueLength}`;
};

const formatStatusMessage = (view: HomeStatusView, now: number): string => {
  const snapshot = view.snapshot;
  const thresholdMinutes = Math.round(thresholdMs / 60_000);
  if (!snapshot) {
    return [
      "⏳ Ще не отримано жодного сигналу від пристрою.",
      "Очікую перше підключення після запуску датчика.",
    ].join("\n");
  }
  const age = formatDuration(elapsedSeconds(snapshot.last, now));
  const queueLine = formatQueueLine(view.queueLength);
  if (snapshot.offline) {
    const lines = [
      "🔴 Можливе відключення світла",
      `Останній сигнал: ${localTime(snapshot.last)}`,
      `Без сигналу вже: ${age}`,
      "Примітка: також можлива проблема з Wi-Fi або інтернетом.",
    ];
    if (queueLine) {
      lines.push(queueLine);
    }
    return lines.join("\n");
  }
  const lines = [
    "🟢 Світло та зв'язок є",
    `Останній сигнал: ${localTime(snapshot.last)} (${age} тому)`,
    `Поріг тривоги: ${thresholdMinutes} хв без сигналу`,
  ];
  if (queueLine) {
    lines.push(queueLine);
  }
  return lines.join("\n");
};

const formatUptimeMessage = (view: HomeStatusView, now: number): string => {
  const snapshot = view.snapshot;
  if (!snapshot) {
    return "⏳ Даних ще немає — пристрій ще не надсилав сигнал.";
  }
  const since = snapshot.since ?? snapshot.last;
  const duration = formatDuration(elapsedSeconds(since, now));
  if (snapshot.offline) {
    return [
      `🔴 Без сигналу вже: ${duration}`,
      `Останній сигнал був: ${localTime(snapshot.last)}`,
    ].join("\n");
  }
  return [
    `🟢 На зв'язку безперервно: ${duration}`,
    `Від: ${localTime(since)}`,
    `Останній сигнал: ${localTime(snapshot.last)}`,
  ].join("\n");
};

const formatLastMessage = (view: HomeStatusView, now: number): string => {
  const snapshot = view.snapshot;
  if (!snapshot) {
    return "⏳ Ще не було жодного сигналу від пристрою.";
  }
  const age = formatDuration(elapsedSeconds(snapshot.last, now));
  const lines = [`📡 Останній сигнал: ${localTime(snapshot.last)} (${age} тому)`];
  if (snapshot.lastOutage) {
    const gap = formatDuration(elapsedSeconds(snapshot.lastOutage.start, snapshot.lastOutage.end));
    lines.push(
      "",
      "Останнє зафіксоване відключення:",
      `Початок: ${localTime(snapshot.lastOutage.start)}`,
      `Відновлення: ${localTime(snapshot.lastOutage.end)}`,
      `Тривалість: ${gap}`,
    );
  } else {
    lines.push("", "Зафіксованих відключень ще не було.");
  }
  return lines.join("\n");
};

const formatInfoMessage = (view: HomeStatusView, now: number): string => {
  const snapshot = view.snapshot;
  let stateText = "⏳ очікування першого сигналу";
  if (snapshot) {
    stateText = snapshot.offline ? "🔴 можливе відключення" : "🟢 онлайн";
  }
  const lines = [
    "⚙️ Інформація про монітор світла",
    `Поточний стан: ${stateText}`,
    "Часовий пояс: Europe/Kyiv",
    "Інтервал сигналів: кожні 60 с",
    "Поріг сповіщення про відключення: 3 хв",
    "Максимум черги сповіщень: 64",
    `У черзі зараз: ${view.queueLength}`,
    `Поточний час: ${localTime(now)}`,
  ];
  return lines.join("\n");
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
      return formatLastMessage(view, now);
    }
    case "info": {
      return formatInfoMessage(view, now);
    }
  }
};
