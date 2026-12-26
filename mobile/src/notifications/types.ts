export interface NotificationSettings {
  enabled: boolean;
  defaultHour: number; // 0..23 for date-only tasks
  defaultMinute: number; // 0..59
  leadMinutes: number; // 0, 5, 15, 30, 60 before timed tasks
  overdueEnabled: boolean;
  overdueDigestHour: number; // 0..23 daily digest hour
}

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  enabled: true,
  defaultHour: 9,
  defaultMinute: 0,
  leadMinutes: 0,
  overdueEnabled: true,
  overdueDigestHour: 9,
};

export interface NotificationPermissionStatus {
  notificationsGranted: boolean;
  exactAlarmsAllowed: boolean;
  ignoringBatteryOptimizations: boolean;
}

export interface ScheduledTaskNotificationPayload {
  local_id: string;
  title: string;
  due_date: string;
  due_key: string;
  priority: string | null;
  triggerAtMs: number;
  hasTime: boolean;
  kind: "due" | "upcoming";
  subtitle: string;
}

export interface NotificationSchedulePayload {
  updatedAt: string;
  todayIso: string;
  settings: NotificationSettings;
  tasks: ScheduledTaskNotificationPayload[];
  overdueDigest: {
    count: number;
    titles: string[];
    triggerAtMs: number;
    dueKey: string;
  } | null;
}

export interface BackgroundSyncSettings {
  enabled: boolean;
  intervalMinutes: 15 | 30 | 60 | 120 | 360;
}

export const DEFAULT_BACKGROUND_SYNC_SETTINGS: BackgroundSyncSettings = {
  enabled: true,
  intervalMinutes: 15,
};

export interface BackgroundSyncStatusInfo {
  lastRunAt: string | null;
  status: "idle" | "success" | "offline" | "skipped" | "error";
  summary: string | null;
  error: string | null;
  registered: boolean;
}
