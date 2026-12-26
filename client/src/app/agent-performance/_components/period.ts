import type { AgentPerformanceRange } from "@devdigest/shared";

export interface CustomDates {
  start: string;
  end: string;
}

function calendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}

export function customPeriod(dates: CustomDates): AgentPerformanceRange | null {
  const lastDay = calendarDate(dates.end);
  if (!calendarDate(dates.start) || !lastDay || dates.start > dates.end) return null;
  lastDay.setUTCDate(lastDay.getUTCDate() + 1);
  const nextDay = lastDay.toISOString();
  if (nextDay.startsWith("+")) return null;
  const start = new Date(`${dates.start}T00:00:00`);
  const end = new Date(nextDay.slice(0, -1));
  if (!Number.isFinite(end.getTime()) || start >= end) return null;
  return { mode: "custom", start: start.toISOString(), end: end.toISOString() };
}
