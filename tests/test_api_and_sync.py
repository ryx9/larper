from __future__ import annotations

import uuid
from fastapi.testclient import TestClient
import pytest

from config import settings
from src.api.app import create_app
from src.ingestion.db.schema import init_db
from src.services import notes_service


@pytest.fixture
def api_client(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "ACTIVE_FOLDER", str(tmp_path))
    monkeypatch.setattr(settings, "DB_PATH", "notes.db")
    monkeypatch.setattr(settings, "VECTOR_DB_PATH", str(tmp_path / "faiss_index.bin"))
    monkeypatch.setattr(settings, "LARPER_API_TOKEN", "")
    monkeypatch.setenv("GEMINI_API_KEY", "")
    monkeypatch.setenv("OPENROUTER_API_KEY", "")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "")
    monkeypatch.setenv("API_KEY", "")
    monkeypatch.setattr(settings, "GEMINI_API_KEY", "")
    monkeypatch.setattr(settings, "OPENROUTER_API_KEY", "")
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", "")
    monkeypatch.setattr(settings, "API_KEY", "")
    monkeypatch.setattr(notes_service, "_schedule_note_embeddings", lambda *a, **kw: None)
    monkeypatch.setattr(notes_service, "_purge_embeddings", lambda *a, **kw: None)

    app = create_app(enable_workers=False)
    with TestClient(app) as client:
        yield client


def test_health_and_bearer_auth(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "ACTIVE_FOLDER", str(tmp_path))
    monkeypatch.setattr(settings, "DB_PATH", "notes.db")
    monkeypatch.setattr(settings, "LARPER_API_TOKEN", "secret-tailscale-token")
    monkeypatch.setattr(notes_service, "_schedule_note_embeddings", lambda *a, **kw: None)

    app = create_app(enable_workers=False)
    with TestClient(app) as client:
        # Health remains accessible and reports auth_required=True
        health = client.get("/api/health")
        assert health.status_code == 200
        assert health.json()["auth_required"] is True

        # Protected endpoints reject missing/wrong token
        assert client.get("/api/notes").status_code == 401
        assert (
            client.get("/api/notes", headers={"Authorization": "Bearer wrong"}).status_code
            == 401
        )
        assert (
            client.get(
                "/api/notes",
                headers={"Authorization": "Bearer secret-tailscale-token"},
            ).status_code
            == 200
        )


def test_notes_crud_and_revision_conflict(api_client, tmp_path):
    # Create note
    created = api_client.post(
        "/api/notes",
        json={
            "title": "Architecture Plan",
            "content": "Initial draft #mobile #architecture",
            "note_type": "page",
        },
    )
    assert created.status_code == 201
    note = created.json()
    note_id = note["id"]
    assert note["revision"] == 1
    assert note["file_path"] == "pages/Architecture-Plan.md"
    assert "mobile" in note["tags"]
    assert (tmp_path / "pages" / "Architecture-Plan.md").is_file()

    # Read by ID and by path
    fetched = api_client.get(f"/api/notes/{note_id}")
    assert fetched.status_code == 200
    assert "Initial draft" in fetched.json()["raw_content"]

    by_path = api_client.get("/api/notes/by-path", params={"path": note["file_path"]})
    assert by_path.status_code == 200
    assert by_path.json()["id"] == note_id

    # Update with matching base_revision -> bumps revision to 2
    updated = api_client.patch(
        f"/api/notes/{note_id}",
        json={
            "content": "# Architecture Plan\n\nUpdated content #mobile",
            "base_revision": 1,
        },
    )
    assert updated.status_code == 200
    assert updated.json()["revision"] == 2

    # Stale base_revision=1 triggers explicit 409 conflict with server_state
    conflict = api_client.patch(
        f"/api/notes/{note_id}",
        json={
            "content": "# Architecture Plan\n\nConflicting edit",
            "base_revision": 1,
        },
    )
    assert conflict.status_code == 409
    body = conflict.json()
    assert body["current_revision"] == 2
    assert body["server_state"]["id"] == note_id

    # Delete with valid revision removes file and hides note
    deleted = api_client.delete(f"/api/notes/{note_id}", params={"base_revision": 2})
    assert deleted.status_code == 200
    assert api_client.get(f"/api/notes/{note_id}").status_code == 404
    assert not (tmp_path / "pages" / "Architecture-Plan.md").exists()


def test_tasks_crud_filters_and_markdown_sync(api_client, tmp_path):
    # Create overdue high priority task & future low priority task
    r1 = api_client.post(
        "/api/tasks",
        json={
            "title": "Submit expense report",
            "due_date": "2020-01-15",
            "priority": "high",
            "tags": ["finance"],
        },
    )
    assert r1.status_code == 201
    t1 = r1.json()
    assert t1["is_overdue"] is True
    assert t1["priority"] == "high"
    assert "finance" in t1["tags"]

    r2 = api_client.post(
        "/api/tasks",
        json={
            "title": "Read Tailscale docs",
            "due_date": "2099-12-31",
            "priority": "low",
            "tags": ["networking"],
        },
    )
    assert r2.status_code == 201
    t2 = r2.json()

    # Overdue filter
    overdue = api_client.get("/api/tasks", params={"overdue": True}).json()
    assert [t["id"] for t in overdue] == [t1["id"]]

    # Priority filter
    high_only = api_client.get("/api/tasks", params={"priority": "high"}).json()
    assert [t["id"] for t in high_only] == [t1["id"]]

    # Complete task 1 and verify markdown checkbox updated
    done_resp = api_client.patch(
        f"/api/tasks/{t1['id']}",
        json={"is_done": True, "base_revision": t1["revision"]},
    )
    assert done_resp.status_code == 200
    assert done_resp.json()["is_done"] is True
    assert done_resp.json()["revision"] == t1["revision"] + 1

    note_file = tmp_path / t1["file_path"]
    assert "- [x] Submit expense report" in note_file.read_text(encoding="utf-8")

    # Active vs completed filter
    active = api_client.get("/api/tasks", params={"status": "active"}).json()
    completed = api_client.get("/api/tasks", params={"status": "completed"}).json()
    assert [t["id"] for t in active] == [t2["id"]]
    assert [t["id"] for t in completed] == [t1["id"]]

    # Reopen and delete task 2
    reopen = api_client.patch(
        f"/api/tasks/{t1['id']}",
        json={"is_done": False, "base_revision": done_resp.json()["revision"]},
    )
    assert reopen.status_code == 200
    assert reopen.json()["is_done"] is False

    del_resp = api_client.delete(
        f"/api/tasks/{t2['id']}", params={"base_revision": t2["revision"]}
    )
    assert del_resp.status_code == 200
    assert "Read Tailscale docs" not in note_file.read_text(encoding="utf-8")


def test_sync_operations_idempotency_ordering_and_conflicts(api_client):
    op_create_note = str(uuid.uuid4())
    op_create_task = str(uuid.uuid4())
    op_complete_task = str(uuid.uuid4())

    batch_payload = {
        "operations": [
            {
                "operation_id": op_create_note,
                "operation_type": "CREATE_NOTE",
                "payload": {
                    "client_id": "local-note-1",
                    "title": "Trip Packing",
                    "content": "Passport and charger #travel",
                    "note_type": "page",
                },
            },
            {
                "operation_id": op_create_task,
                "operation_type": "CREATE_TASK",
                "payload": {
                    "client_id": "local-task-1",
                    "client_note_id": "local-note-1",
                    "title": "Pack USB-C cable",
                    "priority": "medium",
                    "tags": ["travel"],
                },
            },
            {
                "operation_id": op_complete_task,
                "operation_type": "COMPLETE_TASK",
                "payload": {
                    "client_task_id": "local-task-1",
                    "is_done": True,
                },
            },
        ]
    }

    first = api_client.post("/api/sync/operations", json=batch_payload)
    assert first.status_code == 200
    res1 = first.json()["results"]
    assert [r["status"] for r in res1] == ["applied", "applied", "applied"]
    created_note_id = res1[0]["entity_id"]
    created_task_id = res1[1]["entity_id"]
    assert res1[2]["entity"]["is_done"] is True

    # Replay the exact same operations (simulating dropped HTTP response & retry)
    replay = api_client.post("/api/sync/operations", json=batch_payload)
    assert replay.status_code == 200
    res2 = replay.json()["results"]
    assert all(r["duplicate"] is True for r in res2)
    assert res2[0]["entity_id"] == created_note_id
    assert res2[1]["entity_id"] == created_task_id

    # Verify zero duplicates in DB
    notes = api_client.get("/api/notes").json()
    tasks = api_client.get("/api/tasks").json()
    assert len(notes) == 1
    assert len(tasks) == 1

    # Conflicting update with stale base_revision=1 (task is currently at revision=2)
    op_conflict = str(uuid.uuid4())
    conflict_batch = api_client.post(
        "/api/sync/operations",
        json={
            "operations": [
                {
                    "operation_id": op_conflict,
                    "operation_type": "UPDATE_TASK",
                    "base_revision": 1,
                    "payload": {
                        "task_id": created_task_id,
                        "title": "Stale mobile title",
                    },
                }
            ]
        },
    )
    assert conflict_batch.status_code == 200
    outcome = conflict_batch.json()["results"][0]
    assert outcome["status"] == "conflict"
    assert outcome["current_revision"] == 2
    assert outcome["server_state"]["title"] == "Pack USB-C cable"

    # Sync status endpoint reflects state
    status_resp = api_client.get("/api/sync/status")
    assert status_resp.status_code == 200
    assert status_resp.json()["note_count"] == 1
    assert status_resp.json()["completed_task_count"] == 1


def test_search_and_ask_endpoints(api_client):
    api_client.post(
        "/api/notes",
        json={
            "title": "Tailscale Networking",
            "content": "Tailscale Serve provides private HTTPS without Tailscale Funnel. #infra",
            "note_type": "page",
        },
    )

    fuzzy = api_client.get("/api/search", params={"q": "Tailscale", "mode": "fuzzy"})
    assert fuzzy.status_code == 200
    results = fuzzy.json()["results"]
    assert len(results) >= 1
    assert results[0]["note_id"] is not None
    assert "Tailscale" in results[0]["content"]

    by_tag = api_client.get("/api/search", params={"q": "", "mode": "tag", "tag": "infra"})
    assert by_tag.status_code == 200
    assert len(by_tag.json()["results"]) >= 1

    ask = api_client.post("/api/ask", json={"query": "What does Tailscale Serve do?"})
    assert ask.status_code == 200
    ask_data = ask.json()
    assert ask_data["mode"] == "local_retrieval"
    assert ask_data["answer"]


def test_notes_include_content_for_offline_sync(api_client):
    api_client.post(
        "/api/notes",
        json={
            "title": "Offline Sync Body",
            "content": "Full body paragraph for mobile offline search #offline",
            "note_type": "page",
        },
    )
    summary_only = api_client.get("/api/notes").json()
    assert summary_only[0]["raw_content"] is None

    with_content = api_client.get("/api/notes", params={"include_content": True}).json()
    assert "Full body paragraph for mobile offline search" in with_content[0]["raw_content"]


def test_device_token_lifecycle_and_qr_pairing(api_client):
    import asyncio
    from src.services import auth_service

    created = asyncio.run(auth_service.create_api_token("Pixel 9"))
    raw_token = created["token"]
    assert raw_token.startswith("larp_")

    # Health stays reachable but advertises auth_required=True
    health = api_client.get("/api/health").json()
    assert health["auth_required"] is True

    # Missing/wrong token is rejected
    assert api_client.get("/api/notes").status_code == 401
    assert (
        api_client.get("/api/notes", headers={"Authorization": "Bearer wrong"}).status_code
        == 401
    )

    headers = {"Authorization": f"Bearer {raw_token}"}
    assert api_client.get("/api/notes", headers=headers).status_code == 200

    # Mint second device token via API
    second = api_client.post(
        "/api/tokens", json={"name": "Redmi A3"}, headers=headers
    )
    assert second.status_code == 201
    second_data = second.json()
    assert second_data["pairing_uri"].startswith("larper://pair?")
    assert second_data["token"].startswith("larp_")

    qr_ascii = auth_service.render_terminal_qr(second_data["pairing_uri"])
    assert "█" in qr_ascii

    tokens_list = api_client.get("/api/tokens", headers=headers).json()
    assert len(tokens_list) == 2
    assert all("token" not in t and "token_hash" not in t for t in tokens_list)

    # Revoke first token and verify immediate rejection
    rev = api_client.delete(f"/api/tokens/{created['id']}", headers=headers)
    assert rev.status_code == 200
    assert api_client.get("/api/notes", headers=headers).status_code == 401

    # Second token still works
    second_headers = {"Authorization": f"Bearer {second_data['token']}"}
    assert api_client.get("/api/notes", headers=second_headers).status_code == 200

    # Active-only default hides revoked tokens so mobile settings cannot try to revoke them again
    active_tokens = api_client.get("/api/tokens", headers=second_headers).json()
    assert [t["id"] for t in active_tokens] == [second_data["id"]]
    all_tokens = api_client.get(
        "/api/tokens?include_revoked=true", headers=second_headers
    ).json()
    assert len(all_tokens) == 2


def test_workspace_reconciliation_pagination_and_sync_status(api_client, tmp_path):
    import asyncio
    import os
    import time

    pages_dir = tmp_path / "pages"
    journals_dir = tmp_path / "journals"
    pages_dir.mkdir(exist_ok=True)
    journals_dir.mkdir(exist_ok=True)

    # Repo docs / README outside pages/ and journals/ must NOT be indexed as notes,
    # and any legacy DB row pointing to them should be soft-deleted automatically.
    readme_file = tmp_path / "README.md"
    readme_file.write_text("# Project README\nNot a user note", encoding="utf-8")
    (tmp_path / "docs").mkdir(exist_ok=True)
    (tmp_path / "docs" / "GUIDE.md").write_text("# Guide\nIgnore me", encoding="utf-8")
    asyncio.run(notes_service.parse_and_persist_note(readme_file, event_type="created", schedule_embeddings=False))

    # External notes created directly on laptop disk
    disk_note = pages_dir / "Laptop-Note.md"
    disk_note.write_text("# Laptop Note\n\n- [ ] Task from disk\n", encoding="utf-8")
    journal_note = journals_dir / "2026_12_16.md"
    journal_note.write_text("# Daily Log\n\n- [x] Done item\n", encoding="utf-8")

    # Reset scan throttle & run reconciliation via /api/notes
    notes_service._workspace_scan_times.clear()
    fetched = api_client.get("/api/notes", params={"include_content": True}).json()
    titles = {n["title"] for n in fetched}
    assert "Laptop Note" in titles
    assert "Daily Log" in titles
    assert "Project README" not in titles
    assert "Guide" not in titles
    assert len(fetched) == 2

    # Pagination on /api/notes and /api/tasks with offset & limit
    page1 = api_client.get("/api/notes", params={"limit": 1, "offset": 0}).json()
    page2 = api_client.get("/api/notes", params={"limit": 1, "offset": 1}).json()
    assert len(page1) == 1
    assert len(page2) == 1
    assert page1[0]["id"] != page2[0]["id"]

    t_page1 = api_client.get("/api/tasks", params={"status": "all", "limit": 1, "offset": 0}).json()
    t_page2 = api_client.get("/api/tasks", params={"status": "all", "limit": 1, "offset": 1}).json()
    assert len(t_page1) == 1
    assert len(t_page2) == 1
    assert t_page1[0]["id"] != t_page2[0]["id"]

    # Edit disk_note externally with newer mtime -> picked up cleanly
    disk_note.write_text("# Laptop Note\n\nUpdated paragraph on laptop\n", encoding="utf-8")
    future = time.time() + 10
    os.utime(disk_note, (future, future))
    notes_service._workspace_scan_times.clear()
    status_after_edit = api_client.get("/api/sync/status").json()
    assert status_after_edit["note_count"] == 2
    assert status_after_edit["deleted_note_count"] == 1
    assert status_after_edit["last_task_updated_at"] is not None

    refreshed = api_client.get("/api/notes", params={"include_content": True}).json()
    edited = next(n for n in refreshed if n["title"] == "Laptop Note")
    assert "Updated paragraph on laptop" in edited["raw_content"]

    # Delete disk_note from disk -> soft-deleted on server and reflected in sync/status
    disk_note.unlink()
    notes_service._workspace_scan_times.clear()
    status_after_del = api_client.get("/api/sync/status").json()
    assert status_after_del["note_count"] == 1
    assert status_after_del["deleted_note_count"] == 2

    # Direct sync_workspace_files also re-indexes cleanly if file returns
    disk_note.write_text("# Laptop Note\n\nRestored note\n", encoding="utf-8")
    changed = asyncio.run(notes_service.sync_workspace_files(schedule_embeddings=False))
    assert changed >= 1
    assert api_client.get("/api/sync/status").json()["note_count"] == 2


def test_concurrent_create_note_and_parser_race_free(api_client, tmp_path):
    """Simulates mobile CREATE_NOTE racing with watchdog/parser_worker on the same file."""
    import asyncio
    from src.ingestion.db.connection import get_connection
    from src.ingestion.db.notes import upsert_note

    target = tmp_path / "pages" / "Race-Note.md"
    target.parent.mkdir(parents=True, exist_ok=True)
    body = "# Race Note\n\nConcurrent persistence test\n"
    target.write_text(body, encoding="utf-8")

    async def run_race():
        # Fire multiple concurrent parse_and_persist_note + direct atomic upsert_note calls
        results = await asyncio.gather(
            notes_service.parse_and_persist_note(
                target, body, event_type="created", schedule_embeddings=False
            ),
            notes_service.parse_and_persist_note(
                target, body, event_type="modified", schedule_embeddings=False
            ),
            upsert_note(str(target), "Race Note", "page", body, "modified"),
        )
        async with get_connection() as conn:
            cursor = await conn.execute(
                "SELECT id, title, deleted_at FROM notes WHERE file_path = ?",
                (str(target.resolve()),),
            )
            rows = await cursor.fetchall()
        return results, rows

    results, rows = asyncio.run(run_race())
    assert results[0] is not None
    assert results[1] is not None
    assert results[2] > 0
    assert len(rows) == 1
    assert rows[0]["deleted_at"] is None


def test_main_embedded_api_skips_cleanly_when_port_busy():
    """main._start_api_server returns cleanly if another api_server already holds the port."""
    import asyncio
    import socket
    from main import _start_api_server

    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(1)
    port = sock.getsockname()[1]
    try:
        # Should return cleanly without raising SystemExit or OSError
        asyncio.run(_start_api_server("127.0.0.1", port))
    finally:
        sock.close()


def test_upsert_note_skips_revision_bump_on_identical_content(api_client, tmp_path):
    import asyncio
    from src.ingestion.db.connection import get_connection
    from src.ingestion.db.notes import upsert_note

    target = tmp_path / "pages" / "Stable-Note.md"
    target.parent.mkdir(parents=True, exist_ok=True)
    body = "# Stable Note\n\nSame body\n"
    target.write_text(body, encoding="utf-8")

    async def run():
        note_id_1 = await upsert_note(str(target), "Stable Note", "page", body, "created")
        note_id_2 = await upsert_note(str(target), "Stable Note", "page", body, "modified")
        assert note_id_1 == note_id_2
        async with get_connection() as conn:
            cursor = await conn.execute("SELECT revision FROM notes WHERE id = ?", (note_id_1,))
            row = await cursor.fetchone()
        return row["revision"]

    assert asyncio.run(run()) == 1


def test_completing_parsed_task_keeps_raw_text_in_sync_for_subsequent_delete(api_client, tmp_path):
    """Toggling a task parsed from disk (without leading '- ') must keep raw_text updated so re-parsing does not bump revision."""
    import asyncio
    from src.ingestion.db.tasks import insert_tasks
    from src.ingestion.parser.core import parse_markdown
    from src.services import tasks_service

    target = tmp_path / "pages" / "Toggle-Race.md"
    target.parent.mkdir(parents=True, exist_ok=True)
    body = "# Toggle Race\n\n- [ ] Check status sync\n"
    target.write_text(body, encoding="utf-8")

    async def run():
        note = await notes_service.parse_and_persist_note(
            target, body, event_type="created", schedule_embeddings=False
        )
        assert note is not None
        tasks = await tasks_service.list_tasks(status="all")
        task_id = tasks[0]["id"]
        updated = await tasks_service.update_task(task_id, is_done=True, base_revision=1)
        assert updated["revision"] == 2
        assert updated["raw_text"].startswith("[x]")

        # Simulate Watchdog re-parsing the updated markdown file right after toggle
        disk_text = target.read_text(encoding="utf-8")
        _, _, parsed_tasks, _, _ = parse_markdown(target, disk_text)
        for pt in parsed_tasks:
            pt["block_id"] = None
        await insert_tasks(note["id"], parsed_tasks)

        after = await tasks_service.get_task(task_id)
        assert after is not None
        return after["revision"]

    assert asyncio.run(run()) == 2




