import { describe, expect, it } from "vitest";
import {
  DEFAULT_POWER_QUIET_HOURS,
  DEFAULT_SCHEDULE_QUIET_HOURS,
  formatQuietWindow,
  isWithinQuietHours,
} from "../../src/config/quiet-hours.ts";

describe("quiet hours", () => {
  it("enables overnight schedule quiet hours by default and leaves power unrestricted", () => {
    expect(DEFAULT_SCHEDULE_QUIET_HOURS.enabled).toBe(true);
    expect(DEFAULT_POWER_QUIET_HOURS.enabled).toBe(false);
    expect(formatQuietWindow(DEFAULT_SCHEDULE_QUIET_HOURS)).toBe("22:00 → 06:00");

    // 21:59 Kyiv
    expect(isWithinQuietHours(Date.UTC(2026, 11, 28, 19, 59), DEFAULT_SCHEDULE_QUIET_HOURS)).toBe(
      false,
    );
    // 22:00 Kyiv
    expect(isWithinQuietHours(Date.UTC(2026, 11, 28, 20, 0), DEFAULT_SCHEDULE_QUIET_HOURS)).toBe(
      true,
    );
    // 00:15 Kyiv
    expect(isWithinQuietHours(Date.UTC(2026, 11, 28, 22, 15), DEFAULT_SCHEDULE_QUIET_HOURS)).toBe(
      true,
    );
    // 05:59 Kyiv
    expect(isWithinQuietHours(Date.UTC(2026, 11, 29, 3, 59), DEFAULT_SCHEDULE_QUIET_HOURS)).toBe(
      true,
    );
    // 06:00 Kyiv
    expect(isWithinQuietHours(Date.UTC(2026, 11, 29, 4, 0), DEFAULT_SCHEDULE_QUIET_HOURS)).toBe(
      false,
    );

    // Power quiet hours disabled by default even at 00:15 Kyiv
    expect(isWithinQuietHours(Date.UTC(2026, 11, 28, 22, 15), DEFAULT_POWER_QUIET_HOURS)).toBe(
      false,
    );
  });

  it("handles same-day windows, summer DST, and equal-endpoint disabled state", () => {
    const midday = { enabled: true, startMinutes: 13 * 60, endMinutes: 15 * 60 };
    // Summer +03:00: 10:00 UTC = 13:00 Kyiv, 12:00 UTC = 15:00 Kyiv
    expect(isWithinQuietHours(Date.UTC(2026, 6, 1, 9, 59), midday)).toBe(false);
    expect(isWithinQuietHours(Date.UTC(2026, 6, 1, 10, 0), midday)).toBe(true);
    expect(isWithinQuietHours(Date.UTC(2026, 6, 1, 12, 0), midday)).toBe(false);

    expect(
      isWithinQuietHours(Date.UTC(2026, 11, 28, 22, 15), {
        enabled: true,
        startMinutes: 600,
        endMinutes: 600,
      }),
    ).toBe(false);
  });
});
