import {
  array,
  boolean,
  literal,
  number,
  object,
  optional,
  picklist,
  safeParse,
  string,
  union,
} from "valibot";
import { normalizePayload, type MessagePayload } from "../bot/format.ts";
import { createTelegramApi, type BotInfo } from "../bot/sender.ts";
import type { Snapshot } from "../monitor/state.ts";
import { normalizeOutageCache, outageCacheSchema, type OutageCache } from "../outages/schemas.ts";

export const HOME_STORAGE_KEY = "home";
export const OUTAGE_STORAGE_KEY = "outages";
export const PREFERENCES_STORAGE_KEY = "preferences";
const BOT_INFO_STORAGE_KEY = "bot_info";

export interface StoredHome extends Snapshot {
  queue: MessagePayload[];
  retry: number;
}

const formattedEntitySchema = object({
  type: picklist(["bold", "italic", "code"]),
  offset: number(),
  length: number(),
});

const storedMessagePayloadSchema = object({
  text: string(),
  entities: optional(array(formattedEntitySchema)),
});

const storedQueueItemSchema = union([string(), storedMessagePayloadSchema]);

const storedHomeSchema = object({
  last: number(),
  offline: boolean(),
  since: optional(number()),
  lastOutage: optional(object({ start: number(), end: number() })),
  queue: array(storedQueueItemSchema),
  retry: number(),
});

const storedPreferencesSchema = object({
  scheduleAlertsEnabled: boolean(),
});

const cachedBotInfoSchema = object({
  tokenFingerprint: string(),
  info: object({
    id: number(),
    is_bot: literal(true),
    first_name: string(),
    username: string(),
    can_join_groups: boolean(),
    can_read_all_group_messages: boolean(),
    supports_inline_queries: boolean(),
    can_connect_to_business: boolean(),
    has_main_web_app: boolean(),
    has_topics_enabled: boolean(),
    allows_users_to_create_topics: boolean(),
    supports_guest_queries: boolean(),
    needs_inline_query_location: boolean(),
    has_topic_sidebar: boolean(),
    can_manage_bots: boolean(),
    supports_join_request_queries: boolean(),
  }),
});

const tokenFingerprint = async (token: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));

  return [...new Uint8Array(digest)]
    .map((byte) => {
      return byte.toString(16).padStart(2, "0");
    })
    .join("");
};

export const toSnapshot = (state: StoredHome): Snapshot => {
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

export const readStoredHome = async (
  storage: DurableObjectStorage,
): Promise<StoredHome | undefined> => {
  const raw = await storage.get(HOME_STORAGE_KEY);
  if (raw === undefined) {
    return undefined;
  }

  const parsed = safeParse(storedHomeSchema, raw);
  if (!parsed.success) {
    throw new Error("Stored home state is corrupt");
  }

  const queue = parsed.output.queue.map((item) => {
    if (typeof item === "string") {
      return normalizePayload(item);
    }

    if (item.entities !== undefined) {
      return { text: item.text, entities: item.entities };
    }

    return { text: item.text };
  });

  const next: StoredHome = {
    last: parsed.output.last,
    offline: parsed.output.offline,
    queue,
    retry: parsed.output.retry,
  };

  if (parsed.output.since !== undefined) {
    next.since = parsed.output.since;
  }

  if (parsed.output.lastOutage !== undefined) {
    next.lastOutage = parsed.output.lastOutage;
  }

  return next;
};

export const readStoredOutages = async (
  storage: DurableObjectStorage,
): Promise<OutageCache | undefined> => {
  const raw = await storage.get(OUTAGE_STORAGE_KEY);
  if (raw === undefined) {
    return undefined;
  }

  const parsed = safeParse(outageCacheSchema, raw);
  if (!parsed.success) {
    console.error("Ignoring corrupt outage cache");
    return undefined;
  }

  return normalizeOutageCache(parsed.output);
};

export const readStoredAlertsEnabled = async (storage: DurableObjectStorage): Promise<boolean> => {
  const raw = await storage.get(PREFERENCES_STORAGE_KEY);
  const parsed = safeParse(storedPreferencesSchema, raw);

  return parsed.success ? parsed.output.scheduleAlertsEnabled : true;
};

export const getOrFetchBotInfo = async (
  storage: DurableObjectStorage,
  token: string,
): Promise<BotInfo> => {
  const fingerprint = await tokenFingerprint(token);
  const raw = await storage.get(BOT_INFO_STORAGE_KEY);
  const cached = safeParse(cachedBotInfoSchema, raw);

  if (cached.success && cached.output.tokenFingerprint === fingerprint) {
    return cached.output.info;
  }

  const me = await createTelegramApi(token).getMe();
  await storage.put(BOT_INFO_STORAGE_KEY, { tokenFingerprint: fingerprint, info: me });

  return me;
};
