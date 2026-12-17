import { Check, FilePlus2, ListPlus, Sparkles } from "lucide-react-native";
import React from "react";
import { View } from "react-native";

import { Text } from "@/components/ui/Text";
import type { ThemeMode } from "@/theme/tokens";
import {
  CORNER_DP,
  getMascotEmoji,
  resolveWidgetPalette,
  type AllWidgetConfigs,
  type SystemDynamicPalette,
  type WidgetKind,
  type WidgetSyncSnapshot,
} from "@/widgets/types";

export interface WidgetPreviewCardProps {
  kind: WidgetKind;
  configs: AllWidgetConfigs;
  snapshot: WidgetSyncSnapshot;
  appTheme: ThemeMode;
  systemPalette?: SystemDynamicPalette | null;
}

export function WidgetPreviewCard({
  kind,
  configs,
  snapshot,
  appTheme,
  systemPalette,
}: WidgetPreviewCardProps) {
  const cfg = configs[kind];
  const pal = resolveWidgetPalette(cfg, appTheme, systemPalette);
  const radius = CORNER_DP[cfg.cornerStyle];
  const innerRadius = Math.max(8, radius - 8);
  const mascot = getMascotEmoji(cfg.mascot);
  const opacity = Math.max(0.75, Math.min(1, cfg.opacityPercent / 100));
  const isCompact = cfg.density === "compact";

  return (
    <View
      style={{
        backgroundColor: pal.surface,
        borderColor: pal.border,
        borderRadius: radius,
        opacity,
      }}
      className="border p-4 shadow-sm"
    >
      {/* Cute header */}
      <View className="mb-3 flex-row items-center justify-between gap-2">
        <View className="flex-row items-center gap-2">
          {mascot ? (
            <View
              style={{ backgroundColor: pal.accentSoft, borderRadius: 999 }}
              className="h-7 w-7 items-center justify-center"
            >
              <Text className="text-sm">{mascot}</Text>
            </View>
          ) : null}
          <Text
            style={{ color: pal.ink }}
            className="text-[15px] font-bold tracking-tight"
            numberOfLines={1}
          >
            {cfg.title}
          </Text>
        </View>

        <View className="flex-row items-center gap-1.5">
          {kind === "tasks" ? (
            <>
              <View
                style={{ backgroundColor: pal.accentSoft }}
                className="rounded-full px-2 py-0.5"
              >
                <Text style={{ color: pal.accent }} className="text-[11px] font-semibold">
                  📅
                </Text>
              </View>
              <View
                style={{ backgroundColor: pal.accent }}
                className="rounded-full px-2 py-0.5"
              >
                <Text style={{ color: pal.onAccent }} className="text-[11px] font-bold">
                  +
                </Text>
              </View>
            </>
          ) : null}
          <View
            style={{ backgroundColor: pal.accentSoft }}
            className="rounded-full px-2.5 py-0.5"
          >
            <Text style={{ color: pal.accent }} className="text-[11px] font-semibold">
              {kind === "tasks"
                ? `${snapshot.stats.activeCount} left`
                : kind === "capture"
                ? `${snapshot.stats.overdueCount} overdue`
                : snapshot.pinnedNote?.updatedLabel || "Ready"}
            </Text>
          </View>
        </View>
      </View>

      {kind === "tasks" ? (
        <View className={isCompact ? "gap-1.5" : "gap-2"}>
          {configs.tasks.showProgress ? (
            <View
              style={{ backgroundColor: pal.card }}
              className="mb-1 h-1.5 overflow-hidden rounded-full"
            >
              <View
                style={{
                  backgroundColor: pal.accent,
                  width: `${
                    snapshot.stats.activeCount + snapshot.stats.completedCount > 0
                      ? Math.round(
                          (snapshot.stats.completedCount /
                            (snapshot.stats.activeCount + snapshot.stats.completedCount)) *
                            100
                        )
                      : 100
                  }%`,
                }}
                className="h-full rounded-full"
              />
            </View>
          ) : null}

          {snapshot.tasks.length === 0 ? (
            <View
              style={{ backgroundColor: pal.card, borderRadius: innerRadius }}
              className="items-center py-4"
            >
              <Text style={{ color: pal.secondary }} className="text-xs">
                All caught up! Nothing due right now.
              </Text>
            </View>
          ) : (
            snapshot.tasks.map((task) => (
              <View
                key={task.local_id}
                style={{
                  backgroundColor: pal.card,
                  borderColor: task.is_overdue ? pal.accent : "transparent",
                  borderWidth: task.is_overdue ? 1 : 0,
                  borderRadius: innerRadius,
                }}
                className={`flex-row items-center gap-2.5 px-3 ${
                  isCompact ? "py-1.5" : "py-2.5"
                }`}
              >
                <View
                  style={{
                    borderColor: task.is_done ? pal.accent : pal.secondary,
                    backgroundColor: task.is_done ? pal.accent : "transparent",
                  }}
                  className="h-4 w-4 items-center justify-center rounded-md border"
                >
                  {task.is_done ? <Check size={10} color={pal.onAccent} /> : null}
                </View>
                <Text
                  style={{ color: pal.ink }}
                  className="flex-1 text-xs font-medium"
                  numberOfLines={1}
                >
                  {task.title}
                </Text>
                {task.due_label ? (
                  <Text
                    style={{ color: task.is_overdue ? pal.accent : pal.secondary }}
                    className="text-[10px] font-semibold"
                  >
                    {task.due_label}
                  </Text>
                ) : null}
              </View>
            ))
          )}
        </View>
      ) : null}

      {kind === "capture" ? (
        <View className="gap-2.5">
          <View
            style={{ backgroundColor: pal.card, borderRadius: innerRadius }}
            className="px-3.5 py-2.5"
          >
            <Text style={{ color: pal.secondary }} className="text-xs">
              {configs.capture.promptText}
            </Text>
          </View>

          <View className="flex-row gap-2">
            {configs.capture.showNoteButton ? (
              <View
                style={{ backgroundColor: pal.accent, borderRadius: innerRadius }}
                className="flex-1 flex-row items-center justify-center gap-1.5 py-2.5"
              >
                <FilePlus2 size={14} color={pal.onAccent} />
                <Text style={{ color: pal.onAccent }} className="text-xs font-bold">
                  Note
                </Text>
              </View>
            ) : null}
            {configs.capture.showTaskButton ? (
              <View
                style={{ backgroundColor: pal.accentSoft, borderRadius: innerRadius }}
                className="flex-1 flex-row items-center justify-center gap-1.5 py-2.5"
              >
                <ListPlus size={14} color={pal.accent} />
                <Text style={{ color: pal.accent }} className="text-xs font-bold">
                  Task
                </Text>
              </View>
            ) : null}
            {configs.capture.showAskButton ? (
              <View
                style={{ backgroundColor: pal.card, borderRadius: innerRadius }}
                className="flex-1 flex-row items-center justify-center gap-1.5 py-2.5"
              >
                <Sparkles size={14} color={pal.ink} />
                <Text style={{ color: pal.ink }} className="text-xs font-bold">
                  Ask
                </Text>
              </View>
            ) : null}
          </View>
        </View>
      ) : null}

      {kind === "note" ? (
        <View
          style={{ backgroundColor: pal.card, borderRadius: innerRadius }}
          className="gap-2 p-3.5"
        >
          <Text style={{ color: pal.ink }} className="text-sm font-bold" numberOfLines={1}>
            {snapshot.pinnedNote?.title || "No note cached yet"}
          </Text>
          <Text
            style={{ color: pal.secondary }}
            className="text-xs leading-[18px]"
            numberOfLines={configs.note.maxLines}
          >
            {snapshot.pinnedNote?.excerpt ||
              "Sync with your laptop or capture a note to pin it on your Android home screen."}
          </Text>
          {configs.note.showTags && snapshot.pinnedNote?.tags.length ? (
            <View className="flex-row flex-wrap gap-1.5 pt-0.5">
              {snapshot.pinnedNote.tags.map((tag) => (
                <View
                  key={tag}
                  style={{ backgroundColor: pal.accentSoft }}
                  className="rounded-full px-2 py-0.5"
                >
                  <Text style={{ color: pal.accent }} className="text-[10px] font-semibold">
                    #{tag}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
