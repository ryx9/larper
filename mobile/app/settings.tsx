import { RefreshCw, ShieldCheck, SunMoon } from "lucide-react-native";
import React, { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";

import { isTailscaleHttpsUrl } from "@/api/credentials";
import { ConflictBanner } from "@/components/ConflictBanner";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Chip, Input } from "@/components/ui/Input";
import { Text } from "@/components/ui/Text";
import { formatRelativeTime } from "@/lib/markdown";
import { useApp } from "@/providers/AppProvider";

export default function SettingsScreen() {
  const {
    settings,
    isServerReachable,
    isSyncing,
    lastSyncAt,
    lastSyncError,
    pendingCount,
    outbox,
    conflicts,
    themeMode,
    palette,
    setThemeMode,
    updateConnectionSettings,
    testServerConnection,
    triggerSync,
  } = useApp();

  const [serverUrl, setServerUrl] = useState(settings.serverUrl);
  const [apiToken, setApiToken] = useState(settings.apiToken);
  const [probeMessage, setProbeMessage] = useState<string | null>(null);
  const [probeOk, setProbeOk] = useState<boolean | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    setServerUrl(settings.serverUrl);
    setApiToken(settings.apiToken);
  }, [settings.serverUrl, settings.apiToken]);

  const handleTest = async () => {
    setTesting(true);
    try {
      const res = await testServerConnection({ serverUrl, apiToken });
      setProbeOk(res.ok);
      setProbeMessage(res.message);
    } finally {
      setTesting(false);
    }
  };

  const handleSaveAndSync = async () => {
    setTesting(true);
    try {
      const ok = await updateConnectionSettings({ serverUrl, apiToken });
      setProbeOk(ok);
      setProbeMessage(
        ok
          ? "Saved credentials securely & synced with laptop"
          : "Saved settings, but could not reach laptop right now"
      );
    } finally {
      setTesting(false);
    }
  };

  return (
    <ScrollView
      className="flex-1 bg-canvas"
      contentContainerClassName="gap-4 px-4 pb-12 pt-3"
      keyboardShouldPersistTaps="handled"
    >
      {/* Tailscale Connection */}
      <Card className="gap-3.5">
        <CardHeader className="mb-0">
          <View className="flex-row items-center gap-2">
            <ShieldCheck size={18} color={palette.sage} />
            <Text variant="h2">Tailscale Laptop Connection</Text>
          </View>
          <Badge
            label={isServerReachable ? "Connected" : "Offline"}
            variant={isServerReachable ? "sage" : "default"}
          />
        </CardHeader>

        <Input
          label="Tailscale Serve HTTPS URL"
          value={serverUrl}
          onChangeText={setServerUrl}
          placeholder="https://omarchy.tail2fd6db.ts.net:8443"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          hint="Use private Tailscale Serve HTTPS (never Tailscale Funnel)."
        />

        {serverUrl.trim() && !isTailscaleHttpsUrl(serverUrl) ? (
          <Text variant="caption" className="text-amber">
            Tip: Expected a private Tailscale HTTPS hostname ending in .ts.net (e.g.
            https://your-laptop.ts.net:8443).
          </Text>
        ) : null}

        <Input
          label="Bearer Token (Optional)"
          value={apiToken}
          onChangeText={setApiToken}
          placeholder="LARPER_API_TOKEN from laptop .env"
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          hint="Stored encrypted in Android Keystore via expo-secure-store."
        />

        {probeMessage ? (
          <Badge
            label={probeMessage}
            variant={probeOk ? "sage" : "amber"}
            className="self-stretch"
          />
        ) : null}

        <View className="flex-row gap-2">
          <Button
            label="Test"
            variant="secondary"
            size="md"
            loading={testing}
            className="flex-1"
            onPress={() => void handleTest()}
          />
          <Button
            label="Save & Sync"
            variant="primary"
            size="md"
            loading={testing || isSyncing}
            className="flex-1"
            onPress={() => void handleSaveAndSync()}
          />
        </View>
      </Card>

      {/* Appearance */}
      <Card className="gap-3">
        <View className="flex-row items-center justify-between">
          <View className="flex-row items-center gap-2">
            <SunMoon size={18} color={palette.sage} />
            <Text variant="h2">Appearance</Text>
          </View>
          <View className="flex-row gap-2">
            <Chip
              label="Dark Charcoal"
              selected={themeMode === "dark"}
              onPress={() => void setThemeMode("dark")}
            />
            <Chip
              label="Warm Light"
              selected={themeMode === "light"}
              onPress={() => void setThemeMode("light")}
            />
          </View>
        </View>
      </Card>

      {/* Conflicts */}
      {conflicts.length > 0 ? (
        <View className="gap-2.5">
          <Text variant="label" className="text-danger">
            Conflicts Requiring Review ({conflicts.length})
          </Text>
          {conflicts.map((conflict) => (
            <ConflictBanner key={conflict.conflict_id} conflict={conflict} />
          ))}
        </View>
      ) : null}

      {/* Sync Status & Outbox */}
      <Card className="gap-3">
        <CardHeader className="mb-0">
          <View className="flex-row items-center gap-2">
            <RefreshCw size={17} color={palette.sage} />
            <Text variant="h2">Synchronization & Outbox</Text>
          </View>
          <Badge
            label={`${pendingCount} queued`}
            variant={pendingCount > 0 ? "amber" : "sage"}
          />
        </CardHeader>

        <View className="gap-1">
          <Text variant="secondary">
            Last successful sync: {formatRelativeTime(lastSyncAt)}
          </Text>
          {lastSyncError ? (
            <Text variant="caption" className="text-danger">
              Last error: {lastSyncError}
            </Text>
          ) : null}
        </View>

        <Button
          label={isSyncing ? "Syncing..." : "Sync Now"}
          variant="sage"
          size="md"
          loading={isSyncing}
          onPress={() => void triggerSync({ ignoreBackoff: true, pullRemote: true })}
        />

        {outbox.length > 0 ? (
          <View className="gap-2 border-t border-border pt-3">
            <Text variant="label">Queued Operations ({outbox.length})</Text>
            {outbox.map((op) => (
              <View
                key={op.operation_id}
                className="gap-1 rounded-xl border border-border bg-elevated p-3"
              >
                <View className="flex-row items-center justify-between">
                  <Text className="font-mono text-xs font-semibold text-ink">
                    {op.operation_type}
                  </Text>
                  <Badge
                    label={`${op.status}${op.retry_count > 0 ? ` (retry ${op.retry_count})` : ""}`}
                    variant={
                      op.status === "conflict"
                        ? "danger"
                        : op.retry_count > 0
                        ? "amber"
                        : "default"
                    }
                  />
                </View>
                <Text variant="caption">
                  ID: {op.operation_id.slice(0, 12)}… • {formatRelativeTime(op.created_at)}
                </Text>
                {op.last_error ? (
                  <Text variant="caption" className="text-danger">
                    {op.last_error}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
        ) : (
          <Text variant="caption">
            Outbox is empty — all local changes are synced to your laptop.
          </Text>
        )}
      </Card>
    </ScrollView>
  );
}
