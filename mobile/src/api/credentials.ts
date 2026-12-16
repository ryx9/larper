import type { ThemeMode } from "@/theme/tokens";

const KEY_SERVER_URL = "larper.server_url";
const KEY_API_TOKEN = "larper.api_token";
const KEY_THEME_MODE = "larper.theme_mode";

export interface ConnectionSettings {
  serverUrl: string;
  apiToken: string;
}

const memoryFallback = new Map<string, string>();

async function getSecureModule() {
  try {
    return await import("expo-secure-store");
  } catch {
    return null;
  }
}

async function setItem(key: string, value: string): Promise<void> {
  const store = await getSecureModule();
  if (store && typeof store.setItemAsync === "function") {
    try {
      await store.setItemAsync(key, value);
      return;
    } catch {
      // Fallback for non-native runtime (web/tests)
    }
  }
  memoryFallback.set(key, value);
}

async function getItem(key: string): Promise<string | null> {
  const store = await getSecureModule();
  if (store && typeof store.getItemAsync === "function") {
    try {
      return await store.getItemAsync(key);
    } catch {
      // Fallback for non-native runtime (web/tests)
    }
  }
  return memoryFallback.get(key) ?? null;
}

async function deleteItem(key: string): Promise<void> {
  const store = await getSecureModule();
  if (store && typeof store.deleteItemAsync === "function") {
    try {
      await store.deleteItemAsync(key);
      return;
    } catch {
      // Fallback for non-native runtime
    }
  }
  memoryFallback.delete(key);
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (!/^https?:\/\//i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

export function isTailscaleHttpsUrl(url: string): boolean {
  return /^https:\/\/[a-z0-9.-]+\.ts\.net(:\d+)?$/i.test(url.trim());
}

export async function loadConnectionSettings(): Promise<ConnectionSettings> {
  const [url, token] = await Promise.all([
    getItem(KEY_SERVER_URL),
    getItem(KEY_API_TOKEN),
  ]);
  return {
    serverUrl: url ? normalizeServerUrl(url) : "",
    apiToken: token ?? "",
  };
}

export async function saveConnectionSettings(settings: ConnectionSettings): Promise<ConnectionSettings> {
  const normalizedUrl = normalizeServerUrl(settings.serverUrl);
  const cleanToken = settings.apiToken.trim();

  if (normalizedUrl) {
    await setItem(KEY_SERVER_URL, normalizedUrl);
  } else {
    await deleteItem(KEY_SERVER_URL);
  }

  if (cleanToken) {
    await setItem(KEY_API_TOKEN, cleanToken);
  } else {
    await deleteItem(KEY_API_TOKEN);
  }

  return {
    serverUrl: normalizedUrl,
    apiToken: cleanToken,
  };
}

export async function loadThemePreference(): Promise<ThemeMode> {
  const val = await getItem(KEY_THEME_MODE);
  return val === "light" ? "light" : "dark";
}

export async function saveThemePreference(mode: ThemeMode): Promise<void> {
  await setItem(KEY_THEME_MODE, mode);
}
