import { Tabs } from "expo-router";
import {
  CheckSquare,
  FileText,
  Home,
  Plus,
  Search,
} from "lucide-react-native";
import React from "react";
import { View } from "react-native";

import { useApp } from "@/providers/AppProvider";

export default function TabsLayout() {
  const { palette } = useApp();

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: palette.sage,
        tabBarInactiveTintColor: palette.muted,
        tabBarStyle: {
          backgroundColor: palette.surface,
          borderTopColor: palette.border,
          borderTopWidth: 1,
          height: 64,
          paddingBottom: 8,
          paddingTop: 6,
        },
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: "600",
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "Home",
          tabBarIcon: ({ color, size }) => <Home size={size - 1} color={color} />,
        }}
      />
      <Tabs.Screen
        name="tasks"
        options={{
          title: "Tasks",
          tabBarIcon: ({ color, size }) => (
            <CheckSquare size={size - 1} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="capture"
        options={{
          title: "Capture",
          tabBarLabel: () => null,
          tabBarIcon: ({ focused }) => (
            <View
              style={{
                backgroundColor: focused ? palette.amber : palette.amber,
                shadowColor: "#000",
                shadowOpacity: 0.25,
                shadowRadius: 6,
                elevation: 4,
              }}
              className="-mt-4 h-12 w-12 items-center justify-center rounded-full"
            >
              <Plus size={24} color="#FFFFFF" strokeWidth={2.5} />
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="notes"
        options={{
          title: "Notes",
          tabBarIcon: ({ color, size }) => (
            <FileText size={size - 1} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="search"
        options={{
          title: "Search",
          tabBarIcon: ({ color, size }) => <Search size={size - 1} color={color} />,
        }}
      />
    </Tabs>
  );
}
