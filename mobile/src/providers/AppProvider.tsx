import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as Network from "expo-network";
import { colorScheme } from "nativewind";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState, View } from "react-native";

import { LarperApiClient } from "@/api/client";
import {
  type ConnectionSettings,
  loadConnectionSettings,
  loadThemePreference,
  saveConnectionSettings,
  saveThemePreference,
} from "@/api/credentials";
import { parsePairingPayload } from "@/api/pairing";
import { LarperRepository } from "@/db/repository";
import { getMobileDatabase } from "@/db/storage";
import {
  cancelAllAndroidNotifications,
  getAndroidNotificationPermissions,
  openAndroidBatterySettings,
  openAndroidExactAlarmSettings,
  openAndroidNotificationSettings,
  requestAndroidNotificationPermission,
  sendAndroidTestNotification,
  syncAndroidNotificationSchedule,
  triggerAndroidBackgroundSyncNow,
} from "@/notifications/nativeBridge";
import {
  buildNotificationSchedulePayload,
  loadNotificationSettings,
  saveNotificationSettings,
} from "@/notifications/scheduler";
import {
  type BackgroundSyncSettings,
  type BackgroundSyncStatusInfo,
  DEFAULT_BACKGROUND_SYNC_SETTINGS,
  DEFAULT_NOTIFICATION_SETTINGS,
  type NotificationPermissionStatus,
  type NotificationSettings,
} from "@/notifications/types";
import {
  loadBackgroundSyncSettings,
  loadBackgroundSyncStatus,
  registerBackgroundSyncAsync,
  saveBackgroundSyncSettings,
} from "@/sync/backgroundSync";
import { SyncEngine, type SyncRunSummary } from "@/sync/syncEngine";
import { PALETTES, type ThemeMode, type ThemePalette } from "@/theme/tokens";
import type {
  NoteType,
  OutboxOperation,
  SyncConflict,
  TaskPriority,
} from "@/types/api";
import {
  consumePendingWidgetActions,
  fetchAndroidSystemPalette,
  pushWidgetSnapshotToAndroid,
} from "@/widgets/nativeBridge";
import {
  buildWidgetSnapshot,
  DEFAULT_WIDGET_CONFIGS,
  loadWidgetConfigs,
  saveWidgetConfigs,
} from "@/widgets/store";
import type {
  AllWidgetConfigs,
  SystemDynamicPalette,
  WidgetSyncSnapshot,
} from "@/widgets/types";

interface AppContextValue {
  ready: boolean;
  initError: string | null;
  cachedCounts: { notes: number; tasks: number };
  repository: LarperRepository | null;
  client: LarperApiClient | null;
  settings: ConnectionSettings;
  isConfigured: boolean;
  isNetworkConnected: boolean;
  isServerReachable: boolean;
  isSyncing: boolean;
  syncStage: string | null;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  pendingCount: number;
  outbox: OutboxOperation[];
  conflicts: SyncConflict[];
  themeMode: ThemeMode;
  palette: ThemePalette;
  dataVersion: number;
  widgetConfigs: AllWidgetConfigs;
  widgetSnapshot: WidgetSyncSnapshot | null;
  systemDynamicPalette: SystemDynamicPalette | null;
  notificationSettings: NotificationSettings;
  notificationPermissions: NotificationPermissionStatus;
  bgSyncSettings: BackgroundSyncSettings;
  bgSyncStatus: BackgroundSyncStatusInfo;
  setThemeMode: (mode: ThemeMode) => Promise<void>;
  updateWidgetConfigs: (
    updater:
      | AllWidgetConfigs
      | ((prev: AllWidgetConfigs) => AllWidgetConfigs)
  ) => Promise<void>;
  refreshSystemDynamicPalette: () => Promise<SystemDynamicPalette | null>;
  updateNotificationSettings: (
    updater:
      | NotificationSettings
      | ((prev: NotificationSettings) => NotificationSettings)
  ) => Promise<void>;
  refreshNotificationPermissions: () => Promise<NotificationPermissionStatus>;
  requestNotificationPermission: () => Promise<boolean>;
  openExactAlarmSettings: () => Promise<void>;
  openBatterySettings: () => Promise<void>;
  openNotificationSettings: () => Promise<void>;
  sendTestNotification: () => Promise<boolean>;
  updateBgSyncSettings: (
    updater:
      | BackgroundSyncSettings
      | ((prev: BackgroundSyncSettings) => BackgroundSyncSettings)
  ) => Promise<void>;
  refreshBgSyncStatus: () => Promise<void>;
  triggerBackgroundSyncNow: () => Promise<boolean>;
  applyPairingPayload: (rawPayload: string) => Promise<{
    ok: boolean;
    message: string;
  }>;
  updateConnectionSettings: (next: ConnectionSettings) => Promise<{
    ok: boolean;
    message: string;
  }>;
  testServerConnection: (override?: ConnectionSettings) => Promise<{
    ok: boolean;
    message: string;
  }>;
  triggerSync: (options?: {
    ignoreBackoff?: boolean;
    pullRemote?: boolean;
    forcePull?: boolean;
    silent?: boolean;
  }) => Promise<SyncRunSummary | null>;
  refreshLocalState: () => Promise<void>;
  createNote: (input: {
    title: string;
    content: string;
    noteType?: NoteType;
  }) => Promise<string>;
  updateNote: (
    idOrLocalId: string | number,
    input: { title?: string; content?: string }
  ) => Promise<void>;
  deleteNote: (idOrLocalId: string | number) => Promise<void>;
  markNoteOpened: (localId: string) => Promise<void>;
  createTask: (input: {
    title: string;
    dueDate?: string | null;
    priority?: TaskPriority | null;
    tags?: string[];
    recurrence?: string | null;
    noteLocalId?: string | null;
    noteId?: number | null;
    filePath?: string | null;
  }) => Promise<string>;
  updateTask: (
    idOrLocalId: string | number,
    updates: {
      title?: string;
      is_done?: boolean;
      due_date?: string | null;
      priority?: TaskPriority | null;
      tags?: string[];
      recurrence?: string | null;
    }
  ) => Promise<void>;
  toggleTaskComplete: (
    idOrLocalId: string | number,
    explicitDone?: boolean
  ) => Promise<void>;
  deleteTask: (idOrLocalId: string | number) => Promise<void>;
  resolveConflictKeepMine: (conflictId: string) => Promise<void>;
  resolveConflictUseServer: (conflictId: string) => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 15_000,
    },
  },
});

function applyNativeWindColorScheme(mode: ThemeMode): void {
  try {
    colorScheme.set(mode);
  } catch {
    // Fallback gracefully if NativeWind darkMode flag is not initialized yet
  }
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [cachedCounts, setCachedCounts] = useState<{ notes: number; tasks: number }>({
    notes: 0,
    tasks: 0,
  });
  const [repository, setRepository] = useState<LarperRepository | null>(null);
  const [settings, setSettings] = useState<ConnectionSettings>({
    serverUrl: "",
    apiToken: "",
  });
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const [themeMode, setThemeModeState] = useState<ThemeMode>("dark");
  const [isNetworkConnected, setIsNetworkConnected] = useState(true);
  const [isServerReachable, setIsServerReachable] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncStage, setSyncStage] = useState<string | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [lastSyncError, setLastSyncError] = useState<string | null>(null);
  const [outbox, setOutbox] = useState<OutboxOperation[]>([]);
  const outboxRef = useRef<OutboxOperation[]>(outbox);
  outboxRef.current = outbox;
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [dataVersion, setDataVersion] = useState(0);
  const [appStateStatus, setAppStateStatus] = useState(AppState.currentState);
  const [widgetConfigs, setWidgetConfigs] = useState<AllWidgetConfigs>(
    DEFAULT_WIDGET_CONFIGS
  );
  const widgetConfigsRef = useRef(widgetConfigs);
  widgetConfigsRef.current = widgetConfigs;

  const [widgetSnapshot, setWidgetSnapshot] = useState<WidgetSyncSnapshot | null>(
    null
  );
  const [systemDynamicPalette, setSystemDynamicPalette] =
    useState<SystemDynamicPalette | null>(null);
  const [notificationSettings, setNotificationSettings] = useState<NotificationSettings>(
    DEFAULT_NOTIFICATION_SETTINGS
  );
  const notifSettingsRef = useRef(notificationSettings);
  notifSettingsRef.current = notificationSettings;

  const [notificationPermissions, setNotificationPermissions] =
    useState<NotificationPermissionStatus>({
      notificationsGranted: true,
      exactAlarmsAllowed: true,
      ignoringBatteryOptimizations: true,
    });

  const [bgSyncSettings, setBgSyncSettings] = useState<BackgroundSyncSettings>(
    DEFAULT_BACKGROUND_SYNC_SETTINGS
  );
  const bgSyncSettingsRef = useRef(bgSyncSettings);
  bgSyncSettingsRef.current = bgSyncSettings;

  const [bgSyncStatus, setBgSyncStatus] = useState<BackgroundSyncStatusInfo>({
    lastRunAt: null,
    status: "idle",
    summary: null,
    error: null,
    registered: false,
  });

  const suppressAutoSyncOnceRef = useRef(false);
  const didInitRef = useRef(false);
  const lastNetworkConnectedRef = useRef<boolean | null>(null);
  const lastAppStateRef = useRef(AppState.currentState);

  const client = useMemo(() => {
    if (!settings.serverUrl) return null;
    return new LarperApiClient({
      baseUrl: settings.serverUrl,
      apiToken: settings.apiToken,
    });
  }, [settings.serverUrl, settings.apiToken]);

  const clientRef = useRef<LarperApiClient | null>(client);
  clientRef.current = client;

  const repoRef = useRef<LarperRepository | null>(repository);
  repoRef.current = repository;

  const refreshLocalState = useCallback(async () => {
    const repo = repoRef.current;
    if (!repo) return;
    try {
      const [ops, confs, meta, counts] = await Promise.all([
        repo.listOutboxOperations(),
        repo.listConflicts(),
        repo.getAllSyncMetadata(),
        repo.countCachedEntities(),
      ]);
      setOutbox(ops);
      setConflicts(confs);
      setLastSyncAt(meta.last_sync_at || null);
      setLastSyncError(meta.last_sync_error || null);
      setCachedCounts(counts);
      setDataVersion((v) => v + 1);
    } catch (err) {
      console.error("Failed to refresh local state:", err);
    }
  }, []);

  const refreshSyncStatusOnly = useCallback(async () => {
    const repo = repoRef.current;
    if (!repo) return;
    try {
      const [meta, counts] = await Promise.all([
        repo.getAllSyncMetadata(),
        repo.countCachedEntities(),
      ]);
      setLastSyncAt(meta.last_sync_at || null);
      setLastSyncError(meta.last_sync_error || null);
      setCachedCounts(counts);
    } catch (err) {
      console.error("Failed to refresh sync status:", err);
    }
  }, []);

  const syncEngine = useMemo(() => {
    if (!repository) return null;
    return new SyncEngine({
      repository,
      getClient: () => clientRef.current,
      onProgress: (stage) => {
        setSyncStage(stage);
      },
      isNetworkAvailable: async () => {
        try {
          const st = await Promise.race([
            Network.getNetworkStateAsync(),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 3_000)),
          ]);
          if (!st) return true;
          // Over Tailscale VPN on Android, isInternetReachable can report false
          // even while private ts.net hosts are directly reachable.
          const connected = st.isConnected !== false;
          setIsNetworkConnected(connected);
          return connected;
        } catch {
          return true;
        }
      },
    });
  }, [repository]);

  const syncEngineRef = useRef<SyncEngine | null>(syncEngine);
  syncEngineRef.current = syncEngine;

  const pushDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const drainPendingWidgetActions = useCallback(async () => {
    const repo = repoRef.current;
    if (!repo) return { mutated: false, forcePull: false };
    const actions = await consumePendingWidgetActions();
    if (actions.length === 0) return { mutated: false, forcePull: false };

    let mutated = false;
    let forcePull = false;
    for (const action of actions) {
      try {
        if (action.type === "toggle") {
          await repo.toggleTaskCompleteOffline(action.localId, action.isDone);
          mutated = true;
        } else if (action.type === "snooze_today") {
          await repo.rescheduleTaskTodayOffline(action.localId);
          mutated = true;
        } else if (action.type === "snooze_tomorrow") {
          await repo.rescheduleTaskTomorrowOffline(action.localId);
          mutated = true;
        } else if (action.type === "sync_now") {
          forcePull = true;
        }
      } catch {
        // Task might no longer exist locally
      }
    }
    return { mutated, forcePull };
  }, []);

  const triggerSync = useCallback(
    async (options?: {
      ignoreBackoff?: boolean;
      pullRemote?: boolean;
      forcePull?: boolean;
      silent?: boolean;
    }) => {
      const engine = syncEngineRef.current;
      if (!engine) return null;

      if (pushDebounceRef.current) {
        clearTimeout(pushDebounceRef.current);
        pushDebounceRef.current = null;
      }

      const isSilent = Boolean(options?.silent);
      if (!isSilent) {
        setIsSyncing(true);
        setSyncStage("Starting sync...");
      }
      try {
        const widgetResult = await drainPendingWidgetActions();
        const res = await engine.syncAll({
          ignoreBackoff: Boolean(
            options?.ignoreBackoff || widgetResult.forcePull || widgetResult.mutated
          ),
          pullRemote: options?.pullRemote,
          forcePull: Boolean(options?.forcePull || widgetResult.forcePull),
        });
        if (res.skippedReason === "offline" || res.error) {
          setIsServerReachable(false);
        } else if (!res.skippedReason) {
          setIsServerReachable(true);
        }

        const hasDataChanges =
          widgetResult.mutated ||
          res.pushed > 0 ||
          res.conflicts > 0 ||
          res.rejected > 0 ||
          res.pulledNotes > 0 ||
          res.pulledTasks > 0;

        if (!isSilent || hasDataChanges) {
          await refreshLocalState();
          if (hasDataChanges) {
            await queryClient.invalidateQueries();
          }
        } else {
          await refreshSyncStatusOnly();
        }
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Sync failed";
        setIsServerReachable(false);
        setLastSyncError(msg);
        return {
          pushed: 0,
          conflicts: 0,
          rejected: 0,
          pulledNotes: 0,
          pulledTasks: 0,
          error: msg,
        };
      } finally {
        if (!isSilent) {
          setIsSyncing(false);
          setSyncStage(null);
        }
      }
    },
    [drainPendingWidgetActions, refreshLocalState, refreshSyncStatusOnly]
  );

  const schedulePushSync = useCallback(() => {
    if (pushDebounceRef.current) {
      clearTimeout(pushDebounceRef.current);
    }
    pushDebounceRef.current = setTimeout(() => {
      pushDebounceRef.current = null;
      void triggerSync({ ignoreBackoff: true, pullRemote: false, silent: true });
    }, 50);
  }, [triggerSync]);

  useEffect(() => {
    return () => {
      if (pushDebounceRef.current) {
        clearTimeout(pushDebounceRef.current);
        pushDebounceRef.current = null;
      }
    };
  }, []);

  const processNativeWidgetToggles = useCallback(async () => {
    const result = await drainPendingWidgetActions();
    if (!result.mutated && !result.forcePull) return false;
    if (result.mutated) {
      await refreshLocalState();
    }
    if (clientRef.current) {
      void triggerSync({
        ignoreBackoff: true,
        pullRemote: result.forcePull,
        forcePull: result.forcePull,
        silent: true,
      });
    }
    return true;
  }, [drainPendingWidgetActions, refreshLocalState, triggerSync]);

  const refreshSystemDynamicPalette = useCallback(async () => {
    const pal = await fetchAndroidSystemPalette();
    setSystemDynamicPalette(pal);
    return pal;
  }, []);

  const refreshNotificationPermissions = useCallback(async () => {
    const perms = await getAndroidNotificationPermissions();
    setNotificationPermissions(perms);
    return perms;
  }, []);

  const refreshBgSyncStatus = useCallback(async () => {
    const repo = repoRef.current;
    if (!repo) return;
    try {
      const info = await loadBackgroundSyncStatus(repo);
      setBgSyncStatus(info);
    } catch {
      // Ignore transient status lookup failures
    }
  }, []);

  // Initialize SQLite, SecureStore settings, Widget configs, and Theme once on mount
  useEffect(() => {
    let mounted = true;
    void (async () => {
      try {
        const [db, loadedSettings, loadedTheme, sysPal] = await Promise.all([
          getMobileDatabase(),
          loadConnectionSettings(),
          loadThemePreference(),
          fetchAndroidSystemPalette(),
        ]);
        if (!mounted) return;
        const repo = new LarperRepository(db);
        repoRef.current = repo;
        setRepository(repo);
        setSettings(loadedSettings);
        setThemeModeState(loadedTheme);
        applyNativeWindColorScheme(loadedTheme);
        setSystemDynamicPalette(sysPal);

        const [
          ops,
          confs,
          meta,
          loadedWidgetConfigs,
          counts,
          loadedNotifSettings,
          loadedBgSettings,
          loadedBgStatus,
          notifPerms,
        ] = await Promise.all([
          repo.listOutboxOperations(),
          repo.listConflicts(),
          repo.getAllSyncMetadata(),
          loadWidgetConfigs(repo),
          repo.countCachedEntities(),
          loadNotificationSettings(repo),
          loadBackgroundSyncSettings(repo),
          loadBackgroundSyncStatus(repo),
          getAndroidNotificationPermissions(),
        ]);
        if (!mounted) return;
        setOutbox(ops);
        setConflicts(confs);
        setLastSyncAt(meta.last_sync_at || null);
        setLastSyncError(meta.last_sync_error || null);
        setWidgetConfigs(loadedWidgetConfigs);
        setCachedCounts(counts);
        setNotificationSettings(loadedNotifSettings);
        setBgSyncSettings(loadedBgSettings);
        setBgSyncStatus(loadedBgStatus);
        setNotificationPermissions(notifPerms);
        setInitError(null);

        await processNativeWidgetToggles();
        const registered = await registerBackgroundSyncAsync({
          enabled: loadedBgSettings.enabled,
          intervalMinutes: loadedBgSettings.intervalMinutes,
          repository: repo,
        });
        if (mounted) {
          setBgSyncStatus((prev) => ({ ...prev, registered }));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to initialize local database";
        console.error("Failed to initialize AppProvider:", err);
        if (mounted) {
          setInitError(msg);
        }
      } finally {
        if (mounted) {
          didInitRef.current = true;
          setReady(true);
        }
      }
    })();
    return () => {
      mounted = false;
    };
    // Intentionally run once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep Android home screen widgets in sync with SQLite & customizations
  useEffect(() => {
    if (!ready || !repository) return;
    let active = true;
    void (async () => {
      try {
        const snap = await buildWidgetSnapshot(repository, widgetConfigs, themeMode, {
          lastSyncAt,
          isOnline: isNetworkConnected && (isServerReachable || !settings.serverUrl),
        });
        if (!active) return;
        setWidgetSnapshot(snap);
        await pushWidgetSnapshotToAndroid(snap);
      } catch (err) {
        console.error("Failed to update widget snapshot:", err);
      }
    })();
    return () => {
      active = false;
    };
  }, [
    ready,
    repository,
    widgetConfigs,
    themeMode,
    dataVersion,
    lastSyncAt,
    isNetworkConnected,
    isServerReachable,
    settings.serverUrl,
  ]);

  // Keep Android due-task notification alarms synchronized with local SQLite & settings
  useEffect(() => {
    if (!ready || !repository) return;
    let active = true;
    void (async () => {
      try {
        if (!notificationSettings.enabled) {
          await cancelAllAndroidNotifications();
          return;
        }
        const allTasks = await repository.listTasks({ status: "all" });
        if (!active) return;
        const payload = buildNotificationSchedulePayload(allTasks, notificationSettings);
        await syncAndroidNotificationSchedule(payload);
      } catch (err) {
        console.error("Failed to sync notification schedule:", err);
      }
    })();
    return () => {
      active = false;
    };
  }, [ready, repository, notificationSettings, dataVersion]);

  // Trigger initial sync once ready & configured
  useEffect(() => {
    if (ready && settings.serverUrl && syncEngine) {
      if (suppressAutoSyncOnceRef.current) {
        suppressAutoSyncOnceRef.current = false;
        return;
      }
      void triggerSync({ ignoreBackoff: true, pullRemote: true, forcePull: true });
    }
  }, [ready, settings.serverUrl, syncEngine, triggerSync]);

  // Listen to AppState foregrounding
  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState) => {
      const prevState = lastAppStateRef.current;
      lastAppStateRef.current = nextState;
      setAppStateStatus(nextState);
      if (nextState === "active" && prevState !== "active") {
        void refreshSystemDynamicPalette();
        void refreshNotificationPermissions();
        void refreshBgSyncStatus();
        void processNativeWidgetToggles();
        if (clientRef.current) {
          void triggerSync({
            ignoreBackoff: true,
            pullRemote: true,
            forcePull: false,
            silent: true,
          });
        }
      } else if (nextState !== "active" && prevState === "active") {
        const hadPendingTimer = Boolean(pushDebounceRef.current);
        if (pushDebounceRef.current) {
          clearTimeout(pushDebounceRef.current);
          pushDebounceRef.current = null;
        }
        const hasPendingOps = outboxRef.current.some((op) => op.status !== "conflict");
        if ((hadPendingTimer || hasPendingOps) && clientRef.current) {
          void triggerSync({
            ignoreBackoff: true,
            pullRemote: false,
            silent: true,
          });
          void triggerAndroidBackgroundSyncNow();
        }
      }
    });
    return () => sub.remove();
  }, [
    triggerSync,
    processNativeWidgetToggles,
    refreshSystemDynamicPalette,
    refreshNotificationPermissions,
    refreshBgSyncStatus,
  ]);

  // Listen to Expo Network connectivity transitions (ignore redundant VPN capability events)
  useEffect(() => {
    const sub = Network.addNetworkStateListener((state) => {
      const online = state.isConnected !== false;
      const wasOnline = lastNetworkConnectedRef.current;
      lastNetworkConnectedRef.current = online;
      setIsNetworkConnected(online);
      if (online && wasOnline === false && clientRef.current) {
        void triggerSync({
          ignoreBackoff: true,
          pullRemote: true,
          forcePull: false,
          silent: true,
        });
      } else if (!online) {
        setIsServerReachable(false);
      }
    });
    return () => sub.remove();
  }, [triggerSync]);

  // Smooth foreground delta sync every 15s while app is active
  useEffect(() => {
    if (!ready || !settings.serverUrl || appStateStatus !== "active") return;

    const timer = setInterval(() => {
      void triggerSync({
        ignoreBackoff: false,
        pullRemote: true,
        forcePull: false,
        silent: true,
      });
    }, 15_000);
    return () => clearInterval(timer);
  }, [ready, settings.serverUrl, appStateStatus, triggerSync]);

  // Background retry timer for operations waiting on backoff
  useEffect(() => {
    if (!ready || !settings.serverUrl || !isNetworkConnected) return;
    const hasRetryPending = outbox.some((op) => op.status === "retry_wait" || op.status === "pending");
    if (!hasRetryPending) return;

    const timer = setInterval(() => {
      void triggerSync({
        ignoreBackoff: false,
        pullRemote: false,
        silent: true,
      });
    }, 5_000);
    return () => clearInterval(timer);
  }, [ready, settings.serverUrl, isNetworkConnected, outbox, triggerSync]);

  const setThemeMode = useCallback(async (mode: ThemeMode) => {
    setThemeModeState(mode);
    applyNativeWindColorScheme(mode);
    await saveThemePreference(mode);
  }, []);

  const updateWidgetConfigs = useCallback(
    async (
      updater:
        | AllWidgetConfigs
        | ((prev: AllWidgetConfigs) => AllWidgetConfigs)
    ) => {
      const next =
        typeof updater === "function" ? updater(widgetConfigsRef.current) : updater;
      widgetConfigsRef.current = next;
      setWidgetConfigs(next);
      const repo = repoRef.current;
      if (repo) {
        try {
          await saveWidgetConfigs(repo, next);
        } catch (err) {
          console.error("Failed to save widget configs:", err);
        }
      }
    },
    []
  );

  const testServerConnection = useCallback(async (override?: ConnectionSettings) => {
    const target = override ?? settingsRef.current;
    if (!target.serverUrl.trim()) {
      return { ok: false, message: "Enter your laptop's Tailscale Serve HTTPS URL." };
    }
    const probeClient = new LarperApiClient({
      baseUrl: target.serverUrl,
      apiToken: target.apiToken,
    });
    try {
      const health = await probeClient.health();
      if (health.auth_required) {
        // Verify token on authenticated endpoint
        await probeClient.getSyncStatus();
      }
      setIsServerReachable(true);
      return {
        ok: true,
        message: `Connected (${health.note_count} notes, ${health.active_task_count} active tasks)`,
      };
    } catch (err) {
      setIsServerReachable(false);
      return {
        ok: false,
        message: err instanceof Error ? err.message : "Could not reach server",
      };
    }
  }, []);

  const updateConnectionSettings = useCallback(
    async (next: ConnectionSettings) => {
      const prevUrl = settingsRef.current.serverUrl;
      const saved = await saveConnectionSettings(next);
      if (saved.serverUrl && saved.serverUrl !== prevUrl) {
        suppressAutoSyncOnceRef.current = true;
      }
      setSettings(saved);
      if (saved.serverUrl) {
        clientRef.current = new LarperApiClient({
          baseUrl: saved.serverUrl,
          apiToken: saved.apiToken,
        });
        const probe = await testServerConnection(saved);
        if (!probe.ok) {
          return { ok: false, message: probe.message };
        }
        const syncRes = await triggerSync({
          ignoreBackoff: true,
          pullRemote: true,
          forcePull: true,
        });
        if (syncRes?.error) {
          return {
            ok: false,
            message: `Reachable, but sync failed: ${syncRes.error}`,
          };
        }
        if (syncRes?.rejectionError) {
          return {
            ok: true,
            message: `Synced ${syncRes.pulledNotes} notes & ${syncRes.pulledTasks} tasks (warning: ${syncRes.rejectionError})`,
          };
        }
        return {
          ok: true,
          message: `Synced ${syncRes?.pulledNotes ?? 0} notes & ${syncRes?.pulledTasks ?? 0} tasks`,
        };
      }
      setIsServerReachable(false);
      return { ok: false, message: "Enter your laptop's Tailscale Serve HTTPS URL." };
    },
    [testServerConnection, triggerSync]
  );

  const applyPairingPayload = useCallback(
    async (rawPayload: string) => {
      const parsed = parsePairingPayload(rawPayload);
      if (!parsed) {
        return {
          ok: false,
          message:
            "Unrecognized QR code. Expected a LARPer pairing QR (larper://pair?...).",
        };
      }
      const nextSettings: ConnectionSettings = {
        serverUrl: parsed.serverUrl,
        apiToken: parsed.apiToken || settingsRef.current.apiToken,
      };
      const result = await updateConnectionSettings(nextSettings);
      const label = parsed.hostName ? ` (${parsed.hostName})` : "";
      if (result.ok) {
        return {
          ok: true,
          message: `Paired with ${parsed.serverUrl}${label} • ${result.message}`,
        };
      }
      if (!nextSettings.apiToken) {
        return {
          ok: false,
          message: `Saved ${parsed.serverUrl}. Scan a pairing QR that includes an access token.`,
        };
      }
      return {
        ok: false,
        message: `Saved pairing for ${parsed.serverUrl}: ${result.message}`,
      };
    },
    [updateConnectionSettings]
  );

  const createNote = useCallback(
    async (input: { title: string; content: string; noteType?: NoteType }) => {
      const repo = repoRef.current;
      if (!repo) throw new Error("Database not initialized");
      const { note } = await repo.createNoteOffline(input);
      await refreshLocalState();
      schedulePushSync();
      return note.local_id;
    },
    [refreshLocalState, schedulePushSync]
  );

  const updateNote = useCallback(
    async (
      idOrLocalId: string | number,
      input: { title?: string; content?: string }
    ) => {
      const repo = repoRef.current;
      if (!repo) throw new Error("Database not initialized");
      await repo.updateNoteOffline(idOrLocalId, input);
      await refreshLocalState();
      schedulePushSync();
    },
    [refreshLocalState, schedulePushSync]
  );

  const deleteNote = useCallback(
    async (idOrLocalId: string | number) => {
      const repo = repoRef.current;
      if (!repo) throw new Error("Database not initialized");
      await repo.deleteNoteOffline(idOrLocalId);
      await refreshLocalState();
      schedulePushSync();
    },
    [refreshLocalState, schedulePushSync]
  );

  const markNoteOpened = useCallback(
    async (localId: string) => {
      const repo = repoRef.current;
      if (!repo) return;
      await repo.markNoteOpened(localId);
      await refreshLocalState();
    },
    [refreshLocalState]
  );

  const createTask = useCallback(
    async (input: {
      title: string;
      dueDate?: string | null;
      priority?: TaskPriority | null;
      tags?: string[];
      recurrence?: string | null;
      noteLocalId?: string | null;
      noteId?: number | null;
      filePath?: string | null;
    }) => {
      const repo = repoRef.current;
      if (!repo) throw new Error("Database not initialized");
      const { task } = await repo.createTaskOffline(input);
      await refreshLocalState();
      schedulePushSync();
      return task.local_id;
    },
    [refreshLocalState, schedulePushSync]
  );

  const updateTask = useCallback(
    async (
      idOrLocalId: string | number,
      updates: {
        title?: string;
        is_done?: boolean;
        due_date?: string | null;
        priority?: TaskPriority | null;
        tags?: string[];
        recurrence?: string | null;
      }
    ) => {
      const repo = repoRef.current;
      if (!repo) throw new Error("Database not initialized");
      await repo.updateTaskOffline(idOrLocalId, updates);
      await refreshLocalState();
      schedulePushSync();
    },
    [refreshLocalState, schedulePushSync]
  );

  const toggleTaskComplete = useCallback(
    async (idOrLocalId: string | number, explicitDone?: boolean) => {
      const repo = repoRef.current;
      if (!repo) throw new Error("Database not initialized");
      await repo.toggleTaskCompleteOffline(idOrLocalId, explicitDone);
      await refreshLocalState();
      schedulePushSync();
    },
    [refreshLocalState, schedulePushSync]
  );

  const deleteTask = useCallback(
    async (idOrLocalId: string | number) => {
      const repo = repoRef.current;
      if (!repo) throw new Error("Database not initialized");
      await repo.deleteTaskOffline(idOrLocalId);
      await refreshLocalState();
      schedulePushSync();
    },
    [refreshLocalState, schedulePushSync]
  );

  const resolveConflictKeepMine = useCallback(
    async (conflictId: string) => {
      const repo = repoRef.current;
      if (!repo) return;
      await repo.resolveConflictKeepMine(conflictId);
      await refreshLocalState();
      void triggerSync({ ignoreBackoff: true, pullRemote: true });
    },
    [refreshLocalState, triggerSync]
  );

  const resolveConflictUseServer = useCallback(
    async (conflictId: string) => {
      const repo = repoRef.current;
      if (!repo) return;
      await repo.resolveConflictUseServer(conflictId);
      await refreshLocalState();
    },
    [refreshLocalState]
  );

  const updateNotificationSettings = useCallback(
    async (
      updater:
        | NotificationSettings
        | ((prev: NotificationSettings) => NotificationSettings)
    ) => {
      const next =
        typeof updater === "function" ? updater(notifSettingsRef.current) : updater;
      notifSettingsRef.current = next;
      setNotificationSettings(next);
      const repo = repoRef.current;
      if (repo) {
        try {
          const saved = await saveNotificationSettings(repo, next);
          notifSettingsRef.current = saved;
          setNotificationSettings(saved);
        } catch (err) {
          console.error("Failed to save notification settings:", err);
        }
      }
    },
    []
  );

  const requestNotificationPermission = useCallback(async () => {
    const granted = await requestAndroidNotificationPermission();
    await refreshNotificationPermissions();
    return granted;
  }, [refreshNotificationPermissions]);

  const openExactAlarmSettings = useCallback(async () => {
    await openAndroidExactAlarmSettings();
  }, []);

  const openBatterySettings = useCallback(async () => {
    await openAndroidBatterySettings();
  }, []);

  const openNotificationSettings = useCallback(async () => {
    await openAndroidNotificationSettings();
  }, []);

  const sendTestNotification = useCallback(async () => {
    return sendAndroidTestNotification();
  }, []);

  const updateBgSyncSettings = useCallback(
    async (
      updater:
        | BackgroundSyncSettings
        | ((prev: BackgroundSyncSettings) => BackgroundSyncSettings)
    ) => {
      const next =
        typeof updater === "function" ? updater(bgSyncSettingsRef.current) : updater;
      bgSyncSettingsRef.current = next;
      setBgSyncSettings(next);
      const repo = repoRef.current;
      if (repo) {
        try {
          const saved = await saveBackgroundSyncSettings(repo, next);
          bgSyncSettingsRef.current = saved;
          setBgSyncSettings(saved);
          const registered = await registerBackgroundSyncAsync({
            enabled: saved.enabled,
            intervalMinutes: saved.intervalMinutes,
            forceReregister: true,
            repository: repo,
          });
          setBgSyncStatus((prev) => ({ ...prev, registered }));
        } catch (err) {
          console.error("Failed to save background sync settings:", err);
        }
      }
    },
    []
  );

  const triggerBackgroundSyncNow = useCallback(async () => {
    const ok = await triggerAndroidBackgroundSyncNow();
    if (!ok) {
      await triggerSync({ ignoreBackoff: true, pullRemote: true, forcePull: true });
    }
    return ok;
  }, [triggerSync]);

  const pendingCount = useMemo(
    () => outbox.filter((o) => o.status !== "conflict").length,
    [outbox]
  );

  const value = useMemo<AppContextValue>(
    () => ({
      ready,
      initError,
      cachedCounts,
      repository,
      client,
      settings,
      isConfigured: Boolean(settings.serverUrl),
      isNetworkConnected,
      isServerReachable,
      isSyncing,
      syncStage,
      lastSyncAt,
      lastSyncError,
      pendingCount,
      outbox,
      conflicts,
      themeMode,
      palette: PALETTES[themeMode],
      dataVersion,
      widgetConfigs,
      widgetSnapshot,
      systemDynamicPalette,
      notificationSettings,
      notificationPermissions,
      bgSyncSettings,
      bgSyncStatus,
      setThemeMode,
      updateWidgetConfigs,
      refreshSystemDynamicPalette,
      updateNotificationSettings,
      refreshNotificationPermissions,
      requestNotificationPermission,
      openExactAlarmSettings,
      openBatterySettings,
      openNotificationSettings,
      sendTestNotification,
      updateBgSyncSettings,
      refreshBgSyncStatus,
      triggerBackgroundSyncNow,
      applyPairingPayload,
      updateConnectionSettings,
      testServerConnection,
      triggerSync,
      refreshLocalState,
      createNote,
      updateNote,
      deleteNote,
      markNoteOpened,
      createTask,
      updateTask,
      toggleTaskComplete,
      deleteTask,
      resolveConflictKeepMine,
      resolveConflictUseServer,
    }),
    [
      ready,
      initError,
      cachedCounts,
      repository,
      client,
      settings,
      isNetworkConnected,
      isServerReachable,
      isSyncing,
      syncStage,
      lastSyncAt,
      lastSyncError,
      pendingCount,
      outbox,
      conflicts,
      themeMode,
      dataVersion,
      widgetConfigs,
      widgetSnapshot,
      systemDynamicPalette,
      notificationSettings,
      notificationPermissions,
      bgSyncSettings,
      bgSyncStatus,
      setThemeMode,
      updateWidgetConfigs,
      refreshSystemDynamicPalette,
      updateNotificationSettings,
      refreshNotificationPermissions,
      requestNotificationPermission,
      openExactAlarmSettings,
      openBatterySettings,
      openNotificationSettings,
      sendTestNotification,
      updateBgSyncSettings,
      refreshBgSyncStatus,
      triggerBackgroundSyncNow,
      applyPairingPayload,
      updateConnectionSettings,
      testServerConnection,
      triggerSync,
      refreshLocalState,
      createNote,
      updateNote,
      deleteNote,
      markNoteOpened,
      createTask,
      updateTask,
      toggleTaskComplete,
      deleteTask,
      resolveConflictKeepMine,
      resolveConflictUseServer,
    ]
  );

  return (
    <QueryClientProvider client={queryClient}>
      <AppContext.Provider value={value}>
        <View className={themeMode === "dark" ? "dark flex-1 bg-canvas" : "flex-1 bg-canvas"}>
          {children}
        </View>
      </AppContext.Provider>
    </QueryClientProvider>
  );
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error("useApp must be used inside AppProvider");
  }
  return ctx;
}
