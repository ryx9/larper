import { CameraView, useCameraPermissions } from "expo-camera";
import * as Clipboard from "expo-clipboard";
import Constants from "expo-constants";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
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
import { Alert, Modal, Pressable, ScrollView, View } from "react-native";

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
    setThemeMode,
    updateConnectionSettings,
    applyPairingPayload,
    testServerConnection,
    triggerSync,
  } = useApp();

  const appVersion = Constants.expoConfig?.version ?? "1.0.7";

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
            "Allow camera access to scan the QR code printed by `./scripts/start_tailscale_serve.sh` or `python api_server.py --pair`."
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
          "Copy the `larper://pair?...` URI from your laptop terminal first."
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
            Local Database Error
          </Text>
          <Text variant="caption">{initError}</Text>
        </Card>
      ) : null}

      {/* Tailscale Connection + QR Pairing */}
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

        {/* One-tap QR Pairing CTA */}
        <Pressable
          onPress={() => void handleOpenScanner()}
          className="flex-row items-center gap-3 rounded-2xl border border-sage/40 bg-sage-soft px-3.5 py-3 active:opacity-85"
        >
          <View className="h-10 w-10 items-center justify-center rounded-xl bg-sage">
            <QrCode size={20} color="#FFFFFF" />
          </View>
          <View className="flex-1">
            <Text className="font-semibold text-ink">Scan Laptop Pairing QR</Text>
            <Text variant="caption">
              Run `./scripts/start_tailscale_serve.sh` or `python api_server.py --pair` and scan the terminal QR
            </Text>
          </View>
        </Pressable>

        <Button
          label="Paste Pairing URI from Clipboard"
          variant="secondary"
          size="sm"
          icon={<ClipboardPaste size={14} color={palette.ink} />}
          onPress={() => void handlePastePairing()}
        />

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
          label="API Token (Bearer Secret)"
          value={apiToken}
          onChangeText={setApiToken}
          placeholder="larp_... (auto-filled by QR scan)"
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          hint="Stored encrypted in Android Keystore via expo-secure-store."
        />

        {/* Token Explanation Accordion */}
        <Pressable
          onPress={() => setShowTokenHelp((v) => !v)}
          className="flex-row items-center justify-between rounded-xl border border-border bg-elevated px-3 py-2"
        >
          <View className="flex-row items-center gap-2">
            <HelpCircle size={15} color={palette.sage} />
            <Text className="text-xs font-semibold text-ink">
              What is LARPER_API_TOKEN?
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
              • Tailscale encrypts your network tunnel, while the API token is an extra
              device secret required in the Authorization header so only paired devices
              can read or edit your notes.
            </Text>
            <Text variant="caption" className="leading-[18px] text-secondary">
              • On first run, your laptop automatically generates a random `larp_...`
              device token, stores only its SHA-256 hash in SQLite, and prints a pairing
              QR in your terminal (`python api_server.py --pair`).
            </Text>
            <Text variant="caption" className="leading-[18px] text-secondary">
              • Optionally you can still override it via `LARPER_API_TOKEN` env var.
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
            Customize cute Material You & pastel widgets for your Android launcher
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
              label="Mint"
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
              No active device tokens listed yet. Run `python api_server.py --pair` or tap Mint.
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
          <Text variant="caption">
            Cached locally: {cachedCounts.notes} notes • {cachedCounts.tasks} tasks
          </Text>
          <Text variant="caption">
            Auto-sync checks laptop changes every 15s while open and runs in Android
            background (~15m) over Tailscale.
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

        <Button
          label={isSyncing ? syncStage || "Syncing..." : "Sync Now"}
          variant="sage"
          size="md"
          loading={isSyncing}
          onPress={() => void handleSyncNow()}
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
              Run `./scripts/start_tailscale_serve.sh` or `python api_server.py --pair` on your laptop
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
