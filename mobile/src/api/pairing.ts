import { normalizeServerUrl } from "@/api/credentials";

export interface ParsedPairingPayload {
  serverUrl: string;
  apiToken: string;
  hostName?: string;
}

export function parsePairingPayload(rawData: string): ParsedPairingPayload | null {
  const trimmed = rawData.trim();
  if (!trimmed) return null;

  // 1. Custom deep-link format: larper://pair?url=...&token=...&name=...
  if (trimmed.toLowerCase().startsWith("larper://")) {
    try {
      const url = new URL(trimmed);
      const serverParam = url.searchParams.get("url") || "";
      const tokenParam = url.searchParams.get("token") || "";
      const nameParam = url.searchParams.get("name") || undefined;
      const normalized = normalizeServerUrl(serverParam);
      if (!normalized) return null;
      return {
        serverUrl: normalized,
        apiToken: tokenParam.trim(),
        hostName: nameParam,
      };
    } catch {
      return null;
    }
  }

  // 2. JSON payload: {"url":"...","token":"...","name":"..."}
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const rawUrl = typeof obj.url === "string" ? obj.url : "";
      const rawToken = typeof obj.token === "string" ? obj.token : "";
      const hostName = typeof obj.name === "string" ? obj.name : undefined;
      const normalized = normalizeServerUrl(rawUrl);
      if (!normalized) return null;
      return {
        serverUrl: normalized,
        apiToken: rawToken.trim(),
        hostName,
      };
    } catch {
      return null;
    }
  }

  // 3. Direct HTTPS Tailscale URL
  if (/^https?:\/\//i.test(trimmed)) {
    return {
      serverUrl: normalizeServerUrl(trimmed),
      apiToken: "",
    };
  }

  return null;
}
