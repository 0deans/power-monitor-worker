import { Api, GrammyError } from "grammy/web";
import type { TelegramConfig } from "../config/env.ts";
import type { FormattedEntity, MessagePayload } from "./format.ts";

const MIN_RETRY_SECONDS = 60;
const REQUEST_TIMEOUT_SECONDS = 8;

export type BotInfo = Awaited<ReturnType<Api["getMe"]>>;

export const createTelegramApi = (token: string): Api => {
  return new Api(token, { timeoutSeconds: REQUEST_TIMEOUT_SECONDS });
};

export const retryDelayFromError = (error: unknown): number => {
  if (error instanceof GrammyError) {
    const retryAfter = error.parameters.retry_after;

    if (typeof retryAfter === "number" && Number.isSafeInteger(retryAfter)) {
      return Math.max(MIN_RETRY_SECONDS, retryAfter) * 1000;
    }
  }

  return MIN_RETRY_SECONDS * 1000;
};

export const isMessageNotModifiedError = (error: unknown): boolean => {
  return (
    error instanceof GrammyError &&
    error.description.toLowerCase().includes("message is not modified")
  );
};

export interface SendAlertOptions {
  disableNotification?: boolean;
}

export const sendAlert = async (
  settings: TelegramConfig,
  payload: MessagePayload,
  sendOptions?: SendAlertOptions,
): Promise<number> => {
  const api = createTelegramApi(settings.TELEGRAM_BOT_TOKEN);
  const options: {
    entities?: FormattedEntity[];
    disable_notification?: boolean;
  } = {};

  if (payload.entities && payload.entities.length > 0) {
    options.entities = payload.entities;
  }

  if (sendOptions?.disableNotification) {
    options.disable_notification = true;
  }

  try {
    await api.sendMessage(settings.TELEGRAM_CHAT_ID, payload.text, options);
    return 0;
  } catch (error: unknown) {
    if (error instanceof GrammyError) {
      console.error("Telegram rejected notification", error.error_code);
    } else {
      console.error("Telegram request failed");
    }

    return retryDelayFromError(error);
  }
};

export const sendText = async (
  settings: TelegramConfig,
  payload: MessagePayload,
): Promise<boolean> => {
  const delay = await sendAlert(settings, payload);

  return delay === 0;
};
