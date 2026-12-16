import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { ArrowRight, CloudOff, Search as SearchIcon, Sparkles } from "lucide-react-native";
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { ConnectionPill } from "@/components/ConnectionPill";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Chip } from "@/components/ui/Input";
import { Text } from "@/components/ui/Text";
import { useApp } from "@/providers/AppProvider";
import type { SearchMode, SearchResultItem } from "@/types/api";

const MODES: Array<{ value: SearchMode; label: string }> = [
  { value: "hybrid", label: "Hybrid" },
  { value: "semantic", label: "Semantic" },
  { value: "keyword", label: "Keyword" },
  { value: "fuzzy", label: "Fuzzy" },
  { value: "tag", label: "Tag" },
];

export default function SearchScreen() {
  const router = useRouter();
  const { client, repository, isConfigured, palette } = useApp();

  const [rawQuery, setRawQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [mode, setMode] = useState<SearchMode>("hybrid");
  const [tagFilter, setTagFilter] = useState<string>("");
  const [localFallback, setLocalFallback] = useState<SearchResultItem[]>([]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(rawQuery.trim()), 280);
    return () => clearTimeout(timer);
  }, [rawQuery]);

  const canSearchRemote = Boolean(
    client && isConfigured && (debouncedQuery.length > 0 || (mode === "tag" && tagFilter.trim()))
  );

  const searchQuery = useQuery({
    queryKey: ["remote-search", debouncedQuery, mode, tagFilter.trim()],
    enabled: canSearchRemote,
    queryFn: async () => {
      if (!client) throw new Error("Not configured");
      return client.search({
        q: debouncedQuery,
        mode,
        tag: tagFilter.trim() || null,
        k: 15,
      });
    },
  });

  // Fallback to local SQLite search when laptop cannot be reached
  useEffect(() => {
    if (!repository) return;
    if (!debouncedQuery && !tagFilter.trim()) {
      setLocalFallback([]);
      return;
    }
    let active = true;
    void (async () => {
      const notes = await repository.listNotes({
        q: debouncedQuery || null,
        tag: tagFilter.trim() || null,
        limit: 20,
      });
      if (!active) return;
      setLocalFallback(
        notes.map((n) => ({
          id: n.server_id ?? n.local_id,
          note_id: n.server_id,
          title: n.title,
          file_path: n.file_path,
          excerpt: n.excerpt,
          content: n.raw_content,
          score: 1,
          tags: n.tags,
        }))
      );
    })();
    return () => {
      active = false;
    };
  }, [repository, debouncedQuery, tagFilter]);

  const isOfflineResult = !canSearchRemote || searchQuery.isError;
  const results: SearchResultItem[] =
    searchQuery.data?.results && !searchQuery.isError
      ? searchQuery.data.results
      : localFallback;

  const openResult = async (item: SearchResultItem) => {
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
            <Text variant="caption">Laptop FAISS + BM25 + Graph retrieval</Text>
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
            placeholder="Search notes, concepts, keywords..."
            placeholderTextColor={palette.muted}
            returnKeyType="search"
            className="flex-1 text-[15px] text-ink"
          />
          {searchQuery.isFetching ? (
            <ActivityIndicator size="small" color={palette.sage} />
          ) : null}
        </View>

        {/* Modes */}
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

        {/* Optional tag filter */}
        <View className="flex-row items-center gap-2">
          <Text variant="caption">Tag filter:</Text>
          <TextInput
            value={tagFilter}
            onChangeText={setTagFilter}
            placeholder="optional #tag"
            placeholderTextColor={palette.muted}
            autoCapitalize="none"
            className="flex-1 rounded-xl border border-border bg-surface px-3 py-1.5 text-xs text-ink"
          />
        </View>

        {/* Offline / Laptop unreachable indicator */}
        {debouncedQuery && isOfflineResult ? (
          <View className="flex-row items-center gap-2 rounded-xl border border-border bg-elevated px-3 py-2">
            <CloudOff size={15} color={palette.amber} />
            <Text variant="caption" className="flex-1 text-secondary">
              {isConfigured
                ? "Laptop unreachable — showing local cached SQLite matches."
                : "Laptop URL not configured — showing local cached matches."}
            </Text>
          </View>
        ) : null}

        {/* Results */}
        {!debouncedQuery && !tagFilter.trim() ? (
          <Card className="items-center py-8">
            <SearchIcon size={24} color={palette.muted} />
            <Text variant="secondary" className="mt-2 text-center">
              Search across your entire LARPer workspace with hybrid semantic, fuzzy,
              and keyword retrieval.
            </Text>
          </Card>
        ) : results.length === 0 && !searchQuery.isFetching ? (
          <Card className="items-center py-8">
            <Text variant="secondary">No matching notes found.</Text>
          </Card>
        ) : (
          <View className="gap-2.5">
            {results.map((item, idx) => (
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
                        ? "Cached"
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
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
