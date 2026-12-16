from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, Field


class HealthResponse(BaseModel):
    status: str = "ok"
    auth_required: bool = False
    server_time: str
    note_count: int = 0
    active_task_count: int = 0
    completed_task_count: int = 0


class BacklinkItem(BaseModel):
    note_id: int
    title: str
    file_path: str


class NoteSummary(BaseModel):
    id: int
    file_path: str
    title: str
    note_type: str
    tags: list[str] = Field(default_factory=list)
    excerpt: str = ""
    raw_content: str | None = None
    created_at: str
    updated_at: str
    revision: int = 1


class NoteDetail(NoteSummary):
    raw_content: str = ""
    backlinks: list[BacklinkItem] = Field(default_factory=list)


class ApiTokenCreateRequest(BaseModel):
    name: str = "Android Companion"


class ApiTokenSummary(BaseModel):
    id: int
    name: str
    token_prefix: str
    created_at: str
    last_used_at: str | None = None
    revoked_at: str | None = None
    is_active: bool = True


class ApiTokenCreateResponse(ApiTokenSummary):
    token: str
    pairing_uri: str


class NoteCreateRequest(BaseModel):
    title: str = ""
    content: str = ""
    file_path: str | None = None
    note_type: Literal["page", "journal"] = "page"
    operation_id: str | None = None


class NoteUpdateRequest(BaseModel):
    title: str | None = None
    content: str | None = None
    base_revision: int | None = None
    operation_id: str | None = None


class TaskItem(BaseModel):
    id: int
    note_id: int | None = None
    file_path: str | None = None
    note_title: str | None = None
    title: str
    raw_text: str
    is_done: bool = False
    is_overdue: bool = False
    due_date: str | None = None
    due_label: str | None = None
    priority: str | None = None
    tags: list[str] = Field(default_factory=list)
    recurrence: str | None = None
    start_date: str | None = None
    sync_status: str | None = None
    revision: int = 1
    updated_at: str | None = None


class TaskCreateRequest(BaseModel):
    title: str
    due_date: str | None = None
    priority: Literal["high", "medium", "low"] | None = None
    tags: list[str] | None = None
    recurrence: str | None = None
    note_id: int | None = None
    file_path: str | None = None
    operation_id: str | None = None


class TaskUpdateRequest(BaseModel):
    title: str | None = None
    is_done: bool | None = None
    due_date: str | None = None
    priority: Literal["high", "medium", "low"] | None = None
    tags: list[str] | None = None
    recurrence: str | None = None
    base_revision: int | None = None
    operation_id: str | None = None


class TagSummary(BaseModel):
    tag: str
    note_count: int


class SearchResultItem(BaseModel):
    id: int | str | None = None
    note_id: int | None = None
    title: str
    file_path: str
    excerpt: str = ""
    content: str = ""
    score: float = 0.0
    tags: list[str] = Field(default_factory=list)


class SearchResponse(BaseModel):
    query: str
    mode: str
    results: list[SearchResultItem] = Field(default_factory=list)


class AskHistoryTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class AskRequest(BaseModel):
    query: str
    history: list[AskHistoryTurn] = Field(default_factory=list)
    k: int = Field(default=6, ge=1, le=20)


class AskSource(BaseModel):
    note_id: int | None = None
    title: str
    file_path: str
    excerpt: str = ""
    score: float = 0.0


class AskResponse(BaseModel):
    answer: str
    sources: list[AskSource] = Field(default_factory=list)
    tool_calls: list[dict[str, Any]] = Field(default_factory=list)
    mode: str = "ai"


SyncOpType = Literal[
    "CREATE_NOTE",
    "UPDATE_NOTE",
    "DELETE_NOTE",
    "CREATE_TASK",
    "UPDATE_TASK",
    "COMPLETE_TASK",
    "DELETE_TASK",
]


class SyncOperationInput(BaseModel):
    operation_id: str
    operation_type: SyncOpType
    payload: dict[str, Any] = Field(default_factory=dict)
    created_at: str | None = None
    base_revision: int | None = None


class SyncOperationsRequest(BaseModel):
    operations: list[SyncOperationInput] = Field(default_factory=list)


class SyncOperationOutcome(BaseModel):
    operation_id: str
    operation_type: str
    status: Literal["applied", "conflict", "rejected"]
    entity_type: str | None = None
    entity_id: int | None = None
    revision: int | None = None
    expected_revision: int | None = None
    current_revision: int | None = None
    server_state: dict[str, Any] | None = None
    entity: dict[str, Any] | None = None
    error: str | None = None
    duplicate: bool = False


class SyncStatusResponse(BaseModel):
    server_time: str
    note_count: int = 0
    active_task_count: int = 0
    completed_task_count: int = 0
    deleted_note_count: int = 0
    deleted_task_count: int = 0
    max_note_revision: int = 0
    max_task_revision: int = 0
    last_note_updated_at: str | None = None
    last_task_updated_at: str | None = None
    recent_operations: list[dict[str, Any]] = Field(default_factory=list)


class SyncOperationsResponse(BaseModel):
    results: list[SyncOperationOutcome] = Field(default_factory=list)
    server_time: str
    sync_status: SyncStatusResponse
