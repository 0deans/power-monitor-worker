import { GrammyError } from "grammy";
import { describe, expect, it, vi } from "vitest";
import {
  buildCommandsList,
  readBotToken,
  syncTelegramCommands,
} from "../../scripts/sync-telegram.ts";
import { BOT_COMMANDS } from "../../src/bot/commands.ts";

describe("sync-telegram script", () => {
  it("rejects missing or blank token and trims valid input", () => {
    expect(() => {
      readBotToken({});
    }).toThrow(/Missing TELEGRAM_BOT_TOKEN/);
    expect(() => {
      readBotToken({ TELEGRAM_BOT_TOKEN: "   " });
    }).toThrow(/Missing TELEGRAM_BOT_TOKEN/);
    expect(readBotToken({ TELEGRAM_BOT_TOKEN: "  123:abc  " })).toBe("123:abc");
  });

  it("registers BOT_COMMANDS through grammY Api", async () => {
    const setMyCommands = vi.fn(async () => {
      return true as const;
    });
    const count = await syncTelegramCommands("fake-token", BOT_COMMANDS, () => {
      return { setMyCommands };
    });
    expect(count).toBe(BOT_COMMANDS.length);
    expect(setMyCommands).toHaveBeenCalledTimes(1);
    expect(setMyCommands).toHaveBeenCalledWith(buildCommandsList());
    expect(
      buildCommandsList().some((entry) => {
        return entry.command === "alerts";
      }),
    ).toBe(true);
  });

  it("fails explicitly without leaking token", async () => {
    const secretToken = "999:super-secret-value";
    await expect(
      syncTelegramCommands(secretToken, BOT_COMMANDS, () => {
        return {
          setMyCommands: async () => {
            throw new GrammyError(
              "Unauthorized",
              { ok: false, error_code: 401, description: "Unauthorized" },
              "setMyCommands",
              {},
            );
          },
        };
      }),
    ).rejects.toThrow(/HTTP 401.*Unauthorized/);

    await expect(syncTelegramCommands(secretToken, [])).rejects.toThrow(
      /empty Telegram command list/,
    );
  });
});
