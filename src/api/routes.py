from __future__ import annotations

from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import JSONResponse

from config import settings
from src.api.auth import require_api_auth
from src.api.schemas import (
    ApiTokenCreateRequest,
    ApiTokenCreateResponse,
    ApiTokenSummary,
    AskRequest,
    AskResponse,
    HealthResponse,
    NoteCreateRequest,
    NoteDetail,
    NoteSummary,
    NoteUpdateRequest,
    SearchResponse,
    SyncOperationsRequest,
    SyncOperationsResponse,
    SyncStatusResponse,
    TagSummary,
    TaskCreateRequest,
    TaskItem,
    TaskUpdateRequest,
)
from src.services import auth_service, notes_service, search_service, sync_service, tasks_service
from src.services.exceptions import NotFoundError, RevisionConflictError, ValidationError

router = APIRouter(prefix="/api")


def _handle_service_error(exc: Exception) -> JSONResponse | None:
    if isinstance(exc, RevisionConflictError):
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={
                "detail": str(exc),
                "entity_type": exc.entity_type,
                "entity_id": exc.entity_id,
                "expected_revision": exc.expected_revision,
                "current_revision": exc.current_revision,
                "server_state": exc.server_state,
            },
        )
    if isinstance(exc, NotFoundError):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    if isinstance(exc, ValidationError):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        )
    return None


@router.get("/health", response_model=HealthResponse)
async def health() -> HealthResponse:
    summary = await sync_service.get_sync_status()
    token_set = await auth_service.has_any_active_token()
    return HealthResponse(
        status="ok",
        auth_required=token_set,
        server_time=datetime.now(timezone.utc).isoformat(),
        note_count=summary["note_count"],
        active_task_count=summary["active_task_count"],
        completed_task_count=summary["completed_task_count"],
    )


# ── Paired Device Tokens ──────────────────────────────────────────────────────


@router.get(
    "/tokens",
    response_model=list[ApiTokenSummary],
    dependencies=[Depends(require_api_auth)],
)
async def list_tokens(
    include_revoked: bool = Query(default=False),
) -> list[dict]:
    return await auth_service.list_api_tokens(include_revoked=include_revoked)


@router.post(
    "/tokens",
    response_model=ApiTokenCreateResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_api_auth)],
)
async def create_token(body: ApiTokenCreateRequest) -> dict:
    created = await auth_service.create_api_token(body.name)
    serve_url = auth_service.detect_tailscale_serve_url(
        api_port=int(getattr(settings, "API_PORT", 8765) or 8765)
    )
    created["pairing_uri"] = auth_service.build_pairing_uri(serve_url, created["token"])
    return created


@router.delete(
    "/tokens/{token_id}",
    dependencies=[Depends(require_api_auth)],
)
async def revoke_token(token_id: int) -> dict:
    ok = await auth_service.revoke_api_token(token_id)
    if not ok:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Token not found")
    return {"revoked": True, "id": token_id}


# ── Notes ─────────────────────────────────────────────────────────────────────


@router.get(
    "/notes",
    response_model=list[NoteSummary],
    dependencies=[Depends(require_api_auth)],
)
async def list_notes(
    tag: str | None = Query(default=None),
    note_type: str | None = Query(default=None),
    q: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
    include_content: bool = Query(default=False),
) -> list[dict]:
    if offset == 0:
        await notes_service.ensure_workspace_synced_recently(max_age_seconds=5.0)
    return await notes_service.list_notes(
        tag=tag,
        note_type=note_type,
        q=q,
        limit=limit,
        offset=offset,
        include_content=include_content,
    )


@router.get(
    "/notes/by-path",
    response_model=NoteDetail,
    dependencies=[Depends(require_api_auth)],
)
async def get_note_by_path(path: str = Query(...)) -> dict:
    note = await notes_service.get_note_by_path(path)
    if not note:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Note not found")
    return note


@router.post(
    "/notes",
    response_model=NoteDetail,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_api_auth)],
)
async def create_note(body: NoteCreateRequest):
    if body.operation_id:
        res = await sync_service.process_sync_operations(
            [
                {
                    "operation_id": body.operation_id,
                    "operation_type": "CREATE_NOTE",
                    "payload": body.model_dump(exclude={"operation_id"}),
                }
            ]
        )
        outcome = res["results"][0]
        if outcome["status"] == "rejected":
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=outcome.get("error", "Operation rejected"),
            )
        return outcome["entity"]

    try:
        return await notes_service.create_note(
            title=body.title,
            content=body.content,
            file_path=body.file_path,
            note_type=body.note_type,
        )
    except Exception as exc:
        resp = _handle_service_error(exc)
        if resp is not None:
            return resp
        raise


@router.get(
    "/notes/{note_id}",
    response_model=NoteDetail,
    dependencies=[Depends(require_api_auth)],
)
async def get_note(note_id: int) -> dict:
    note = await notes_service.get_note(note_id)
    if not note:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Note not found")
    return note


@router.patch(
    "/notes/{note_id}",
    response_model=NoteDetail,
    dependencies=[Depends(require_api_auth)],
)
async def update_note(note_id: int, body: NoteUpdateRequest):
    if body.operation_id:
        res = await sync_service.process_sync_operations(
            [
                {
                    "operation_id": body.operation_id,
                    "operation_type": "UPDATE_NOTE",
                    "base_revision": body.base_revision,
                    "payload": {
                        "note_id": note_id,
                        **body.model_dump(
                            exclude={"operation_id", "base_revision"},
                            exclude_unset=True,
                        ),
                    },
                }
            ]
        )
        outcome = res["results"][0]
        if outcome["status"] == "conflict":
            return JSONResponse(status_code=status.HTTP_409_CONFLICT, content=outcome)
        if outcome["status"] == "rejected":
            code = (
                status.HTTP_404_NOT_FOUND
                if "not found" in (outcome.get("error") or "").lower()
                else status.HTTP_422_UNPROCESSABLE_ENTITY
            )
            raise HTTPException(status_code=code, detail=outcome.get("error"))
        return outcome["entity"]

    try:
        return await notes_service.update_note(
            note_id,
            title=body.title,
            content=body.content,
            base_revision=body.base_revision,
        )
    except Exception as exc:
        resp = _handle_service_error(exc)
        if resp is not None:
            return resp
        raise


@router.delete(
    "/notes/{note_id}",
    dependencies=[Depends(require_api_auth)],
)
async def delete_note(
    note_id: int,
    base_revision: int | None = Query(default=None),
    operation_id: str | None = Query(default=None),
):
    if operation_id:
        res = await sync_service.process_sync_operations(
            [
                {
                    "operation_id": operation_id,
                    "operation_type": "DELETE_NOTE",
                    "base_revision": base_revision,
                    "payload": {"note_id": note_id},
                }
            ]
        )
        outcome = res["results"][0]
        if outcome["status"] == "conflict":
            return JSONResponse(status_code=status.HTTP_409_CONFLICT, content=outcome)
        if outcome["status"] == "rejected":
            code = (
                status.HTTP_404_NOT_FOUND
                if "not found" in (outcome.get("error") or "").lower()
                else status.HTTP_422_UNPROCESSABLE_ENTITY
            )
            raise HTTPException(status_code=code, detail=outcome.get("error"))
        return outcome["entity"]

    try:
        return await notes_service.delete_note_by_id(note_id, base_revision=base_revision)
    except Exception as exc:
        resp = _handle_service_error(exc)
        if resp is not None:
            return resp
        raise


# ── Tags ──────────────────────────────────────────────────────────────────────


@router.get(
    "/tags",
    response_model=list[TagSummary],
    dependencies=[Depends(require_api_auth)],
)
async def list_tags() -> list[dict]:
    return await notes_service.list_tags()


# ── Tasks ─────────────────────────────────────────────────────────────────────


@router.get(
    "/tasks",
    response_model=list[TaskItem],
    dependencies=[Depends(require_api_auth)],
)
async def list_tasks(
    status_filter: str = Query(default="all", alias="status"),
    priority: str | None = Query(default=None),
    tag: str | None = Query(default=None),
    due_before: str | None = Query(default=None),
    due_after: str | None = Query(default=None),
    overdue: bool = Query(default=False),
    q: str | None = Query(default=None),
    limit: int = Query(default=300, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
) -> list[dict]:
    if offset == 0:
        await notes_service.ensure_workspace_synced_recently(max_age_seconds=5.0)
    return await tasks_service.list_tasks(
        status=status_filter,
        priority=priority,
        tag=tag,
        due_before=due_before,
        due_after=due_after,
        overdue_only=overdue,
        q=q,
        limit=limit,
        offset=offset,
    )


@router.post(
    "/tasks",
    response_model=TaskItem,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_api_auth)],
)
async def create_task(body: TaskCreateRequest):
    if body.operation_id:
        res = await sync_service.process_sync_operations(
            [
                {
                    "operation_id": body.operation_id,
                    "operation_type": "CREATE_TASK",
                    "payload": body.model_dump(exclude={"operation_id"}),
                }
            ]
        )
        outcome = res["results"][0]
        if outcome["status"] == "rejected":
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=outcome.get("error", "Operation rejected"),
            )
        return outcome["entity"]

    try:
        return await tasks_service.create_task(
            title=body.title,
            due_date=body.due_date,
            priority=body.priority,
            tags=body.tags,
            recurrence=body.recurrence,
            note_id=body.note_id,
            file_path=body.file_path,
        )
    except Exception as exc:
        resp = _handle_service_error(exc)
        if resp is not None:
            return resp
        raise


@router.get(
    "/tasks/{task_id}",
    response_model=TaskItem,
    dependencies=[Depends(require_api_auth)],
)
async def get_task(task_id: int) -> dict:
    task = await tasks_service.get_task(task_id)
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    return task


@router.patch(
    "/tasks/{task_id}",
    response_model=TaskItem,
    dependencies=[Depends(require_api_auth)],
)
async def update_task(task_id: int, body: TaskUpdateRequest):
    updates = body.model_dump(
        exclude={"operation_id", "base_revision"},
        exclude_unset=True,
    )
    if body.operation_id:
        op_type = (
            "COMPLETE_TASK"
            if list(updates.keys()) == ["is_done"]
            else "UPDATE_TASK"
        )
        res = await sync_service.process_sync_operations(
            [
                {
                    "operation_id": body.operation_id,
                    "operation_type": op_type,
                    "base_revision": body.base_revision,
                    "payload": {"task_id": task_id, **updates},
                }
            ]
        )
        outcome = res["results"][0]
        if outcome["status"] == "conflict":
            return JSONResponse(status_code=status.HTTP_409_CONFLICT, content=outcome)
        if outcome["status"] == "rejected":
            code = (
                status.HTTP_404_NOT_FOUND
                if "not found" in (outcome.get("error") or "").lower()
                else status.HTTP_422_UNPROCESSABLE_ENTITY
            )
            raise HTTPException(status_code=code, detail=outcome.get("error"))
        return outcome["entity"]

    try:
        return await tasks_service.update_task(
            task_id,
            base_revision=body.base_revision,
            **updates,
        )
    except Exception as exc:
        resp = _handle_service_error(exc)
        if resp is not None:
            return resp
        raise


@router.delete(
    "/tasks/{task_id}",
    dependencies=[Depends(require_api_auth)],
)
async def delete_task(
    task_id: int,
    base_revision: int | None = Query(default=None),
    operation_id: str | None = Query(default=None),
):
    if operation_id:
        res = await sync_service.process_sync_operations(
            [
                {
                    "operation_id": operation_id,
                    "operation_type": "DELETE_TASK",
                    "base_revision": base_revision,
                    "payload": {"task_id": task_id},
                }
            ]
        )
        outcome = res["results"][0]
        if outcome["status"] == "conflict":
            return JSONResponse(status_code=status.HTTP_409_CONFLICT, content=outcome)
        if outcome["status"] == "rejected":
            code = (
                status.HTTP_404_NOT_FOUND
                if "not found" in (outcome.get("error") or "").lower()
                else status.HTTP_422_UNPROCESSABLE_ENTITY
            )
            raise HTTPException(status_code=code, detail=outcome.get("error"))
        return outcome["entity"]

    try:
        return await tasks_service.delete_task(task_id, base_revision=base_revision)
    except Exception as exc:
        resp = _handle_service_error(exc)
        if resp is not None:
            return resp
        raise


# ── Search & RAG ──────────────────────────────────────────────────────────────


@router.get(
    "/search",
    response_model=SearchResponse,
    dependencies=[Depends(require_api_auth)],
)
async def search(
    q: str = Query(default=""),
    mode: str = Query(default="hybrid"),
    tag: str | None = Query(default=None),
    k: int = Query(default=12, ge=1, le=50),
) -> SearchResponse:
    results = await search_service.search(q, mode=mode, tag=tag, k=k)
    return SearchResponse(query=q, mode=mode, results=results)


@router.post(
    "/ask",
    response_model=AskResponse,
    dependencies=[Depends(require_api_auth)],
)
async def ask(body: AskRequest) -> dict:
    history = [turn.model_dump() for turn in body.history]
    return await search_service.ask_knowledge_base(
        body.query, history=history, k=body.k
    )


# ── Outbox Synchronization ────────────────────────────────────────────────────


@router.post(
    "/sync/operations",
    response_model=SyncOperationsResponse,
    dependencies=[Depends(require_api_auth)],
)
async def sync_operations(body: SyncOperationsRequest) -> dict:
    ops = [op.model_dump() for op in body.operations]
    return await sync_service.process_sync_operations(ops)


@router.get(
    "/sync/status",
    response_model=SyncStatusResponse,
    dependencies=[Depends(require_api_auth)],
)
async def sync_status() -> dict:
    return await sync_service.get_sync_status()
