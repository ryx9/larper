import "../global.css";
import "@/sync/backgroundSync";

import * as Linking from "expo-linking";
import { Stack, useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React, { useEffect, useRef } from "react";
import { Alert } from "react-native";

import { AppProvider, useApp } from "@/providers/AppProvider";

function RootNavigator() {
  const router = useRouter();
  const { ready, themeMode, palette, applyPairingPayload } = useApp();
  const initialUrlHandledRef = useRef(false);

  useEffect(() => {
    if (!ready) return;

    const handleDeepLink = (rawUrl: string | null) => {
      if (!rawUrl || !rawUrl.toLowerCase().startsWith("larper://")) return;
      try {
        const parsed = new URL(rawUrl);
        const host = parsed.hostname.toLowerCase();
        const pathParts = parsed.pathname.split("/").filter(Boolean);

        if (host === "pair") {
          void (async () => {
            const res = await applyPairingPayload(rawUrl);
            router.push("/settings");
            Alert.alert(res.ok ? "Device Paired" : "Pairing Saved", res.message);
          })();
          return;
        }
        if (host === "capture") {
          const modeParam = parsed.searchParams.get("mode");
          const dueDateParam = parsed.searchParams.get("dueDate");
          const mode = modeParam === "task" ? "task" : "note";
          router.push({
            pathname: "/(tabs)/capture",
            params: dueDateParam ? { mode, dueDate: dueDateParam } : { mode },
          });
          return;
        }
        if (host === "ask") {
          router.push("/ask");
          return;
        }
        if (host === "widgets") {
          router.push("/widgets");
          return;
        }
        if (host === "note" && pathParts[0]) {
          router.push(`/note/${encodeURIComponent(pathParts[0])}`);
          return;
        }
        if (host === "task" && pathParts[0]) {
          router.push(`/task/${encodeURIComponent(pathParts[0])}`);
          return;
        }
        if (host === "tasks") {
          const viewParam = parsed.searchParams.get("view");
          const dateParam = parsed.searchParams.get("date");
          const params: Record<string, string> = {};
          if (viewParam === "calendar" || viewParam === "list") params.view = viewParam;
          if (dateParam) params.date = dateParam;
          router.push({ pathname: "/(tabs)/tasks", params });
          return;
        }
        if (host === "notes") {
          router.push("/(tabs)/notes");
          return;
        }
      } catch {
        // Ignore malformed deep links
      }
    };

    if (!initialUrlHandledRef.current) {
      initialUrlHandledRef.current = true;
      void Linking.getInitialURL().then(handleDeepLink);
    }
    const sub = Linking.addEventListener("url", (event) => handleDeepLink(event.url));
    return () => sub.remove();
  }, [ready, applyPairingPayload, router]);

  return (
    <>
      <StatusBar style={themeMode === "dark" ? "light" : "dark"} />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: palette.canvas },
          headerTintColor: palette.ink,
          headerShadowVisible: false,
          contentStyle: { backgroundColor: palette.canvas },
          headerTitleStyle: { fontWeight: "600", fontSize: 17 },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen
          name="note/[id]"
          options={{ title: "Note", headerBackTitle: "Back" }}
        />
        <Stack.Screen
          name="task/[id]"
          options={{ title: "Task", headerBackTitle: "Back" }}
        />
        <Stack.Screen
          name="ask"
          options={{ title: "Ask LARPer", headerBackTitle: "Back" }}
        />
        <Stack.Screen
          name="widgets"
          options={{ title: "Widget Studio", headerBackTitle: "Back" }}
        />
        <Stack.Screen
          name="settings"
          options={{ title: "Connection & Sync", headerBackTitle: "Back" }}
        />
      </Stack>
    </>
  );
}

export default function RootLayout() {
  return (
    <AppProvider>
      <RootNavigator />
    </AppProvider>
  );
}
