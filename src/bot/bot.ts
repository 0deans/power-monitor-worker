import { Bot, type Context, type InlineKeyboard } from "grammy/web";
import type { ScheduleOffset } from "../outages/schemas.ts";
import { parseAlertsToggleArg, parseCallbackOffset, parseScheduleOffsetArg } from "./args.ts";
import { toPayload, type FormattedEntity, type MessagePayload } from "./format.ts";
import { alertsKeyboard, scheduleKeyboard } from "./keyboards.ts";
import {
  formatHelpMessage,
  formatInfoMessage,
  formatLastMessage,
  formatStatusMessage,
  formatUptimeMessage,
  welcomeMessage,
  type HomeStatusView,
} from "./messages.ts";
import { isMessageNotModifiedError, type BotInfo } from "./sender.ts";

export interface ScheduleView {
  message: MessagePayload;
  offset: ScheduleOffset;
}

export interface AlertsView {
  message: MessagePayload;
  toggleEnabled?: boolean;
}

export interface HomeBotActions {
  status(): Promise<HomeStatusView>;
  getSchedule(offset: ScheduleOffset): Promise<ScheduleView | undefined>;
  getAlertsStatus(): Promise<AlertsView>;
  setScheduleAlerts(enabled: boolean): Promise<AlertsView>;
}

export interface CreateBotOptions {
  token: string;
  allowedChatId: string;
  botInfo: BotInfo;
  home: HomeBotActions;
}

interface ReplyOptions {
  entities?: FormattedEntity[];
  reply_parameters?: { message_id: number };
  reply_markup?: InlineKeyboard;
}

interface EditOptions {
  entities?: FormattedEntity[];
  reply_markup?: InlineKeyboard;
}

const replyToMessage = async (
  ctx: Context,
  message: MessagePayload,
  keyboard?: InlineKeyboard,
): Promise<void> => {
  const options: ReplyOptions = {};
  const messageId = ctx.msg?.message_id;

  if (message.entities && message.entities.length > 0) {
    options.entities = message.entities;
  }

  if (messageId !== undefined) {
    options.reply_parameters = { message_id: messageId };
  }

  if (keyboard !== undefined) {
    options.reply_markup = keyboard;
  }

  await ctx.reply(message.text, options);
};

const editPanel = async (
  ctx: Context,
  message: MessagePayload,
  keyboard: InlineKeyboard | undefined,
  errorLabel: string,
): Promise<void> => {
  const options: EditOptions = {};

  if (message.entities && message.entities.length > 0) {
    options.entities = message.entities;
  }

  if (keyboard !== undefined) {
    options.reply_markup = keyboard;
  }

  try {
    await ctx.editMessageText(message.text, options);
  } catch (error: unknown) {
    if (!isMessageNotModifiedError(error)) {
      console.error(errorLabel);
    }
  }
};

export const createBot = ({ token, allowedChatId, botInfo, home }: CreateBotOptions): Bot => {
  const bot = new Bot(token, {
    botInfo,
    client: { timeoutSeconds: 8 },
  });

  bot.use(async (ctx, next) => {
    const chatId = ctx.chat?.id;
    if (chatId === undefined || String(chatId) !== allowedChatId) {
      return;
    }

    await next();
  });

  bot.command("start", async (ctx) => {
    await replyToMessage(ctx, toPayload(welcomeMessage()));
  });

  bot.command("help", async (ctx) => {
    await replyToMessage(ctx, toPayload(formatHelpMessage()));
  });

  bot.command("status", async (ctx) => {
    const view = await home.status();
    await replyToMessage(ctx, toPayload(formatStatusMessage(view, Date.now())));
  });

  bot.command("uptime", async (ctx) => {
    const view = await home.status();
    await replyToMessage(ctx, toPayload(formatUptimeMessage(view, Date.now())));
  });

  bot.command("last", async (ctx) => {
    const view = await home.status();
    await replyToMessage(ctx, toPayload(formatLastMessage(view)));
  });

  bot.command("info", async (ctx) => {
    const view = await home.status();
    await replyToMessage(ctx, toPayload(formatInfoMessage(view, Date.now())));
  });

  bot.command("schedule", async (ctx) => {
    const offset = parseScheduleOffsetArg(ctx.match);
    const schedule = await home.getSchedule(offset);

    if (!schedule) {
      await replyToMessage(ctx, { text: "ℹ️ Адресу для графіка ще не налаштовано." });
      return;
    }

    await replyToMessage(ctx, schedule.message, scheduleKeyboard(schedule.offset));
  });

  bot.command("alerts", async (ctx) => {
    const toggle = parseAlertsToggleArg(ctx.match);
    const response =
      toggle === undefined ? await home.getAlertsStatus() : await home.setScheduleAlerts(toggle);
    const keyboard =
      response.toggleEnabled !== undefined ? alertsKeyboard(response.toggleEnabled) : undefined;

    await replyToMessage(ctx, response.message, keyboard);
  });

  bot.callbackQuery(/^schedule:(-1|0|1)$/, async (ctx) => {
    await ctx.answerCallbackQuery();

    const offset = parseCallbackOffset(ctx.match[1]);
    if (offset === undefined) {
      return;
    }

    const schedule = await home.getSchedule(offset);
    if (!schedule) {
      return;
    }

    await editPanel(
      ctx,
      schedule.message,
      scheduleKeyboard(schedule.offset),
      "Failed to update schedule message",
    );
  });

  bot.callbackQuery(/^alerts:(on|off)$/, async (ctx) => {
    await ctx.answerCallbackQuery();

    const updated = await home.setScheduleAlerts(ctx.match[1] === "on");
    const keyboard =
      updated.toggleEnabled !== undefined ? alertsKeyboard(updated.toggleEnabled) : undefined;

    await editPanel(ctx, updated.message, keyboard, "Failed to update alerts message");
  });

  bot.on("my_chat_member", async (ctx) => {
    const update = ctx.myChatMember;
    const oldStatus = update.old_chat_member.status;
    const newStatus = update.new_chat_member.status;
    const isTargetBot = update.new_chat_member.user.is_bot;
    const wasOutside = oldStatus === "left" || oldStatus === "kicked";
    const isInside = newStatus === "member" || newStatus === "administrator";

    if (isTargetBot && wasOutside && isInside) {
      const welcome = toPayload(welcomeMessage());
      const options = welcome.entities ? { entities: welcome.entities } : undefined;
      await ctx.reply(welcome.text, options);
    }
  });

  bot.catch(() => {
    console.error("Failed to process Telegram update");
  });

  return bot;
};
