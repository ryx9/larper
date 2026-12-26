import type { DatabaseAdapter } from "@/db/storage";
import {
  buildExcerpt,
  extractTagsFromText,
  formatDueLabel,
  isDateOverdue,
  slugifyFilename,
  todayIsoDate,
} from "@/lib/markdown";
import { generateUuid } from "@/lib/uuid";
import type {
  BacklinkItem,
  EntitySyncState,
  LocalNote,
  LocalTask,
  NoteDetail,
  NoteSummary,
  NoteType,
  OutboxOperation,
  OutboxOperationType,
  OutboxStatus,
  RecentActivityItem,
  SyncConflict,
  SyncOperationOutcome,
  TagSummary,
  TaskItem,
  TaskPriority,
} from "@/types/api";

interface NoteRow {
  local_id: string;
  server_id: number | null;
  file_path: string;
  title: string;
  note_type: string;
  tags_json: string;
  excerpt: string;
  raw_content: string;
  backlinks_json: string;
  created_at: string;
  updated_at: string;
  last_opened_at: string | null;
  revision: number;
  sync_status: string;
  is_deleted: number;
}

interface TaskRow {
  local_id: string;
  server_id: number | null;
  note_local_id: string | null;
  note_id: number | null;
  file_path: string | null;
  note_title: string | null;
  title: string;
  raw_text: string;
  is_done: number;
  is_overdue: number;
  due_date: string | null;
  due_label: string | null;
  priority: string | null;
  tags_json: string;
  recurrence: string | null;
  start_date: string | null;
  revision: number;
  updated_at: string;
  sync_status: string;
  is_deleted: number;
}

interface OutboxRow {
  operation_id: string;
  operation_type: string;
  entity_type: string;
  entity_local_id: string;
  payload_json: string;
  created_at: string;
  retry_count: number;
  status: string;
  base_revision: number | null;
  next_retry_at: string | null;
  last_error: string | null;
}

interface ConflictRow {
  conflict_id: string;
  operation_id: string;
  operation_type: string;
  entity_type: string;
  entity_local_id: string;
  entity_server_id: number;
  expected_revision: number | null;
  current_revision: number | null;
  local_snapshot_json: string;
  server_state_json: string;
  error: string;
  created_at: string;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapNoteRow(row: NoteRow): LocalNote {
  return {
    local_id: row.local_id,
    server_id: row.server_id,
    file_path: row.file_path,
    title: row.title,
    note_type: row.note_type === "journal" ? "journal" : "page",
    tags: parseJson<string[]>(row.tags_json, []),
    excerpt: row.excerpt,
    raw_content: row.raw_content,
    backlinks: parseJson<BacklinkItem[]>(row.backlinks_json, []),
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_opened_at: row.last_opened_at,
    revision: row.revision,
    sync_status: (row.sync_status as EntitySyncState) || "synced",
    is_deleted: Boolean(row.is_deleted),
  };
}

function mapTaskRow(row: TaskRow): LocalTask {
  return {
    local_id: row.local_id,
    server_id: row.server_id,
    note_local_id: row.note_local_id,
    note_id: row.note_id,
    file_path: row.file_path,
    note_title: row.note_title,
    title: row.title,
    raw_text: row.raw_text,
    is_done: Boolean(row.is_done),
    is_overdue: Boolean(row.is_done ? false : isDateOverdue(row.due_date) || row.is_overdue),
    due_date: row.due_date,
    due_label: row.due_label ?? formatDueLabel(row.due_date),
    priority: (row.priority as TaskPriority | null) ?? null,
    tags: parseJson<string[]>(row.tags_json, []),
    recurrence: row.recurrence,
    start_date: row.start_date,
    revision: row.revision,
    updated_at: row.updated_at,
    sync_status: (row.sync_status as EntitySyncState) || "synced",
    is_deleted: Boolean(row.is_deleted),
  };
}

function mapOutboxRow(row: OutboxRow): OutboxOperation {
  return {
    operation_id: row.operation_id,
    operation_type: row.operation_type as OutboxOperationType,
    entity_type: row.entity_type === "task" ? "task" : "note",
    entity_local_id: row.entity_local_id,
    payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
    created_at: row.created_at,
    retry_count: row.retry_count,
    status: row.status as OutboxStatus,
    base_revision: row.base_revision,
    next_retry_at: row.next_retry_at,
    last_error: row.last_error,
  };
}

function mapConflictRow(row: ConflictRow): SyncConflict {
  return {
    conflict_id: row.conflict_id,
    operation_id: row.operation_id,
    operation_type: row.operation_type as OutboxOperationType,
    entity_type: row.entity_type === "task" ? "task" : "note",
    entity_local_id: row.entity_local_id,
    entity_server_id: row.entity_server_id,
    expected_revision: row.expected_revision,
    current_revision: row.current_revision,
    local_snapshot: parseJson<Record<string, unknown>>(row.local_snapshot_json, {}),
    server_state: parseJson<Record<string, unknown>>(row.server_state_json, {}),
    error: row.error,
    created_at: row.created_at,
  };
}

function formatTaskRawText(input: {
  title: string;
  is_done: boolean;
  due_date?: string | null;
  priority?: TaskPriority | null;
  tags?: string[];
  recurrence?: string | null;
}): string {
  const parts: string[] = [input.is_done ? "- [x]" : "- [ ]", input.title.trim()];
  if (input.priority === "high") parts.push("[!]");
  else if (input.priority === "medium") parts.push("[?]");
  else if (input.priority === "low") parts.push("[??]");
  if (input.due_date) parts.push(`@${input.due_date}`);
  if (input.recurrence) parts.push(`every:${input.recurrence}`);
  for (const tag of input.tags ?? []) {
    const clean = tag.replace(/^#/, "").trim();
    if (clean && !parts.includes(`#${clean}`)) {
      parts.push(`#${clean}`);
    }
  }
  return parts.join(" ");
}

export class LarperRepository {
  constructor(private readonly db: DatabaseAdapter) {}

  private async logActivity(
    entityType: "note" | "task",
    entityLocalId: string,
    title: string,
    action: RecentActivityItem["action"],
    occurredAt: string,
    db: DatabaseAdapter = this.db
  ): Promise<void> {
    await db.runAsync(
      `INSERT INTO recent_activity (activity_id, entity_type, entity_local_id, title, action, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [generateUuid(), entityType, entityLocalId, title, action, occurredAt]
    );
    await db.runAsync(
      `DELETE FROM recent_activity
       WHERE activity_id NOT IN (
         SELECT activity_id FROM recent_activity ORDER BY occurred_at DESC LIMIT 40
       )`
    );
  }

  // ── Notes ───────────────────────────────────────────────────────────────────

  async countCachedEntities(): Promise<{ notes: number; tasks: number }> {
    const [noteRow, taskRow] = await Promise.all([
      this.db.getFirstAsync<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM notes_cache WHERE is_deleted = 0`
      ),
      this.db.getFirstAsync<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM tasks_cache WHERE is_deleted = 0`
      ),
    ]);
    return {
      notes: Number(noteRow?.cnt ?? 0),
      tasks: Number(taskRow?.cnt ?? 0),
    };
  }

  async listNotes(filters?: {
    tag?: string | null;
    q?: string | null;
    noteType?: NoteType | null;
    limit?: number;
  }): Promise<LocalNote[]> {
    const rows = await this.db.getAllAsync<NoteRow>(
      `SELECT * FROM notes_cache WHERE is_deleted = 0 ORDER BY updated_at DESC LIMIT ?`,
      [filters?.limit ?? 5000]
    );
    let notes = rows.map(mapNoteRow);

    if (filters?.noteType) {
      notes = notes.filter((n) => n.note_type === filters.noteType);
    }
    if (filters?.tag) {
      const target = filters.tag.toLowerCase();
      notes = notes.filter((n) => n.tags.some((t) => t.toLowerCase() === target));
    }
    if (filters?.q && filters.q.trim()) {
      const needle = filters.q.trim().toLowerCase();
      notes = notes.filter(
        (n) =>
          n.title.toLowerCase().includes(needle) ||
          n.excerpt.toLowerCase().includes(needle) ||
          n.raw_content.toLowerCase().includes(needle) ||
          n.tags.some((t) => t.toLowerCase().includes(needle))
      );
    }
    return notes;
  }

  async getContinueReadingNotes(limit = 5): Promise<LocalNote[]> {
    const rows = await this.db.getAllAsync<NoteRow>(
      `SELECT * FROM notes_cache
       WHERE is_deleted = 0
       ORDER BY COALESCE(last_opened_at, updated_at) DESC
       LIMIT ?`,
      [limit]
    );
    return rows.map(mapNoteRow);
  }

  async getNoteById(idOrLocalId: string | number): Promise<LocalNote | null> {
    const str = String(idOrLocalId);
    const num = /^\d+$/.test(str) ? Number(str) : -1;
    const row = await this.db.getFirstAsync<NoteRow>(
      `SELECT * FROM notes_cache WHERE local_id = ? OR server_id = ? LIMIT 1`,
      [str, num]
    );
    return row ? mapNoteRow(row) : null;
  }

  async getNoteByPath(filePath: string): Promise<LocalNote | null> {
    const row = await this.db.getFirstAsync<NoteRow>(
      `SELECT * FROM notes_cache WHERE file_path = ? AND is_deleted = 0 LIMIT 1`,
      [filePath]
    );
    return row ? mapNoteRow(row) : null;
  }

  async markNoteOpened(localId: string): Promise<void> {
    const now = new Date().toISOString();
    const note = await this.getNoteById(localId);
    if (!note) return;
    await this.db.runAsync(
      `UPDATE notes_cache SET last_opened_at = ? WHERE local_id = ?`,
      [now, note.local_id]
    );
    await this.logActivity("note", note.local_id, note.title, "viewed", now);
  }

  async listAllTags(): Promise<TagSummary[]> {
    const notes = await this.listNotes({ limit: 5000 });
    const counts = new Map<string, number>();
    for (const note of notes) {
      for (const tag of note.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([tag, note_count]) => ({ tag, note_count }))
      .sort((a, b) => b.note_count - a.note_count || a.tag.localeCompare(b.tag));
  }

  async createNoteOffline(input: {
    title: string;
    content: string;
    noteType?: NoteType;
    filePath?: string;
  }): Promise<{ note: LocalNote; operation: OutboxOperation }> {
    const now = new Date().toISOString();
    const localId = generateUuid();
    const cleanTitle = input.title.trim() || "Untitled Note";
    const noteType: NoteType = input.noteType === "journal" ? "journal" : "page";
    const folder = noteType === "journal" ? "journals" : "pages";
    const filePath = input.filePath || `${folder}/${slugifyFilename(cleanTitle)}-${localId.slice(0, 6)}.md`;
    const tags = extractTagsFromText(`${cleanTitle}\n${input.content}`);
    const excerpt = buildExcerpt(input.content);
    const operationId = generateUuid();

    const payload: Record<string, unknown> = {
      client_id: localId,
      title: cleanTitle,
      content: input.content,
      note_type: noteType,
      file_path: filePath,
    };

    await this.db.withTransactionAsync(async (tx) => {
      await tx.runAsync(
        `INSERT INTO notes_cache
         (local_id, server_id, file_path, title, note_type, tags_json, excerpt, raw_content, backlinks_json, created_at, updated_at, last_opened_at, revision, sync_status, is_deleted)
         VALUES (?, NULL, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, 1, 'pending', 0)`,
        [
          localId,
          filePath,
          cleanTitle,
          noteType,
          JSON.stringify(tags),
          excerpt,
          input.content,
          now,
          now,
          now,
        ]
      );

      await tx.runAsync(
        `INSERT INTO outbox_operations
         (operation_id, operation_type, entity_type, entity_local_id, payload_json, created_at, retry_count, status, base_revision, next_retry_at, last_error)
         VALUES (?, 'CREATE_NOTE', 'note', ?, ?, ?, 0, 'pending', NULL, NULL, NULL)`,
        [operationId, localId, JSON.stringify(payload), now]
      );

      await this.logActivity("note", localId, cleanTitle, "created", now, tx);
    });

    const note = (await this.getNoteById(localId))!;
    const operation = (await this.getOutboxOperation(operationId))!;
    return { note, operation };
  }

  async updateNoteOffline(
    idOrLocalId: string | number,
    input: { title?: string; content?: string }
  ): Promise<{ note: LocalNote; operation: OutboxOperation }> {
    const existing = await this.getNoteById(idOrLocalId);
    if (!existing) {
      throw new Error(`Note not found: ${idOrLocalId}`);
    }
    const now = new Date().toISOString();
    const nextTitle = input.title !== undefined ? input.title.trim() || existing.title : existing.title;
    const nextContent = input.content !== undefined ? input.content : existing.raw_content;
    const tags = extractTagsFromText(`${nextTitle}\n${nextContent}`);
    const excerpt = buildExcerpt(nextContent);
    const operationId = generateUuid();

    const payload: Record<string, unknown> = {
      client_note_id: existing.local_id,
      ...(existing.server_id !== null ? { note_id: existing.server_id } : {}),
      title: nextTitle,
      content: nextContent,
    };

    await this.db.withTransactionAsync(async (tx) => {
      await tx.runAsync(
        `UPDATE notes_cache
         SET title = ?, raw_content = ?, excerpt = ?, tags_json = ?, updated_at = ?, last_opened_at = ?, sync_status = 'pending'
         WHERE local_id = ?`,
        [
          nextTitle,
          nextContent,
          excerpt,
          JSON.stringify(tags),
          now,
          now,
          existing.local_id,
        ]
      );

      await tx.runAsync(
        `INSERT INTO outbox_operations
         (operation_id, operation_type, entity_type, entity_local_id, payload_json, created_at, retry_count, status, base_revision, next_retry_at, last_error)
         VALUES (?, 'UPDATE_NOTE', 'note', ?, ?, ?, 0, 'pending', ?, NULL, NULL)`,
        [
          operationId,
          existing.local_id,
          JSON.stringify(payload),
          now,
          existing.server_id !== null ? existing.revision : null,
        ]
      );

      await this.logActivity("note", existing.local_id, nextTitle, "edited", now, tx);
    });

    const note = (await this.getNoteById(existing.local_id))!;
    const operation = (await this.getOutboxOperation(operationId))!;
    return { note, operation };
  }

  async deleteNoteOffline(idOrLocalId: string | number): Promise<void> {
    const existing = await this.getNoteById(idOrLocalId);
    if (!existing) return;
    const now = new Date().toISOString();
    const operationId = generateUuid();

    await this.db.withTransactionAsync(async (tx) => {
      await tx.runAsync(
        `UPDATE notes_cache SET is_deleted = 1, sync_status = 'pending', updated_at = ? WHERE local_id = ?`,
        [now, existing.local_id]
      );

      await tx.runAsync(
        `INSERT INTO outbox_operations
         (operation_id, operation_type, entity_type, entity_local_id, payload_json, created_at, retry_count, status, base_revision, next_retry_at, last_error)
         VALUES (?, 'DELETE_NOTE', 'note', ?, ?, ?, 0, 'pending', ?, NULL, NULL)`,
        [
          operationId,
          existing.local_id,
          JSON.stringify({
            client_note_id: existing.local_id,
            ...(existing.server_id !== null ? { note_id: existing.server_id } : {}),
          }),
          now,
          existing.server_id !== null ? existing.revision : null,
        ]
      );
    });
  }

  async upsertNotesFromServer(notes: Array<NoteSummary | NoteDetail>, pruneMissing = false): Promise<void> {
    await this.db.withTransactionAsync(async (tx) => {
      const nowIso = new Date().toISOString();
      for (const note of notes) {
        let existing = await tx.getFirstAsync<NoteRow>(
          `SELECT * FROM notes_cache WHERE server_id = ? LIMIT 1`,
          [note.id]
        );
        if (!existing && note.file_path) {
          existing = await tx.getFirstAsync<NoteRow>(
            `SELECT * FROM notes_cache WHERE file_path = ? AND is_deleted = 0 LIMIT 1`,
            [note.file_path]
          );
        }

        const hasContent = typeof note.raw_content === "string";
        const hasBacklinks = "backlinks" in note && Array.isArray(note.backlinks);
        const rawContent = hasContent ? note.raw_content! : existing?.raw_content ?? "";
        const backlinksJson = hasBacklinks
          ? JSON.stringify((note as NoteDetail).backlinks ?? [])
          : existing?.backlinks_json ?? "[]";
        const safeFilePath = note.file_path || existing?.file_path || `pages/note-${note.id}.md`;
        const safeTitle = (note.title ?? "").trim() || safeFilePath || `Note ${note.id}`;
        const safeNoteType = note.note_type === "journal" ? "journal" : "page";
        const safeCreatedAt = note.created_at || existing?.created_at || note.updated_at || nowIso;
        const safeUpdatedAt = note.updated_at || existing?.updated_at || safeCreatedAt;

        if (!existing) {
          await tx.runAsync(
            `INSERT INTO notes_cache
             (local_id, server_id, file_path, title, note_type, tags_json, excerpt, raw_content, backlinks_json, created_at, updated_at, last_opened_at, revision, sync_status, is_deleted)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'synced', 0)
             ON CONFLICT(local_id) DO UPDATE SET
               server_id = excluded.server_id,
               file_path = excluded.file_path,
               title = excluded.title,
               note_type = excluded.note_type,
               tags_json = excluded.tags_json,
               excerpt = excluded.excerpt,
               raw_content = excluded.raw_content,
               backlinks_json = excluded.backlinks_json,
               created_at = excluded.created_at,
               updated_at = excluded.updated_at,
               revision = excluded.revision,
               sync_status = 'synced',
               is_deleted = 0`,
            [
              `srv-note-${note.id}`,
              note.id,
              safeFilePath,
              safeTitle,
              safeNoteType,
              JSON.stringify(note.tags ?? []),
              note.excerpt ?? "",
              rawContent,
              backlinksJson,
              safeCreatedAt,
              safeUpdatedAt,
              note.revision ?? 1,
            ]
          );
          continue;
        }

        if (existing.sync_status === "pending" || existing.sync_status === "conflict") {
          if (existing.server_id === null) {
            await tx.runAsync(
              `UPDATE notes_cache SET server_id = ? WHERE local_id = ?`,
              [note.id, existing.local_id]
            );
          }
          continue;
        }

        await tx.runAsync(
          `UPDATE notes_cache
           SET server_id = ?, file_path = ?, title = ?, note_type = ?, tags_json = ?, excerpt = ?, raw_content = ?, backlinks_json = ?, created_at = ?, updated_at = ?, revision = ?, sync_status = 'synced', is_deleted = 0
           WHERE local_id = ?`,
          [
            note.id,
            safeFilePath,
            safeTitle,
            safeNoteType,
            JSON.stringify(note.tags ?? []),
            note.excerpt ?? "",
            rawContent,
            backlinksJson,
            safeCreatedAt,
            safeUpdatedAt,
            note.revision ?? 1,
            existing.local_id,
          ]
        );
      }

      if (pruneMissing) {
        const keepIds = new Set(notes.map((n) => n.id));
        const cachedRows = await tx.getAllAsync<{ local_id: string; server_id: number }>(
          `SELECT local_id, server_id FROM notes_cache
           WHERE sync_status = 'synced' AND server_id IS NOT NULL AND is_deleted = 0`
        );
        for (const row of cachedRows) {
          if (!keepIds.has(row.server_id)) {
            await tx.runAsync(`UPDATE notes_cache SET is_deleted = 1 WHERE local_id = ?`, [
              row.local_id,
            ]);
          }
        }
      }
    });
  }

  // ── Tasks ───────────────────────────────────────────────────────────────────

  async listTasks(filters?: {
    status?: "all" | "active" | "completed";
    priority?: TaskPriority | null;
    tag?: string | null;
    overdueOnly?: boolean;
    q?: string | null;
  }): Promise<LocalTask[]> {
    const rows = await this.db.getAllAsync<TaskRow>(
      `SELECT * FROM tasks_cache
       WHERE is_deleted = 0
       ORDER BY is_done ASC, CASE WHEN due_date IS NULL THEN 1 ELSE 0 END ASC, due_date ASC, updated_at DESC`
    );
    let tasks = rows.map(mapTaskRow);

    if (filters?.status === "active") {
      tasks = tasks.filter((t) => !t.is_done);
    } else if (filters?.status === "completed") {
      tasks = tasks.filter((t) => t.is_done);
    }
    if (filters?.priority) {
      tasks = tasks.filter((t) => t.priority === filters.priority);
    }
    if (filters?.tag) {
      const target = filters.tag.toLowerCase();
      tasks = tasks.filter((t) => t.tags.some((tg) => tg.toLowerCase() === target));
    }
    if (filters?.overdueOnly) {
      tasks = tasks.filter((t) => t.is_overdue && !t.is_done);
    }
    if (filters?.q && filters.q.trim()) {
      const needle = filters.q.trim().toLowerCase();
      tasks = tasks.filter(
        (t) =>
          t.title.toLowerCase().includes(needle) ||
          (t.note_title ?? "").toLowerCase().includes(needle) ||
          t.tags.some((tg) => tg.toLowerCase().includes(needle))
      );
    }
    return tasks;
  }

  async getTaskById(idOrLocalId: string | number): Promise<LocalTask | null> {
    const str = String(idOrLocalId);
    const num = /^\d+$/.test(str) ? Number(str) : -1;
    const row = await this.db.getFirstAsync<TaskRow>(
      `SELECT * FROM tasks_cache WHERE local_id = ? OR server_id = ? LIMIT 1`,
      [str, num]
    );
    return row ? mapTaskRow(row) : null;
  }

  async createTaskOffline(input: {
    title: string;
    dueDate?: string | null;
    priority?: TaskPriority | null;
    tags?: string[];
    recurrence?: string | null;
    noteLocalId?: string | null;
    noteId?: number | null;
    filePath?: string | null;
  }): Promise<{ task: LocalTask; operation: OutboxOperation }> {
    const now = new Date().toISOString();
    const localId = generateUuid();
    const cleanTitle = input.title.trim();
    const tags = Array.from(
      new Set([...(input.tags ?? []), ...extractTagsFromText(cleanTitle)])
    );
    const dueDate = input.dueDate || null;
    const priority = input.priority ?? null;
    const recurrence = input.recurrence || null;
    const rawText = formatTaskRawText({
      title: cleanTitle,
      is_done: false,
      due_date: dueDate,
      priority,
      tags,
      recurrence,
    });
    const operationId = generateUuid();

    const payload: Record<string, unknown> = {
      client_id: localId,
      title: cleanTitle,
      ...(dueDate ? { due_date: dueDate } : {}),
      ...(priority ? { priority } : {}),
      ...(tags.length ? { tags } : {}),
      ...(recurrence ? { recurrence } : {}),
      ...(input.noteLocalId ? { client_note_id: input.noteLocalId } : {}),
      ...(input.noteId ? { note_id: input.noteId } : {}),
      ...(input.filePath ? { file_path: input.filePath } : {}),
    };

    await this.db.withTransactionAsync(async (tx) => {
      await tx.runAsync(
        `INSERT INTO tasks_cache
         (local_id, server_id, note_local_id, note_id, file_path, note_title, title, raw_text, is_done, is_overdue, due_date, due_label, priority, tags_json, recurrence, start_date, revision, updated_at, sync_status, is_deleted)
         VALUES (?, NULL, ?, ?, ?, NULL, ?, ?, 0, ?, ?, ?, ?, ?, ?, NULL, 1, ?, 'pending', 0)`,
        [
          localId,
          input.noteLocalId ?? null,
          input.noteId ?? null,
          input.filePath ?? null,
          cleanTitle,
          rawText,
          isDateOverdue(dueDate) ? 1 : 0,
          dueDate,
          formatDueLabel(dueDate),
          priority,
          JSON.stringify(tags),
          recurrence,
          now,
        ]
      );

      await tx.runAsync(
        `INSERT INTO outbox_operations
         (operation_id, operation_type, entity_type, entity_local_id, payload_json, created_at, retry_count, status, base_revision, next_retry_at, last_error)
         VALUES (?, 'CREATE_TASK', 'task', ?, ?, ?, 0, 'pending', NULL, NULL, NULL)`,
        [operationId, localId, JSON.stringify(payload), now]
      );

      await this.logActivity("task", localId, cleanTitle, "created", now, tx);
    });

    const task = (await this.getTaskById(localId))!;
    const operation = (await this.getOutboxOperation(operationId))!;
    return { task, operation };
  }

  async updateTaskOffline(
    idOrLocalId: string | number,
    updates: {
      title?: string;
      is_done?: boolean;
      due_date?: string | null;
      priority?: TaskPriority | null;
      tags?: string[];
      recurrence?: string | null;
    },
    operationTypeOverride?: "UPDATE_TASK" | "COMPLETE_TASK"
  ): Promise<{ task: LocalTask; operation: OutboxOperation }> {
    const existing = await this.getTaskById(idOrLocalId);
    if (!existing) {
      throw new Error(`Task not found: ${idOrLocalId}`);
    }
    const now = new Date().toISOString();
    const nextTitle = updates.title !== undefined ? updates.title.trim() || existing.title : existing.title;
    const nextDone = updates.is_done !== undefined ? updates.is_done : existing.is_done;
    const nextDue = updates.due_date !== undefined ? updates.due_date : existing.due_date;
    const nextPriority = updates.priority !== undefined ? updates.priority : existing.priority;
    const nextTags = updates.tags !== undefined ? updates.tags : existing.tags;
    const nextRecurrence = updates.recurrence !== undefined ? updates.recurrence : existing.recurrence;
    const nextOverdue = nextDone ? false : isDateOverdue(nextDue);
    const nextRaw = formatTaskRawText({
      title: nextTitle,
      is_done: nextDone,
      due_date: nextDue,
      priority: nextPriority,
      tags: nextTags,
      recurrence: nextRecurrence,
    });

    const keys = Object.keys(updates);
    const opType: OutboxOperationType =
      operationTypeOverride ??
      (keys.length === 1 && keys[0] === "is_done" ? "COMPLETE_TASK" : "UPDATE_TASK");

    const operationId = generateUuid();
    const payload: Record<string, unknown> = {
      client_task_id: existing.local_id,
      ...(existing.server_id !== null ? { task_id: existing.server_id } : {}),
      ...updates,
    };

    await this.db.withTransactionAsync(async (tx) => {
      await tx.runAsync(
        `UPDATE tasks_cache
         SET title = ?, raw_text = ?, is_done = ?, is_overdue = ?, due_date = ?, due_label = ?, priority = ?, tags_json = ?, recurrence = ?, updated_at = ?, sync_status = 'pending'
         WHERE local_id = ?`,
        [
          nextTitle,
          nextRaw,
          nextDone ? 1 : 0,
          nextOverdue ? 1 : 0,
          nextDue,
          formatDueLabel(nextDue),
          nextPriority,
          JSON.stringify(nextTags),
          nextRecurrence,
          now,
          existing.local_id,
        ]
      );

      await tx.runAsync(
        `INSERT INTO outbox_operations
         (operation_id, operation_type, entity_type, entity_local_id, payload_json, created_at, retry_count, status, base_revision, next_retry_at, last_error)
         VALUES (?, ?, 'task', ?, ?, ?, 0, 'pending', ?, NULL, NULL)`,
        [
          operationId,
          opType,
          existing.local_id,
          JSON.stringify(payload),
          now,
          existing.server_id !== null ? existing.revision : null,
        ]
      );

      await this.logActivity(
        "task",
        existing.local_id,
        nextTitle,
        opType === "COMPLETE_TASK" && nextDone ? "completed" : "edited",
        now,
        tx
      );
    });

    const task = (await this.getTaskById(existing.local_id))!;
    const operation = (await this.getOutboxOperation(operationId))!;
    return { task, operation };
  }

  async toggleTaskCompleteOffline(
    idOrLocalId: string | number,
    explicitDone?: boolean
  ): Promise<{ task: LocalTask; operation: OutboxOperation }> {
    const existing = await this.getTaskById(idOrLocalId);
    if (!existing) {
      throw new Error(`Task not found: ${idOrLocalId}`);
    }
    const nextDone = explicitDone !== undefined ? explicitDone : !existing.is_done;
    return this.updateTaskOffline(existing.local_id, { is_done: nextDone }, "COMPLETE_TASK");
  }

  async rescheduleTaskTodayOffline(
    idOrLocalId: string | number
  ): Promise<{ task: LocalTask; operation: OutboxOperation }> {
    const existing = await this.getTaskById(idOrLocalId);
    if (!existing) {
      throw new Error(`Task not found: ${idOrLocalId}`);
    }
    const timeSuffix =
      existing.due_date && existing.due_date.length > 10
        ? existing.due_date.slice(10)
        : "";
    const nextDue = `${todayIsoDate()}${timeSuffix}`;
    return this.updateTaskOffline(existing.local_id, { due_date: nextDue }, "UPDATE_TASK");
  }

  async rescheduleTaskTomorrowOffline(
    idOrLocalId: string | number,
    now = new Date()
  ): Promise<{ task: LocalTask; operation: OutboxOperation }> {
    const existing = await this.getTaskById(idOrLocalId);
    if (!existing) {
      throw new Error(`Task not found: ${idOrLocalId}`);
    }
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const timeSuffix =
      existing.due_date && existing.due_date.length > 10
        ? existing.due_date.slice(10)
        : "";
    const nextDue = `${todayIsoDate(tomorrow)}${timeSuffix}`;
    return this.updateTaskOffline(existing.local_id, { due_date: nextDue }, "UPDATE_TASK");
  }

  async deleteTaskOffline(idOrLocalId: string | number): Promise<void> {
    const existing = await this.getTaskById(idOrLocalId);
    if (!existing) return;
    const now = new Date().toISOString();
    const operationId = generateUuid();

    await this.db.withTransactionAsync(async (tx) => {
      await tx.runAsync(
        `UPDATE tasks_cache SET is_deleted = 1, sync_status = 'pending', updated_at = ? WHERE local_id = ?`,
        [now, existing.local_id]
      );

      await tx.runAsync(
        `INSERT INTO outbox_operations
         (operation_id, operation_type, entity_type, entity_local_id, payload_json, created_at, retry_count, status, base_revision, next_retry_at, last_error)
         VALUES (?, 'DELETE_TASK', 'task', ?, ?, ?, 0, 'pending', ?, NULL, NULL)`,
        [
          operationId,
          existing.local_id,
          JSON.stringify({
            client_task_id: existing.local_id,
            ...(existing.server_id !== null ? { task_id: existing.server_id } : {}),
          }),
          now,
          existing.server_id !== null ? existing.revision : null,
        ]
      );
    });
  }

  async upsertTasksFromServer(tasks: TaskItem[], pruneMissing = false): Promise<void> {
    await this.db.withTransactionAsync(async (tx) => {
      const nowIso = new Date().toISOString();
      for (const task of tasks) {
        const existing = await tx.getFirstAsync<TaskRow>(
          `SELECT * FROM tasks_cache WHERE server_id = ? LIMIT 1`,
          [task.id]
        );
        const safeTitle = (task.title ?? "").trim() || task.raw_text || `Task ${task.id}`;
        const safeRawText = task.raw_text || safeTitle;
        const updatedAt = task.updated_at || existing?.updated_at || nowIso;

        if (!existing) {
          await tx.runAsync(
            `INSERT INTO tasks_cache
             (local_id, server_id, note_local_id, note_id, file_path, note_title, title, raw_text, is_done, is_overdue, due_date, due_label, priority, tags_json, recurrence, start_date, revision, updated_at, sync_status, is_deleted)
             VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced', 0)
             ON CONFLICT(local_id) DO UPDATE SET
               server_id = excluded.server_id,
               note_id = excluded.note_id,
               file_path = excluded.file_path,
               note_title = excluded.note_title,
               title = excluded.title,
               raw_text = excluded.raw_text,
               is_done = excluded.is_done,
               is_overdue = excluded.is_overdue,
               due_date = excluded.due_date,
               due_label = excluded.due_label,
               priority = excluded.priority,
               tags_json = excluded.tags_json,
               recurrence = excluded.recurrence,
               start_date = excluded.start_date,
               revision = excluded.revision,
               updated_at = excluded.updated_at,
               sync_status = 'synced',
               is_deleted = 0`,
            [
              `srv-task-${task.id}`,
              task.id,
              task.note_id ?? null,
              task.file_path ?? null,
              task.note_title ?? null,
              safeTitle,
              safeRawText,
              task.is_done ? 1 : 0,
              task.is_overdue ? 1 : 0,
              task.due_date ?? null,
              task.due_label ?? null,
              task.priority ?? null,
              JSON.stringify(task.tags ?? []),
              task.recurrence ?? null,
              task.start_date ?? null,
              task.revision ?? 1,
              updatedAt,
            ]
          );
          continue;
        }

        if (existing.sync_status === "pending" || existing.sync_status === "conflict") {
          continue;
        }

        await tx.runAsync(
          `UPDATE tasks_cache
           SET note_id = ?, file_path = ?, note_title = ?, title = ?, raw_text = ?, is_done = ?, is_overdue = ?, due_date = ?, due_label = ?, priority = ?, tags_json = ?, recurrence = ?, start_date = ?, revision = ?, updated_at = ?, sync_status = 'synced', is_deleted = 0
           WHERE local_id = ?`,
          [
            task.note_id ?? null,
            task.file_path ?? null,
            task.note_title ?? null,
            safeTitle,
            safeRawText,
            task.is_done ? 1 : 0,
            task.is_overdue ? 1 : 0,
            task.due_date ?? null,
            task.due_label ?? null,
            task.priority ?? null,
            JSON.stringify(task.tags ?? []),
            task.recurrence ?? null,
            task.start_date ?? null,
            task.revision ?? 1,
            updatedAt,
            existing.local_id,
          ]
        );
      }

      if (pruneMissing) {
        const keepIds = new Set(tasks.map((t) => t.id));
        const cachedRows = await tx.getAllAsync<{ local_id: string; server_id: number }>(
          `SELECT local_id, server_id FROM tasks_cache
           WHERE sync_status = 'synced' AND server_id IS NOT NULL AND is_deleted = 0`
        );
        for (const row of cachedRows) {
          if (!keepIds.has(row.server_id)) {
            await tx.runAsync(`UPDATE tasks_cache SET is_deleted = 1 WHERE local_id = ?`, [
              row.local_id,
            ]);
          }
        }
      }
    });
  }

  // ── Outbox & Sync State ─────────────────────────────────────────────────────

  async getOutboxOperation(operationId: string): Promise<OutboxOperation | null> {
    const row = await this.db.getFirstAsync<OutboxRow>(
      `SELECT * FROM outbox_operations WHERE operation_id = ?`,
      [operationId]
    );
    return row ? mapOutboxRow(row) : null;
  }

  async listOutboxOperations(): Promise<OutboxOperation[]> {
    const rows = await this.db.getAllAsync<OutboxRow>(
      `SELECT * FROM outbox_operations ORDER BY created_at ASC, rowid ASC`
    );
    return rows.map(mapOutboxRow);
  }

  async countPendingOutbox(): Promise<number> {
    const row = await this.db.getFirstAsync<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM outbox_operations WHERE status IN ('pending', 'in_flight', 'retry_wait')`
    );
    return Number(row?.cnt ?? 0);
  }

  async resolvePayloadServerIds(op: OutboxOperation): Promise<OutboxOperation> {
    const payload = { ...op.payload };
    let baseRevision = op.base_revision;

    if (op.entity_type === "note") {
      const note = await this.getNoteById(op.entity_local_id);
      if (note?.server_id !== null && note?.server_id !== undefined) {
        payload.note_id = note.server_id;
        if (baseRevision === null && (op.operation_type === "UPDATE_NOTE" || op.operation_type === "DELETE_NOTE")) {
          baseRevision = note.revision;
        }
      }
    } else if (op.entity_type === "task") {
      const task = await this.getTaskById(op.entity_local_id);
      if (task?.server_id !== null && task?.server_id !== undefined) {
        payload.task_id = task.server_id;
        if (
          baseRevision === null &&
          (op.operation_type === "UPDATE_TASK" ||
            op.operation_type === "COMPLETE_TASK" ||
            op.operation_type === "DELETE_TASK")
        ) {
          baseRevision = task.revision;
        }
      }
      if (typeof payload.client_note_id === "string" && payload.note_id == null) {
        const linkedNote = await this.getNoteById(payload.client_note_id);
        if (linkedNote?.server_id !== null && linkedNote?.server_id !== undefined) {
          payload.note_id = linkedNote.server_id;
        }
      }
    }

    return {
      ...op,
      payload,
      base_revision: baseRevision,
    };
  }

  async markOperationApplied(op: OutboxOperation, outcome: SyncOperationOutcome): Promise<void> {
    await this.db.withTransactionAsync(async (tx) => {
      await tx.runAsync(`DELETE FROM outbox_operations WHERE operation_id = ?`, [
        op.operation_id,
      ]);

      const remaining = await tx.getFirstAsync<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM outbox_operations WHERE entity_local_id = ? AND status != 'conflict'`,
        [op.entity_local_id]
      );
      const hasMorePending = Number(remaining?.cnt ?? 0) > 0;
      const nextSyncStatus: EntitySyncState = hasMorePending ? "pending" : "synced";

      if (op.entity_type === "note") {
        if (op.operation_type === "DELETE_NOTE") {
          await tx.runAsync(
            `UPDATE notes_cache SET is_deleted = 1, sync_status = ? WHERE local_id = ?`,
            [nextSyncStatus, op.entity_local_id]
          );
        } else if (outcome.entity) {
          const ent = outcome.entity as unknown as NoteDetail;
          const serverId = outcome.entity_id ?? ent.id;
          if (!hasMorePending) {
            await tx.runAsync(
              `UPDATE notes_cache
               SET server_id = ?, file_path = ?, title = ?, note_type = ?, tags_json = ?, excerpt = ?, raw_content = ?, backlinks_json = ?, created_at = ?, updated_at = ?, revision = ?, sync_status = 'synced', is_deleted = 0
               WHERE local_id = ?`,
              [
                serverId,
                ent.file_path,
                ent.title,
                ent.note_type || "page",
                JSON.stringify(ent.tags ?? []),
                ent.excerpt ?? "",
                ent.raw_content ?? "",
                JSON.stringify(ent.backlinks ?? []),
                ent.created_at,
                ent.updated_at,
                ent.revision ?? outcome.revision ?? 1,
                op.entity_local_id,
              ]
            );
          } else if (serverId != null) {
            await tx.runAsync(
              `UPDATE notes_cache SET server_id = ?, revision = ?, sync_status = 'pending' WHERE local_id = ?`,
              [serverId, outcome.revision ?? ent.revision ?? 1, op.entity_local_id]
            );
          }
        }
      } else if (op.entity_type === "task") {
        if (op.operation_type === "DELETE_TASK") {
          await tx.runAsync(
            `UPDATE tasks_cache SET is_deleted = 1, sync_status = ? WHERE local_id = ?`,
            [nextSyncStatus, op.entity_local_id]
          );
        } else if (outcome.entity) {
          const ent = outcome.entity as unknown as TaskItem;
          const serverId = outcome.entity_id ?? ent.id;
          if (!hasMorePending) {
            await tx.runAsync(
              `UPDATE tasks_cache
               SET server_id = ?, note_id = ?, file_path = ?, note_title = ?, title = ?, raw_text = ?, is_done = ?, is_overdue = ?, due_date = ?, due_label = ?, priority = ?, tags_json = ?, recurrence = ?, start_date = ?, revision = ?, updated_at = ?, sync_status = 'synced', is_deleted = 0
               WHERE local_id = ?`,
              [
                serverId,
                ent.note_id,
                ent.file_path,
                ent.note_title,
                ent.title,
                ent.raw_text,
                ent.is_done ? 1 : 0,
                ent.is_overdue ? 1 : 0,
                ent.due_date,
                ent.due_label,
                ent.priority,
                JSON.stringify(ent.tags ?? []),
                ent.recurrence,
                ent.start_date,
                ent.revision ?? outcome.revision ?? 1,
                ent.updated_at || new Date().toISOString(),
                op.entity_local_id,
              ]
            );
          } else if (serverId != null) {
            await tx.runAsync(
              `UPDATE tasks_cache SET server_id = ?, revision = ?, sync_status = 'pending' WHERE local_id = ?`,
              [serverId, outcome.revision ?? ent.revision ?? 1, op.entity_local_id]
            );
          }
        }
      }
    });
  }

  async markOperationRejected(op: OutboxOperation, error: string): Promise<void> {
    await this.db.withTransactionAsync(async (tx) => {
      await tx.runAsync(`DELETE FROM outbox_operations WHERE operation_id = ?`, [
        op.operation_id,
      ]);
      const remaining = await tx.getFirstAsync<{ pending_cnt: number; conflict_cnt: number }>(
        `SELECT
           SUM(CASE WHEN status != 'conflict' THEN 1 ELSE 0 END) AS pending_cnt,
           SUM(CASE WHEN status = 'conflict' THEN 1 ELSE 0 END) AS conflict_cnt
         FROM outbox_operations
         WHERE entity_local_id = ?`,
        [op.entity_local_id]
      );
      const nextSyncStatus: EntitySyncState =
        Number(remaining?.conflict_cnt ?? 0) > 0
          ? "conflict"
          : Number(remaining?.pending_cnt ?? 0) > 0
          ? "pending"
          : "synced";
      const table = op.entity_type === "note" ? "notes_cache" : "tasks_cache";
      await tx.runAsync(
        `UPDATE ${table} SET sync_status = ? WHERE local_id = ?`,
        [nextSyncStatus, op.entity_local_id]
      );
      await this.setSyncMetadata("last_sync_error", error, tx);
    });
  }

  async markOperationRetry(
    operationId: string,
    retryCount: number,
    nextRetryAt: string,
    lastError: string
  ): Promise<void> {
    await this.db.runAsync(
      `UPDATE outbox_operations
       SET retry_count = ?, status = 'retry_wait', next_retry_at = ?, last_error = ?
       WHERE operation_id = ?`,
      [retryCount, nextRetryAt, lastError, operationId]
    );
  }

  async markOperationConflict(op: OutboxOperation, outcome: SyncOperationOutcome): Promise<void> {
    const conflictId = generateUuid();
    const now = new Date().toISOString();

    let localSnapshot: Record<string, unknown> = { ...op.payload };
    if (op.entity_type === "note") {
      const n = await this.getNoteById(op.entity_local_id);
      if (n) localSnapshot = n as unknown as Record<string, unknown>;
    } else {
      const t = await this.getTaskById(op.entity_local_id);
      if (t) localSnapshot = t as unknown as Record<string, unknown>;
    }

    await this.db.withTransactionAsync(async (tx) => {
      await tx.runAsync(
        `UPDATE outbox_operations SET status = 'conflict', last_error = ? WHERE operation_id = ?`,
        [outcome.error || "Revision conflict", op.operation_id]
      );

      const table = op.entity_type === "note" ? "notes_cache" : "tasks_cache";
      await tx.runAsync(
        `UPDATE ${table} SET sync_status = 'conflict' WHERE local_id = ?`,
        [op.entity_local_id]
      );

      await tx.runAsync(
        `INSERT INTO sync_conflicts
         (conflict_id, operation_id, operation_type, entity_type, entity_local_id, entity_server_id, expected_revision, current_revision, local_snapshot_json, server_state_json, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          conflictId,
          op.operation_id,
          op.operation_type,
          op.entity_type,
          op.entity_local_id,
          outcome.entity_id ?? 0,
          outcome.expected_revision ?? op.base_revision ?? null,
          outcome.current_revision ?? null,
          JSON.stringify(localSnapshot),
          JSON.stringify(outcome.server_state ?? {}),
          outcome.error || "Revision conflict",
          now,
        ]
      );
    });
  }

  async listConflicts(): Promise<SyncConflict[]> {
    const rows = await this.db.getAllAsync<ConflictRow>(
      `SELECT * FROM sync_conflicts ORDER BY created_at DESC`
    );
    return rows.map(mapConflictRow);
  }

  async resolveConflictKeepMine(conflictId: string): Promise<OutboxOperation | null> {
    const row = await this.db.getFirstAsync<ConflictRow>(
      `SELECT * FROM sync_conflicts WHERE conflict_id = ?`,
      [conflictId]
    );
    if (!row) return null;
    const conflict = mapConflictRow(row);
    const oldOp = await this.getOutboxOperation(conflict.operation_id);
    const now = new Date().toISOString();
    const newOpId = generateUuid();
    const baseRevision =
      conflict.current_revision ??
      (typeof conflict.server_state.revision === "number" ? conflict.server_state.revision : null);

    let payload: Record<string, unknown> = oldOp?.payload ? { ...oldOp.payload } : {};
    if (conflict.entity_type === "note") {
      const localNote = await this.getNoteById(conflict.entity_local_id);
      if (localNote) {
        payload = {
          client_note_id: localNote.local_id,
          note_id: conflict.entity_server_id || localNote.server_id,
          title: localNote.title,
          content: localNote.raw_content,
        };
      }
    } else {
      const localTask = await this.getTaskById(conflict.entity_local_id);
      if (localTask) {
        payload = {
          client_task_id: localTask.local_id,
          task_id: conflict.entity_server_id || localTask.server_id,
          title: localTask.title,
          is_done: localTask.is_done,
          due_date: localTask.due_date,
          priority: localTask.priority,
          tags: localTask.tags,
          recurrence: localTask.recurrence,
        };
      }
    }

    await this.db.withTransactionAsync(async (tx) => {
      await tx.runAsync(`DELETE FROM sync_conflicts WHERE conflict_id = ?`, [conflictId]);
      await tx.runAsync(`DELETE FROM outbox_operations WHERE operation_id = ?`, [
        conflict.operation_id,
      ]);
      await tx.runAsync(
        `INSERT INTO outbox_operations
         (operation_id, operation_type, entity_type, entity_local_id, payload_json, created_at, retry_count, status, base_revision, next_retry_at, last_error)
         VALUES (?, ?, ?, ?, ?, ?, 0, 'pending', ?, NULL, NULL)`,
        [
          newOpId,
          conflict.operation_type,
          conflict.entity_type,
          conflict.entity_local_id,
          JSON.stringify(payload),
          now,
          baseRevision,
        ]
      );
      const table = conflict.entity_type === "note" ? "notes_cache" : "tasks_cache";
      await tx.runAsync(
        `UPDATE ${table} SET sync_status = 'pending', revision = COALESCE(?, revision) WHERE local_id = ?`,
        [baseRevision, conflict.entity_local_id]
      );
    });

    return this.getOutboxOperation(newOpId);
  }

  async resolveConflictUseServer(conflictId: string): Promise<void> {
    const row = await this.db.getFirstAsync<ConflictRow>(
      `SELECT * FROM sync_conflicts WHERE conflict_id = ?`,
      [conflictId]
    );
    if (!row) return;
    const conflict = mapConflictRow(row);
    const srv = conflict.server_state;

    await this.db.withTransactionAsync(async (tx) => {
      await tx.runAsync(`DELETE FROM sync_conflicts WHERE conflict_id = ?`, [conflictId]);
      await tx.runAsync(`DELETE FROM outbox_operations WHERE operation_id = ?`, [
        conflict.operation_id,
      ]);

      if (conflict.entity_type === "note") {
        const note = srv as unknown as NoteDetail;
        if (note && note.id) {
          await tx.runAsync(
            `UPDATE notes_cache
             SET server_id = ?, file_path = ?, title = ?, note_type = ?, tags_json = ?, excerpt = ?, raw_content = ?, backlinks_json = ?, created_at = ?, updated_at = ?, revision = ?, sync_status = 'synced', is_deleted = 0
             WHERE local_id = ?`,
            [
              note.id,
              note.file_path,
              note.title,
              note.note_type || "page",
              JSON.stringify(note.tags ?? []),
              note.excerpt ?? "",
              note.raw_content ?? "",
              JSON.stringify(note.backlinks ?? []),
              note.created_at,
              note.updated_at,
              note.revision ?? 1,
              conflict.entity_local_id,
            ]
          );
        } else {
          await tx.runAsync(
            `UPDATE notes_cache SET is_deleted = 1, sync_status = 'synced' WHERE local_id = ?`,
            [conflict.entity_local_id]
          );
        }
      } else {
        const task = srv as unknown as TaskItem;
        if (task && task.id) {
          await tx.runAsync(
            `UPDATE tasks_cache
             SET server_id = ?, note_id = ?, file_path = ?, note_title = ?, title = ?, raw_text = ?, is_done = ?, is_overdue = ?, due_date = ?, due_label = ?, priority = ?, tags_json = ?, recurrence = ?, start_date = ?, revision = ?, updated_at = ?, sync_status = 'synced', is_deleted = 0
             WHERE local_id = ?`,
            [
              task.id,
              task.note_id,
              task.file_path,
              task.note_title,
              task.title,
              task.raw_text,
              task.is_done ? 1 : 0,
              task.is_overdue ? 1 : 0,
              task.due_date,
              task.due_label,
              task.priority,
              JSON.stringify(task.tags ?? []),
              task.recurrence,
              task.start_date,
              task.revision ?? 1,
              task.updated_at || new Date().toISOString(),
              conflict.entity_local_id,
            ]
          );
        } else {
          await tx.runAsync(
            `UPDATE tasks_cache SET is_deleted = 1, sync_status = 'synced' WHERE local_id = ?`,
            [conflict.entity_local_id]
          );
        }
      }
    });
  }

  async getSyncMetadata(key: string): Promise<string | null> {
    const row = await this.db.getFirstAsync<{ value: string }>(
      `SELECT value FROM sync_metadata WHERE key = ?`,
      [key]
    );
    return row ? row.value : null;
  }

  async setSyncMetadata(
    key: string,
    value: string,
    db: DatabaseAdapter = this.db
  ): Promise<void> {
    await db.runAsync(
      `INSERT INTO sync_metadata (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [key, value]
    );
  }

  async getAllSyncMetadata(): Promise<Record<string, string>> {
    const rows = await this.db.getAllAsync<{ key: string; value: string }>(
      `SELECT key, value FROM sync_metadata`
    );
    const out: Record<string, string> = {};
    for (const r of rows) {
      out[r.key] = r.value;
    }
    return out;
  }

  async getRecentActivity(limit = 15): Promise<RecentActivityItem[]> {
    return this.db.getAllAsync<RecentActivityItem>(
      `SELECT * FROM recent_activity ORDER BY occurred_at DESC LIMIT ?`,
      [limit]
    );
  }

  async getRecentSearches(): Promise<string[]> {
    const raw = await this.getSyncMetadata("recent_searches_json");
    const parsed = parseJson<string[]>(raw, []);
    return Array.isArray(parsed) ? parsed.filter((s) => typeof s === "string") : [];
  }

  async addRecentSearch(query: string): Promise<string[]> {
    const clean = query.trim();
    if (!clean) return this.getRecentSearches();
    const existing = await this.getRecentSearches();
    const next = [clean, ...existing.filter((item) => item.toLowerCase() !== clean.toLowerCase())].slice(0, 8);
    await this.setSyncMetadata("recent_searches_json", JSON.stringify(next));
    return next;
  }

  async clearRecentSearches(): Promise<void> {
    await this.setSyncMetadata("recent_searches_json", "[]");
  }

  async searchLocal(params: {
    query: string;
    tag?: string | null;
    scope?: "all" | "notes" | "tasks";
    limit?: number;
  }): Promise<{
    notes: Array<{
      note: LocalNote;
      score: number;
      snippet: string;
    }>;
    tasks: LocalTask[];
  }> {
    const needle = params.query.trim().toLowerCase();
    const cleanTag = params.tag?.trim().replace(/^#/, "").toLowerCase() || "";
    const scope = params.scope ?? "all";
    const limit = params.limit ?? 30;

    const noteResults: Array<{ note: LocalNote; score: number; snippet: string }> = [];
    if (scope === "all" || scope === "notes") {
      const allNotes = await this.listNotes({ limit: 5000 });
      for (const n of allNotes) {
        if (cleanTag && !n.tags.some((t) => t.toLowerCase() === cleanTag)) {
          continue;
        }
        if (!needle) {
          noteResults.push({
            note: n,
            score: 0.5,
            snippet: n.excerpt || buildExcerpt(n.raw_content, 160),
          });
          continue;
        }

        const titleLower = n.title.toLowerCase();
        const bodyLower = n.raw_content.toLowerCase();
        const pathLower = n.file_path.toLowerCase();
        const tagMatch = n.tags.some((t) => t.toLowerCase().includes(needle));
        const terms = needle.split(/\s+/).filter(Boolean);
        const allTermsHit = terms.every(
          (term) =>
            titleLower.includes(term) ||
            bodyLower.includes(term) ||
            pathLower.includes(term) ||
            n.tags.some((t) => t.toLowerCase().includes(term))
        );
        if (!allTermsHit) continue;

        let score = 0;
        if (titleLower === needle) score += 1.0;
        else if (titleLower.startsWith(needle)) score += 0.85;
        else if (titleLower.includes(needle)) score += 0.7;
        if (tagMatch) score += 0.35;
        if (bodyLower.includes(needle)) score += 0.45;
        if (pathLower.includes(needle)) score += 0.2;
        score = Math.min(1, Math.max(0.25, score));

        let snippet = n.excerpt;
        const matchIdx = bodyLower.indexOf(terms[0] || needle);
        if (matchIdx >= 0 && n.raw_content) {
          const start = Math.max(0, matchIdx - 48);
          const end = Math.min(n.raw_content.length, matchIdx + 130);
          const slice = n.raw_content.slice(start, end).replace(/\s+/g, " ").trim();
          snippet = `${start > 0 ? "…" : ""}${slice}${end < n.raw_content.length ? "…" : ""}`;
        }

        noteResults.push({ note: n, score, snippet });
      }
      noteResults.sort(
        (a, b) => b.score - a.score || b.note.updated_at.localeCompare(a.note.updated_at)
      );
    }

    let taskResults: LocalTask[] = [];
    if (scope === "all" || scope === "tasks") {
      taskResults = await this.listTasks({
        status: "all",
        tag: cleanTag || null,
        q: needle || null,
      });
    }

    return {
      notes: noteResults.slice(0, limit),
      tasks: taskResults.slice(0, limit),
    };
  }
}
