import * as BackgroundTask from "expo-background-task";
import * as Network from "expo-network";
import * as TaskManager from "expo-task-manager";
import { Platform } from "react-native";

import { LarperApiClient } from "@/api/client";
import {
  loadConnectionSettings,
  loadThemePreference,
} from "@/api/credentials";
import { LarperRepository } from "@/db/repository";
import { getMobileDatabase } from "@/db/storage";
import { syncAndroidNotificationSchedule } from "@/notifications/nativeBridge";
import {
  buildNotificationSchedulePayload,
  loadNotificationSettings,
} from "@/notifications/scheduler";
import {
  type BackgroundSyncStatusInfo,
} from "@/notifications/types";
import {
  BG_SYNC_LAST_ERROR_KEY,
  BG_SYNC_LAST_RUN_AT_KEY,
  BG_SYNC_LAST_STATUS_KEY,
  BG_SYNC_LAST_SUMMARY_KEY,
  BG_SYNC_REGISTERED_INTERVAL_KEY,
  loadBackgroundSyncSettings,
} from "@/sync/backgroundSyncSettings";
import { SyncEngine } from "@/sync/syncEngine";
import {
  consumePendingWidgetActions,
  pushWidgetSnapshotToAndroid,
} from "@/widgets/nativeBridge";
import { buildWidgetSnapshot, loadWidgetConfigs } from "@/widgets/store";

export {
  BG_SYNC_SETTINGS_KEY,
  loadBackgroundSyncSettings,
  normalizeBackgroundSyncSettings,
  saveBackgroundSyncSettings,
} from "@/sync/backgroundSyncSettings";

export const LARPER_BACKGROUND_SYNC_TASK = "larper-background-sync";

export async function loadBackgroundSyncStatus(
  repo: LarperRepository
): Promise<BackgroundSyncStatusInfo> {
  const [lastRunAt, statusRaw, summary, error] = await Promise.all([
    repo.getSyncMetadata(BG_SYNC_LAST_RUN_AT_KEY),
    repo.getSyncMetadata(BG_SYNC_LAST_STATUS_KEY),
    repo.getSyncMetadata(BG_SYNC_LAST_SUMMARY_KEY),
    repo.getSyncMetadata(BG_SYNC_LAST_ERROR_KEY),
  ]);
  let registered = false;
  if (Platform.OS !== "web") {
    try {
      registered = await TaskManager.isTaskRegisteredAsync(LARPER_BACKGROUND_SYNC_TASK);
    } catch {
      registered = false;
    }
  }
  const status: BackgroundSyncStatusInfo["status"] =
    statusRaw === "success" ||
    statusRaw === "offline" ||
    statusRaw === "skipped" ||
    statusRaw === "error"
      ? statusRaw
      : "idle";
  return {
    lastRunAt: lastRunAt || null,
    status,
    summary: summary || null,
    error: error || null,
    registered,
  };
}

async function recordBackgroundRun(
  repo: LarperRepository,
  status: BackgroundSyncStatusInfo["status"],
  summary: string | null,
  error: string | null
): Promise<void> {
  const nowIso = new Date().toISOString();
  await Promise.all([
    repo.setSyncMetadata(BG_SYNC_LAST_RUN_AT_KEY, nowIso),
    repo.setSyncMetadata(BG_SYNC_LAST_STATUS_KEY, status),
    repo.setSyncMetadata(BG_SYNC_LAST_SUMMARY_KEY, summary ?? ""),
    repo.setSyncMetadata(BG_SYNC_LAST_ERROR_KEY, error ?? ""),
  ]);
}

async function refreshWidgetAndNotifications(
  repository: LarperRepository,
  options: { lastSyncAt: string | null | undefined; isOnline: boolean }
): Promise<void> {
  const [widgetConfigs, themeMode, notifSettings, allTasks] = await Promise.all([
    loadWidgetConfigs(repository),
    loadThemePreference(),
    loadNotificationSettings(repository),
    repository.listTasks({ status: "all" }),
  ]);

  const snap = await buildWidgetSnapshot(repository, widgetConfigs, themeMode, {
    lastSyncAt: options.lastSyncAt,
    isOnline: options.isOnline,
  });
  await pushWidgetSnapshotToAndroid(snap);

  const notifPayload = buildNotificationSchedulePayload(allTasks, notifSettings);
  await syncAndroidNotificationSchedule(notifPayload);
}

export async function runHeadlessBackgroundSync(): Promise<BackgroundTask.BackgroundTaskResult> {
  let repository: LarperRepository | null = null;
  try {
    const db = await getMobileDatabase();
    repository = new LarperRepository(db);

    const bgSettings = await loadBackgroundSyncSettings(repository);

    // Always drain explicit widget/notification actions even if periodic background sync is disabled
    const pendingActions = await consumePendingWidgetActions();
    let mutatedFromWidget = false;
    let forcePullFromWidget = false;

    for (const action of pendingActions) {
      try {
        if (action.type === "toggle") {
          await repository.toggleTaskCompleteOffline(action.localId, action.isDone);
          mutatedFromWidget = true;
        } else if (action.type === "snooze_today") {
          await repository.rescheduleTaskTodayOffline(action.localId);
          mutatedFromWidget = true;
        } else if (action.type === "snooze_tomorrow") {
          await repository.rescheduleTaskTomorrowOffline(action.localId);
          mutatedFromWidget = true;
        } else if (action.type === "sync_now") {
          forcePullFromWidget = true;
        }
      } catch {
        // Task might no longer exist locally
      }
    }

    if (!bgSettings.enabled && !mutatedFromWidget && !forcePullFromWidget) {
      await recordBackgroundRun(repository, "skipped", "Background sync disabled", null);
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    let isOnline = true;
    try {
      const net = await Network.getNetworkStateAsync();
      isOnline = net.isConnected !== false;
    } catch {
      // Proceed even if network probe throws transiently
    }

    if (!isOnline) {
      if (mutatedFromWidget) {
        await refreshWidgetAndNotifications(repository, { lastSyncAt: undefined, isOnline: false });
      }
      await recordBackgroundRun(repository, "offline", "Offline — waiting for connection", null);
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    const settings = await loadConnectionSettings();
    if (!settings.serverUrl) {
      if (mutatedFromWidget) {
        await refreshWidgetAndNotifications(repository, { lastSyncAt: undefined, isOnline: true });
      }
      await recordBackgroundRun(repository, "skipped", "Laptop not paired", null);
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    const client = new LarperApiClient({
      baseUrl: settings.serverUrl,
      apiToken: settings.apiToken,
    });

    const engine = new SyncEngine({
      repository,
      getClient: () => client,
      isNetworkAvailable: async () => {
        try {
          const st = await Network.getNetworkStateAsync();
          return st.isConnected !== false;
        } catch {
          return true;
        }
      },
    });

    const summary = await engine.syncAll({
      ignoreBackoff: forcePullFromWidget,
      pullRemote: true,
      forcePull: forcePullFromWidget,
    });

    const hasDataChanges =
      mutatedFromWidget ||
      forcePullFromWidget ||
      summary.pushed > 0 ||
      summary.conflicts > 0 ||
      summary.rejected > 0 ||
      summary.pulledNotes > 0 ||
      summary.pulledTasks > 0;

    if (hasDataChanges || summary.syncedAt) {
      await refreshWidgetAndNotifications(repository, {
        lastSyncAt: summary.syncedAt,
        isOnline: !summary.error && summary.skippedReason !== "offline",
      });
    }

    if (summary.error) {
      await recordBackgroundRun(repository, "error", null, summary.error);
      return BackgroundTask.BackgroundTaskResult.Failed;
    }

    if (summary.skippedReason === "offline") {
      await recordBackgroundRun(repository, "offline", "Offline — waiting for connection", null);
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    const parts: string[] = [];
    if (summary.pulledNotes > 0 || summary.pulledTasks > 0) {
      parts.push(`Pulled ${summary.pulledNotes} notes, ${summary.pulledTasks} tasks`);
    }
    if (summary.pushed > 0) {
      parts.push(`pushed ${summary.pushed}`);
    }
    if (summary.conflicts > 0) {
      parts.push(`${summary.conflicts} conflicts`);
    }
    const summaryText = parts.length > 0 ? parts.join(" • ") : "Up to date";
    await recordBackgroundRun(repository, "success", summaryText, null);
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch (err) {
    if (repository) {
      const msg = err instanceof Error ? err.message : "Background sync failed";
      try {
        await recordBackgroundRun(repository, "error", null, msg);
      } catch {
        // Ignore secondary write failures
      }
    }
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
}

if (Platform.OS !== "web" && !TaskManager.isTaskDefined(LARPER_BACKGROUND_SYNC_TASK)) {
  TaskManager.defineTask(LARPER_BACKGROUND_SYNC_TASK, async () => {
    return runHeadlessBackgroundSync();
  });
}

export async function registerBackgroundSyncAsync(options?: {
  enabled?: boolean;
  intervalMinutes?: 15 | 30 | 60 | 120 | 360;
  forceReregister?: boolean;
  repository?: LarperRepository;
}): Promise<boolean> {
  if (Platform.OS === "web") return false;
  try {
    const repo = options?.repository ?? new LarperRepository(await getMobileDatabase());
    const stored = await loadBackgroundSyncSettings(repo);
    const enabled = options?.enabled ?? stored.enabled;
    const intervalMinutes = options?.intervalMinutes ?? stored.intervalMinutes;

    const alreadyRegistered = await TaskManager.isTaskRegisteredAsync(
      LARPER_BACKGROUND_SYNC_TASK
    );

    if (!enabled) {
      if (alreadyRegistered) {
        await BackgroundTask.unregisterTaskAsync(LARPER_BACKGROUND_SYNC_TASK);
      }
      await repo.setSyncMetadata(BG_SYNC_REGISTERED_INTERVAL_KEY, "");
      return false;
    }

    const status = await BackgroundTask.getStatusAsync();
    if (status !== BackgroundTask.BackgroundTaskStatus.Available) {
      return false;
    }

    const prevIntervalRaw = await repo.getSyncMetadata(BG_SYNC_REGISTERED_INTERVAL_KEY);
    const intervalChanged = prevIntervalRaw !== String(intervalMinutes);

    if (alreadyRegistered && (intervalChanged || options?.forceReregister)) {
      await BackgroundTask.unregisterTaskAsync(LARPER_BACKGROUND_SYNC_TASK);
      await BackgroundTask.registerTaskAsync(LARPER_BACKGROUND_SYNC_TASK, {
        minimumInterval: intervalMinutes,
      });
    } else if (!alreadyRegistered) {
      await BackgroundTask.registerTaskAsync(LARPER_BACKGROUND_SYNC_TASK, {
        minimumInterval: intervalMinutes,
      });
    }

    await repo.setSyncMetadata(BG_SYNC_REGISTERED_INTERVAL_KEY, String(intervalMinutes));
    return true;
  } catch {
    return false;
  }
}
