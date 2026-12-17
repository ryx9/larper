import { useLocalSearchParams, useRouter } from "expo-router";
import { CalendarDays, CheckSquare, FileText } from "lucide-react-native";
import React, { useEffect, useState } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { CalendarPicker } from "@/components/CalendarPicker";
import { ConnectionPill } from "@/components/ConnectionPill";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Chip, Input } from "@/components/ui/Input";
import { Text } from "@/components/ui/Text";
import { extractIsoDay, formatReadableIsoDay } from "@/lib/calendar";
import { todayIsoDate } from "@/lib/markdown";
import { useApp } from "@/providers/AppProvider";
import type { NoteType, TaskPriority } from "@/types/api";

export default function CaptureScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ mode?: string; dueDate?: string }>();
  const { palette, createNote, createTask } = useApp();

  const [kind, setKind] = useState<"note" | "task">(
    params.mode === "task" ? "task" : "note"
  );

  // Note state
  const [noteTitle, setNoteTitle] = useState("");
  const [noteType, setNoteType] = useState<NoteType>("page");
  const [noteContent, setNoteContent] = useState("");

  // Task state
  const [taskTitle, setTaskTitle] = useState("");
  const [taskPriority, setTaskPriority] = useState<TaskPriority | null>("medium");
  const [taskDueDate, setTaskDueDate] = useState<string>(
    extractIsoDay(params.dueDate) ?? todayIsoDate()
  );
  const [showCalendar, setShowCalendar] = useState(false);
  const [taskTagsText, setTaskTagsText] = useState("");
  const [taskRecurrence, setTaskRecurrence] = useState<string | null>(null);

  useEffect(() => {
    if (params.mode === "task" || params.mode === "note") {
      setKind(params.mode);
    }
    const paramDue = extractIsoDay(params.dueDate);
    if (paramDue) {
      setTaskDueDate(paramDue);
    }
  }, [params.mode, params.dueDate]);

  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const appendSnippet = (snippet: string) => {
    setNoteContent((prev) => (prev ? `${prev}\n${snippet}` : snippet));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      if (kind === "note") {
        const localId = await createNote({
          title: noteTitle.trim() || "Quick Note",
          content: noteContent,
          noteType,
        });
        setNoteTitle("");
        setNoteContent("");
        setFeedback("Saved offline & queued for sync");
        setTimeout(() => setFeedback(null), 2500);
        router.push(`/note/${encodeURIComponent(localId)}`);
      } else {
        if (!taskTitle.trim()) return;
        const parsedTags = taskTagsText
          .split(/[\s,]+/)
          .map((t) => t.replace(/^#/, "").trim())
          .filter((t) => Boolean(t) && t.toLowerCase() !== "none");
        await createTask({
          title: taskTitle.trim(),
          priority: taskPriority,
          dueDate: taskDueDate.trim() || null,
          tags: parsedTags,
          recurrence: taskRecurrence,
        });
        setTaskTitle("");
        setTaskTagsText("");
        setFeedback("Task added locally & queued for sync");
        setTimeout(() => setFeedback(null), 3000);
      }
    } catch (err) {
      Alert.alert(
        "Could not save",
        err instanceof Error ? err.message : "Failed to save locally"
      );
    } finally {
      setSaving(false);
    }
  };

  const dueDay = extractIsoDay(taskDueDate);

  return (
    <SafeAreaView className="flex-1 bg-canvas" edges={["top"]}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        className="flex-1"
      >
        <ScrollView
          className="flex-1"
          contentContainerClassName="gap-4 px-4 pb-10 pt-2"
          keyboardShouldPersistTaps="handled"
        >
          <View className="flex-row items-center justify-between">
            <View>
              <Text variant="display">Quick Capture</Text>
              <Text variant="caption">Offline-first local write & sync outbox</Text>
            </View>
            <ConnectionPill compact />
          </View>

          {/* Segmented Mode Selector */}
          <View className="flex-row gap-2 rounded-2xl border border-border bg-surface p-1.5">
            <Pressable
              onPress={() => setKind("note")}
              className={`flex-1 flex-row items-center justify-center gap-2 rounded-xl py-2.5 ${
                kind === "note" ? "bg-amber" : "bg-transparent"
              }`}
            >
              <FileText size={16} color={kind === "note" ? "#FFFFFF" : palette.secondary} />
              <Text
                className={`text-sm font-semibold ${
                  kind === "note" ? "text-white" : "text-secondary"
                }`}
              >
                Markdown Note
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setKind("task")}
              className={`flex-1 flex-row items-center justify-center gap-2 rounded-xl py-2.5 ${
                kind === "task" ? "bg-amber" : "bg-transparent"
              }`}
            >
              <CheckSquare size={16} color={kind === "task" ? "#FFFFFF" : palette.secondary} />
              <Text
                className={`text-sm font-semibold ${
                  kind === "task" ? "text-white" : "text-secondary"
                }`}
              >
                Task
              </Text>
            </Pressable>
          </View>

          {feedback ? <Badge label={feedback} variant="sage" /> : null}

          {kind === "note" ? (
            <Card className="gap-3.5">
              <View className="flex-row items-center gap-2">
                <Text variant="label" className="mr-1">
                  Folder
                </Text>
                <Chip
                  label="pages/"
                  selected={noteType === "page"}
                  onPress={() => setNoteType("page")}
                />
                <Chip
                  label="journals/"
                  selected={noteType === "journal"}
                  onPress={() => setNoteType("journal")}
                />
              </View>

              <Input
                label="Title"
                value={noteTitle}
                onChangeText={setNoteTitle}
                placeholder="Note title..."
              />

              <View className="gap-1.5">
                <View className="flex-row items-center justify-between">
                  <Text variant="label">Markdown Body</Text>
                  <View className="flex-row gap-1.5">
                    <Chip label="# Heading" onPress={() => appendSnippet("## ")} />
                    <Chip label="- [ ] Task" onPress={() => appendSnippet("- [ ] ")} />
                    <Chip label="[[Link]]" onPress={() => appendSnippet("[[Note Title]]")} />
                  </View>
                </View>
                <TextInput
                  value={noteContent}
                  onChangeText={setNoteContent}
                  placeholder="Write Markdown, #tags, code fences, or checklists..."
                  placeholderTextColor={palette.muted}
                  multiline
                  textAlignVertical="top"
                  className="min-h-[210px] rounded-xl border border-border bg-elevated px-3.5 py-3 font-mono text-[14px] leading-[20px] text-ink"
                />
              </View>

              <Button
                label="Save Note Locally & Sync"
                variant="primary"
                size="lg"
                loading={saving}
                disabled={!noteTitle.trim() && !noteContent.trim()}
                onPress={() => void handleSave()}
              />
            </Card>
          ) : (
            <Card className="gap-3.5">
              <Input
                label="Task Title"
                value={taskTitle}
                onChangeText={setTaskTitle}
                placeholder="What needs to get done?"
              />

              <View className="gap-1.5">
                <Text variant="label">Priority</Text>
                <View className="flex-row gap-2">
                  {(
                    [
                      { label: "None", value: null },
                      { label: "Low", value: "low" },
                      { label: "Medium", value: "medium" },
                      { label: "High", value: "high" },
                    ] as const
                  ).map((item) => (
                    <Chip
                      key={item.label}
                      label={item.label}
                      selected={taskPriority === item.value}
                      variant={item.value === "high" ? "amber" : "sage"}
                      onPress={() => setTaskPriority(item.value)}
                    />
                  ))}
                </View>
              </View>

              <View className="gap-2">
                <View className="flex-row items-center justify-between">
                  <Text variant="label">
                    Due Date{dueDay ? ` · ${formatReadableIsoDay(dueDay)}` : ""}
                  </Text>
                  <Pressable
                    onPress={() => setShowCalendar((v) => !v)}
                    className="flex-row items-center gap-1"
                  >
                    <CalendarDays size={13} color={palette.sage} />
                    <Text className="text-xs font-semibold text-sage">
                      {showCalendar ? "Hide Calendar" : "Calendar"}
                    </Text>
                  </Pressable>
                </View>

                {showCalendar ? (
                  <CalendarPicker
                    selectedDate={dueDay}
                    onSelectDate={(iso) => setTaskDueDate(iso ?? "")}
                    showQuickChips
                    allowClear
                    compact
                  />
                ) : (
                  <View className="flex-row flex-wrap gap-2">
                    <Chip
                      label="None"
                      selected={!taskDueDate}
                      onPress={() => setTaskDueDate("")}
                    />
                    <Chip
                      label="Today"
                      selected={dueDay === todayIsoDate()}
                      onPress={() => setTaskDueDate(todayIsoDate())}
                    />
                    <Chip
                      label="Pick Date"
                      selected={false}
                      variant="amber"
                      onPress={() => setShowCalendar(true)}
                    />
                  </View>
                )}

                <TextInput
                  value={taskDueDate}
                  onChangeText={setTaskDueDate}
                  placeholder="YYYY-MM-DD (optional)"
                  placeholderTextColor={palette.muted}
                  className="rounded-xl border border-border bg-elevated px-3.5 py-2.5 text-[14px] text-ink"
                />
              </View>

              <Input
                label="Tags"
                value={taskTagsText}
                onChangeText={setTaskTagsText}
                placeholder="work, infra, reading"
                autoCapitalize="none"
              />

              <View className="gap-1.5">
                <Text variant="label">Recurrence</Text>
                <View className="flex-row gap-2">
                  {[null, "daily", "weekly", "monthly"].map((rec) => (
                    <Chip
                      key={rec ?? "none"}
                      label={rec ?? "Once"}
                      selected={taskRecurrence === rec}
                      onPress={() => setTaskRecurrence(rec)}
                    />
                  ))}
                </View>
              </View>

              {feedback ? <Badge label={feedback} variant="sage" /> : null}

              <Button
                label="Create Task Locally & Sync"
                variant="primary"
                size="lg"
                loading={saving}
                disabled={!taskTitle.trim()}
                onPress={() => void handleSave()}
              />
            </Card>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
