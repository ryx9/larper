export type NoteType = "page" | "journal";
export type TaskPriority = "high" | "medium" | "low";
export type SearchMode = "hybrid" | "fuzzy" | "keyword" | "semantic" | "tag";
export type EntitySyncState = "synced" | "pending" | "conflict";

export type OutboxOperationType =
  | "CREATE_NOTE"
  | "UPDATE_NOTE"
  | "DELETE_NOTE"
  | "CREATE_TASK"
  | "UPDATE_TASK"
  | "COMPLETE_TASK"
  | "DELETE_TASK";

export type OutboxStatus =
  | "pending"
  | "in_flight"
  | "retry_wait"
  | "conflict"
  | "failed";

export interface BacklinkItem {
  note_id: number;
  title: string;
  file_path: string;
}

export interface NoteSummary {
  id: number;
  file_path: string;
  title: string;
  note_type: NoteType | string;
  tags: string[];
  excerpt: string;
  raw_content?: string | null;
  created_at: string;
  updated_at: string;
  revision: number;
}

export interface ApiTokenSummary {
  id: number;
  name: string;
  token_prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  is_active: boolean;
}

export interface ApiTokenCreateResponse extends ApiTokenSummary {
  token: string;
  pairing_uri: string;
}

export interface NoteDetail extends NoteSummary {
  raw_content: string;
  backlinks: BacklinkItem[];
}

export interface LocalNote {
  local_id: string;
  server_id: number | null;
  file_path: string;
  title: string;
  note_type: NoteType;
  tags: string[];
  excerpt: string;
  raw_content: string;
  backlinks: BacklinkItem[];
  created_at: string;
  updated_at: string;
  last_opened_at: string | null;
  revision: number;
  sync_status: EntitySyncState;
  is_deleted: boolean;
}

export interface TaskItem {
  id: number;
  note_id: number | null;
  file_path: string | null;
  note_title: string | null;
  title: string;
  raw_text: string;
  is_done: boolean;
  is_overdue: boolean;
  due_date: string | null;
  due_label: string | null;
  priority: TaskPriority | null;
  tags: string[];
  recurrence: string | null;
  start_date: string | null;
  sync_status: string | null;
  revision: number;
  updated_at: string | null;
}

export interface LocalTask {
  local_id: string;
  server_id: number | null;
  note_local_id: string | null;
  note_id: number | null;
  file_path: string | null;
  note_title: string | null;
  title: string;
  raw_text: string;
  is_done: boolean;
  is_overdue: boolean;
  due_date: string | null;
  due_label: string | null;
  priority: TaskPriority | null;
  tags: string[];
  recurrence: string | null;
  start_date: string | null;
  revision: number;
  updated_at: string;
  sync_status: EntitySyncState;
  is_deleted: boolean;
}

export interface OutboxOperation {
  operation_id: string;
  operation_type: OutboxOperationType;
  entity_type: "note" | "task";
  entity_local_id: string;
  payload: Record<string, unknown>;
  created_at: string;
  retry_count: number;
  status: OutboxStatus;
  base_revision: number | null;
  next_retry_at: string | null;
  last_error: string | null;
}

export interface SyncConflict {
  conflict_id: string;
  operation_id: string;
  operation_type: OutboxOperationType;
  entity_type: "note" | "task";
  entity_local_id: string;
  entity_server_id: number;
  expected_revision: number | null;
  current_revision: number | null;
  local_snapshot: Record<string, unknown>;
  server_state: Record<string, unknown>;
  error: string;
  created_at: string;
}

export interface RecentActivityItem {
  activity_id: string;
  entity_type: "note" | "task";
  entity_local_id: string;
  title: string;
  action: "viewed" | "edited" | "created" | "completed";
  occurred_at: string;
}

export interface TagSummary {
  tag: string;
  note_count: number;
}

export interface SearchResultItem {
  id: number | string | null;
  note_id: number | null;
  title: string;
  file_path: string;
  excerpt: string;
  content: string;
  score: number;
  tags: string[];
}

export interface SearchResponse {
  query: string;
  mode: string;
  results: SearchResultItem[];
}

export interface AskHistoryTurn {
  role: "user" | "assistant";
  content: string;
}

export interface AskSource {
  note_id: number | null;
  title: string;
  file_path: string;
  excerpt: string;
  score: number;
}

export interface AskResponse {
  answer: string;
  sources: AskSource[];
  tool_calls: Record<string, unknown>[];
  mode: string;
}

export interface HealthResponse {
  status: string;
  auth_required: boolean;
  server_time: string;
  note_count: number;
  active_task_count: number;
  completed_task_count: number;
}

export interface SyncOperationOutcome {
  operation_id: string;
  operation_type: OutboxOperationType;
  status: "applied" | "conflict" | "rejected";
  entity_type?: "note" | "task" | null;
  entity_id?: number | null;
  revision?: number | null;
  expected_revision?: number | null;
  current_revision?: number | null;
  server_state?: Record<string, unknown> | null;
  entity?: Record<string, unknown> | null;
  error?: string | null;
  duplicate?: boolean;
}

export interface SyncStatusResponse {
  server_time: string;
  note_count: number;
  active_task_count: number;
  completed_task_count: number;
  deleted_note_count?: number;
  deleted_task_count?: number;
  max_note_revision: number;
  max_task_revision: number;
  last_note_updated_at: string | null;
  last_task_updated_at?: string | null;
  recent_operations: Record<string, unknown>[];
}

export interface SyncOperationsResponse {
  results: SyncOperationOutcome[];
  server_time: string;
  sync_status: SyncStatusResponse;
}
