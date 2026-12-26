import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { LarperRepository } from "@/db/repository";
import {
  buildNotificationSchedulePayload,
  loadNotificationSettings,
  normalizeNotificationSettings,
  parseDueDateToLocal,
  saveNotificationSettings,
} from "@/notifications/scheduler";
import { DEFAULT_NOTIFICATION_SETTINGS } from "@/notifications/types";
import {
  loadBackgroundSyncSettings,
  saveBackgroundSyncSettings,
} from "@/sync/backgroundSyncSettings";
import { NodeSqliteAdapter } from "@/sync/__tests__/nodeSqliteAdapter";
import type { LocalTask } from "@/types/api";

const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "larper-notif-test-"));
  tempDirs.push(dir);
  return path.join(dir, "test.db");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTask(overrides: Partial<LocalTask> = {}): LocalTask {
  return {
    local_id: "t-1",
    server_id: 1,
    note_local_id: null,
    note_id: null,
    file_path: null,
    note_title: null,
    title: "Test task",
    raw_text: "- [ ] Test task",
    is_done: false,
    is_overdue: false,
    due_date: "2026-12-26",
    due_label: "Today",
    priority: null,
    tags: [],
    recurrence: null,
    start_date: null,
    revision: 1,
    updated_at: "2026-12-26T00:00:00Z",
    sync_status: "synced",
    is_deleted: false,
    ...overrides,
  };
}

describe("parseDueDateToLocal", () => {
  it("parses date-only, naive datetime, space datetime, and UTC Z", () => {
    const d1 = parseDueDateToLocal("2026-12-26", 9, 30);
    expect(d1?.hasTime).toBe(false);
    expect(d1?.dueDayIso).toBe("2026-12-26");
    expect(d1?.date.getHours()).toBe(9);
    expect(d1?.date.getMinutes()).toBe(30);

    const d2 = parseDueDateToLocal("2026-12-26T15:45", 9, 0);
    expect(d2?.hasTime).toBe(true);
    expect(d2?.date.getHours()).toBe(15);
    expect(d2?.date.getMinutes()).toBe(45);

    const d3 = parseDueDateToLocal("2026-12-26 07:10", 9, 0);
    expect(d3?.hasTime).toBe(true);
    expect(d3?.date.getHours()).toBe(7);

    const d4 = parseDueDateToLocal("2026-12-26T10:00:00Z", 9, 0);
    expect(d4?.hasTime).toBe(true);
    expect(d4?.date.getUTCHours()).toBe(10);

    expect(parseDueDateToLocal("invalid", 9, 0)).toBeNull();
    expect(parseDueDateToLocal("2026-02-30", 9, 0)).toBeNull();
  });
});

describe("buildNotificationSchedulePayload", () => {
  it("schedules due, upcoming lead reminders, and grouped overdue digest", () => {
    const now = new Date(2026, 11, 26, 8, 30, 0, 0); // Dec 26 2026 08:30 local
    const tasks = [
      makeTask({ local_id: "today-all", title: "Journal review", due_date: "2026-12-26" }),
      makeTask({ local_id: "timed", title: "Demo call", due_date: "2026-12-26T10:00", priority: "high" }),
      makeTask({ local_id: "ov-1", title: "Pay rent", due_date: "2026-12-24", priority: "high" }),
      makeTask({ local_id: "ov-2", title: "Renew cert", due_date: "2026-12-25", priority: "low" }),
      makeTask({ local_id: "done", title: "Already done", due_date: "2026-12-26T09:00", is_done: true }),
    ];

    const payload = buildNotificationSchedulePayload(
      tasks,
      { ...DEFAULT_NOTIFICATION_SETTINGS, defaultHour: 9, leadMinutes: 15, overdueEnabled: true, overdueDigestHour: 9 },
      now
    );

    expect(payload.tasks.map((t) => `${t.local_id}:${t.kind}`)).toEqual([
      "today-all:due",
      "timed:upcoming",
      "timed:due",
    ]);
    expect(payload.overdueDigest?.count).toBe(2);
    expect(payload.overdueDigest?.titles[0]).toBe("Pay rent");
    expect(payload.overdueDigest?.dueKey).toBe("2026-12-26");

    // Disabled mode clears all alarms
    const off = buildNotificationSchedulePayload(
      tasks,
      { ...DEFAULT_NOTIFICATION_SETTINGS, enabled: false },
      now
    );
    expect(off.tasks).toEqual([]);
    expect(off.overdueDigest).toBeNull();
  });

  it("shifts overdue digest to tomorrow when well past digest hour", () => {
    const late = new Date(2026, 11, 26, 18, 0, 0, 0);
    const payload = buildNotificationSchedulePayload(
      [makeTask({ local_id: "ov-1", due_date: "2026-12-24" })],
      { ...DEFAULT_NOTIFICATION_SETTINGS, overdueDigestHour: 9 },
      late
    );
    expect(payload.overdueDigest?.dueKey).toBe("2026-12-27");
  });

  it("persists notification and background sync settings and reschedules tomorrow offline", async () => {
    const db = new NodeSqliteAdapter(createTempDbPath());
    const repo = new LarperRepository(db);

    expect(normalizeNotificationSettings({ defaultHour: 99, leadMinutes: -5 })).toMatchObject({
      defaultHour: 23,
      leadMinutes: 0,
    });

    await saveNotificationSettings(repo, {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      defaultHour: 10,
      leadMinutes: 30,
    });
    expect(await loadNotificationSettings(repo)).toMatchObject({
      defaultHour: 10,
      leadMinutes: 30,
    });

    await saveBackgroundSyncSettings(repo, { enabled: true, intervalMinutes: 30 });
    expect(await loadBackgroundSyncSettings(repo)).toEqual({
      enabled: true,
      intervalMinutes: 30,
    });

    const { task } = await repo.createTaskOffline({
      title: "Submit report",
      dueDate: "2026-12-26T14:30",
    });
    const refNow = new Date(2026, 11, 26, 10, 0, 0, 0);
    const moved = await repo.rescheduleTaskTomorrowOffline(task.local_id, refNow);
    expect(moved.task.due_date).toBe("2026-12-27T14:30");

    db.close();
  });
});
