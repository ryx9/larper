import { AlertTriangle } from "lucide-react-native";
import React, { useState } from "react";
import { Alert, View } from "react-native";

import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Text } from "@/components/ui/Text";
import { useApp } from "@/providers/AppProvider";
import type { SyncConflict } from "@/types/api";

export function ConflictBanner({ conflict }: { conflict: SyncConflict }) {
  const { palette, resolveConflictKeepMine, resolveConflictUseServer } = useApp();
  const [resolving, setResolving] = useState<"mine" | "server" | null>(null);
  const title =
    typeof conflict.local_snapshot.title === "string"
      ? conflict.local_snapshot.title
      : typeof conflict.server_state.title === "string"
      ? conflict.server_state.title
      : `${conflict.entity_type} #${conflict.entity_server_id}`;

  const handleResolve = async (choice: "mine" | "server") => {
    if (resolving) return;
    setResolving(choice);
    try {
      if (choice === "mine") {
        await resolveConflictKeepMine(conflict.conflict_id);
      } else {
        await resolveConflictUseServer(conflict.conflict_id);
      }
    } catch (err) {
      Alert.alert(
        "Could not resolve conflict",
        err instanceof Error ? err.message : "Failed to apply conflict resolution"
      );
    } finally {
      setResolving(null);
    }
  };

  return (
    <Card className="border-danger/50 bg-danger-soft/40">
      <View className="mb-2 flex-row items-center gap-2">
        <AlertTriangle size={16} color={palette.danger} />
        <Text variant="h3" className="flex-1 text-danger">
          Sync Conflict: {title}
        </Text>
      </View>
      <Text variant="secondary" className="mb-3">
        Edited on both Android and laptop (expected rev {conflict.expected_revision ?? "?"}, server rev{" "}
        {conflict.current_revision ?? "?"}). Choose which version to keep:
      </Text>
      <View className="flex-row gap-2">
        <Button
          label="Keep Mine"
          variant="primary"
          size="sm"
          className="flex-1"
          loading={resolving === "mine"}
          disabled={resolving !== null}
          onPress={() => void handleResolve("mine")}
        />
        <Button
          label="Use Laptop"
          variant="secondary"
          size="sm"
          className="flex-1"
          loading={resolving === "server"}
          disabled={resolving !== null}
          onPress={() => void handleResolve("server")}
        />
      </View>
    </Card>
  );
}
