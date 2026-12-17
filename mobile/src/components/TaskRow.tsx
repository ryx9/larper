import { Calendar, Check, Clock, Pencil } from "lucide-react-native";
import React from "react";
import { Pressable, View } from "react-native";

import { Badge } from "@/components/ui/Badge";
import { Text } from "@/components/ui/Text";
import { cn } from "@/lib/cn";
import { useApp } from "@/providers/AppProvider";
import type { LocalTask } from "@/types/api";

export interface TaskRowProps {
  task: LocalTask;
  onToggle: (task: LocalTask) => void;
  onPress: (task: LocalTask) => void;
}

export function TaskRow({ task, onToggle, onPress }: TaskRowProps) {
  const { palette } = useApp();
  const isOverdue = task.is_overdue && !task.is_done;

  return (
    <View
      className={cn(
        "flex-row items-start gap-3 rounded-2xl border px-3.5 py-3",
        isOverdue
          ? "border-amber/40 bg-amber-soft/35"
          : "border-border bg-surface"
      )}
    >
      <Pressable
        onPress={() => onToggle(task)}
        hitSlop={10}
        className={cn(
          "mt-0.5 h-6 w-6 items-center justify-center rounded-lg border",
          task.is_done
            ? "border-sage bg-sage"
            : isOverdue
            ? "border-amber bg-transparent"
            : "border-border bg-elevated"
        )}
      >
        {task.is_done ? <Check size={14} color="#FFFFFF" strokeWidth={3} /> : null}
      </Pressable>

      <Pressable
        onPress={() => onPress(task)}
        className="flex-1 gap-1.5 active:opacity-80"
      >
        <View className="flex-row items-center justify-between gap-2">
          <Text
            className={cn(
              "flex-1 text-[15px] font-medium leading-[21px]",
              task.is_done ? "text-muted line-through" : "text-ink"
            )}
            numberOfLines={2}
          >
            {task.title}
          </Text>
          <View className="flex-row items-center gap-1.5">
            {task.sync_status === "pending" ? (
              <Badge label="Queued" variant="amber" />
            ) : task.sync_status === "conflict" ? (
              <Badge label="Conflict" variant="danger" />
            ) : null}
            <Pencil size={13} color={palette.muted} />
          </View>
        </View>

        <View className="flex-row flex-wrap items-center gap-1.5">
          {task.priority ? (
            <Badge
              label={
                task.priority === "high"
                  ? "High"
                  : task.priority === "medium"
                  ? "Medium"
                  : "Low"
              }
              variant={
                task.priority === "high"
                  ? "amber"
                  : task.priority === "medium"
                  ? "sage"
                  : "default"
              }
            />
          ) : null}

          {task.due_date ? (
            <Badge
              label={task.due_label || task.due_date}
              variant={isOverdue ? "danger" : "default"}
              icon={
                isOverdue ? (
                  <Clock size={11} color={palette.danger} />
                ) : (
                  <Calendar size={11} color={palette.secondary} />
                )
              }
            />
          ) : null}

          {task.note_title ? (
            <Text variant="caption" numberOfLines={1} className="max-w-[160px]">
              {task.note_title}
            </Text>
          ) : null}

          {task.tags.slice(0, 3).map((tag) => (
            <Badge key={tag} label={`#${tag}`} variant="sage" />
          ))}
        </View>
      </Pressable>
    </View>
  );
}
