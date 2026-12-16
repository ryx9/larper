from textual.widget import Widget
from textual.app import ComposeResult
from textual.widgets import Static, ListView, ListItem, Label
from textual.binding import Binding
from textual.worker import get_current_worker
from textual.events import Click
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
        self, item: Item, task_id: int = 0, raw_text: str = "", is_done: bool = False
    ):
        super().__init__()
        self._item = item
        self._task_id = task_id
        self._raw_text = raw_text
        self._is_done = bool(is_done)
        self._label_content = ""
        self._is_overdue = False
        self._check_overdue()

    def _check_overdue(self):
        """Check if task is overdue based on ISO date."""
        if self._item.date and not self._is_done:
            from datetime import date

            try:
                # ISO dates start with YYYY-MM-DD, slice the first 10 characters
                due_date_str = self._item.date[:10]
                due_date = date.fromisoformat(due_date_str)
                self._is_overdue = due_date < date.today()
            except (ValueError, TypeError):
                self._is_overdue = False

    def compose(self) -> ComposeResult:
        due = (
            f"  [dim #3b4261]{format_due_date(self._item.date)}[/dim #3b4261]"
            if self._item.date else ""
        )
        checkbox = " ☒ " if self._is_done else " ☐ "

        # Add overdue indicator
        if self._is_overdue:
            overdue_marker = "[bold #f7768e]⚠[/bold #f7768e] "
            self._label_content = (
                f"{overdue_marker}{checkbox}[#f7768e]{self._item.text}[/#f7768e]{due}"
            )
        else:
            self._label_content = f"{checkbox}{self._item.text}{due}"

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
            due = (
                f"  [dim #3b4261]{format_due_date(self._item.date)}[/dim #3b4261]"
                if self._item.date
                else ""
            )
            checkbox = " ☒ " if self._is_done else " ☐ "

            # Re-check overdue status
            self._check_overdue()

            if self._is_overdue:
                overdue_marker = "[bold #f7768e]⚠[/bold #f7768e] "
                self._label_content = f"{overdue_marker}{checkbox}[#f7768e]{self._item.text}[/#f7768e]{due}"
            else:
                self._label_content = f"{checkbox}{self._item.text}{due}"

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
        Binding("d", "delete_task", "Delete", show=False),
        Binding("x", "toggle_done", "Toggle", show=False),
        Binding("enter", "open_task_note", "Open", show=False),
    ]

    def compose(self) -> ComposeResult:
        yield Static(
            "  tasks  [dim #3b4261]jk=nav  gg/G=top/bottom  enter=open  x=toggle  d=delete[/dim #3b4261]",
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
        lv.clear()
        for item, task_id, is_done, raw_text in tasks:
            todo_item = TodoItem(item, task_id, raw_text, is_done=bool(is_done))
            lv.append(todo_item)

    def refresh_todos(self):
        """Refresh tasks from database."""
        self.run_worker(self._load_db_tasks(), name="load-tasks")

    def add_todo(self, item: Item):
        lv = self.query_one("#todos-list", ListView)
        lv.append(TodoItem(item, raw_text=f"[ ] {item.text}"))
        if lv.index is None:
            lv.index = 0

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

    def action_delete_task(self):
        lv = self.query_one("#todos-list", ListView)
        if lv.index is not None and lv.children:
            child = lv.children[lv.index]
            if isinstance(child, TodoItem):
                if child._task_id:
                    from src.services.tasks_service import delete_task

                    asyncio.create_task(delete_task(child._task_id))
                lv.remove_child(child)

    def action_toggle_done(self):
        lv = self.query_one("#todos-list", ListView)
        if lv.index is not None and lv.children:
            child = lv.children[lv.index]
            if isinstance(child, TodoItem):
                asyncio.create_task(child.toggle_done())

    def action_open_task_note(self):
        lv = self.query_one("#todos-list", ListView)
        if lv.index is not None and lv.children:
            child = lv.children[lv.index]
            if isinstance(child, TodoItem):
                self.app.action_open_note(child._item.file)
