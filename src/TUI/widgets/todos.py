from textual.widget import Widget
from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.screen import ModalScreen
from textual.widgets import Static, ListView, ListItem, Label, Input, Button
from textual.binding import Binding
from textual.worker import get_current_worker
from textual.events import Click
import calendar
from datetime import date, datetime, timedelta
import asyncio
import re

# Import store based on how the module is being imported
try:
    from ..state.store import store, Item
except ImportError:
    from state.store import store, Item

# Import database connection
try:
    from ...ingestion.db.connection import get_connection
except ImportError:
    from src.ingestion.db.connection import get_connection


from src.services.tasks_service import format_due_date, update_markdown_task_status

# Matches 'todo: my task' or 'done: my task' format
TASK_PREFIX_RE = re.compile(r"^(\s*)(?:[-*]\s+)?(todo|done)\s*:\s*(.+)$", re.IGNORECASE)


def parse_iso_day(value: str | None) -> date | None:
    if not value:
        return None
    try:
        return date.fromisoformat(value.strip()[:10])
    except (ValueError, TypeError):
        return None


def shift_month(year: int, month: int, delta: int) -> tuple[int, int]:
    total = year * 12 + (month - 1) + delta
    return total // 12, (total % 12) + 1


def render_mini_calendar_markup(
    year: int, month: int, selected_day: date | None = None, today: date | None = None
) -> str:
    """Render a compact Rich-markup monthly calendar for the TUI task modal."""
    today = today or date.today()
    cal = calendar.Calendar(firstweekday=0)
    header = f"[bold]{calendar.month_name[month]} {year}[/bold]"
    lines = [header, "[dim]Mo Tu We Th Fr Sa Su[/dim]"]
    for week in cal.monthdayscalendar(year, month):
        cells: list[str] = []
        for day_num in week:
            if day_num == 0:
                cells.append("  ")
                continue
            current = date(year, month, day_num)
            label = f"{day_num:2d}"
            if selected_day and current == selected_day:
                cells.append(f"[bold reverse #7aa2f7]{label}[/bold reverse #7aa2f7]")
            elif current == today:
                cells.append(f"[bold #9ece6a]{label}[/bold #9ece6a]")
            else:
                cells.append(label)
        lines.append(" ".join(cells))
    return "\n".join(lines)


class TaskEditModal(ModalScreen[dict | None]):
    """Modal editor for creating, editing, or rescheduling a task with a calendar."""

    BINDINGS = [
        Binding("escape", "cancel", "Cancel", show=False),
        Binding("ctrl+s", "save", "Save", show=False),
    ]

    DEFAULT_CSS = """
    TaskEditModal {
        align: center middle;
        background: $background 65%;
    }
    #task-modal-box {
        width: 66;
        max-height: 36;
        padding: 1 2;
        background: $surface;
        border: round $accent;
    }
    #task-modal-title {
        text-style: bold;
        color: $accent;
        margin-bottom: 1;
    }
    .field-label {
        color: $text-muted;
        margin-top: 1;
        height: 1;
    }
    .quick-row {
        height: 3;
        margin-top: 1;
        align: left middle;
    }
    .quick-row Button {
        min-width: 7;
        margin-right: 1;
        height: 3;
    }
    #cal-box {
        border: solid $foreground 15%;
        padding: 0 2;
        margin-top: 1;
        height: auto;
    }
    #cal-nav {
        height: 3;
        align: left middle;
    }
    #cal-nav Button {
        min-width: 6;
        margin-right: 1;
        height: 3;
    }
    #cal-grid {
        height: auto;
        padding: 0 0 1 0;
    }
    #modal-actions {
        height: 3;
        margin-top: 1;
        align: right middle;
    }
    #modal-actions Button {
        margin-left: 1;
    }
    """

    def __init__(
        self,
        *,
        mode: str = "edit",
        initial_title: str = "",
        initial_due: str | None = None,
        initial_priority: str | None = None,
        initial_tags: list[str] | None = None,
        initial_recurrence: str | None = None,
        focus_due: bool = False,
    ):
        super().__init__()
        self._mode = mode
        self._initial_title = initial_title
        self._initial_due = (initial_due or "")[:10]
        self._priority = (initial_priority or "").lower() or None
        self._initial_tags = ", ".join(initial_tags or [])
        self._initial_recurrence = initial_recurrence or ""
        self._focus_due = focus_due

        base_day = parse_iso_day(self._initial_due) or date.today()
        self._cal_year = base_day.year
        self._cal_month = base_day.month

    def compose(self) -> ComposeResult:
        heading = "New Task" if self._mode == "create" else "Edit Task & Calendar"
        with Vertical(id="task-modal-box"):
            yield Static(f"  {heading}", id="task-modal-title")

            yield Label("Title", classes="field-label")
            yield Input(value=self._initial_title, placeholder="Task title...", id="task-title")

            yield Label("Due Date (YYYY-MM-DD)", classes="field-label")
            yield Input(value=self._initial_due, placeholder="YYYY-MM-DD (blank = none)", id="task-due")

            with Horizontal(classes="quick-row"):
                yield Button("Today", id="due-today")
                yield Button("Tomorrow", id="due-tomorrow")
                yield Button("+1d", id="due-plus1")
                yield Button("+7d", id="due-plus7")
                yield Button("Clear", id="due-clear")

            with Vertical(id="cal-box"):
                with Horizontal(id="cal-nav"):
                    yield Button("◀ Prev", id="cal-prev")
                    yield Button("Today", id="cal-cur")
                    yield Button("Next ▶", id="cal-next")
                yield Static(
                    render_mini_calendar_markup(
                        self._cal_year,
                        self._cal_month,
                        parse_iso_day(self._initial_due),
                    ),
                    id="cal-grid",
                )

            yield Label(self._priority_label(), id="priority-label", classes="field-label")
            with Horizontal(classes="quick-row"):
                yield Button("None", id="prio-none")
                yield Button("Low", id="prio-low")
                yield Button("Med", id="prio-medium")
                yield Button("High", id="prio-high")

            yield Label("Tags (comma separated) & Recurrence", classes="field-label")
            with Horizontal():
                yield Input(value=self._initial_tags, placeholder="work, urgent", id="task-tags")
                yield Input(value=self._initial_recurrence, placeholder="every week", id="task-recurrence")

            with Horizontal(id="modal-actions"):
                yield Button("Cancel", id="btn-cancel")
                yield Button("Save (Ctrl+S)", variant="primary", id="btn-save")

    def _priority_label(self) -> str:
        current = self._priority.capitalize() if self._priority else "None"
        return f"Priority: {current}"

    def on_mount(self) -> None:
        if self._focus_due:
            self.query_one("#task-due", Input).focus()
        else:
            self.query_one("#task-title", Input).focus()

    def _refresh_calendar(self) -> None:
        selected = parse_iso_day(self.query_one("#task-due", Input).value)
        self.query_one("#cal-grid", Static).update(
            render_mini_calendar_markup(self._cal_year, self._cal_month, selected)
        )

    def _set_due(self, value: date | None) -> None:
        due_input = self.query_one("#task-due", Input)
        if value is None:
            due_input.value = ""
        else:
            due_input.value = value.isoformat()
            self._cal_year = value.year
            self._cal_month = value.month
        self._refresh_calendar()

    def on_input_changed(self, event: Input.Changed) -> None:
        if event.input.id == "task-due":
            parsed = parse_iso_day(event.value)
            if parsed:
                self._cal_year = parsed.year
                self._cal_month = parsed.month
            self._refresh_calendar()

    def on_button_pressed(self, event: Button.Pressed) -> None:
        bid = event.button.id
        if bid == "btn-cancel":
            self.action_cancel()
        elif bid == "btn-save":
            self.action_save()
        elif bid == "due-today":
            self._set_due(date.today())
        elif bid == "due-tomorrow":
            self._set_due(date.today() + timedelta(days=1))
        elif bid == "due-plus1":
            base = parse_iso_day(self.query_one("#task-due", Input).value) or date.today()
            self._set_due(base + timedelta(days=1))
        elif bid == "due-plus7":
            base = parse_iso_day(self.query_one("#task-due", Input).value) or date.today()
            self._set_due(base + timedelta(days=7))
        elif bid == "due-clear":
            self._set_due(None)
        elif bid == "cal-prev":
            self._cal_year, self._cal_month = shift_month(self._cal_year, self._cal_month, -1)
            self._refresh_calendar()
        elif bid == "cal-next":
            self._cal_year, self._cal_month = shift_month(self._cal_year, self._cal_month, 1)
            self._refresh_calendar()
        elif bid == "cal-cur":
            today = date.today()
            self._cal_year, self._cal_month = today.year, today.month
            self._refresh_calendar()
        elif bid and bid.startswith("prio-"):
            val = bid.removeprefix("prio-")
            self._priority = None if val == "none" else val
            self.query_one("#priority-label", Label).update(self._priority_label())

    def action_cancel(self) -> None:
        self.dismiss(None)

    def action_save(self) -> None:
        title = self.query_one("#task-title", Input).value.strip()
        if not title:
            return
        due_raw = self.query_one("#task-due", Input).value.strip()
        due_value = due_raw or None
        tags_raw = self.query_one("#task-tags", Input).value
        tags = [t.strip().lstrip("#") for t in tags_raw.split(",") if t.strip()]
        recurrence = self.query_one("#task-recurrence", Input).value.strip() or None
        self.dismiss(
            {
                "title": title,
                "due_date": due_value,
                "priority": self._priority,
                "tags": tags,
                "recurrence": recurrence,
            }
        )


class TodoItem(ListItem):
    DEFAULT_CSS = """
    TodoItem {
        padding: 0 1;
        height: auto;
        min-height: 1;
        background: transparent;
        color: $text-muted;
    }
    TodoItem Label {
        width: 1fr;
        height: auto;
        background: transparent;
    }
    TodoItem.highlighted { color: $accent; }
    TodoItem:hover { background: $accent 14%; color: ansi_default; }
    """

    def __init__(
        self,
        item: Item,
        task_id: int = 0,
        raw_text: str = "",
        is_done: bool = False,
        priority: str | None = None,
        tags: list[str] | None = None,
        recurrence: str | None = None,
    ):
        super().__init__()
        self._item = item
        self._task_id = task_id
        self._raw_text = raw_text
        self._is_done = bool(is_done)
        self._priority = priority
        self._tags = list(tags or [])
        self._recurrence = recurrence
        self._label_content = ""
        self._is_overdue = False
        self._check_overdue()

    def _check_overdue(self):
        """Check if task is overdue based on ISO date."""
        if self._item.date and not self._is_done:
            try:
                due_date_str = self._item.date[:10]
                due_date = date.fromisoformat(due_date_str)
                self._is_overdue = due_date < date.today()
            except (ValueError, TypeError):
                self._is_overdue = False
        else:
            self._is_overdue = False

    def _build_label_markup(self) -> str:
        due = (
            f"  [dim #3b4261]{format_due_date(self._item.date)}[/dim #3b4261]"
            if self._item.date
            else ""
        )
        prio_badge = ""
        if self._priority == "high":
            prio_badge = " [bold #f7768e][!][/bold #f7768e]"
        elif self._priority == "medium":
            prio_badge = " [#e0af68][?][/#e0af68]"
        checkbox = " ☒ " if self._is_done else " ☐ "

        if self._is_overdue:
            overdue_marker = "[bold #f7768e]⚠[/bold #f7768e] "
            return f"{overdue_marker}{checkbox}[#f7768e]{self._item.text}[/#f7768e]{prio_badge}{due}"
        return f"{checkbox}{self._item.text}{prio_badge}{due}"

    def compose(self) -> ComposeResult:
        self._label_content = self._build_label_markup()
        yield Label(self._label_content)

    def on_mount(self):
        async def highlight():
            self.add_class("highlighted")
            await asyncio.sleep(0.8)
            self.remove_class("highlighted")

        asyncio.get_event_loop().create_task(highlight())

    async def toggle_done(self):
        """Toggle task done status in database and markdown."""
        self._is_done = not self._is_done
        await self._update_markdown()
        await self._update_database()
        if self._is_done:
            self.call_after_refresh(self.remove)
        else:
            self._update_display()

    async def _update_database(self):
        """Update task status in database."""
        if self._task_id:
            try:
                from src.services.tasks_service import update_task

                await update_task(self._task_id, is_done=self._is_done)
            except Exception as e:
                print(f"Error updating task status: {e}")

    async def _update_markdown(self):
        """Update the task status in the source markdown file."""
        try:
            if not self._task_id:
                update_markdown_task_status(
                    self._item.file,
                    title=self._item.text,
                    is_done=self._is_done,
                    raw_text=self._raw_text,
                )
        except Exception as e:
            print(f"Error updating task markdown: {e}")

    def _update_display(self):
        """Update the checkbox display."""
        try:
            label = self.query_one(Label)
            self._check_overdue()
            self._label_content = self._build_label_markup()
            label.update(self._label_content)
        except Exception:
            pass  # Label not ready yet, will be set in compose()

    async def on_click(self, event: Click):
        """Handle click on the todo item to toggle done status."""
        event.stop()
        await self.toggle_done()


class TodosPanel(Widget):
    can_focus = True

    DEFAULT_CSS = """
    TodosPanel {
        height: 1fr;
        background: transparent;
        layout: vertical;
    }
    TodosPanel .panel-title {
        color: $text-muted;
        padding: 0 2;
        height: 1;
        background: transparent;
        border-bottom: tall $foreground 10%;
    }
    TodosPanel ListView {
        background: transparent;
        border: none;
        height: 1fr;
    }
    """

    BINDINGS = [
        Binding("j", "move_down", "↓", show=False),
        Binding("k", "move_up", "↑", show=False),
        Binding("gg", "go_top", "Top", show=False),
        Binding("G", "go_bottom", "Bottom", show=False),
        Binding("e", "edit_task", "Edit", show=False),
        Binding("a", "add_task_modal", "Add", show=False),
        Binding("c", "calendar_reschedule", "Calendar", show=False),
        Binding("d", "delete_task", "Delete", show=False),
        Binding("x", "toggle_done", "Toggle", show=False),
        Binding("enter", "open_task_note", "Open", show=False),
    ]

    def compose(self) -> ComposeResult:
        yield Static(
            "  tasks  [dim #3b4261]jk=nav  e=edit  a=add  c=calendar  x=toggle  d=delete  enter=open[/dim #3b4261]",
            classes="panel-title",
        )
        yield ListView(id="todos-list")

    def on_mount(self):
        self.refresh_todos()

    async def _load_db_tasks(self):
        """Load tasks from database asynchronously."""
        worker = get_current_worker()
        tasks_with_ids = await self._get_tasks_with_ids()
        if worker.is_cancelled:
            return
        self._update_todos(tasks_with_ids)

    async def _get_tasks_with_ids(self) -> list[tuple[Item, int, int, str]]:
        """Get tasks from database with their IDs via shared tasks_service."""
        try:
            from src.services.tasks_service import list_tasks

            rows = await list_tasks(status="active")
            self._task_meta: dict[int, dict] = {row["id"]: row for row in rows}
            tasks = []
            for row in rows:
                task = Item(
                    id=str(row["id"]),
                    text=row["title"],
                    file=row["file_path"] or "Todoist",
                    created_at=datetime.now(),
                    date=row["due_date"],
                )
                tasks.append(
                    (task, row["id"], 1 if row["is_done"] else 0, row["raw_text"])
                )
            return tasks
        except Exception as e:
            print(f"Error loading tasks: {e}")
            return []

    def _update_todos(self, tasks: list[tuple[Item, int, int, str]]):
        """Update the UI with tasks from database."""
        lv = self.query_one("#todos-list", ListView)
        prev_idx = lv.index
        lv.clear()
        meta_map = getattr(self, "_task_meta", {})
        for item, task_id, is_done, raw_text in tasks:
            meta = meta_map.get(task_id, {})
            todo_item = TodoItem(
                item,
                task_id,
                raw_text,
                is_done=bool(is_done),
                priority=meta.get("priority"),
                tags=meta.get("tags"),
                recurrence=meta.get("recurrence"),
            )
            lv.append(todo_item)
        if tasks and prev_idx is not None:
            lv.index = min(prev_idx, len(tasks) - 1)

    def refresh_todos(self):
        """Refresh tasks from database."""
        self.run_worker(self._load_db_tasks(), name="load-tasks")

    def add_todo(self, item: Item):
        lv = self.query_one("#todos-list", ListView)
        lv.append(TodoItem(item, raw_text=f"[ ] {item.text}"))
        if lv.index is None:
            lv.index = 0

    def _selected_todo(self) -> TodoItem | None:
        lv = self.query_one("#todos-list", ListView)
        if lv.index is not None and lv.children and 0 <= lv.index < len(lv.children):
            child = lv.children[lv.index]
            if isinstance(child, TodoItem):
                return child
        return None

    def action_move_down(self):
        lv = self.query_one("#todos-list", ListView)
        if lv.children:
            lv.index = min(len(lv.children) - 1, (lv.index or 0) + 1)

    def action_move_up(self):
        lv = self.query_one("#todos-list", ListView)
        if lv.children:
            lv.index = max(0, (lv.index or 0) - 1)

    def action_go_top(self):
        lv = self.query_one("#todos-list", ListView)
        lv.index = 0 if lv.children else None

    def action_go_bottom(self):
        lv = self.query_one("#todos-list", ListView)
        if lv.children:
            lv.index = len(lv.children) - 1

    def action_edit_task(self):
        self._open_edit_modal(focus_due=False)

    def action_calendar_reschedule(self):
        self._open_edit_modal(focus_due=True)

    def _open_edit_modal(self, *, focus_due: bool) -> None:
        child = self._selected_todo()
        if not child or not child._task_id:
            return
        task_id = child._task_id

        def _on_dismiss(result: dict | None) -> None:
            if not result:
                return
            asyncio.create_task(self._save_task_edit(task_id, result))

        self.app.push_screen(
            TaskEditModal(
                mode="edit",
                initial_title=child._item.text,
                initial_due=child._item.date,
                initial_priority=child._priority,
                initial_tags=child._tags,
                initial_recurrence=child._recurrence,
                focus_due=focus_due,
            ),
            _on_dismiss,
        )

    async def _save_task_edit(self, task_id: int, data: dict) -> None:
        try:
            from src.services.tasks_service import update_task

            await update_task(
                task_id,
                title=data["title"],
                due_date=data["due_date"],
                priority=data["priority"],
                tags=data["tags"],
                recurrence=data["recurrence"],
            )
            self.refresh_todos()
        except Exception as e:
            print(f"Error editing task {task_id}: {e}")

    def action_add_task_modal(self):
        def _on_dismiss(result: dict | None) -> None:
            if not result:
                return
            asyncio.create_task(self._create_task_from_modal(result))

        self.app.push_screen(TaskEditModal(mode="create"), _on_dismiss)

    async def _create_task_from_modal(self, data: dict) -> None:
        try:
            from src.services.tasks_service import create_task

            await create_task(
                title=data["title"],
                due_date=data["due_date"],
                priority=data["priority"],
                tags=data["tags"],
                recurrence=data["recurrence"],
            )
            self.refresh_todos()
        except Exception as e:
            print(f"Error creating task: {e}")

    def action_delete_task(self):
        lv = self.query_one("#todos-list", ListView)
        child = self._selected_todo()
        if child:
            if child._task_id:
                from src.services.tasks_service import delete_task

                asyncio.create_task(delete_task(child._task_id))
            lv.remove_child(child)

    def action_toggle_done(self):
        child = self._selected_todo()
        if child:
            asyncio.create_task(child.toggle_done())

    def action_open_task_note(self):
        child = self._selected_todo()
        if child:
            self.app.action_open_note(child._item.file)
