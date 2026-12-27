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

await test("formats Ukrainian replies for empty, online, and offline states", () => {
  const now = Date.UTC(2026, 0, 1, 10, 0, 0);
  const empty = { snapshot: undefined, queueLength: 0 };
  assert.match(formatCommandReply("status", empty, now), /Ще не отримано жодного сигналу/);
  assert.match(formatCommandReply("uptime", empty, now), /Даних ще немає/);
  assert.match(formatCommandReply("last", empty, now), /Ще не було жодного сигналу/);
  assert.match(formatCommandReply("start", empty, now), /Доступні команди/);
  assert.equal(formatCommandReply("start", empty, now), welcomeMessage());
  assert.match(formatCommandReply("help", empty, now), /Довідка монітора світла/);
  assert.match(formatCommandReply("info", empty, now), /Europe\/Kyiv/);

  const online = {
    snapshot: {
      last: now - 30_000,
      offline: false,
      since: now - 3_600_000,
      lastOutage: { start: now - 7_200_000, end: now - 3_600_000 },
    },
    queueLength: 2,
  };
  const statusText = formatCommandReply("status", online, now);
  assert.match(statusText, /Світло та зв'язок є/);
  assert.match(statusText, /30 с тому/);
  assert.match(statusText, /Черга невідправлених сповіщень: 2/);
  assert.match(formatCommandReply("uptime", online, now), /1 год/);
  assert.match(formatCommandReply("last", online, now), /Останнє зафіксоване відключення/);

  const offline = {
    snapshot: { last: now - 240_000, offline: true },
    queueLength: 0,
  };
  assert.match(formatCommandReply("status", offline, now), /Можливе відключення світла/);
  assert.match(formatCommandReply("uptime", offline, now), /4 хв/);
  assert.match(formatCommandReply("last", offline, now), /Зафіксованих відключень ще не було/);
});
