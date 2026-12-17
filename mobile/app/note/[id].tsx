import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { Edit3, Eye, Link2, Save, Search, Trash2, X } from "lucide-react-native";
import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";

import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Text } from "@/components/ui/Text";
import { formatRelativeTime, toggleMarkdownCheckboxLine } from "@/lib/markdown";
import { useApp } from "@/providers/AppProvider";
import type { LocalNote } from "@/types/api";

export default function NoteDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const {
    ready,
    repository,
    client,
    dataVersion,
    palette,
    markNoteOpened,
    updateNote,
    deleteNote,
  } = useApp();

  const [note, setNote] = useState<LocalNote | null>(null);
  const [loading, setLoading] = useState(true);
  const [isEditing, setIsEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftContent, setDraftContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [showFind, setShowFind] = useState(false);
  const [findQuery, setFindQuery] = useState("");

  useEffect(() => {
    if (!ready || !repository || !id) return;
    let active = true;
    void (async () => {
      try {
        const decoded = decodeURIComponent(id);
        let found = await repository.getNoteById(decoded);

        if (!found && client && /^\d+$/.test(decoded)) {
          try {
            const remote = await client.getNote(Number(decoded));
            await repository.upsertNotesFromServer([remote], false);
            found = await repository.getNoteById(remote.id);
          } catch {
            // Offline or unavailable
          }
        } else if (
          found &&
          found.server_id !== null &&
          found.sync_status === "synced" &&
          client &&
          !found.raw_content
        ) {
          try {
            const remote = await client.getNote(found.server_id);
            await repository.upsertNotesFromServer([remote], false);
            found = await repository.getNoteById(found.local_id);
          } catch {
            // Keep cached copy offline
          }
        }

        if (!active) return;
        setNote(found);
        if (found) {
          setDraftTitle(found.title);
          setDraftContent(found.raw_content);
        }
      } catch (err) {
        console.error("Failed to load note:", err);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [ready, repository, client, id, dataVersion]);

  useEffect(() => {
    if (note?.local_id) {
      void markNoteOpened(note.local_id).catch(() => {
        // Non-critical view timestamp
      });
    }
    // Only log view when opening a new note id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note?.local_id]);

  const inNoteMatches = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!q || !note) return [];
    const lines = (isEditing ? draftContent : note.raw_content).split("\n");
    const hits: Array<{ lineNum: number; text: string }> = [];
    lines.forEach((line, idx) => {
      if (line.toLowerCase().includes(q)) {
        hits.push({ lineNum: idx + 1, text: line.trim() });
      }
    });
    return hits;
  }, [findQuery, note, isEditing, draftContent]);

  const handleSave = async () => {
    if (!note) return;
    setSaving(true);
    try {
      await updateNote(note.local_id, {
        title: draftTitle,
        content: draftContent,
      });
      setIsEditing(false);
    } catch (err) {
      Alert.alert(
        "Could not save note",
        err instanceof Error ? err.message : "Failed to save note changes"
      );
    } finally {
      setSaving(false);
    }
  };

  const handleToggleCheckbox = async (lineIndex: number) => {
    if (!note) return;
    const updated = toggleMarkdownCheckboxLine(note.raw_content, lineIndex);
    if (updated === note.raw_content) return;
    setDraftContent(updated);
    try {
      await updateNote(note.local_id, { content: updated });
    } catch (err) {
      Alert.alert(
        "Could not update checklist",
        err instanceof Error ? err.message : "Failed to update checkbox"
      );
    }
  };

  const handleOpenWikiLink = async (target: string) => {
    if (!repository) return;
    try {
      const allNotes = await repository.listNotes({ limit: 5000 });
      const needle = target.trim().toLowerCase();
      const match = allNotes.find(
        (n) =>
          n.title.toLowerCase() === needle ||
          n.file_path.toLowerCase().endsWith(`${needle}.md`)
      );
      if (match) {
        router.push(`/note/${encodeURIComponent(match.local_id)}`);
      } else {
        Alert.alert("Note not cached", `Could not find "${target}" in local notes.`);
      }
    } catch (err) {
      Alert.alert(
        "Could not open link",
        err instanceof Error ? err.message : "Failed to look up linked note"
      );
    }
  };

  const handleDelete = () => {
    if (!note) return;
    Alert.alert(
      "Delete Note",
      `Delete "${note.title}"? This will remove the file on your laptop when synced.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            void (async () => {
              try {
                await deleteNote(note.local_id);
                router.back();
              } catch (err) {
                Alert.alert(
                  "Could not delete note",
                  err instanceof Error ? err.message : "Failed to delete note"
                );
              }
            })();
          },
        },
      ]
    );
  };

  if (loading) {
    return (
      <View className="flex-1 items-center justify-center bg-canvas">
        <ActivityIndicator size="large" color={palette.sage} />
      </View>
    );
  }

  if (!note) {
    return (
      <View className="flex-1 items-center justify-center bg-canvas px-6">
        <Text variant="h2">Note not found</Text>
        <Text variant="secondary" className="mt-1 text-center">
          This note isn&apos;t available in the local cache yet.
        </Text>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      className="flex-1 bg-canvas"
    >
      <Stack.Screen
        options={{
          title: isEditing ? "Edit Note" : note.title,
          headerRight: () => (
            <View className="flex-row items-center gap-2">
              <Pressable
                onPress={() => setShowFind((v) => !v)}
                hitSlop={8}
                className="rounded-xl border border-border bg-surface p-1.5"
              >
                <Search
                  size={16}
                  color={showFind ? palette.sage : palette.secondary}
                />
              </Pressable>
              <Pressable
                onPress={() => {
                  if (isEditing) {
                    void handleSave();
                  } else {
                    setDraftTitle(note.title);
                    setDraftContent(note.raw_content);
                    setIsEditing(true);
                  }
                }}
                hitSlop={8}
                className="flex-row items-center gap-1 rounded-xl border border-border bg-surface px-3 py-1.5"
              >
                {isEditing ? (
                  <>
                    <Save size={15} color={palette.amber} />
                    <Text className="text-xs font-semibold text-amber">
                      {saving ? "Saving..." : "Save"}
                    </Text>
                  </>
                ) : (
                  <>
                    <Edit3 size={15} color={palette.sage} />
                    <Text className="text-xs font-semibold text-sage">Edit</Text>
                  </>
                )}
              </Pressable>
              {isEditing ? (
                <Pressable
                  onPress={() => setIsEditing(false)}
                  hitSlop={8}
                  className="rounded-xl border border-border bg-surface p-1.5"
                >
                  <Eye size={16} color={palette.secondary} />
                </Pressable>
              ) : (
                <Pressable
                  onPress={handleDelete}
                  hitSlop={8}
                  className="rounded-xl border border-border bg-surface p-1.5"
                >
                  <Trash2 size={16} color={palette.danger} />
                </Pressable>
              )}
            </View>
          ),
        }}
      />

      {showFind ? (
        <View className="gap-2 border-b border-border bg-surface px-4 py-2.5">
          <View className="flex-row items-center gap-2 rounded-xl border border-border bg-elevated px-3 py-1.5">
            <Search size={15} color={palette.sage} />
            <TextInput
              value={findQuery}
              onChangeText={setFindQuery}
              placeholder="Find inside this note..."
              placeholderTextColor={palette.muted}
              autoFocus
              className="flex-1 text-sm text-ink"
            />
            {findQuery ? (
              <Badge
                label={`${inNoteMatches.length} hit${inNoteMatches.length === 1 ? "" : "s"}`}
                variant={inNoteMatches.length > 0 ? "sage" : "default"}
              />
            ) : null}
            <Pressable
              onPress={() => {
                setShowFind(false);
                setFindQuery("");
              }}
              hitSlop={8}
            >
              <X size={16} color={palette.secondary} />
            </Pressable>
          </View>

          {findQuery.trim() && inNoteMatches.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <View className="flex-row gap-2">
                {inNoteMatches.slice(0, 8).map((m) => (
                  <View
                    key={`${m.lineNum}-${m.text.slice(0, 12)}`}
                    className="max-w-[240px] rounded-lg border border-border bg-elevated px-2.5 py-1.5"
                  >
                    <Text className="text-[10px] font-bold text-sage">
                      Line {m.lineNum}
                    </Text>
                    <Text variant="caption" numberOfLines={1}>
                      {m.text}
                    </Text>
                  </View>
                ))}
              </View>
            </ScrollView>
          ) : null}
        </View>
      ) : null}

      <ScrollView
        className="flex-1"
        contentContainerClassName="gap-4 px-4 pb-12 pt-3"
        keyboardShouldPersistTaps="handled"
      >
        <View className="flex-row flex-wrap items-center gap-1.5">
          <Badge
            label={note.sync_status === "synced" ? `Rev ${note.revision}` : note.sync_status}
            variant={
              note.sync_status === "pending"
                ? "amber"
                : note.sync_status === "conflict"
                ? "danger"
                : "sage"
            }
          />
          <Badge label={note.file_path} variant="default" />
          <Text variant="caption">Updated {formatRelativeTime(note.updated_at)}</Text>
        </View>

        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            label={isEditing ? (saving ? "Saving..." : "Save") : "Edit Note"}
            variant={isEditing ? "primary" : "sage"}
            size="sm"
            loading={saving}
            icon={
              isEditing ? (
                <Save size={14} color="#FFFFFF" />
              ) : (
                <Edit3 size={14} color="#FFFFFF" />
              )
            }
            onPress={() => {
              if (isEditing) {
                void handleSave();
              } else {
                setDraftTitle(note.title);
                setDraftContent(note.raw_content);
                setIsEditing(true);
              }
            }}
          />
          {isEditing ? (
            <Button
              label="Cancel"
              variant="secondary"
              size="sm"
              onPress={() => {
                setDraftTitle(note.title);
                setDraftContent(note.raw_content);
                setIsEditing(false);
              }}
            />
          ) : (
            <>
              <Button
                label={showFind ? "Hide Find" : "Find"}
                variant="secondary"
                size="sm"
                icon={<Search size={14} color={palette.ink} />}
                onPress={() => setShowFind((v) => !v)}
              />
              <Button
                label="Delete"
                variant="danger"
                size="sm"
                icon={<Trash2 size={14} color="#FFFFFF" />}
                onPress={handleDelete}
              />
            </>
          )}
        </View>

        {isEditing ? (
          <View className="gap-3">
            <TextInput
              value={draftTitle}
              onChangeText={setDraftTitle}
              placeholder="Note title"
              placeholderTextColor={palette.muted}
              className="rounded-xl border border-border bg-surface px-3.5 py-2.5 text-lg font-bold text-ink"
            />
            <TextInput
              value={draftContent}
              onChangeText={setDraftContent}
              placeholder="Write Markdown..."
              placeholderTextColor={palette.muted}
              multiline
              textAlignVertical="top"
              className="min-h-[340px] rounded-2xl border border-border bg-surface p-4 font-mono text-[14px] leading-[21px] text-ink"
            />
            <Button
              label="Save Changes & Queue Sync"
              variant="primary"
              size="lg"
              loading={saving}
              onPress={() => void handleSave()}
            />
          </View>
        ) : (
          <Card className="gap-3">
            <Text variant="display">{note.title}</Text>
            {note.tags.length > 0 ? (
              <View className="flex-row flex-wrap gap-1.5">
                {note.tags.map((t) => (
                  <Badge key={t} label={`#${t}`} variant="sage" />
                ))}
              </View>
            ) : null}
            <MarkdownRenderer
              content={note.raw_content || note.excerpt || "_Empty note_"}
              onToggleCheckbox={(lineIdx) => void handleToggleCheckbox(lineIdx)}
              onPressWikiLink={(target) => void handleOpenWikiLink(target)}
            />
          </Card>
        )}

        {note.backlinks.length > 0 ? (
          <Card className="gap-2">
            <View className="flex-row items-center gap-2">
              <Link2 size={15} color={palette.sage} />
              <Text variant="label">Backlinks ({note.backlinks.length})</Text>
            </View>
            <View className="gap-2">
              {note.backlinks.map((bl) => (
                <Pressable
                  key={bl.note_id}
                  onPress={() => router.push(`/note/${bl.note_id}`)}
                  className="rounded-xl border border-border bg-elevated px-3 py-2 active:opacity-80"
                >
                  <Text className="font-medium text-ink">{bl.title}</Text>
                  <Text variant="caption">{bl.file_path}</Text>
                </Pressable>
              ))}
            </View>
          </Card>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
