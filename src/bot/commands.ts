export type BotCommand =
  | "start"
  | "status"
  | "uptime"
  | "last"
  | "schedule"
  | "alerts"
  | "quiet"
  | "info"
  | "help";

export interface BotCommandInfo {
  command: BotCommand;
  description: string;
}

export const BOT_COMMANDS: readonly BotCommandInfo[] = [
  { command: "status", description: "Чи є зараз світло" },
  { command: "schedule", description: "Графік відключень" },
  { command: "alerts", description: "Сповіщення про зміни графіків" },
  { command: "quiet", description: "Тиха ніч (без нічних сповіщень)" },
  { command: "uptime", description: "Скільки триває поточний стан" },
  { command: "last", description: "Останнє відключення" },
  { command: "info", description: "Налаштування бота" },
  { command: "help", description: "Список команд" },
  { command: "start", description: "Про бота" },
] as const;
