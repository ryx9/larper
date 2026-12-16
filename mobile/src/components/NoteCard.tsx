import { FileText } from "lucide-react-native";
import React from "react";
import { Pressable, View } from "react-native";

import { Badge } from "@/components/ui/Badge";
import { Text } from "@/components/ui/Text";
import { formatRelativeTime } from "@/lib/markdown";
import { useApp } from "@/providers/AppProvider";
import type { LocalNote } from "@/types/api";

export interface NoteCardProps {
  note: LocalNote;
  onPress: (note: LocalNote) => void;
  compact?: boolean;
}

export function NoteCard({ note, onPress, compact = false }: NoteCardProps) {
  const { palette } = useApp();

  return (
    <Pressable
      onPress={() => onPress(note)}
      className="gap-2 rounded-2xl border border-border bg-surface p-4 active:opacity-85"
    >
      <View className="flex-row items-start justify-between gap-2">
        <View className="flex-1 flex-row items-center gap-2">
          <FileText size={16} color={palette.sage} />
          <Text variant="h3" className="flex-1" numberOfLines={1}>
            {note.title}
          </Text>
        </View>
        <View className="flex-row items-center gap-1.5">
          {note.sync_status === "pending" ? (
            <Badge label="Pending" variant="amber" />
          ) : note.sync_status === "conflict" ? (
            <Badge label="Conflict" variant="danger" />
          ) : null}
          <Text variant="caption">{formatRelativeTime(note.updated_at)}</Text>
        </View>
      </View>

      {!compact && note.excerpt ? (
        <Text variant="secondary" numberOfLines={2}>
          {note.excerpt}
        </Text>
      ) : null}

      <View className="flex-row flex-wrap items-center gap-1.5">
        <Badge
          label={note.note_type === "journal" ? "Journal" : "Page"}
          variant="default"
        />
        {note.tags.slice(0, 4).map((tag) => (
          <Badge key={tag} label={`#${tag}`} variant="sage" />
        ))}
      </View>
    </Pressable>
  );
}
