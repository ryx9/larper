import { NativeModules, Platform } from "react-native";

import type {
  SystemDynamicPalette,
  WidgetKind,
  WidgetPendingAction,
  WidgetSyncSnapshot,
} from "@/widgets/types";

interface LarperWidgetNativeModule {
  syncWidgetSnapshot?: (snapshotJson: string) => Promise<boolean>;
  consumePendingToggles?: () => Promise<string>;
  consumePendingActions?: () => Promise<string>;
  getSystemDynamicPalette?: () => Promise<SystemDynamicPalette | null>;
  requestPinWidget?: (kind: WidgetKind) => Promise<boolean>;
  refreshAllWidgets?: () => Promise<boolean>;
}

function getNativeModule(): LarperWidgetNativeModule | null {
  if (Platform.OS !== "android") return null;
  const mod = (NativeModules as Record<string, unknown>).LarperWidgetModule as
    | LarperWidgetNativeModule
    | undefined;
  return mod ?? null;
}

export function isNativeWidgetModuleAvailable(): boolean {
  return getNativeModule() !== null;
}

export async function pushWidgetSnapshotToAndroid(
  snapshot: WidgetSyncSnapshot
): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod || typeof mod.syncWidgetSnapshot !== "function") {
    return false;
  }
  try {
    return await mod.syncWidgetSnapshot(JSON.stringify(snapshot));
  } catch {
    return false;
  }
}

export async function consumePendingWidgetToggles(): Promise<string[]> {
  const mod = getNativeModule();
  if (!mod || typeof mod.consumePendingToggles !== "function") {
    return [];
  }
  try {
    const raw = await mod.consumePendingToggles();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export async function consumePendingWidgetActions(): Promise<WidgetPendingAction[]> {
  const mod = getNativeModule();
  if (!mod) return [];

  const actions: WidgetPendingAction[] = [];
  if (typeof mod.consumePendingActions === "function") {
    try {
      const raw = await mod.consumePendingActions();
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item || typeof item !== "object") continue;
          const rec = item as Record<string, unknown>;
          const ts = typeof rec.ts === "number" ? rec.ts : Date.now();
          if (rec.type === "toggle" && typeof rec.localId === "string") {
            actions.push({
              type: "toggle",
              localId: rec.localId,
              isDone: typeof rec.isDone === "boolean" ? rec.isDone : undefined,
              ts,
            });
          } else if (rec.type === "snooze_today" && typeof rec.localId === "string") {
            actions.push({ type: "snooze_today", localId: rec.localId, ts });
          } else if (rec.type === "snooze_tomorrow" && typeof rec.localId === "string") {
            actions.push({ type: "snooze_tomorrow", localId: rec.localId, ts });
          } else if (rec.type === "sync_now") {
            actions.push({ type: "sync_now", ts });
          }
        }
      }
    } catch {
      // Ignore malformed action queue
    }
  }

  // Fallback compatibility with legacy toggle-only queue
  const legacyToggles = await consumePendingWidgetToggles();
  for (const localId of legacyToggles) {
    actions.push({ type: "toggle", localId, ts: Date.now() });
  }

  return actions;
}

export async function fetchAndroidSystemPalette(): Promise<SystemDynamicPalette | null> {
  const mod = getNativeModule();
  if (!mod || typeof mod.getSystemDynamicPalette !== "function") {
    return null;
  }
  try {
    return await mod.getSystemDynamicPalette();
  } catch {
    return null;
  }
}

export async function requestPinAndroidWidget(kind: WidgetKind): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod || typeof mod.requestPinWidget !== "function") {
    return false;
  }
  try {
    return await mod.requestPinWidget(kind);
  } catch {
    return false;
  }
}

export async function refreshAndroidWidgets(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod || typeof mod.refreshAllWidgets !== "function") {
    return false;
  }
  try {
    return await mod.refreshAllWidgets();
  } catch {
    return false;
  }
}
