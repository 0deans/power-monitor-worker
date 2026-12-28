import { pathToFileURL } from "node:url";
import { BOT_COMMANDS, type BotCommandInfo } from "../src/commands.ts";

const REQUEST_TIMEOUT_MS = 8000;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null;
};

export const readBotToken = (env: NodeJS.ProcessEnv): string => {
  const token = env["TELEGRAM_BOT_TOKEN"]?.trim() ?? "";
  if (!token) {
    throw new Error("Missing TELEGRAM_BOT_TOKEN environment variable");
  }
  return token;
};

export const buildCommandsPayload = (
  commands: readonly BotCommandInfo[] = BOT_COMMANDS,
): { commands: BotCommandInfo[] } => {
  return {
    commands: commands.map((entry) => {
      return { command: entry.command, description: entry.description };
    }),
  };
};

export const syncTelegramCommands = async (
  token: string,
  commands: readonly BotCommandInfo[] = BOT_COMMANDS,
  fetchImpl: typeof fetch = fetch,
): Promise<number> => {
  if (commands.length === 0) {
    throw new Error("Refusing to register an empty Telegram command list");
  }
  const url = `https://api.telegram.org/bot${token}/setMyCommands`;
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(buildCommandsPayload(commands)),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`Telegram setMyCommands returned invalid JSON (HTTP ${response.status})`);
  }
  const ok = response.ok && isRecord(payload) && payload["ok"] === true;
  if (!ok) {
    const description =
      isRecord(payload) && typeof payload["description"] === "string"
        ? payload["description"]
        : "unknown error";
    throw new Error(`Telegram setMyCommands failed (HTTP ${response.status}): ${description}`);
  }
  return commands.length;
};

const run = async (): Promise<void> => {
  const token = readBotToken(process.env);
  const count = await syncTelegramCommands(token);
  console.log(`Synced ${count} Telegram bot commands.`);
};

const entryPath = process.argv[1];
const isMain = entryPath !== undefined && pathToFileURL(entryPath).href === import.meta.url;
if (isMain) {
  try {
    await run();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to sync Telegram commands";
    console.error(message);
    process.exitCode = 1;
  }
}
