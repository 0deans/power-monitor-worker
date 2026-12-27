import { DurableObject } from "cloudflare:workers";
import {
  formatCommandReply,
  parseTelegramUpdate,
  welcomeMessage,
  type HomeStatusView,
} from "./commands.ts";
import {
  annotateOutage,
  annotateRecovery,
  formatScheduleMessage,
  readOutageConfig,
  refreshOutageCache,
  scheduleKeyboard,
  type OutageCache,
  type ScheduleOffset,
  type ScheduleResponse,
} from "./outage.ts";
import { advance, timeout, type Snapshot, type TransitionEvent } from "./status.ts";
import { answerCallback, editMessage, notify, reply, type TelegramSettings } from "./telegram.ts";

interface Env extends TelegramSettings {
  DEVICE_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  OUTAGE_STREET?: string;
  OUTAGE_HOUSE?: string;
  OUTAGE_REGION_ID?: string;
  OUTAGE_DSO_ID?: string;
  OUTAGE_MIRROR_URL?: string;
  HOME: DurableObjectNamespace<Home>;
}

interface StoredHome extends Snapshot {
  queue: string[];
  retry: number;
}

const OUTAGE_STORAGE_KEY = "outages";

const matchesSecret = (expectedSecret: string, suppliedSecret: string): boolean => {
  const encoder = new TextEncoder();
  const expected = encoder.encode(expectedSecret);
  const supplied = encoder.encode(suppliedSecret);
  if (expected.length !== supplied.length) {
    return false;
  }
  return crypto.subtle.timingSafeEqual(expected, supplied);
};

const hasCoreConfig = (env: Env): boolean => {
  return (
    /^[a-f0-9]{64}$/.test(env.DEVICE_TOKEN) &&
    Boolean(env.TELEGRAM_BOT_TOKEN) &&
    /^-[0-9]+$/.test(env.TELEGRAM_CHAT_ID)
  );
};

const hasWebhookConfig = (env: Env): env is Env & { TELEGRAM_WEBHOOK_SECRET: string } => {
  return (
    Boolean(env.TELEGRAM_BOT_TOKEN) &&
    /^-[0-9]+$/.test(env.TELEGRAM_CHAT_ID) &&
    typeof env.TELEGRAM_WEBHOOK_SECRET === "string" &&
    /^[A-Za-z0-9_-]{32,256}$/.test(env.TELEGRAM_WEBHOOK_SECRET)
  );
};

const toSnapshot = (state: StoredHome): Snapshot => {
  const snapshot: Snapshot = {
    last: state.last,
    offline: state.offline,
  };
  if (state.since !== undefined) {
    snapshot.since = state.since;
  }
  if (state.lastOutage !== undefined) {
    snapshot.lastOutage = state.lastOutage;
  }
  return snapshot;
};

const enrichTransitionMessages = (
  messages: string[],
  events: TransitionEvent[],
  cache: OutageCache | undefined,
): string[] => {
  if (!cache) {
    return messages;
  }
  return messages.map((text, index) => {
    const event = events[index];
    if (!event) {
      return text;
    }
    if (event.kind === "outage") {
      const notes = annotateOutage(cache.days, event.last);
      return notes.length > 0 ? [text, ...notes].join("\n") : text;
    }
    if (event.kind === "recovery") {
      const notes = annotateRecovery(cache.days, event.start, event.end);
      return notes.length > 0 ? [text, ...notes].join("\n") : text;
    }
    return text;
  });
};

export class Home extends DurableObject<Env> {
  private async loadOrRefreshOutages(now: number): Promise<OutageCache | undefined> {
    const config = readOutageConfig(this.env);
    if (!config) {
      return undefined;
    }
    const existing = await this.ctx.storage.get<OutageCache>(OUTAGE_STORAGE_KEY);
    const updated = await refreshOutageCache(config, existing, now);
    if (updated !== existing) {
      await this.ctx.storage.put(OUTAGE_STORAGE_KEY, updated);
    }
    return updated;
  }

  private async update(heartbeat: boolean): Promise<void> {
    const storage = this.ctx.storage;
    const state = await storage.get<StoredHome>("home");
    const now = Date.now();
    const result = advance(state, now, heartbeat);
    const needsSchedule = result.events.some((event) => {
      return event.kind === "outage" || event.kind === "recovery";
    });
    let outageCache: OutageCache | undefined;
    if (needsSchedule) {
      try {
        outageCache = await this.loadOrRefreshOutages(now);
      } catch {
        console.error("Could not refresh outage schedule for alert");
        outageCache = await storage.get<OutageCache>(OUTAGE_STORAGE_KEY);
      }
    }
    const enrichedMessages = enrichTransitionMessages(result.messages, result.events, outageCache);
    const queue = [...(state?.queue ?? []), ...enrichedMessages];
    if (queue.length > 64) {
      console.error("Telegram backlog exceeded 64 alerts, retaining latest events");
      queue.splice(0, queue.length - 64);
    }
    const nextState: StoredHome = {
      last: result.last,
      offline: result.offline,
      queue,
      retry: state?.retry ?? 0,
    };
    if (result.since !== undefined) {
      nextState.since = result.since;
    }
    if (result.lastOutage !== undefined) {
      nextState.lastOutage = result.lastOutage;
    }
    await this.save(nextState);
  }

  private async save(state: StoredHome): Promise<void> {
    const storage = this.ctx.storage;
    const deadlines: number[] = [];
    if (!state.offline) {
      deadlines.push(state.last + timeout);
    }
    if (state.queue.length > 0) {
      deadlines.push(Math.max(Date.now() + 100, state.retry));
    }
    // Schedule and persist as one SQLite-backed Durable Object transaction.
    await storage.transaction(async (txn) => {
      await txn.put("home", state);
      if (deadlines.length > 0) {
        await txn.setAlarm(Math.min(...deadlines));
      } else {
        await txn.deleteAlarm();
      }
    });
  }

  async beat(): Promise<void> {
    await this.ctx.blockConcurrencyWhile(async () => {
      await this.update(true);
    });
  }

  async status(): Promise<HomeStatusView> {
    const state = await this.ctx.storage.get<StoredHome>("home");
    if (!state) {
      return { snapshot: undefined, queueLength: 0 };
    }
    return {
      snapshot: toSnapshot(state),
      queueLength: state.queue.length,
    };
  }

  async getSchedule(offset: ScheduleOffset): Promise<ScheduleResponse | undefined> {
    const config = readOutageConfig(this.env);
    if (!config) {
      return undefined;
    }
    const now = Date.now();
    const cache = await this.ctx.blockConcurrencyWhile(async () => {
      try {
        return await this.loadOrRefreshOutages(now);
      } catch {
        console.error("Failed to fetch outage schedule for command");
        return await this.ctx.storage.get<OutageCache>(OUTAGE_STORAGE_KEY);
      }
    });
    const effectiveCache: OutageCache = cache ?? { days: {} };
    return {
      text: formatScheduleMessage(effectiveCache, now, offset),
      replyMarkup: scheduleKeyboard(offset),
    };
  }

  async alarm(): Promise<void> {
    await this.ctx.blockConcurrencyWhile(async () => {
      await this.update(false);
      const state = await this.ctx.storage.get<StoredHome>("home");
      if (!state) {
        throw new Error("Missing alarm state");
      }
      const message = state.queue[0];
      if (!message || state.retry > Date.now()) {
        return;
      }
      const delay = await notify(this.env, message);
      if (delay === 0) {
        state.queue.shift();
      }
      state.retry = Date.now() + delay;
      await this.save(state);
    });
  }
}

const handleHeartbeat = async (request: Request, env: Env): Promise<Response> => {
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

const handleTelegramWebhook = async (request: Request, env: Env): Promise<Response> => {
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
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return new Response(null, { status: 400 });
  }
  const event = parseTelegramUpdate(payload);
  if (!event || event.chatId !== env.TELEGRAM_CHAT_ID) {
    return new Response(null, { status: 200 });
  }
  const home = env.HOME.getByName("home");
  if (event.kind === "added_to_chat") {
    const sent = await reply(env, { text: welcomeMessage() });
    if (!sent) {
      console.error("Failed to send welcome message");
    }
    return new Response(null, { status: 200 });
  }
  if (event.kind === "callback") {
    await answerCallback(env, event.callbackQueryId);
    const schedule = await home.getSchedule(event.scheduleOffset);
    if (!schedule) {
      return new Response(null, { status: 200 });
    }
    const edited = await editMessage(env, {
      messageId: event.messageId,
      text: schedule.text,
      replyMarkup: schedule.replyMarkup,
    });
    if (!edited) {
      console.error("Failed to update schedule message");
    }
    return new Response(null, { status: 200 });
  }
  if (event.command === "schedule") {
    const schedule = await home.getSchedule(event.scheduleOffset ?? 0);
    const sent = schedule
      ? await reply(env, {
          text: schedule.text,
          replyToMessageId: event.messageId,
          replyMarkup: schedule.replyMarkup,
        })
      : await reply(env, {
          text: "ℹ️ Адресу для графіка ще не налаштовано.",
          replyToMessageId: event.messageId,
        });
    if (!sent) {
      console.error("Failed to send schedule reply");
    }
    return new Response(null, { status: 200 });
  }
  const view = await home.status();
  const text = formatCommandReply(event.command, view, Date.now());
  const sent = await reply(env, { text, replyToMessageId: event.messageId });
  if (!sent) {
    console.error("Failed to send command reply", event.command);
  }
  return new Response(null, { status: 200 });
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const pathname = new URL(request.url).pathname;
    if (pathname === "/heartbeat") {
      return await handleHeartbeat(request, env);
    }
    if (pathname === "/telegram") {
      return await handleTelegramWebhook(request, env);
    }
    return new Response(null, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
