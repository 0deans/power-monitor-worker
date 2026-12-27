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
            OUTAGE_STREET: "вул. Тестова",
            OUTAGE_HOUSE: "12А",
            OUTAGE_REGION_ID: "1",
            OUTAGE_DSO_ID: "100",
          },
          outboundService: async (request) => {
            if (request.url.includes("addresses/v2/streets")) {
              return Response.json([{ id: 10, value: "вул. Тестова" }]);
            }
            if (request.url.includes("addresses/v2/houses")) {
              return Response.json([{ id: 101, value: "12А" }]);
            }
            if (request.url.includes("addresses/v2/group")) {
              return Response.json({ group: 7, subgroup: 1 });
            }
            if (request.url.includes("planned-outages")) {
              return Response.json({
                "7.1": {
                  today: {
                    date: "2026-12-27T00:00:00+02:00",
                    status: "ScheduleApplies",
                    slots: [{ start: 810, end: 1260, type: "Definite" }],
                  },
                  tomorrow: {
                    date: "2026-12-28T00:00:00+02:00",
                    status: "WaitingForSchedule",
                    slots: [],
                  },
                  updatedOn: "2026-12-27T10:33:37+00:00",
                },
              });
            }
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

    const scheduleResponse = await postTelegram({
      message: { message_id: 77, chat: { id: -123 }, text: "/schedule" },
    });
    assert.equal(scheduleResponse.status, 200);
    assert.equal(deliveries.length, 4);
    const scheduleDelivery = deliveries[3];
    assert.ok(scheduleDelivery && isSentPayload(scheduleDelivery.body));
    assert.match(scheduleDelivery.body.text, /📅 Графік \(7\.1\)/);

    const callbackResponse = await postTelegram({
      callback_query: {
        id: "cb-77",
        data: "schedule:1",
        message: { message_id: 78, chat: { id: -123 } },
      },
    });
    assert.equal(callbackResponse.status, 200);
    assert.equal(deliveries.length, 6);
    assert.equal(deliveries[4]?.url, "https://api.telegram.org/botdummy/answerCallbackQuery");
    assert.equal(deliveries[5]?.url, "https://api.telegram.org/botdummy/editMessageText");
  } finally {
    await runtime.dispose();
  }
});
