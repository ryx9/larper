import {
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  FilePlus2,
  ListPlus,
  Plus,
  RefreshCw,
  Sparkles,
} from "lucide-react-native";
import React from "react";
import { View } from "react-native";

import { Text } from "@/components/ui/Text";
import type { ThemeMode } from "@/theme/tokens";
import { selectTasksForWidget } from "@/widgets/store";
import {
  CORNER_DP,
  getMascotEmoji,
  resolveWidgetPalette,
  type AllWidgetConfigs,
  type SystemDynamicPalette,
  type WidgetKind,
  type WidgetPreviewSize,
  type WidgetSyncSnapshot,
} from "@/widgets/types";

export interface WidgetPreviewCardProps {
  kind: WidgetKind;
  configs: AllWidgetConfigs;
  snapshot: WidgetSyncSnapshot;
  appTheme: ThemeMode;
  systemPalette?: SystemDynamicPalette | null;
  previewSize?: WidgetPreviewSize;
}

const FILTER_LABELS: Record<string, string> = {
  today_overdue: "Today",
  overdue: "Overdue",
  high: "High",
  active: "All",
  tag: "Tag",
};

const PREVIEW_DIMENSIONS: Record<WidgetPreviewSize, { maxWidth?: number; rows: number; narrow: boolean; short: boolean }> = {
  "2x2": { maxWidth: 190, rows: 2, narrow: true, short: true },
  "4x2": { rows: 3, narrow: false, short: true },
  "4x3": { rows: 5, narrow: false, short: false },
  "4x4": { rows: 8, narrow: false, short: false },
};

export function WidgetPreviewCard({
  kind,
  configs,
  snapshot,
  appTheme,
  systemPalette,
  previewSize = "4x3",
}: WidgetPreviewCardProps) {
  const cfg = configs[kind];
  const pal = resolveWidgetPalette(cfg, appTheme, systemPalette);
  const radius = CORNER_DP[cfg.cornerStyle];
  const innerRadius = Math.max(8, Math.round(radius * 0.58));
  const mascot = getMascotEmoji(cfg.mascot);
  const opacity = Math.max(0.75, Math.min(1, cfg.opacityPercent / 100));
  const isCompact = cfg.density === "compact" || previewSize === "4x2" || previewSize === "2x2";
  const dims = PREVIEW_DIMENSIONS[previewSize];
  const totalTasks = snapshot.stats.activeCount + snapshot.stats.completedCount;
  const pct = totalTasks > 0 ? Math.round((snapshot.stats.completedCount / totalTasks) * 100) : 0;

  const taskFeed = snapshot.allTasks?.length ? snapshot.allTasks : snapshot.tasks;
  const visibleTasks = selectTasksForWidget(
    taskFeed,
    configs.tasks.filter,
    configs.tasks.filterTag,
    snapshot.todayIso || new Date().toISOString().slice(0, 10),
    Math.min(configs.tasks.maxItems, dims.rows)
  );

  const noteCount = snapshot.recentNotes?.length || (snapshot.pinnedNote ? 1 : 0);
  const activeNote = snapshot.recentNotes?.[0] ?? snapshot.pinnedNote;

  const filterBadge =
    configs.tasks.filter === "tag" && configs.tasks.filterTag.trim()
      ? `#${configs.tasks.filterTag.trim().replace(/^#/, "")}`
      : FILTER_LABELS[configs.tasks.filter] ?? "Today";

  return (
    <View className={dims.maxWidth ? "items-center" : undefined}>
      <View
        style={{
          backgroundColor: pal.surface,
          borderColor: pal.border,
          borderRadius: radius,
          opacity,
          width: dims.maxWidth ?? "100%",
        }}
        className="border p-3.5 shadow-sm"
      >
        {kind === "tasks" ? (
          <View className={isCompact ? "gap-1.5" : "gap-2"}>
            {/* Header */}
            <View className="flex-row items-center justify-between gap-2">
              <View className="flex-1">
                <Text
                  style={{ color: pal.ink }}
                  className="text-[14px] font-bold tracking-tight"
                  numberOfLines={1}
                >
                  {mascot ? `${mascot} ${cfg.title}` : cfg.title}
                </Text>
                {!dims.narrow ? (
                  <Text
                    style={{
                      color: snapshot.stats.overdueCount > 0 ? "#D45C4E" : pal.secondary,
                    }}
                    className="text-[10.5px] font-medium"
                  >
                    {snapshot.stats.pendingSyncCount > 0
                      ? `${snapshot.stats.activeCount} left · ${snapshot.stats.pendingSyncCount} queued`
                      : snapshot.stats.overdueCount > 0
                      ? `${snapshot.stats.activeCount} left · ${snapshot.stats.overdueCount} overdue`
                      : `${snapshot.stats.activeCount} left`}
                  </Text>
                ) : null}
              </View>

              <View className="flex-row items-center gap-1.5">
                {configs.tasks.showFilterCycle && !dims.narrow ? (
                  <View
                    style={{ backgroundColor: pal.accentSoft }}
                    className="rounded-full px-2.5 py-0.5"
                  >
                    <Text style={{ color: pal.accent }} className="text-[10.5px] font-bold">
                      {filterBadge}
                    </Text>
                  </View>
                ) : null}
                {configs.tasks.showSyncButton && !dims.narrow ? (
                  <View className="h-6 w-6 items-center justify-center">
                    <RefreshCw
                      size={13}
                      color={snapshot.stats.pendingSyncCount > 0 ? "#D97745" : pal.secondary}
                    />
                  </View>
                ) : null}
                {!dims.narrow ? (
                  <View className="h-6 w-6 items-center justify-center">
                    <Calendar size={13} color={pal.secondary} />
                  </View>
                ) : null}
                <View
                  style={{ backgroundColor: pal.accent, borderRadius: 10 }}
                  className="h-7 w-7 items-center justify-center"
                >
                  <Plus size={15} color={pal.onAccent} strokeWidth={2.5} />
                </View>
              </View>
            </View>

            {/* Progress bar */}
            {configs.tasks.showProgress && !dims.short ? (
              <View className="flex-row items-center gap-2 pt-0.5">
                <View
                  style={{ backgroundColor: pal.accentSoft }}
                  className="h-1.5 flex-1 overflow-hidden rounded-full"
                >
                  <View
                    style={{
                      backgroundColor: pal.accent,
                      width: `${pct}%`,
                    }}
                    className="h-full rounded-full"
                  />
                </View>
                <Text style={{ color: pal.secondary }} className="text-[10px] font-bold">
                  {pct}%
                </Text>
              </View>
            ) : null}

            {/* Task rows */}
            {visibleTasks.length === 0 ? (
              <View
                style={{ backgroundColor: pal.card, borderRadius: innerRadius }}
                className="items-center py-4"
              >
                <Text style={{ color: pal.secondary }} className="text-xs">
                  All caught up
                </Text>
              </View>
            ) : (
              visibleTasks.map((task) => {
                const isOverdue = task.is_overdue && !task.is_done;
                const pColor =
                  task.priority === "high"
                    ? "#D45C4E"
                    : task.priority === "medium"
                    ? "#D97745"
                    : task.priority === "low"
                    ? pal.accent
                    : "transparent";

                return (
                  <View
                    key={task.local_id}
                    style={{
                      backgroundColor: isOverdue ? `${pal.accentSoft}` : pal.card,
                      borderColor: isOverdue ? "#D45C4E66" : `${pal.border}88`,
                      borderWidth: 1,
                      borderRadius: innerRadius,
                    }}
                    className={`flex-row items-center gap-2 px-2 ${
                      isCompact ? "py-1.5" : "py-2"
                    }`}
                  >
                    {configs.tasks.showPriority ? (
                      <View
                        style={{ backgroundColor: pColor }}
                        className="h-4 w-[3px] rounded-full"
                      />
                    ) : null}
                    <View
                      style={{
                        borderColor: task.is_done
                          ? pal.accent
                          : isOverdue
                          ? "#D45C4E"
                          : pal.secondary,
                        backgroundColor: task.is_done ? pal.accent : "transparent",
                      }}
                      className="h-4 w-4 items-center justify-center rounded-[5px] border"
                    >
                      {task.is_done ? <Check size={10} color={pal.onAccent} strokeWidth={3} /> : null}
                    </View>
                    <Text
                      style={{ color: task.is_done ? pal.secondary : pal.ink }}
                      className={`flex-1 text-xs font-medium ${task.is_done ? "line-through" : ""}`}
                      numberOfLines={1}
                    >
                      {task.title}
                    </Text>
                    {task.due_label && !dims.narrow ? (
                      <Text
                        style={{ color: isOverdue ? "#D45C4E" : pal.secondary }}
                        className="text-[10px] font-semibold"
                      >
                        {task.due_label}
                      </Text>
                    ) : null}
                    {configs.tasks.showSnooze && isOverdue && !dims.narrow ? (
                      <View
                        style={{ backgroundColor: pal.card }}
                        className="rounded-md px-1.5 py-0.5"
                      >
                        <Text style={{ color: pal.accent }} className="text-[10px] font-bold">
                          Today
                        </Text>
                      </View>
                    ) : null}
                  </View>
                );
              })
            )}
          </View>
        ) : null}

        {kind === "capture" ? (
          <View className="gap-2">
            <View className="flex-row items-center justify-between gap-2">
              <Text
                style={{ color: pal.ink }}
                className="flex-1 text-[14px] font-bold"
                numberOfLines={1}
              >
                {mascot ? `${mascot} ${cfg.title}` : cfg.title}
              </Text>
              {!dims.narrow ? (
                <Text
                  style={{ color: snapshot.stats.overdueCount > 0 ? "#D45C4E" : pal.secondary }}
                  className="text-[10.5px] font-medium"
                >
                  {snapshot.stats.overdueCount > 0
                    ? `${snapshot.stats.activeCount} active · ${snapshot.stats.overdueCount} due`
                    : `${snapshot.stats.activeCount} active`}
                </Text>
              ) : null}
            </View>

            {!dims.short || previewSize === "4x2" ? (
              <Text style={{ color: pal.secondary }} className="text-[11.5px]" numberOfLines={1}>
                {configs.capture.promptText}
              </Text>
            ) : null}

            <View className="flex-row gap-1.5 pt-0.5">
              {configs.capture.showNoteButton ? (
                <View
                  style={{ backgroundColor: pal.accent, borderRadius: innerRadius }}
                  className="flex-1 flex-row items-center justify-center gap-1 py-2.5"
                >
                  <FilePlus2 size={14} color={pal.onAccent} />
                  {!dims.narrow ? (
                    <Text style={{ color: pal.onAccent }} className="text-xs font-bold">
                      Note
                    </Text>
                  ) : null}
                </View>
              ) : null}
              {configs.capture.showTaskButton ? (
                <View
                  style={{
                    backgroundColor: pal.accentSoft,
                    borderColor: pal.border,
                    borderWidth: 1,
                    borderRadius: innerRadius,
                  }}
                  className="flex-1 flex-row items-center justify-center gap-1 py-2.5"
                >
                  <ListPlus size={14} color={pal.ink} />
                  {!dims.narrow ? (
                    <Text style={{ color: pal.ink }} className="text-xs font-bold">
                      Task
                    </Text>
                  ) : null}
                </View>
              ) : null}
              {configs.capture.showAskButton ? (
                <View
                  style={{
                    backgroundColor: pal.card,
                    borderColor: pal.border,
                    borderWidth: 1,
                    borderRadius: innerRadius,
                  }}
                  className="flex-1 flex-row items-center justify-center gap-1 py-2.5"
                >
                  <Sparkles size={13} color={pal.ink} />
                  {!dims.narrow ? (
                    <Text style={{ color: pal.ink }} className="text-xs font-bold">
                      Ask
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </View>
          </View>
        ) : null}

        {kind === "note" ? (
          <View className="gap-2">
            <View className="flex-row items-center justify-between gap-2">
              <Text
                style={{ color: pal.accent }}
                className="flex-1 text-[11.5px] font-bold"
                numberOfLines={1}
              >
                {mascot ? `${mascot} ${cfg.title}` : cfg.title}
              </Text>
              {configs.note.showPager && noteCount > 1 && !dims.narrow ? (
                <View className="flex-row items-center gap-0.5">
                  <ChevronLeft size={14} color={pal.secondary} />
                  <Text style={{ color: pal.secondary }} className="text-[10.5px] font-bold">
                    1/{noteCount}
                  </Text>
                  <ChevronRight size={14} color={pal.secondary} />
                </View>
              ) : null}
            </View>

            <View
              style={{
                backgroundColor: pal.card,
                borderColor: `${pal.border}88`,
                borderWidth: 1,
                borderRadius: innerRadius,
              }}
              className="gap-1.5 p-3"
            >
              <Text style={{ color: pal.ink }} className="text-[13.5px] font-bold" numberOfLines={1}>
                {activeNote?.title || "No note pinned"}
              </Text>
              <Text
                style={{ color: pal.secondary }}
                className="text-[11.5px] leading-[17px]"
                numberOfLines={dims.short ? Math.min(3, configs.note.maxLines) : configs.note.maxLines}
              >
                {activeNote?.excerpt || "Open LARPer to create or pin a note."}
              </Text>
              <View className="flex-row items-center justify-between gap-2 pt-0.5">
                {configs.note.showTags && activeNote?.tags.length ? (
                  <Text
                    style={{ color: pal.accent }}
                    className="flex-1 text-[10.5px] font-semibold"
                    numberOfLines={1}
                  >
                    {activeNote.tags.slice(0, 3).map((t) => `#${t}`).join("  ")}
                  </Text>
                ) : (
                  <View className="flex-1" />
                )}
                {activeNote?.updatedLabel ? (
                  <Text style={{ color: pal.secondary }} className="text-[10px]">
                    {activeNote.updatedLabel}
                  </Text>
                ) : null}
              </View>
            </View>
          </View>
        ) : null}

        {kind === "stats" ? (
          <View className="items-center gap-2.5">
            <View className="w-full flex-row items-center justify-between gap-2">
              <Text
                style={{ color: pal.ink }}
                className="flex-1 text-[13px] font-bold"
                numberOfLines={1}
              >
                {mascot ? `${mascot} ${cfg.title}` : cfg.title}
              </Text>
              {configs.stats.showQuickAdd ? (
                <View
                  style={{ backgroundColor: pal.accent, borderRadius: 10 }}
                  className="h-7 w-7 items-center justify-center"
                >
                  <Plus size={15} color={pal.onAccent} strokeWidth={2.5} />
                </View>
              ) : null}
            </View>

            <View
              style={{
                borderColor: pal.accentSoft,
                borderWidth: 8,
              }}
              className="h-24 w-24 items-center justify-center rounded-full"
            >
              <Text style={{ color: pal.ink }} className="text-lg font-bold">
                {pct}%
              </Text>
              <Text style={{ color: pal.secondary }} className="text-[10.5px]">
                {snapshot.stats.activeCount} left
              </Text>
            </View>

            {configs.stats.showOverduePill && snapshot.stats.overdueCount > 0 ? (
              <View
                style={{ backgroundColor: "#D45C4E22" }}
                className="rounded-full px-3 py-0.5"
              >
                <Text style={{ color: "#D45C4E" }} className="text-[10.5px] font-bold">
                  {snapshot.stats.overdueCount} overdue
                </Text>
              </View>
            ) : configs.stats.showSyncState ? (
              <View
                style={{ backgroundColor: pal.accentSoft }}
                className="rounded-full px-3 py-0.5"
              >
                <Text style={{ color: pal.accent }} className="text-[10.5px] font-bold">
                  {snapshot.stats.pendingSyncCount > 0
                    ? `${snapshot.stats.pendingSyncCount} queued`
                    : "Synced"}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}
