import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { Check, FileText, Trash2 } from "lucide-react-native";
import React, { useEffect, useState } from "react";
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

import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Chip, Input } from "@/components/ui/Input";
import { Text } from "@/components/ui/Text";
import { todayIsoDate } from "@/lib/markdown";
import { useApp } from "@/providers/AppProvider";
import type { LocalTask, TaskPriority } from "@/types/api";

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return todayIsoDate(d);
}

export default function TaskDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const {
    ready,
    repository,
    dataVersion,
    palette,
    updateTask,
    toggleTaskComplete,
    deleteTask,
  } = useApp();

  const [task, setTask] = useState<LocalTask | null>(null);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<TaskPriority | null>(null);
  const [dueDate, setDueDate] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [recurrence, setRecurrence] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!ready || !repository || !id) return;
    let active = true;
    void (async () => {
      try {
        const found = await repository.getTaskById(decodeURIComponent(id));
        if (!active) return;
        setTask(found);
        if (found) {
          setTitle(found.title);
          setPriority(found.priority);
          setDueDate(found.due_date ?? "");
          setTagsText(found.tags.join(", "));
          setRecurrence(found.recurrence);
        }
      } catch (err) {
        console.error("Failed to load task:", err);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [ready, repository, id, dataVersion]);

  const handleToggleComplete = async () => {
    if (!task) return;
    try {
      await toggleTaskComplete(task.local_id);
    } catch (err) {
      Alert.alert(
        "Could not update task",
        err instanceof Error ? err.message : "Failed to toggle task status"
      );
    }
  };

  const handleSave = async () => {
    if (!task || !title.trim()) return;
    setSaving(true);
    try {
      const parsedTags = tagsText
        .split(/[\s,]+/)
        .map((t) => t.replace(/^#/, "").trim())
        .filter(Boolean);
      await updateTask(task.local_id, {
        title: title.trim(),
        priority,
        due_date: dueDate.trim() || null,
        tags: parsedTags,
        recurrence,
      });
      router.back();
    } catch (err) {
      Alert.alert(
        "Could not save task",
        err instanceof Error ? err.message : "Failed to save task changes"
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = () => {
    if (!task) return;
    Alert.alert("Delete Task", `Delete "${task.title}"?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          void (async () => {
            try {
              await deleteTask(task.local_id);
              router.back();
            } catch (err) {
              Alert.alert(
                "Could not delete task",
                err instanceof Error ? err.message : "Failed to delete task"
              );
            }
          })();
        },
      },
    ]);
  };

  if (loading) {
    return (
      <View className="flex-1 items-center justify-center bg-canvas">
        <ActivityIndicator size="large" color={palette.sage} />
      </View>
    );
  }

  if (!task) {
    return (
      <View className="flex-1 items-center justify-center bg-canvas px-6">
        <Text variant="h2">Task not found</Text>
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
          title: "Task Details",
          headerRight: () => (
            <Pressable
              onPress={handleDelete}
              hitSlop={8}
              className="rounded-xl border border-border bg-surface p-1.5"
            >
              <Trash2 size={16} color={palette.danger} />
            </Pressable>
          ),
        }}
      />

      <ScrollView
        className="flex-1"
        contentContainerClassName="gap-4 px-4 pb-12 pt-3"
        keyboardShouldPersistTaps="handled"
      >
        <View className="flex-row flex-wrap items-center gap-2">
          <Badge
            label={task.is_done ? "Completed" : task.is_overdue ? "Overdue" : "Active"}
            variant={task.is_done ? "ok" : task.is_overdue ? "danger" : "sage"}
          />
          <Badge
            label={task.sync_status === "synced" ? `Rev ${task.revision}` : task.sync_status}
            variant={task.sync_status === "pending" ? "amber" : "default"}
          />
        </View>

        <Button
          label={task.is_done ? "Reopen Task" : "Mark Complete"}
          variant={task.is_done ? "secondary" : "sage"}
          size="md"
          icon={<Check size={16} color={task.is_done ? palette.ink : "#FFFFFF"} />}
          onPress={() => void handleToggleComplete()}
        />

        <Card className="gap-3.5">
          <Input label="Title" value={title} onChangeText={setTitle} />

          <View className="gap-1.5">
            <Text variant="label">Priority</Text>
            <View className="flex-row flex-wrap gap-2">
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
                  selected={priority === item.value}
                  variant={item.value === "high" ? "amber" : "sage"}
                  onPress={() => setPriority(item.value)}
                />
              ))}
            </View>
          </View>

          <View className="gap-1.5">
            <Text variant="label">Due Date</Text>
            <View className="flex-row flex-wrap gap-2">
              <Chip label="None" selected={!dueDate} onPress={() => setDueDate("")} />
              <Chip
                label="Today"
                selected={dueDate === todayIsoDate()}
                onPress={() => setDueDate(todayIsoDate())}
              />
              <Chip
                label="Tomorrow"
                selected={dueDate === addDaysIso(1)}
                onPress={() => setDueDate(addDaysIso(1))}
              />
            </View>
            <TextInput
              value={dueDate}
              onChangeText={setDueDate}
              placeholder="YYYY-MM-DD"
              placeholderTextColor={palette.muted}
              className="mt-1 rounded-xl border border-border bg-elevated px-3.5 py-2.5 text-[14px] text-ink"
            />
          </View>

          <Input
            label="Tags"
            value={tagsText}
            onChangeText={setTagsText}
            placeholder="comma or space separated"
            autoCapitalize="none"
          />

          <View className="gap-1.5">
            <Text variant="label">Recurrence</Text>
            <View className="flex-row flex-wrap gap-2">
              {[null, "daily", "weekly", "monthly"].map((rec) => (
                <Chip
                  key={rec ?? "none"}
                  label={rec ?? "Once"}
                  selected={recurrence === rec}
                  onPress={() => setRecurrence(rec)}
                />
              ))}
            </View>
          </View>

          <Button
            label="Save Task Changes"
            variant="primary"
            size="lg"
            loading={saving}
            onPress={() => void handleSave()}
          />
        </Card>

        {task.note_id != null || task.note_local_id ? (
          <Pressable
            onPress={() =>
              router.push(
                `/note/${encodeURIComponent(
                  task.note_local_id ?? String(task.note_id)
                )}`
              )
            }
            className="flex-row items-center gap-3 rounded-2xl border border-border bg-surface p-4 active:opacity-85"
          >
            <FileText size={18} color={palette.sage} />
            <View className="flex-1">
              <Text className="font-medium text-ink">
                Open Source Note: {task.note_title || task.file_path || `#${task.note_id}`}
              </Text>
              {task.file_path ? <Text variant="caption">{task.file_path}</Text> : null}
            </View>
          </Pressable>
        ) : null}

        <Button
          label="Delete Task"
          variant="danger"
          size="md"
          icon={<Trash2 size={15} color="#FFFFFF" />}
          onPress={handleDelete}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
