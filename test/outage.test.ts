import assert from "node:assert/strict";
import test from "node:test";
import {
  annotateOutage,
  annotateRecovery,
  formatScheduleMessage,
  parseMirrorSchedules,
  parseYasnoPlannedOutages,
  readOutageConfig,
  refreshOutageCache,
  resolveAddress,
  scheduleKeyboard,
  type DaySchedule,
  type OutageConfig,
} from "../src/outage.ts";

const sampleConfig: OutageConfig = {
  street: "вул. Тестова",
  house: "12А",
  regionId: "1",
  dsoId: "100",
  mirrorUrl: "https://mirror.example.test/schedule.json",
};

const day27: DaySchedule = {
  dateKey: "2026-12-27",
  status: "ScheduleApplies",
  slots: [
    { start: 270, end: 630 },
    { start: 810, end: 1260 },
  ],
};

const makeMockFetch = (routes: Record<string, unknown>): typeof fetch => {
  return async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    for (const [pattern, payload] of Object.entries(routes)) {
      if (url.includes(pattern)) {
        return Response.json(payload);
      }
    }
    return new Response("Not Found", { status: 404 });
  };
};

await test("readOutageConfig requires all address/provider IDs and HTTPS mirror", () => {
  assert.equal(readOutageConfig({ OUTAGE_STREET: "вул. Тестова", OUTAGE_HOUSE: "12А" }), undefined);
  assert.equal(
    readOutageConfig({
      OUTAGE_STREET: "вул. Тестова",
      OUTAGE_HOUSE: "12А",
      OUTAGE_REGION_ID: "1",
      OUTAGE_DSO_ID: "100",
      OUTAGE_MIRROR_URL: "http://mirror.example.test/schedule.json",
    })?.mirrorUrl,
    undefined,
  );
  assert.deepEqual(
    readOutageConfig({
      OUTAGE_STREET: "вул. Тестова",
      OUTAGE_HOUSE: "12А",
      OUTAGE_REGION_ID: "1",
      OUTAGE_DSO_ID: "100",
      OUTAGE_MIRROR_URL: "https://mirror.example.test/schedule.json",
    }),
    sampleConfig,
  );
});

await test("resolveAddress matches street prefix and Cyrillic/Latin house lookalikes", async () => {
  const config: OutageConfig = { ...sampleConfig, house: "12a" };
  const fakeFetch = makeMockFetch({
    "addresses/v2/streets": [
      { id: 10, value: "вул. Тестова" },
      { id: 11, value: "пл. Тестова" },
    ],
    "addresses/v2/houses": [
      { id: 100, value: "12" },
      { id: 101, value: "12А" },
    ],
    "addresses/v2/group": { group: 7, subgroup: 1 },
  });
  const resolved = await resolveAddress(config, 1_000, fakeFetch);
  assert.deepEqual(resolved, {
    groupKey: "7.1",
    streetId: 10,
    houseId: 101,
    resolvedAt: 1_000,
  });
});

await test("resolveAddress fails explicitly on missing or ambiguous address", async () => {
  const fakeFetch = makeMockFetch({
    "addresses/v2/streets": [
      { id: 10, value: "вул. Інша" },
      { id: 11, value: "пл. Інша" },
    ],
  });
  await assert.rejects(async () => {
    await resolveAddress(sampleConfig, 1_000, fakeFetch);
  }, /Address entry not found or ambiguous/);
});

await test("parseYasnoPlannedOutages merges adjacent definite slots", () => {
  const parsed = parseYasnoPlannedOutages(
    {
      "7.1": {
        today: {
          date: "2026-12-27T00:00:00+02:00",
          status: "ScheduleApplies",
          slots: [
            { start: 0, end: 120, type: "NotPlanned" },
            { start: 120, end: 240, type: "Definite" },
            { start: 240, end: 360, type: "Definite" },
          ],
        },
        tomorrow: {
          date: "2026-12-28T00:00:00+02:00",
          status: "WaitingForSchedule",
          slots: [],
        },
        updatedOn: "2026-12-27T10:33:37+00:00",
      },
    },
    "7.1",
  );
  assert.ok(parsed);
  assert.equal(parsed.updatedOn, "2026-12-27T10:33:37+00:00");
  assert.deepEqual(parsed.days[0], {
    dateKey: "2026-12-27",
    status: "ScheduleApplies",
    slots: [{ start: 120, end: 360 }],
  });
  assert.equal(parsed.days[1]?.status, "WaitingForSchedule");
});

await test("parseMirrorSchedules converts Kyiv hourly slots into intervals", () => {
  const epoch = Math.floor(Date.UTC(2026, 11, 26, 22, 0, 0) / 1000);
  const parsed = parseMirrorSchedules(
    {
      lastUpdated: "2026-12-27T10:00:00Z",
      fact: {
        data: {
          [String(epoch)]: {
            "GPV7.1": {
              "1": "yes",
              "2": "second",
              "3": "no",
              "4": "first",
            },
          },
        },
      },
    },
    "7.1",
  );
  assert.ok(parsed);
  assert.deepEqual(parsed.days[0], {
    dateKey: "2026-12-27",
    status: "ScheduleApplies",
    slots: [{ start: 90, end: 210 }],
  });
});

await test("refreshOutageCache falls back to mirror and re-resolves when group changes", async () => {
  const now = Date.UTC(2026, 11, 27, 12, 0, 0);
  const epoch = Math.floor(Date.UTC(2026, 11, 26, 22, 0, 0) / 1000);
  const fallbackFetch: typeof fetch = async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("planned-outages")) {
      return new Response("down", { status: 503 });
    }
    if (url.includes("mirror.example.test")) {
      return Response.json({
        lastUpdated: "2026-12-27T10:00:00Z",
        fact: {
          data: {
            [String(epoch)]: { "GPV7.1": { "1": "no" } },
          },
        },
      });
    }
    return new Response("Not Found", { status: 404 });
  };
  const cache = await refreshOutageCache(
    sampleConfig,
    {
      address: { groupKey: "7.1", streetId: 10, houseId: 101, resolvedAt: now },
      days: {},
    },
    now,
    fallbackFetch,
  );
  assert.deepEqual(cache.days["2026-12-27"]?.slots, [{ start: 0, end: 60 }]);

  const reassignedFetch = makeMockFetch({
    "addresses/v2/streets": [{ id: 10, value: "вул. Тестова" }],
    "addresses/v2/houses": [{ id: 101, value: "12А" }],
    "addresses/v2/group": { group: 9, subgroup: 2 },
    "planned-outages": {
      "9.2": {
        today: {
          date: "2026-12-27T00:00:00+02:00",
          status: "NoOutages",
          slots: [],
        },
      },
    },
  });
  const refreshed = await refreshOutageCache(
    sampleConfig,
    {
      address: { groupKey: "7.1", streetId: 10, houseId: 101, resolvedAt: now - 7 * 3_600_000 },
      days: { "2026-12-26": day27 },
    },
    now,
    reassignedFetch,
  );
  assert.equal(refreshed.address?.groupKey, "9.2");
  assert.equal(refreshed.days["2026-12-26"], undefined);
  assert.equal(refreshed.days["2026-12-27"]?.status, "NoOutages");
});

await test("annotateOutage handles scheduled, early, late, off-schedule, emergency, and waiting", () => {
  const days: Record<string, DaySchedule> = { "2026-12-27": day27 };
  assert.deepEqual(annotateOutage(days, Date.UTC(2026, 11, 27, 11, 32)), [
    "За графіком: 13:30 → 21:00",
  ]);
  assert.deepEqual(annotateOutage(days, Date.UTC(2026, 11, 27, 11, 12)), [
    "Графік: 13:30 → 21:00 (раніше на 18 хв)",
  ]);
  assert.deepEqual(annotateOutage(days, Date.UTC(2026, 11, 27, 11, 55)), [
    "Графік: 13:30 → 21:00 (пізніше на 25 хв)",
  ]);
  assert.deepEqual(annotateOutage(days, Date.UTC(2026, 11, 27, 9, 10)), [
    "Поза графіком",
    "Наступне відключення: 13:30 → 21:00",
  ]);
  assert.deepEqual(annotateOutage(days, Date.UTC(2026, 11, 27, 20, 15)), ["Поза графіком"]);
  assert.deepEqual(
    annotateOutage(
      { "2026-12-27": { dateKey: "2026-12-27", status: "EmergencyShutdowns", slots: [] } },
      Date.UTC(2026, 11, 27, 13, 0),
    ),
    ["⚠️ Екстрені відключення"],
  );
  assert.deepEqual(
    annotateOutage(
      { "2026-12-27": { dateKey: "2026-12-27", status: "WaitingForSchedule", slots: [] } },
      Date.UTC(2026, 11, 27, 13, 0),
    ),
    ["Графік ще не опубліковано"],
  );
  assert.deepEqual(annotateOutage({}, Date.UTC(2026, 11, 27, 13, 0)), []);
});

await test("annotateOutage shows tomorrow's first slot when no more outages remain today", () => {
  const tomorrow: DaySchedule = {
    dateKey: "2026-12-28",
    status: "ScheduleApplies",
    slots: [{ start: 270, end: 630 }],
  };
  assert.deepEqual(
    annotateOutage({ "2026-12-27": day27, "2026-12-28": tomorrow }, Date.UTC(2026, 11, 27, 20, 15)),
    ["Поза графіком", "Наступне відключення: завтра 04:30 → 10:30"],
  );
  assert.deepEqual(
    annotateOutage(
      {
        "2026-12-27": { dateKey: "2026-12-27", status: "NoOutages", slots: [] },
        "2026-12-28": tomorrow,
      },
      Date.UTC(2026, 11, 27, 15, 0),
    ),
    ["Поза графіком", "Наступне відключення: завтра 04:30 → 10:30"],
  );
  assert.deepEqual(
    annotateOutage(
      {
        "2026-12-27": day27,
        "2026-12-28": { dateKey: "2026-12-28", status: "WaitingForSchedule", slots: [] },
      },
      Date.UTC(2026, 11, 27, 20, 15),
    ),
    ["Поза графіком"],
  );
});

await test("annotateOutage matches midnight wrap slot on next day", () => {
  const days: Record<string, DaySchedule> = {
    "2026-12-27": { dateKey: "2026-12-27", status: "ScheduleApplies", slots: [] },
    "2026-12-28": {
      dateKey: "2026-12-28",
      status: "ScheduleApplies",
      slots: [{ start: 0, end: 180 }],
    },
  };
  assert.deepEqual(annotateOutage(days, Date.UTC(2026, 11, 27, 21, 50)), [
    "Графік: 00:00 → 03:00 (раніше на 10 хв)",
  ]);
});

await test("annotateRecovery compares actual restoration time and shows next outage", () => {
  const tomorrow: DaySchedule = {
    dateKey: "2026-12-28",
    status: "ScheduleApplies",
    slots: [{ start: 270, end: 630 }],
  };
  const days: Record<string, DaySchedule> = { "2026-12-27": day27, "2026-12-28": tomorrow };
  assert.deepEqual(
    annotateRecovery(days, Date.UTC(2026, 11, 27, 2, 30), Date.UTC(2026, 11, 27, 8, 35)),
    ["За графіком до: 10:30 (вчасно)", "Наступне відключення: 13:30 → 21:00"],
  );
  assert.deepEqual(
    annotateRecovery(days, Date.UTC(2026, 11, 27, 11, 30), Date.UTC(2026, 11, 27, 19, 2)),
    ["За графіком до: 21:00 (вчасно)", "Наступне відключення: завтра 04:30 → 10:30"],
  );
  assert.deepEqual(
    annotateRecovery(days, Date.UTC(2026, 11, 27, 11, 30), Date.UTC(2026, 11, 27, 18, 45)),
    ["За графіком до: 21:00 (раніше на 15 хв)", "Наступне відключення: завтра 04:30 → 10:30"],
  );
  assert.deepEqual(
    annotateRecovery(
      { "2026-12-27": day27 },
      Date.UTC(2026, 11, 27, 11, 30),
      Date.UTC(2026, 11, 27, 19, 12),
    ),
    ["За графіком до: 21:00 (пізніше на 12 хв)"],
  );
  assert.deepEqual(
    annotateRecovery(
      {
        "2026-12-27": { dateKey: "2026-12-27", status: "NoOutages", slots: [] },
        "2026-12-28": tomorrow,
      },
      Date.UTC(2026, 11, 27, 14, 0),
      Date.UTC(2026, 11, 27, 15, 0),
    ),
    ["Наступне відключення: завтра 04:30 → 10:30"],
  );
  assert.deepEqual(
    annotateRecovery(
      {
        "2026-12-27": { dateKey: "2026-12-27", status: "EmergencyShutdowns", slots: [] },
        "2026-12-28": tomorrow,
      },
      Date.UTC(2026, 11, 27, 11, 30),
      Date.UTC(2026, 11, 27, 14, 0),
    ),
    ["⚠️ Були екстрені відключення"],
  );
});

await test("formatScheduleMessage and scheduleKeyboard render all day states cleanly", () => {
  const now = Date.UTC(2026, 11, 27, 12, 0);
  const cache = {
    address: { groupKey: "7.1", streetId: 10, houseId: 101, resolvedAt: now },
    updatedOn: "2026-12-27T10:33:37+00:00",
    days: {
      "2026-12-27": day27,
      "2026-12-28": { dateKey: "2026-12-28", status: "WaitingForSchedule" as const, slots: [] },
    },
  };
  assert.equal(
    formatScheduleMessage(cache, now, 0),
    "📅 Графік (7.1) · 27.12\n04:30 → 10:30 (6 год)\n13:30 → 21:00 (7 год 30 хв)\nБез світла: 13 год 30 хв\nОновлено: 27.12 12:33",
  );
  assert.equal(
    formatScheduleMessage(cache, now, 1),
    "📅 Графік (7.1) · 28.12\nЩе не опубліковано.",
  );
  assert.equal(
    formatScheduleMessage(cache, now, -1),
    "📅 Графік (7.1) · 26.12\nДаних за цей день немає.",
  );
  assert.equal(scheduleKeyboard(0).inline_keyboard[0]?.[1]?.text, "· Сьогодні ·");
  assert.equal(scheduleKeyboard(1).inline_keyboard[0]?.[2]?.callback_data, "schedule:1");
});
