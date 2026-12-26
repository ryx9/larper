import type { LarperRepository } from "@/db/repository";
import {
  type BackgroundSyncSettings,
  DEFAULT_BACKGROUND_SYNC_SETTINGS,
} from "@/notifications/types";

export const BG_SYNC_SETTINGS_KEY = "background_sync_settings_v1";
export const BG_SYNC_REGISTERED_INTERVAL_KEY = "background_sync_registered_interval_v1";
export const BG_SYNC_LAST_RUN_AT_KEY = "last_bg_sync_at";
export const BG_SYNC_LAST_STATUS_KEY = "last_bg_sync_status";
export const BG_SYNC_LAST_SUMMARY_KEY = "last_bg_sync_summary";
export const BG_SYNC_LAST_ERROR_KEY = "last_bg_sync_error";

const VALID_INTERVALS = new Set([15, 30, 60, 120, 360]);

export function normalizeBackgroundSyncSettings(
  raw: Partial<BackgroundSyncSettings> | null | undefined
): BackgroundSyncSettings {
  const interval = raw?.intervalMinutes;
  return {
    enabled:
      typeof raw?.enabled === "boolean"
        ? raw.enabled
        : DEFAULT_BACKGROUND_SYNC_SETTINGS.enabled,
    intervalMinutes:
      typeof interval === "number" && VALID_INTERVALS.has(interval)
        ? (interval as BackgroundSyncSettings["intervalMinutes"])
        : DEFAULT_BACKGROUND_SYNC_SETTINGS.intervalMinutes,
  };
}

export async function loadBackgroundSyncSettings(
  repo: LarperRepository
): Promise<BackgroundSyncSettings> {
  try {
    const raw = await repo.getSyncMetadata(BG_SYNC_SETTINGS_KEY);
    if (!raw) return DEFAULT_BACKGROUND_SYNC_SETTINGS;
    return normalizeBackgroundSyncSettings(
      JSON.parse(raw) as Partial<BackgroundSyncSettings>
    );
  } catch {
    return DEFAULT_BACKGROUND_SYNC_SETTINGS;
  }
}

export async function saveBackgroundSyncSettings(
  repo: LarperRepository,
  settings: BackgroundSyncSettings
): Promise<BackgroundSyncSettings> {
  const clean = normalizeBackgroundSyncSettings(settings);
  await repo.setSyncMetadata(BG_SYNC_SETTINGS_KEY, JSON.stringify(clean));
  return clean;
}
