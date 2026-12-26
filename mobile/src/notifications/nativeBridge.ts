import { NativeModules, PermissionsAndroid, Platform } from "react-native";

import type {
  NotificationPermissionStatus,
  NotificationSchedulePayload,
} from "@/notifications/types";

interface LarperNotificationNativeModule {
  syncNotificationSchedule?: (payloadJson: string) => Promise<number>;
  cancelAllNotifications?: () => Promise<boolean>;
  getPermissionStatus?: () => Promise<NotificationPermissionStatus>;
  openExactAlarmSettings?: () => Promise<boolean>;
  openBatterySettings?: () => Promise<boolean>;
  openNotificationSettings?: () => Promise<boolean>;
  sendTestNotification?: () => Promise<boolean>;
  triggerBackgroundSyncNow?: () => Promise<boolean>;
}

function getNativeModule(): LarperNotificationNativeModule | null {
  if (Platform.OS !== "android") return null;
  const mod = (NativeModules as Record<string, unknown>).LarperNotificationModule as
    | LarperNotificationNativeModule
    | undefined;
  return mod ?? null;
}

export function isNativeNotificationModuleAvailable(): boolean {
  return getNativeModule() !== null;
}

export async function syncAndroidNotificationSchedule(
  payload: NotificationSchedulePayload
): Promise<number> {
  const mod = getNativeModule();
  if (!mod || typeof mod.syncNotificationSchedule !== "function") {
    return 0;
  }
  try {
    return await mod.syncNotificationSchedule(JSON.stringify(payload));
  } catch {
    return 0;
  }
}

export async function cancelAllAndroidNotifications(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod || typeof mod.cancelAllNotifications !== "function") {
    return false;
  }
  try {
    return await mod.cancelAllNotifications();
  } catch {
    return false;
  }
}

export async function getAndroidNotificationPermissions(): Promise<NotificationPermissionStatus> {
  const fallback: NotificationPermissionStatus = {
    notificationsGranted: true,
    exactAlarmsAllowed: true,
    ignoringBatteryOptimizations: true,
  };
  const mod = getNativeModule();
  if (!mod || typeof mod.getPermissionStatus !== "function") {
    return fallback;
  }
  try {
    return await mod.getPermissionStatus();
  } catch {
    return fallback;
  }
}

export async function requestAndroidNotificationPermission(): Promise<boolean> {
  if (Platform.OS !== "android") return true;
  if (Number(Platform.Version) < 33) {
    const status = await getAndroidNotificationPermissions();
    return status.notificationsGranted;
  }
  try {
    const res = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
    );
    return res === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

export async function openAndroidExactAlarmSettings(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod || typeof mod.openExactAlarmSettings !== "function") return false;
  try {
    return await mod.openExactAlarmSettings();
  } catch {
    return false;
  }
}

export async function openAndroidBatterySettings(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod || typeof mod.openBatterySettings !== "function") return false;
  try {
    return await mod.openBatterySettings();
  } catch {
    return false;
  }
}

export async function openAndroidNotificationSettings(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod || typeof mod.openNotificationSettings !== "function") return false;
  try {
    return await mod.openNotificationSettings();
  } catch {
    return false;
  }
}

export async function sendAndroidTestNotification(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod || typeof mod.sendTestNotification !== "function") return false;
  try {
    return await mod.sendTestNotification();
  } catch {
    return false;
  }
}

export async function triggerAndroidBackgroundSyncNow(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod || typeof mod.triggerBackgroundSyncNow !== "function") return false;
  try {
    return await mod.triggerBackgroundSyncNow();
  } catch {
    return false;
  }
}
