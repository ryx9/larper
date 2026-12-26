import { CameraView, useCameraPermissions } from "expo-camera";
import * as Clipboard from "expo-clipboard";
import Constants from "expo-constants";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  Bell,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Flashlight,
  HelpCircle,
  KeyRound,
  LayoutGrid,
  Plus,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  SunMoon,
  Trash2,
  X,
} from "lucide-react-native";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Modal, Pressable, ScrollView, Switch, View } from "react-native";

import { isTailscaleHttpsUrl } from "@/api/credentials";
import { parsePairingPayload } from "@/api/pairing";
import { ConflictBanner } from "@/components/ConflictBanner";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Chip, Input } from "@/components/ui/Input";
import { Text } from "@/components/ui/Text";
import { formatRelativeTime } from "@/lib/markdown";
import { useApp } from "@/providers/AppProvider";
import type { ApiTokenCreateResponse, ApiTokenSummary } from "@/types/api";

export default function SettingsScreen() {
  const router = useRouter();
  const { scan } = useLocalSearchParams<{ scan?: string }>();
  const {
    client,
    settings,
    initError,
    cachedCounts,
    isServerReachable,
    isSyncing,
    syncStage,
    lastSyncAt,
    lastSyncError,
    pendingCount,
    outbox,
    conflicts,
    themeMode,
    palette,
    notificationSettings,
    notificationPermissions,
    bgSyncSettings,
    bgSyncStatus,
    setThemeMode,
    updateConnectionSettings,
    applyPairingPayload,
    testServerConnection,
    triggerSync,
    updateNotificationSettings,
    requestNotificationPermission,
    openExactAlarmSettings,
    openBatterySettings,
    openNotificationSettings,
    sendTestNotification,
    updateBgSyncSettings,
  } = useApp();

  const appVersion = Constants.expoConfig?.version ?? "1.0.11";

  const [serverUrl, setServerUrl] = useState(settings.serverUrl);
  const [apiToken, setApiToken] = useState(settings.apiToken);
  const [probeMessage, setProbeMessage] = useState<string | null>(null);
  const [probeOk, setProbeOk] = useState<boolean | null>(null);
  const [testing, setTesting] = useState(false);

  const [showTokenHelp, setShowTokenHelp] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerHint, setScannerHint] = useState<string | null>(null);
  const [torchOn, setTorchOn] = useState(false);
  const scanLockRef = useRef(false);
  const autoScanTriggeredRef = useRef(false);
  const tokensInFlightRef = useRef(false);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();

  const [tokens, setTokens] = useState<ApiTokenSummary[]>([]);
  const [loadingTokens, setLoadingTokens] = useState(false);
  const [newDeviceName, setNewDeviceName] = useState("");
  const [mintedToken, setMintedToken] = useState<ApiTokenCreateResponse | null>(null);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  const activeTokens = useMemo(
    () => tokens.filter((t) => t.is_active && !t.revoked_at),
    [tokens]
  );

  useEffect(() => {
    setServerUrl(settings.serverUrl);
    setApiToken(settings.apiToken);
  }, [settings.serverUrl, settings.apiToken]);

  const loadTokens = useCallback(async () => {
    if (!client || !isServerReachable) {
      setTokens([]);
      return;
    }
    if (tokensInFlightRef.current) return;
    tokensInFlightRef.current = true;
    setLoadingTokens(true);
    try {
      const list = await client.listTokens();
      setTokens(list);
    } catch {
      // Older server or unauthenticated
    } finally {
      tokensInFlightRef.current = false;
      setLoadingTokens(false);
    }
  }, [client, isServerReachable]);

  useEffect(() => {
    void loadTokens();
  }, [loadTokens]);

  const handleOpenScanner = useCallback(async () => {
    try {
      if (!cameraPermission?.granted) {
        const granted = await requestCameraPermission();
        if (!granted.granted) {
          Alert.alert(
            "Camera Permission Required",
            "Allow camera access to scan the pairing QR code from your laptop."
          );
          return;
        }
      }
      scanLockRef.current = false;
      setScannerHint(null);
      setTorchOn(false);
      setScannerOpen(true);
    } catch (err) {
      Alert.alert(
        "Camera Unavailable",
        err instanceof Error ? err.message : "Could not open camera scanner"
      );
    }
  }, [cameraPermission?.granted, requestCameraPermission]);

  useEffect(() => {
    if (scan === "1" && !autoScanTriggeredRef.current) {
      autoScanTriggeredRef.current = true;
      void handleOpenScanner();
    }
  }, [handleOpenScanner, scan]);

  const handlePastePairing = async () => {
    setTesting(true);
    try {
      const text = (await Clipboard.getStringAsync()).trim();
      if (!text) {
        Alert.alert(
          "Clipboard Empty",
          "Copy the larper://pair pairing URI from your laptop first."
        );
        return;
      }
      setScannerOpen(false);
      const result = await applyPairingPayload(text);
      setProbeOk(result.ok);
      setProbeMessage(result.message);
      if (result.ok) {
        void loadTokens();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to paste pairing URI";
      setProbeOk(false);
      setProbeMessage(msg);
      Alert.alert("Pairing Failed", msg);
    } finally {
      setTesting(false);
    }
  };

  const handleBarcodeScanned = async (event: { data: string }) => {
    if (scanLockRef.current) return;
    scanLockRef.current = true;

    const parsed = parsePairingPayload(event.data);
    if (!parsed) {
      setScannerHint("Not a LARPer pairing QR — point at the terminal QR code");
      setTimeout(() => {
        scanLockRef.current = false;
        setScannerHint(null);
      }, 1500);
      return;
    }

    setScannerOpen(false);
    setTorchOn(false);
    setTesting(true);
    try {
      const result = await applyPairingPayload(event.data);
      setProbeOk(result.ok);
      setProbeMessage(result.message);
      if (result.ok) {
        void loadTokens();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to apply QR pairing";
      setProbeOk(false);
      setProbeMessage(msg);
      Alert.alert("Pairing Failed", msg);
    } finally {
      setTesting(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const trimmedUrl = serverUrl.trim();
      const trimmedToken = apiToken.trim();
      const res = await testServerConnection({
        serverUrl: trimmedUrl,
        apiToken: trimmedToken,
      });
      if (!res.ok) {
        setProbeOk(false);
        setProbeMessage(res.message);
        return;
      }

      const matchesSaved =
        trimmedUrl.replace(/\/+$/, "") === settings.serverUrl.replace(/\/+$/, "") &&
        trimmedToken === settings.apiToken;
      if (matchesSaved && client) {
        const syncRes = await triggerSync({
          ignoreBackoff: true,
          pullRemote: true,
          forcePull: true,
        });
        if (syncRes?.error) {
          setProbeOk(false);
          setProbeMessage(`${res.message} — sync failed: ${syncRes.error}`);
        } else if (syncRes) {
          setProbeOk(true);
          setProbeMessage(
            `${res.message} • Synced ${syncRes.pulledNotes} notes, ${syncRes.pulledTasks} tasks`
          );
          void loadTokens();
        } else {
          setProbeOk(true);
          setProbeMessage(res.message);
          void loadTokens();
        }
      } else {
        setProbeOk(true);
        setProbeMessage(`${res.message} — tap Save & Sync to download notes`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Connection test failed";
      setProbeOk(false);
      setProbeMessage(msg);
    } finally {
      setTesting(false);
    }
  };

  const handleSaveAndSync = async () => {
    setTesting(true);
    try {
      const result = await updateConnectionSettings({ serverUrl, apiToken });
      setProbeOk(result.ok);
      setProbeMessage(result.message);
      if (result.ok) void loadTokens();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to save connection settings";
      setProbeOk(false);
      setProbeMessage(msg);
    } finally {
      setTesting(false);
    }
  };

  const handleSyncNow = async () => {
    setSyncMessage(null);
    try {
      const res = await triggerSync({
        ignoreBackoff: true,
        pullRemote: true,
        forcePull: true,
      });
      if (!res) {
        setSyncMessage("Sync engine is still initializing.");
      } else if (res.error) {
        setSyncMessage(`Sync failed: ${res.error}`);
      } else if (res.skippedReason) {
        setSyncMessage(`Sync skipped (${res.skippedReason})`);
      } else {
        setSyncMessage(
          `Synced ${res.pulledNotes} notes & ${res.pulledTasks} tasks` +
            (res.pushed > 0 ? ` • pushed ${res.pushed}` : "")
        );
      }
    } catch (err) {
      setSyncMessage(err instanceof Error ? err.message : "Sync failed");
    }
  };

  const handleMintToken = async () => {
    if (!client) return;
    const label = newDeviceName.trim() || "Android Companion";
    try {
      const created = await client.createToken(label);
      setMintedToken(created);
      setNewDeviceName("");
      void loadTokens();
    } catch (err) {
      Alert.alert(
        "Could not create device token",
        err instanceof Error ? err.message : "Failed to create token"
      );
    }
  };

  const handleRevokeToken = (tok: ApiTokenSummary) => {
    if (!client) return;
    const isCurrentDevice =
      Boolean(settings.apiToken) && settings.apiToken.startsWith(tok.token_prefix);
    Alert.alert(
      "Revoke Device Token",
      isCurrentDevice
        ? `This is the token currently used by this phone ("${tok.name}", ${tok.token_prefix}…). Revoking it will disconnect this phone until you re-pair.`
        : `Revoke "${tok.name}" (${tok.token_prefix}…)? That device will lose API access until re-paired.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Revoke",
          style: "destructive",
          onPress: () => {
            void (async () => {
              try {
                await client.revokeToken(tok.id);
                setTokens((prev) => prev.filter((item) => item.id !== tok.id));
                void loadTokens();
              } catch (err) {
                Alert.alert(
                  "Could not revoke token",
                  err instanceof Error ? err.message : "Failed to revoke token"
                );
              }
            })();
          },
        },
      ]
    );
  };

  const handleCopy = async (text: string, label: string) => {
    try {
      await Clipboard.setStringAsync(text);
      Alert.alert("Copied", `${label} copied to clipboard.`);
    } catch (err) {
      Alert.alert(
        "Copy Failed",
        err instanceof Error ? err.message : "Could not copy to clipboard"
      );
    }
  };

  return (
    <ScrollView
      className="flex-1 bg-canvas"
      contentContainerClassName="gap-4 px-4 pb-12 pt-3"
      keyboardShouldPersistTaps="handled"
    >
      {initError ? (
        <Card className="gap-1 border-danger/50 bg-danger-soft/40">
          <Text variant="h3" className="text-danger">
            Storage Error
          </Text>
          <Text variant="caption">{initError}</Text>
        </Card>
      ) : null}

      {/* Laptop Connection + QR Pairing */}
      <Card className="gap-3.5">
        <CardHeader className="mb-0">
          <View className="flex-row items-center gap-2">
            <ShieldCheck size={18} color={palette.sage} />
            <Text variant="h2">Laptop Connection</Text>
          </View>
          <Badge
            label={isServerReachable ? "Connected" : "Offline"}
            variant={isServerReachable ? "sage" : "default"}
          />
        </CardHeader>

        {/* One-tap QR Pairing CTA */}
        <Pressable
          onPress={() => void handleOpenScanner()}
          className="flex-row items-center gap-3 rounded-2xl border border-sage/40 bg-sage-soft px-3.5 py-3 active:opacity-85"
        >
          <View className="h-10 w-10 items-center justify-center rounded-xl bg-sage">
            <QrCode size={20} color="#FFFFFF" />
          </View>
          <View className="flex-1">
            <Text className="font-semibold text-ink">Scan Pairing QR</Text>
            <Text variant="caption">
              Scan the pairing QR code from your laptop terminal
            </Text>
          </View>
        </Pressable>

        <Button
          label="Paste Pairing URI"
          variant="secondary"
          size="sm"
          icon={<ClipboardPaste size={14} color={palette.ink} />}
          onPress={() => void handlePastePairing()}
        />

        <Input
          label="Server URL"
          value={serverUrl}
          onChangeText={setServerUrl}
          placeholder="https://your-laptop.ts.net:8443"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          hint="Private Tailscale Serve HTTPS URL."
        />

        {serverUrl.trim() && !isTailscaleHttpsUrl(serverUrl) ? (
          <Text variant="caption" className="text-amber">
            Expected a private Tailscale HTTPS URL ending in .ts.net (for example
            https://your-laptop.ts.net:8443).
          </Text>
        ) : null}

        <Input
          label="API Token"
          value={apiToken}
          onChangeText={setApiToken}
          placeholder="larp_... (filled by QR scan)"
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          hint="Stored securely on this device."
        />

        {/* Token Explanation Accordion */}
        <Pressable
          onPress={() => setShowTokenHelp((v) => !v)}
          className="flex-row items-center justify-between rounded-xl border border-border bg-elevated px-3 py-2"
        >
          <View className="flex-row items-center gap-2">
            <HelpCircle size={15} color={palette.sage} />
            <Text className="text-xs font-semibold text-ink">
              What is an API token?
            </Text>
          </View>
          {showTokenHelp ? (
            <ChevronUp size={15} color={palette.secondary} />
          ) : (
            <ChevronDown size={15} color={palette.secondary} />
          )}
        </Pressable>

        {showTokenHelp ? (
          <View className="gap-1.5 rounded-xl border border-border bg-elevated p-3">
            <Text variant="caption" className="leading-[18px] text-secondary">
              • Only paired devices with a valid token can read or edit your notes.
            </Text>
            <Text variant="caption" className="leading-[18px] text-secondary">
              • Your laptop generates a device token automatically when you pair via QR code.
            </Text>
            <Text variant="caption" className="leading-[18px] text-secondary">
              • You can also revoke individual devices below at any time.
            </Text>
          </View>
        ) : null}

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

      {/* Android Home Screen Widgets */}
      <Pressable
        onPress={() => router.push("/widgets")}
        className="flex-row items-center gap-3 rounded-2xl border border-border bg-surface p-4 active:opacity-85"
      >
        <View className="h-10 w-10 items-center justify-center rounded-xl bg-amber-soft">
          <LayoutGrid size={19} color={palette.amber} />
        </View>
        <View className="flex-1">
          <Text variant="h3">Home Screen Widget Studio</Text>
          <Text variant="caption">
            Customize colors, layout, and quick actions
          </Text>
        </View>
      </Pressable>

      {/* Paired Devices (Token Management) */}
      {isServerReachable ? (
        <Card className="gap-3">
          <CardHeader className="mb-0">
            <View className="flex-row items-center gap-2">
              <KeyRound size={17} color={palette.sage} />
              <Text variant="h2">Paired Devices</Text>
            </View>
            <Badge
              label={loadingTokens ? "Loading..." : `${activeTokens.length} active`}
              variant="default"
            />
          </CardHeader>

          <View className="flex-row items-center gap-2">
            <View className="flex-1">
              <Input
                value={newDeviceName}
                onChangeText={setNewDeviceName}
                placeholder="New device name (e.g. Pixel 9)"
              />
            </View>
            <Button
              label="Create"
              size="md"
              variant="sage"
              icon={<Plus size={15} color="#FFFFFF" />}
              onPress={() => void handleMintToken()}
            />
          </View>

          {mintedToken ? (
            <View className="gap-2 rounded-xl border border-sage/40 bg-sage-soft p-3">
              <Text className="text-xs font-bold text-ink">
                New token created for {mintedToken.name} (shown once)
              </Text>
              <Text className="font-mono text-[11px] text-secondary" numberOfLines={2}>
                {mintedToken.token}
              </Text>
              <View className="flex-row gap-2">
                <Button
                  label="Copy Token"
                  size="sm"
                  variant="secondary"
                  icon={<Copy size={13} color={palette.ink} />}
                  onPress={() => void handleCopy(mintedToken.token, "Device token")}
                />
                {mintedToken.pairing_uri ? (
                  <Button
                    label="Copy Pairing URI"
                    size="sm"
                    variant="secondary"
                    icon={<Copy size={13} color={palette.ink} />}
                    onPress={() =>
                      void handleCopy(mintedToken.pairing_uri || "", "Pairing URI")
                    }
                  />
                ) : null}
              </View>
            </View>
          ) : null}

          {activeTokens.length === 0 ? (
            <Text variant="caption">
              No active devices yet. Tap Create or pair a new device from your laptop.
            </Text>
          ) : (
            <View className="gap-2">
              {activeTokens.map((tok) => {
                const isCurrentDevice =
                  Boolean(settings.apiToken) &&
                  settings.apiToken.startsWith(tok.token_prefix);
                return (
                  <View
                    key={tok.id}
                    className="flex-row items-center justify-between gap-2 rounded-xl border border-border bg-elevated px-3 py-2.5"
                  >
                    <View className="flex-1 flex-row items-center gap-2.5">
                      <Smartphone size={16} color={palette.sage} />
                      <View className="flex-1">
                        <View className="flex-row flex-wrap items-center gap-1.5">
                          <Text className="text-sm font-semibold text-ink">{tok.name}</Text>
                          {isCurrentDevice ? (
                            <Badge label="This device" variant="sage" />
                          ) : null}
                        </View>
                        <Text variant="caption">
                          {tok.token_prefix}… •{" "}
                          {tok.last_used_at
                            ? `Used ${formatRelativeTime(tok.last_used_at)}`
                            : "Never used"}
                        </Text>
                      </View>
                    </View>
                    <Pressable
                      onPress={() => handleRevokeToken(tok)}
                      hitSlop={8}
                      className="rounded-lg p-1.5 active:opacity-70"
                    >
                      <Trash2 size={15} color={palette.danger} />
                    </Pressable>
                  </View>
                );
              })}
            </View>
          )}
        </Card>
      ) : null}

      {/* Appearance */}
      <Card className="gap-3">
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <View className="flex-row items-center gap-2">
            <SunMoon size={18} color={palette.sage} />
            <Text variant="h2">Appearance</Text>
          </View>
          <View className="flex-row flex-wrap gap-2">
            <Chip
              label="Dark"
              selected={themeMode === "dark"}
              onPress={() => void setThemeMode("dark")}
            />
            <Chip
              label="Light"
              selected={themeMode === "light"}
              onPress={() => void setThemeMode("light")}
            />
          </View>
        </View>
      </Card>

      {/* Notifications */}
      <Card className="gap-3">
        <CardHeader className="mb-0">
          <View className="flex-row items-center gap-2">
            <Bell size={17} color={palette.sage} />
            <Text variant="h2">Task Reminders</Text>
          </View>
          <Switch
            value={notificationSettings.enabled}
            onValueChange={(enabled) => {
              if (enabled && !notificationPermissions.notificationsGranted) {
                void requestNotificationPermission().then((granted) => {
                  if (granted) {
                    void updateNotificationSettings((prev) => ({ ...prev, enabled: true }));
                  } else {
                    Alert.alert(
                      "Notifications Disabled",
                      "Allow notifications in Android settings to receive due-task reminders.",
                      [
                        { text: "Cancel", style: "cancel" },
                        { text: "Open Settings", onPress: () => void openNotificationSettings() },
                      ]
                    );
                  }
                });
                return;
              }
              void updateNotificationSettings((prev) => ({ ...prev, enabled }));
            }}
            trackColor={{ false: palette.border, true: palette.sage }}
            thumbColor="#FFFFFF"
          />
        </CardHeader>

        {!notificationPermissions.notificationsGranted ? (
          <View className="flex-row items-center justify-between gap-2 rounded-xl border border-amber/40 bg-amber-soft px-3 py-2.5">
            <Text variant="caption" className="flex-1 text-amber">
              Notification permission is off.
            </Text>
            <Button
              label="Allow"
              size="sm"
              variant="primary"
              onPress={() => void requestNotificationPermission()}
            />
          </View>
        ) : null}

        {notificationSettings.enabled ? (
          <View className="gap-3">
            <View className="gap-1.5">
              <Text variant="label">Daily time for date-only tasks</Text>
              <View className="flex-row flex-wrap gap-2">
                {[
                  { hour: 8, label: "8 AM" },
                  { hour: 9, label: "9 AM" },
                  { hour: 10, label: "10 AM" },
                  { hour: 12, label: "12 PM" },
                  { hour: 18, label: "6 PM" },
                ].map((item) => (
                  <Chip
                    key={item.hour}
                    label={item.label}
                    selected={notificationSettings.defaultHour === item.hour}
                    onPress={() =>
                      void updateNotificationSettings((prev) => ({
                        ...prev,
                        defaultHour: item.hour,
                        defaultMinute: 0,
                      }))
                    }
                  />
                ))}
              </View>
            </View>

            <View className="gap-1.5">
              <Text variant="label">Remind before timed tasks</Text>
              <View className="flex-row flex-wrap gap-2">
                {[
                  { min: 0, label: "At due time" },
                  { min: 5, label: "5m" },
                  { min: 15, label: "15m" },
                  { min: 30, label: "30m" },
                  { min: 60, label: "1h" },
                ].map((item) => (
                  <Chip
                    key={item.min}
                    label={item.label}
                    selected={notificationSettings.leadMinutes === item.min}
                    onPress={() =>
                      void updateNotificationSettings((prev) => ({
                        ...prev,
                        leadMinutes: item.min,
                      }))
                    }
                  />
                ))}
              </View>
            </View>

            <View className="flex-row items-center justify-between gap-2">
              <View className="flex-1">
                <Text className="text-sm font-medium text-ink">Daily overdue summary</Text>
                <Text variant="caption">One grouped reminder each morning</Text>
              </View>
              <Switch
                value={notificationSettings.overdueEnabled}
                onValueChange={(overdueEnabled) =>
                  void updateNotificationSettings((prev) => ({ ...prev, overdueEnabled }))
                }
                trackColor={{ false: palette.border, true: palette.sage }}
                thumbColor="#FFFFFF"
              />
            </View>

            {!notificationPermissions.exactAlarmsAllowed ? (
              <Pressable
                onPress={() => void openExactAlarmSettings()}
                className="flex-row items-center justify-between gap-2 rounded-xl border border-border bg-elevated px-3 py-2.5 active:opacity-80"
              >
                <Text variant="caption" className="flex-1 text-secondary">
                  Exact alarms are off — reminders may arrive a few minutes late.
                </Text>
                <Text className="text-xs font-semibold text-sage">Enable</Text>
              </Pressable>
            ) : null}

            <Button
              label="Send test notification"
              variant="secondary"
              size="sm"
              onPress={() => {
                void sendTestNotification().then((ok) => {
                  if (!ok) {
                    Alert.alert(
                      "Could not send notification",
                      "Check that notifications are allowed for LARPer in Android settings."
                    );
                  }
                });
              }}
            />
          </View>
        ) : (
          <Text variant="caption">Task reminders are paused on this phone.</Text>
        )}
      </Card>

      {/* Conflicts */}
      {conflicts.length > 0 ? (
        <View className="gap-2.5">
          <Text variant="label" className="text-danger">
            Conflicts ({conflicts.length})
          </Text>
          {conflicts.map((conflict) => (
            <ConflictBanner key={conflict.conflict_id} conflict={conflict} />
          ))}
        </View>
      ) : null}

      {/* Sync */}
      <Card className="gap-3">
        <CardHeader className="mb-0">
          <View className="flex-row items-center gap-2">
            <RefreshCw size={17} color={palette.sage} />
            <Text variant="h2">Sync</Text>
          </View>
          <Badge
            label={`${pendingCount} queued`}
            variant={pendingCount > 0 ? "amber" : "sage"}
          />
        </CardHeader>

        <View className="gap-1">
          <Text variant="secondary">
            Last synced: {formatRelativeTime(lastSyncAt)}
          </Text>
          <Text variant="caption">
            On device: {cachedCounts.notes} notes • {cachedCounts.tasks} tasks
          </Text>
          {isSyncing && syncStage ? (
            <Text variant="caption" className="text-sage">
              Status: {syncStage}
            </Text>
          ) : null}
          {syncMessage ? (
            <Badge
              label={syncMessage}
              variant={syncMessage.startsWith("Synced") ? "sage" : "amber"}
              className="mt-1 self-stretch"
            />
          ) : null}
          {lastSyncError ? (
            <Text variant="caption" className="text-danger">
              Last error: {lastSyncError}
            </Text>
          ) : null}
        </View>

        <View className="gap-2.5 border-t border-border pt-3">
          <View className="flex-row items-center justify-between gap-2">
            <View className="flex-1">
              <Text className="text-sm font-medium text-ink">Background sync</Text>
              <Text variant="caption">
                {bgSyncSettings.enabled
                  ? bgSyncStatus.lastRunAt
                    ? `Last run ${formatRelativeTime(bgSyncStatus.lastRunAt)}${
                        bgSyncStatus.summary ? ` • ${bgSyncStatus.summary}` : ""
                      }`
                    : bgSyncStatus.registered
                    ? "Scheduled when connected"
                    : "Waiting to schedule"
                  : "Paused while app is closed"}
              </Text>
            </View>
            <Switch
              value={bgSyncSettings.enabled}
              onValueChange={(enabled) =>
                void updateBgSyncSettings((prev) => ({ ...prev, enabled }))
              }
              trackColor={{ false: palette.border, true: palette.sage }}
              thumbColor="#FFFFFF"
            />
          </View>

          {bgSyncSettings.enabled ? (
            <>
              <View className="flex-row flex-wrap gap-2">
                {([15, 30, 60, 120, 360] as const).map((mins) => (
                  <Chip
                    key={mins}
                    label={mins < 60 ? `${mins}m` : `${mins / 60}h`}
                    selected={bgSyncSettings.intervalMinutes === mins}
                    onPress={() =>
                      void updateBgSyncSettings((prev) => ({
                        ...prev,
                        intervalMinutes: mins,
                      }))
                    }
                  />
                ))}
              </View>
              {bgSyncStatus.status === "error" && bgSyncStatus.error ? (
                <Text variant="caption" className="text-danger">
                  Last background error: {bgSyncStatus.error}
                </Text>
              ) : null}
              {!notificationPermissions.ignoringBatteryOptimizations ? (
                <Pressable
                  onPress={() => void openBatterySettings()}
                  className="flex-row items-center justify-between gap-2 rounded-xl border border-border bg-elevated px-3 py-2 active:opacity-80"
                >
                  <Text variant="caption" className="flex-1 text-secondary">
                    Allow unrestricted battery for reliable background sync.
                  </Text>
                  <Text className="text-xs font-semibold text-sage">Settings</Text>
                </Pressable>
              ) : null}
            </>
          ) : null}
        </View>

        <Button
          label={isSyncing ? syncStage || "Syncing..." : "Sync Now"}
          variant="sage"
          size="md"
          loading={isSyncing}
          onPress={() => void handleSyncNow()}
        />

        {outbox.length > 0 ? (
          <View className="gap-2 border-t border-border pt-3">
            <Text variant="label">Queued Changes ({outbox.length})</Text>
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
          <Text variant="caption">All changes synced.</Text>
        )}
      </Card>

      <Text variant="caption" className="text-center">
        LARPer Companion v{appVersion}
      </Text>

      {/* QR Code Scanner Modal */}
      <Modal
        visible={scannerOpen}
        animationType="slide"
        onRequestClose={() => {
          setTorchOn(false);
          setScannerOpen(false);
        }}
      >
        <View className="flex-1 bg-black">
          <CameraView
            style={{ flex: 1 }}
            facing="back"
            enableTorch={torchOn}
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={(res) => void handleBarcodeScanned(res)}
          />
          <View className="absolute inset-x-0 top-12 flex-row items-center justify-between px-5">
            <View className="rounded-full bg-black/75 px-4 py-2">
              <Text className="text-sm font-semibold text-white">
                Point camera at laptop terminal QR
              </Text>
            </View>
            <View className="flex-row items-center gap-2">
              <Pressable
                onPress={() => setTorchOn((v) => !v)}
                className="h-10 w-10 items-center justify-center rounded-full bg-black/75"
              >
                <Flashlight size={18} color={torchOn ? palette.amber : "#FFFFFF"} />
              </Pressable>
              <Pressable
                onPress={() => {
                  setTorchOn(false);
                  setScannerOpen(false);
                }}
                className="h-10 w-10 items-center justify-center rounded-full bg-black/75"
              >
                <X size={20} color="#FFFFFF" />
              </Pressable>
            </View>
          </View>

          <View className="pointer-events-none absolute inset-0 items-center justify-center gap-4">
            <View className="h-64 w-64 rounded-3xl border-2 border-white/85" />
            {scannerHint ? (
              <View className="rounded-full bg-amber px-4 py-1.5">
                <Text className="text-xs font-semibold text-white">{scannerHint}</Text>
              </View>
            ) : null}
          </View>

          <View className="absolute inset-x-6 bottom-12 items-center gap-3">
            <Text className="text-center text-xs text-white/80">
              Run the pairing command on your laptop to display the QR code
            </Text>
            <Pressable
              onPress={() => void handlePastePairing()}
              className="flex-row items-center gap-2 rounded-full bg-white/15 px-4 py-2.5"
            >
              <ClipboardPaste size={15} color="#FFFFFF" />
              <Text className="text-xs font-semibold text-white">
                Paste Pairing URI instead
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}
