import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { parsePairingPayload } from "@/api/pairing";
import { LarperRepository } from "@/db/repository";
import { NodeSqliteAdapter } from "@/sync/__tests__/nodeSqliteAdapter";
import {
  buildWidgetSnapshot,
  DEFAULT_WIDGET_CONFIGS,
  loadWidgetConfigs,
  saveWidgetConfigs,
  selectTasksForWidget,
} from "@/widgets/store";
import { resolveWidgetPalette, type SystemDynamicPalette } from "@/widgets/types";

const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "larper-widget-search-"));
  tempDirs.push(dir);
  return path.join(dir, "test.db");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("parsePairingPayload", () => {
  it("parses larper://pair deep links with URL, token, and device/host name", () => {
    const uri =
      "larper://pair?url=https%3A%2F%2Flaptop.tail123.ts.net%3A8443&token=larper_abc123&name=omarchy";
    const parsed = parsePairingPayload(uri);
    expect(parsed).toEqual({
      serverUrl: "https://laptop.tail123.ts.net:8443",
      apiToken: "larper_abc123",
      hostName: "omarchy",
    });
  });

  it("parses JSON QR payloads", () => {
    const parsed = parsePairingPayload(
      JSON.stringify({
        url: "https://pc.tail1.ts.net/",
        token: "larper_xyz",
        name: "workstation",
      })
    );
    expect(parsed).toEqual({
      serverUrl: "https://pc.tail1.ts.net",
      apiToken: "larper_xyz",
      hostName: "workstation",
    });
  });

  it("accepts plain HTTPS URLs and rejects invalid payloads", () => {
    expect(parsePairingPayload("https://box.ts.net:8443/")).toEqual({
      serverUrl: "https://box.ts.net:8443",
      apiToken: "",
    });
    expect(parsePairingPayload("not a url")).toBeNull();
    expect(parsePairingPayload("")).toBeNull();
  });
});

describe("Offline full-text note & task search + recent searches", () => {
  it("ranks title hits above body hits, extracts snippets, and filters by tag & scope", async () => {
    const db = new NodeSqliteAdapter(createTempDbPath());
    const repo = new LarperRepository(db);

    await repo.createNoteOffline({
      title: "Tailscale Architecture",
      content: "Using Tailscale Serve over HTTPS for #mobile companion.",
    });
    await repo.createNoteOffline({
      title: "Weekend Packing List",
      content:
        "Don't forget charger, headphones, and check Tailscale backup keys before leaving #travel.",
    });
    await repo.createTaskOffline({
      title: "Verify Tailscale Serve port 8443 #mobile",
      priority: "high",
    });

    const allHits = await repo.searchLocal({ query: "tailscale", scope: "all" });
    expect(allHits.notes.length).toBe(2);
    expect(allHits.notes[0]?.note.title).toBe("Tailscale Architecture");
    expect(allHits.notes[1]?.snippet.toLowerCase()).toContain("tailscale");
    expect(allHits.tasks.length).toBe(1);

    const mobileTagHits = await repo.searchLocal({
      query: "tailscale",
      tag: "#mobile",
      scope: "notes",
    });
    expect(mobileTagHits.notes.length).toBe(1);
    expect(mobileTagHits.notes[0]?.note.title).toBe("Tailscale Architecture");
    expect(mobileTagHits.tasks.length).toBe(0);

    await repo.addRecentSearch("tailscale");
    await repo.addRecentSearch("packing");
    await repo.addRecentSearch("Tailscale"); // case-insensitive dedup moves to front
    expect(await repo.getRecentSearches()).toEqual(["Tailscale", "packing"]);

    await repo.clearRecentSearches();
    expect(await repo.getRecentSearches()).toEqual([]);

    db.close();
  });
});

describe("Widget palette resolution & snapshot builder", () => {
  it("adapts to Android Material You system palette when colorMode is system", () => {
    const sysPalette: SystemDynamicPalette = {
      isDark: true,
      surface: "#1A1C1E",
      card: "#242629",
      accent: "#A8C7FA",
      accentSoft: "#1F3758",
      onAccent: "#062E6F",
      ink: "#E3E3E3",
      secondary: "#C4C7C5",
      border: "#444746",
    };

    const resolved = resolveWidgetPalette(
      { ...DEFAULT_WIDGET_CONFIGS.tasks, colorMode: "system" },
      "dark",
      sysPalette
    );
    expect(resolved.accent).toBe("#A8C7FA");
    expect(resolved.surface).toBe("#1A1C1E");

    const custom = resolveWidgetPalette(
      { ...DEFAULT_WIDGET_CONFIGS.capture, colorMode: "custom", customAccent: "#FF6B9D" },
      "light",
      null
    );
    expect(custom.accent).toBe("#FF6B9D");
  });

  it("persists widget customizations and builds filtered snapshots for native Android", async () => {
    const db = new NodeSqliteAdapter(createTempDbPath());
    const repo = new LarperRepository(db);

    const { note } = await repo.createNoteOffline({
      title: "Pinned Recipe",
      content: "Oat milk matcha latte with honey #cozy",
    });
    await repo.createTaskOffline({
      title: "Water plants #home",
      priority: "low",
    });
    await repo.createTaskOffline({
      title: "Ship widget build #dev",
      priority: "high",
    });

    const nextConfigs = {
      ...DEFAULT_WIDGET_CONFIGS,
      tasks: {
        ...DEFAULT_WIDGET_CONFIGS.tasks,
        filter: "high" as const,
        presetId: "peach" as const,
        colorMode: "preset" as const,
      },
      note: {
        ...DEFAULT_WIDGET_CONFIGS.note,
        mode: "pinned" as const,
        pinnedNoteLocalId: note.local_id,
      },
    };
    await saveWidgetConfigs(repo, nextConfigs);
    const loaded = await loadWidgetConfigs(repo);
    expect(loaded.tasks.filter).toBe("high");
    expect(loaded.note.pinnedNoteLocalId).toBe(note.local_id);

    const snapshot = await buildWidgetSnapshot(repo, loaded, "dark");
    expect(snapshot.tasks.length).toBe(1);
    expect(snapshot.tasks[0]?.title).toContain("Ship widget build");
    expect(snapshot.pinnedNote?.title).toBe("Pinned Recipe");
    expect(snapshot.pinnedNote?.tags).toContain("cozy");

    db.close();
  });

  it("migrates legacy widget_configs_v1 missing stats and populates extended snapshot fields", async () => {
    const db = new NodeSqliteAdapter(createTempDbPath());
    const repo = new LarperRepository(db);

    // Simulate an older persisted config without `stats` or new boolean flags
    await repo.setSyncMetadata(
      "widget_configs_v1",
      JSON.stringify({
        tasks: {
          title: "Legacy Tasks",
          colorMode: "preset",
          presetId: "matcha",
          customAccent: "#4E8F6E",
          cornerStyle: "rounded",
          mascot: "none",
          showDate: true,
          filter: "today_overdue",
          filterTag: "",
          maxItems: 4,
          showProgress: true,
          showDoneCount: true,
          showTags: true,
        },
      })
    );

    const migrated = await loadWidgetConfigs(repo);
    expect(migrated.tasks.title).toBe("Legacy Tasks");
    expect(migrated.tasks.showPriority).toBe(true);
    expect(migrated.tasks.showSnooze).toBe(true);
    expect(migrated.tasks.showFilterCycle).toBe(true);
    expect(migrated.tasks.showSyncButton).toBe(true);
    expect(migrated.note.showPager).toBe(true);
    expect(migrated.stats.title).toBe("Pulse");

    const { note: n1 } = await repo.createNoteOffline({
      title: "Regular Note",
      content: "Just a note",
    });
    const { note: n2 } = await repo.createNoteOffline({
      title: "Pinned First",
      content: "Pinned content",
    });
    await repo.createTaskOffline({
      title: "Overdue item",
      dueDate: "2020-01-01",
      priority: "low",
      tags: ["ops"],
    });
    await repo.createTaskOffline({
      title: "High priority item",
      dueDate: "2099-01-01",
      priority: "high",
      tags: ["dev"],
    });

    const configs = {
      ...migrated,
      note: {
        ...migrated.note,
        mode: "pinned" as const,
        pinnedNoteLocalId: n2.local_id,
      },
    };
    const snapshot = await buildWidgetSnapshot(repo, configs, "dark", {
      lastSyncAt: "2026-12-25T06:00:00.000Z",
      isOnline: true,
    });

    expect(snapshot.todayIso).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(snapshot.syncMeta).toEqual({
      lastSyncAt: "2026-12-25T06:00:00.000Z",
      isOnline: true,
      pendingCount: 4,
    });
    expect(snapshot.allTasks?.length).toBe(2);
    expect(snapshot.recentNotes?.length).toBe(2);
    expect(snapshot.recentNotes?.[0]?.local_id).toBe(n2.local_id);
    expect(snapshot.recentNotes?.[1]?.local_id).toBe(n1.local_id);

    const tasks = await repo.listTasks({ status: "all" });
    expect(
      selectTasksForWidget(tasks, "overdue", "", snapshot.todayIso!, 8).map((t) => t.title)
    ).toEqual(["Overdue item"]);
    expect(
      selectTasksForWidget(tasks, "high", "", snapshot.todayIso!, 8).map((t) => t.title)
    ).toEqual(["High priority item"]);
    expect(
      selectTasksForWidget(tasks, "tag", "ops", snapshot.todayIso!, 8).map((t) => t.title)
    ).toEqual(["Overdue item"]);

    db.close();
  });
});
