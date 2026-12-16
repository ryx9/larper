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
  consumePendingWidgetToggles,
  pushWidgetSnapshotToAndroid,
} from "@/widgets/nativeBridge";
import { buildWidgetSnapshot, loadWidgetConfigs } from "@/widgets/store";

export const LARPER_BACKGROUND_SYNC_TASK = "larper-background-sync";

export async function runHeadlessBackgroundSync(): Promise<BackgroundTask.BackgroundTaskResult> {
  try {
    try {
      const net = await Network.getNetworkStateAsync();
      if (net.isConnected === false) {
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

    const pendingWidgetIds = await consumePendingWidgetToggles();
    for (const localId of pendingWidgetIds) {
      try {
        await repository.toggleTaskCompleteOffline(localId);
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
      ignoreBackoff: false,
      pullRemote: true,
      forcePull: false,
    });

    const hasDataChanges =
      pendingWidgetIds.length > 0 ||
      summary.pushed > 0 ||
      summary.conflicts > 0 ||
      summary.pulledNotes > 0 ||
      summary.pulledTasks > 0;

    if (hasDataChanges) {
      const [widgetConfigs, themeMode] = await Promise.all([
        loadWidgetConfigs(repository),
        loadThemePreference(),
      ]);
      const snap = await buildWidgetSnapshot(repository, widgetConfigs, themeMode);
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
