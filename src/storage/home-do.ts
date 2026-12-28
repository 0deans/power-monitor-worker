import { DurableObject } from "cloudflare:workers";
import type { AlertsView, ScheduleView } from "../bot/bot.ts";
import { toPayload, type MessagePayload } from "../bot/format.ts";
import { formatAlertsStatusMessage, type HomeStatusView } from "../bot/messages.ts";
import { sendAlert, sendText, type BotInfo } from "../bot/sender.ts";
import {
  hasTelegramConfig,
  isScheduleAlertsAllowedByEnv,
  readOutageConfig,
  type BaseEnv,
} from "../config/env.ts";
import { formatTransitionMessage } from "../monitor/messages.ts";
import { advance, HEARTBEAT_TIMEOUT_MS, type TransitionEvent } from "../monitor/state.ts";
import { refreshOutageCache } from "../outages/cache.ts";
import {
  annotateOutage,
  annotateRecovery,
  buildScheduleChangeMessage,
  formatScheduleMessage,
} from "../outages/messages.ts";
import type { OutageCache, ScheduleOffset } from "../outages/schemas.ts";
import {
  getOrFetchBotInfo,
  HOME_STORAGE_KEY,
  OUTAGE_STORAGE_KEY,
  PREFERENCES_STORAGE_KEY,
  readStoredAlertsEnabled,
  readStoredHome,
  readStoredOutages,
  toSnapshot,
  type StoredHome,
} from "./records.ts";

export interface WorkerEnv extends BaseEnv {
  HOME: DurableObjectNamespace<Home>;
}

interface ScheduleAlertsState {
  configured: boolean;
  disabledByEnv: boolean;
  storedEnabled: boolean;
  active: boolean;
}

const MAX_QUEUE_SIZE = 64;

const buildTransitionMessages = (
  events: readonly TransitionEvent[],
  cache: OutageCache | undefined,
): MessagePayload[] => {
  return events.map((event) => {
    if (!cache) {
      return toPayload(formatTransitionMessage(event));
    }

    if (event.kind === "outage") {
      return toPayload(formatTransitionMessage(event, annotateOutage(cache.days, event.last)));
    }

    if (event.kind === "recovery") {
      return toPayload(
        formatTransitionMessage(event, annotateRecovery(cache.days, event.start, event.end)),
      );
    }

    return toPayload(formatTransitionMessage(event));
  });
};

const buildAlertsView = (state: ScheduleAlertsState, enabled: boolean): AlertsView => {
  const message = toPayload(
    formatAlertsStatusMessage(enabled, state.configured, state.disabledByEnv),
  );

  if (!state.configured || state.disabledByEnv) {
    return { message };
  }

  return { message, toggleEnabled: enabled };
};

export class Home extends DurableObject<WorkerEnv> {
  private async getScheduleAlertsState(): Promise<ScheduleAlertsState> {
    const configured = readOutageConfig(this.env) !== undefined;
    const disabledByEnv = !isScheduleAlertsAllowedByEnv(this.env.SCHEDULE_ALERTS_ENABLED);
    const storedEnabled = await readStoredAlertsEnabled(this.ctx.storage);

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

    const existing = await readStoredOutages(this.ctx.storage);
    const result = await refreshOutageCache(config, existing, now);

    if (!result.updated) {
      return result.cache;
    }

    const alertsState = await this.getScheduleAlertsState();
    const shouldNotify =
      notifyChanges &&
      alertsState.active &&
      result.source === "yasno" &&
      hasTelegramConfig(this.env);

    if (shouldNotify) {
      const changeMessage = buildScheduleChangeMessage({
        nowMs: now,
        previousGroupKey: existing?.address?.groupKey,
        nextGroupKey: result.cache.address?.groupKey,
        previousDays: existing?.days ?? {},
        nextDays: result.cache.days,
        hadBaseline: existing !== undefined && Object.keys(existing.days).length > 0,
      });

      if (changeMessage) {
        const sent = await sendText(this.env, toPayload(changeMessage));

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
    const state = await readStoredHome(storage);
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
        outageCache = await readStoredOutages(storage);
      }
    }

    const messages = buildTransitionMessages(result.events, outageCache);
    const queue = [...(state?.queue ?? []), ...messages];

    if (queue.length > MAX_QUEUE_SIZE) {
      console.error("Telegram backlog exceeded 64 alerts, retaining latest events");
      queue.splice(0, queue.length - MAX_QUEUE_SIZE);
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
    const deadlines: number[] = [];

    if (!state.offline) {
      deadlines.push(state.last + HEARTBEAT_TIMEOUT_MS);
    }

    if (state.queue.length > 0) {
      deadlines.push(Math.max(Date.now() + 100, state.retry));
    }

    await this.ctx.storage.transaction(async (txn) => {
      await txn.put(HOME_STORAGE_KEY, state);

      if (deadlines.length > 0) {
        await txn.setAlarm(Math.min(...deadlines));
      } else {
        await txn.deleteAlarm();
      }
    });
  }

  async getBotInfo(): Promise<BotInfo> {
    return await this.ctx.blockConcurrencyWhile(async () => {
      return await getOrFetchBotInfo(this.ctx.storage, this.env.TELEGRAM_BOT_TOKEN);
    });
  }

  async beat(): Promise<void> {
    await this.ctx.blockConcurrencyWhile(async () => {
      await this.update(true);
    });
  }

  async status(): Promise<HomeStatusView> {
    const state = await readStoredHome(this.ctx.storage);
    const alertsState = await this.getScheduleAlertsState();

    const view: HomeStatusView = {
      snapshot: state ? toSnapshot(state) : undefined,
      queueLength: state ? state.queue.length : 0,
    };

    if (alertsState.configured) {
      view.scheduleAlertsEnabled = alertsState.active;
    }

    return view;
  }

  async getSchedule(offset: ScheduleOffset): Promise<ScheduleView | undefined> {
    if (!readOutageConfig(this.env)) {
      return undefined;
    }

    const now = Date.now();
    const cache = await this.ctx.blockConcurrencyWhile(async () => {
      try {
        return await this.loadOrRefreshOutages(now, true);
      } catch {
        console.error("Failed to fetch outage schedule for command");
        return await readStoredOutages(this.ctx.storage);
      }
    });

    return {
      message: toPayload(formatScheduleMessage(cache ?? { days: {} }, now, offset)),
      offset,
    };
  }

  async getAlertsStatus(): Promise<AlertsView> {
    const state = await this.getScheduleAlertsState();

    return buildAlertsView(state, state.storedEnabled);
  }

  async setScheduleAlerts(enabled: boolean): Promise<AlertsView> {
    const state = await this.getScheduleAlertsState();

    if (!state.configured || state.disabledByEnv) {
      return buildAlertsView(state, state.storedEnabled);
    }

    await this.ctx.storage.put(PREFERENCES_STORAGE_KEY, { scheduleAlertsEnabled: enabled });

    return buildAlertsView(state, enabled);
  }

  async checkScheduleChanges(): Promise<void> {
    await this.ctx.blockConcurrencyWhile(async () => {
      const state = await this.getScheduleAlertsState();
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

      const state = await readStoredHome(this.ctx.storage);
      if (!state) {
        throw new Error("Missing alarm state");
      }

      const message = state.queue[0];
      if (!message || state.retry > Date.now()) {
        return;
      }

      const delay = await sendAlert(this.env, message);

      if (delay === 0) {
        state.queue.shift();
      }

      state.retry = Date.now() + delay;
      await this.save(state);
    });
  }
}
