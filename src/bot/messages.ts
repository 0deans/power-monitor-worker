import type { FormattedString } from "@grammyjs/parse-mode";
import type { Snapshot } from "../monitor/state.ts";
import { formatDuration, localRange, localTime } from "../shared/time.ts";
import { BOT_COMMANDS } from "./commands.ts";
import { bold, code, fmt, italic, joinLines, joinSections, plain } from "./format.ts";

export interface HomeStatusView {
  snapshot: Snapshot | undefined;
  queueLength: number;
  scheduleAlertsEnabled?: boolean;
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

  const queueLine =
    view.queueLength > 0 ? fmt`У черзі: ${code(`${view.queueLength}/64`)}` : undefined;

  return joinLines([
    fmt`ℹ️ ${bold("Монітор світла")}`,
    plain(`Стан: ${stateText}`),
    fmt`Інтервал: ${code("60 с")} · поріг: ${code("3 хв")}`,
    fmt`Час: ${code(localTime(now))} (Київ)`,
    alertsLine,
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
