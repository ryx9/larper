import { todayIsoDate } from "@/lib/markdown";

export interface CalendarDayCell {
  iso: string;
  day: number;
  inCurrentMonth: boolean;
}

export interface CalendarDayMarker {
  active: number;
  overdue: number;
  completed: number;
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export const WEEKDAY_LABELS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"] as const;

export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatIsoDateParts(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

export function parseIsoDateParts(
  value: string | null | undefined
): { year: number; month: number; day: number } | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(year, month - 1, day);
  if (
    probe.getFullYear() !== year ||
    probe.getMonth() !== month - 1 ||
    probe.getDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function extractIsoDay(value: string | null | undefined): string | null {
  const parts = parseIsoDateParts(value);
  if (!parts) return null;
  return formatIsoDateParts(parts.year, parts.month, parts.day);
}

export function shiftYearMonth(
  year: number,
  month: number,
  deltaMonths: number
): { year: number; month: number } {
  const total = year * 12 + (month - 1) + deltaMonths;
  return {
    year: Math.floor(total / 12),
    month: ((total % 12) + 12) % 12 + 1,
  };
}

export function formatMonthTitle(year: number, month: number): string {
  const name = MONTH_NAMES[(month - 1 + 12) % 12] ?? "";
  return `${name} ${year}`;
}

export function addDaysIso(days: number, baseDate: Date = new Date()): string {
  const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
  d.setDate(d.getDate() + days);
  return todayIsoDate(d);
}

export function nextMondayIso(baseDate: Date = new Date()): string {
  const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
  const jsDay = d.getDay(); // 0=Sun..6=Sat
  const daysUntilMonday = jsDay === 0 ? 1 : 8 - jsDay;
  d.setDate(d.getDate() + daysUntilMonday);
  return todayIsoDate(d);
}

/**
 * Build a Monday-first calendar grid (weeks of 7 days) covering the requested month.
 */
export function buildCalendarMonthGrid(year: number, month: number): CalendarDayCell[][] {
  const firstOfMonth = new Date(year, month - 1, 1);
  // Convert JS Sun=0..Sat=6 to Mon=0..Sun=6
  const startOffset = (firstOfMonth.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month, 0).getDate();
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;

  const cells: CalendarDayCell[] = [];
  for (let i = 0; i < totalCells; i++) {
    const cellDate = new Date(year, month - 1, 1 - startOffset + i);
    const cy = cellDate.getFullYear();
    const cm = cellDate.getMonth() + 1;
    const cd = cellDate.getDate();
    cells.push({
      iso: formatIsoDateParts(cy, cm, cd),
      day: cd,
      inCurrentMonth: cy === year && cm === month,
    });
  }

  const weeks: CalendarDayCell[][] = [];
  for (let i = 0; i < cells.length; i += 7) {
    weeks.push(cells.slice(i, i + 7));
  }
  return weeks;
}

export function buildTaskDateMarkers(
  tasks: Array<{ due_date: string | null; is_done: boolean; is_overdue: boolean }>
): Record<string, CalendarDayMarker> {
  const markers: Record<string, CalendarDayMarker> = {};
  for (const task of tasks) {
    const day = extractIsoDay(task.due_date);
    if (!day) continue;
    const entry = markers[day] ?? { active: 0, overdue: 0, completed: 0 };
    if (task.is_done) {
      entry.completed += 1;
    } else if (task.is_overdue) {
      entry.overdue += 1;
      entry.active += 1;
    } else {
      entry.active += 1;
    }
    markers[day] = entry;
  }
  return markers;
}

export function formatReadableIsoDay(iso: string): string {
  const parts = parseIsoDateParts(iso);
  if (!parts) return iso;
  const today = todayIsoDate();
  if (iso === today) return "Today";
  if (iso === addDaysIso(1)) return "Tomorrow";
  if (iso === addDaysIso(-1)) return "Yesterday";
  const d = new Date(parts.year, parts.month - 1, parts.day);
  const weekday = d.toLocaleDateString(undefined, { weekday: "short" });
  const monthShort = MONTH_NAMES[parts.month - 1]?.slice(0, 3) ?? "";
  return `${weekday}, ${monthShort} ${parts.day}`;
}
