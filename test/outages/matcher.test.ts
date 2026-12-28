import { describe, expect, it } from "vitest";
import { toPayload } from "../../src/bot/format.ts";
import {
  annotateOutage,
  annotateRecovery,
  formatScheduleMessage,
} from "../../src/outages/messages.ts";
import type { DaySchedule } from "../../src/outages/schemas.ts";

const day27: DaySchedule = {
  dateKey: "2026-12-27",
  status: "ScheduleApplies",
  slots: [
    { start: 270, end: 630 },
    { start: 810, end: 1260 },
  ],
};

const tomorrow: DaySchedule = {
  dateKey: "2026-12-28",
  status: "ScheduleApplies",
  slots: [{ start: 270, end: 630 }],
};

const texts = (items: readonly { text: string }[]): string[] => {
  return items.map((item) => {
    return item.text;
  });
};

describe("outage and recovery annotations", () => {
  it("handles scheduled, early, late, off-schedule, emergency, and waiting", () => {
    const days: Record<string, DaySchedule> = { "2026-12-27": day27 };

    expect(texts(annotateOutage(days, Date.UTC(2026, 11, 27, 11, 32)))).toEqual([
      "За графіком: 13:30 → 21:00",
    ]);
    expect(texts(annotateOutage(days, Date.UTC(2026, 11, 27, 11, 12)))).toEqual([
      "Графік: 13:30 → 21:00 (раніше на 18 хв)",
    ]);
    expect(texts(annotateOutage(days, Date.UTC(2026, 11, 27, 11, 55)))).toEqual([
      "Графік: 13:30 → 21:00 (пізніше на 25 хв)",
    ]);
    expect(texts(annotateOutage(days, Date.UTC(2026, 11, 27, 9, 10)))).toEqual([
      "Поза графіком",
      "Наступне відключення: 13:30 → 21:00",
    ]);
    expect(texts(annotateOutage(days, Date.UTC(2026, 11, 27, 20, 15)))).toEqual(["Поза графіком"]);
    expect(
      texts(
        annotateOutage(
          { "2026-12-27": { dateKey: "2026-12-27", status: "EmergencyShutdowns", slots: [] } },
          Date.UTC(2026, 11, 27, 13, 0),
        ),
      ),
    ).toEqual(["🚨 Екстрені відключення"]);
    expect(
      texts(
        annotateOutage(
          { "2026-12-27": { dateKey: "2026-12-27", status: "WaitingForSchedule", slots: [] } },
          Date.UTC(2026, 11, 27, 13, 0),
        ),
      ),
    ).toEqual(["Графік ще не опубліковано"]);
    expect(annotateOutage({}, Date.UTC(2026, 11, 27, 13, 0))).toEqual([]);
  });

  it("handles tomorrow next slot and midnight wrap", () => {
    expect(
      texts(
        annotateOutage(
          { "2026-12-27": day27, "2026-12-28": tomorrow },
          Date.UTC(2026, 11, 27, 20, 15),
        ),
      ),
    ).toEqual(["Поза графіком", "Наступне відключення: завтра 04:30 → 10:30"]);
    expect(
      texts(
        annotateOutage(
          {
            "2026-12-27": { dateKey: "2026-12-27", status: "NoOutages", slots: [] },
            "2026-12-28": tomorrow,
          },
          Date.UTC(2026, 11, 27, 15, 0),
        ),
      ),
    ).toEqual(["Поза графіком", "Наступне відключення: завтра 04:30 → 10:30"]);
    expect(
      texts(
        annotateOutage(
          {
            "2026-12-27": { dateKey: "2026-12-27", status: "ScheduleApplies", slots: [] },
            "2026-12-28": {
              dateKey: "2026-12-28",
              status: "ScheduleApplies",
              slots: [{ start: 0, end: 180 }],
            },
          },
          Date.UTC(2026, 11, 27, 21, 50),
        ),
      ),
    ).toEqual(["Графік: 00:00 → 03:00 (раніше на 10 хв)"]);
  });

  it("compares recovery time and renders formatted /schedule cleanly", () => {
    const days: Record<string, DaySchedule> = { "2026-12-27": day27, "2026-12-28": tomorrow };

    expect(
      texts(annotateRecovery(days, Date.UTC(2026, 11, 27, 2, 30), Date.UTC(2026, 11, 27, 8, 35))),
    ).toEqual(["За графіком до 10:30 (вчасно)", "Наступне відключення: 13:30 → 21:00"]);
    expect(
      texts(annotateRecovery(days, Date.UTC(2026, 11, 27, 11, 30), Date.UTC(2026, 11, 27, 18, 45))),
    ).toEqual([
      "За графіком до 21:00 (раніше на 15 хв)",
      "Наступне відключення: завтра 04:30 → 10:30",
    ]);
    expect(
      texts(
        annotateRecovery(
          { "2026-12-27": day27 },
          Date.UTC(2026, 11, 27, 11, 30),
          Date.UTC(2026, 11, 27, 19, 12),
        ),
      ),
    ).toEqual(["За графіком до 21:00 (пізніше на 12 хв)"]);
    expect(
      texts(
        annotateRecovery(
          { "2026-12-27": { dateKey: "2026-12-27", status: "EmergencyShutdowns", slots: [] } },
          Date.UTC(2026, 11, 27, 11, 30),
          Date.UTC(2026, 11, 27, 14, 0),
        ),
      ),
    ).toEqual(["🚨 Були екстрені відключення"]);

    const now = Date.UTC(2026, 11, 27, 12, 0);
    const cache = {
      address: { groupKey: "7.1", streetId: 10, houseId: 101, resolvedAt: now },
      updatedOn: "2026-12-27T10:33:37+00:00",
      days: {
        "2026-12-27": day27,
        "2026-12-28": { dateKey: "2026-12-28", status: "WaitingForSchedule" as const, slots: [] },
      },
    };

    const todayPayload = toPayload(formatScheduleMessage(cache, now, 0));
    expect(todayPayload.text).toBe(
      "📅 Графік · 27.12 · черга 7.1\n04:30 → 10:30 · 6 год\n13:30 → 21:00 · 7 год 30 хв\nБез світла: 13 год 30 хв\nОновлено: 27.12 12:33",
    );
    expect(
      new Set(
        todayPayload.entities?.map((entity) => {
          return entity.type;
        }),
      ),
    ).toEqual(new Set(["bold", "code", "italic"]));

    expect(formatScheduleMessage(cache, now, 1).text).toBe(
      "📅 Графік · 28.12 · черга 7.1\nЩе не опубліковано.",
    );
    expect(formatScheduleMessage(cache, now, -1).text).toBe(
      "📅 Графік · 26.12 · черга 7.1\nДаних за цей день немає.",
    );
  });
});
