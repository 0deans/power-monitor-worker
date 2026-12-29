import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { describe, expect, it } from "vitest";
import { kyivDateKey, readKyivClock, shiftDateKey } from "../../src/shared/time.ts";

const DEVICE_TOKEN = "a".repeat(64);
const WEBHOOK_SECRET = "w".repeat(32);

const baseBindings = {
  DEVICE_TOKEN,
  TELEGRAM_BOT_TOKEN: "dummy",
  TELEGRAM_CHAT_ID: "-123",
  TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
  OUTAGE_STREET: "вул. Тестова",
  OUTAGE_HOUSE: "12А",
  OUTAGE_REGION_ID: "1",
  OUTAGE_DSO_ID: "100",
};

const botInfo = {
  id: 1,
  is_bot: true,
  first_name: "Monitor",
  username: "example_bot",
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  supports_guest_queries: false,
  needs_inline_query_location: false,
  has_topic_sidebar: false,
  can_manage_bots: false,
  supports_join_request_queries: false,
};

interface SentPayload {
  chat_id: string | number;
  text: string;
  entities?: unknown[];
  disable_notification?: boolean;
  reply_parameters?: { message_id: number };
  reply_markup?: unknown;
}

const isSentPayload = (value: unknown): value is SentPayload => {
  return (
    typeof value === "object" &&
    value !== null &&
    "chat_id" in value &&
    (typeof value.chat_id === "string" || typeof value.chat_id === "number") &&
    "text" in value &&
    typeof value.text === "string"
  );
};

const bundleWorker = async (): Promise<string> => {
  const result = await build({
    entryPoints: ["src/index.ts"],
    bundle: true,
    write: false,
    format: "esm",
    external: ["cloudflare:workers"],
  });

  const script = result.outputFiles[0]?.text;
  if (!script) {
    throw new Error("Expected esbuild output");
  }

  return script;
};

const createTestRuntime = (
  script: string,
  outboundService: (request: Request) => Promise<Response>,
  extraBindings: Record<string, string> = {},
): Miniflare => {
  return new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: "monitor",
          modules: true,
          script,
          compatibilityDate: "2026-01-01",
          durableObjects: { HOME: { className: "Home", useSQLite: true } },
          bindings: { ...baseBindings, ...extraBindings },
          outboundService,
        },
      ],
    }),
  );
};

const makeCommandUpdate = (
  messageId: number,
  chatId: number,
  text: string,
  commandLength: number,
) => {
  return {
    message: {
      message_id: messageId,
      date: 1_700_000_000,
      chat: { id: chatId, type: "group" },
      text,
      entities: [{ offset: 0, length: commandLength, type: "bot_command" }],
    },
  };
};

const makeCallbackUpdate = (id: string, messageId: number, data: string) => {
  return {
    callback_query: {
      id,
      from: { id: 2, is_bot: false, first_name: "User" },
      chat_instance: "inst",
      data,
      message: {
        message_id: messageId,
        date: 1_700_000_000,
        chat: { id: -123, type: "group" },
        text: "old",
      },
    },
  };
};

const makeYasnoHandler = (tomorrowStatus: "WaitingForSchedule" | "ScheduleApplies") => {
  return (url: string): Response | undefined => {
    if (url.includes("addresses/v2/streets")) {
      return Response.json([{ id: 10, value: "вул. Тестова" }]);
    }

    if (url.includes("addresses/v2/houses")) {
      return Response.json([{ id: 101, value: "12А" }]);
    }

    if (url.includes("addresses/v2/group")) {
      return Response.json({ group: 7, subgroup: 1 });
    }

    if (url.includes("planned-outages")) {
      const todayKey = kyivDateKey(Date.now());
      const tomorrowKey = shiftDateKey(todayKey, 1);

      return Response.json({
        "7.1": {
          today: {
            date: `${todayKey}T00:00:00+02:00`,
            status: "ScheduleApplies",
            slots: [{ start: 600, end: 780, type: "Definite" }],
          },
          tomorrow: {
            date: `${tomorrowKey}T00:00:00+02:00`,
            status: tomorrowStatus,
            slots:
              tomorrowStatus === "ScheduleApplies"
                ? [{ start: 480, end: 720, type: "Definite" }]
                : [],
          },
          updatedOn: `${todayKey}T10:33:37+00:00`,
        },
      });
    }

    return undefined;
  };
};

describe("worker integration", () => {
  it("handles heartbeats, webhook commands, callbacks, and caches getMe", async () => {
    const script = await bundleWorker();
    const deliveries: { url: string; body: unknown }[] = [];
    const yasno = makeYasnoHandler("WaitingForSchedule");
    const delivered = Promise.withResolvers<void>();
    let getMeCalls = 0;

    const runtime = createTestRuntime(script, async (request) => {
      if (request.url.endsWith("/getMe")) {
        getMeCalls += 1;
        return Response.json({ ok: true, result: botInfo });
      }

      const yasnoResponse = yasno(request.url);
      if (yasnoResponse) {
        return yasnoResponse;
      }

      deliveries.push({ url: request.url, body: await request.json() });
      delivered.resolve();

      return Response.json({ ok: true, result: true });
    });

    try {
      const heartbeatUrl = "https://local.test/heartbeat";
      const telegramUrl = "https://local.test/telegram";

      expect((await runtime.dispatchFetch(heartbeatUrl)).status).toBe(405);
      expect((await runtime.dispatchFetch(heartbeatUrl, { method: "POST" })).status).toBe(401);
      expect(
        (
          await runtime.dispatchFetch(heartbeatUrl, {
            method: "POST",
            headers: { authorization: "Bearer " + "b".repeat(64) },
          })
        ).status,
      ).toBe(401);
      expect((await runtime.dispatchFetch(heartbeatUrl + "/other")).status).toBe(404);
      expect((await runtime.dispatchFetch(telegramUrl)).status).toBe(405);
      expect((await runtime.dispatchFetch(telegramUrl, { method: "POST" })).status).toBe(401);
      expect(
        (
          await runtime.dispatchFetch(telegramUrl, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-telegram-bot-api-secret-token": WEBHOOK_SECRET,
            },
            body: "{bad",
          })
        ).status,
      ).toBe(400);

      for (let i = 0; i < 2; i++) {
        const res = await runtime.dispatchFetch(heartbeatUrl, {
          method: "POST",
          headers: { authorization: "Bearer " + DEVICE_TOKEN },
        });
        expect(res.status).toBe(204);
      }

      await Promise.race([
        delivered.promise,
        new Promise((_resolve, reject) => {
          setTimeout(() => {
            reject(new Error("No notification"));
          }, 8000).unref();
        }),
      ]);

      expect(deliveries).toHaveLength(1);
      expect(isSentPayload(deliveries[0]?.body) && deliveries[0].body.text).toMatch(
        /🟢 Світло є\nМонітор запущено/,
      );
      expect(
        isSentPayload(deliveries[0]?.body) && deliveries[0].body.entities?.length,
      ).toBeGreaterThan(0);

      let updateId = 1;
      const postTelegram = async (payload: Record<string, unknown>): Promise<Response> => {
        return await runtime.dispatchFetch(telegramUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-telegram-bot-api-secret-token": WEBHOOK_SECRET,
          },
          body: JSON.stringify({ update_id: updateId++, ...payload }),
        });
      };

      expect((await postTelegram(makeCommandUpdate(1, -999, "/status", 7))).status).toBe(200);
      expect(deliveries).toHaveLength(1);

      expect(
        (await postTelegram(makeCommandUpdate(42, -123, "/status@example_bot", 19))).status,
      ).toBe(200);
      expect(isSentPayload(deliveries[1]?.body) && deliveries[1].body.text).toMatch(
        /🟢 Світло є\nСигнал:/,
      );

      expect(
        (
          await postTelegram({
            my_chat_member: {
              chat: { id: -123, type: "group" },
              from: { id: 2, is_bot: false, first_name: "User" },
              date: 1_700_000_000,
              old_chat_member: { status: "left", user: botInfo },
              new_chat_member: { status: "member", user: botInfo },
            },
          })
        ).status,
      ).toBe(200);
      expect(isSentPayload(deliveries[2]?.body) && deliveries[2].body.text).toMatch(
        /👋 Привіт! Я стежу за світлом удома\./,
      );

      expect((await postTelegram(makeCommandUpdate(77, -123, "/schedule", 9))).status).toBe(200);
      expect(isSentPayload(deliveries[3]?.body) && deliveries[3].body.text).toMatch(
        /📅 Графік · .* · черга 7\.1/,
      );
      expect(
        isSentPayload(deliveries[3]?.body) && deliveries[3].body.entities?.length,
      ).toBeGreaterThan(0);

      expect((await postTelegram(makeCallbackUpdate("cb-77", 78, "schedule:1"))).status).toBe(200);
      expect(deliveries[4]?.url).toContain("/answerCallbackQuery");
      expect(deliveries[5]?.url).toContain("/editMessageText");

      expect((await postTelegram(makeCommandUpdate(80, -123, "/alerts", 7))).status).toBe(200);
      expect(isSentPayload(deliveries[6]?.body) && deliveries[6].body.reply_markup).toBeTruthy();

      expect(
        (await postTelegram(makeCallbackUpdate("cb-alerts-off", 81, "alerts:off"))).status,
      ).toBe(200);
      expect(isSentPayload(deliveries[8]?.body) && deliveries[8].body.text).toMatch(
        /🔕 Сповіщення про зміни графіків: вимкнено/,
      );

      expect((await postTelegram(makeCommandUpdate(82, -123, "/info", 5))).status).toBe(200);
      expect(isSentPayload(deliveries[9]?.body) && deliveries[9].body.text).toMatch(
        /Зміни графіків: вимкнено/,
      );

      expect((await postTelegram(makeCommandUpdate(83, -123, "/alerts on", 7))).status).toBe(200);
      expect(isSentPayload(deliveries[10]?.body) && deliveries[10].body.text).toMatch(
        /🔔 Сповіщення про зміни графіків: увімкнено/,
      );

      expect((await postTelegram(makeCommandUpdate(84, -123, "/quiet", 6))).status).toBe(200);
      expect(isSentPayload(deliveries[11]?.body) && deliveries[11].body.text).toMatch(
        /Графіки: 22:00 → 06:00[\s\S]*Світло: вимкнено/,
      );

      expect(
        (await postTelegram(makeCommandUpdate(85, -123, "/quiet schedule 23:00-07:00", 6))).status,
      ).toBe(200);
      expect(isSentPayload(deliveries[12]?.body) && deliveries[12].body.text).toMatch(
        /🌙 Тиха ніч · графіки: 23:00 → 07:00/,
      );

      expect(
        (await postTelegram(makeCallbackUpdate("cb-quiet-off", 86, "quiet:schedule:off"))).status,
      ).toBe(200);
      expect(isSentPayload(deliveries[14]?.body) && deliveries[14].body.text).toMatch(
        /🔔 Тиха ніч · графіки: вимкнено/,
      );

      expect(
        (await postTelegram(makeCommandUpdate(87, -123, "/quiet power 21:00-08:00", 6))).status,
      ).toBe(200);
      expect(isSentPayload(deliveries[15]?.body) && deliveries[15].body.text).toMatch(
        /🌙 Тиха ніч · світло: 21:00 → 08:00/,
      );

      expect(
        (await postTelegram(makeCommandUpdate(88, -123, "/quiet 22:00-22:00", 6))).status,
      ).toBe(200);
      expect(isSentPayload(deliveries[16]?.body) && deliveries[16].body.text).toMatch(
        /Невірний формат команди/,
      );

      expect((await postTelegram(makeCommandUpdate(89, -123, "/info", 5))).status).toBe(200);
      expect(isSentPayload(deliveries[17]?.body) && deliveries[17].body.text).toMatch(
        /Тиха ніч \(графіки\): вимкнено\nТиха ніч \(світло\): 21:00 → 08:00/,
      );

      expect(getMeCalls).toBe(1);
    } finally {
      await runtime.dispose();
    }
  });

  it("sends tomorrow schedule once on cron and respects SCHEDULE_ALERTS_ENABLED=false", async () => {
    const script = await bundleWorker();
    const yasno = makeYasnoHandler("ScheduleApplies");
    const deliveries: { url: string; body: unknown }[] = [];

    const enabledRuntime = createTestRuntime(script, async (request) => {
      if (request.url.endsWith("/getMe")) {
        return Response.json({ ok: true, result: botInfo });
      }

      const yasnoResponse = yasno(request.url);
      if (yasnoResponse) {
        return yasnoResponse;
      }

      deliveries.push({ url: request.url, body: await request.json() });

      return Response.json({ ok: true, result: true });
    });

    try {
      // Disable quiet hours so this test is deterministic at any hour of the day.
      await enabledRuntime.dispatchFetch("https://local.test/telegram", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": WEBHOOK_SECRET,
        },
        body: JSON.stringify({
          update_id: 1,
          ...makeCommandUpdate(1, -123, "/quiet schedule off", 6),
        }),
      });
      deliveries.length = 0;

      const worker = await enabledRuntime.getWorker("monitor");
      await worker.scheduled({ cron: "*/15 * * * *" });

      expect(deliveries).toHaveLength(1);
      expect(isSentPayload(deliveries[0]?.body) && deliveries[0].body.text).toMatch(
        /📅 З'явився графік · завтра/,
      );
      expect(isSentPayload(deliveries[0]?.body) && deliveries[0].body.text).not.toMatch(
        /· сьогодні/,
      );

      await worker.scheduled({ cron: "*/15 * * * *" });
      expect(deliveries).toHaveLength(1);
    } finally {
      await enabledRuntime.dispose();
    }

    const disabledDeliveries: { url: string; body: unknown }[] = [];
    let outageRequests = 0;

    const disabledRuntime = createTestRuntime(
      script,
      async (request) => {
        if (request.url.endsWith("/getMe")) {
          return Response.json({ ok: true, result: botInfo });
        }

        if (request.url.includes("yasno.ua")) {
          outageRequests += 1;
          return new Response("unexpected", { status: 500 });
        }

        disabledDeliveries.push({ url: request.url, body: await request.json() });

        return Response.json({ ok: true, result: true });
      },
      { SCHEDULE_ALERTS_ENABLED: "false" },
    );

    try {
      const worker = await disabledRuntime.getWorker("monitor");
      await worker.scheduled({ cron: "*/15 * * * *" });

      expect(outageRequests).toBe(0);
      expect(disabledDeliveries).toHaveLength(0);

      const response = await disabledRuntime.dispatchFetch("https://local.test/telegram", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": WEBHOOK_SECRET,
        },
        body: JSON.stringify({ update_id: 90, ...makeCommandUpdate(90, -123, "/alerts", 7) }),
      });

      expect(response.status).toBe(200);
      expect(disabledDeliveries).toHaveLength(1);
      expect(isSentPayload(disabledDeliveries[0]?.body) && disabledDeliveries[0].body.text).toMatch(
        /SCHEDULE_ALERTS_ENABLED/,
      );
      expect(
        isSentPayload(disabledDeliveries[0]?.body) && disabledDeliveries[0].body.reply_markup,
      ).toBeFalsy();
    } finally {
      await disabledRuntime.dispose();
    }
  });

  it("defers schedule alerts during quiet hours and flushes once quiet mode turns off", async () => {
    const script = await bundleWorker();
    const yasno = makeYasnoHandler("ScheduleApplies");
    const deliveries: { url: string; body: unknown }[] = [];

    const runtime = createTestRuntime(script, async (request) => {
      if (request.url.endsWith("/getMe")) {
        return Response.json({ ok: true, result: botInfo });
      }

      const yasnoResponse = yasno(request.url);
      if (yasnoResponse) {
        return yasnoResponse;
      }

      deliveries.push({ url: request.url, body: await request.json() });

      return Response.json({ ok: true, result: true });
    });

    try {
      const nowMinute = readKyivClock(Date.now()).minuteOfDay;
      const startHour = Math.floor(((nowMinute + 1440 - 60) % 1440) / 60);
      const endHour = Math.floor(((nowMinute + 120) % 1440) / 60);

      const postCommand = async (id: number, text: string): Promise<void> => {
        const commandLength = text.split(" ")[0]?.length ?? text.length;
        const res = await runtime.dispatchFetch("https://local.test/telegram", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-telegram-bot-api-secret-token": WEBHOOK_SECRET,
          },
          body: JSON.stringify({
            update_id: id,
            ...makeCommandUpdate(id, -123, text, commandLength),
          }),
        });
        expect(res.status).toBe(200);
      };

      await postCommand(1, `/quiet schedule ${startHour}:00-${endHour}:00`);
      deliveries.length = 0;

      const worker = await runtime.getWorker("monitor");
      await worker.scheduled({ cron: "*/15 * * * *" });
      expect(deliveries).toHaveLength(0);

      await postCommand(2, "/schedule");
      expect(deliveries).toHaveLength(1);
      expect(isSentPayload(deliveries[0]?.body) && deliveries[0].body.text).toMatch(
        /📅 Графік · .* · черга 7\.1/,
      );

      await postCommand(3, "/quiet schedule off");
      deliveries.length = 0;

      await worker.scheduled({ cron: "*/15 * * * *" });
      expect(deliveries).toHaveLength(1);
      expect(isSentPayload(deliveries[0]?.body) && deliveries[0].body.text).toMatch(
        /📅 З'явився графік · завтра/,
      );

      await worker.scheduled({ cron: "*/15 * * * *" });
      expect(deliveries).toHaveLength(1);
    } finally {
      await runtime.dispose();
    }
  });

  it("silences power alerts independently when power quiet mode is enabled", async () => {
    const script = await bundleWorker();
    const deliveries: { url: string; body: unknown }[] = [];
    const delivered = Promise.withResolvers<void>();

    const runtime = createTestRuntime(script, async (request) => {
      if (request.url.endsWith("/getMe")) {
        return Response.json({ ok: true, result: botInfo });
      }

      const body: unknown = await request.json();
      deliveries.push({ url: request.url, body });

      if (isSentPayload(body) && body.text.includes("Монітор запущено")) {
        delivered.resolve();
      }

      return Response.json({ ok: true, result: true });
    });

    try {
      const nowMinute = readKyivClock(Date.now()).minuteOfDay;
      const startHour = Math.floor(((nowMinute + 1440 - 60) % 1440) / 60);
      const endHour = Math.floor(((nowMinute + 120) % 1440) / 60);

      const postCommand = async (id: number, text: string): Promise<void> => {
        const commandLength = text.split(" ")[0]?.length ?? text.length;
        const res = await runtime.dispatchFetch("https://local.test/telegram", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-telegram-bot-api-secret-token": WEBHOOK_SECRET,
          },
          body: JSON.stringify({
            update_id: id,
            ...makeCommandUpdate(id, -123, text, commandLength),
          }),
        });
        expect(res.status).toBe(200);
      };

      await postCommand(1, `/quiet power ${startHour}:00-${endHour}:00`);
      await postCommand(2, "/quiet");
      expect(isSentPayload(deliveries[1]?.body) && deliveries[1].body.text).toMatch(
        /Графіки: 22:00 → 06:00[\s\S]*Світло: \d{2}:00 → \d{2}:00/,
      );

      deliveries.length = 0;

      const beat = await runtime.dispatchFetch("https://local.test/heartbeat", {
        method: "POST",
        headers: { authorization: "Bearer " + DEVICE_TOKEN },
      });
      expect(beat.status).toBe(204);

      await Promise.race([
        delivered.promise,
        new Promise((_resolve, reject) => {
          setTimeout(() => {
            reject(new Error("No silent power notification"));
          }, 8000).unref();
        }),
      ]);

      expect(deliveries).toHaveLength(1);
      expect(isSentPayload(deliveries[0]?.body) && deliveries[0].body.disable_notification).toBe(
        true,
      );
    } finally {
      await runtime.dispose();
    }
  });
});
