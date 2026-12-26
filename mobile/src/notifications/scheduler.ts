import type { LarperRepository } from "@/db/repository";
import { todayIsoDate } from "@/lib/markdown";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  type NotificationSchedulePayload,
  type NotificationSettings,
  type ScheduledTaskNotificationPayload,
} from "@/notifications/types";
import type { LocalTask } from "@/types/api";

export const NOTIFICATION_SETTINGS_KEY = "notification_settings_v1";

export function parseDueDateToLocal(
  rawDue: string | null | undefined,
  defaultHour: number,
  defaultMinute: number,
  now = new Date()
): { date: Date; hasTime: boolean; dueDayIso: string } | null {
  if (!rawDue) return null;
  const text = rawDue.trim();
  if (!text) return null;

  // Date-only: YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const year = Number(text.slice(0, 4));
    const month = Number(text.slice(5, 7));
    const day = Number(text.slice(8, 10));
    const dt = new Date(year, month - 1, day, defaultHour, defaultMinute, 0, 0);
    if (
      Number.isNaN(dt.getTime()) ||
      dt.getFullYear() !== year ||
      dt.getMonth() !== month - 1 ||
      dt.getDate() !== day
    ) {
      return null;
    }
    return { date: dt, hasTime: false, dueDayIso: text };
  }

  // Datetime: YYYY-MM-DD[T ]HH:MM(:SS)?(Z|[+-]HH:MM)?
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:\d{2})?$/i.exec(
    text
  );
  if (m) {
    if (m[7]) {
      const normalized = text.replace(" ", "T");
      const parsed = new Date(normalized);
      if (!Number.isNaN(parsed.getTime())) {
        return { date: parsed, hasTime: true, dueDayIso: todayIsoDate(parsed) };
      }
    }
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const hour = Number(m[4]);
    const minute = Number(m[5]);
    const second = m[6] ? Number(m[6]) : 0;
    const dt = new Date(year, month - 1, day, hour, minute, second, 0);
    if (!Number.isNaN(dt.getTime())) {
      return { date: dt, hasTime: true, dueDayIso: todayIsoDate(dt) };
    }
  }

  // Fallback leading YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    const dayStr = text.slice(0, 10);
    return parseDueDateToLocal(dayStr, defaultHour, defaultMinute, now);
  }
  return null;
}

function formatClock(date: Date): string {
  const h = date.getHours();
  const m = String(date.getMinutes()).padStart(2, "0");
  const period = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m} ${period}`;
}

export function normalizeNotificationSettings(
  raw: Partial<NotificationSettings> | null | undefined
): NotificationSettings {
  const d = DEFAULT_NOTIFICATION_SETTINGS;
  const clamp = (val: unknown, min: number, max: number, fallback: number) => {
    const n = typeof val === "number" && Number.isFinite(val) ? Math.round(val) : fallback;
    return Math.max(min, Math.min(max, n));
  };
  return {
    enabled: typeof raw?.enabled === "boolean" ? raw.enabled : d.enabled,
    defaultHour: clamp(raw?.defaultHour, 0, 23, d.defaultHour),
    defaultMinute: clamp(raw?.defaultMinute, 0, 59, d.defaultMinute),
    leadMinutes: clamp(raw?.leadMinutes, 0, 120, d.leadMinutes),
    overdueEnabled:
      typeof raw?.overdueEnabled === "boolean" ? raw.overdueEnabled : d.overdueEnabled,
    overdueDigestHour: clamp(raw?.overdueDigestHour, 0, 23, d.overdueDigestHour),
  };
}

export async function loadNotificationSettings(
  repo: LarperRepository
): Promise<NotificationSettings> {
  try {
    const raw = await repo.getSyncMetadata(NOTIFICATION_SETTINGS_KEY);
    if (!raw) return DEFAULT_NOTIFICATION_SETTINGS;
    return normalizeNotificationSettings(JSON.parse(raw) as Partial<NotificationSettings>);
  } catch {
    return DEFAULT_NOTIFICATION_SETTINGS;
  }
}

export async function saveNotificationSettings(
  repo: LarperRepository,
  settings: NotificationSettings
): Promise<NotificationSettings> {
  const clean = normalizeNotificationSettings(settings);
  await repo.setSyncMetadata(NOTIFICATION_SETTINGS_KEY, JSON.stringify(clean));
  return clean;
}

export function buildNotificationSchedulePayload(
  tasks: LocalTask[],
  settings: NotificationSettings,
  now = new Date()
): NotificationSchedulePayload {
  const todayIso = todayIsoDate(now);
  const nowMs = now.getTime();
  // Schedule upcoming alarms within the next 30 days (cap at 60 alarms to stay well below OS limits)
  const horizonMs = nowMs + 30 * 24 * 60 * 60 * 1000;
  // Allow firing tasks that became due within the past 2 hours (catches just-synced tasks)
  const gracePastMs = nowMs - 2 * 60 * 60 * 1000;

  if (!settings.enabled) {
    return {
      updatedAt: now.toISOString(),
      todayIso,
      settings,
      tasks: [],
      overdueDigest: null,
    };
  }

  const scheduled: ScheduledTaskNotificationPayload[] = [];
  const overdueTasks: LocalTask[] = [];

  for (const task of tasks) {
    if (task.is_done || task.is_deleted || !task.due_date) continue;
    const parsed = parseDueDateToLocal(
      task.due_date,
      settings.defaultHour,
      settings.defaultMinute,
      now
    );
    if (!parsed) continue;

    if (parsed.dueDayIso < todayIso) {
      overdueTasks.push(task);
      continue;
    }

    const dueMs = parsed.date.getTime();
    const baseKey = parsed.hasTime
      ? `${parsed.dueDayIso}T${String(parsed.date.getHours()).padStart(2, "0")}:${String(
          parsed.date.getMinutes()
        ).padStart(2, "0")}`
      : parsed.dueDayIso;

    // Optional lead-time upcoming alert for timed tasks
    if (parsed.hasTime && settings.leadMinutes > 0) {
      const leadMs = dueMs - settings.leadMinutes * 60_000;
      if (leadMs >= gracePastMs && leadMs <= horizonMs && leadMs < dueMs) {
        scheduled.push({
          local_id: task.local_id,
          title: task.title,
          due_date: task.due_date,
          due_key: `${baseKey}|lead=${settings.leadMinutes}`,
          priority: task.priority,
          triggerAtMs: Math.max(nowMs + 1_500, leadMs),
          hasTime: true,
          kind: "upcoming",
          subtitle: `Due in ${settings.leadMinutes}m · ${formatClock(parsed.date)}`,
        });
      }
    }

    if (dueMs >= gracePastMs && dueMs <= horizonMs) {
      const triggerAtMs =
        dueMs <= nowMs ? nowMs + 2_000 : dueMs;
      scheduled.push({
        local_id: task.local_id,
        title: task.title,
        due_date: task.due_date,
        due_key: baseKey,
        priority: task.priority,
        triggerAtMs,
        hasTime: parsed.hasTime,
        kind: "due",
        subtitle: parsed.hasTime ? `Due at ${formatClock(parsed.date)}` : "Due today",
      });
    }
  }

  scheduled.sort((a, b) => a.triggerAtMs - b.triggerAtMs);

  let overdueDigest: NotificationSchedulePayload["overdueDigest"] = null;
  if (settings.overdueEnabled && overdueTasks.length > 0) {
    const todayDigest = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      settings.overdueDigestHour,
      0,
      0,
      0
    );
    let triggerDate = todayDigest;
    let dueKey = todayIso;
    if (nowMs - todayDigest.getTime() > 6 * 60 * 60 * 1000) {
      // Already well past today's digest window — schedule for tomorrow
      triggerDate = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        settings.overdueDigestHour,
        0,
        0,
        0
      );
      dueKey = todayIsoDate(triggerDate);
    }
    const triggerAtMs = Math.max(nowMs + 3_000, triggerDate.getTime());
    overdueTasks.sort((a, b) => {
      const pRank = (p: string | null) =>
        p === "high" ? 0 : p === "medium" ? 1 : p === "low" ? 2 : 3;
      const diff = pRank(a.priority) - pRank(b.priority);
      if (diff !== 0) return diff;
      return (a.due_date ?? "").localeCompare(b.due_date ?? "");
    });
    overdueDigest = {
      count: overdueTasks.length,
      titles: overdueTasks.slice(0, 4).map((t) => t.title),
      triggerAtMs,
      dueKey,
    };
  }

  return {
    updatedAt: now.toISOString(),
    todayIso,
    settings,
    tasks: scheduled.slice(0, 60),
    overdueDigest,
  };
}
