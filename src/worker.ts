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
  refreshOutageCacheDetailed,
  scheduleKeyboard,
  type OutageCache,
  type ScheduleOffset,
  type ScheduleResponse,
} from "./outage.ts";
import {
  alertsKeyboard,
  buildScheduleChangeMessage,
  formatAlertsStatusMessage,
  isScheduleAlertsAllowedByEnv,
} from "./schedule-alerts.ts";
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
  SCHEDULE_ALERTS_ENABLED?: string;
  HOME: DurableObjectNamespace<Home>;
}

interface StoredHome extends Snapshot {
  queue: string[];
  retry: number;
}

interface StoredPreferences {
  scheduleAlertsEnabled: boolean;
}

const OUTAGE_STORAGE_KEY = "outages";
const PREFERENCES_STORAGE_KEY = "preferences";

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

const hasTelegramConfig = (env: Env): boolean => {
  return Boolean(env.TELEGRAM_BOT_TOKEN) && /^-[0-9]+$/.test(env.TELEGRAM_CHAT_ID);
};

const hasWebhookConfig = (env: Env): env is Env & { TELEGRAM_WEBHOOK_SECRET: string } => {
  return (
    hasTelegramConfig(env) &&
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
  private async isScheduleAlertsActive(): Promise<{
    configured: boolean;
    disabledByEnv: boolean;
    storedEnabled: boolean;
    active: boolean;
  }> {
    const configured = readOutageConfig(this.env) !== undefined;
    const disabledByEnv = !isScheduleAlertsAllowedByEnv(this.env.SCHEDULE_ALERTS_ENABLED);
    const prefs = await this.ctx.storage.get<StoredPreferences>(PREFERENCES_STORAGE_KEY);
    const storedEnabled = prefs?.scheduleAlertsEnabled ?? true;
    return {
      configured,
      disabledByEnv,
      storedEnabled,
      active: configured && !disabledByEnv && storedEnabled,
    };
  }

  private async loadOrRefreshOutages(
    now: number,
    notifyChanges: boolean,
  ): Promise<OutageCache | undefined> {
    const config = readOutageConfig(this.env);
    if (!config) {
      return undefined;
    }
    const existing = await this.ctx.storage.get<OutageCache>(OUTAGE_STORAGE_KEY);
    const result = await refreshOutageCacheDetailed(config, existing, now);
    if (!result.updated) {
      return result.cache;
    }

    const alertsState = await this.isScheduleAlertsActive();
    if (
      notifyChanges &&
      alertsState.active &&
      result.source === "yasno" &&
      hasTelegramConfig(this.env)
    ) {
      const changeMessage = buildScheduleChangeMessage({
        nowMs: now,
        previousGroupKey: existing?.address?.groupKey,
        nextGroupKey: result.cache.address?.groupKey,
        previousDays: existing?.days ?? {},
        nextDays: result.cache.days,
        hadBaseline: existing !== undefined && Object.keys(existing.days).length > 0,
      });
      if (changeMessage) {
        const sent = await reply(this.env, { text: changeMessage });
        if (!sent) {
          // Leave previous cache untouched so the next scheduled check retries cleanly.
          console.error("Failed to deliver schedule change alert");
          return existing;
        }
      }
    }

    await this.ctx.storage.put(OUTAGE_STORAGE_KEY, result.cache);
    return result.cache;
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
        outageCache = await this.loadOrRefreshOutages(now, false);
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
    const alertsState = await this.isScheduleAlertsActive();
    const baseView: HomeStatusView = {
      snapshot: state ? toSnapshot(state) : undefined,
      queueLength: state ? state.queue.length : 0,
    };
    if (alertsState.configured) {
      baseView.scheduleAlertsEnabled = alertsState.active;
    }
    return baseView;
  }

  async getSchedule(offset: ScheduleOffset): Promise<ScheduleResponse | undefined> {
    const config = readOutageConfig(this.env);
    if (!config) {
      return undefined;
    }
    const now = Date.now();
    const cache = await this.ctx.blockConcurrencyWhile(async () => {
      try {
        return await this.loadOrRefreshOutages(now, true);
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

  async getAlertsStatus(): Promise<ScheduleResponse> {
    const state = await this.isScheduleAlertsActive();
    const text = formatAlertsStatusMessage(
      state.storedEnabled,
      state.configured,
      state.disabledByEnv,
    );
    if (!state.configured || state.disabledByEnv) {
      return { text, replyMarkup: { inline_keyboard: [] } };
    }
    return { text, replyMarkup: alertsKeyboard(state.storedEnabled) };
  }

  async setScheduleAlerts(enabled: boolean): Promise<ScheduleResponse> {
    const state = await this.isScheduleAlertsActive();
    if (!state.configured || state.disabledByEnv) {
      return {
        text: formatAlertsStatusMessage(state.storedEnabled, state.configured, state.disabledByEnv),
        replyMarkup: { inline_keyboard: [] },
      };
    }
    await this.ctx.storage.put(PREFERENCES_STORAGE_KEY, { scheduleAlertsEnabled: enabled });
    return {
      text: formatAlertsStatusMessage(enabled, state.configured, state.disabledByEnv),
      replyMarkup: alertsKeyboard(enabled),
    };
  }

  async checkScheduleChanges(): Promise<void> {
    await this.ctx.blockConcurrencyWhile(async () => {
      const state = await this.isScheduleAlertsActive();
      if (!state.active || !hasTelegramConfig(this.env)) {
        return;
      }
      try {
        await this.loadOrRefreshOutages(Date.now(), true);
      } catch {
        console.error("Scheduled outage check failed");
      }
    });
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
  if (event.kind === "schedule_callback") {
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
  if (event.kind === "alerts_callback") {
    await answerCallback(env, event.callbackQueryId);
    const updated = await home.setScheduleAlerts(event.enabled);
    const edited = await editMessage(env, {
      messageId: event.messageId,
      text: updated.text,
      replyMarkup: updated.replyMarkup,
    });
    if (!edited) {
      console.error("Failed to update alerts message");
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
  if (event.command === "alerts") {
    const alertsResponse =
      event.alertsToggle === undefined
        ? await home.getAlertsStatus()
        : await home.setScheduleAlerts(event.alertsToggle);
    const sent =
      alertsResponse.replyMarkup.inline_keyboard.length > 0
        ? await reply(env, {
            text: alertsResponse.text,
            replyToMessageId: event.messageId,
            replyMarkup: alertsResponse.replyMarkup,
          })
        : await reply(env, {
            text: alertsResponse.text,
            replyToMessageId: event.messageId,
          });
    if (!sent) {
      console.error("Failed to send alerts reply");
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
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await env.HOME.getByName("home").checkScheduleChanges();
  },
} satisfies ExportedHandler<Env>;
