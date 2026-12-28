import { pathToFileURL } from "node:url";
import { Api, GrammyError } from "grammy";
import { BOT_COMMANDS, type BotCommandInfo } from "../src/bot/commands.ts";

const REQUEST_TIMEOUT_SECONDS = 8;

export const readBotToken = (env: NodeJS.ProcessEnv): string => {
  const token = env["TELEGRAM_BOT_TOKEN"]?.trim() ?? "";

  if (!token) {
    throw new Error("Missing TELEGRAM_BOT_TOKEN environment variable");
  }

  return token;
};

export const buildCommandsList = (
  commands: readonly BotCommandInfo[] = BOT_COMMANDS,
): BotCommandInfo[] => {
  return commands.map((entry) => {
    return { command: entry.command, description: entry.description };
  });
};

export const syncTelegramCommands = async (
  token: string,
  commands: readonly BotCommandInfo[] = BOT_COMMANDS,
  apiFactory: (botToken: string) => Pick<Api, "setMyCommands"> = (botToken) => {
    return new Api(botToken, { timeoutSeconds: REQUEST_TIMEOUT_SECONDS });
  },
): Promise<number> => {
  if (commands.length === 0) {
    throw new Error("Refusing to register an empty Telegram command list");
  }

  const api = apiFactory(token);

  try {
    await api.setMyCommands(buildCommandsList(commands));
    return commands.length;
  } catch (error: unknown) {
    if (error instanceof GrammyError) {
      throw new Error(
        `Telegram setMyCommands failed (HTTP ${error.error_code}): ${error.description}`,
      );
    }

    throw new Error("Telegram setMyCommands request failed");
  }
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
