import {
  Check,
  Palette,
  Pin,
  RotateCcw,
  Sliders,
  Sparkles,
} from "lucide-react-native";
import React, { useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, Switch, TextInput, View } from "react-native";

import { WidgetPreviewCard } from "@/components/WidgetPreviewCard";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Chip, Input } from "@/components/ui/Input";
import { Text } from "@/components/ui/Text";
import { useApp } from "@/providers/AppProvider";
import type { LocalNote } from "@/types/api";
import {
  isNativeWidgetModuleAvailable,
  requestPinAndroidWidget,
} from "@/widgets/nativeBridge";
import { DEFAULT_WIDGET_CONFIGS } from "@/widgets/store";
import {
  MASCOT_OPTIONS,
  WIDGET_PRESETS,
  type TasksWidgetFilter,
  type WidgetColorMode,
  type WidgetCornerStyle,
  type WidgetDensity,
  type WidgetKind,
  type WidgetPresetId,
  type WidgetPreviewSize,
} from "@/widgets/types";

const CUSTOM_SWATCHES = [
  "#72C19E",
  "#F0A073",
  "#B49FF5",
  "#72BCE4",
  "#E08256",
  "#5EA398",
];

const PREVIEW_SIZES: Array<{ id: WidgetPreviewSize; label: string }> = [
  { id: "2x2", label: "2×2" },
  { id: "4x2", label: "4×2" },
  { id: "4x3", label: "4×3" },
  { id: "4x4", label: "4×4" },
];

export default function WidgetsStudioScreen() {
  const {
    ready,
    repository,
    themeMode,
    palette,
    dataVersion,
    widgetConfigs,
    widgetSnapshot,
    systemDynamicPalette,
    updateWidgetConfigs,
    refreshSystemDynamicPalette,
  } = useApp();

  const [activeKind, setActiveKind] = useState<WidgetKind>("tasks");
  const [previewSize, setPreviewSize] = useState<WidgetPreviewSize>("4x3");
  const [notes, setNotes] = useState<LocalNote[]>([]);
  const [pinning, setPinning] = useState(false);

  const nativeAvailable = isNativeWidgetModuleAvailable();

  useEffect(() => {
    if (!ready || !repository) return;
    let active = true;
    void (async () => {
      try {
        const list = await repository.listNotes({ limit: 50 });
        if (active) setNotes(list);
      } catch (err) {
        console.error("Failed to load notes for widget studio:", err);
      }
    })();
    return () => {
      active = false;
    };
  }, [ready, repository, dataVersion]);

  const handleSelectKind = (kind: WidgetKind) => {
    setActiveKind(kind);
    if (kind === "stats") setPreviewSize("2x2");
    else if (kind === "capture") setPreviewSize("4x2");
    else if (kind === "note") setPreviewSize("4x2");
    else setPreviewSize("4x3");
  };

  const activeStyle = widgetConfigs[activeKind];

  const updateStyleField = <K extends keyof typeof activeStyle>(
    field: K,
    val: (typeof activeStyle)[K]
  ) => {
    void updateWidgetConfigs((prev) => ({
      ...prev,
      [activeKind]: {
        ...prev[activeKind],
        [field]: val,
      },
    }));
  };

  const handlePinToHomeScreen = async () => {
    setPinning(true);
    try {
      const ok = await requestPinAndroidWidget(activeKind);
      if (ok) {
        Alert.alert(
          "Pin requested",
          "Confirm the prompt from your launcher to add this widget to your home screen."
        );
      } else {
        Alert.alert(
          "Add manually",
          "Direct pinning requires the installed Android app build. You can also long-press your home screen, open Widgets, and pick LARPer."
        );
      }
    } finally {
      setPinning(false);
    }
  };

  const handleReset = () => {
    void updateWidgetConfigs((prev) => ({
      ...prev,
      [activeKind]: DEFAULT_WIDGET_CONFIGS[activeKind],
    }));
  };

  const previewSnapshot = widgetSnapshot ?? {
    updatedAt: new Date().toISOString(),
    todayIso: new Date().toISOString().slice(0, 10),
    appTheme: themeMode,
    configs: widgetConfigs,
    syncMeta: {
      lastSyncAt: null,
      pendingCount: 0,
      isOnline: true,
    },
    stats: {
      activeCount: 2,
      overdueCount: 0,
      completedCount: 3,
      noteCount: notes.length,
      pendingSyncCount: 0,
    },
    tasks: [],
    allTasks: [],
    pinnedNote: null,
    recentNotes: [],
  };

  return (
    <ScrollView
      className="flex-1 bg-canvas"
      contentContainerClassName="gap-4 px-4 pb-12 pt-3"
      keyboardShouldPersistTaps="handled"
    >
      {/* Widget Type Switcher */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View className="flex-row gap-2">
          {(
            [
              { id: "tasks", label: "Tasks" },
              { id: "capture", label: "Capture" },
              { id: "note", label: "Note" },
              { id: "stats", label: "Pulse" },
            ] as Array<{ id: WidgetKind; label: string }>
          ).map((tab) => (
            <Chip
              key={tab.id}
              label={tab.label}
              selected={activeKind === tab.id}
              variant="amber"
              onPress={() => handleSelectKind(tab.id)}
            />
          ))}
        </View>
      </ScrollView>

      {/* Live Preview + Size Switcher */}
      <View className="gap-2">
        <View className="flex-row items-center justify-between gap-2">
          <Text variant="label">Preview</Text>
          <View className="flex-row items-center gap-1.5">
            {PREVIEW_SIZES.map((sz) => (
              <Pressable
                key={sz.id}
                onPress={() => setPreviewSize(sz.id)}
                className={`rounded-lg px-2 py-0.5 ${
                  previewSize === sz.id ? "bg-sage-soft" : "bg-elevated"
                }`}
              >
                <Text
                  className={`text-[11px] font-semibold ${
                    previewSize === sz.id ? "text-sage" : "text-secondary"
                  }`}
                >
                  {sz.label}
                </Text>
              </Pressable>
            ))}
            <Badge
              label={
                activeStyle.colorMode === "system"
                  ? "Dynamic"
                  : activeStyle.colorMode === "preset"
                  ? WIDGET_PRESETS[activeStyle.presetId].label
                  : activeStyle.colorMode === "custom"
                  ? activeStyle.customAccent
                  : "App"
              }
              variant="sage"
            />
          </View>
        </View>
        <WidgetPreviewCard
          kind={activeKind}
          configs={widgetConfigs}
          snapshot={previewSnapshot}
          appTheme={themeMode}
          systemPalette={systemDynamicPalette}
          previewSize={previewSize}
        />
      </View>

      {/* Pin Action */}
      <Card className="gap-2.5">
        <View className="flex-row items-center justify-between gap-3">
          <View className="flex-1">
            <Text variant="h3">Home Screen</Text>
            <Text variant="caption">
              {nativeAvailable
                ? "Widgets update live as you edit, sync, or resize."
                : "Changes save automatically. Pin from an installed Android build."}
            </Text>
          </View>
          <Button
            label="Add Widget"
            variant="primary"
            size="sm"
            loading={pinning}
            icon={<Pin size={14} color="#FFFFFF" />}
            onPress={() => void handlePinToHomeScreen()}
          />
        </View>
      </Card>

      {/* Colors */}
      <Card className="gap-3.5">
        <CardHeader className="mb-0">
          <View className="flex-row items-center gap-2">
            <Palette size={17} color={palette.sage} />
            <Text variant="h2">Colors</Text>
          </View>
          <Pressable
            onPress={() => void refreshSystemDynamicPalette()}
            className="rounded-lg bg-elevated px-2.5 py-1"
          >
            <Text className="text-[11px] font-semibold text-sage">Refresh wallpaper</Text>
          </Pressable>
        </CardHeader>

        <View className="flex-row flex-wrap gap-2">
          {(
            [
              { id: "system", label: "Material You" },
              { id: "preset", label: "Presets" },
              { id: "app", label: "Match app" },
              { id: "custom", label: "Custom" },
            ] as Array<{ id: WidgetColorMode; label: string }>
          ).map((modeOpt) => (
            <Chip
              key={modeOpt.id}
              label={modeOpt.label}
              selected={activeStyle.colorMode === modeOpt.id}
              onPress={() => updateStyleField("colorMode", modeOpt.id)}
            />
          ))}
        </View>

        {activeStyle.colorMode === "system" ? (
          <View className="gap-2 rounded-xl border border-border bg-elevated p-3">
            <Text variant="caption" className="leading-[18px] text-secondary">
              Follows your Android 12+ wallpaper colors and system light or dark theme.
            </Text>
            {systemDynamicPalette ? (
              <View className="flex-row items-center gap-2">
                {[
                  systemDynamicPalette.surface,
                  systemDynamicPalette.card,
                  systemDynamicPalette.accentSoft,
                  systemDynamicPalette.accent,
                ].map((hex, i) => (
                  <View
                    key={`${hex}-${i}`}
                    style={{ backgroundColor: hex, borderColor: palette.border }}
                    className="h-6 w-6 rounded-full border"
                  />
                ))}
                <Text variant="caption">Active wallpaper palette</Text>
              </View>
            ) : null}
          </View>
        ) : null}

        {activeStyle.colorMode === "preset" ? (
          <View className="flex-row flex-wrap gap-2">
            {(Object.keys(WIDGET_PRESETS) as WidgetPresetId[]).map((pid) => {
              const preset = WIDGET_PRESETS[pid];
              const pColors = preset[themeMode];
              const selected = activeStyle.presetId === pid;
              return (
                <Pressable
                  key={pid}
                  onPress={() => updateStyleField("presetId", pid)}
                  style={{
                    backgroundColor: pColors.surface,
                    borderColor: selected ? pColors.accent : pColors.border,
                    borderWidth: selected ? 2 : 1,
                  }}
                  className="flex-row items-center gap-2 rounded-2xl px-3 py-2"
                >
                  <View
                    style={{ backgroundColor: pColors.accent }}
                    className="h-4 w-4 items-center justify-center rounded-full"
                  >
                    {selected ? <Check size={10} color={pColors.onAccent} /> : null}
                  </View>
                  <Text style={{ color: pColors.ink }} className="text-xs font-semibold">
                    {preset.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {activeStyle.colorMode === "custom" ? (
          <View className="gap-2.5">
            <View className="flex-row flex-wrap items-center gap-2.5">
              {CUSTOM_SWATCHES.map((hex) => (
                <Pressable
                  key={hex}
                  onPress={() => updateStyleField("customAccent", hex)}
                  style={{
                    backgroundColor: hex,
                    borderWidth: activeStyle.customAccent === hex ? 3 : 1,
                    borderColor:
                      activeStyle.customAccent === hex ? palette.ink : palette.border,
                  }}
                  className="h-8 w-8 rounded-full"
                />
              ))}
            </View>
            <Input
              label="Accent hex"
              value={activeStyle.customAccent}
              onChangeText={(txt) => updateStyleField("customAccent", txt)}
              placeholder="#72C19E"
              autoCapitalize="none"
            />
          </View>
        ) : null}
      </Card>

      {/* Style & Shape */}
      <Card className="gap-3.5">
        <View className="flex-row items-center gap-2">
          <Sparkles size={17} color={palette.amber} />
          <Text variant="h2">Style</Text>
        </View>

        <Input
          label="Title"
          value={activeStyle.title}
          onChangeText={(txt) => updateStyleField("title", txt)}
          placeholder="Widget title"
        />

        <View className="gap-1.5">
          <Text variant="label">Icon badge</Text>
          <View className="flex-row flex-wrap gap-2">
            {MASCOT_OPTIONS.map((m) => (
              <Chip
                key={m.id}
                label={m.emoji ? `${m.emoji} ${m.label}` : m.label}
                selected={activeStyle.mascot === m.id}
                onPress={() => updateStyleField("mascot", m.id)}
              />
            ))}
          </View>
        </View>

        <View className="gap-1.5">
          <Text variant="label">Corners</Text>
          <View className="flex-row gap-2">
            {(
              [
                { id: "crisp", label: "Crisp" },
                { id: "soft", label: "Soft" },
                { id: "bubbly", label: "Round" },
              ] as Array<{ id: WidgetCornerStyle; label: string }>
            ).map((c) => (
              <Chip
                key={c.id}
                label={c.label}
                selected={activeStyle.cornerStyle === c.id}
                onPress={() => updateStyleField("cornerStyle", c.id)}
              />
            ))}
          </View>
        </View>

        <View className="flex-row gap-4">
          <View className="flex-1 gap-1.5">
            <Text variant="label">Opacity</Text>
            <View className="flex-row flex-wrap gap-1.5">
              {[80, 90, 96, 100].map((pct) => (
                <Chip
                  key={pct}
                  label={`${pct}%`}
                  selected={activeStyle.opacityPercent === pct}
                  onPress={() => updateStyleField("opacityPercent", pct)}
                />
              ))}
            </View>
          </View>
          <View className="flex-1 gap-1.5">
            <Text variant="label">Density</Text>
            <View className="flex-row gap-1.5">
              {(["cozy", "compact"] as WidgetDensity[]).map((d) => (
                <Chip
                  key={d}
                  label={d === "cozy" ? "Relaxed" : "Compact"}
                  selected={activeStyle.density === d}
                  onPress={() => updateStyleField("density", d)}
                />
              ))}
            </View>
          </View>
        </View>
      </Card>

      {/* Widget-Specific Options */}
      <Card className="gap-3.5">
        <View className="flex-row items-center gap-2">
          <Sliders size={17} color={palette.sage} />
          <Text variant="h2">
            {activeKind === "tasks"
              ? "Tasks options"
              : activeKind === "capture"
              ? "Capture actions"
              : activeKind === "note"
              ? "Note options"
              : "Pulse options"}
          </Text>
        </View>

        {activeKind === "tasks" ? (
          <View className="gap-3">
            <View className="gap-1.5">
              <Text variant="label">Default filter</Text>
              <View className="flex-row flex-wrap gap-2">
                {(
                  [
                    { id: "today_overdue", label: "Today" },
                    { id: "overdue", label: "Overdue" },
                    { id: "high", label: "High priority" },
                    { id: "active", label: "All active" },
                    { id: "tag", label: "By tag" },
                  ] as Array<{ id: TasksWidgetFilter; label: string }>
                ).map((f) => (
                  <Chip
                    key={f.id}
                    label={f.label}
                    selected={widgetConfigs.tasks.filter === f.id}
                    onPress={() =>
                      void updateWidgetConfigs((prev) => ({
                        ...prev,
                        tasks: { ...prev.tasks, filter: f.id },
                      }))
                    }
                  />
                ))}
              </View>
            </View>

            {widgetConfigs.tasks.filter === "tag" ? (
              <Input
                label="Tag"
                value={widgetConfigs.tasks.filterTag}
                onChangeText={(txt) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    tasks: { ...prev.tasks, filterTag: txt },
                  }))
                }
                placeholder="work"
              />
            ) : null}

            <View className="gap-1.5">
              <Text variant="label">Max rows</Text>
              <View className="flex-row flex-wrap gap-2">
                {[3, 4, 5, 6, 8].map((cnt) => (
                  <Chip
                    key={cnt}
                    label={String(cnt)}
                    selected={widgetConfigs.tasks.maxItems === cnt}
                    onPress={() =>
                      void updateWidgetConfigs((prev) => ({
                        ...prev,
                        tasks: { ...prev.tasks, maxItems: cnt },
                      }))
                    }
                  />
                ))}
              </View>
            </View>

            <View className="flex-row items-center justify-between py-1">
              <Text variant="body">Progress bar</Text>
              <Switch
                value={widgetConfigs.tasks.showProgress}
                onValueChange={(v) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    tasks: { ...prev.tasks, showProgress: v },
                  }))
                }
              />
            </View>

            <View className="flex-row items-center justify-between py-1">
              <Text variant="body">Priority indicator</Text>
              <Switch
                value={widgetConfigs.tasks.showPriority}
                onValueChange={(v) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    tasks: { ...prev.tasks, showPriority: v },
                  }))
                }
              />
            </View>

            <View className="flex-row items-center justify-between gap-3 py-1">
              <View className="flex-1">
                <Text variant="body">Quick snooze</Text>
                <Text variant="caption">Show a Today button on overdue items</Text>
              </View>
              <Switch
                value={widgetConfigs.tasks.showSnooze}
                onValueChange={(v) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    tasks: { ...prev.tasks, showSnooze: v },
                  }))
                }
              />
            </View>

            <View className="flex-row items-center justify-between gap-3 py-1">
              <View className="flex-1">
                <Text variant="body">Filter switcher</Text>
                <Text variant="caption">Cycle views directly on the widget</Text>
              </View>
              <Switch
                value={widgetConfigs.tasks.showFilterCycle}
                onValueChange={(v) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    tasks: { ...prev.tasks, showFilterCycle: v },
                  }))
                }
              />
            </View>

            <View className="flex-row items-center justify-between py-1">
              <Text variant="body">Sync button</Text>
              <Switch
                value={widgetConfigs.tasks.showSyncButton}
                onValueChange={(v) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    tasks: { ...prev.tasks, showSyncButton: v },
                  }))
                }
              />
            </View>

            <View className="flex-row items-center justify-between gap-3 py-1">
              <View className="flex-1">
                <Text variant="body">Complete inline</Text>
                <Text variant="caption">Tap checkbox to finish without opening the app</Text>
              </View>
              <Switch
                value={widgetConfigs.tasks.tapToToggle}
                onValueChange={(v) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    tasks: { ...prev.tasks, tapToToggle: v },
                  }))
                }
              />
            </View>
          </View>
        ) : null}

        {activeKind === "capture" ? (
          <View className="gap-3">
            <View className="gap-1.5">
              <Text variant="label">Prompt text</Text>
              <TextInput
                value={widgetConfigs.capture.promptText}
                onChangeText={(txt) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    capture: { ...prev.capture, promptText: txt },
                  }))
                }
                placeholder="Add a note or task..."
                placeholderTextColor={palette.muted}
                className="rounded-xl border border-border bg-elevated px-3.5 py-2.5 text-sm text-ink"
              />
            </View>

            <View className="flex-row items-center justify-between py-1">
              <Text variant="body">Note button</Text>
              <Switch
                value={widgetConfigs.capture.showNoteButton}
                onValueChange={(v) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    capture: { ...prev.capture, showNoteButton: v },
                  }))
                }
              />
            </View>

            <View className="flex-row items-center justify-between py-1">
              <Text variant="body">Task button</Text>
              <Switch
                value={widgetConfigs.capture.showTaskButton}
                onValueChange={(v) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    capture: { ...prev.capture, showTaskButton: v },
                  }))
                }
              />
            </View>

            <View className="flex-row items-center justify-between py-1">
              <Text variant="body">Ask button</Text>
              <Switch
                value={widgetConfigs.capture.showAskButton}
                onValueChange={(v) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    capture: { ...prev.capture, showAskButton: v },
                  }))
                }
              />
            </View>
          </View>
        ) : null}

        {activeKind === "note" ? (
          <View className="gap-3">
            <View className="flex-row gap-2">
              <Chip
                label="Latest"
                selected={widgetConfigs.note.mode === "latest"}
                onPress={() =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    note: { ...prev.note, mode: "latest" },
                  }))
                }
              />
              <Chip
                label="Pinned"
                selected={widgetConfigs.note.mode === "pinned"}
                onPress={() =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    note: { ...prev.note, mode: "pinned" },
                  }))
                }
              />
            </View>

            {widgetConfigs.note.mode === "pinned" ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <View className="flex-row gap-2">
                  {notes.slice(0, 15).map((n) => (
                    <Chip
                      key={n.local_id}
                      label={n.title}
                      selected={widgetConfigs.note.pinnedNoteLocalId === n.local_id}
                      variant="amber"
                      onPress={() =>
                        void updateWidgetConfigs((prev) => ({
                          ...prev,
                          note: {
                            ...prev.note,
                            pinnedNoteLocalId: n.local_id,
                          },
                        }))
                      }
                    />
                  ))}
                </View>
              </ScrollView>
            ) : null}

            <View className="gap-1.5">
              <Text variant="label">Body lines</Text>
              <View className="flex-row gap-2">
                {[3, 4, 5, 8].map((cnt) => (
                  <Chip
                    key={cnt}
                    label={`${cnt} lines`}
                    selected={widgetConfigs.note.maxLines === cnt}
                    onPress={() =>
                      void updateWidgetConfigs((prev) => ({
                        ...prev,
                        note: { ...prev.note, maxLines: cnt },
                      }))
                    }
                  />
                ))}
              </View>
            </View>

            <View className="flex-row items-center justify-between gap-3 py-1">
              <View className="flex-1">
                <Text variant="body">Note pager</Text>
                <Text variant="caption">Cycle recent notes with arrows on the widget</Text>
              </View>
              <Switch
                value={widgetConfigs.note.showPager}
                onValueChange={(v) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    note: { ...prev.note, showPager: v },
                  }))
                }
              />
            </View>

            <View className="flex-row items-center justify-between py-1">
              <Text variant="body">Show tags</Text>
              <Switch
                value={widgetConfigs.note.showTags}
                onValueChange={(v) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    note: { ...prev.note, showTags: v },
                  }))
                }
              />
            </View>
          </View>
        ) : null}

        {activeKind === "stats" ? (
          <View className="gap-3">
            <View className="flex-row items-center justify-between py-1">
              <Text variant="body">Overdue badge</Text>
              <Switch
                value={widgetConfigs.stats.showOverduePill}
                onValueChange={(v) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    stats: { ...prev.stats, showOverduePill: v },
                  }))
                }
              />
            </View>
            <View className="flex-row items-center justify-between py-1">
              <Text variant="body">Sync status badge</Text>
              <Switch
                value={widgetConfigs.stats.showSyncState}
                onValueChange={(v) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    stats: { ...prev.stats, showSyncState: v },
                  }))
                }
              />
            </View>
            <View className="flex-row items-center justify-between py-1">
              <Text variant="body">Quick add button</Text>
              <Switch
                value={widgetConfigs.stats.showQuickAdd}
                onValueChange={(v) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    stats: { ...prev.stats, showQuickAdd: v },
                  }))
                }
              />
            </View>
          </View>
        ) : null}
      </Card>

      <Button
        label="Reset to defaults"
        variant="ghost"
        size="sm"
        icon={<RotateCcw size={14} color={palette.secondary} />}
        onPress={handleReset}
      />
    </ScrollView>
  );
}
