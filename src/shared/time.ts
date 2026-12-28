import { TZDateMini } from "@date-fns/tz";
import { addDays, differenceInCalendarDays, format } from "date-fns";

const KYIV_TIMEZONE = "Europe/Kyiv";

export interface KyivClock {
  dateKey: string;
  minuteOfDay: number;
}

const parseDateKeyUtcNoon = (dateKey: string): Date => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) {
    throw new Error("Invalid date key");
  }

  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0));
};

const toKyivDate = (timeMs: number) => {
  return new TZDateMini(timeMs, KYIV_TIMEZONE);
};

export const readKyivClock = (timeMs: number): KyivClock => {
  const date = toKyivDate(timeMs);

  return {
    dateKey: format(date, "yyyy-MM-dd"),
    minuteOfDay: date.getHours() * 60 + date.getMinutes(),
  };
};

export const kyivDateKey = (timeMs: number): string => {
  return format(toKyivDate(timeMs), "yyyy-MM-dd");
};

export const shiftDateKey = (dateKey: string, deltaDays: number): string => {
  return addDays(parseDateKeyUtcNoon(dateKey), deltaDays).toISOString().slice(0, 10);
};

export const diffDateKeys = (fromKey: string, toKey: string): number => {
  return differenceInCalendarDays(parseDateKeyUtcNoon(toKey), parseDateKeyUtcNoon(fromKey));
};

export const formatDateKeyShort = (dateKey: string): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) {
    return dateKey;
  }

  return `${match[3]}.${match[2]}`;
};

export const formatSlotMinutes = (minutes: number): string => {
  const clamped = Math.max(0, Math.min(1440, Math.round(minutes)));
  const hours = String(Math.floor(clamped / 60)).padStart(2, "0");
  const mins = String(clamped % 60).padStart(2, "0");

  return `${hours}:${mins}`;
};

export const localTime = (timeMs: number): string => {
  return format(toKyivDate(timeMs), "dd.MM HH:mm");
};

export const localRange = (startMs: number, endMs: number): string => {
  const start = toKyivDate(startMs);
  const end = toKyivDate(endMs);

  if (format(start, "yyyy-MM-dd") === format(end, "yyyy-MM-dd")) {
    return `${format(start, "dd.MM, HH:mm")} → ${format(end, "HH:mm")}`;
  }

  return `${format(start, "dd.MM HH:mm")} → ${format(end, "dd.MM HH:mm")}`;
};

export const formatDuration = (totalSeconds: number): string => {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(safeSeconds / 86_400);
  const hours = Math.floor((safeSeconds % 86_400) / 3_600);
  const minutes = Math.floor((safeSeconds % 3_600) / 60);
  const seconds = safeSeconds % 60;

  if (days > 0) {
    return hours > 0 ? `${days} д ${hours} год` : `${days} д`;
  }

  if (hours > 0) {
    return minutes > 0 ? `${hours} год ${minutes} хв` : `${hours} год`;
  }

  if (minutes > 0) {
    return seconds > 0 ? `${minutes} хв ${seconds} с` : `${minutes} хв`;
  }

  return `${seconds} с`;
};
