import { useRouter } from "expo-router";
import { AlertTriangle, CloudOff, RefreshCw, ShieldCheck } from "lucide-react-native";
import React from "react";
import { ActivityIndicator, Pressable, View } from "react-native";

import { Text } from "@/components/ui/Text";
import { cn } from "@/lib/cn";
import { useApp } from "@/providers/AppProvider";

export function ConnectionPill({ compact = false }: { compact?: boolean }) {
  const router = useRouter();
  const {
    isConfigured,
    isServerReachable,
    isSyncing,
    pendingCount,
    conflicts,
    triggerSync,
    palette,
  } = useApp();

  let label = "Offline";
  let bgClass = "bg-elevated border-border";
  let textClass = "text-secondary";
  let icon: React.ReactNode = <CloudOff size={13} color={palette.secondary} />;

  if (conflicts.length > 0) {
    label = `${conflicts.length} Conflict${conflicts.length > 1 ? "s" : ""}`;
    bgClass = "bg-danger-soft border-danger/40";
    textClass = "text-danger";
    icon = <AlertTriangle size={13} color={palette.danger} />;
  } else if (isSyncing) {
    label = "Syncing";
    bgClass = "bg-sage-soft border-sage/40";
    textClass = "text-sage";
    icon = <ActivityIndicator size="small" color={palette.sage} />;
  } else if (!isConfigured) {
    label = "Setup Laptop";
    bgClass = "bg-amber-soft border-amber/40";
    textClass = "text-amber";
    icon = <CloudOff size={13} color={palette.amber} />;
  } else if (pendingCount > 0) {
    label = `${pendingCount} Pending`;
    bgClass = "bg-amber-soft border-amber/40";
    textClass = "text-amber";
    icon = <RefreshCw size={13} color={palette.amber} />;
  } else if (isServerReachable) {
    label = compact ? "Laptop" : "Laptop Online";
    bgClass = "bg-sage-soft border-sage/40";
    textClass = "text-sage";
    icon = <ShieldCheck size={13} color={palette.sage} />;
  }

  return (
    <Pressable
      onPress={() => {
        if (pendingCount > 0 && isServerReachable && conflicts.length === 0) {
          void triggerSync({ pullRemote: true });
        } else {
          router.push("/settings");
        }
      }}
      onLongPress={() => router.push("/settings")}
      className={cn(
        "flex-row items-center gap-1.5 rounded-full border px-2.5 py-1 active:opacity-80",
        bgClass
      )}
    >
      <View>{icon}</View>
      <Text className={cn("text-xs font-medium", textClass)}>{label}</Text>
    </Pressable>
  );
}
