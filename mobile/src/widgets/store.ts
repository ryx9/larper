import type { LarperRepository } from "@/db/repository";
import { buildExcerpt, formatRelativeTime, todayIsoDate } from "@/lib/markdown";
import type { ThemeMode } from "@/theme/tokens";
import type {
  AllWidgetConfigs,
  WidgetSyncSnapshot,
  WidgetTaskSnapshot,
} from "@/widgets/types";

const WIDGET_CONFIG_KEY = "widget_configs_v1";

export const DEFAULT_WIDGET_CONFIGS: AllWidgetConfigs = {
  tasks: {
    colorMode: "system",
    presetId: "matcha",
    customAccent: "#7BC4A4",
    cornerStyle: "bubbly",
    opacityPercent: 96,
    mascot: "sprout",
    density: "cozy",
    title: "Today's Sprouts",
    filter: "today_overdue",
    filterTag: "",
    maxItems: 4,
    showProgress: true,
    tapToToggle: true,
  },
  capture: {
    colorMode: "system",
    presetId: "peach",
    customAccent: "#F2A57C",
    cornerStyle: "bubbly",
    opacityPercent: 96,
    mascot: "sparkles",
    density: "cozy",
    title: "Quick Thought",
    promptText: "Drop a note or task before it slips...",
    showTaskButton: true,
    showNoteButton: true,
    showAskButton: true,
  },
  note: {
    colorMode: "system",
    presetId: "lavender",
    customAccent: "#B8A4F5",
    cornerStyle: "soft",
    opacityPercent: 96,
    mascot: "notebook",
    density: "cozy",
    title: "Pocket Note",
    mode: "latest",
    pinnedNoteLocalId: null,
    showTags: true,
    maxLines: 4,
  },
};

export async function loadWidgetConfigs(
  repo: LarperRepository
): Promise<AllWidgetConfigs> {
  const raw = await repo.getSyncMetadata(WIDGET_CONFIG_KEY);
  if (!raw) return DEFAULT_WIDGET_CONFIGS;
  try {
    const parsed = JSON.parse(raw) as Partial<AllWidgetConfigs>;
    return {
      tasks: { ...DEFAULT_WIDGET_CONFIGS.tasks, ...(parsed.tasks ?? {}) },
      capture: { ...DEFAULT_WIDGET_CONFIGS.capture, ...(parsed.capture ?? {}) },
      note: { ...DEFAULT_WIDGET_CONFIGS.note, ...(parsed.note ?? {}) },
    };
  } catch {
    return DEFAULT_WIDGET_CONFIGS;
  }
}

export async function saveWidgetConfigs(
  repo: LarperRepository,
  configs: AllWidgetConfigs
): Promise<void> {
  await repo.setSyncMetadata(WIDGET_CONFIG_KEY, JSON.stringify(configs));
}

export async function buildWidgetSnapshot(
  repo: LarperRepository,
  configs: AllWidgetConfigs,
  appTheme: ThemeMode
): Promise<WidgetSyncSnapshot> {
  const [allTasks, allNotes, pendingCount] = await Promise.all([
    repo.listTasks({ status: "all" }),
    repo.listNotes({ limit: 200 }),
    repo.countPendingOutbox(),
  ]);

  const activeTasks = allTasks.filter((t) => !t.is_done);
  const overdueTasks = activeTasks.filter((t) => t.is_overdue);
  const completedTasks = allTasks.filter((t) => t.is_done);
  const today = todayIsoDate();

  let chosenTasks = activeTasks;
  if (configs.tasks.filter === "today_overdue") {
    const urgent = activeTasks.filter(
      (t) => t.is_overdue || !t.due_date || t.due_date <= today
    );
    chosenTasks = urgent.length > 0 ? urgent : activeTasks;
  } else if (configs.tasks.filter === "high") {
    chosenTasks = activeTasks.filter((t) => t.priority === "high");
  } else if (configs.tasks.filter === "tag" && configs.tasks.filterTag.trim()) {
    const needle = configs.tasks.filterTag.trim().replace(/^#/, "").toLowerCase();
    chosenTasks = activeTasks.filter((t) =>
      t.tags.some((tg) => tg.toLowerCase() === needle)
    );
  }

  const taskSnapshots: WidgetTaskSnapshot[] = chosenTasks
    .slice(0, Math.max(1, Math.min(7, configs.tasks.maxItems)))
    .map((t) => ({
      local_id: t.local_id,
      title: t.title,
      is_done: t.is_done,
      is_overdue: t.is_overdue,
      due_label: t.due_label,
      priority: t.priority,
    }));

  let targetNote = null;
  if (configs.note.mode === "pinned" && configs.note.pinnedNoteLocalId) {
    targetNote = await repo.getNoteById(configs.note.pinnedNoteLocalId);
  }
  if (!targetNote) {
    const recent = await repo.getContinueReadingNotes(1);
    targetNote = recent[0] ?? allNotes[0] ?? null;
  }

  return {
    updatedAt: new Date().toISOString(),
    appTheme,
    configs,
    stats: {
      activeCount: activeTasks.length,
      overdueCount: overdueTasks.length,
      completedCount: completedTasks.length,
      noteCount: allNotes.length,
      pendingSyncCount: pendingCount,
    },
    tasks: taskSnapshots,
    pinnedNote: targetNote
      ? {
          local_id: targetNote.local_id,
          title: targetNote.title,
          excerpt: targetNote.excerpt || buildExcerpt(targetNote.raw_content, 180),
          tags: targetNote.tags.slice(0, 4),
          updatedLabel: formatRelativeTime(targetNote.updated_at),
        }
      : null,
  };
}
