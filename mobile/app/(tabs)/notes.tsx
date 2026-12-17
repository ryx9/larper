import { useRouter } from "expo-router";
import { FilePlus2, FileText, Search as SearchIcon, X } from "lucide-react-native";
import React, { useEffect, useMemo, useState } from "react";
import {
  Pressable,
  RefreshControl,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { ConnectionPill } from "@/components/ConnectionPill";
import { NoteCard } from "@/components/NoteCard";
import { Button } from "@/components/ui/Button";
import { Chip } from "@/components/ui/Input";
import { Text } from "@/components/ui/Text";
import { useApp } from "@/providers/AppProvider";
import type { LocalNote, NoteType, TagSummary } from "@/types/api";

type NoteSortMode = "updated" | "opened" | "alpha";

export default function NotesScreen() {
  const router = useRouter();
  const {
    ready,
    repository,
    dataVersion,
    palette,
    isConfigured,
    isSyncing,
    syncStage,
    lastSyncError,
    triggerSync,
  } = useApp();

  const [notes, setNotes] = useState<LocalNote[]>([]);
  const [tags, setTags] = useState<TagSummary[]>([]);
  const [query, setQuery] = useState("");
  const [noteTypeFilter, setNoteTypeFilter] = useState<NoteType | null>(null);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [sortMode, setSortMode] = useState<NoteSortMode>("updated");

  useEffect(() => {
    if (!ready || !repository) return;
    let active = true;
    void (async () => {
      try {
        const [list, allTags] = await Promise.all([
          repository.listNotes({ limit: 5000 }),
          repository.listAllTags(),
        ]);
        if (!active) return;
        setNotes(list);
        setTags(allTags);
      } catch (err) {
        console.error("Failed to load local notes:", err);
      }
    })();
    return () => {
      active = false;
    };
  }, [ready, repository, dataVersion]);

  const filteredNotes = useMemo(() => {
    const filtered = notes.filter((n) => {
      if (noteTypeFilter && n.note_type !== noteTypeFilter) return false;
      if (selectedTag && !n.tags.some((t) => t.toLowerCase() === selectedTag.toLowerCase())) {
        return false;
      }
      if (query.trim()) {
        const needle = query.trim().toLowerCase();
        const terms = needle.split(/\s+/).filter(Boolean);
        const titleLower = n.title.toLowerCase();
        const excerptLower = n.excerpt.toLowerCase();
        const rawLower = n.raw_content.toLowerCase();
        const pathLower = n.file_path.toLowerCase();
        const hit = terms.every(
          (term) =>
            titleLower.includes(term) ||
            excerptLower.includes(term) ||
            rawLower.includes(term) ||
            pathLower.includes(term) ||
            n.tags.some((t) => t.toLowerCase().includes(term))
        );
        if (!hit) return false;
      }
      return true;
    });

    const sorted = [...filtered];
    if (sortMode === "alpha") {
      sorted.sort((a, b) => a.title.localeCompare(b.title));
    } else if (sortMode === "opened") {
      sorted.sort((a, b) =>
        (b.last_opened_at || b.updated_at).localeCompare(a.last_opened_at || a.updated_at)
      );
    } else {
      sorted.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    }
    return sorted;
  }, [notes, noteTypeFilter, selectedTag, query, sortMode]);

  return (
    <SafeAreaView className="flex-1 bg-canvas" edges={["top"]}>
      <ScrollView
        className="flex-1"
        contentContainerClassName="gap-3.5 px-4 pb-10 pt-2"
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={isSyncing}
            onRefresh={() => void triggerSync({ ignoreBackoff: true, pullRemote: true })}
            tintColor={palette.sage}
          />
        }
      >
        <View className="flex-row items-center justify-between">
          <View>
            <Text variant="display">Notes</Text>
            <Text variant="caption">
              {filteredNotes.length === notes.length
                ? `${notes.length} offline Markdown notes`
                : `${filteredNotes.length} of ${notes.length} notes matching`}
            </Text>
          </View>
          <View className="flex-row items-center gap-2">
            <ConnectionPill compact />
            <Pressable
              onPress={() => router.push({ pathname: "/(tabs)/capture", params: { mode: "note" } })}
              className="h-9 w-9 items-center justify-center rounded-full bg-amber active:opacity-85"
            >
              <FilePlus2 size={17} color="#FFFFFF" />
            </Pressable>
          </View>
        </View>

        <View className="flex-row items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2">
          <SearchIcon size={16} color={palette.muted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search titles, Markdown content, #tags..."
            placeholderTextColor={palette.muted}
            className="flex-1 text-[14px] text-ink"
          />
          {query ? (
            <Pressable onPress={() => setQuery("")} className="p-0.5">
              <X size={15} color={palette.muted} />
            </Pressable>
          ) : null}
        </View>

        {/* Sort pills */}
        <View className="flex-row items-center gap-1.5">
          <Text variant="caption" className="mr-1">
            Sort:
          </Text>
          <Chip
            label="Updated"
            selected={sortMode === "updated"}
            variant="amber"
            onPress={() => setSortMode("updated")}
          />
          <Chip
            label="Opened"
            selected={sortMode === "opened"}
            variant="amber"
            onPress={() => setSortMode("opened")}
          />
          <Chip
            label="A–Z"
            selected={sortMode === "alpha"}
            variant="amber"
            onPress={() => setSortMode("alpha")}
          />
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View className="flex-row items-center gap-2">
            <Chip
              label="All"
              selected={noteTypeFilter === null && selectedTag === null}
              onPress={() => {
                setNoteTypeFilter(null);
                setSelectedTag(null);
              }}
            />
            <Chip
              label="Pages"
              selected={noteTypeFilter === "page"}
              onPress={() =>
                setNoteTypeFilter(noteTypeFilter === "page" ? null : "page")
              }
            />
            <Chip
              label="Journals"
              selected={noteTypeFilter === "journal"}
              onPress={() =>
                setNoteTypeFilter(noteTypeFilter === "journal" ? null : "journal")
              }
            />
            {tags.slice(0, 12).map((t) => (
              <Chip
                key={t.tag}
                label={`#${t.tag} (${t.note_count})`}
                selected={selectedTag === t.tag}
                onPress={() =>
                  setSelectedTag(selectedTag === t.tag ? null : t.tag)
                }
              />
            ))}
          </View>
        </ScrollView>

        {filteredNotes.length === 0 ? (
          notes.length === 0 ? (
            <View className="items-center gap-2.5 rounded-2xl border border-border bg-surface px-4 py-8">
              <FileText size={24} color={palette.muted} />
              <Text variant="h3">No cached notes yet</Text>
              <Text variant="caption" className="text-center">
                {isSyncing && syncStage
                  ? syncStage
                  : lastSyncError
                  ? `Last sync error: ${lastSyncError}`
                  : isConfigured
                  ? "Tap Sync Now to download notes from your laptop, or run uv run main.py on your laptop."
                  : "Pair with your laptop in Settings to download your Markdown vault."}
              </Text>
              <View className="mt-1 flex-row gap-2">
                {isConfigured ? (
                  <Button
                    label={isSyncing ? syncStage || "Syncing..." : "Sync Now"}
                    variant="sage"
                    size="sm"
                    loading={isSyncing}
                    onPress={() =>
                      void triggerSync({ ignoreBackoff: true, pullRemote: true, forcePull: true })
                    }
                  />
                ) : null}
                <Button
                  label="Connection Settings"
                  variant="secondary"
                  size="sm"
                  onPress={() => router.push("/settings")}
                />
              </View>
            </View>
          ) : (
            <View className="items-center rounded-2xl border border-border bg-surface py-10">
              <FileText size={24} color={palette.muted} />
              <Text variant="secondary" className="mt-2">
                No notes match your filter
              </Text>
            </View>
          )
        ) : (
          <View className="gap-2.5">
            {filteredNotes.map((note) => (
              <NoteCard
                key={note.local_id}
                note={note}
                onPress={(n) =>
                  router.push(`/note/${encodeURIComponent(n.local_id)}`)
                }
              />
            ))}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
