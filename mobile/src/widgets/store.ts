import type { LarperRepository } from "@/db/repository";
import { buildExcerpt, formatRelativeTime, todayIsoDate } from "@/lib/markdown";
import type { ThemeMode } from "@/theme/tokens";
import type {
  AllWidgetConfigs,
  TasksWidgetFilter,
  WidgetNoteSnapshot,
  WidgetSyncSnapshot,
  WidgetTaskSnapshot,
} from "@/widgets/types";

const WIDGET_CONFIG_KEY = "widget_configs_v1";

export const DEFAULT_WIDGET_CONFIGS: AllWidgetConfigs = {
  tasks: {
    colorMode: "system",
    presetId: "matcha",
    customAccent: "#72C19E",
    cornerStyle: "soft",
    opacityPercent: 96,
    mascot: "none",
    density: "cozy",
    title: "Today",
    filter: "today_overdue",
    filterTag: "",
    maxItems: 6,
    showProgress: true,
    tapToToggle: true,
    showPriority: true,
    showSnooze: true,
    showFilterCycle: true,
    showSyncButton: true,
  },
  capture: {
    colorMode: "system",
    presetId: "peach",
    customAccent: "#F0A073",
    cornerStyle: "soft",
    opacityPercent: 96,
    mascot: "none",
    density: "cozy",
    title: "Quick capture",
    promptText: "Add a note or task...",
    showTaskButton: true,
    showNoteButton: true,
    showAskButton: true,
  },
  note: {
    colorMode: "system",
    presetId: "lavender",
    customAccent: "#B49FF5",
    cornerStyle: "soft",
    opacityPercent: 96,
    mascot: "none",
    density: "cozy",
    title: "Recent note",
    mode: "latest",
    pinnedNoteLocalId: null,
    showTags: true,
    maxLines: 5,
    showPager: true,
  },
  stats: {
    colorMode: "system",
    presetId: "sky",
    customAccent: "#72BCE4",
    cornerStyle: "soft",
    opacityPercent: 96,
    mascot: "none",
    density: "cozy",
    title: "Pulse",
    showOverduePill: true,
    showQuickAdd: true,
    showSyncState: true,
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
      stats: { ...DEFAULT_WIDGET_CONFIGS.stats, ...(parsed.stats ?? {}) },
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

export function selectTasksForWidget(
  tasks: WidgetTaskSnapshot[],
  filter: TasksWidgetFilter,
  filterTag: string,
  todayIso: string,
  maxItems: number
): WidgetTaskSnapshot[] {
  const active = tasks.filter((t) => !t.is_done);
  let chosen = active;

  if (filter === "today_overdue") {
    const urgent = active.filter(
      (t) => t.is_overdue || !t.due_date || t.due_date.slice(0, 10) <= todayIso
    );
    chosen = urgent.length > 0 ? urgent : active;
  } else if (filter === "overdue") {
    chosen = active.filter((t) => t.is_overdue);
  } else if (filter === "high") {
    chosen = active.filter((t) => t.priority === "high");
  } else if (filter === "tag" && filterTag.trim()) {
    const needle = filterTag.trim().replace(/^#/, "").toLowerCase();
    chosen = active.filter((t) =>
      t.tags.some((tg) => tg.toLowerCase() === needle)
    );
  }

  return chosen.slice(0, Math.max(1, Math.min(8, maxItems)));
}

export interface BuildWidgetSnapshotOptions {
  lastSyncAt?: string | null;
  isOnline?: boolean;
}

export async function buildWidgetSnapshot(
  repo: LarperRepository,
  configs: AllWidgetConfigs,
  appTheme: ThemeMode,
  options?: BuildWidgetSnapshotOptions
): Promise<WidgetSyncSnapshot> {
  const [allTasks, allNotes, pendingCount, lastSyncMeta] = await Promise.all([
    repo.listTasks({ status: "all" }),
    repo.listNotes({ limit: 200 }),
    repo.countPendingOutbox(),
    options?.lastSyncAt !== undefined
      ? Promise.resolve(options.lastSyncAt)
      : repo.getSyncMetadata("last_sync_at"),
  ]);

  const activeTasks = allTasks.filter((t) => !t.is_done);
  const overdueTasks = activeTasks.filter((t) => t.is_overdue);
  const completedTasks = allTasks.filter((t) => t.is_done);
  const today = todayIsoDate();

  const sortedActive = [...activeTasks].sort((a, b) => {
    if (a.is_overdue !== b.is_overdue) return a.is_overdue ? -1 : 1;
    const pRank = (p: string | null) =>
      p === "high" ? 0 : p === "medium" ? 1 : p === "low" ? 2 : 3;
    const pDiff = pRank(a.priority) - pRank(b.priority);
    if (pDiff !== 0) return pDiff;
    const da = a.due_date ?? "9999-99-99";
    const db = b.due_date ?? "9999-99-99";
    if (da !== db) return da.localeCompare(db);
    return a.title.localeCompare(b.title);
  });

  const allTaskSnapshots: WidgetTaskSnapshot[] = sortedActive
    .slice(0, 40)
    .map((t) => ({
      local_id: t.local_id,
      title: t.title,
      is_done: t.is_done,
      is_overdue: t.is_overdue,
      due_date: t.due_date ?? null,
      due_label: t.due_label,
      priority: t.priority,
      tags: t.tags.slice(0, 4),
    }));

  const taskSnapshots = selectTasksForWidget(
    allTaskSnapshots,
    configs.tasks.filter,
    configs.tasks.filterTag,
    today,
    configs.tasks.maxItems
  );

  let targetNote = null;
  if (configs.note.mode === "pinned" && configs.note.pinnedNoteLocalId) {
    targetNote = await repo.getNoteById(configs.note.pinnedNoteLocalId);
  }
  const continueReading = await repo.getContinueReadingNotes(8);
  if (!targetNote) {
    targetNote = continueReading[0] ?? allNotes[0] ?? null;
  }

  const toNoteSnapshot = (n: NonNullable<typeof targetNote>): WidgetNoteSnapshot => ({
    local_id: n.local_id,
    title: n.title,
    excerpt: n.excerpt || buildExcerpt(n.raw_content, 240),
    tags: n.tags.slice(0, 4),
    updatedLabel: formatRelativeTime(n.updated_at),
  });

  const pinnedNoteSnapshot = targetNote ? toNoteSnapshot(targetNote) : null;
  const recentNotesList: WidgetNoteSnapshot[] = [];
  const seenNoteIds = new Set<string>();
  if (pinnedNoteSnapshot) {
    recentNotesList.push(pinnedNoteSnapshot);
    seenNoteIds.add(pinnedNoteSnapshot.local_id);
  }
  for (const n of [...continueReading, ...allNotes]) {
    if (recentNotesList.length >= 8) break;
    if (seenNoteIds.has(n.local_id)) continue;
    seenNoteIds.add(n.local_id);
    recentNotesList.push(toNoteSnapshot(n));
  }

  return {
    updatedAt: new Date().toISOString(),
    todayIso: today,
    appTheme,
    configs,
    syncMeta: {
      lastSyncAt: lastSyncMeta || null,
      pendingCount,
      isOnline: options?.isOnline ?? true,
    },
    stats: {
      activeCount: activeTasks.length,
      overdueCount: overdueTasks.length,
      completedCount: completedTasks.length,
      noteCount: allNotes.length,
      pendingSyncCount: pendingCount,
    },
    tasks: taskSnapshots,
    allTasks: allTaskSnapshots,
    pinnedNote: pinnedNoteSnapshot,
    recentNotes: recentNotesList,
  };
}
