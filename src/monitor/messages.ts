import type { FormattedString } from "@grammyjs/parse-mode";
import { bold, code, fmt, joinLines } from "../bot/format.ts";
import { formatDuration, localTime } from "../shared/time.ts";
import type { TransitionEvent } from "./state.ts";

export const formatTransitionMessage = (
  event: TransitionEvent,
  notes: readonly FormattedString[] = [],
): FormattedString => {
  switch (event.kind) {
    case "online": {
      return joinLines([
        fmt`🟢 ${bold("Світло є")}`,
        fmt`Монітор запущено · ${code(localTime(event.at))}`,
      ]);
    }

    case "outage": {
      return joinLines([
        fmt`🔴 ${bold("Світла немає")}`,
        fmt`Останній сигнал: ${code(localTime(event.last))}`,
        ...notes,
      ]);
    }

    case "recovery": {
      const seconds = Math.floor((event.end - event.start) / 1000);

      return joinLines([
        fmt`🟢 ${bold("Світло з'явилося")}`,
        fmt`Не було: ${code(formatDuration(seconds))} · ${code(localTime(event.end))}`,
        ...notes,
      ]);
    }
  }
};
