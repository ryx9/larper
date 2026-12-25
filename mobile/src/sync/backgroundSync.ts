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
import { SyncEngine } from "@/sync/syncEngine";
import {
  consumePendingWidgetActions,
  pushWidgetSnapshotToAndroid,
} from "@/widgets/nativeBridge";
import { buildWidgetSnapshot, loadWidgetConfigs } from "@/widgets/store";

export const LARPER_BACKGROUND_SYNC_TASK = "larper-background-sync";

export async function runHeadlessBackgroundSync(): Promise<BackgroundTask.BackgroundTaskResult> {
  try {
    let isOnline = true;
    try {
      const net = await Network.getNetworkStateAsync();
      isOnline = net.isConnected !== false;
      if (!isOnline) {
        return BackgroundTask.BackgroundTaskResult.Success;
      }
    } catch {
      // Proceed even if network probe throws transiently
    }

    const settings = await loadConnectionSettings();
    if (!settings.serverUrl) {
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    const db = await getMobileDatabase();
    const repository = new LarperRepository(db);

    const pendingActions = await consumePendingWidgetActions();
    let mutatedFromWidget = false;
    let forcePullFromWidget = false;

    for (const action of pendingActions) {
      try {
        if (action.type === "toggle") {
          await repository.toggleTaskCompleteOffline(action.localId);
          mutatedFromWidget = true;
        } else if (action.type === "snooze_today") {
          await repository.rescheduleTaskTodayOffline(action.localId);
          mutatedFromWidget = true;
        } else if (action.type === "sync_now") {
          forcePullFromWidget = true;
        }
      } catch {
        // Task might no longer exist locally
      }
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
      const [widgetConfigs, themeMode] = await Promise.all([
        loadWidgetConfigs(repository),
        loadThemePreference(),
      ]);
      const snap = await buildWidgetSnapshot(repository, widgetConfigs, themeMode, {
        lastSyncAt: summary.syncedAt,
        isOnline: !summary.error && summary.skippedReason !== "offline",
      });
      await pushWidgetSnapshotToAndroid(snap);
    }

    return summary.error
      ? BackgroundTask.BackgroundTaskResult.Failed
      : BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
}

if (Platform.OS !== "web" && !TaskManager.isTaskDefined(LARPER_BACKGROUND_SYNC_TASK)) {
  TaskManager.defineTask(LARPER_BACKGROUND_SYNC_TASK, async () => {
    return runHeadlessBackgroundSync();
  });
}

export async function registerBackgroundSyncAsync(): Promise<boolean> {
  if (Platform.OS === "web") return false;
  try {
    const status = await BackgroundTask.getStatusAsync();
    if (status !== BackgroundTask.BackgroundTaskStatus.Available) {
      return false;
    }
    const alreadyRegistered = await TaskManager.isTaskRegisteredAsync(
      LARPER_BACKGROUND_SYNC_TASK
    );
    if (!alreadyRegistered) {
      await BackgroundTask.registerTaskAsync(LARPER_BACKGROUND_SYNC_TASK, {
        minimumInterval: 15,
      });
    }
    return true;
  } catch {
    return false;
  }
}
