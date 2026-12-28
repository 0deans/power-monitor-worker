import { webhookCallback } from "grammy/web";
import { createBot } from "./bot/bot.ts";
import { hasCoreConfig, hasWebhookConfig } from "./config/env.ts";
import { Home, type WorkerEnv } from "./storage/home-do.ts";

export { Home };

const matchesSecret = (expectedSecret: string, suppliedSecret: string): boolean => {
  const encoder = new TextEncoder();
  const expected = encoder.encode(expectedSecret);
  const supplied = encoder.encode(suppliedSecret);

  if (expected.length !== supplied.length) {
    return false;
  }

  return crypto.subtle.timingSafeEqual(expected, supplied);
};

const handleHeartbeat = async (request: Request, env: WorkerEnv): Promise<Response> => {
  if (request.method !== "POST") {
    return new Response(null, { status: 405 });
  }

  if (!hasCoreConfig(env)) {
    return new Response(null, { status: 503 });
  }

  const supplied = request.headers.get("Authorization") ?? "";
  if (!matchesSecret("Bearer " + env.DEVICE_TOKEN, supplied)) {
    return new Response(null, { status: 401 });
  }

  await env.HOME.getByName("home").beat();

  return new Response(null, { status: 204 });
};

const handleTelegramWebhook = async (request: Request, env: WorkerEnv): Promise<Response> => {
  if (request.method !== "POST") {
    return new Response(null, { status: 405 });
  }

  if (!hasWebhookConfig(env)) {
    return new Response(null, { status: 503 });
  }

  const supplied = request.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "";
  if (!matchesSecret(env.TELEGRAM_WEBHOOK_SECRET, supplied)) {
    return new Response(null, { status: 401 });
  }

  try {
    await request.clone().json();
  } catch {
    return new Response(null, { status: 400 });
  }

  const home = env.HOME.getByName("home");
  const botInfo = await home.getBotInfo();

  const bot = createBot({
    token: env.TELEGRAM_BOT_TOKEN,
    allowedChatId: env.TELEGRAM_CHAT_ID,
    botInfo,
    home,
  });

  const handleUpdate = webhookCallback(bot, "cloudflare-mod", {
    secretToken: env.TELEGRAM_WEBHOOK_SECRET,
  });

  return await handleUpdate(request);
};

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const pathname = new URL(request.url).pathname;

    if (pathname === "/heartbeat") {
      return await handleHeartbeat(request, env);
    }

    if (pathname === "/telegram") {
      return await handleTelegramWebhook(request, env);
    }

    return new Response(null, { status: 404 });
  },

  async scheduled(_controller: ScheduledController, env: WorkerEnv): Promise<void> {
    await env.HOME.getByName("home").checkScheduleChanges();
  },
} satisfies ExportedHandler<WorkerEnv>;
