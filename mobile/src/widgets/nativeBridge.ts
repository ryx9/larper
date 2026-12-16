import { NativeModules, Platform } from "react-native";

import type {
  SystemDynamicPalette,
  WidgetKind,
  WidgetSyncSnapshot,
} from "@/widgets/types";

interface LarperWidgetNativeModule {
  syncWidgetSnapshot?: (snapshotJson: string) => Promise<boolean>;
  consumePendingToggles?: () => Promise<string>;
  getSystemDynamicPalette?: () => Promise<SystemDynamicPalette | null>;
  requestPinWidget?: (kind: WidgetKind) => Promise<boolean>;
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
