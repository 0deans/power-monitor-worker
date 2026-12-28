import { describe, expect, it } from "vitest";
import { isScheduleAlertsAllowedByEnv, readOutageConfig } from "../../src/config/env.ts";

describe("readOutageConfig", () => {
  it("requires all address and provider IDs", () => {
    expect(
      readOutageConfig({ OUTAGE_STREET: "вул. Тестова", OUTAGE_HOUSE: "12А" }),
    ).toBeUndefined();
    expect(
      readOutageConfig({
        OUTAGE_STREET: "вул. Тестова",
        OUTAGE_HOUSE: "12А",
        OUTAGE_REGION_ID: "abc",
        OUTAGE_DSO_ID: "100",
      }),
    ).toBeUndefined();
  });

  it("ignores non-HTTPS mirror URLs and accepts valid HTTPS URLs", () => {
    expect(
      readOutageConfig({
        OUTAGE_STREET: "вул. Тестова",
        OUTAGE_HOUSE: "12А",
        OUTAGE_REGION_ID: "1",
        OUTAGE_DSO_ID: "100",
        OUTAGE_MIRROR_URL: "http://mirror.example.test/schedule.json",
      })?.mirrorUrl,
    ).toBeUndefined();

    expect(
      readOutageConfig({
        OUTAGE_STREET: " вул. Тестова ",
        OUTAGE_HOUSE: " 12А ",
        OUTAGE_REGION_ID: "1",
        OUTAGE_DSO_ID: "100",
        OUTAGE_MIRROR_URL: "https://mirror.example.test/schedule.json",
      }),
    ).toEqual({
      street: "вул. Тестова",
      house: "12А",
      regionId: "1",
      dsoId: "100",
      mirrorUrl: "https://mirror.example.test/schedule.json",
    });
  });
});

describe("isScheduleAlertsAllowedByEnv", () => {
  it("allows alerts unless explicitly disabled", () => {
    expect(isScheduleAlertsAllowedByEnv(undefined)).toBe(true);
    expect(isScheduleAlertsAllowedByEnv("")).toBe(true);
    expect(isScheduleAlertsAllowedByEnv("true")).toBe(true);
    expect(isScheduleAlertsAllowedByEnv("false")).toBe(false);
    expect(isScheduleAlertsAllowedByEnv(" FALSE ")).toBe(false);
    expect(isScheduleAlertsAllowedByEnv("0")).toBe(false);
    expect(isScheduleAlertsAllowedByEnv("off")).toBe(false);
  });
});
