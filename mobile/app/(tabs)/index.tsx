import { useRouter } from "expo-router";
import {
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  FilePlus2,
  LayoutGrid,
  ListPlus,
  Plus,
  QrCode,
  Settings,
  Sparkles,
} from "lucide-react-native";
import React, { useEffect, useState } from "react";
import {
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { ConflictBanner } from "@/components/ConflictBanner";
import { ConnectionPill } from "@/components/ConnectionPill";
import { NoteCard } from "@/components/NoteCard";
import { TaskRow } from "@/components/TaskRow";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Chip } from "@/components/ui/Input";
import { Text } from "@/components/ui/Text";
import { addDaysIso } from "@/lib/calendar";
import { todayIsoDate } from "@/lib/markdown";
import { useApp } from "@/providers/AppProvider";
import type { LocalNote, LocalTask } from "@/types/api";

export default function DashboardScreen() {
  const router = useRouter();
  const {
    ready,
    initError,
    repository,
    dataVersion,
    isConfigured,
    palette,
    conflicts,
    isSyncing,
    triggerSync,
    toggleTaskComplete,
    createNote,
    createTask,
  } = useApp();

  const [tasks, setTasks] = useState<LocalTask[]>([]);
  const [recentNotes, setRecentNotes] = useState<LocalNote[]>([]);
  const [captureKind, setCaptureKind] = useState<"note" | "task">("note");
  const [captureTitle, setCaptureTitle] = useState("");
  const [captureBody, setCaptureBody] = useState("");
  const [captureDueDate, setCaptureDueDate] = useState<string | null>(todayIsoDate());
  const [captureFeedback, setCaptureFeedback] = useState<string | null>(null);
  const [savingCapture, setSavingCapture] = useState(false);

  useEffect(() => {
    if (!ready || !repository) return;
    let active = true;
    void (async () => {
      try {
        const [allTasks, continueNotes] = await Promise.all([
          repository.listTasks({ status: "all" }),
          repository.getContinueReadingNotes(4),
        ]);
        if (!active) return;
        setTasks(allTasks);
        setRecentNotes(continueNotes);
      } catch (err) {
        console.error("Failed to load dashboard data:", err);
      }
    })();
    return () => {
      active = false;
    };
  }, [ready, repository, dataVersion]);

  const activeTasks = tasks.filter((t) => !t.is_done);
  const overdueTasks = activeTasks.filter((t) => t.is_overdue);
  const completedTasks = tasks.filter((t) => t.is_done);
  const totalTasks = tasks.length;
  const progressPct =
    totalTasks > 0 ? Math.round((completedTasks.length / totalTasks) * 100) : 0;

  const workloadTasks = [
    ...overdueTasks,
    ...activeTasks.filter((t) => !t.is_overdue),
  ].slice(0, 4);

  const handleToggleTask = async (taskId: string) => {
    try {
      await toggleTaskComplete(taskId);
    } catch (err) {
      Alert.alert(
        "Could not update task",
        err instanceof Error ? err.message : "Failed to update task"
      );
    }
  };

  const handleQuickCapture = async () => {
    const trimmedTitle = captureTitle.trim();
    const trimmedBody = captureBody.trim();
    if (!trimmedTitle && !trimmedBody) return;

    setSavingCapture(true);
    try {
      if (captureKind === "note") {
        await createNote({
          title: trimmedTitle || "Quick Note",
          content: trimmedBody || trimmedTitle,
          noteType: "page",
        });
        setCaptureFeedback("Note saved locally & queued for laptop sync");
      } else {
        await createTask({
          title: trimmedTitle || trimmedBody,
          dueDate: captureDueDate,
          priority: "medium",
        });
        setCaptureFeedback("Task added locally & queued for laptop sync");
      }
      setCaptureTitle("");
      setCaptureBody("");
      setTimeout(() => setCaptureFeedback(null), 3000);
    } catch (err) {
      Alert.alert(
        "Could not save",
        err instanceof Error ? err.message : "Failed to write to local database"
      );
    } finally {
      setSavingCapture(false);
    }
  };

  return (
    <SafeAreaView className="flex-1 bg-canvas" edges={["top"]}>
      <ScrollView
        className="flex-1"
        contentContainerClassName="gap-4 px-4 pb-10 pt-2"
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={isSyncing}
            onRefresh={() => void triggerSync({ ignoreBackoff: true, pullRemote: true })}
            tintColor={palette.sage}
          />
        }
      >
        {/* Header */}
        <View className="flex-row items-center justify-between">
          <View>
            <Text variant="display">LARPer</Text>
            <Text variant="caption">Personal Knowledge Companion</Text>
          </View>
          <View className="flex-row items-center gap-2">
            <ConnectionPill compact />
            <Pressable
              onPress={() => router.push("/widgets")}
              className="h-9 w-9 items-center justify-center rounded-full border border-border bg-surface active:opacity-80"
            >
              <LayoutGrid size={16} color={palette.amber} />
            </Pressable>
            <Pressable
              onPress={() => router.push("/ask")}
              className="h-9 w-9 items-center justify-center rounded-full border border-border bg-surface active:opacity-80"
            >
              <Sparkles size={16} color={palette.sage} />
            </Pressable>
            <Pressable
              onPress={() => router.push("/settings")}
              className="h-9 w-9 items-center justify-center rounded-full border border-border bg-surface active:opacity-80"
            >
              <Settings size={16} color={palette.secondary} />
            </Pressable>
          </View>
        </View>

        {initError ? (
          <Card className="border-danger/50 bg-danger-soft/40 gap-1">
            <Text variant="h3" className="text-danger">
              Local Database Error
            </Text>
            <Text variant="caption">{initError}</Text>
          </Card>
        ) : null}

        {/* First-time QR Pairing Onboarding */}
        {!isConfigured ? (
          <Card className="gap-3 border-sage/40 bg-sage-soft/50">
            <View className="flex-row items-center gap-3">
              <View className="h-10 w-10 items-center justify-center rounded-xl bg-sage">
                <QrCode size={20} color="#FFFFFF" />
              </View>
              <View className="flex-1">
                <Text variant="h3">Pair with Your Laptop</Text>
                <Text variant="caption">
                  Run `./scripts/start_tailscale_serve.sh` on your laptop and scan the terminal QR
                </Text>
              </View>
            </View>
            <View className="flex-row gap-2">
              <Button
                label="Scan Pairing QR"
                variant="sage"
                size="sm"
                className="flex-1"
                icon={<QrCode size={14} color="#FFFFFF" />}
                onPress={() => router.push("/settings?scan=1")}
              />
              <Button
                label="Manual Setup"
                variant="secondary"
                size="sm"
                className="flex-1"
                onPress={() => router.push("/settings")}
              />
            </View>
          </Card>
        ) : null}

        {/* Conflicts */}
        {conflicts.map((conflict) => (
          <ConflictBanner key={conflict.conflict_id} conflict={conflict} />
        ))}

        {/* Widget 1: Today's Workload */}
        <Card>
          <CardHeader>
            <View className="flex-row items-center gap-2">
              <CheckCircle2 size={18} color={palette.sage} />
              <Text variant="h2">Today&apos;s Workload</Text>
            </View>
            <View className="flex-row items-center gap-2">
              <Pressable
                onPress={() =>
                  router.push({ pathname: "/(tabs)/tasks", params: { view: "calendar" } })
                }
                hitSlop={6}
                className="flex-row items-center gap-1 rounded-full border border-border bg-elevated px-2.5 py-1 active:opacity-80"
              >
                <CalendarDays size={12} color={palette.sage} />
                <Text className="text-[11px] font-semibold text-sage">Calendar</Text>
              </Pressable>
              <Pressable
                onPress={() =>
                  router.push({ pathname: "/(tabs)/capture", params: { mode: "task" } })
                }
                hitSlop={6}
                className="h-7 w-7 items-center justify-center rounded-full bg-amber active:opacity-80"
              >
                <Plus size={14} color="#FFFFFF" />
              </Pressable>
            </View>
          </CardHeader>

          <View className="mb-3 flex-row gap-2">
            <View className="flex-1 rounded-xl border border-border bg-elevated px-3 py-2">
              <Text variant="caption">Active</Text>
              <Text variant="h1">{activeTasks.length}</Text>
            </View>
            <View className="flex-1 rounded-xl border border-amber/35 bg-amber-soft/45 px-3 py-2">
              <Text className="text-xs text-amber">Overdue</Text>
              <Text className="text-xl font-bold text-amber">
                {overdueTasks.length}
              </Text>
            </View>
            <View className="flex-1 rounded-xl border border-border bg-elevated px-3 py-2">
              <Text variant="caption">Done</Text>
              <Text variant="h1">
                {completedTasks.length}/{totalTasks}
              </Text>
            </View>
          </View>

          <View className="mb-3 h-2 overflow-hidden rounded-full bg-elevated">
            <View
              style={{ width: `${progressPct}%` }}
              className="h-full rounded-full bg-sage"
            />
          </View>

          {workloadTasks.length === 0 ? (
            <View className="items-center py-4">
              <Text variant="secondary">All caught up. Tap + to capture a task.</Text>
            </View>
          ) : (
            <View className="gap-2">
              {workloadTasks.map((task) => (
                <TaskRow
                  key={task.local_id}
                  task={task}
                  onToggle={(t) => void handleToggleTask(t.local_id)}
                  onPress={(t) => router.push(`/task/${encodeURIComponent(t.local_id)}`)}
                />
              ))}
              <Pressable
                onPress={() => router.push("/(tabs)/tasks")}
                className="mt-1 flex-row items-center justify-center gap-1 rounded-xl border border-border bg-elevated py-2 active:opacity-80"
              >
                <Text className="text-xs font-semibold text-sage">
                  Open All Tasks & Calendar
                </Text>
                <ArrowRight size={13} color={palette.sage} />
              </Pressable>
            </View>
          )}
        </Card>

        {/* Widget 2: Quick Capture */}
        <Card>
          <CardHeader>
            <View className="flex-row items-center gap-2">
              {captureKind === "note" ? (
                <FilePlus2 size={18} color={palette.amber} />
              ) : (
                <ListPlus size={18} color={palette.amber} />
              )}
              <Text variant="h2">Quick Capture</Text>
            </View>
            <View className="flex-row gap-1.5">
              <Chip
                label="Note"
                selected={captureKind === "note"}
                onPress={() => setCaptureKind("note")}
                variant="amber"
              />
              <Chip
                label="Task"
                selected={captureKind === "task"}
                onPress={() => setCaptureKind("task")}
                variant="amber"
              />
            </View>
          </CardHeader>

          <View className="gap-2.5">
            <TextInput
              value={captureTitle}
              onChangeText={setCaptureTitle}
              placeholder={
                captureKind === "note"
                  ? "Note title..."
                  : "Task title (e.g. Review Tailscale backup)..."
              }
              placeholderTextColor={palette.muted}
              className="rounded-xl border border-border bg-elevated px-3.5 py-2.5 text-[15px] text-ink"
            />
            {captureKind === "note" ? (
              <TextInput
                value={captureBody}
                onChangeText={setCaptureBody}
                placeholder="Write Markdown notes, #tags, or - [ ] checklists..."
                placeholderTextColor={palette.muted}
                multiline
                textAlignVertical="top"
                className="min-h-[84px] rounded-xl border border-border bg-elevated px-3.5 py-2.5 text-[14px] text-ink"
              />
            ) : (
              <View className="flex-row flex-wrap gap-1.5">
                <Chip
                  label="Today"
                  selected={captureDueDate === todayIsoDate()}
                  onPress={() => setCaptureDueDate(todayIsoDate())}
                />
                <Chip
                  label="Tomorrow"
                  selected={captureDueDate === addDaysIso(1)}
                  onPress={() => setCaptureDueDate(addDaysIso(1))}
                />
                <Chip
                  label="+7d"
                  selected={captureDueDate === addDaysIso(7)}
                  onPress={() => setCaptureDueDate(addDaysIso(7))}
                />
                <Chip
                  label="No Due"
                  selected={captureDueDate === null}
                  onPress={() => setCaptureDueDate(null)}
                />
              </View>
            )}

            <View className="flex-row items-center justify-between gap-2">
              <View className="flex-1">
                {captureFeedback ? (
                  <Badge label={captureFeedback} variant="sage" />
                ) : (
                  <Text variant="caption">Saves instantly offline via SQLite</Text>
                )}
              </View>
              <Button
                label={captureKind === "note" ? "Save Note" : "Add Task"}
                variant="primary"
                size="sm"
                loading={savingCapture}
                disabled={!captureTitle.trim() && !captureBody.trim()}
                onPress={() => void handleQuickCapture()}
              />
            </View>
          </View>
        </Card>

        {/* Widget 3: Continue Reading */}
        <Card>
          <CardHeader>
            <Text variant="h2">Continue Reading</Text>
            <Pressable
              onPress={() => router.push("/(tabs)/notes")}
              className="flex-row items-center gap-1"
            >
              <Text className="text-xs font-semibold text-sage">All Notes</Text>
              <ArrowRight size={13} color={palette.sage} />
            </Pressable>
          </CardHeader>

          {recentNotes.length === 0 ? (
            <View className="items-center gap-2 py-4">
              <Text variant="secondary">
                No cached notes yet. Connect to your laptop or capture a note above.
              </Text>
              <Button
                label="Setup Laptop Connection"
                variant="secondary"
                size="sm"
                onPress={() => router.push("/settings")}
              />
            </View>
          ) : (
            <View className="gap-2.5">
              {recentNotes.map((note) => (
                <NoteCard
                  key={note.local_id}
                  note={note}
                  compact
                  onPress={(n) =>
                    router.push(`/note/${encodeURIComponent(n.local_id)}`)
                  }
                />
              ))}
            </View>
          )}
        </Card>
      </ScrollView>
    </SafeAreaView>
  );
}
