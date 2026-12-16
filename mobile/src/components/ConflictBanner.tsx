import { AlertTriangle } from "lucide-react-native";
import React from "react";
import { View } from "react-native";

import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Text } from "@/components/ui/Text";
import { useApp } from "@/providers/AppProvider";
import type { SyncConflict } from "@/types/api";

export function ConflictBanner({ conflict }: { conflict: SyncConflict }) {
  const { palette, resolveConflictKeepMine, resolveConflictUseServer } = useApp();
  const title =
    typeof conflict.local_snapshot.title === "string"
      ? conflict.local_snapshot.title
      : typeof conflict.server_state.title === "string"
      ? conflict.server_state.title
      : `${conflict.entity_type} #${conflict.entity_server_id}`;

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
          onPress={() => void resolveConflictKeepMine(conflict.conflict_id)}
        />
        <Button
          label="Use Laptop"
          variant="secondary"
          size="sm"
          className="flex-1"
          onPress={() => void resolveConflictUseServer(conflict.conflict_id)}
        />
      </View>
    </Card>
  );
}
