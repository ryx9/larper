import "../global.css";

import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React from "react";

import { AppProvider, useApp } from "@/providers/AppProvider";

function RootNavigator() {
  const { themeMode, palette } = useApp();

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
