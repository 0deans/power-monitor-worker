import { describe, expect, it } from "vitest";
import {
  diffDateKeys,
  formatDuration,
  localRange,
  localTime,
  shiftDateKey,
} from "../../src/shared/time.ts";

describe("Kyiv time helpers", () => {
  it("handles summer time, midnight rollover, and date key math", () => {
    expect(localTime(Date.UTC(2026, 6, 1))).toBe("01.07 03:00");
    expect(localTime(Date.UTC(2026, 11, 26, 22, 5))).toBe("27.12 00:05");
    expect(shiftDateKey("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDateKey("2026-03-29", 1)).toBe("2026-03-30");
    expect(diffDateKeys("2026-10-25", "2026-10-26")).toBe(1);
  });

  it("formats same-day, cross-day, and cross-year ranges compactly", () => {
    expect(localRange(Date.UTC(2026, 11, 27, 12, 10), Date.UTC(2026, 11, 27, 15, 6))).toBe(
      "27.12, 14:10 → 17:06",
    );
    expect(localRange(Date.UTC(2026, 11, 27, 20, 10), Date.UTC(2026, 11, 27, 23, 5))).toBe(
      "27.12 22:10 → 28.12 01:05",
    );
    expect(localRange(Date.UTC(2025, 11, 27, 12, 10), Date.UTC(2026, 11, 27, 15, 6))).toBe(
      "27.12 14:10 → 27.12 17:06",
    );
  });

  it("formats durations with compact Ukrainian units", () => {
    expect(formatDuration(0)).toBe("0 с");
    expect(formatDuration(45)).toBe("45 с");
    expect(formatDuration(310)).toBe("5 хв 10 с");
    expect(formatDuration(840)).toBe("14 хв");
    expect(formatDuration(7_205)).toBe("2 год");
    expect(formatDuration(10_560)).toBe("2 год 56 хв");
    expect(formatDuration(90_060)).toBe("1 д 1 год");
    expect(formatDuration(172_800)).toBe("2 д");
  });
});
