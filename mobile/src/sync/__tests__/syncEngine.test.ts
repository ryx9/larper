import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { LarperApiClient, NetworkError, type SyncOpWireInput } from "@/api/client";
import { LarperRepository } from "@/db/repository";
import { NodeSqliteAdapter } from "@/sync/__tests__/nodeSqliteAdapter";
import { computeBackoffMs, MAX_BACKOFF_MS, SyncEngine } from "@/sync/syncEngine";
import type { NoteDetail, SyncOperationOutcome, SyncStatusResponse, TaskItem } from "@/types/api";

const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "larper-mobile-test-"));
  tempDirs.push(dir);
  return path.join(dir, "test.db");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

class MockLarperServer {
  notes = new Map<number, NoteDetail>();
  tasks = new Map<number, TaskItem>();
  processedOps = new Map<string, SyncOperationOutcome>();
  nextNoteId = 100;
  nextTaskId = 500;
  deletedNotes = 0;
  deletedTasks = 0;
  failSyncWithNetwork = false;
  syncCallCount = 0;
  notesFetchCount = 0;
  tasksFetchCount = 0;
  statusFetchCount = 0;
  onSyncOperationsStart?: () => Promise<void>;

  syncStatus(): SyncStatusResponse {
    const allNotes = Array.from(this.notes.values());
    const allTasks = Array.from(this.tasks.values());
    const maxNoteRev = allNotes.reduce((m, n) => Math.max(m, n.revision ?? 1), 0);
    const maxTaskRev = allTasks.reduce((m, t) => Math.max(m, t.revision ?? 1), 0);
    const lastNoteAt =
      allNotes.reduce<string | null>(
        (best, n) => (!best || n.updated_at > best ? n.updated_at : best),
        null
      ) ?? null;
    const lastTaskAt =
      allTasks.reduce<string | null>(
        (best, t) => (t.updated_at && (!best || t.updated_at > best) ? t.updated_at : best),
        null
      ) ?? null;
    return {
      server_time: new Date().toISOString(),
      note_count: this.notes.size,
      active_task_count: allTasks.filter((t) => !t.is_done).length,
      completed_task_count: allTasks.filter((t) => t.is_done).length,
      deleted_note_count: this.deletedNotes,
      deleted_task_count: this.deletedTasks,
      max_note_revision: maxNoteRev,
      max_task_revision: maxTaskRev,
      last_note_updated_at: lastNoteAt,
      last_task_updated_at: lastTaskAt,
      recent_operations: [],
    };
  }

  makeFetch(): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(String(input));
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.pathname === "/api/sync/operations" && method === "POST") {
        this.syncCallCount += 1;
        if (this.onSyncOperationsStart) {
          await this.onSyncOperationsStart();
        }
        if (this.failSyncWithNetwork) {
          throw new TypeError("Failed to fetch");
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          operations: SyncOpWireInput[];
        };
        const results: SyncOperationOutcome[] = [];
        const clientNoteMap = new Map<string, number>();

        for (const op of body.operations) {
          const existing = this.processedOps.get(op.operation_id);
          if (existing) {
            results.push({ ...existing, duplicate: true });
            continue;
          }

          const payload = { ...op.payload };
          if (typeof payload.client_note_id === "string" && clientNoteMap.has(payload.client_note_id)) {
            payload.note_id = clientNoteMap.get(payload.client_note_id);
          }

          let outcome: SyncOperationOutcome;
          if (op.operation_type === "CREATE_NOTE") {
            const id = this.nextNoteId++;
            const now = new Date().toISOString();
            const note: NoteDetail = {
              id,
              file_path: String(payload.file_path ?? `pages/note-${id}.md`),
              title: String(payload.title ?? "Untitled"),
              note_type: String(payload.note_type ?? "page"),
              tags: [],
              excerpt: String(payload.content ?? "").slice(0, 80),
              raw_content: String(payload.content ?? ""),
              backlinks: [],
              created_at: now,
              updated_at: now,
              revision: 1,
            };
            this.notes.set(id, note);
            if (typeof payload.client_id === "string") {
              clientNoteMap.set(payload.client_id, id);
            }
            outcome = {
              operation_id: op.operation_id,
              operation_type: op.operation_type,
              status: "applied",
              entity_type: "note",
              entity_id: id,
              revision: 1,
              entity: note as unknown as Record<string, unknown>,
              duplicate: false,
            };
          } else if (op.operation_type === "UPDATE_NOTE") {
            const noteId = Number(payload.note_id);
            const current = this.notes.get(noteId);
            if (!current) {
              outcome = {
                operation_id: op.operation_id,
                operation_type: op.operation_type,
                status: "rejected",
                entity_type: "note",
                error: "Note not found",
              };
            } else if (op.base_revision != null && op.base_revision !== current.revision) {
              outcome = {
                operation_id: op.operation_id,
                operation_type: op.operation_type,
                status: "conflict",
                entity_type: "note",
                entity_id: noteId,
                expected_revision: op.base_revision,
                current_revision: current.revision,
                server_state: current as unknown as Record<string, unknown>,
                error: "Revision conflict",
              };
            } else {
              const updated: NoteDetail = {
                ...current,
                title: payload.title !== undefined ? String(payload.title) : current.title,
                raw_content:
                  payload.content !== undefined ? String(payload.content) : current.raw_content,
                revision: current.revision + 1,
                updated_at: new Date().toISOString(),
              };
              this.notes.set(noteId, updated);
              outcome = {
                operation_id: op.operation_id,
                operation_type: op.operation_type,
                status: "applied",
                entity_type: "note",
                entity_id: noteId,
                revision: updated.revision,
                entity: updated as unknown as Record<string, unknown>,
              };
            }
          } else if (op.operation_type === "CREATE_TASK") {
            const id = this.nextTaskId++;
            const now = new Date().toISOString();
            const task: TaskItem = {
              id,
              note_id: typeof payload.note_id === "number" ? payload.note_id : null,
              file_path: typeof payload.file_path === "string" ? payload.file_path : null,
              note_title: null,
              title: String(payload.title ?? ""),
              raw_text: `- [ ] ${String(payload.title ?? "")}`,
              is_done: false,
              is_overdue: false,
              due_date: typeof payload.due_date === "string" ? payload.due_date : null,
              due_label: null,
              priority: (payload.priority as TaskItem["priority"]) ?? null,
              tags: Array.isArray(payload.tags) ? (payload.tags as string[]) : [],
              recurrence: null,
              start_date: null,
              sync_status: "synced",
              revision: 1,
              updated_at: now,
            };
            this.tasks.set(id, task);
            outcome = {
              operation_id: op.operation_id,
              operation_type: op.operation_type,
              status: "applied",
              entity_type: "task",
              entity_id: id,
              revision: 1,
              entity: task as unknown as Record<string, unknown>,
            };
          } else if (op.operation_type === "COMPLETE_TASK" || op.operation_type === "UPDATE_TASK") {
            const taskId = Number(payload.task_id);
            const current = this.tasks.get(taskId);
            if (!current) {
              outcome = {
                operation_id: op.operation_id,
                operation_type: op.operation_type,
                status: "rejected",
                entity_type: "task",
                error: "Task not found",
              };
            } else if (op.base_revision != null && op.base_revision !== current.revision) {
              outcome = {
                operation_id: op.operation_id,
                operation_type: op.operation_type,
                status: "conflict",
                entity_type: "task",
                entity_id: taskId,
                expected_revision: op.base_revision,
                current_revision: current.revision,
                server_state: current as unknown as Record<string, unknown>,
                error: "Task revision conflict",
              };
            } else {
              const updated: TaskItem = {
                ...current,
                title: payload.title !== undefined ? String(payload.title) : current.title,
                is_done: payload.is_done !== undefined ? Boolean(payload.is_done) : current.is_done,
                revision: current.revision + 1,
                updated_at: new Date().toISOString(),
              };
              this.tasks.set(taskId, updated);
              outcome = {
                operation_id: op.operation_id,
                operation_type: op.operation_type,
                status: "applied",
                entity_type: "task",
                entity_id: taskId,
                revision: updated.revision,
                entity: updated as unknown as Record<string, unknown>,
              };
            }
          } else {
            outcome = {
              operation_id: op.operation_id,
              operation_type: op.operation_type,
              status: "rejected",
              error: `Unsupported ${op.operation_type}`,
            };
          }

          this.processedOps.set(op.operation_id, outcome);
          results.push(outcome);
        }

        return new Response(
          JSON.stringify({
            results,
            server_time: new Date().toISOString(),
            sync_status: this.syncStatus(),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.pathname === "/api/sync/status" && method === "GET") {
        this.statusFetchCount += 1;
        return new Response(JSON.stringify(this.syncStatus()), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url.pathname === "/api/notes" && method === "GET") {
        this.notesFetchCount += 1;
        const limit = Number(url.searchParams.get("limit") ?? "300");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        const slice = Array.from(this.notes.values()).slice(offset, offset + limit);
        return new Response(JSON.stringify(slice), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url.pathname === "/api/tasks" && method === "GET") {
        this.tasksFetchCount += 1;
        const limit = Number(url.searchParams.get("limit") ?? "400");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        const slice = Array.from(this.tasks.values()).slice(offset, offset + limit);
        return new Response(JSON.stringify(slice), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      return new Response(JSON.stringify({ detail: "Not found" }), { status: 404 });
    }) as typeof fetch;
  }
}

describe("computeBackoffMs", () => {
  it("grows exponentially and caps at 5 minutes", () => {
    expect(computeBackoffMs(1)).toBe(2_000);
    expect(computeBackoffMs(2)).toBe(4_000);
    expect(computeBackoffMs(3)).toBe(8_000);
    expect(computeBackoffMs(8)).toBe(256_000);
    expect(computeBackoffMs(9)).toBe(MAX_BACKOFF_MS);
    expect(computeBackoffMs(20)).toBe(MAX_BACKOFF_MS);
  });
});

describe("LarperRepository + SyncEngine", () => {
  it("persists offline creations and outbox across simulated app restart and syncs in order", async () => {
    const dbPath = createTempDbPath();
    const server = new MockLarperServer();
    let online = false;

    // Session 1: user creates note & linked task while offline
    const db1 = new NodeSqliteAdapter(dbPath);
    const repo1 = new LarperRepository(db1);
    const { note } = await repo1.createNoteOffline({
      title: "Architecture Spec",
      content: "# Overview\nTailscale private sync #mobile",
    });
    const { task } = await repo1.createTaskOffline({
      title: "Review outbox schema",
      priority: "high",
      noteLocalId: note.local_id,
    });

    expect(note.sync_status).toBe("pending");
    expect(task.sync_status).toBe("pending");
    expect(await repo1.countPendingOutbox()).toBe(2);

    const engine1 = new SyncEngine({
      repository: repo1,
      getClient: () =>
        new LarperApiClient({
          baseUrl: "https://omarchy.tail2fd6db.ts.net:8443",
          fetchImpl: server.makeFetch(),
        }),
      isNetworkAvailable: async () => online,
    });

    const skipped = await engine1.syncAll();
    expect(skipped.skippedReason).toBe("offline");
    expect(await repo1.countPendingOutbox()).toBe(2);
    db1.close();

    // Session 2: app restarts from disk, connectivity returns
    online = true;
    const db2 = new NodeSqliteAdapter(dbPath);
    const repo2 = new LarperRepository(db2);
    expect(await repo2.countPendingOutbox()).toBe(2);

    const engine2 = new SyncEngine({
      repository: repo2,
      getClient: () =>
        new LarperApiClient({
          baseUrl: "https://omarchy.tail2fd6db.ts.net:8443",
          fetchImpl: server.makeFetch(),
        }),
      isNetworkAvailable: async () => online,
    });

    const synced = await engine2.syncAll();
    expect(synced.pushed).toBe(2);
    expect(synced.conflicts).toBe(0);
    expect(await repo2.countPendingOutbox()).toBe(0);

    const refreshedNote = await repo2.getNoteById(note.local_id);
    const refreshedTask = await repo2.getTaskById(task.local_id);
    expect(refreshedNote?.server_id).toBe(100);
    expect(refreshedNote?.sync_status).toBe("synced");
    expect(refreshedTask?.server_id).toBe(500);
    expect(refreshedTask?.note_id).toBe(100);
    expect(refreshedTask?.sync_status).toBe("synced");
    db2.close();
  });

  it("applies exponential backoff on network failures and avoids duplicate creation on retry", async () => {
    const db = new NodeSqliteAdapter();
    const repo = new LarperRepository(db);
    const server = new MockLarperServer();
    let nowMs = 1_000_000;

    await repo.createNoteOffline({
      title: "Flaky WiFi Note",
      content: "Captured on train",
    });

    const client = new LarperApiClient({
      baseUrl: "https://omarchy.tail2fd6db.ts.net:8443",
      fetchImpl: server.makeFetch(),
    });
    const engine = new SyncEngine({
      repository: repo,
      getClient: () => client,
      now: () => nowMs,
    });

    server.failSyncWithNetwork = true;
    const fail1 = await engine.syncAll({ ignoreBackoff: false });
    expect(fail1.error).toBeTruthy();

    let ops = await repo.listOutboxOperations();
    expect(ops).toHaveLength(1);
    expect(ops[0].retry_count).toBe(1);
    expect(ops[0].status).toBe("retry_wait");

    // Timer-driven run before backoff expiry skips sending
    nowMs += 1_000;
    const waitResult = await engine.syncAll({ ignoreBackoff: false });
    expect(waitResult.skippedReason).toBe("backoff");

    // Backoff expires, server recovers
    nowMs += 2_000;
    server.failSyncWithNetwork = false;
    const okResult = await engine.syncAll({ ignoreBackoff: false });
    expect(okResult.pushed).toBe(1);
    expect(server.notes.size).toBe(1);

    // Replaying same operation directly is idempotent
    const replay = await client.syncOperations([
      {
        operation_id: ops[0].operation_id,
        operation_type: ops[0].operation_type,
        payload: ops[0].payload,
        created_at: ops[0].created_at,
        base_revision: ops[0].base_revision,
      },
    ]);
    expect(replay.results[0].duplicate).toBe(true);
    expect(server.notes.size).toBe(1);
    db.close();
  });

  it("detects revision conflicts and supports Keep Mine and Use Server resolution", async () => {
    const db = new NodeSqliteAdapter();
    const repo = new LarperRepository(db);
    const server = new MockLarperServer();

    const now = new Date().toISOString();
    server.notes.set(42, {
      id: 42,
      file_path: "pages/roadmap.md",
      title: "Roadmap",
      note_type: "page",
      tags: ["plan"],
      excerpt: "Initial laptop text",
      raw_content: "Initial laptop text",
      backlinks: [],
      created_at: now,
      updated_at: now,
      revision: 1,
    });

    const client = new LarperApiClient({
      baseUrl: "https://omarchy.tail2fd6db.ts.net:8443",
      fetchImpl: server.makeFetch(),
    });
    const engine = new SyncEngine({ repository: repo, getClient: () => client });

    // Initial pull caches rev 1
    await engine.syncAll();
    const cached = await repo.getNoteById(42);
    expect(cached?.revision).toBe(1);

    // Laptop advances note to revision 2
    server.notes.set(42, {
      ...server.notes.get(42)!,
      raw_content: "Updated on laptop",
      revision: 2,
    });

    // Mobile edits stale revision 1 offline
    await repo.updateNoteOffline(cached!.local_id, {
      content: "Updated on Android",
    });

    const syncConflict = await engine.syncAll();
    expect(syncConflict.conflicts).toBe(1);

    const conflicts = await repo.listConflicts();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].expected_revision).toBe(1);
    expect(conflicts[0].current_revision).toBe(2);

    // Resolve with Keep Mine -> re-queues at rev 2 and succeeds cleanly
    await repo.resolveConflictKeepMine(conflicts[0].conflict_id);
    const afterKeepMine = await engine.syncAll();
    expect(afterKeepMine.pushed).toBe(1);
    expect(server.notes.get(42)?.raw_content).toBe("Updated on Android");
    expect(server.notes.get(42)?.revision).toBe(3);

    // Trigger another conflict and resolve via Use Server
    server.notes.set(42, {
      ...server.notes.get(42)!,
      raw_content: "Authoritative laptop win",
      revision: 4,
    });
    await repo.updateNoteOffline(cached!.local_id, {
      content: "Discardable mobile edit",
    });
    await engine.syncAll();

    const conflicts2 = await repo.listConflicts();
    expect(conflicts2).toHaveLength(1);
    await repo.resolveConflictUseServer(conflicts2[0].conflict_id);

    const finalLocal = await repo.getNoteById(42);
    expect(finalLocal?.raw_content).toBe("Authoritative laptop win");
    expect(finalLocal?.revision).toBe(4);
    expect(finalLocal?.sync_status).toBe("synced");
    expect(await repo.listConflicts()).toHaveLength(0);
    db.close();
  });

  it("throws NetworkError when server URL is missing", async () => {
    const client = new LarperApiClient({ baseUrl: "" });
    await expect(client.health()).rejects.toBeInstanceOf(NetworkError);
  });

  it("coalesces concurrent pullRemote:true request behind an in-flight pullRemote:false push", async () => {
    const db = new NodeSqliteAdapter();
    const repo = new LarperRepository(db);
    const server = new MockLarperServer();
    const now = new Date().toISOString();

    server.notes.set(77, {
      id: 77,
      file_path: "pages/from-laptop.md",
      title: "Created On Laptop",
      note_type: "page",
      tags: ["sync"],
      excerpt: "Exists on laptop",
      raw_content: "Exists on laptop",
      backlinks: [],
      created_at: now,
      updated_at: now,
      revision: 1,
    });

    await repo.createTaskOffline({ title: "Quick mobile task" });

    const client = new LarperApiClient({
      baseUrl: "https://omarchy.tail2fd6db.ts.net:8443",
      fetchImpl: server.makeFetch(),
    });
    const engine = new SyncEngine({ repository: repo, getClient: () => client });

    let releasePush!: () => void;
    const pushGate = new Promise<void>((resolve) => {
      releasePush = resolve;
    });
    server.onSyncOperationsStart = async () => {
      await pushGate;
    };

    const pPushOnly = engine.syncAll({ ignoreBackoff: true, pullRemote: false });
    // Wait a tick so pushOnly is suspended inside /api/sync/operations
    await new Promise((r) => setTimeout(r, 10));
    const pPull = engine.syncAll({ ignoreBackoff: true, pullRemote: true, forcePull: true });

    releasePush();
    const [pushRes, pullRes] = await Promise.all([pPushOnly, pPull]);

    expect(pushRes.pushed).toBe(1);
    expect(pullRes.pulledNotes).toBe(1);
    const cachedLaptopNote = await repo.getNoteById(77);
    expect(cachedLaptopNote?.title).toBe("Created On Laptop");
    db.close();
  });

  it("paginates full note and task pulls across multiple pages without pruning valid items", async () => {
    const db = new NodeSqliteAdapter();
    const repo = new LarperRepository(db);
    const server = new MockLarperServer();
    const now = new Date().toISOString();

    for (let i = 1; i <= 5; i += 1) {
      server.notes.set(i, {
        id: i,
        file_path: `pages/note-${i}.md`,
        title: `Note ${i}`,
        note_type: "page",
        tags: [],
        excerpt: `Body ${i}`,
        raw_content: `Body ${i}`,
        backlinks: [],
        created_at: now,
        updated_at: now,
        revision: 1,
      });
      server.tasks.set(i, {
        id: i,
        note_id: i,
        file_path: `pages/note-${i}.md`,
        note_title: `Note ${i}`,
        title: `Task ${i}`,
        raw_text: `- [ ] Task ${i}`,
        is_done: false,
        is_overdue: false,
        due_date: null,
        due_label: null,
        priority: null,
        tags: [],
        recurrence: null,
        start_date: null,
        sync_status: "synced",
        revision: 1,
        updated_at: now,
      });
    }

    const client = new LarperApiClient({
      baseUrl: "https://omarchy.tail2fd6db.ts.net:8443",
      fetchImpl: server.makeFetch(),
    });
    const engine = new SyncEngine({
      repository: repo,
      getClient: () => client,
      pageSize: 2,
    });

    const res = await engine.syncAll({ forcePull: true });
    expect(res.pulledNotes).toBe(5);
    expect(res.pulledTasks).toBe(5);
    // 5 items with pageSize=2 => offsets 0, 2, 4 (3 fetches)
    expect(server.notesFetchCount).toBe(3);
    expect(server.tasksFetchCount).toBe(3);
    expect((await repo.listNotes())).toHaveLength(5);
    expect((await repo.listTasks({ status: "all" }))).toHaveLength(5);
    db.close();
  });

  it("skips redundant downloads when /api/sync/status signature matches and pulls when laptop changes", async () => {
    const db = new NodeSqliteAdapter();
    const repo = new LarperRepository(db);
    const server = new MockLarperServer();
    const now = new Date().toISOString();

    server.notes.set(1, {
      id: 1,
      file_path: "pages/alpha.md",
      title: "Alpha",
      note_type: "page",
      tags: [],
      excerpt: "v1",
      raw_content: "v1",
      backlinks: [],
      created_at: now,
      updated_at: now,
      revision: 1,
    });

    const client = new LarperApiClient({
      baseUrl: "https://omarchy.tail2fd6db.ts.net:8443",
      fetchImpl: server.makeFetch(),
    });
    const engine = new SyncEngine({ repository: repo, getClient: () => client });

    // 1. First delta check pulls because cache has no signature yet
    const first = await engine.syncAll({ ignoreBackoff: false, pullRemote: true, forcePull: false });
    expect(first.pulledNotes).toBe(1);
    expect(server.notesFetchCount).toBe(1);

    // 2. Second delta check finds matching signature -> skips notes/tasks fetch
    const second = await engine.syncAll({ ignoreBackoff: false, pullRemote: true, forcePull: false });
    expect(second.skippedPullUpToDate).toBe(true);
    expect(second.pulledNotes).toBe(0);
    expect(server.notesFetchCount).toBe(1);
    expect(server.statusFetchCount).toBe(2);

    // 3. Laptop adds a new note -> signature changes -> third delta check pulls both notes
    server.notes.set(2, {
      id: 2,
      file_path: "pages/beta.md",
      title: "Beta",
      note_type: "page",
      tags: [],
      excerpt: "from laptop",
      raw_content: "from laptop",
      backlinks: [],
      created_at: now,
      updated_at: now,
      revision: 1,
    });
    const third = await engine.syncAll({ ignoreBackoff: false, pullRemote: true, forcePull: false });
    expect(third.skippedPullUpToDate).toBeUndefined();
    expect(third.pulledNotes).toBe(2);
    expect(server.notesFetchCount).toBe(2);
    expect((await repo.getNoteById(2))?.title).toBe("Beta");
    db.close();
  });

  it("serializes concurrent SQLite write transactions safely", async () => {
    const db = new NodeSqliteAdapter();
    const repo = new LarperRepository(db);
    const now = new Date().toISOString();

    await Promise.all([
      repo.createNoteOffline({ title: "Concurrent 1", content: "One" }),
      repo.createNoteOffline({ title: "Concurrent 2", content: "Two" }),
      repo.upsertNotesFromServer(
        [
          {
            id: 901,
            file_path: "pages/srv.md",
            title: "Server Concurrent",
            note_type: "page",
            tags: [],
            excerpt: "Srv",
            raw_content: "Srv",
            backlinks: [],
            created_at: now,
            updated_at: now,
            revision: 1,
          },
        ],
        false
      ),
      repo.setSyncMetadata("concurrent_key", "ok"),
    ]);

    const all = await repo.listNotes();
    expect(all).toHaveLength(3);
    expect(await repo.getSyncMetadata("concurrent_key")).toBe("ok");
    db.close();
  });

  it("preserves rejectionError and last_sync_error when an operation is rejected but pull succeeds", async () => {
    const db = new NodeSqliteAdapter();
    const repo = new LarperRepository(db);
    const server = new MockLarperServer();
    const now = new Date().toISOString();

    server.notes.set(10, {
      id: 10,
      file_path: "pages/valid.md",
      title: "Valid Laptop Note",
      note_type: "page",
      tags: [],
      excerpt: "Valid",
      raw_content: "Valid",
      backlinks: [],
      created_at: now,
      updated_at: now,
      revision: 1,
    });

    // Update a missing server note -> server returns status: "rejected"
    await repo.upsertNotesFromServer(
      [
        {
          id: 9999,
          file_path: "pages/ghost.md",
          title: "Ghost",
          note_type: "page",
          tags: [],
          excerpt: "Ghost",
          raw_content: "Ghost",
          backlinks: [],
          created_at: now,
          updated_at: now,
          revision: 1,
        },
      ],
      false
    );
    await repo.updateNoteOffline(9999, { content: "Edited ghost" });

    const client = new LarperApiClient({
      baseUrl: "https://omarchy.tail2fd6db.ts.net:8443",
      fetchImpl: server.makeFetch(),
    });
    const engine = new SyncEngine({ repository: repo, getClient: () => client });

    const summary = await engine.syncAll({ ignoreBackoff: true, pullRemote: true, forcePull: true });
    expect(summary.rejected).toBe(1);
    expect(summary.pulledNotes).toBe(1);
    expect(summary.error).toBeUndefined();
    expect(summary.rejectionError).toBe("Note not found");
    expect(await repo.getSyncMetadata("last_sync_error")).toBe("Note not found");
    expect((await repo.getNoteById(10))?.title).toBe("Valid Laptop Note");
    db.close();
  });

  it("rejects with NetworkError when response.text() hangs past timeoutMs", async () => {
    let aborted = false;
    const hangingFetch: typeof fetch = async (_input, init) => {
      init?.signal?.addEventListener("abort", () => {
        aborted = true;
      });
      return {
        ok: true,
        status: 200,
        text: () => new Promise<string>(() => {}),
      } as unknown as Response;
    };

    const client = new LarperApiClient({
      baseUrl: "https://omarchy.tail2fd6db.ts.net:8443",
      timeoutMs: 40,
      fetchImpl: hangingFetch,
    });

    await expect(client.getSyncStatus()).rejects.toThrow(
      /timed out reaching laptop over Tailscale/i
    );
    expect(aborted).toBe(true);
  });

  it("recovers from a hung sync via syncTimeoutMs without wedging inFlight", async () => {
    const db = new NodeSqliteAdapter();
    const repo = new LarperRepository(db);
    const server = new MockLarperServer();
    const now = new Date().toISOString();
    server.notes.set(1, {
      id: 1,
      file_path: "pages/recovered.md",
      title: "Recovered Note",
      note_type: "page",
      tags: [],
      excerpt: "Recovered",
      raw_content: "Recovered",
      backlinks: [],
      created_at: now,
      updated_at: now,
      revision: 1,
    });

    let hangRequests = true;
    const baseFetch = server.makeFetch();
    const client = new LarperApiClient({
      baseUrl: "https://omarchy.tail2fd6db.ts.net:8443",
      timeoutMs: 5_000,
      fetchImpl: (input, init) => {
        if (hangRequests) {
          return new Promise<Response>(() => {});
        }
        return baseFetch(input, init);
      },
    });

    const engine = new SyncEngine({
      repository: repo,
      getClient: () => client,
      syncTimeoutMs: 50,
    });

    const timedOut = await engine.syncAll({ ignoreBackoff: true, pullRemote: true, forcePull: true });
    expect(timedOut.error).toMatch(/timed out/i);

    hangRequests = false;
    const recovered = await engine.syncAll({ ignoreBackoff: true, pullRemote: true, forcePull: true });
    expect(recovered.error).toBeUndefined();
    expect(recovered.pulledNotes).toBe(1);
    expect((await repo.getNoteById(1))?.title).toBe("Recovered Note");
    db.close();
  });

  it("pulls a 48-note / 59-task dataset cleanly and emits progress stages", async () => {
    const db = new NodeSqliteAdapter();
    const repo = new LarperRepository(db);
    const server = new MockLarperServer();
    const now = new Date().toISOString();

    for (let i = 1; i <= 48; i += 1) {
      server.notes.set(i, {
        id: i,
        file_path: `journals/note-${i}.md`,
        title: `Note ${i}`,
        note_type: "journal",
        tags: ["daily"],
        excerpt: `Excerpt ${i}`,
        raw_content: `# Note ${i}\nBody ${i}`,
        backlinks: [],
        created_at: now,
        updated_at: now,
        revision: 1,
      });
    }
    for (let i = 1; i <= 59; i += 1) {
      server.tasks.set(i, {
        id: i,
        note_id: ((i - 1) % 48) + 1,
        file_path: `journals/note-${((i - 1) % 48) + 1}.md`,
        note_title: `Note ${((i - 1) % 48) + 1}`,
        title: `Task ${i}`,
        raw_text: `- [ ] Task ${i}`,
        is_done: i % 5 === 0,
        is_overdue: false,
        due_date: null,
        due_label: null,
        priority: null,
        tags: [],
        recurrence: null,
        start_date: null,
        sync_status: "synced",
        revision: 1,
        updated_at: now,
      });
    }

    const stages: string[] = [];
    const client = new LarperApiClient({
      baseUrl: "https://omarchy.tail2fd6db.ts.net:8443",
      fetchImpl: server.makeFetch(),
    });
    const engine = new SyncEngine({
      repository: repo,
      getClient: () => client,
      pageSize: 25,
      onProgress: (stage) => stages.push(stage),
    });

    const summary = await engine.syncAll({ ignoreBackoff: true, pullRemote: true, forcePull: true });
    expect(summary.error).toBeUndefined();
    expect(summary.pulledNotes).toBe(48);
    expect(summary.pulledTasks).toBe(59);
    expect((await repo.listNotes())).toHaveLength(48);
    expect((await repo.listTasks({ status: "all" }))).toHaveLength(59);
    expect(stages).toContain("Checking laptop status...");
    expect(stages).toContain("Fetching notes...");
    expect(stages).toContain("Fetching tasks...");
    expect(stages).toContain("Saving offline cache...");
    db.close();
  });

  it("chunks outbox pushes using batchSize", async () => {
    const db = new NodeSqliteAdapter(createTempDbPath());
    const repo = new LarperRepository(db);
    const server = new MockLarperServer();
    const batchSizes: number[] = [];
    const baseFetch = server.makeFetch();

    for (let i = 1; i <= 5; i += 1) {
      await repo.createNoteOffline({ title: `Batch Note ${i}`, content: `Body ${i}` });
    }

    const client = new LarperApiClient({
      baseUrl: "https://omarchy.tail2fd6db.ts.net:8443",
      fetchImpl: (input, init) => {
        const url = String(input);
        if (url.endsWith("/api/sync/operations") && init?.body) {
          const parsed = JSON.parse(String(init.body)) as { operations: unknown[] };
          batchSizes.push(parsed.operations.length);
        }
        return baseFetch(input, init);
      },
    });

    const engine = new SyncEngine({
      repository: repo,
      getClient: () => client,
      batchSize: 2,
    });

    const summary = await engine.syncAll({ ignoreBackoff: true, pullRemote: false });
    expect(summary.error).toBeUndefined();
    expect(summary.pushed).toBe(5);
    expect(batchSizes).toEqual([2, 2, 1]);
    db.close();
  });

  it("treats 429 Retry-After as retryable and stops on 401 authError without burning retries", async () => {
    const db = new NodeSqliteAdapter(createTempDbPath());
    const repo = new LarperRepository(db);
    await repo.createNoteOffline({ title: "Retry Note", content: "Body" });

    let mode: "429" | "401" = "429";
    const client = new LarperApiClient({
      baseUrl: "https://omarchy.tail2fd6db.ts.net:8443",
      fetchImpl: async () => {
        if (mode === "429") {
          return new Response(JSON.stringify({ detail: "Too many requests" }), {
            status: 429,
            headers: { "Retry-After": "12" },
          });
        }
        return new Response(JSON.stringify({ detail: "Unauthorized" }), {
          status: 401,
        });
      },
    });

    const engine = new SyncEngine({ repository: repo, getClient: () => client });

    const r429 = await engine.syncAll({ ignoreBackoff: true, pullRemote: false });
    expect(r429.error).toBeTruthy();
    expect(r429.nextRetryAt).toBeTruthy();
    const after429 = await repo.listOutboxOperations();
    expect(after429[0]?.retry_count).toBe(1);

    mode = "401";
    const r401 = await engine.syncAll({ ignoreBackoff: true, pullRemote: false });
    expect(r401.authError).toBe(true);
    expect(r401.error).toMatch(/authentication failed/i);
    const after401 = await repo.listOutboxOperations();
    expect(after401[0]?.retry_count).toBe(1);
    db.close();
  });

  it("retries operations omitted from server response and preserves pending status on partial reject", async () => {
    const db = new NodeSqliteAdapter(createTempDbPath());
    const repo = new LarperRepository(db);
    const { note } = await repo.createNoteOffline({ title: "Omitted Note", content: "Body" });

    const client = new LarperApiClient({
      baseUrl: "https://omarchy.tail2fd6db.ts.net:8443",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ results: [], server_time: new Date().toISOString() }),
          { status: 200 }
        ),
    });

    const engine = new SyncEngine({ repository: repo, getClient: () => client });
    const summary = await engine.syncAll({ ignoreBackoff: true, pullRemote: false });
    expect(summary.pushed).toBe(0);
    expect(summary.nextRetryAt).toBeTruthy();
    const ops = await repo.listOutboxOperations();
    expect(ops[0]?.last_error).toMatch(/omitted operation result/i);

    // Queue a second op for the same note, then reject the first — note must remain pending
    await repo.updateNoteOffline(note.local_id, { title: "Updated Title" });
    await repo.markOperationRejected(ops[0]!, "bad op");
    const refreshed = await repo.getNoteById(note.local_id);
    expect(refreshed?.sync_status).toBe("pending");
    db.close();
  });

  it("aborts in-flight requests on sync timeout and prevents stale writes", async () => {
    const db = new NodeSqliteAdapter(createTempDbPath());
    const repo = new LarperRepository(db);
    let aborted = false;

    const client = new LarperApiClient({
      baseUrl: "https://omarchy.tail2fd6db.ts.net:8443",
      timeoutMs: 5_000,
      fetchImpl: (_input, init) =>
        new Promise<Response>((resolve) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            // Even if a late response resolves after abort, the stale generation must not write
            setTimeout(() => {
              resolve(
                new Response(
                  JSON.stringify({
                    server_time: new Date().toISOString(),
                    note_count: 1,
                    active_task_count: 0,
                    max_note_revision: 1,
                    max_task_revision: 0,
                    last_note_updated_at: new Date().toISOString(),
                    last_task_updated_at: null,
                  }),
                  { status: 200 }
                )
              );
            }, 10);
          });
        }),
    });

    const engine = new SyncEngine({
      repository: repo,
      getClient: () => client,
      syncTimeoutMs: 35,
    });

    const timedOut = await engine.syncAll({ ignoreBackoff: true, pullRemote: true, forcePull: true });
    expect(timedOut.error).toMatch(/timed out/i);
    expect(aborted).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(await repo.getSyncMetadata("last_sync_at")).toBeNull();
    db.close();
  });
});
