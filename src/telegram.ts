import type { InlineKeyboardMarkup } from "./outage.ts";

export interface TelegramSettings {
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_CHAT_ID: string;
}

export interface SendMessageOptions {
  text: string;
  replyToMessageId?: number;
  replyMarkup?: InlineKeyboardMarkup;
}

export interface EditMessageOptions {
  messageId: number;
  text: string;
  replyMarkup?: InlineKeyboardMarkup;
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null;
};

export const retryDelay = (result: unknown): number => {
  if (isRecord(result) && "parameters" in result) {
    const params = result["parameters"];
    if (
      isRecord(params) &&
      typeof params["retry_after"] === "number" &&
      Number.isSafeInteger(params["retry_after"])
    ) {
      return Math.max(60, params["retry_after"]) * 1000;
    }
  }
  return 60000;
};

const callTelegramApi = async (
  env: TelegramSettings,
  method: string,
  body: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; payload: unknown }> => {
  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const payload: unknown = await response.json();
  const ok = response.ok && isRecord(payload) && payload["ok"] === true;
  return { ok, status: response.status, payload };
};

const postMessage = async (env: TelegramSettings, options: SendMessageOptions): Promise<number> => {
  const body: Record<string, unknown> = {
    chat_id: env.TELEGRAM_CHAT_ID,
    text: options.text,
  };
  if (options.replyToMessageId !== undefined) {
    body["reply_parameters"] = { message_id: options.replyToMessageId };
  }
  if (options.replyMarkup !== undefined) {
    body["reply_markup"] = options.replyMarkup;
  }
  try {
    const result = await callTelegramApi(env, "sendMessage", body);
    if (result.ok) {
      return 0;
    }
    console.error("Telegram rejected notification", result.status);
    return retryDelay(result.payload);
  } catch {
    console.error("Telegram request failed");
    return 60000;
  }
};

export const notify = async (env: TelegramSettings, text: string): Promise<number> => {
  return await postMessage(env, { text });
};

export const reply = async (
  env: TelegramSettings,
  options: SendMessageOptions,
): Promise<boolean> => {
  const delay = await postMessage(env, options);
  return delay === 0;
};

export const editMessage = async (
  env: TelegramSettings,
  options: EditMessageOptions,
): Promise<boolean> => {
  const body: Record<string, unknown> = {
    chat_id: env.TELEGRAM_CHAT_ID,
    message_id: options.messageId,
    text: options.text,
  };
  if (options.replyMarkup !== undefined) {
    body["reply_markup"] = options.replyMarkup;
  }
  try {
    const result = await callTelegramApi(env, "editMessageText", body);
    if (result.ok) {
      return true;
    }
    if (
      isRecord(result.payload) &&
      typeof result.payload["description"] === "string" &&
      result.payload["description"].includes("message is not modified")
    ) {
      return true;
    }
    console.error("Telegram rejected message edit", result.status);
    return false;
  } catch {
    console.error("Telegram edit request failed");
    return false;
  }
};

export const answerCallback = async (
  env: TelegramSettings,
  callbackQueryId: string,
): Promise<void> => {
  try {
    const result = await callTelegramApi(env, "answerCallbackQuery", {
      callback_query_id: callbackQueryId,
    });
    if (!result.ok) {
      console.error("Telegram rejected callback answer", result.status);
    }
  } catch {
    console.error("Telegram callback answer failed");
  }
};
