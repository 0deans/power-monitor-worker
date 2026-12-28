import { describe, expect, it } from "vitest";
import type { OutageConfig } from "../../src/config/env.ts";
import { resolveAddress } from "../../src/outages/address.ts";
import { refreshOutageCache } from "../../src/outages/cache.ts";
import { parseMirrorSchedules, parseYasnoPlannedOutages } from "../../src/outages/parsers.ts";
import type { DaySchedule } from "../../src/outages/schemas.ts";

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

describe("outages client and cache", () => {
  it("matches street prefix and Cyrillic/Latin house lookalikes", async () => {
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
    const resolved = await resolveAddress({ ...sampleConfig, house: "12a" }, 1_000, fakeFetch);
    expect(resolved).toEqual({
      groupKey: "7.1",
      streetId: 10,
      houseId: 101,
      resolvedAt: 1_000,
    });
  });

  it("fails explicitly on missing or ambiguous address", async () => {
    const fakeFetch = makeMockFetch({
      "addresses/v2/streets": [
        { id: 10, value: "вул. Інша" },
        { id: 11, value: "пл. Інша" },
      ],
    });
    await expect(resolveAddress(sampleConfig, 1_000, fakeFetch)).rejects.toThrow(
      /Address entry not found or ambiguous/,
    );
  });

  it("parses and merges YASNO definite slots and mirror hourly slots", () => {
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
    expect(parsed?.updatedOn).toBe("2026-12-27T10:33:37+00:00");
    expect(parsed?.days[0]).toEqual({
      dateKey: "2026-12-27",
      status: "ScheduleApplies",
      slots: [{ start: 120, end: 360 }],
    });
    expect(parsed?.days[1]?.status).toBe("WaitingForSchedule");

    const epoch = Math.floor(Date.UTC(2026, 11, 26, 22, 0, 0) / 1000);
    const mirror = parseMirrorSchedules(
      {
        lastUpdated: "2026-12-27T10:00:00Z",
        fact: {
          data: {
            [String(epoch)]: {
              "GPV7.1": { "1": "yes", "2": "second", "3": "no", "4": "first" },
            },
          },
        },
      },
      "7.1",
    );
    expect(mirror?.days[0]).toEqual({
      dateKey: "2026-12-27",
      status: "ScheduleApplies",
      slots: [{ start: 90, end: 210 }],
    });
  });

  it("falls back to mirror and drops stale history on queue change", async () => {
    const now = Date.UTC(2026, 11, 27, 12, 0, 0);
    const epoch = Math.floor(Date.UTC(2026, 11, 26, 22, 0, 0) / 1000);
    const fallbackFetch: typeof fetch = async (
      input: string | URL | Request,
    ): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("planned-outages")) {
        return new Response("down", { status: 503 });
      }
      if (url.includes("mirror.example.test")) {
        return Response.json({
          lastUpdated: "2026-12-27T10:00:00Z",
          fact: { data: { [String(epoch)]: { "GPV7.1": { "1": "no" } } } },
        });
      }
      return new Response("Not Found", { status: 404 });
    };
    const cacheResult = await refreshOutageCache(
      sampleConfig,
      { address: { groupKey: "7.1", streetId: 10, houseId: 101, resolvedAt: now }, days: {} },
      now,
      fallbackFetch,
    );
    expect(cacheResult.source).toBe("mirror");
    expect(cacheResult.cache.days["2026-12-27"]?.slots).toEqual([{ start: 0, end: 60 }]);

    const reassignedFetch = makeMockFetch({
      "addresses/v2/streets": [{ id: 10, value: "вул. Тестова" }],
      "addresses/v2/houses": [{ id: 101, value: "12А" }],
      "addresses/v2/group": { group: 9, subgroup: 2 },
      "planned-outages": {
        "9.2": {
          today: { date: "2026-12-27T00:00:00+02:00", status: "NoOutages", slots: [] },
        },
      },
    });
    const refreshedResult = await refreshOutageCache(
      sampleConfig,
      {
        address: { groupKey: "7.1", streetId: 10, houseId: 101, resolvedAt: now - 7 * 3_600_000 },
        days: { "2026-12-26": day27 },
      },
      now,
      reassignedFetch,
    );
    expect(refreshedResult.source).toBe("yasno");
    expect(refreshedResult.cache.address?.groupKey).toBe("9.2");
    expect(refreshedResult.cache.days["2026-12-26"]).toBeUndefined();
    expect(refreshedResult.cache.days["2026-12-27"]?.status).toBe("NoOutages");
  });
});
