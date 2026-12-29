import { DurableObject } from "cloudflare:workers";
import type {
  AlertsView,
  QuietHoursPatch,
  QuietOverviewView,
  QuietScopeView,
  ScheduleView,
} from "../bot/bot.ts";
import { toPayload } from "../bot/format.ts";
import {
  formatAlertsStatusMessage,
  formatQuietOverviewMessage,
  formatQuietScopeMessage,
  type HomeStatusView,
} from "../bot/messages.ts";
import { sendAlert, sendText, type BotInfo } from "../bot/sender.ts";
import {
  hasTelegramConfig,
  isScheduleAlertsAllowedByEnv,
  readOutageConfig,
  type BaseEnv,
} from "../config/env.ts";
import {
  isWithinQuietHours,
  type QuietHoursConfig,
  type QuietScope,
} from "../config/quiet-hours.ts";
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
  ALERT_BASELINE_STORAGE_KEY,
  getOrFetchBotInfo,
  HOME_STORAGE_KEY,
  OUTAGE_STORAGE_KEY,
  readAlertBaseline,
  readStoredHome,
  readStoredOutages,
  readStoredPreferences,
  saveStoredPreferences,
  toSnapshot,
  type QueuedAlert,
  type StoredHome,
  type StoredPreferences,
} from "./records.ts";

export interface WorkerEnv extends BaseEnv {
  HOME: DurableObjectNamespace<Home>;
}

interface ScheduleAlertsState {
  configured: boolean;
  disabledByEnv: boolean;
  prefs: StoredPreferences;
  active: boolean;
}

const MAX_QUEUE_SIZE = 64;

const buildTransitionMessages = (
  events: readonly TransitionEvent[],
  cache: OutageCache | undefined,
  silent: boolean,
): QueuedAlert[] => {
  return events.map((event) => {
    let payload: QueuedAlert;

    if (!cache) {
      payload = toPayload(formatTransitionMessage(event));
    } else if (event.kind === "outage") {
      payload = toPayload(formatTransitionMessage(event, annotateOutage(cache.days, event.last)));
    } else if (event.kind === "recovery") {
      payload = toPayload(
        formatTransitionMessage(event, annotateRecovery(cache.days, event.start, event.end)),
      );
    } else {
      payload = toPayload(formatTransitionMessage(event));
    }

    if (silent) {
      return { ...payload, silent: true };
    }

    return payload;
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

const buildQuietScopeView = (scope: QuietScope, config: QuietHoursConfig): QuietScopeView => {
  return {
    message: toPayload(formatQuietScopeMessage(scope, config)),
    scope,
    config,
  };
};

export class Home extends DurableObject<WorkerEnv> {
  private async getScheduleAlertsState(): Promise<ScheduleAlertsState> {
    const configured = readOutageConfig(this.env) !== undefined;
    const disabledByEnv = !isScheduleAlertsAllowedByEnv(this.env.SCHEDULE_ALERTS_ENABLED);
    const prefs = await readStoredPreferences(this.ctx.storage);

    return {
      configured,
      disabledByEnv,
      prefs,
      active: configured && !disabledByEnv && prefs.scheduleAlertsEnabled,
    };
  }

  private async flushScheduleAlert(
    now: number,
    alertsState: ScheduleAlertsState,
    existing: OutageCache | undefined,
    latest: OutageCache,
  ): Promise<void> {
    const storage = this.ctx.storage;
    const storedBaseline = await readAlertBaseline(storage);
    const baseline = alertsState.prefs.pendingScheduleAlert
      ? storedBaseline
      : (storedBaseline ?? existing);

    const changeMessage = buildScheduleChangeMessage({
      nowMs: now,
      previousGroupKey: baseline?.address?.groupKey,
      nextGroupKey: latest.address?.groupKey,
      previousDays: baseline?.days ?? {},
      nextDays: latest.days,
      hadBaseline: baseline !== undefined && Object.keys(baseline.days).length > 0,
    });

    if (changeMessage) {
      const sent = await sendText(this.env, toPayload(changeMessage));

      if (!sent) {
        // Keep baseline and pending flag untouched so the next cron retries cleanly.
        console.error("Failed to deliver schedule change alert");
        await saveStoredPreferences(storage, {
          ...alertsState.prefs,
          pendingScheduleAlert: true,
        });
        return;
      }
    }

    await storage.put(ALERT_BASELINE_STORAGE_KEY, latest);

    if (alertsState.prefs.pendingScheduleAlert) {
      await saveStoredPreferences(storage, {
        ...alertsState.prefs,
        pendingScheduleAlert: false,
      });
    }
  }

  private async loadOrRefreshOutages(
    now: number,
    notifyChanges: boolean,
  ): Promise<OutageCache | undefined> {
    const config = readOutageConfig(this.env);
    if (!config) {
      return undefined;
    }

    const storage = this.ctx.storage;
    const existing = await readStoredOutages(storage);
    const result = await refreshOutageCache(config, existing, now);

    if (result.updated) {
      await storage.put(OUTAGE_STORAGE_KEY, result.cache);
    }

    if (!notifyChanges) {
      return result.cache;
    }

    const alertsState = await this.getScheduleAlertsState();
    const isYasnoUpdate = result.updated && result.source === "yasno";
    const hasDeferred = alertsState.prefs.pendingScheduleAlert;

    if (!alertsState.active) {
      if (isYasnoUpdate) {
        await storage.put(ALERT_BASELINE_STORAGE_KEY, result.cache);

        if (hasDeferred) {
          await saveStoredPreferences(storage, {
            ...alertsState.prefs,
            pendingScheduleAlert: false,
          });
        }
      }

      return result.cache;
    }

    if (!isYasnoUpdate && !hasDeferred) {
      return result.cache;
    }

    if (result.source === "mirror") {
      return result.cache;
    }

    const isQuiet = isWithinQuietHours(now, alertsState.prefs.scheduleQuietHours);

    if (isQuiet) {
      if (isYasnoUpdate && !hasDeferred) {
        if (existing && (await readAlertBaseline(storage)) === undefined) {
          await storage.put(ALERT_BASELINE_STORAGE_KEY, existing);
        }

        await saveStoredPreferences(storage, {
          ...alertsState.prefs,
          pendingScheduleAlert: true,
        });
      }

      return result.cache;
    }

    if (!hasTelegramConfig(this.env)) {
      return result.cache;
    }

    await this.flushScheduleAlert(now, alertsState, existing, result.cache);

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

    const prefs = await readStoredPreferences(storage);
    const silentPower = isWithinQuietHours(now, prefs.powerQuietHours);
    const messages = buildTransitionMessages(result.events, outageCache, silentPower);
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
      scheduleQuietHours: alertsState.prefs.scheduleQuietHours,
      powerQuietHours: alertsState.prefs.powerQuietHours,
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

    return buildAlertsView(state, state.prefs.scheduleAlertsEnabled);
  }

  async setScheduleAlerts(enabled: boolean): Promise<AlertsView> {
    const state = await this.getScheduleAlertsState();

    if (!state.configured || state.disabledByEnv) {
      return buildAlertsView(state, state.prefs.scheduleAlertsEnabled);
    }

    const nextPrefs: StoredPreferences = {
      ...state.prefs,
      scheduleAlertsEnabled: enabled,
    };

    if (enabled) {
      nextPrefs.pendingScheduleAlert = false;
      const current = await readStoredOutages(this.ctx.storage);
      if (current) {
        await this.ctx.storage.put(ALERT_BASELINE_STORAGE_KEY, current);
      }
    }

    await saveStoredPreferences(this.ctx.storage, nextPrefs);

    return buildAlertsView(state, enabled);
  }

  async getQuietOverview(): Promise<QuietOverviewView> {
    const prefs = await readStoredPreferences(this.ctx.storage);

    return {
      message: toPayload(
        formatQuietOverviewMessage(prefs.scheduleQuietHours, prefs.powerQuietHours),
      ),
    };
  }

  async getQuietHours(scope: QuietScope): Promise<QuietScopeView> {
    const prefs = await readStoredPreferences(this.ctx.storage);
    const config = scope === "schedule" ? prefs.scheduleQuietHours : prefs.powerQuietHours;

    return buildQuietScopeView(scope, config);
  }

  async setQuietHours(scope: QuietScope, patch: QuietHoursPatch): Promise<QuietScopeView> {
    const prefs = await readStoredPreferences(this.ctx.storage);
    const current = scope === "schedule" ? prefs.scheduleQuietHours : prefs.powerQuietHours;
    const nextConfig: QuietHoursConfig = {
      enabled: patch.enabled ?? current.enabled,
      startMinutes: patch.startMinutes ?? current.startMinutes,
      endMinutes: patch.endMinutes ?? current.endMinutes,
    };

    const nextPrefs: StoredPreferences =
      scope === "schedule"
        ? { ...prefs, scheduleQuietHours: nextConfig }
        : { ...prefs, powerQuietHours: nextConfig };

    await saveStoredPreferences(this.ctx.storage, nextPrefs);

    return buildQuietScopeView(scope, nextConfig);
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

      const delay = await sendAlert(
        this.env,
        message,
        message.silent ? { disableNotification: true } : undefined,
      );

      if (delay === 0) {
        state.queue.shift();
      }

      state.retry = Date.now() + delay;
      await this.save(state);
    });
  }
}
