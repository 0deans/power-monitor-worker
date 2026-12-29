import type { FormattedString } from "@grammyjs/parse-mode";
import {
  formatQuietWindow,
  type QuietHoursConfig,
  type QuietScope,
} from "../config/quiet-hours.ts";
import type { Snapshot } from "../monitor/state.ts";
import { formatDuration, localRange, localTime } from "../shared/time.ts";
import { BOT_COMMANDS } from "./commands.ts";
import { bold, code, fmt, italic, joinLines, joinSections, plain } from "./format.ts";

export interface HomeStatusView {
  snapshot: Snapshot | undefined;
  queueLength: number;
  scheduleAlertsEnabled?: boolean;
  scheduleQuietHours?: QuietHoursConfig;
  powerQuietHours?: QuietHoursConfig;
}

const commandListBlock = (): FormattedString => {
  const lines = BOT_COMMANDS.map((entry) => {
    return plain(`/${entry.command} — ${entry.description}`);
  });

  return joinLines(lines);
};

export const welcomeMessage = (): FormattedString => {
  return joinSections([
    joinLines([
      fmt`👋 ${bold("Привіт! Я стежу за світлом удома.")}`,
      plain("Повідомляю, коли світло зникає та з'являється знову."),
    ]),
    commandListBlock(),
  ]);
};

export const formatHelpMessage = (): FormattedString => {
  return joinLines([bold("Команди:"), commandListBlock()]);
};

const elapsedSeconds = (fromMs: number, nowMs: number): number => {
  return Math.max(0, Math.floor((nowMs - fromMs) / 1000));
};

const formatQueueLine = (queueLength: number): FormattedString | undefined => {
  if (queueLength <= 0) {
    return undefined;
  }

  return fmt`У черзі сповіщень: ${code(String(queueLength))}`;
};

export const formatStatusMessage = (view: HomeStatusView, now: number): FormattedString => {
  const snapshot = view.snapshot;
  if (!snapshot) {
    return plain("⏳ Очікую перший сигнал від датчика.");
  }

  const age = code(formatDuration(elapsedSeconds(snapshot.last, now)));
  const timestamp = code(localTime(snapshot.last));
  const queueLine = formatQueueLine(view.queueLength);

  if (snapshot.offline) {
    return joinLines([fmt`🔴 ${bold("Світла немає")}`, fmt`Вже: ${age} (${timestamp})`, queueLine]);
  }

  return joinLines([
    fmt`🟢 ${bold("Світло є")}`,
    fmt`Сигнал: ${age} тому (${timestamp})`,
    queueLine,
  ]);
};

export const formatUptimeMessage = (view: HomeStatusView, now: number): FormattedString => {
  const snapshot = view.snapshot;
  if (!snapshot) {
    return plain("⏳ Даних ще немає.");
  }

  const since = snapshot.since ?? snapshot.last;
  const duration = code(formatDuration(elapsedSeconds(since, now)));
  const label = snapshot.offline ? fmt`🔴 ${bold("Світла немає")}` : fmt`🟢 ${bold("Світло є")}`;

  return joinLines([fmt`${label} · ${duration}`, fmt`З: ${code(localTime(since))}`]);
};

export const formatLastMessage = (view: HomeStatusView): FormattedString => {
  const snapshot = view.snapshot;
  if (!snapshot) {
    return plain("⏳ Даних ще немає.");
  }

  if (snapshot.lastOutage) {
    const { start, end } = snapshot.lastOutage;
    const gap = code(formatDuration(elapsedSeconds(start, end)));

    return joinLines([bold("Останнє відключення"), fmt`${code(localRange(start, end))} (${gap})`]);
  }

  return joinLines([
    plain("Відключень ще не було."),
    fmt`Останній сигнал: ${code(localTime(snapshot.last))}`,
  ]);
};

const formatQuietSummaryValue = (config: QuietHoursConfig): FormattedString => {
  return config.enabled ? code(formatQuietWindow(config)) : bold("вимкнено");
};

export const formatInfoMessage = (view: HomeStatusView, now: number): FormattedString => {
  const snapshot = view.snapshot;
  let stateText = "⏳ очікування";

  if (snapshot) {
    stateText = snapshot.offline ? "🔴 світла немає" : "🟢 світло є";
  }

  const alertsLine =
    view.scheduleAlertsEnabled !== undefined
      ? fmt`Зміни графіків: ${bold(view.scheduleAlertsEnabled ? "увімкнено" : "вимкнено")}`
      : undefined;

  const scheduleQuietLine = view.scheduleQuietHours
    ? fmt`Тиха ніч (графіки): ${formatQuietSummaryValue(view.scheduleQuietHours)}`
    : undefined;

  const powerQuietLine = view.powerQuietHours
    ? fmt`Тиха ніч (світло): ${formatQuietSummaryValue(view.powerQuietHours)}`
    : undefined;

  const queueLine =
    view.queueLength > 0 ? fmt`У черзі: ${code(`${view.queueLength}/64`)}` : undefined;

  return joinLines([
    fmt`ℹ️ ${bold("Монітор світла")}`,
    plain(`Стан: ${stateText}`),
    fmt`Інтервал: ${code("60 с")} · поріг: ${code("3 хв")}`,
    fmt`Час: ${code(localTime(now))} (Київ)`,
    alertsLine,
    scheduleQuietLine,
    powerQuietLine,
    queueLine,
  ]);
};

export const formatAlertsStatusMessage = (
  enabled: boolean,
  configured: boolean,
  disabledByEnv: boolean,
): FormattedString => {
  if (!configured) {
    return plain("ℹ️ Адресу для графіка ще не налаштовано.");
  }

  if (disabledByEnv) {
    return joinLines([
      fmt`🔕 ${bold("Сповіщення про зміни графіків:")} вимкнено`,
      fmt`Вимкнено в налаштуваннях сервера (${code("SCHEDULE_ALERTS_ENABLED")}).`,
    ]);
  }

  if (enabled) {
    return joinLines([
      fmt`🔔 ${bold("Сповіщення про зміни графіків:")} увімкнено`,
      italic("Перевіряю кожні 15 хв і пишу, коли графік з'являється або змінюється."),
    ]);
  }

  return joinLines([
    fmt`🔕 ${bold("Сповіщення про зміни графіків:")} вимкнено`,
    italic("Команда /schedule працює як завжди."),
  ]);
};

export const formatQuietOverviewMessage = (
  schedule: QuietHoursConfig,
  power: QuietHoursConfig,
): FormattedString => {
  return joinLines([
    fmt`🌙 ${bold("Режим тиші")}`,
    fmt`Графіки: ${formatQuietSummaryValue(schedule)} ${italic("(відкладаються)")}`,
    fmt`Світло: ${formatQuietSummaryValue(power)} ${italic("(без звуку)")}`,
    italic("Кожен режим налаштовується окремо."),
  ]);
};

export const formatQuietScopeMessage = (
  scope: QuietScope,
  config: QuietHoursConfig,
): FormattedString => {
  const window = code(formatQuietWindow(config));
  const title = scope === "schedule" ? "Тиха ніч · графіки" : "Тиха ніч · світло";
  const behavior =
    scope === "schedule"
      ? "Зміни графіків у цей час відкладаються до ранку."
      : "Сповіщення про світло у цей час надходять без звуку.";
  const example = scope === "schedule" ? "/quiet schedule 23:00-07:00" : "/quiet power 23:00-07:00";

  if (config.enabled) {
    return joinLines([
      fmt`🌙 ${bold(title)}: ${window}`,
      italic(behavior),
      fmt`Свій інтервал: ${code(example)}`,
    ]);
  }

  return joinLines([
    fmt`🔔 ${bold(title)}: вимкнено`,
    fmt`Останній інтервал: ${window}`,
    fmt`Свій інтервал: ${code(example)}`,
  ]);
};

export const formatQuietHoursInvalidMessage = (): FormattedString => {
  return joinLines([
    fmt`ℹ️ ${bold("Невірний формат команди.")}`,
    fmt`Приклад: ${code("/quiet schedule 22:00-06:00")} або ${code("/quiet power 23:00-07:00")}`,
    fmt`Увімк/вимк: ${code("/quiet schedule off")} · ${code("/quiet power on")}`,
  ]);
};
