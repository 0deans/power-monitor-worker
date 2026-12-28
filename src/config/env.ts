import {
  minLength,
  object,
  optional,
  pipe,
  rawTransform,
  regex,
  safeParse,
  string,
  trim,
} from "valibot";

export interface TelegramConfig {
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_CHAT_ID: string;
}

export interface OutageEnv {
  OUTAGE_STREET?: string;
  OUTAGE_HOUSE?: string;
  OUTAGE_REGION_ID?: string;
  OUTAGE_DSO_ID?: string;
  OUTAGE_MIRROR_URL?: string;
}

export interface BaseEnv extends TelegramConfig, OutageEnv {
  DEVICE_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  SCHEDULE_ALERTS_ENABLED?: string;
}

export interface OutageConfig {
  street: string;
  house: string;
  regionId: string;
  dsoId: string;
  mirrorUrl?: string;
}

const deviceTokenSchema = pipe(string(), regex(/^[a-f0-9]{64}$/));
const botTokenSchema = pipe(string(), minLength(1));
const chatIdSchema = pipe(string(), regex(/^-[0-9]+$/));
const webhookSecretSchema = pipe(string(), regex(/^[A-Za-z0-9_-]{32,256}$/));

const coreEnvSchema = object({
  DEVICE_TOKEN: deviceTokenSchema,
  TELEGRAM_BOT_TOKEN: botTokenSchema,
  TELEGRAM_CHAT_ID: chatIdSchema,
});

const telegramEnvSchema = object({
  TELEGRAM_BOT_TOKEN: botTokenSchema,
  TELEGRAM_CHAT_ID: chatIdSchema,
});

const webhookEnvSchema = object({
  TELEGRAM_BOT_TOKEN: botTokenSchema,
  TELEGRAM_CHAT_ID: chatIdSchema,
  TELEGRAM_WEBHOOK_SECRET: webhookSecretSchema,
});

const nonEmptyTrimmedSchema = pipe(string(), trim(), minLength(1));
const digitsSchema = pipe(string(), trim(), regex(/^\d+$/));

const httpsUrlSchema = pipe(
  string(),
  trim(),
  rawTransform(({ dataset, addIssue, NEVER }) => {
    try {
      const parsed = new URL(dataset.value);

      if (parsed.protocol !== "https:") {
        addIssue({ message: "Mirror URL must use HTTPS" });
        return NEVER;
      }

      return parsed.href;
    } catch {
      addIssue({ message: "Invalid mirror URL" });
      return NEVER;
    }
  }),
);

const outageConfigSchema = object({
  OUTAGE_STREET: nonEmptyTrimmedSchema,
  OUTAGE_HOUSE: nonEmptyTrimmedSchema,
  OUTAGE_REGION_ID: digitsSchema,
  OUTAGE_DSO_ID: digitsSchema,
  OUTAGE_MIRROR_URL: optional(string()),
});

export const hasCoreConfig = (env: BaseEnv): boolean => {
  return safeParse(coreEnvSchema, env).success;
};

export const hasTelegramConfig = (env: BaseEnv): boolean => {
  return safeParse(telegramEnvSchema, env).success;
};

export const hasWebhookConfig = (
  env: BaseEnv,
): env is BaseEnv & { TELEGRAM_WEBHOOK_SECRET: string } => {
  return safeParse(webhookEnvSchema, env).success;
};

export const readOutageConfig = (env: OutageEnv): OutageConfig | undefined => {
  const parsed = safeParse(outageConfigSchema, env);
  if (!parsed.success) {
    return undefined;
  }

  const config: OutageConfig = {
    street: parsed.output.OUTAGE_STREET,
    house: parsed.output.OUTAGE_HOUSE,
    regionId: parsed.output.OUTAGE_REGION_ID,
    dsoId: parsed.output.OUTAGE_DSO_ID,
  };

  if (parsed.output.OUTAGE_MIRROR_URL !== undefined) {
    const mirror = safeParse(httpsUrlSchema, parsed.output.OUTAGE_MIRROR_URL);

    if (mirror.success) {
      config.mirrorUrl = mirror.output;
    }
  }

  return config;
};

export const isScheduleAlertsAllowedByEnv = (raw: string | undefined): boolean => {
  const normalized = raw?.trim().toLowerCase() ?? "";

  return normalized !== "false" && normalized !== "0" && normalized !== "off";
};
