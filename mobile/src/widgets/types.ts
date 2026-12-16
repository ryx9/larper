import type { ThemeMode } from "@/theme/tokens";
import { PALETTES } from "@/theme/tokens";

export type WidgetKind = "tasks" | "capture" | "note";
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
export type TasksWidgetFilter = "today_overdue" | "active" | "high" | "tag";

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
}

export interface AllWidgetConfigs {
  tasks: TasksWidgetConfig;
  capture: CaptureWidgetConfig;
  note: NoteWidgetConfig;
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
    label: "Matcha Sprout",
    dark: {
      surface: "#1B2320",
      card: "#24302B",
      accent: "#7BC4A4",
      accentSoft: "#2A3E35",
      onAccent: "#102119",
      ink: "#EEF5F0",
      secondary: "#A5BCB0",
      border: "#34473E",
    },
    light: {
      surface: "#F2F8F3",
      card: "#FFFFFF",
      accent: "#3F8E6E",
      accentSoft: "#DCF0E4",
      onAccent: "#FFFFFF",
      ink: "#1B2B23",
      secondary: "#547264",
      border: "#CDE3D6",
    },
  },
  peach: {
    id: "peach",
    label: "Peach Cream",
    dark: {
      surface: "#241C19",
      card: "#312622",
      accent: "#F2A57C",
      accentSoft: "#422E26",
      onAccent: "#2A160E",
      ink: "#FAF0EA",
      secondary: "#CBB4A9",
      border: "#4A3730",
    },
    light: {
      surface: "#FFF6F1",
      card: "#FFFFFF",
      accent: "#D97745",
      accentSoft: "#FBE5D8",
      onAccent: "#FFFFFF",
      ink: "#2E1E18",
      secondary: "#7D6257",
      border: "#F1D4C5",
    },
  },
  lavender: {
    id: "lavender",
    label: "Lavender Milk",
    dark: {
      surface: "#1E1C26",
      card: "#292634",
      accent: "#B8A4F5",
      accentSoft: "#36304A",
      onAccent: "#1C1630",
      ink: "#F2EFFB",
      secondary: "#B8B1CF",
      border: "#413B56",
    },
    light: {
      surface: "#F6F4FC",
      card: "#FFFFFF",
      accent: "#7358C7",
      accentSoft: "#E9E3FA",
      onAccent: "#FFFFFF",
      ink: "#231E36",
      secondary: "#655E80",
      border: "#DCD5F4",
    },
  },
  sky: {
    id: "sky",
    label: "Cloud Sky",
    dark: {
      surface: "#182128",
      card: "#212D37",
      accent: "#7AC2E8",
      accentSoft: "#283D4D",
      onAccent: "#0F212D",
      ink: "#EEF6FA",
      secondary: "#A5BCCB",
      border: "#324553",
    },
    light: {
      surface: "#F2F8FC",
      card: "#FFFFFF",
      accent: "#2E84B3",
      accentSoft: "#DCF0FA",
      onAccent: "#FFFFFF",
      ink: "#162632",
      secondary: "#546F82",
      border: "#CDE2EF",
    },
  },
  terracotta: {
    id: "terracotta",
    label: "Terracotta Clay",
    dark: {
      surface: "#211B19",
      card: "#2C2421",
      accent: "#E08256",
      accentSoft: "#3E2920",
      onAccent: "#FFFFFF",
      ink: "#F4ECE8",
      secondary: "#B8ABA4",
      border: "#443631",
    },
    light: {
      surface: "#FAF3EE",
      card: "#FFFFFF",
      accent: "#C65D31",
      accentSoft: "#F7E0D5",
      onAccent: "#FFFFFF",
      ink: "#2B1E19",
      secondary: "#745F56",
      border: "#E9D2C7",
    },
  },
  charcoal: {
    id: "charcoal",
    label: "Warm Charcoal",
    dark: {
      surface: "#1C1E20",
      card: "#25282B",
      accent: "#5EA398",
      accentSoft: "#1D2F2D",
      onAccent: "#FFFFFF",
      ink: "#ECEAE4",
      secondary: "#A2A09A",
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
  { id: "sprout", emoji: "🌱", label: "Sprout" },
  { id: "kitty", emoji: "🐱", label: "Kitty" },
  { id: "sparkles", emoji: "✨", label: "Sparkles" },
  { id: "notebook", emoji: "📓", label: "Notebook" },
  { id: "cloud", emoji: "☁️", label: "Cloud" },
  { id: "none", emoji: "", label: "Clean" },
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
    // Fallback preview for Material You when running outside compiled Android 12+ build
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
  due_label: string | null;
  priority: string | null;
}

export interface WidgetSyncSnapshot {
  updatedAt: string;
  appTheme: ThemeMode;
  configs: AllWidgetConfigs;
  stats: {
    activeCount: number;
    overdueCount: number;
    completedCount: number;
    noteCount: number;
    pendingSyncCount: number;
  };
  tasks: WidgetTaskSnapshot[];
  pinnedNote: {
    local_id: string;
    title: string;
    excerpt: string;
    tags: string[];
    updatedLabel: string;
  } | null;
}
