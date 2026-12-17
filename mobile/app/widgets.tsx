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
} from "@/widgets/types";

const CUSTOM_SWATCHES = [
  "#7BC4A4",
  "#F2A57C",
  "#B8A4F5",
  "#7AC2E8",
  "#F294B8",
  "#E5B85C",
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
          "Widget Pin Requested",
          "Confirm the prompt from your Android launcher to drop the widget onto your home screen."
        );
      } else {
        Alert.alert(
          "Native Build Required",
          "Direct pinning works in the compiled Android APK (`npx expo run:android`). Or long-press your Android home screen → Widgets → LARPer!"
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
    appTheme: themeMode,
    configs: widgetConfigs,
    stats: {
      activeCount: 2,
      overdueCount: 0,
      completedCount: 3,
      noteCount: notes.length,
      pendingSyncCount: 0,
    },
    tasks: [],
    pinnedNote: null,
  };

  return (
    <ScrollView
      className="flex-1 bg-canvas"
      contentContainerClassName="gap-4 px-4 pb-12 pt-3"
      keyboardShouldPersistTaps="handled"
    >
      {/* Top Widget Type Switcher */}
      <View className="flex-row gap-2">
        {(
          [
            { id: "tasks", label: "Tasks" },
            { id: "capture", label: "Quick Capture" },
            { id: "note", label: "Pocket Note" },
          ] as Array<{ id: WidgetKind; label: string }>
        ).map((tab) => (
          <Chip
            key={tab.id}
            label={tab.label}
            selected={activeKind === tab.id}
            variant="amber"
            onPress={() => setActiveKind(tab.id)}
          />
        ))}
      </View>

      {/* Live Preview */}
      <View className="gap-2">
        <View className="flex-row items-center justify-between">
          <Text variant="label">Live Home Screen Preview</Text>
          <Badge
            label={
              activeStyle.colorMode === "system"
                ? "Material You"
                : activeStyle.colorMode === "preset"
                ? WIDGET_PRESETS[activeStyle.presetId].label
                : activeStyle.colorMode === "custom"
                ? activeStyle.customAccent
                : "App Theme"
            }
            variant="sage"
          />
        </View>
        <WidgetPreviewCard
          kind={activeKind}
          configs={widgetConfigs}
          snapshot={previewSnapshot}
          appTheme={themeMode}
          systemPalette={systemDynamicPalette}
        />
      </View>

      {/* Add to Home Screen Button */}
      <Card className="gap-2.5">
        <View className="flex-row items-center justify-between gap-2">
          <View className="flex-1">
            <Text variant="h3">Android Home Screen</Text>
            <Text variant="caption">
              {nativeAvailable
                ? "Native Android widget provider active & updating automatically."
                : "Your design saves immediately. Install the Android dev/release build to place widgets on your launcher."}
            </Text>
          </View>
          <Button
            label="Pin Widget"
            variant="primary"
            size="sm"
            loading={pinning}
            icon={<Pin size={14} color="#FFFFFF" />}
            onPress={() => void handlePinToHomeScreen()}
          />
        </View>
      </Card>

      {/* Color Palette & Material You */}
      <Card className="gap-3.5">
        <CardHeader className="mb-0">
          <View className="flex-row items-center gap-2">
            <Palette size={17} color={palette.sage} />
            <Text variant="h2">Colors & Material You</Text>
          </View>
          <Pressable
            onPress={() => void refreshSystemDynamicPalette()}
            className="rounded-lg bg-elevated px-2.5 py-1"
          >
            <Text className="text-[11px] font-semibold text-sage">Sync Wallpaper</Text>
          </Pressable>
        </CardHeader>

        <View className="flex-row flex-wrap gap-2">
          {(
            [
              { id: "system", label: "Android Material You" },
              { id: "preset", label: "Cute Pastels" },
              { id: "app", label: "Match App" },
              { id: "custom", label: "Custom Hex" },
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
              Adapts dynamically to your Android 12+ wallpaper colors (`system_accent1` &
              `system_neutral1`) and dark/light system theme.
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
                <Text variant="caption">Detected system wallpaper palette</Text>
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
              label="Custom Accent Hex"
              value={activeStyle.customAccent}
              onChangeText={(txt) => updateStyleField("customAccent", txt)}
              placeholder="#7BC4A4"
              autoCapitalize="none"
            />
          </View>
        ) : null}
      </Card>

      {/* Cute Style & Mascot */}
      <Card className="gap-3.5">
        <View className="flex-row items-center gap-2">
          <Sparkles size={17} color={palette.amber} />
          <Text variant="h2">Cuteness, Mascot & Shape</Text>
        </View>

        <Input
          label="Widget Title"
          value={activeStyle.title}
          onChangeText={(txt) => updateStyleField("title", txt)}
          placeholder="Widget header label"
        />

        <View className="gap-1.5">
          <Text variant="label">Mascot Badge</Text>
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
          <Text variant="label">Corner Roundness</Text>
          <View className="flex-row gap-2">
            {(
              [
                { id: "crisp", label: "Crisp" },
                { id: "soft", label: "Soft" },
                { id: "bubbly", label: "Bubbly" },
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
                  label={d === "cozy" ? "Cozy" : "Compact"}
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
              ? "Task Feed Options"
              : activeKind === "capture"
              ? "Quick Action Buttons"
              : "Pocket Note Source"}
          </Text>
        </View>

        {activeKind === "tasks" ? (
          <View className="gap-3">
            <View className="gap-1.5">
              <Text variant="label">Which tasks to display</Text>
              <View className="flex-row flex-wrap gap-2">
                {(
                  [
                    { id: "today_overdue", label: "Today & Overdue" },
                    { id: "active", label: "All Active" },
                    { id: "high", label: "High Priority" },
                    { id: "tag", label: "By #tag" },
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
                label="Filter Tag"
                value={widgetConfigs.tasks.filterTag}
                onChangeText={(txt) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    tasks: { ...prev.tasks, filterTag: txt },
                  }))
                }
                placeholder="e.g. work or errands"
              />
            ) : null}

            <View className="gap-1.5">
              <Text variant="label">Visible Items</Text>
              <View className="flex-row gap-2">
                {[2, 3, 4, 5, 6].map((cnt) => (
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
              <Text variant="body">Show completion progress bar</Text>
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

            <View className="flex-row items-center justify-between gap-3 py-1">
              <View className="flex-1">
                <Text variant="body">Checkbox toggles on home screen</Text>
                <Text variant="caption">
                  Tap ○ to complete inline; tap the task text to edit or reschedule in Calendar
                </Text>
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
              <Text variant="label">Prompt Banner Text</Text>
              <TextInput
                value={widgetConfigs.capture.promptText}
                onChangeText={(txt) =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    capture: { ...prev.capture, promptText: txt },
                  }))
                }
                placeholder="Drop a thought..."
                placeholderTextColor={palette.muted}
                className="rounded-xl border border-border bg-elevated px-3.5 py-2.5 text-sm text-ink"
              />
            </View>

            <View className="flex-row items-center justify-between py-1">
              <Text variant="body">Show Note button</Text>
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
              <Text variant="body">Show Task button</Text>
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
              <Text variant="body">Show Ask AI button</Text>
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
                label="Latest Note"
                selected={widgetConfigs.note.mode === "latest"}
                onPress={() =>
                  void updateWidgetConfigs((prev) => ({
                    ...prev,
                    note: { ...prev.note, mode: "latest" },
                  }))
                }
              />
              <Chip
                label="Pin Specific Note"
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
              <Text variant="label">Excerpt Lines</Text>
              <View className="flex-row gap-2">
                {[2, 3, 4, 6].map((cnt) => (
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

            <View className="flex-row items-center justify-between py-1">
              <Text variant="body">Show #tags on widget</Text>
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
      </Card>

      <Button
        label={`Reset ${activeKind} widget to defaults`}
        variant="ghost"
        size="sm"
        icon={<RotateCcw size={14} color={palette.secondary} />}
        onPress={handleReset}
      />
    </ScrollView>
  );
}
