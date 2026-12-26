import type { ThemeMode } from "@/theme/tokens";
import { PALETTES } from "@/theme/tokens";

export type WidgetKind = "tasks" | "capture" | "note" | "stats";
export type WidgetColorMode = "system" | "app" | "preset" | "custom";
export type WidgetPresetId =
  | "matcha"
  | "peach"
  | "lavender"
  | "sky"
  | "terracotta"
  | "charcoal";
export type WidgetCornerStyle = "crisp" | "soft" | "bubbly";
export type WidgetMascotId =
  | "sprout"
  | "kitty"
  | "sparkles"
  | "notebook"
  | "cloud"
  | "none";
export type WidgetDensity = "compact" | "cozy";
export type TasksWidgetFilter = "today_overdue" | "overdue" | "active" | "high" | "tag";
export type WidgetPreviewSize = "2x2" | "4x2" | "4x3" | "4x4";

export type WidgetPendingAction =
  | { type: "toggle"; localId: string; isDone?: boolean; ts: number }
  | { type: "snooze_today"; localId: string; ts: number }
  | { type: "snooze_tomorrow"; localId: string; ts: number }
  | { type: "sync_now"; ts: number };

export interface SystemDynamicPalette {
  isDark: boolean;
  surface: string;
  card: string;
  accent: string;
  accentSoft: string;
  onAccent: string;
  ink: string;
  secondary: string;
  border: string;
}

export interface WidgetStyleConfig {
  colorMode: WidgetColorMode;
  presetId: WidgetPresetId;
  customAccent: string;
  cornerStyle: WidgetCornerStyle;
  opacityPercent: number; // 75..100
  mascot: WidgetMascotId;
  density: WidgetDensity;
  title: string;
}

export interface TasksWidgetConfig extends WidgetStyleConfig {
  filter: TasksWidgetFilter;
  filterTag: string;
  maxItems: number;
  showProgress: boolean;
  tapToToggle: boolean;
  showPriority: boolean;
  showSnooze: boolean;
  showFilterCycle: boolean;
  showSyncButton: boolean;
}

export interface CaptureWidgetConfig extends WidgetStyleConfig {
  promptText: string;
  showTaskButton: boolean;
  showNoteButton: boolean;
  showAskButton: boolean;
}

export interface NoteWidgetConfig extends WidgetStyleConfig {
  mode: "latest" | "pinned";
  pinnedNoteLocalId: string | null;
  showTags: boolean;
  maxLines: number;
  showPager: boolean;
}

export interface StatsWidgetConfig extends WidgetStyleConfig {
  showOverduePill: boolean;
  showQuickAdd: boolean;
  showSyncState: boolean;
}

export interface AllWidgetConfigs {
  tasks: TasksWidgetConfig;
  capture: CaptureWidgetConfig;
  note: NoteWidgetConfig;
  stats: StatsWidgetConfig;
}

export interface WidgetPresetPalette {
  id: WidgetPresetId;
  label: string;
  dark: {
    surface: string;
    card: string;
    accent: string;
    accentSoft: string;
    onAccent: string;
    ink: string;
    secondary: string;
    border: string;
  };
  light: {
    surface: string;
    card: string;
    accent: string;
    accentSoft: string;
    onAccent: string;
    ink: string;
    secondary: string;
    border: string;
  };
}

export const WIDGET_PRESETS: Record<WidgetPresetId, WidgetPresetPalette> = {
  matcha: {
    id: "matcha",
    label: "Sage",
    dark: {
      surface: "#18211E",
      card: "#222E29",
      accent: "#72C19E",
      accentSoft: "#263B32",
      onAccent: "#0E1F17",
      ink: "#EEF5F0",
      secondary: "#9FB8AB",
      border: "#32473E",
    },
    light: {
      surface: "#F2F7F4",
      card: "#FFFFFF",
      accent: "#368263",
      accentSoft: "#DBEFE3",
      onAccent: "#FFFFFF",
      ink: "#182620",
      secondary: "#526D61",
      border: "#C9DFD2",
    },
  },
  peach: {
    id: "peach",
    label: "Amber",
    dark: {
      surface: "#221A16",
      card: "#2E241F",
      accent: "#F0A073",
      accentSoft: "#412C23",
      onAccent: "#2A150C",
      ink: "#FAF0EA",
      secondary: "#CBB2A5",
      border: "#4A362E",
    },
    light: {
      surface: "#FDF6F2",
      card: "#FFFFFF",
      accent: "#CF6E3C",
      accentSoft: "#FAE3D6",
      onAccent: "#FFFFFF",
      ink: "#2C1C16",
      secondary: "#785D52",
      border: "#EED0C1",
    },
  },
  lavender: {
    id: "lavender",
    label: "Iris",
    dark: {
      surface: "#1B1924",
      card: "#262333",
      accent: "#B49FF5",
      accentSoft: "#342D4A",
      onAccent: "#1B1430",
      ink: "#F2EFFB",
      secondary: "#B4ACC9",
      border: "#403956",
    },
    light: {
      surface: "#F6F4FC",
      card: "#FFFFFF",
      accent: "#6C52BF",
      accentSoft: "#E8E1FA",
      onAccent: "#FFFFFF",
      ink: "#221D34",
      secondary: "#625B7A",
      border: "#DAD2F2",
    },
  },
  sky: {
    id: "sky",
    label: "Sky",
    dark: {
      surface: "#151F26",
      card: "#1F2B35",
      accent: "#72BCE4",
      accentSoft: "#253A4A",
      onAccent: "#0D1F2B",
      ink: "#EEF6FA",
      secondary: "#A1BACB",
      border: "#304453",
    },
    light: {
      surface: "#F2F7FB",
      card: "#FFFFFF",
      accent: "#287AA8",
      accentSoft: "#D9EEF9",
      onAccent: "#FFFFFF",
      ink: "#152530",
      secondary: "#516C7E",
      border: "#C9DFED",
    },
  },
  terracotta: {
    id: "terracotta",
    label: "Clay",
    dark: {
      surface: "#201917",
      card: "#2C2320",
      accent: "#DF7F54",
      accentSoft: "#3E281F",
      onAccent: "#FFFFFF",
      ink: "#F4ECE8",
      secondary: "#B8AAA2",
      border: "#453630",
    },
    light: {
      surface: "#FAF3EE",
      card: "#FFFFFF",
      accent: "#C2592E",
      accentSoft: "#F6DFD3",
      onAccent: "#FFFFFF",
      ink: "#2B1E19",
      secondary: "#745F55",
      border: "#E8D0C4",
    },
  },
  charcoal: {
    id: "charcoal",
    label: "Slate",
    dark: {
      surface: "#191B1E",
      card: "#23262A",
      accent: "#5EA398",
      accentSoft: "#1D2F2D",
      onAccent: "#FFFFFF",
      ink: "#ECEAE4",
      secondary: "#A09E98",
      border: "#303438",
    },
    light: {
      surface: "#F5F4F0",
      card: "#FFFFFD",
      accent: "#3D7C72",
      accentSoft: "#E4F0ED",
      onAccent: "#FFFFFF",
      ink: "#1C1E20",
      secondary: "#525558",
      border: "#DAD6CE",
    },
  },
};

export const MASCOT_OPTIONS: Array<{ id: WidgetMascotId; emoji: string; label: string }> = [
  { id: "none", emoji: "", label: "None" },
  { id: "sprout", emoji: "🌱", label: "Sprout" },
  { id: "sparkles", emoji: "✦", label: "Spark" },
  { id: "notebook", emoji: "📓", label: "Note" },
  { id: "cloud", emoji: "☁️", label: "Cloud" },
  { id: "kitty", emoji: "🐱", label: "Cat" },
];

export const CORNER_DP: Record<WidgetCornerStyle, number> = {
  crisp: 12,
  soft: 20,
  bubbly: 28,
};

export function getMascotEmoji(id: WidgetMascotId): string {
  return MASCOT_OPTIONS.find((m) => m.id === id)?.emoji ?? "";
}

export function resolveWidgetPalette(
  config: WidgetStyleConfig,
  appTheme: ThemeMode,
  systemPalette?: SystemDynamicPalette | null
) {
  if (config.colorMode === "system" && systemPalette) {
    return systemPalette;
  }
  if (config.colorMode === "system" && !systemPalette) {
    return appTheme === "dark"
      ? WIDGET_PRESETS.matcha.dark
      : WIDGET_PRESETS.matcha.light;
  }
  if (config.colorMode === "app") {
    const p = PALETTES[appTheme];
    return {
      surface: p.surface,
      card: p.elevated,
      accent: p.sage,
      accentSoft: p.sageSoft,
      onAccent: "#FFFFFF",
      ink: p.ink,
      secondary: p.secondary,
      border: p.border,
    };
  }
  if (config.colorMode === "custom") {
    const base = WIDGET_PRESETS.charcoal[appTheme];
    const hex = /^#[0-9A-Fa-f]{6}$/.test(config.customAccent)
      ? config.customAccent
      : base.accent;
    return {
      ...base,
      accent: hex,
      accentSoft: `${hex}28`,
    };
  }
  const preset = WIDGET_PRESETS[config.presetId] ?? WIDGET_PRESETS.matcha;
  return preset[appTheme];
}

export interface WidgetTaskSnapshot {
  local_id: string;
  title: string;
  is_done: boolean;
  is_overdue: boolean;
  due_date: string | null;
  due_label: string | null;
  priority: string | null;
  tags: string[];
}

export interface WidgetNoteSnapshot {
  local_id: string;
  title: string;
  excerpt: string;
  tags: string[];
  updatedLabel: string;
}

export interface WidgetSyncSnapshot {
  updatedAt: string;
  todayIso: string;
  appTheme: ThemeMode;
  configs: AllWidgetConfigs;
  syncMeta: {
    lastSyncAt: string | null;
    pendingCount: number;
    isOnline: boolean;
  };
  stats: {
    activeCount: number;
    overdueCount: number;
    completedCount: number;
    noteCount: number;
    pendingSyncCount: number;
  };
  tasks: WidgetTaskSnapshot[];
  allTasks: WidgetTaskSnapshot[];
  pinnedNote: WidgetNoteSnapshot | null;
  recentNotes: WidgetNoteSnapshot[];
}
