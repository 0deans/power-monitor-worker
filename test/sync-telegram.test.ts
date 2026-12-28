import assert from "node:assert/strict";
import test from "node:test";
import { BOT_COMMANDS } from "../src/commands.ts";
import {
  buildCommandsPayload,
  readBotToken,
  syncTelegramCommands,
} from "../scripts/sync-telegram.ts";

await test("readBotToken rejects missing or blank token and trims valid input", () => {
  assert.throws(() => {
    readBotToken({});
  }, /Missing TELEGRAM_BOT_TOKEN/);
  assert.throws(() => {
    readBotToken({ TELEGRAM_BOT_TOKEN: "   " });
  }, /Missing TELEGRAM_BOT_TOKEN/);
  assert.equal(readBotToken({ TELEGRAM_BOT_TOKEN: "  123:abc  " }), "123:abc");
});

await test("buildCommandsPayload mirrors BOT_COMMANDS without mutating source", () => {
  const payload = buildCommandsPayload();
  assert.equal(payload.commands.length, BOT_COMMANDS.length);
  assert.deepEqual(payload.commands, [...BOT_COMMANDS]);
  assert.ok(
    payload.commands.some((entry) => {
      return entry.command === "alerts";
    }),
  );
});

await test("syncTelegramCommands posts BOT_COMMANDS to setMyCommands", async () => {
  const calls: { url: string; method: string | undefined; body: string }[] = [];
  const fakeFetch: typeof fetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ url, method: init?.method, body });
    return Response.json({ ok: true, result: true });
  };

  const count = await syncTelegramCommands("fake-token", BOT_COMMANDS, fakeFetch);
  assert.equal(count, BOT_COMMANDS.length);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "https://api.telegram.org/botfake-token/setMyCommands");
  assert.equal(calls[0]?.method, "POST");
  assert.deepEqual(JSON.parse(calls[0]?.body ?? "{}"), buildCommandsPayload());
});

await test("syncTelegramCommands fails explicitly without leaking token", async () => {
  const secretToken = "999:super-secret-value";
  const rejectedFetch: typeof fetch = async (): Promise<Response> => {
    return Response.json({ ok: false, description: "Unauthorized" }, { status: 401 });
  };
  await assert.rejects(
    async () => {
      await syncTelegramCommands(secretToken, BOT_COMMANDS, rejectedFetch);
    },
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /HTTP 401.*Unauthorized/);
      assert.equal(error.message.includes(secretToken), false);
      return true;
    },
  );

  const invalidJsonFetch: typeof fetch = async (): Promise<Response> => {
    return new Response("gateway error", { status: 502 });
  };
  await assert.rejects(
    async () => {
      await syncTelegramCommands(secretToken, BOT_COMMANDS, invalidJsonFetch);
    },
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /invalid JSON \(HTTP 502\)/);
      assert.equal(error.message.includes(secretToken), false);
      return true;
    },
  );

  await assert.rejects(async () => {
    await syncTelegramCommands(secretToken, []);
  }, /empty Telegram command list/);
});
