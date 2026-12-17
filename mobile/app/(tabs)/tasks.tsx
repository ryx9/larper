import { useLocalSearchParams, useRouter } from "expo-router";
import {
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ListChecks,
  Plus,
  Search as SearchIcon,
} from "lucide-react-native";
import React, { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { CalendarPicker } from "@/components/CalendarPicker";
import { ConnectionPill } from "@/components/ConnectionPill";
import { TaskRow } from "@/components/TaskRow";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Chip } from "@/components/ui/Input";
import { Text } from "@/components/ui/Text";
import {
  buildTaskDateMarkers,
  extractIsoDay,
  formatReadableIsoDay,
} from "@/lib/calendar";
import { todayIsoDate } from "@/lib/markdown";
import { useApp } from "@/providers/AppProvider";
import type { LocalTask, TaskPriority } from "@/types/api";

export default function TasksScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ view?: string; date?: string }>();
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
    toggleTaskComplete,
  } = useApp();

  const today = todayIsoDate();
  const [viewMode, setViewMode] = useState<"list" | "calendar">(
    params.view === "calendar" ? "calendar" : "list"
  );
  const [selectedDay, setSelectedDay] = useState<string>(
    extractIsoDay(params.date) ?? today
  );

  useEffect(() => {
    if (params.view === "calendar" || params.view === "list") {
      setViewMode(params.view);
    }
    const paramDay = extractIsoDay(params.date);
    if (paramDay) {
      setSelectedDay(paramDay);
    }
  }, [params.view, params.date]);

  const [allTasks, setAllTasks] = useState<LocalTask[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [priorityFilter, setPriorityFilter] = useState<TaskPriority | null>(null);
  const [dueFilter, setDueFilter] = useState<"all" | "overdue" | "today">("all");
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);
  const [showUnscheduled, setShowUnscheduled] = useState(false);

  useEffect(() => {
    if (!ready || !repository) return;
    let active = true;
    void (async () => {
      try {
        const list = await repository.listTasks({ status: "all" });
        if (active) setAllTasks(list);
      } catch (err) {
        console.error("Failed to load local tasks:", err);
      }
    })();
    return () => {
      active = false;
    };
  }, [ready, repository, dataVersion]);

  const availableTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of allTasks) {
      for (const tag of t.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([tag]) => tag);
  }, [allTasks]);

  const filteredTasks = useMemo(() => {
    return allTasks.filter((t) => {
      if (priorityFilter && t.priority !== priorityFilter) return false;
      if (tagFilter && !t.tags.some((tg) => tg.toLowerCase() === tagFilter.toLowerCase())) {
        return false;
      }
      if (viewMode === "list") {
        if (dueFilter === "overdue" && !(t.is_overdue && !t.is_done)) return false;
        if (dueFilter === "today" && extractIsoDay(t.due_date) !== today) return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matchTitle = t.title.toLowerCase().includes(q);
        const matchNote = (t.note_title ?? "").toLowerCase().includes(q);
        const matchTag = t.tags.some((tg) => tg.toLowerCase().includes(q));
        if (!matchTitle && !matchNote && !matchTag) return false;
      }
      return true;
    });
  }, [allTasks, priorityFilter, tagFilter, dueFilter, searchQuery, today, viewMode]);

  const overdueTasks = filteredTasks.filter((t) => !t.is_done && t.is_overdue);
  const activeTasks = filteredTasks.filter((t) => !t.is_done && !t.is_overdue);
  const completedTasks = filteredTasks.filter((t) => t.is_done);

  const calendarMarkers = useMemo(
    () => buildTaskDateMarkers(filteredTasks),
    [filteredTasks]
  );

  const selectedDayTasks = useMemo(
    () => filteredTasks.filter((t) => extractIsoDay(t.due_date) === selectedDay),
    [filteredTasks, selectedDay]
  );

  const unscheduledActiveTasks = useMemo(
    () => filteredTasks.filter((t) => !t.is_done && !extractIsoDay(t.due_date)),
    [filteredTasks]
  );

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
            <Text variant="display">Tasks</Text>
            <Text variant="caption">
              {overdueTasks.length} overdue • {activeTasks.length + overdueTasks.length} active
            </Text>
          </View>
          <View className="flex-row items-center gap-2">
            <ConnectionPill compact />
            <Pressable
              onPress={() =>
                router.push({
                  pathname: "/(tabs)/capture",
                  params:
                    viewMode === "calendar"
                      ? { mode: "task", dueDate: selectedDay }
                      : { mode: "task" },
                })
              }
              className="h-9 w-9 items-center justify-center rounded-full bg-amber active:opacity-85"
            >
              <Plus size={18} color="#FFFFFF" />
            </Pressable>
          </View>
        </View>

        {/* Segmented List / Calendar View Toggle */}
        <View className="flex-row gap-2 rounded-2xl border border-border bg-surface p-1">
          <Pressable
            onPress={() => setViewMode("list")}
            className={`flex-1 flex-row items-center justify-center gap-1.5 rounded-xl py-2 ${
              viewMode === "list" ? "bg-sage" : "bg-transparent"
            }`}
          >
            <ListChecks
              size={15}
              color={viewMode === "list" ? "#FFFFFF" : palette.secondary}
            />
            <Text
              className={`text-xs font-semibold ${
                viewMode === "list" ? "text-white" : "text-secondary"
              }`}
            >
              List
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setViewMode("calendar")}
            className={`flex-1 flex-row items-center justify-center gap-1.5 rounded-xl py-2 ${
              viewMode === "calendar" ? "bg-sage" : "bg-transparent"
            }`}
          >
            <CalendarDays
              size={15}
              color={viewMode === "calendar" ? "#FFFFFF" : palette.secondary}
            />
            <Text
              className={`text-xs font-semibold ${
                viewMode === "calendar" ? "text-white" : "text-secondary"
              }`}
            >
              Calendar
            </Text>
          </Pressable>
        </View>

        {/* Search box */}
        <View className="flex-row items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2">
          <SearchIcon size={16} color={palette.muted} />
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder="Filter tasks..."
            placeholderTextColor={palette.muted}
            className="flex-1 text-[14px] text-ink"
          />
        </View>

        {/* Priority & Due Filters */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View className="flex-row items-center gap-2">
            {viewMode === "list" ? (
              <>
                <Chip
                  label="All Due"
                  selected={dueFilter === "all"}
                  onPress={() => setDueFilter("all")}
                />
                <Chip
                  label="Overdue"
                  selected={dueFilter === "overdue"}
                  variant="amber"
                  onPress={() => setDueFilter(dueFilter === "overdue" ? "all" : "overdue")}
                />
                <Chip
                  label="Today"
                  selected={dueFilter === "today"}
                  onPress={() => setDueFilter(dueFilter === "today" ? "all" : "today")}
                />
                <View className="mx-1 h-4 w-px bg-border" />
              </>
            ) : null}
            {(["high", "medium", "low"] as const).map((p) => (
              <Chip
                key={p}
                label={p === "high" ? "High" : p === "medium" ? "Medium" : "Low"}
                selected={priorityFilter === p}
                variant={p === "high" ? "amber" : "sage"}
                onPress={() => setPriorityFilter(priorityFilter === p ? null : p)}
              />
            ))}
          </View>
        </ScrollView>

        {/* Tag Filters */}
        {availableTags.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View className="flex-row items-center gap-2">
              {tagFilter ? (
                <Chip
                  label="Clear tag"
                  selected
                  variant="amber"
                  onPress={() => setTagFilter(null)}
                />
              ) : null}
              {availableTags.map((tag) => (
                <Chip
                  key={tag}
                  label={`#${tag}`}
                  selected={tagFilter === tag}
                  onPress={() => setTagFilter(tagFilter === tag ? null : tag)}
                />
              ))}
            </View>
          </ScrollView>
        ) : null}

        {viewMode === "calendar" ? (
          <View className="gap-3.5">
            <CalendarPicker
              selectedDate={selectedDay}
              onSelectDate={(iso) => {
                if (iso) setSelectedDay(iso);
              }}
              markers={calendarMarkers}
              allowClear={false}
            />

            {/* Selected day tasks */}
            <View className="gap-2">
              <View className="flex-row items-center justify-between">
                <View className="flex-row items-center gap-2">
                  <Text variant="label">
                    {formatReadableIsoDay(selectedDay)} ({selectedDay})
                  </Text>
                  <Badge label={String(selectedDayTasks.length)} variant="sage" />
                </View>
                <Pressable
                  onPress={() =>
                    router.push({
                      pathname: "/(tabs)/capture",
                      params: { mode: "task", dueDate: selectedDay },
                    })
                  }
                  className="flex-row items-center gap-1 rounded-full border border-sage/40 bg-sage-soft px-2.5 py-1 active:opacity-80"
                >
                  <Plus size={12} color={palette.sage} />
                  <Text className="text-[11px] font-semibold text-sage">Add for day</Text>
                </Pressable>
              </View>

              {selectedDayTasks.length === 0 ? (
                <View className="items-center gap-2 rounded-2xl border border-border bg-surface px-4 py-6">
                  <CalendarDays size={22} color={palette.muted} />
                  <Text variant="secondary">No tasks scheduled for {formatReadableIsoDay(selectedDay)}</Text>
                </View>
              ) : (
                selectedDayTasks.map((task) => (
                  <TaskRow
                    key={task.local_id}
                    task={task}
                    onToggle={(t) => void handleToggleTask(t.local_id)}
                    onPress={(t) => router.push(`/task/${encodeURIComponent(t.local_id)}`)}
                  />
                ))
              )}
            </View>

            {/* Overdue tasks reminder inside Calendar view */}
            {overdueTasks.length > 0 ? (
              <View className="gap-2">
                <View className="flex-row items-center justify-between">
                  <Text variant="label" className="text-amber">
                    Overdue
                  </Text>
                  <Badge label={String(overdueTasks.length)} variant="danger" />
                </View>
                {overdueTasks.map((task) => (
                  <TaskRow
                    key={task.local_id}
                    task={task}
                    onToggle={(t) => void handleToggleTask(t.local_id)}
                    onPress={(t) => router.push(`/task/${encodeURIComponent(t.local_id)}`)}
                  />
                ))}
              </View>
            ) : null}

            {/* Unscheduled tasks */}
            {unscheduledActiveTasks.length > 0 ? (
              <View className="gap-2">
                <Pressable
                  onPress={() => setShowUnscheduled((v) => !v)}
                  className="flex-row items-center justify-between rounded-xl border border-border bg-surface px-3.5 py-2.5 active:opacity-80"
                >
                  <View className="flex-row items-center gap-2">
                    {showUnscheduled ? (
                      <ChevronDown size={16} color={palette.secondary} />
                    ) : (
                      <ChevronRight size={16} color={palette.secondary} />
                    )}
                    <Text variant="label">
                      No Due Date ({unscheduledActiveTasks.length})
                    </Text>
                  </View>
                  <Text variant="caption">{showUnscheduled ? "Hide" : "Show"}</Text>
                </Pressable>
                {showUnscheduled
                  ? unscheduledActiveTasks.map((task) => (
                      <TaskRow
                        key={task.local_id}
                        task={task}
                        onToggle={(t) => void handleToggleTask(t.local_id)}
                        onPress={(t) => router.push(`/task/${encodeURIComponent(t.local_id)}`)}
                      />
                    ))
                  : null}
              </View>
            ) : null}
          </View>
        ) : (
          <>
            {/* Overdue */}
            {overdueTasks.length > 0 ? (
              <View className="gap-2">
                <View className="flex-row items-center justify-between">
                  <Text variant="label" className="text-amber">
                    Overdue
                  </Text>
                  <Badge label={String(overdueTasks.length)} variant="danger" />
                </View>
                {overdueTasks.map((task) => (
                  <TaskRow
                    key={task.local_id}
                    task={task}
                    onToggle={(t) => void handleToggleTask(t.local_id)}
                    onPress={(t) => router.push(`/task/${encodeURIComponent(t.local_id)}`)}
                  />
                ))}
              </View>
            ) : null}

            {/* Active */}
            <View className="gap-2">
              <View className="flex-row items-center justify-between">
                <Text variant="label">Active</Text>
                <Badge label={String(activeTasks.length)} variant="sage" />
              </View>
              {activeTasks.length === 0 && overdueTasks.length === 0 ? (
                allTasks.length === 0 ? (
                  <View className="items-center gap-2 rounded-2xl border border-border bg-surface px-4 py-8">
                    <CheckCircle2 size={24} color={palette.sage} />
                    <Text variant="h3">No cached tasks yet</Text>
                    <Text variant="caption" className="text-center">
                      {isSyncing && syncStage
                        ? syncStage
                        : lastSyncError
                        ? `Last sync error: ${lastSyncError}`
                        : isConfigured
                        ? "Tap Sync Now to download tasks from your laptop."
                        : "Pair with your laptop in Settings to sync tasks."}
                    </Text>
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
                    ) : (
                      <Button
                        label="Connection Settings"
                        variant="secondary"
                        size="sm"
                        onPress={() => router.push("/settings")}
                      />
                    )}
                  </View>
                ) : (
                  <View className="items-center rounded-2xl border border-border bg-surface py-8">
                    <CheckCircle2 size={24} color={palette.sage} />
                    <Text variant="secondary" className="mt-2">
                      No matching active tasks
                    </Text>
                  </View>
                )
              ) : (
                activeTasks.map((task) => (
                  <TaskRow
                    key={task.local_id}
                    task={task}
                    onToggle={(t) => void handleToggleTask(t.local_id)}
                    onPress={(t) => router.push(`/task/${encodeURIComponent(t.local_id)}`)}
                  />
                ))
              )}
            </View>

            {/* Completed (collapsible) */}
            <View className="gap-2 pt-1">
              <Pressable
                onPress={() => setShowCompleted((v) => !v)}
                className="flex-row items-center justify-between rounded-xl border border-border bg-surface px-3.5 py-2.5 active:opacity-80"
              >
                <View className="flex-row items-center gap-2">
                  {showCompleted ? (
                    <ChevronDown size={16} color={palette.secondary} />
                  ) : (
                    <ChevronRight size={16} color={palette.secondary} />
                  )}
                  <Text variant="label">Completed ({completedTasks.length})</Text>
                </View>
                <Text variant="caption">{showCompleted ? "Hide" : "Show"}</Text>
              </Pressable>

              {showCompleted ? (
                completedTasks.length === 0 ? (
                  <Text variant="caption" className="px-2 py-2">
                    No completed tasks yet.
                  </Text>
                ) : (
                  completedTasks.map((task) => (
                    <TaskRow
                      key={task.local_id}
                      task={task}
                      onToggle={(t) => void handleToggleTask(t.local_id)}
                      onPress={(t) => router.push(`/task/${encodeURIComponent(t.local_id)}`)}
                    />
                  ))
                )
              ) : null}
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
