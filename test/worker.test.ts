import test from "node:test";
import assert from "node:assert/strict";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";

const isSentPayload = (
  value: unknown,
): value is { chat_id: string; text: string; reply_parameters?: { message_id: number } } => {
  return (
    typeof value === "object" &&
    value !== null &&
    "chat_id" in value &&
    typeof value.chat_id === "string" &&
    "text" in value &&
    typeof value.text === "string"
  );
};

await test("authenticated heartbeats and Telegram webhook commands work end to end", async () => {
  const token = "a".repeat(64);
  const webhookSecret = "w".repeat(32);
  const bundle = await build({
    entryPoints: ["src/worker.ts"],
    bundle: true,
    write: false,
    format: "esm",
    external: ["cloudflare:workers"],
  });
  const script = bundle.outputFiles[0]?.text;
  assert.ok(script);
  const deliveries: { url: string; body: unknown }[] = [];
  const delivered = Promise.withResolvers<void>();
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: "monitor",
          modules: true,
          script,
          compatibilityDate: "2026-01-01",
          durableObjects: { HOME: { className: "Home", useSQLite: true } },
          bindings: {
            DEVICE_TOKEN: token,
            TELEGRAM_BOT_TOKEN: "dummy",
            TELEGRAM_CHAT_ID: "-123",
            TELEGRAM_WEBHOOK_SECRET: webhookSecret,
          },
          outboundService: async (request) => {
            deliveries.push({ url: request.url, body: await request.json() });
            delivered.resolve();
            return Response.json({ ok: true });
          },
        },
      ],
    }),
  );
  try {
    const heartbeatUrl = "https://local.test/heartbeat";
    const telegramUrl = "https://local.test/telegram";
    assert.equal((await runtime.dispatchFetch(heartbeatUrl)).status, 405);
    assert.equal((await runtime.dispatchFetch(heartbeatUrl, { method: "POST" })).status, 401);
    const forged = await runtime.dispatchFetch(heartbeatUrl, {
      method: "POST",
      headers: { authorization: "Bearer " + "b".repeat(64) },
    });
    assert.equal(forged.status, 401);
    assert.equal((await runtime.dispatchFetch(heartbeatUrl + "/other")).status, 404);
    assert.equal((await runtime.dispatchFetch(telegramUrl)).status, 405);
    assert.equal((await runtime.dispatchFetch(telegramUrl, { method: "POST" })).status, 401);
    const badJson = await runtime.dispatchFetch(telegramUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-telegram-bot-api-secret-token": webhookSecret,
      },
      body: "{bad",
    });
    assert.equal(badJson.status, 400);

    for (let i = 0; i < 2; i++) {
      const response = await runtime.dispatchFetch(heartbeatUrl, {
        method: "POST",
        headers: { authorization: "Bearer " + token },
      });
      assert.equal(response.status, 204);
    }
    await Promise.race([
      delivered.promise,
      new Promise((resolve, reject) => {
        setTimeout(() => {
          reject(new Error("No notification"));
        }, 8000).unref();
      }),
    ]);
    assert.equal(deliveries.length, 1);
    const [onlineDelivery] = deliveries;
    assert.ok(onlineDelivery);
    assert.equal(onlineDelivery.url, "https://api.telegram.org/botdummy/sendMessage");
    assert.ok(isSentPayload(onlineDelivery.body));
    assert.equal(onlineDelivery.body.chat_id, "-123");
    assert.match(onlineDelivery.body.text, /🟢 Світло є\nМонітор запущено/);

    const postTelegram = async (payload: unknown): Promise<Response> => {
      return await runtime.dispatchFetch(telegramUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": webhookSecret,
        },
        body: JSON.stringify(payload),
      });
    };

    const wrongChat = await postTelegram({
      message: { message_id: 1, chat: { id: -999 }, text: "/status" },
    });
    assert.equal(wrongChat.status, 200);
    assert.equal(deliveries.length, 1);

    const statusResponse = await postTelegram({
      message: { message_id: 42, chat: { id: -123 }, text: "/status@example_bot" },
    });
    assert.equal(statusResponse.status, 200);
    assert.equal(deliveries.length, 2);
    const statusDelivery = deliveries[1];
    assert.ok(statusDelivery && isSentPayload(statusDelivery.body));
    assert.match(statusDelivery.body.text, /🟢 Світло є\nСигнал:/);
    assert.deepEqual(statusDelivery.body.reply_parameters, { message_id: 42 });

    const addedResponse = await postTelegram({
      my_chat_member: {
        chat: { id: -123 },
        old_chat_member: { status: "left" },
        new_chat_member: { status: "member", user: { is_bot: true } },
      },
    });
    assert.equal(addedResponse.status, 200);
    assert.equal(deliveries.length, 3);
    const welcomeDelivery = deliveries[2];
    assert.ok(welcomeDelivery && isSentPayload(welcomeDelivery.body));
    assert.match(welcomeDelivery.body.text, /👋 Привіт! Я стежу за світлом удома\./);

    const promotedResponse = await postTelegram({
      my_chat_member: {
        chat: { id: -123 },
        old_chat_member: { status: "member" },
        new_chat_member: { status: "administrator", user: { is_bot: true } },
      },
    });
    assert.equal(promotedResponse.status, 200);
    assert.equal(deliveries.length, 3);
  } finally {
    await runtime.dispose();
  }
});
