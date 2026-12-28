import assert from "node:assert/strict";
import test from "node:test";
import { formatCommandReply, parseTelegramUpdate, welcomeMessage } from "../src/commands.ts";

await test("parses bot commands with and without bot username suffix", () => {
  assert.deepEqual(
    parseTelegramUpdate({
      message: {
        message_id: 10,
        chat: { id: -1001234567890 },
        text: "/status@example_bot",
      },
    }),
    { kind: "command", command: "status", chatId: "-1001234567890", messageId: 10 },
  );
  assert.deepEqual(
    parseTelegramUpdate({
      message: {
        message_id: 11,
        chat: { id: -1001234567890 },
        text: "/uptime extra",
      },
    }),
    { kind: "command", command: "uptime", chatId: "-1001234567890", messageId: 11 },
  );
  assert.equal(
    parseTelegramUpdate({
      message: {
        message_id: 12,
        chat: { id: -1001234567890 },
        text: "/unknown",
      },
    }),
    undefined,
  );
  assert.equal(
    parseTelegramUpdate({
      message: {
        message_id: 13,
        chat: { id: -1001234567890 },
        text: "звичайне повідомлення",
      },
    }),
    undefined,
  );
  assert.deepEqual(
    parseTelegramUpdate({
      message: {
        message_id: 14,
        chat: { id: -1001234567890 },
        text: "/schedule",
      },
    }),
    {
      kind: "command",
      command: "schedule",
      chatId: "-1001234567890",
      messageId: 14,
      scheduleOffset: 0,
    },
  );
  assert.deepEqual(
    parseTelegramUpdate({
      message: {
        message_id: 15,
        chat: { id: -1001234567890 },
        text: "/schedule завтра",
      },
    }),
    {
      kind: "command",
      command: "schedule",
      chatId: "-1001234567890",
      messageId: 15,
      scheduleOffset: 1,
    },
  );
  assert.deepEqual(
    parseTelegramUpdate({
      message: {
        message_id: 16,
        chat: { id: -1001234567890 },
        text: "/schedule@example_bot вчора",
      },
    }),
    {
      kind: "command",
      command: "schedule",
      chatId: "-1001234567890",
      messageId: 16,
      scheduleOffset: -1,
    },
  );
  assert.deepEqual(
    parseTelegramUpdate({
      message: {
        message_id: 17,
        chat: { id: -1001234567890 },
        text: "/alerts",
      },
    }),
    { kind: "command", command: "alerts", chatId: "-1001234567890", messageId: 17 },
  );
  assert.deepEqual(
    parseTelegramUpdate({
      message: {
        message_id: 18,
        chat: { id: -1001234567890 },
        text: "/alerts off",
      },
    }),
    {
      kind: "command",
      command: "alerts",
      chatId: "-1001234567890",
      messageId: 18,
      alertsToggle: false,
    },
  );
  assert.deepEqual(
    parseTelegramUpdate({
      message: {
        message_id: 19,
        chat: { id: -1001234567890 },
        text: "/alerts on",
      },
    }),
    {
      kind: "command",
      command: "alerts",
      chatId: "-1001234567890",
      messageId: 19,
      alertsToggle: true,
    },
  );
  assert.deepEqual(
    parseTelegramUpdate({
      message: {
        message_id: 20,
        chat: { id: -1001234567890 },
        text: "/alerts@example_bot вимк",
      },
    }),
    {
      kind: "command",
      command: "alerts",
      chatId: "-1001234567890",
      messageId: 20,
      alertsToggle: false,
    },
  );
  assert.deepEqual(
    parseTelegramUpdate({
      message: {
        message_id: 21,
        chat: { id: -1001234567890 },
        text: "/alerts увімк",
      },
    }),
    {
      kind: "command",
      command: "alerts",
      chatId: "-1001234567890",
      messageId: 21,
      alertsToggle: true,
    },
  );
  assert.deepEqual(
    parseTelegramUpdate({
      message: {
        message_id: 22,
        chat: { id: -1001234567890 },
        text: "/alerts maybe",
      },
    }),
    { kind: "command", command: "alerts", chatId: "-1001234567890", messageId: 22 },
  );
});

await test("parses schedule and alerts callback queries and ignores unknown payloads", () => {
  assert.deepEqual(
    parseTelegramUpdate({
      callback_query: {
        id: "cb-1",
        data: "schedule:1",
        message: { message_id: 99, chat: { id: -1001234567890 } },
      },
    }),
    {
      kind: "schedule_callback",
      chatId: "-1001234567890",
      messageId: 99,
      callbackQueryId: "cb-1",
      scheduleOffset: 1,
    },
  );
  assert.deepEqual(
    parseTelegramUpdate({
      callback_query: {
        id: "cb-off",
        data: "alerts:off",
        message: { message_id: 100, chat: { id: -1001234567890 } },
      },
    }),
    {
      kind: "alerts_callback",
      chatId: "-1001234567890",
      messageId: 100,
      callbackQueryId: "cb-off",
      enabled: false,
    },
  );
  assert.deepEqual(
    parseTelegramUpdate({
      callback_query: {
        id: "cb-on",
        data: "alerts:on",
        message: { message_id: 101, chat: { id: -1001234567890 } },
      },
    }),
    {
      kind: "alerts_callback",
      chatId: "-1001234567890",
      messageId: 101,
      callbackQueryId: "cb-on",
      enabled: true,
    },
  );
  assert.equal(
    parseTelegramUpdate({
      callback_query: {
        id: "cb-2",
        data: "other:action",
        message: { message_id: 99, chat: { id: -1001234567890 } },
      },
    }),
    undefined,
  );
});

await test("parses bot-added events without firing on promotions or non-bots", () => {
  assert.deepEqual(
    parseTelegramUpdate({
      my_chat_member: {
        chat: { id: -1001234567890 },
        old_chat_member: { status: "left" },
        new_chat_member: { status: "member", user: { is_bot: true } },
      },
    }),
    { kind: "added_to_chat", chatId: "-1001234567890" },
  );
  assert.equal(
    parseTelegramUpdate({
      my_chat_member: {
        chat: { id: -1001234567890 },
        old_chat_member: { status: "member" },
        new_chat_member: { status: "administrator", user: { is_bot: true } },
      },
    }),
    undefined,
  );
  assert.equal(
    parseTelegramUpdate({
      my_chat_member: {
        chat: { id: -1001234567890 },
        old_chat_member: { status: "left" },
        new_chat_member: { status: "member", user: { is_bot: false } },
      },
    }),
    undefined,
  );
});

await test("formats compact Ukrainian replies for empty, online, and offline states", () => {
  const now = Date.UTC(2026, 11, 27, 15, 6, 0);
  const empty = { snapshot: undefined, queueLength: 0 };
  assert.equal(formatCommandReply("status", empty, now), "⏳ Очікую перший сигнал від датчика.");
  assert.equal(formatCommandReply("uptime", empty, now), "⏳ Даних ще немає.");
  assert.equal(formatCommandReply("last", empty, now), "⏳ Даних ще немає.");
  assert.equal(formatCommandReply("start", empty, now), welcomeMessage());
  assert.match(welcomeMessage(), /^👋 Привіт! Я стежу за світлом удома\./);
  assert.match(formatCommandReply("help", empty, now), /^Команди:\n\/status — Чи є зараз світло/);
  assert.equal(
    formatCommandReply("info", empty, now),
    "ℹ️ Монітор світла\nСтан: ⏳ очікування\nІнтервал: 60 с · поріг: 3 хв\nЧас: 27.12 17:06 (Київ)",
  );

  const online = {
    snapshot: {
      last: now - 42_000,
      offline: false,
      since: now - 15_120_000,
      lastOutage: {
        start: Date.UTC(2026, 11, 27, 12, 10, 0),
        end: Date.UTC(2026, 11, 27, 15, 6, 0),
      },
    },
    queueLength: 2,
    scheduleAlertsEnabled: true,
  };
  assert.equal(
    formatCommandReply("status", online, now),
    "🟢 Світло є\nСигнал: 42 с тому (27.12 17:05)\nУ черзі сповіщень: 2",
  );
  assert.equal(
    formatCommandReply("uptime", online, now),
    "🟢 Світло є вже 4 год 12 хв\nЗ: 27.12 12:54",
  );
  assert.equal(
    formatCommandReply("last", online, now),
    "Останнє відключення:\n27.12, 14:10 → 17:06 (2 год 56 хв)",
  );
  assert.equal(
    formatCommandReply("info", online, now),
    "ℹ️ Монітор світла\nСтан: 🟢 світло є\nІнтервал: 60 с · поріг: 3 хв\nЧас: 27.12 17:06 (Київ)\nЗміни графіків: увімкнено\nУ черзі: 2/64",
  );

  const offline = {
    snapshot: { last: now - 840_000, offline: true },
    queueLength: 0,
    scheduleAlertsEnabled: false,
  };
  assert.equal(
    formatCommandReply("status", offline, now),
    "🔴 Світла немає\nВже: 14 хв (з 27.12 16:52)",
  );
  assert.equal(
    formatCommandReply("uptime", offline, now),
    "🔴 Світла немає вже 14 хв\nЗ: 27.12 16:52",
  );
  assert.equal(
    formatCommandReply("last", offline, now),
    "Відключень ще не було.\nОстанній сигнал: 27.12 16:52",
  );
  assert.equal(
    formatCommandReply("info", offline, now),
    "ℹ️ Монітор світла\nСтан: 🔴 світла немає\nІнтервал: 60 с · поріг: 3 хв\nЧас: 27.12 17:06 (Київ)\nЗміни графіків: вимкнено",
  );
});
