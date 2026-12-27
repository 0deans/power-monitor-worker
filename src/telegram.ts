export interface TelegramSettings {
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_CHAT_ID: string;
}

export interface SendMessageOptions {
  text: string;
  replyToMessageId?: number;
}

export const retryDelay = (result: unknown): number => {
  if (typeof result === "object" && result !== null && "parameters" in result) {
    const params = result.parameters;
    if (
      typeof params === "object" &&
      params !== null &&
      "retry_after" in params &&
      typeof params.retry_after === "number" &&
      Number.isSafeInteger(params.retry_after)
    ) {
      return Math.max(60, params.retry_after) * 1000;
    }
  }
  return 60000;
};

const postMessage = async (env: TelegramSettings, options: SendMessageOptions): Promise<number> => {
  const url = "https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage";
  const body =
    options.replyToMessageId === undefined
      ? { chat_id: env.TELEGRAM_CHAT_ID, text: options.text }
      : {
          chat_id: env.TELEGRAM_CHAT_ID,
          text: options.text,
          reply_parameters: { message_id: options.replyToMessageId },
        };
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const result: unknown = await response.json();
    if (
      response.ok &&
      typeof result === "object" &&
      result !== null &&
      "ok" in result &&
      result.ok === true
    ) {
      return 0;
    }
    console.error("Telegram rejected notification", response.status);
    return retryDelay(result);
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
