import { describe, expect, test } from "vitest";

import {
  addDaysIso,
  buildCalendarMonthGrid,
  buildTaskDateMarkers,
  extractIsoDay,
  formatMonthTitle,
  nextMondayIso,
  parseIsoDateParts,
  shiftYearMonth,
} from "../calendar";

describe("calendar helpers", () => {
  test("parseIsoDateParts validates real calendar dates and extracts prefixes", () => {
    expect(parseIsoDateParts("2026-04-15")).toEqual({ year: 2026, month: 4, day: 15 });
    expect(parseIsoDateParts("2026-04-15T09:30:00Z")).toEqual({
      year: 2026,
      month: 4,
      day: 15,
    });
    expect(parseIsoDateParts("2026-02-29")).toBeNull(); // 2026 is not a leap year
    expect(parseIsoDateParts("2028-02-29")).toEqual({ year: 2028, month: 2, day: 29 });
    expect(parseIsoDateParts("not-a-date")).toBeNull();
    expect(parseIsoDateParts(null)).toBeNull();
  });

  test("extractIsoDay normalizes YYYY-MM-DD and timestamps", () => {
    expect(extractIsoDay("2026-12-03T14:00:00")).toBe("2026-12-03");
    expect(extractIsoDay(" 2026-07-04 ")).toBe("2026-07-04");
    expect(extractIsoDay("invalid")).toBeNull();
  });

  test("shiftYearMonth rolls across year boundaries cleanly", () => {
    expect(shiftYearMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 });
    expect(shiftYearMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftYearMonth(2026, 6, 14)).toEqual({ year: 2027, month: 8 });
    expect(formatMonthTitle(2026, 1)).toBe("January 2026");
  });

  test("buildCalendarMonthGrid produces Monday-first 7-day weeks covering all month days", () => {
    // 2026-04-01 is a Wednesday -> offset 2 (Mo=Mar 30, Tu=Mar 31, We=Apr 1)
    const weeks = buildCalendarMonthGrid(2026, 4);
    expect(weeks.length).toBeGreaterThanOrEqual(5);
    for (const week of weeks) {
      expect(week).toHaveLength(7);
    }
    expect(weeks[0][0]).toEqual({ iso: "2026-03-30", day: 30, inCurrentMonth: false });
    expect(weeks[0][2]).toEqual({ iso: "2026-04-01", day: 1, inCurrentMonth: true });
    const inMonthDays = weeks.flat().filter((c) => c.inCurrentMonth);
    expect(inMonthDays).toHaveLength(30);
    expect(inMonthDays[0].iso).toBe("2026-04-01");
    expect(inMonthDays[29].iso).toBe("2026-04-30");
  });

  test("addDaysIso and nextMondayIso compute expected local ISO dates", () => {
    // Wednesday 2026-04-15
    const wed = new Date(2026, 3, 15);
    expect(addDaysIso(0, wed)).toBe("2026-04-15");
    expect(addDaysIso(1, wed)).toBe("2026-04-16");
    expect(addDaysIso(-1, wed)).toBe("2026-04-14");
    expect(nextMondayIso(wed)).toBe("2026-04-20");

    // Sunday 2026-04-19 -> next day is Monday 2026-04-20
    const sun = new Date(2026, 3, 19);
    expect(nextMondayIso(sun)).toBe("2026-04-20");

    // Monday 2026-04-20 -> next Monday is 2026-04-27
    const mon = new Date(2026, 3, 20);
    expect(nextMondayIso(mon)).toBe("2026-04-27");
  });

  test("buildTaskDateMarkers tallies active, overdue, and completed tasks per day", () => {
    const markers = buildTaskDateMarkers([
      { due_date: "2026-04-15", is_done: false, is_overdue: false },
      { due_date: "2026-04-15T18:00:00", is_done: false, is_overdue: true },
      { due_date: "2026-04-15", is_done: true, is_overdue: false },
      { due_date: "2026-04-18", is_done: true, is_overdue: false },
      { due_date: null, is_done: false, is_overdue: false },
    ]);

    expect(markers["2026-04-15"]).toEqual({ active: 2, overdue: 1, completed: 1 });
    expect(markers["2026-04-18"]).toEqual({ active: 0, overdue: 0, completed: 1 });
    expect(Object.keys(markers)).toHaveLength(2);
  });
});
