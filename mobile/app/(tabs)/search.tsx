import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import {
  ArrowRight,
  Clock,
  CloudOff,
  Search as SearchIcon,
  Sparkles,
  X,
} from "lucide-react-native";
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { ConnectionPill } from "@/components/ConnectionPill";
import { TaskRow } from "@/components/TaskRow";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Chip } from "@/components/ui/Input";
import { Text } from "@/components/ui/Text";
import { useApp } from "@/providers/AppProvider";
import type { LocalTask, SearchMode, SearchResultItem, TagSummary } from "@/types/api";

const MODES: Array<{ value: SearchMode; label: string }> = [
  { value: "hybrid", label: "Hybrid" },
  { value: "semantic", label: "Semantic" },
  { value: "keyword", label: "Keyword" },
  { value: "fuzzy", label: "Fuzzy" },
  { value: "tag", label: "Tag" },
];

type SearchScope = "all" | "notes" | "tasks";

export default function SearchScreen() {
  const router = useRouter();
  const {
    ready,
    client,
    repository,
    isConfigured,
    dataVersion,
    palette,
    toggleTaskComplete,
  } = useApp();

  const [rawQuery, setRawQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [mode, setMode] = useState<SearchMode>("hybrid");
  const [scope, setScope] = useState<SearchScope>("all");
  const [tagFilter, setTagFilter] = useState<string>("");
  const [availableTags, setAvailableTags] = useState<TagSummary[]>([]);
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const [localNotes, setLocalNotes] = useState<SearchResultItem[]>([]);
  const [localTasks, setLocalTasks] = useState<LocalTask[]>([]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(rawQuery.trim()), 260);
    return () => clearTimeout(timer);
  }, [rawQuery]);

  // Load workspace tags & recent search history from SQLite
  useEffect(() => {
    if (!ready || !repository) return;
    let active = true;
    void (async () => {
      try {
        const [tags, recent] = await Promise.all([
          repository.listAllTags(),
          repository.getRecentSearches(),
        ]);
        if (!active) return;
        setAvailableTags(tags);
        setRecentSearches(recent);
      } catch (err) {
        console.error("Failed to load search metadata:", err);
      }
    })();
    return () => {
      active = false;
    };
  }, [ready, repository, dataVersion]);

  const hasCriteria = Boolean(debouncedQuery.length > 0 || tagFilter.trim().length > 0);
  const canSearchRemote = Boolean(client && isConfigured && hasCriteria && scope !== "tasks");

  const searchQuery = useQuery({
    queryKey: ["remote-search", debouncedQuery, mode, tagFilter.trim()],
    enabled: canSearchRemote,
    queryFn: async () => {
      if (!client) throw new Error("Not configured");
      return client.search({
        q: debouncedQuery,
        mode,
        tag: tagFilter.trim().replace(/^#/, "") || null,
        k: 18,
      });
    },
  });

  // Always compute full local SQLite note+task search (offline ready + task search)
  useEffect(() => {
    if (!repository) return;
    if (!hasCriteria) {
      setLocalNotes([]);
      setLocalTasks([]);
      return;
    }
    let active = true;
    void (async () => {
      try {
        const res = await repository.searchLocal({
          query: debouncedQuery,
          tag: tagFilter.trim() || null,
          scope,
          limit: 25,
        });
        if (!active) return;
        setLocalNotes(
          res.notes.map(({ note, score, snippet }) => ({
            id: note.server_id ?? note.local_id,
            note_id: note.server_id,
            title: note.title,
            file_path: note.file_path,
            excerpt: snippet || note.excerpt,
            content: note.raw_content,
            score,
            tags: note.tags,
          }))
        );
        setLocalTasks(res.tasks);
      } catch (err) {
        console.error("Failed to run local search:", err);
      }
    })();
    return () => {
      active = false;
    };
  }, [repository, debouncedQuery, tagFilter, scope, hasCriteria, dataVersion]);

  const recordSearchTerm = async (term: string) => {
    const clean = term.trim();
    if (!clean || !repository) return;
    try {
      const next = await repository.addRecentSearch(clean);
      setRecentSearches(next);
    } catch (err) {
      console.error("Failed to store recent search:", err);
    }
  };

  const isOfflineResult = !canSearchRemote || searchQuery.isError;
  const noteResults: SearchResultItem[] =
    scope === "tasks"
      ? []
      : searchQuery.data?.results && !searchQuery.isError
      ? searchQuery.data.results
      : localNotes;

  const taskResults: LocalTask[] = scope === "notes" ? [] : localTasks;

  const openResult = async (item: SearchResultItem) => {
    if (debouncedQuery) {
      void recordSearchTerm(debouncedQuery);
    }
    try {
      if (repository) {
        if (item.note_id != null) {
          const local = await repository.getNoteById(item.note_id);
          if (local) {
            router.push(`/note/${encodeURIComponent(local.local_id)}`);
            return;
          }
          router.push(`/note/${item.note_id}`);
          return;
        }
        const byPath = await repository.getNoteByPath(item.file_path);
        if (byPath) {
          router.push(`/note/${encodeURIComponent(byPath.local_id)}`);
          return;
        }
      }
      if (item.note_id != null) {
        router.push(`/note/${item.note_id}`);
      } else if (typeof item.id === "string") {
        router.push(`/note/${encodeURIComponent(item.id)}`);
      }
    } catch (err) {
      console.error("Failed to open search result:", err);
    }
  };

  return (
    <SafeAreaView className="flex-1 bg-canvas" edges={["top"]}>
      <ScrollView
        className="flex-1"
        contentContainerClassName="gap-3.5 px-4 pb-10 pt-2"
        keyboardShouldPersistTaps="handled"
      >
        <View className="flex-row items-center justify-between">
          <View>
            <Text variant="display">Search</Text>
            <Text variant="caption">
              Hybrid FAISS + BM25 + Graph & offline full-text search
            </Text>
          </View>
          <ConnectionPill compact />
        </View>

        {/* Ask Knowledge Base CTA */}
        <Pressable
          onPress={() => router.push("/ask")}
          className="flex-row items-center justify-between rounded-2xl border border-sage/40 bg-sage-soft px-4 py-3.5 active:opacity-85"
        >
          <View className="flex-1 flex-row items-center gap-3">
            <View className="h-9 w-9 items-center justify-center rounded-xl bg-sage">
              <Sparkles size={18} color="#FFFFFF" />
            </View>
            <View className="flex-1">
              <Text className="font-semibold text-ink">Ask Knowledge Base (RAG)</Text>
              <Text variant="caption">
                Ask questions grounded in your laptop notes
              </Text>
            </View>
          </View>
          <ArrowRight size={18} color={palette.sage} />
        </Pressable>

        {/* Search Input */}
        <View className="flex-row items-center gap-2 rounded-2xl border border-border bg-surface px-3.5 py-2.5">
          <SearchIcon size={17} color={palette.sage} />
          <TextInput
            value={rawQuery}
            onChangeText={setRawQuery}
            onSubmitEditing={() => void recordSearchTerm(rawQuery)}
            placeholder="Search note titles, body text, tasks, #tags..."
            placeholderTextColor={palette.muted}
            returnKeyType="search"
            className="flex-1 text-[15px] text-ink"
          />
          {rawQuery.length > 0 ? (
            <Pressable
              onPress={() => {
                setRawQuery("");
                setDebouncedQuery("");
              }}
              className="p-1"
            >
              <X size={16} color={palette.muted} />
            </Pressable>
          ) : null}
          {searchQuery.isFetching ? (
            <ActivityIndicator size="small" color={palette.sage} />
          ) : null}
        </View>

        {/* Scope Chips */}
        <View className="flex-row items-center justify-between gap-2">
          <View className="flex-row items-center gap-1.5">
            {(["all", "notes", "tasks"] as SearchScope[]).map((s) => (
              <Chip
                key={s}
                label={s === "all" ? "All" : s === "notes" ? "Notes" : "Tasks"}
                selected={scope === s}
                variant="amber"
                onPress={() => setScope(s)}
              />
            ))}
          </View>
          {tagFilter ? (
            <Pressable
              onPress={() => setTagFilter("")}
              className="flex-row items-center gap-1 rounded-full bg-sage-soft px-2.5 py-1"
            >
              <Text className="text-xs font-semibold text-sage">
                #{tagFilter.replace(/^#/, "")}
              </Text>
              <X size={12} color={palette.sage} />
            </Pressable>
          ) : null}
        </View>

        {/* Laptop Retrieval Modes */}
        {scope !== "tasks" ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View className="flex-row items-center gap-2">
              {MODES.map((m) => (
                <Chip
                  key={m.value}
                  label={m.label}
                  selected={mode === m.value}
                  onPress={() => setMode(m.value)}
                />
              ))}
            </View>
          </ScrollView>
        ) : null}

        {/* Dynamic Tag Filter Strip */}
        {availableTags.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View className="flex-row items-center gap-1.5">
              {availableTags.slice(0, 14).map((t) => {
                const active = tagFilter.replace(/^#/, "").toLowerCase() === t.tag.toLowerCase();
                return (
                  <Chip
                    key={t.tag}
                    label={`#${t.tag}`}
                    selected={active}
                    onPress={() => {
                      setTagFilter(active ? "" : t.tag);
                      if (!active) setMode("tag");
                    }}
                  />
                );
              })}
            </View>
          </ScrollView>
        ) : null}

        {/* Manual tag filter input */}
        <View className="flex-row items-center gap-2">
          <Text variant="caption">Tag:</Text>
          <TextInput
            value={tagFilter}
            onChangeText={setTagFilter}
            placeholder="type or tap a #tag..."
            placeholderTextColor={palette.muted}
            autoCapitalize="none"
            className="flex-1 rounded-xl border border-border bg-surface px-3 py-1.5 text-xs text-ink"
          />
        </View>

        {/* Offline / Laptop unreachable indicator */}
        {hasCriteria && scope !== "tasks" && isOfflineResult ? (
          <View className="flex-row items-center gap-2 rounded-xl border border-border bg-elevated px-3 py-2">
            <CloudOff size={15} color={palette.amber} />
            <Text variant="caption" className="flex-1 text-secondary">
              {isConfigured
                ? "Laptop unreachable — searching cached full-text notes locally."
                : "Offline full-text mode — pair your laptop for FAISS & semantic search."}
            </Text>
          </View>
        ) : null}

        {/* Empty / Recent Searches State */}
        {!hasCriteria ? (
          <View className="gap-3">
            {recentSearches.length > 0 ? (
              <Card className="gap-2.5">
                <View className="flex-row items-center justify-between">
                  <View className="flex-row items-center gap-1.5">
                    <Clock size={14} color={palette.secondary} />
                    <Text variant="label">Recent Searches</Text>
                  </View>
                  <Pressable
                    onPress={() => {
                      if (!repository) return;
                      void repository
                        .clearRecentSearches()
                        .then(() => setRecentSearches([]))
                        .catch((err) => {
                          Alert.alert(
                            "Could not clear history",
                            err instanceof Error ? err.message : "Failed to clear recent searches"
                          );
                        });
                    }}
                    hitSlop={8}
                  >
                    <Text className="text-xs font-medium text-secondary">Clear</Text>
                  </Pressable>
                </View>
                <View className="flex-row flex-wrap gap-2">
                  {recentSearches.map((term) => (
                    <Chip
                      key={term}
                      label={term}
                      selected={false}
                      onPress={() => {
                        setRawQuery(term);
                        setDebouncedQuery(term);
                      }}
                    />
                  ))}
                </View>
              </Card>
            ) : null}

            <Card className="items-center py-8">
              <SearchIcon size={24} color={palette.muted} />
              <Text variant="secondary" className="mt-2 text-center">
                Search across full note contents, titles, tags, and tasks locally — or
                use hybrid semantic search when connected to your laptop.
              </Text>
            </Card>
          </View>
        ) : noteResults.length === 0 && taskResults.length === 0 && !searchQuery.isFetching ? (
          <Card className="items-center py-8">
            <Text variant="secondary">No matching notes or tasks found.</Text>
          </Card>
        ) : (
          <View className="gap-3">
            {taskResults.length > 0 ? (
              <View className="gap-2">
                <Text variant="label">Matching Tasks ({taskResults.length})</Text>
                {taskResults.map((task) => (
                  <TaskRow
                    key={task.local_id}
                    task={task}
                    onToggle={(t) => {
                      void toggleTaskComplete(t.local_id).catch((err) => {
                        Alert.alert(
                          "Could not update task",
                          err instanceof Error ? err.message : "Failed to update task"
                        );
                      });
                    }}
                    onPress={(t) => {
                      if (debouncedQuery) void recordSearchTerm(debouncedQuery);
                      router.push(`/task/${encodeURIComponent(t.local_id)}`);
                    }}
                  />
                ))}
              </View>
            ) : null}

            {noteResults.length > 0 ? (
              <View className="gap-2.5">
                <Text variant="label">Matching Notes ({noteResults.length})</Text>
                {noteResults.map((item, idx) => (
                  <Pressable
                    key={`${item.file_path}-${idx}`}
                    onPress={() => void openResult(item)}
                    className="gap-1.5 rounded-2xl border border-border bg-surface p-4 active:opacity-85"
                  >
                    <View className="flex-row items-center justify-between gap-2">
                      <Text variant="h3" className="flex-1" numberOfLines={1}>
                        {item.title}
                      </Text>
                      <Badge
                        label={
                          isOfflineResult
                            ? `Local ${Math.round(Math.min(1, item.score) * 100)}%`
                            : `${Math.round(Math.min(1, item.score) * 100)}%`
                        }
                        variant={isOfflineResult ? "default" : "sage"}
                      />
                    </View>
                    <Text variant="caption" numberOfLines={1}>
                      {item.file_path}
                    </Text>
                    {item.excerpt ? (
                      <Text variant="secondary" numberOfLines={3}>
                        {item.excerpt}
                      </Text>
                    ) : null}
                    {item.tags.length > 0 ? (
                      <View className="mt-1 flex-row flex-wrap gap-1.5">
                        {item.tags.slice(0, 4).map((t) => (
                          <Badge key={t} label={`#${t}`} variant="sage" />
                        ))}
                      </View>
                    ) : null}
                  </Pressable>
                ))}
              </View>
            ) : null}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
