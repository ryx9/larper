use crate::calendar::{format_iso_day, parse_iso_day, shift_month, today_date};
use crate::config::Config;
use crate::data::{
    NoteEntry, NoteScope, TagStat, TaskRecord, VaultSnapshot, classify_note_scope,
    normalize_note_rel_path,
};
use crate::fuzzy::{extract_snippet, rank_indices};
use crate::markdown::{clean_tags, extract_note_links};
use crate::protocol::{BridgeEvent, BridgeRequest, SearchHit};
use chrono::{Duration, Local, NaiveDate};
use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseButton, MouseEvent, MouseEventKind};
use ratatui::layout::Rect;
use std::collections::HashSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FocusPane {
    Notes,
    Tasks,
    Workspace,
    Prompt,
}

impl FocusPane {
    pub fn next(self) -> Self {
        match self {
            Self::Notes => Self::Tasks,
            Self::Tasks => Self::Workspace,
            Self::Workspace => Self::Prompt,
            Self::Prompt => Self::Notes,
        }
    }

    pub fn prev(self) -> Self {
        match self {
            Self::Notes => Self::Prompt,
            Self::Tasks => Self::Notes,
            Self::Workspace => Self::Tasks,
            Self::Prompt => Self::Workspace,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MainView {
    Agent,
    Preview,
    Calendar,
    Tags,
}

impl MainView {
    pub fn next(self) -> Self {
        match self {
            Self::Agent => Self::Preview,
            Self::Preview => Self::Calendar,
            Self::Calendar => Self::Tags,
            Self::Tags => Self::Agent,
        }
    }

    pub fn prev(self) -> Self {
        match self {
            Self::Agent => Self::Tags,
            Self::Preview => Self::Agent,
            Self::Calendar => Self::Preview,
            Self::Tags => Self::Calendar,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskFilter {
    Active,
    Today,
    Overdue,
    Done,
}

impl TaskFilter {
    pub fn next(self) -> Self {
        match self {
            Self::Active => Self::Today,
            Self::Today => Self::Overdue,
            Self::Overdue => Self::Done,
            Self::Done => Self::Active,
        }
    }

    pub fn prev(self) -> Self {
        match self {
            Self::Active => Self::Done,
            Self::Today => Self::Active,
            Self::Overdue => Self::Today,
            Self::Done => Self::Overdue,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Active => "Active",
            Self::Today => "Today",
            Self::Overdue => "Overdue",
            Self::Done => "Done",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChatRole {
    You,
    Agent,
    System,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatMessage {
    pub role: ChatRole,
    pub timestamp: String,
    pub text: String,
    pub references: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HitAction {
    FocusPane(FocusPane),
    SelectScope(NoteScope),
    SelectTaskFilter(TaskFilter),
    SelectView(MainView),
    SelectNoteRow(usize),
    SelectTaskRow(usize),
    ToggleTaskRow(usize),
    SelectChatMsg(usize),
    CopyChatMsg(usize),
    ToggleMouse,
}

#[derive(Debug, Clone, Default)]
pub struct UiHitMap {
    pub notes_area: Rect,
    pub tasks_area: Rect,
    pub workspace_area: Rect,
    pub prompt_area: Rect,
    pub actions: Vec<(Rect, HitAction)>,
    pub ref_links: Vec<(Rect, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolTrace {
    pub name: String,
    pub ok: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskField {
    Title,
    Due,
    Calendar,
    Priority,
    Tags,
    Recurrence,
}

impl TaskField {
    pub fn next(self) -> Self {
        match self {
            Self::Title => Self::Due,
            Self::Due => Self::Calendar,
            Self::Calendar => Self::Priority,
            Self::Priority => Self::Tags,
            Self::Tags => Self::Recurrence,
            Self::Recurrence => Self::Title,
        }
    }

    pub fn prev(self) -> Self {
        match self {
            Self::Title => Self::Recurrence,
            Self::Due => Self::Title,
            Self::Calendar => Self::Due,
            Self::Priority => Self::Calendar,
            Self::Tags => Self::Priority,
            Self::Recurrence => Self::Tags,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskModalState {
    pub task_id: Option<i64>,
    pub title: String,
    pub due_date: String,
    pub priority: Option<String>,
    pub tags: String,
    pub recurrence: String,
    pub field: TaskField,
    pub cal_year: i32,
    pub cal_month: u32,
    pub cal_cursor: NaiveDate,
}

impl TaskModalState {
    pub fn new_create(initial_due: Option<NaiveDate>, today: NaiveDate) -> Self {
        let base = initial_due.unwrap_or(today);
        use chrono::Datelike;
        Self {
            task_id: None,
            title: String::new(),
            due_date: initial_due.map(format_iso_day).unwrap_or_default(),
            priority: None,
            tags: String::new(),
            recurrence: String::new(),
            field: TaskField::Title,
            cal_year: base.year(),
            cal_month: base.month(),
            cal_cursor: base,
        }
    }

    pub fn from_task(task: &TaskRecord, focus_calendar: bool, today: NaiveDate) -> Self {
        use chrono::Datelike;
        let parsed_due = task.due_date.as_deref().and_then(parse_iso_day);
        let base = parsed_due.unwrap_or(today);
        Self {
            task_id: Some(task.id),
            title: task.title.clone(),
            due_date: task.due_date.clone().unwrap_or_default(),
            priority: task.priority.clone(),
            tags: task.tags.join(", "),
            recurrence: task.recurrence.clone().unwrap_or_default(),
            field: if focus_calendar {
                TaskField::Calendar
            } else {
                TaskField::Title
            },
            cal_year: base.year(),
            cal_month: base.month(),
            cal_cursor: base,
        }
    }

    pub fn set_due_day(&mut self, day: Option<NaiveDate>) {
        use chrono::Datelike;
        match day {
            Some(d) => {
                self.due_date = format_iso_day(d);
                self.cal_cursor = d;
                self.cal_year = d.year();
                self.cal_month = d.month();
            }
            None => {
                self.due_date.clear();
            }
        }
    }

    pub fn cycle_priority(&mut self, forward: bool) {
        self.priority = match (self.priority.as_deref(), forward) {
            (None, true) => Some("low".into()),
            (Some("low"), true) => Some("medium".into()),
            (Some("medium"), true) => Some("high".into()),
            (Some("high"), true) => None,
            (None, false) => Some("high".into()),
            (Some("high"), false) => Some("medium".into()),
            (Some("medium"), false) => Some("low".into()),
            _ => None,
        };
    }

    pub fn move_calendar_cursor(&mut self, delta_days: i64) {
        use chrono::Datelike;
        self.cal_cursor += Duration::days(delta_days);
        self.cal_year = self.cal_cursor.year();
        self.cal_month = self.cal_cursor.month();
        self.due_date = format_iso_day(self.cal_cursor);
    }

    pub fn shift_calendar_month(&mut self, delta: i32) {
        use chrono::Datelike;
        let (ny, nm) = shift_month(self.cal_year, self.cal_month, delta);
        self.cal_year = ny;
        self.cal_month = nm;
        let target_day = self
            .cal_cursor
            .day()
            .min(crate::calendar::days_in_month(ny, nm));
        if let Some(d) = NaiveDate::from_ymd_opt(ny, nm, target_day) {
            self.cal_cursor = d;
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SearchState {
    pub query: String,
    pub selected: usize,
    pub remote_hits: Vec<SearchHit>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewNoteState {
    pub input: String,
    pub selected: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfirmTarget {
    Note { file_path: String, title: String },
    Task { id: i64, title: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InputMode {
    Normal,
    Insert,
    FilterNotes,
    Command,
    Search,
    TaskModal,
    NewNoteModal,
    ConfirmDelete,
    Help,
}

impl InputMode {
    pub fn badge_name(&self) -> &'static str {
        match self {
            Self::Normal => "NORMAL",
            Self::Insert => "INSERT",
            Self::FilterNotes => "FILTER",
            Self::Command => "COMMAND",
            Self::Search => "SEARCH",
            Self::TaskModal => "EDIT",
            Self::NewNoteModal => "NOTE",
            Self::ConfirmDelete => "CONFIRM",
            Self::Help => "HELP",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AppEffect {
    Quit,
    OpenEditor(String),
    OpenTodayJournal,
    CreateAndOpenNote(String),
    SendBridge(BridgeRequest),
    CreateTask {
        title: String,
        due_date: Option<String>,
        priority: Option<String>,
        tags: Vec<String>,
        recurrence: Option<String>,
        file_path: Option<String>,
    },
    UpdateTask {
        id: i64,
        title: Option<String>,
        is_done: Option<bool>,
        due_date: Option<String>,
        clear_due: bool,
        priority: Option<String>,
        clear_priority: bool,
        tags: Option<Vec<String>>,
        recurrence: Option<String>,
        clear_recurrence: bool,
    },
    DeleteTask {
        id: i64,
    },
    DeleteNote {
        file_path: String,
    },
    AppendJournalEvent {
        text: String,
        date: Option<String>,
        time: Option<String>,
        tags: Vec<String>,
    },
    AppendNoteLine {
        file_path: String,
        text: String,
        tags: Vec<String>,
    },
    CopyToClipboard(String),
    SetMouseCapture(bool),
    ReloadVault,
}

#[derive(Debug, Clone)]
pub struct AppState {
    pub focus: FocusPane,
    pub last_left_focus: FocusPane,
    pub mode: InputMode,
    pub main_view: MainView,
    pub note_scope: NoteScope,
    pub note_filter: String,
    pub note_selected: usize,
    pub task_filter: TaskFilter,
    pub task_selected: usize,
    pub tag_selected: usize,
    pub selected_tag_filter: Option<String>,
    pub preview_scroll: u16,
    pub chat_scroll_bottom: bool,
    pub chat_scroll_offset: u16,
    pub prompt_input: String,
    pub command_input: String,
    pub status_msg: String,
    pub current_file: Option<String>,
    pub g_prefix: bool,
    pub mouse_capture: bool,

    // Runtime telemetry
    pub llm_label: String,
    pub has_llm_key: bool,
    pub api_running: bool,
    pub todoist_enabled: bool,
    pub bridge_ready: bool,

    // Data snapshot
    pub notes: Vec<NoteEntry>,
    pub tasks: Vec<TaskRecord>,
    pub tags: Vec<TagStat>,

    // Calendar workspace state
    pub cal_year: i32,
    pub cal_month: u32,
    pub cal_cursor: NaiveDate,
    pub cal_day_task_selected: usize,
    pub cal_focus_tasks: bool,

    // Chat state
    pub chat: Vec<ChatMessage>,
    pub streaming_reply_idx: Option<usize>,
    pub chat_selected_msg: Option<usize>,
    pub live_tools: Vec<ToolTrace>,
    pub thinking: bool,
    pub referenced_notes: Vec<String>,
    pub selected_ref: usize,

    // Modals
    pub task_modal: Option<TaskModalState>,
    pub search_modal: Option<SearchState>,
    pub new_note_modal: Option<NewNoteState>,
    pub confirm_delete: Option<ConfirmTarget>,
}

impl AppState {
    pub fn new(config: &Config) -> Self {
        Self::new_with_today(config, today_date())
    }

    pub fn new_with_today(config: &Config, today: NaiveDate) -> Self {
        use chrono::Datelike;
        Self {
            focus: FocusPane::Notes,
            last_left_focus: FocusPane::Notes,
            mode: InputMode::Normal,
            main_view: MainView::Preview,
            note_scope: NoteScope::All,
            note_filter: String::new(),
            note_selected: 0,
            task_filter: TaskFilter::Active,
            task_selected: 0,
            tag_selected: 0,
            selected_tag_filter: None,
            preview_scroll: 0,
            chat_scroll_bottom: true,
            chat_scroll_offset: 0,
            prompt_input: String::new(),
            command_input: String::new(),
            status_msg: "ready".into(),
            current_file: None,
            g_prefix: false,
            mouse_capture: config.mouse_capture,
            llm_label: config.llm_label.clone(),
            has_llm_key: config.has_llm_key,
            api_running: config.api_enabled,
            todoist_enabled: config.todoist_enabled,
            bridge_ready: false,
            notes: Vec::new(),
            tasks: Vec::new(),
            tags: Vec::new(),
            cal_year: today.year(),
            cal_month: today.month(),
            cal_cursor: today,
            cal_day_task_selected: 0,
            cal_focus_tasks: false,
            chat: Vec::new(),
            streaming_reply_idx: None,
            chat_selected_msg: None,
            live_tools: Vec::new(),
            thinking: false,
            referenced_notes: Vec::new(),
            selected_ref: 0,
            task_modal: None,
            search_modal: None,
            new_note_modal: None,
            confirm_delete: None,
        }
    }

    pub fn apply_snapshot(&mut self, snap: VaultSnapshot) {
        self.notes = snap.notes;
        self.tasks = snap.tasks;
        self.tags = snap.tags;
        self.clamp_selections();
    }

    pub fn clamp_selections(&mut self) {
        let n_len = self.filtered_notes().len();
        if n_len == 0 {
            self.note_selected = 0;
        } else {
            self.note_selected = self.note_selected.min(n_len - 1);
        }
        let t_len = self.filtered_tasks(today_date()).len();
        if t_len == 0 {
            self.task_selected = 0;
        } else {
            self.task_selected = self.task_selected.min(t_len - 1);
        }
        if self.tags.is_empty() {
            self.tag_selected = 0;
        } else {
            self.tag_selected = self.tag_selected.min(self.tags.len() - 1);
        }
        let cal_len = self.tasks_on_day(self.cal_cursor).len();
        if cal_len == 0 {
            self.cal_day_task_selected = 0;
        } else {
            self.cal_day_task_selected = self.cal_day_task_selected.min(cal_len - 1);
        }
    }

    pub fn filtered_notes(&self) -> Vec<&NoteEntry> {
        let q = self.note_filter.trim().to_ascii_lowercase();
        self.notes
            .iter()
            .filter(|n| self.note_scope == NoteScope::All || n.scope == self.note_scope)
            .filter(|n| {
                if let Some(tag) = &self.selected_tag_filter {
                    let has_tag = n.tags.iter().any(|t| t.eq_ignore_ascii_case(tag));
                    if !has_tag {
                        return false;
                    }
                }
                if q.is_empty() {
                    return true;
                }
                n.file_path.to_ascii_lowercase().contains(&q)
                    || n.title.to_ascii_lowercase().contains(&q)
                    || n.content.to_ascii_lowercase().contains(&q)
            })
            .collect()
    }

    pub fn selected_note(&self) -> Option<&NoteEntry> {
        let list = self.filtered_notes();
        list.get(self.note_selected).copied()
    }

    pub fn filtered_tasks(&self, today: NaiveDate) -> Vec<&TaskRecord> {
        self.tasks
            .iter()
            .filter(|t| {
                if let Some(tag) = &self.selected_tag_filter
                    && !t.tags.iter().any(|x| x.eq_ignore_ascii_case(tag))
                {
                    return false;
                }
                match self.task_filter {
                    TaskFilter::Active => !t.is_done,
                    TaskFilter::Done => t.is_done,
                    TaskFilter::Overdue => {
                        !t.is_done
                            && t.due_date
                                .as_deref()
                                .and_then(parse_iso_day)
                                .is_some_and(|d| d < today)
                    }
                    TaskFilter::Today => {
                        !t.is_done
                            && t.due_date
                                .as_deref()
                                .and_then(parse_iso_day)
                                .is_some_and(|d| d <= today)
                    }
                }
            })
            .collect()
    }

    pub fn selected_task(&self, today: NaiveDate) -> Option<&TaskRecord> {
        let list = self.filtered_tasks(today);
        list.get(self.task_selected).copied()
    }

    pub fn tasks_on_day(&self, day: NaiveDate) -> Vec<&TaskRecord> {
        self.tasks
            .iter()
            .filter(|t| {
                t.due_date
                    .as_deref()
                    .and_then(parse_iso_day)
                    .is_some_and(|d| d == day)
            })
            .collect()
    }

    pub fn search_candidates(&self) -> Vec<SearchHit> {
        let Some(modal) = &self.search_modal else {
            return Vec::new();
        };
        let mut seen = HashSet::new();
        let mut merged = Vec::new();

        // Fast local fuzzy match over disk notes first
        let ranked = rank_indices(&modal.query, &self.notes, |n| (&n.title, &n.content));
        for r in ranked.into_iter().take(12) {
            let n = &self.notes[r.index];
            if seen.insert(n.file_path.clone()) {
                merged.push(SearchHit {
                    title: n.title.clone(),
                    file_path: n.file_path.clone(),
                    snippet: extract_snippet(&n.content, &modal.query, 72),
                    score: r.score as f64,
                });
            }
        }
        // Append remote hybrid RAG hits not already present locally
        for hit in &modal.remote_hits {
            if !hit.file_path.is_empty() && seen.insert(hit.file_path.clone()) {
                merged.push(hit.clone());
            }
        }
        merged
    }

    pub fn new_note_candidates(&self) -> Vec<&NoteEntry> {
        let q = self
            .new_note_modal
            .as_ref()
            .map(|m| m.input.trim().to_ascii_lowercase())
            .unwrap_or_default();
        self.notes
            .iter()
            .filter(|n| {
                q.is_empty()
                    || n.file_path.to_ascii_lowercase().contains(&q)
                    || n.title.to_ascii_lowercase().contains(&q)
            })
            .collect()
    }

    pub fn active_key_hints(&self) -> &'static str {
        match self.mode {
            InputMode::Insert => "enter:send  esc:normal",
            InputMode::FilterNotes => "type:filter  enter:open  esc:clear",
            InputMode::Command => "enter:run  esc:cancel  (:cal :page :today :tags :q)",
            InputMode::Search => "type:search  ^j/^k:nav  enter:open  esc:close",
            InputMode::TaskModal => "tab:field  ctrl+s:save  esc:cancel",
            InputMode::NewNoteModal => "enter:open/create  ^j/^k:nav  esc:cancel",
            InputMode::ConfirmDelete => "y/enter:delete  n/esc:cancel",
            InputMode::Help => "esc/?/q:close",
            InputMode::Normal => match self.focus {
                FocusPane::Notes => {
                    "j/k:nav  [/]:scope  f:filter  p:preview  enter:nvim  d:del  /:search"
                }
                FocusPane::Tasks => {
                    "j/k:nav  x/space:toggle  a:add  e:edit  c:cal  [/]:filter  d:del"
                }
                FocusPane::Prompt => "i:insert  h:notes  k:workspace  /:search  ?:keys",
                FocusPane::Workspace => match self.main_view {
                    MainView::Agent => {
                        "[/]:msg  y/Y:copy  <-/->:ref  p:prev  o:nvim  M:mouse  i:ask"
                    }
                    MainView::Preview => "j/k:scroll  enter:nvim  v:view  i:ask",
                    MainView::Calendar => {
                        "hjkl:day  [/]:month  t:today  tab:tasks  a:add  e:edit  x:done"
                    }
                    MainView::Tags => "j/k:nav  enter:filter  esc:clear-tag  v:view",
                },
            },
        }
    }

    pub fn handle_key(&mut self, key: KeyEvent, today: NaiveDate) -> Vec<AppEffect> {
        // Global hard quit with Ctrl+C
        if key.modifiers.contains(KeyModifiers::CONTROL) && key.code == KeyCode::Char('c') {
            return vec![AppEffect::Quit];
        }

        match self.mode {
            InputMode::Insert => self.handle_insert_key(key),
            InputMode::FilterNotes => self.handle_filter_notes_key(key),
            InputMode::Command => self.handle_command_key(key, today),
            InputMode::Search => self.handle_search_key(key),
            InputMode::TaskModal => self.handle_task_modal_key(key, today),
            InputMode::NewNoteModal => self.handle_new_note_modal_key(key),
            InputMode::ConfirmDelete => self.handle_confirm_delete_key(key),
            InputMode::Help => self.handle_help_key(key),
            InputMode::Normal => self.handle_normal_key(key, today),
        }
    }

    fn handle_normal_key(&mut self, key: KeyEvent, today: NaiveDate) -> Vec<AppEffect> {
        let code = key.code;

        // Pending `g` two-key chord
        if self.g_prefix {
            self.g_prefix = false;
            match code {
                KeyCode::Char('g') => {
                    self.go_top();
                    return Vec::new();
                }
                KeyCode::Char('j') => {
                    self.status_msg = "opening today's journal".into();
                    return vec![AppEffect::OpenTodayJournal];
                }
                KeyCode::Char('p') => {
                    self.open_new_note_modal();
                    return Vec::new();
                }
                KeyCode::Char('n') => {
                    self.set_left_focus(FocusPane::Notes);
                    return Vec::new();
                }
                KeyCode::Char('t') => {
                    self.set_left_focus(FocusPane::Tasks);
                    return Vec::new();
                }
                _ => {
                    self.status_msg = "ready".into();
                }
            }
        }

        if key.modifiers.contains(KeyModifiers::CONTROL) {
            match code {
                KeyCode::Char('d') => {
                    self.scroll_workspace_down(10);
                    return Vec::new();
                }
                KeyCode::Char('u') => {
                    self.scroll_workspace_up(10);
                    return Vec::new();
                }
                _ => {}
            }
        }

        match code {
            KeyCode::Char('q') => return vec![AppEffect::Quit],
            KeyCode::Char('?') => {
                self.mode = InputMode::Help;
                return Vec::new();
            }
            KeyCode::Char('/') => {
                self.open_search_modal();
                return Vec::new();
            }
            KeyCode::Char(':') => {
                self.command_input.clear();
                self.mode = InputMode::Command;
                return Vec::new();
            }
            KeyCode::Char('i') => {
                self.focus = FocusPane::Prompt;
                self.mode = InputMode::Insert;
                return Vec::new();
            }
            KeyCode::Char('g') => {
                self.g_prefix = true;
                self.status_msg = "g… (gg top | gp page | gj journal)".into();
                return Vec::new();
            }
            KeyCode::Char('G') => {
                self.go_bottom(today);
                return Vec::new();
            }
            KeyCode::Char('1') => {
                self.set_left_focus(FocusPane::Notes);
                return Vec::new();
            }
            KeyCode::Char('2') => {
                self.set_left_focus(FocusPane::Tasks);
                return Vec::new();
            }
            KeyCode::Char('3') => {
                self.focus = FocusPane::Workspace;
                return Vec::new();
            }
            KeyCode::Char('4') => {
                self.focus = FocusPane::Prompt;
                self.mode = InputMode::Insert;
                return Vec::new();
            }
            KeyCode::Tab => {
                self.focus = self.focus.next();
                if matches!(self.focus, FocusPane::Notes | FocusPane::Tasks) {
                    self.last_left_focus = self.focus;
                }
                return Vec::new();
            }
            KeyCode::BackTab => {
                self.focus = self.focus.prev();
                if matches!(self.focus, FocusPane::Notes | FocusPane::Tasks) {
                    self.last_left_focus = self.focus;
                }
                return Vec::new();
            }
            KeyCode::Char('v') => {
                self.main_view = self.main_view.next();
                self.focus = FocusPane::Workspace;
                return Vec::new();
            }
            KeyCode::Char('P') => {
                self.main_view = MainView::Preview;
                self.focus = FocusPane::Workspace;
                return Vec::new();
            }
            KeyCode::Char('A') => {
                self.main_view = MainView::Agent;
                self.focus = FocusPane::Workspace;
                return Vec::new();
            }
            KeyCode::Char('C') => {
                self.main_view = MainView::Calendar;
                self.focus = FocusPane::Workspace;
                return Vec::new();
            }
            KeyCode::Char('#') => {
                self.main_view = MainView::Tags;
                self.focus = FocusPane::Workspace;
                return Vec::new();
            }
            KeyCode::Char('M') => {
                return self.toggle_mouse_capture();
            }
            KeyCode::Char('r') => {
                if self.bridge_ready && self.todoist_enabled {
                    self.status_msg = "syncing & refreshing…".into();
                    return vec![
                        AppEffect::SendBridge(BridgeRequest::TodoistSync),
                        AppEffect::ReloadVault,
                    ];
                }
                self.status_msg = "refreshing…".into();
                return vec![AppEffect::ReloadVault];
            }
            KeyCode::Esc => {
                if self.selected_tag_filter.is_some() {
                    self.selected_tag_filter = None;
                    self.clamp_selections();
                    self.status_msg = "cleared tag filter".into();
                } else {
                    self.status_msg = "ready".into();
                }
                return Vec::new();
            }
            _ => {}
        }

        // Pane-specific navigation & actions
        match self.focus {
            FocusPane::Notes => self.handle_notes_pane_key(code),
            FocusPane::Tasks => self.handle_tasks_pane_key(code, today),
            FocusPane::Workspace => self.handle_workspace_pane_key(code, today),
            FocusPane::Prompt => self.handle_prompt_normal_key(code),
        }
    }

    fn handle_notes_pane_key(&mut self, code: KeyCode) -> Vec<AppEffect> {
        match code {
            KeyCode::Char('j') | KeyCode::Down => {
                let len = self.filtered_notes().len();
                if len > 0 {
                    if self.note_selected + 1 < len {
                        self.note_selected += 1;
                    } else {
                        // Lazygit-style or keep clamped; user can hit `2` or `Tab` for Tasks
                    }
                    self.preview_scroll = 0;
                    if let Some(n) = self.selected_note() {
                        self.current_file = Some(n.file_path.clone());
                    }
                }
            }
            KeyCode::Char('k') | KeyCode::Up => {
                if self.note_selected > 0 {
                    self.note_selected -= 1;
                    self.preview_scroll = 0;
                    if let Some(n) = self.selected_note() {
                        self.current_file = Some(n.file_path.clone());
                    }
                }
            }
            KeyCode::Char('l') | KeyCode::Right => {
                self.focus = FocusPane::Workspace;
            }
            KeyCode::Char('[') => {
                self.note_scope = self.note_scope.prev();
                self.note_selected = 0;
                self.preview_scroll = 0;
            }
            KeyCode::Char(']') => {
                self.note_scope = self.note_scope.next();
                self.note_selected = 0;
                self.preview_scroll = 0;
            }
            KeyCode::Char('p') => {
                self.main_view = MainView::Preview;
                self.preview_scroll = 0;
            }
            KeyCode::Char('f') => {
                self.mode = InputMode::FilterNotes;
            }
            KeyCode::Char('a') => {
                self.open_new_note_modal();
            }
            KeyCode::Char('d') => {
                if let Some(n) = self.selected_note() {
                    self.confirm_delete = Some(ConfirmTarget::Note {
                        file_path: n.file_path.clone(),
                        title: n.title.clone(),
                    });
                    self.mode = InputMode::ConfirmDelete;
                }
            }
            KeyCode::Enter | KeyCode::Char('e') => {
                if let Some(n) = self.selected_note() {
                    let fp = n.file_path.clone();
                    self.current_file = Some(fp.clone());
                    return vec![AppEffect::OpenEditor(fp)];
                }
            }
            _ => {}
        }
        Vec::new()
    }

    fn handle_tasks_pane_key(&mut self, code: KeyCode, today: NaiveDate) -> Vec<AppEffect> {
        match code {
            KeyCode::Char('j') | KeyCode::Down => {
                let len = self.filtered_tasks(today).len();
                if self.task_selected + 1 < len {
                    self.task_selected += 1;
                }
            }
            KeyCode::Char('k') | KeyCode::Up => {
                if self.task_selected > 0 {
                    self.task_selected -= 1;
                }
            }
            KeyCode::Char('l') | KeyCode::Right => {
                self.focus = FocusPane::Workspace;
            }
            KeyCode::Char('[') => {
                self.task_filter = self.task_filter.prev();
                self.task_selected = 0;
            }
            KeyCode::Char(']') => {
                self.task_filter = self.task_filter.next();
                self.task_selected = 0;
            }
            KeyCode::Char('x') | KeyCode::Char(' ') => {
                if let Some(task) = self.selected_task(today).cloned() {
                    return self.toggle_task_effects(&task);
                }
            }
            KeyCode::Char('a') => {
                let default_due = (self.task_filter == TaskFilter::Today).then_some(today);
                self.task_modal = Some(TaskModalState::new_create(default_due, today));
                self.mode = InputMode::TaskModal;
            }
            KeyCode::Char('e') => {
                if let Some(task) = self.selected_task(today).cloned() {
                    self.task_modal = Some(TaskModalState::from_task(&task, false, today));
                    self.mode = InputMode::TaskModal;
                }
            }
            KeyCode::Char('c') => {
                if let Some(task) = self.selected_task(today).cloned() {
                    self.task_modal = Some(TaskModalState::from_task(&task, true, today));
                    self.mode = InputMode::TaskModal;
                } else {
                    self.main_view = MainView::Calendar;
                    self.focus = FocusPane::Workspace;
                }
            }
            KeyCode::Char('d') => {
                if let Some(task) = self.selected_task(today) {
                    self.confirm_delete = Some(ConfirmTarget::Task {
                        id: task.id,
                        title: task.title.clone(),
                    });
                    self.mode = InputMode::ConfirmDelete;
                }
            }
            KeyCode::Enter => {
                if let Some(task) = self.selected_task(today)
                    && !task.file_path.is_empty()
                {
                    let fp = task.file_path.clone();
                    self.current_file = Some(fp.clone());
                    return vec![AppEffect::OpenEditor(fp)];
                }
            }
            _ => {}
        }
        Vec::new()
    }

    fn handle_workspace_pane_key(&mut self, code: KeyCode, today: NaiveDate) -> Vec<AppEffect> {
        if code == KeyCode::Char('h')
            && (self.main_view != MainView::Calendar || self.cal_focus_tasks)
        {
            self.focus = self.last_left_focus;
            return Vec::new();
        }

        match self.main_view {
            MainView::Agent => match code {
                KeyCode::Char('j') | KeyCode::Down => {
                    self.chat_scroll_bottom = false;
                    self.chat_scroll_offset = self.chat_scroll_offset.saturating_add(1);
                }
                KeyCode::Char('k') | KeyCode::Up => {
                    self.chat_scroll_bottom = false;
                    self.chat_scroll_offset = self.chat_scroll_offset.saturating_sub(1);
                }
                KeyCode::Char('[') => {
                    self.step_chat_selection(-1);
                }
                KeyCode::Char(']') => {
                    self.step_chat_selection(1);
                }
                KeyCode::Left | KeyCode::Char(',') => {
                    self.step_selected_ref(-1);
                }
                KeyCode::Right | KeyCode::Char('.') => {
                    self.step_selected_ref(1);
                }
                KeyCode::Char('y') | KeyCode::Char('c') => {
                    return self.copy_selected_chat_message();
                }
                KeyCode::Char('Y') => {
                    return self.copy_full_transcript();
                }
                KeyCode::Char('p') => {
                    if let Some(path) = self.current_selected_ref() {
                        self.preview_note_path(&path);
                    }
                }
                KeyCode::Char('o') | KeyCode::Enter => {
                    if let Some(path) = self.current_selected_ref() {
                        return vec![AppEffect::OpenEditor(path)];
                    }
                }
                _ => {}
            },
            MainView::Preview => match code {
                KeyCode::Char('j') | KeyCode::Down => {
                    self.preview_scroll = self.preview_scroll.saturating_add(1);
                }
                KeyCode::Char('k') | KeyCode::Up => {
                    self.preview_scroll = self.preview_scroll.saturating_sub(1);
                }
                KeyCode::Enter | KeyCode::Char('e') => {
                    if let Some(n) = self.selected_note() {
                        return vec![AppEffect::OpenEditor(n.file_path.clone())];
                    }
                }
                _ => {}
            },
            MainView::Calendar => {
                use chrono::Datelike;
                match code {
                    KeyCode::Char('t') => {
                        self.cal_cursor = today;
                        self.cal_year = today.year();
                        self.cal_month = today.month();
                        self.cal_day_task_selected = 0;
                    }
                    KeyCode::Char('[') | KeyCode::Char('H') => {
                        let (ny, nm) = shift_month(self.cal_year, self.cal_month, -1);
                        self.cal_year = ny;
                        self.cal_month = nm;
                        let day = self
                            .cal_cursor
                            .day()
                            .min(crate::calendar::days_in_month(ny, nm));
                        if let Some(d) = NaiveDate::from_ymd_opt(ny, nm, day) {
                            self.cal_cursor = d;
                        }
                        self.cal_day_task_selected = 0;
                    }
                    KeyCode::Char(']') | KeyCode::Char('L') => {
                        let (ny, nm) = shift_month(self.cal_year, self.cal_month, 1);
                        self.cal_year = ny;
                        self.cal_month = nm;
                        let day = self
                            .cal_cursor
                            .day()
                            .min(crate::calendar::days_in_month(ny, nm));
                        if let Some(d) = NaiveDate::from_ymd_opt(ny, nm, day) {
                            self.cal_cursor = d;
                        }
                        self.cal_day_task_selected = 0;
                    }
                    KeyCode::Char(' ') => {
                        if self.cal_focus_tasks {
                            if let Some(t) = self
                                .tasks_on_day(self.cal_cursor)
                                .get(self.cal_day_task_selected)
                                .copied()
                                .cloned()
                            {
                                return self.toggle_task_effects(&t);
                            }
                        } else {
                            self.cal_focus_tasks = true;
                            self.cal_day_task_selected = 0;
                        }
                    }
                    KeyCode::Char('x') => {
                        if let Some(t) = self
                            .tasks_on_day(self.cal_cursor)
                            .get(self.cal_day_task_selected)
                            .copied()
                            .cloned()
                        {
                            return self.toggle_task_effects(&t);
                        }
                    }
                    KeyCode::Char('a') => {
                        self.task_modal =
                            Some(TaskModalState::new_create(Some(self.cal_cursor), today));
                        self.mode = InputMode::TaskModal;
                    }
                    KeyCode::Char('e') => {
                        if let Some(t) = self
                            .tasks_on_day(self.cal_cursor)
                            .get(self.cal_day_task_selected)
                            .copied()
                            .cloned()
                        {
                            self.task_modal = Some(TaskModalState::from_task(&t, false, today));
                            self.mode = InputMode::TaskModal;
                        }
                    }
                    KeyCode::Char('d') => {
                        if let Some(t) = self
                            .tasks_on_day(self.cal_cursor)
                            .get(self.cal_day_task_selected)
                            .copied()
                        {
                            self.confirm_delete = Some(ConfirmTarget::Task {
                                id: t.id,
                                title: t.title.clone(),
                            });
                            self.mode = InputMode::ConfirmDelete;
                        }
                    }
                    KeyCode::Enter => {
                        if !self.cal_focus_tasks {
                            self.cal_focus_tasks = true;
                            self.cal_day_task_selected = 0;
                        } else if let Some(t) = self
                            .tasks_on_day(self.cal_cursor)
                            .get(self.cal_day_task_selected)
                            .copied()
                            && !t.file_path.is_empty()
                        {
                            return vec![AppEffect::OpenEditor(t.file_path.clone())];
                        }
                    }
                    KeyCode::Esc => {
                        if self.cal_focus_tasks {
                            self.cal_focus_tasks = false;
                        } else {
                            self.focus = self.last_left_focus;
                        }
                    }
                    KeyCode::Char('h') | KeyCode::Left if !self.cal_focus_tasks => {
                        self.move_cal_day(-1);
                    }
                    KeyCode::Char('l') | KeyCode::Right if !self.cal_focus_tasks => {
                        self.move_cal_day(1);
                    }
                    KeyCode::Char('j') | KeyCode::Down => {
                        if self.cal_focus_tasks {
                            let len = self.tasks_on_day(self.cal_cursor).len();
                            if self.cal_day_task_selected + 1 < len {
                                self.cal_day_task_selected += 1;
                            }
                        } else {
                            self.move_cal_day(7);
                        }
                    }
                    KeyCode::Char('k') | KeyCode::Up => {
                        if self.cal_focus_tasks {
                            if self.cal_day_task_selected > 0 {
                                self.cal_day_task_selected -= 1;
                            } else {
                                self.cal_focus_tasks = false;
                            }
                        } else {
                            self.move_cal_day(-7);
                        }
                    }
                    _ => {}
                }
            }
            MainView::Tags => match code {
                KeyCode::Char('j') | KeyCode::Down => {
                    if self.tag_selected + 1 < self.tags.len() {
                        self.tag_selected += 1;
                    }
                }
                KeyCode::Char('k') | KeyCode::Up => {
                    if self.tag_selected > 0 {
                        self.tag_selected -= 1;
                    }
                }
                KeyCode::Enter => {
                    if let Some(tag) = self.tags.get(self.tag_selected) {
                        let name = tag.name.clone();
                        self.selected_tag_filter = Some(name.clone());
                        self.note_scope = NoteScope::All;
                        self.clamp_selections();
                        self.focus = FocusPane::Notes;
                        self.main_view = MainView::Preview;
                        self.status_msg = format!("tag: #{name}");
                    }
                }
                _ => {}
            },
        }
        Vec::new()
    }

    fn handle_prompt_normal_key(&mut self, code: KeyCode) -> Vec<AppEffect> {
        match code {
            KeyCode::Char('h') | KeyCode::Left => self.focus = self.last_left_focus,
            KeyCode::Char('k') | KeyCode::Up => self.focus = FocusPane::Workspace,
            KeyCode::Char('i') | KeyCode::Enter => self.mode = InputMode::Insert,
            _ => {}
        }
        Vec::new()
    }

    fn handle_insert_key(&mut self, key: KeyEvent) -> Vec<AppEffect> {
        match key.code {
            KeyCode::Esc => {
                self.mode = InputMode::Normal;
                self.status_msg = "ready".into();
                Vec::new()
            }
            KeyCode::Enter => {
                let query = self.prompt_input.trim().to_string();
                if query.is_empty() {
                    return Vec::new();
                }
                self.prompt_input.clear();
                self.submit_agent_query(query)
            }
            KeyCode::Backspace => {
                self.prompt_input.pop();
                Vec::new()
            }
            KeyCode::Char(c) => {
                self.prompt_input.push(c);
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    fn handle_filter_notes_key(&mut self, key: KeyEvent) -> Vec<AppEffect> {
        let is_ctrl_j =
            key.modifiers.contains(KeyModifiers::CONTROL) && key.code == KeyCode::Char('j');
        let is_ctrl_k =
            key.modifiers.contains(KeyModifiers::CONTROL) && key.code == KeyCode::Char('k');
        match key.code {
            KeyCode::Esc => {
                self.note_filter.clear();
                self.note_selected = 0;
                self.preview_scroll = 0;
                if let Some(n) = self.selected_note() {
                    self.current_file = Some(n.file_path.clone());
                }
                self.mode = InputMode::Normal;
                Vec::new()
            }
            KeyCode::Down => {
                let len = self.filtered_notes().len();
                if self.note_selected + 1 < len {
                    self.note_selected += 1;
                    self.preview_scroll = 0;
                    if let Some(n) = self.selected_note() {
                        self.current_file = Some(n.file_path.clone());
                    }
                }
                Vec::new()
            }
            KeyCode::Up => {
                if self.note_selected > 0 {
                    self.note_selected -= 1;
                    self.preview_scroll = 0;
                    if let Some(n) = self.selected_note() {
                        self.current_file = Some(n.file_path.clone());
                    }
                }
                Vec::new()
            }
            _ if is_ctrl_j => {
                let len = self.filtered_notes().len();
                if self.note_selected + 1 < len {
                    self.note_selected += 1;
                    self.preview_scroll = 0;
                    if let Some(n) = self.selected_note() {
                        self.current_file = Some(n.file_path.clone());
                    }
                }
                Vec::new()
            }
            _ if is_ctrl_k => {
                if self.note_selected > 0 {
                    self.note_selected -= 1;
                    self.preview_scroll = 0;
                    if let Some(n) = self.selected_note() {
                        self.current_file = Some(n.file_path.clone());
                    }
                }
                Vec::new()
            }
            KeyCode::Enter => {
                let path = self.selected_note().map(|n| n.file_path.clone());
                self.mode = InputMode::Normal;
                if let Some(fp) = path {
                    vec![AppEffect::OpenEditor(fp)]
                } else {
                    Vec::new()
                }
            }
            KeyCode::Backspace => {
                self.note_filter.pop();
                self.note_selected = 0;
                self.preview_scroll = 0;
                if let Some(n) = self.selected_note() {
                    self.current_file = Some(n.file_path.clone());
                }
                Vec::new()
            }
            KeyCode::Char(c) if !key.modifiers.contains(KeyModifiers::CONTROL) => {
                self.note_filter.push(c);
                self.note_selected = 0;
                self.preview_scroll = 0;
                if let Some(n) = self.selected_note() {
                    self.current_file = Some(n.file_path.clone());
                }
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    fn handle_command_key(&mut self, key: KeyEvent, today: NaiveDate) -> Vec<AppEffect> {
        match key.code {
            KeyCode::Esc => {
                self.command_input.clear();
                self.mode = InputMode::Normal;
                Vec::new()
            }
            KeyCode::Backspace => {
                self.command_input.pop();
                if self.command_input.is_empty() {
                    self.mode = InputMode::Normal;
                }
                Vec::new()
            }
            KeyCode::Enter => {
                let raw = self.command_input.trim().to_string();
                self.command_input.clear();
                self.mode = InputMode::Normal;
                self.execute_command(&raw, today)
            }
            KeyCode::Char(c) => {
                self.command_input.push(c);
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    pub fn execute_command(&mut self, cmd: &str, today: NaiveDate) -> Vec<AppEffect> {
        let trimmed = cmd.trim().trim_start_matches(':').trim();
        if trimmed.is_empty() {
            return Vec::new();
        }
        let (verb, arg) = match trimmed.split_once(' ') {
            Some((v, a)) => (v.trim().to_ascii_lowercase(), a.trim()),
            None => (trimmed.to_ascii_lowercase(), ""),
        };
        match verb.as_str() {
            "q" | "quit" => vec![AppEffect::Quit],
            "cal" | "calendar" => {
                self.main_view = MainView::Calendar;
                self.focus = FocusPane::Workspace;
                Vec::new()
            }
            "agent" | "chat" => {
                self.main_view = MainView::Agent;
                self.focus = FocusPane::Workspace;
                Vec::new()
            }
            "preview" => {
                self.main_view = MainView::Preview;
                self.focus = FocusPane::Workspace;
                Vec::new()
            }
            "tags" => {
                self.main_view = MainView::Tags;
                self.focus = FocusPane::Workspace;
                Vec::new()
            }
            "notes" | "pages" => {
                self.note_scope = NoteScope::Pages;
                self.focus = FocusPane::Notes;
                self.clamp_selections();
                Vec::new()
            }
            "journals" => {
                self.note_scope = NoteScope::Journals;
                self.focus = FocusPane::Notes;
                self.clamp_selections();
                Vec::new()
            }
            "tasks" => {
                self.focus = FocusPane::Tasks;
                Vec::new()
            }
            "today" | "journal" => vec![AppEffect::OpenTodayJournal],
            "page" | "note" => {
                if arg.is_empty() {
                    self.open_new_note_modal();
                    Vec::new()
                } else {
                    match normalize_note_rel_path(arg, "pages") {
                        Ok(rel) => vec![AppEffect::CreateAndOpenNote(rel)],
                        Err(e) => {
                            self.status_msg = format!("invalid path: {e}");
                            Vec::new()
                        }
                    }
                }
            }
            "add" | "task" => {
                if arg.is_empty() {
                    self.task_modal = Some(TaskModalState::new_create(None, today));
                    self.mode = InputMode::TaskModal;
                    Vec::new()
                } else {
                    vec![AppEffect::CreateTask {
                        title: arg.to_string(),
                        due_date: None,
                        priority: None,
                        tags: Vec::new(),
                        recurrence: None,
                        file_path: None,
                    }]
                }
            }
            "sync" | "refresh" => {
                if self.bridge_ready {
                    self.status_msg = "syncing & reloading vault…".into();
                    vec![
                        AppEffect::SendBridge(BridgeRequest::TodoistSync),
                        AppEffect::ReloadVault,
                    ]
                } else {
                    self.status_msg = "reloading vault…".into();
                    vec![AppEffect::ReloadVault]
                }
            }
            "mouse" => {
                let target = match arg.to_ascii_lowercase().as_str() {
                    "on" | "true" | "1" | "enable" => Some(true),
                    "off" | "false" | "0" | "disable" => Some(false),
                    "" | "toggle" => Some(!self.mouse_capture),
                    _ => None,
                };
                if let Some(enabled) = target {
                    self.set_mouse_capture(enabled)
                } else {
                    self.status_msg = "usage: :mouse [on|off|toggle]".into();
                    Vec::new()
                }
            }
            "help" => {
                self.mode = InputMode::Help;
                Vec::new()
            }
            "ask" if !arg.is_empty() => self.submit_agent_query(arg.to_string()),
            _ => {
                self.status_msg = format!("unknown command: :{verb}");
                Vec::new()
            }
        }
    }

    fn handle_search_key(&mut self, key: KeyEvent) -> Vec<AppEffect> {
        let len = self.search_candidates().len();
        match key.code {
            KeyCode::Esc => {
                self.search_modal = None;
                self.mode = InputMode::Normal;
                Vec::new()
            }
            KeyCode::Down => {
                if let Some(m) = &mut self.search_modal
                    && m.selected + 1 < len
                {
                    m.selected += 1;
                }
                Vec::new()
            }
            KeyCode::Up => {
                if let Some(m) = &mut self.search_modal
                    && m.selected > 0
                {
                    m.selected -= 1;
                }
                Vec::new()
            }
            KeyCode::Char('j') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                if let Some(m) = &mut self.search_modal
                    && m.selected + 1 < len
                {
                    m.selected += 1;
                }
                Vec::new()
            }
            KeyCode::Char('k') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                if let Some(m) = &mut self.search_modal
                    && m.selected > 0
                {
                    m.selected -= 1;
                }
                Vec::new()
            }
            KeyCode::Enter => {
                let candidates = self.search_candidates();
                let sel = self.search_modal.as_ref().map(|m| m.selected).unwrap_or(0);
                let chosen = candidates.get(sel).cloned();
                self.search_modal = None;
                self.mode = InputMode::Normal;
                if let Some(hit) = chosen {
                    vec![AppEffect::OpenEditor(hit.file_path)]
                } else {
                    Vec::new()
                }
            }
            KeyCode::Backspace => {
                let query = if let Some(m) = &mut self.search_modal {
                    m.query.pop();
                    m.selected = 0;
                    m.query.clone()
                } else {
                    String::new()
                };
                if !query.is_empty() && self.bridge_ready {
                    vec![AppEffect::SendBridge(BridgeRequest::HybridSearch {
                        query,
                        limit: 12,
                    })]
                } else {
                    Vec::new()
                }
            }
            KeyCode::Char(c) => {
                let query = if let Some(m) = &mut self.search_modal {
                    m.query.push(c);
                    m.selected = 0;
                    m.query.clone()
                } else {
                    String::new()
                };
                if self.bridge_ready {
                    vec![AppEffect::SendBridge(BridgeRequest::HybridSearch {
                        query,
                        limit: 12,
                    })]
                } else {
                    Vec::new()
                }
            }
            _ => Vec::new(),
        }
    }

    fn handle_task_modal_key(&mut self, key: KeyEvent, today: NaiveDate) -> Vec<AppEffect> {
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        if ctrl && key.code == KeyCode::Char('s') {
            return self.save_task_modal();
        }
        match key.code {
            KeyCode::Esc => {
                self.task_modal = None;
                self.mode = InputMode::Normal;
                Vec::new()
            }
            KeyCode::Tab | KeyCode::Down => {
                if let Some(m) = &mut self.task_modal {
                    m.field = m.field.next();
                }
                Vec::new()
            }
            KeyCode::BackTab | KeyCode::Up => {
                if let Some(m) = &mut self.task_modal {
                    m.field = m.field.prev();
                }
                Vec::new()
            }
            KeyCode::Enter => self.save_task_modal(),
            _ => {
                let Some(m) = &mut self.task_modal else {
                    return Vec::new();
                };
                match m.field {
                    TaskField::Title => match key.code {
                        KeyCode::Backspace => {
                            m.title.pop();
                        }
                        KeyCode::Char(c) => m.title.push(c),
                        _ => {}
                    },
                    TaskField::Due => match key.code {
                        KeyCode::Backspace => {
                            m.due_date.pop();
                            if let Some(d) = parse_iso_day(&m.due_date) {
                                use chrono::Datelike;
                                m.cal_cursor = d;
                                m.cal_year = d.year();
                                m.cal_month = d.month();
                            }
                        }
                        KeyCode::Char('t') if m.due_date.is_empty() => {
                            m.set_due_day(Some(today));
                        }
                        KeyCode::Char(c) => {
                            m.due_date.push(c);
                            if let Some(d) = parse_iso_day(&m.due_date) {
                                use chrono::Datelike;
                                m.cal_cursor = d;
                                m.cal_year = d.year();
                                m.cal_month = d.month();
                            }
                        }
                        _ => {}
                    },
                    TaskField::Calendar => match key.code {
                        KeyCode::Char('h') | KeyCode::Left => m.move_calendar_cursor(-1),
                        KeyCode::Char('l') | KeyCode::Right => m.move_calendar_cursor(1),
                        KeyCode::Char('j') => m.move_calendar_cursor(7),
                        KeyCode::Char('k') => m.move_calendar_cursor(-7),
                        KeyCode::Char('[') => m.shift_calendar_month(-1),
                        KeyCode::Char(']') => m.shift_calendar_month(1),
                        KeyCode::Char('t') => m.set_due_day(Some(today)),
                        KeyCode::Char(' ') => {
                            let cur = m.cal_cursor;
                            m.set_due_day(Some(cur));
                        }
                        KeyCode::Backspace | KeyCode::Delete | KeyCode::Char('c') => {
                            m.set_due_day(None);
                        }
                        _ => {}
                    },
                    TaskField::Priority => match key.code {
                        KeyCode::Char('l') | KeyCode::Right | KeyCode::Char(' ') => {
                            m.cycle_priority(true);
                        }
                        KeyCode::Char('h') | KeyCode::Left => {
                            m.cycle_priority(false);
                        }
                        KeyCode::Char('0') | KeyCode::Backspace => m.priority = None,
                        KeyCode::Char('1') => m.priority = Some("low".into()),
                        KeyCode::Char('2') => m.priority = Some("medium".into()),
                        KeyCode::Char('3') => m.priority = Some("high".into()),
                        _ => {}
                    },
                    TaskField::Tags => match key.code {
                        KeyCode::Backspace => {
                            m.tags.pop();
                        }
                        KeyCode::Char(c) => m.tags.push(c),
                        _ => {}
                    },
                    TaskField::Recurrence => match key.code {
                        KeyCode::Backspace => {
                            m.recurrence.pop();
                        }
                        KeyCode::Char(c) => m.recurrence.push(c),
                        _ => {}
                    },
                }
                Vec::new()
            }
        }
    }

    fn save_task_modal(&mut self) -> Vec<AppEffect> {
        let Some(m) = self.task_modal.clone() else {
            return Vec::new();
        };
        let title = m.title.trim().to_string();
        if title.is_empty() {
            self.status_msg = "title required".into();
            return Vec::new();
        }
        let due = m.due_date.trim().to_string();
        let due_opt = (!due.is_empty()).then_some(due);
        let tags: Vec<String> = clean_tags(
            &m.tags
                .split(',')
                .map(|s| s.trim().to_string())
                .collect::<Vec<_>>(),
        );
        let rec = m.recurrence.trim().to_string();
        let rec_opt = (!rec.is_empty()).then_some(rec);

        self.task_modal = None;
        self.mode = InputMode::Normal;

        if let Some(id) = m.task_id {
            self.status_msg = format!("updated: {title}");
            vec![AppEffect::UpdateTask {
                id,
                title: Some(title),
                is_done: None,
                due_date: due_opt.clone(),
                clear_due: due_opt.is_none(),
                priority: m.priority.clone(),
                clear_priority: m.priority.is_none(),
                tags: Some(tags),
                recurrence: rec_opt.clone(),
                clear_recurrence: rec_opt.is_none(),
            }]
        } else {
            self.status_msg = format!("added: {title}");
            vec![AppEffect::CreateTask {
                title,
                due_date: due_opt,
                priority: m.priority,
                tags,
                recurrence: rec_opt,
                file_path: self.current_file.clone(),
            }]
        }
    }

    fn handle_new_note_modal_key(&mut self, key: KeyEvent) -> Vec<AppEffect> {
        let len = self.new_note_candidates().len();
        match key.code {
            KeyCode::Esc => {
                self.new_note_modal = None;
                self.mode = InputMode::Normal;
                Vec::new()
            }
            KeyCode::Down => {
                if let Some(m) = &mut self.new_note_modal
                    && m.selected + 1 < len
                {
                    m.selected += 1;
                }
                Vec::new()
            }
            KeyCode::Up => {
                if let Some(m) = &mut self.new_note_modal
                    && m.selected > 0
                {
                    m.selected -= 1;
                }
                Vec::new()
            }
            KeyCode::Enter => {
                let candidates: Vec<String> = self
                    .new_note_candidates()
                    .into_iter()
                    .map(|n| n.file_path.clone())
                    .collect();
                let Some(m) = self.new_note_modal.take() else {
                    self.mode = InputMode::Normal;
                    return Vec::new();
                };
                self.mode = InputMode::Normal;

                let raw_input = m.input.trim();
                if let Some(selected_path) = candidates.get(m.selected)
                    && (raw_input.is_empty()
                        || candidates.len() == 1
                        || selected_path
                            .to_ascii_lowercase()
                            .ends_with(&format!("/{}.md", raw_input.to_ascii_lowercase())))
                {
                    return vec![AppEffect::OpenEditor(selected_path.clone())];
                }
                if raw_input.is_empty() {
                    return Vec::new();
                }
                match normalize_note_rel_path(raw_input, "pages") {
                    Ok(rel) => vec![AppEffect::CreateAndOpenNote(rel)],
                    Err(e) => {
                        self.status_msg = format!("invalid path: {e}");
                        Vec::new()
                    }
                }
            }
            KeyCode::Backspace => {
                if let Some(m) = &mut self.new_note_modal {
                    m.input.pop();
                    m.selected = 0;
                }
                Vec::new()
            }
            KeyCode::Char(c) => {
                if let Some(m) = &mut self.new_note_modal {
                    m.input.push(c);
                    m.selected = 0;
                }
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    fn handle_confirm_delete_key(&mut self, key: KeyEvent) -> Vec<AppEffect> {
        match key.code {
            KeyCode::Char('y') | KeyCode::Char('Y') | KeyCode::Enter => {
                let target = self.confirm_delete.take();
                self.mode = InputMode::Normal;
                match target {
                    Some(ConfirmTarget::Note { file_path, .. }) => {
                        self.status_msg = format!("deleted {file_path}");
                        vec![AppEffect::DeleteNote { file_path }]
                    }
                    Some(ConfirmTarget::Task { id, title }) => {
                        self.status_msg = format!("deleted {title}");
                        vec![AppEffect::DeleteTask { id }]
                    }
                    None => Vec::new(),
                }
            }
            KeyCode::Char('n') | KeyCode::Char('N') | KeyCode::Esc => {
                self.confirm_delete = None;
                self.mode = InputMode::Normal;
                self.status_msg = "cancelled".into();
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    fn handle_help_key(&mut self, key: KeyEvent) -> Vec<AppEffect> {
        if matches!(
            key.code,
            KeyCode::Esc | KeyCode::Char('?') | KeyCode::Char('q') | KeyCode::Enter
        ) {
            self.mode = InputMode::Normal;
        }
        Vec::new()
    }

    fn toggle_task_effects(&mut self, task: &TaskRecord) -> Vec<AppEffect> {
        let new_done = !task.is_done;
        if let Some(t) = self.tasks.iter_mut().find(|x| x.id == task.id) {
            t.is_done = new_done;
        }
        self.clamp_selections();
        self.status_msg = if new_done {
            format!("done: {}", task.title)
        } else {
            format!("reopened: {}", task.title)
        };
        vec![AppEffect::UpdateTask {
            id: task.id,
            title: None,
            is_done: Some(new_done),
            due_date: None,
            clear_due: false,
            priority: None,
            clear_priority: false,
            tags: None,
            recurrence: None,
            clear_recurrence: false,
        }]
    }

    pub fn submit_agent_query(&mut self, query: String) -> Vec<AppEffect> {
        let ts = Local::now().format("%H:%M").to_string();
        self.chat.push(ChatMessage {
            role: ChatRole::You,
            timestamp: ts,
            text: query.clone(),
            references: Vec::new(),
        });
        self.chat_selected_msg = Some(self.chat.len() - 1);
        self.main_view = MainView::Agent;
        self.chat_scroll_bottom = true;
        self.live_tools.clear();
        self.streaming_reply_idx = None;
        self.thinking = true;
        self.status_msg = "thinking…".into();
        vec![AppEffect::SendBridge(BridgeRequest::Ask { query })]
    }

    pub fn apply_bridge_event(&mut self, ev: BridgeEvent) -> Vec<AppEffect> {
        match ev {
            BridgeEvent::Ready {
                llm_label,
                has_llm_key,
                api_running,
                todoist_enabled,
            } => {
                self.bridge_ready = true;
                self.llm_label = llm_label.clone();
                self.has_llm_key = has_llm_key;
                self.api_running = api_running;
                self.todoist_enabled = todoist_enabled;
                self.status_msg = format!("ready ({llm_label})");
                Vec::new()
            }
            BridgeEvent::AgentThinking => {
                self.thinking = true;
                Vec::new()
            }
            BridgeEvent::AgentToolCall { tool } => {
                self.thinking = false;
                self.live_tools.push(ToolTrace {
                    name: tool,
                    ok: None,
                });
                Vec::new()
            }
            BridgeEvent::AgentToolResult { tool, ok } => {
                if let Some(t) = self
                    .live_tools
                    .iter_mut()
                    .rev()
                    .find(|x| x.name == tool && x.ok.is_none())
                {
                    t.ok = Some(ok);
                }
                Vec::new()
            }
            BridgeEvent::AgentChunk { text } => {
                self.thinking = false;
                if let Some(idx) = self.streaming_reply_idx {
                    if let Some(msg) = self.chat.get_mut(idx) {
                        msg.text.push_str(&text);
                    }
                } else {
                    let ts = Local::now().format("%H:%M").to_string();
                    self.chat.push(ChatMessage {
                        role: ChatRole::Agent,
                        timestamp: ts,
                        text,
                        references: Vec::new(),
                    });
                    let idx = self.chat.len() - 1;
                    self.streaming_reply_idx = Some(idx);
                    self.chat_selected_msg = Some(idx);
                }
                self.chat_scroll_bottom = true;
                Vec::new()
            }
            BridgeEvent::AgentDone {
                reply,
                intent,
                action_text,
                action_date,
                action_time,
                action_tags,
                tool_calls: _,
                references,
            } => {
                self.thinking = false;
                self.live_tools.clear();
                let (msg_idx, final_text) = if let Some(idx) = self.streaming_reply_idx.take() {
                    if let Some(m) = self.chat.get_mut(idx) {
                        if !reply.is_empty() && (m.text.is_empty() || m.text != reply) {
                            m.text = reply.clone();
                        }
                        (Some(idx), m.text.clone())
                    } else {
                        (None, reply.clone())
                    }
                } else if !reply.is_empty() {
                    let ts = Local::now().format("%H:%M").to_string();
                    self.chat.push(ChatMessage {
                        role: ChatRole::Agent,
                        timestamp: ts,
                        text: reply.clone(),
                        references: Vec::new(),
                    });
                    (Some(self.chat.len() - 1), reply.clone())
                } else {
                    (None, String::new())
                };

                let mut msg_refs: Vec<String> = Vec::new();
                for raw in references
                    .into_iter()
                    .chain(extract_note_links(&final_text))
                {
                    let resolved = self.resolve_note_path(&raw);
                    if !resolved.is_empty() && !msg_refs.contains(&resolved) {
                        msg_refs.push(resolved.clone());
                    }
                    if !resolved.is_empty() && !self.referenced_notes.contains(&resolved) {
                        self.referenced_notes.push(resolved);
                    }
                }
                if let Some(idx) = msg_idx
                    && let Some(m) = self.chat.get_mut(idx)
                {
                    m.references = msg_refs;
                    self.chat_selected_msg = Some(idx);
                }
                if !self.referenced_notes.is_empty() {
                    self.selected_ref = self.referenced_notes.len() - 1;
                }
                self.chat_scroll_bottom = true;

                match intent.as_str() {
                    "task" if !action_text.trim().is_empty() => {
                        self.status_msg = format!("task: {}", action_text.trim());
                        let due_date = match (
                            action_date
                                .as_deref()
                                .map(str::trim)
                                .filter(|s| !s.is_empty()),
                            action_time
                                .as_deref()
                                .map(str::trim)
                                .filter(|s| !s.is_empty()),
                        ) {
                            (Some(d), Some(t)) if !d.contains('T') && !d.contains(' ') => {
                                Some(format!("{d}T{t}"))
                            }
                            (Some(d), _) => Some(d.to_string()),
                            (None, Some(t)) => Some(format!("{}T{t}", today_date())),
                            (None, None) => None,
                        };
                        vec![AppEffect::CreateTask {
                            title: action_text,
                            due_date,
                            priority: None,
                            tags: action_tags,
                            recurrence: None,
                            file_path: self.current_file.clone(),
                        }]
                    }
                    "event" if !action_text.trim().is_empty() => {
                        self.status_msg = format!("event: {}", action_text.trim());
                        vec![AppEffect::AppendJournalEvent {
                            text: action_text,
                            date: action_date,
                            time: action_time,
                            tags: action_tags,
                        }]
                    }
                    "note" if !action_text.trim().is_empty() => {
                        self.status_msg = "note saved".into();
                        let fp = self
                            .current_file
                            .clone()
                            .unwrap_or_else(|| format!("journals/{}.md", today_date()));
                        vec![AppEffect::AppendNoteLine {
                            file_path: fp,
                            text: action_text,
                            tags: action_tags,
                        }]
                    }
                    _ => {
                        self.status_msg = "ready".into();
                        Vec::new()
                    }
                }
            }
            BridgeEvent::SearchResults { query, results } => {
                if let Some(m) = &mut self.search_modal
                    && m.query.trim() == query.trim()
                {
                    m.remote_hits = results;
                }
                Vec::new()
            }
            BridgeEvent::VaultChanged { path } => {
                if self.current_file.is_none()
                    && let Some(p) = path
                    && p.ends_with(".md")
                {
                    let clean =
                        if let Some(idx) = p.find("/pages/").or_else(|| p.find("/journals/")) {
                            p[idx + 1..].to_string()
                        } else {
                            p
                        };
                    if classify_note_scope(&clean) == NoteScope::Pages
                        || clean.starts_with("journals/")
                    {
                        self.current_file = Some(clean);
                    }
                }
                vec![AppEffect::ReloadVault]
            }
            BridgeEvent::TaskApplied { op, ok, error } => {
                if ok {
                    self.status_msg = format!("task {op} ok");
                    vec![AppEffect::ReloadVault]
                } else {
                    self.status_msg = format!("task {op} err: {}", error.unwrap_or_default());
                    Vec::new()
                }
            }
            BridgeEvent::NoteApplied {
                op,
                file_path,
                ok,
                error,
            } => {
                if ok {
                    self.status_msg = format!("note {op}: {file_path}");
                    vec![AppEffect::ReloadVault]
                } else {
                    self.status_msg = format!("note {op} err: {}", error.unwrap_or_default());
                    Vec::new()
                }
            }
            BridgeEvent::Status { message } => {
                self.status_msg = message;
                Vec::new()
            }
            BridgeEvent::Error { message } => {
                self.thinking = false;
                self.live_tools.clear();
                self.streaming_reply_idx = None;
                self.status_msg = format!("error: {message}");
                let ts = Local::now().format("%H:%M").to_string();
                self.chat.push(ChatMessage {
                    role: ChatRole::System,
                    timestamp: ts,
                    text: message,
                    references: Vec::new(),
                });
                self.chat_selected_msg = Some(self.chat.len() - 1);
                Vec::new()
            }
        }
    }

    pub fn handle_mouse(
        &mut self,
        mouse: MouseEvent,
        hit_map: &UiHitMap,
        today: NaiveDate,
    ) -> Vec<AppEffect> {
        if !self.mouse_capture {
            return Vec::new();
        }
        let (x, y) = (mouse.column, mouse.row);

        match mouse.kind {
            MouseEventKind::ScrollDown => {
                if !matches!(
                    self.mode,
                    InputMode::Normal | InputMode::Insert | InputMode::FilterNotes
                ) {
                    return Vec::new();
                }
                if rect_contains(hit_map.notes_area, x, y) {
                    let len = self.filtered_notes().len();
                    if len > 0 {
                        self.note_selected = (self.note_selected + 2).min(len - 1);
                        self.preview_scroll = 0;
                        if let Some(n) = self.selected_note() {
                            self.current_file = Some(n.file_path.clone());
                        }
                    }
                } else if rect_contains(hit_map.tasks_area, x, y) {
                    let len = self.filtered_tasks(today).len();
                    if len > 0 {
                        self.task_selected = (self.task_selected + 2).min(len - 1);
                    }
                } else if rect_contains(hit_map.workspace_area, x, y) {
                    self.scroll_workspace_down(3);
                }
                Vec::new()
            }
            MouseEventKind::ScrollUp => {
                if !matches!(
                    self.mode,
                    InputMode::Normal | InputMode::Insert | InputMode::FilterNotes
                ) {
                    return Vec::new();
                }
                if rect_contains(hit_map.notes_area, x, y) {
                    self.note_selected = self.note_selected.saturating_sub(2);
                    self.preview_scroll = 0;
                    if let Some(n) = self.selected_note() {
                        self.current_file = Some(n.file_path.clone());
                    }
                } else if rect_contains(hit_map.tasks_area, x, y) {
                    self.task_selected = self.task_selected.saturating_sub(2);
                } else if rect_contains(hit_map.workspace_area, x, y) {
                    self.scroll_workspace_up(3);
                }
                Vec::new()
            }
            MouseEventKind::Down(btn @ (MouseButton::Left | MouseButton::Right)) => {
                if !matches!(self.mode, InputMode::Normal | InputMode::Insert) {
                    return Vec::new();
                }
                if let Some((_, raw_path)) = hit_map
                    .ref_links
                    .iter()
                    .rev()
                    .find(|(r, _)| rect_contains(*r, x, y))
                {
                    let resolved = self.resolve_note_path(raw_path);
                    if self.mode == InputMode::Insert {
                        self.mode = InputMode::Normal;
                    }
                    if btn == MouseButton::Right || mouse.modifiers.contains(KeyModifiers::CONTROL)
                    {
                        self.current_file = Some(resolved.clone());
                        self.status_msg = format!("opening {resolved}");
                        return vec![AppEffect::OpenEditor(resolved)];
                    }
                    self.preview_note_path(&resolved);
                    return Vec::new();
                }

                if let Some((_, action)) = hit_map
                    .actions
                    .iter()
                    .rev()
                    .find(|(r, _)| rect_contains(*r, x, y))
                {
                    match *action {
                        HitAction::ToggleMouse => return self.toggle_mouse_capture(),
                        HitAction::CopyChatMsg(idx) => {
                            if self.mode == InputMode::Insert {
                                self.mode = InputMode::Normal;
                            }
                            self.focus = FocusPane::Workspace;
                            self.chat_selected_msg = Some(idx);
                            return self.copy_chat_message(idx);
                        }
                        HitAction::SelectChatMsg(idx) => {
                            if self.mode == InputMode::Insert {
                                self.mode = InputMode::Normal;
                            }
                            self.focus = FocusPane::Workspace;
                            self.chat_selected_msg = Some(idx);
                            if let Some(m) = self.chat.get(idx) {
                                let who = match m.role {
                                    ChatRole::You => "you",
                                    ChatRole::Agent => "agent",
                                    ChatRole::System => "sys",
                                };
                                self.status_msg = format!("selected {who} #{} (y:copy)", idx + 1);
                            }
                            return Vec::new();
                        }
                        HitAction::SelectScope(scope) => {
                            self.mode = InputMode::Normal;
                            self.set_left_focus(FocusPane::Notes);
                            self.note_scope = scope;
                            self.note_selected = 0;
                            self.preview_scroll = 0;
                            return Vec::new();
                        }
                        HitAction::SelectTaskFilter(filter) => {
                            self.mode = InputMode::Normal;
                            self.set_left_focus(FocusPane::Tasks);
                            self.task_filter = filter;
                            self.task_selected = 0;
                            return Vec::new();
                        }
                        HitAction::SelectView(view) => {
                            self.mode = InputMode::Normal;
                            self.focus = FocusPane::Workspace;
                            self.main_view = view;
                            return Vec::new();
                        }
                        HitAction::SelectNoteRow(idx) => {
                            self.mode = InputMode::Normal;
                            self.set_left_focus(FocusPane::Notes);
                            let len = self.filtered_notes().len();
                            if idx < len {
                                self.note_selected = idx;
                                self.preview_scroll = 0;
                                if let Some(n) = self.selected_note() {
                                    let fp = n.file_path.clone();
                                    self.current_file = Some(fp.clone());
                                    if btn == MouseButton::Right {
                                        return vec![AppEffect::OpenEditor(fp)];
                                    }
                                }
                            }
                            return Vec::new();
                        }
                        HitAction::ToggleTaskRow(idx) => {
                            self.mode = InputMode::Normal;
                            self.set_left_focus(FocusPane::Tasks);
                            if let Some(t) = self.filtered_tasks(today).get(idx).copied().cloned() {
                                self.task_selected = idx;
                                return self.toggle_task_effects(&t);
                            }
                            return Vec::new();
                        }
                        HitAction::SelectTaskRow(idx) => {
                            self.mode = InputMode::Normal;
                            self.set_left_focus(FocusPane::Tasks);
                            let len = self.filtered_tasks(today).len();
                            if idx < len {
                                self.task_selected = idx;
                                if btn == MouseButton::Right
                                    && let Some(t) = self.filtered_tasks(today).get(idx).copied()
                                    && !t.file_path.is_empty()
                                {
                                    return vec![AppEffect::OpenEditor(t.file_path.clone())];
                                }
                            }
                            return Vec::new();
                        }
                        HitAction::FocusPane(pane) => {
                            return self.focus_pane_from_click(pane);
                        }
                    }
                }

                if rect_contains(hit_map.prompt_area, x, y) {
                    return self.focus_pane_from_click(FocusPane::Prompt);
                } else if rect_contains(hit_map.notes_area, x, y) {
                    return self.focus_pane_from_click(FocusPane::Notes);
                } else if rect_contains(hit_map.tasks_area, x, y) {
                    return self.focus_pane_from_click(FocusPane::Tasks);
                } else if rect_contains(hit_map.workspace_area, x, y) {
                    return self.focus_pane_from_click(FocusPane::Workspace);
                }
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    fn focus_pane_from_click(&mut self, pane: FocusPane) -> Vec<AppEffect> {
        match pane {
            FocusPane::Prompt => {
                self.focus = FocusPane::Prompt;
                self.mode = InputMode::Insert;
            }
            FocusPane::Notes | FocusPane::Tasks => {
                self.mode = InputMode::Normal;
                self.set_left_focus(pane);
            }
            FocusPane::Workspace => {
                self.mode = InputMode::Normal;
                self.focus = FocusPane::Workspace;
            }
        }
        Vec::new()
    }

    pub fn toggle_mouse_capture(&mut self) -> Vec<AppEffect> {
        let next = !self.mouse_capture;
        self.set_mouse_capture(next)
    }

    pub fn set_mouse_capture(&mut self, enabled: bool) -> Vec<AppEffect> {
        self.mouse_capture = enabled;
        self.status_msg = if enabled {
            "mouse clicks on (M:off for terminal select)".into()
        } else {
            "mouse off (terminal select mode; M to re-enable)".into()
        };
        vec![AppEffect::SetMouseCapture(enabled)]
    }

    pub fn resolve_note_path(&self, raw: &str) -> String {
        let cleaned = raw.trim().trim_start_matches("./").trim_start_matches('/');
        if cleaned.is_empty() {
            return String::new();
        }
        if let Some(exact) = self
            .notes
            .iter()
            .find(|n| n.file_path.eq_ignore_ascii_case(cleaned))
        {
            return exact.file_path.clone();
        }
        let target_md = if cleaned.ends_with(".md") {
            cleaned.to_string()
        } else {
            format!("{cleaned}.md")
        };
        let suffix = format!("/{target_md}");
        if let Some(by_suffix) = self.notes.iter().find(|n| {
            n.file_path.eq_ignore_ascii_case(&target_md)
                || n.file_path
                    .to_ascii_lowercase()
                    .ends_with(&suffix.to_ascii_lowercase())
                || n.filename.eq_ignore_ascii_case(&target_md)
        }) {
            return by_suffix.file_path.clone();
        }
        cleaned.to_string()
    }

    pub fn preview_note_path(&mut self, path: &str) {
        let resolved = self.resolve_note_path(path);
        if resolved.is_empty() {
            return;
        }
        if !self.referenced_notes.is_empty()
            && let Some(r_idx) = self.referenced_notes.iter().position(|r| r == &resolved)
        {
            self.selected_ref = r_idx;
        }
        if self.note_scope != NoteScope::All {
            self.note_scope = NoteScope::All;
        }
        if !self.note_filter.is_empty() {
            self.note_filter.clear();
        }
        if self.selected_tag_filter.is_some() {
            self.selected_tag_filter = None;
        }
        let notes = self.filtered_notes();
        if let Some(idx) = notes.iter().position(|n| n.file_path == resolved) {
            self.note_selected = idx;
            self.status_msg = format!("preview: {resolved} (e:nvim)");
        } else {
            self.status_msg = format!("ref: {resolved} (not in local index; o/right-click:nvim)");
        }
        self.current_file = Some(resolved);
        self.preview_scroll = 0;
        self.main_view = MainView::Preview;
        self.focus = FocusPane::Workspace;
    }

    fn current_selected_ref(&self) -> Option<String> {
        if self.referenced_notes.is_empty() {
            return None;
        }
        let idx = self.selected_ref.min(self.referenced_notes.len() - 1);
        self.referenced_notes.get(idx).cloned()
    }

    fn step_selected_ref(&mut self, delta: isize) {
        if self.referenced_notes.is_empty() {
            return;
        }
        let len = self.referenced_notes.len() as isize;
        let cur = self.selected_ref.min(self.referenced_notes.len() - 1) as isize;
        let next = (cur + delta).rem_euclid(len) as usize;
        self.selected_ref = next;
        if let Some(path) = self.referenced_notes.get(next) {
            self.status_msg = format!("ref [{}/{}]: {path} (p:preview o:nvim)", next + 1, len);
        }
    }

    fn non_empty_chat_indices(&self) -> Vec<usize> {
        self.chat
            .iter()
            .enumerate()
            .filter_map(|(i, m)| (!m.text.trim().is_empty()).then_some(i))
            .collect()
    }

    fn step_chat_selection(&mut self, delta: isize) {
        let indices = self.non_empty_chat_indices();
        if indices.is_empty() {
            return;
        }
        let pos = self
            .chat_selected_msg
            .and_then(|cur| indices.iter().position(|&i| i == cur))
            .unwrap_or(indices.len() - 1);
        let next_pos = (pos as isize + delta).clamp(0, indices.len() as isize - 1) as usize;
        let idx = indices[next_pos];
        self.chat_selected_msg = Some(idx);
        let who = match self.chat[idx].role {
            ChatRole::You => "you",
            ChatRole::Agent => "agent",
            ChatRole::System => "sys",
        };
        self.status_msg = format!("msg {}/{} ({who}, y:copy)", next_pos + 1, indices.len());
    }

    fn copy_selected_chat_message(&mut self) -> Vec<AppEffect> {
        if let Some(idx) = self.chat_selected_msg
            && let Some(m) = self.chat.get(idx)
            && !m.text.trim().is_empty()
        {
            return self.copy_chat_message(idx);
        }
        if let Some(idx) = self
            .chat
            .iter()
            .rposition(|m| m.role == ChatRole::Agent && !m.text.trim().is_empty())
        {
            return self.copy_chat_message(idx);
        }
        Vec::new()
    }

    pub fn copy_chat_message(&mut self, idx: usize) -> Vec<AppEffect> {
        let Some(msg) = self.chat.get(idx) else {
            return Vec::new();
        };
        if msg.text.trim().is_empty() {
            return Vec::new();
        }
        let who = match msg.role {
            ChatRole::You => "prompt",
            ChatRole::Agent => "reply",
            ChatRole::System => "sys",
        };
        self.status_msg = format!("copied {who} #{}", idx + 1);
        vec![AppEffect::CopyToClipboard(msg.text.clone())]
    }

    fn copy_full_transcript(&mut self) -> Vec<AppEffect> {
        let body: Vec<String> = self
            .chat
            .iter()
            .filter(|m| !m.text.trim().is_empty())
            .map(|m| {
                let who = match m.role {
                    ChatRole::You => "You",
                    ChatRole::Agent => "Agent",
                    ChatRole::System => "System",
                };
                format!("[{}] {}: {}", m.timestamp, who, m.text)
            })
            .collect();
        if body.is_empty() {
            return Vec::new();
        }
        self.status_msg = format!("copied transcript ({} msgs)", body.len());
        vec![AppEffect::CopyToClipboard(body.join("\n\n"))]
    }

    fn set_left_focus(&mut self, pane: FocusPane) {
        self.focus = pane;
        self.last_left_focus = pane;
    }

    fn open_search_modal(&mut self) {
        self.search_modal = Some(SearchState {
            query: String::new(),
            selected: 0,
            remote_hits: Vec::new(),
        });
        self.mode = InputMode::Search;
    }

    fn open_new_note_modal(&mut self) {
        self.new_note_modal = Some(NewNoteState {
            input: String::new(),
            selected: 0,
        });
        self.mode = InputMode::NewNoteModal;
    }

    fn go_top(&mut self) {
        match self.focus {
            FocusPane::Notes => {
                self.note_selected = 0;
                self.preview_scroll = 0;
                if let Some(n) = self.selected_note() {
                    self.current_file = Some(n.file_path.clone());
                }
            }
            FocusPane::Tasks => self.task_selected = 0,
            FocusPane::Workspace => match self.main_view {
                MainView::Preview => self.preview_scroll = 0,
                MainView::Tags => self.tag_selected = 0,
                MainView::Agent => {
                    self.chat_scroll_bottom = false;
                    self.chat_scroll_offset = 0;
                }
                MainView::Calendar => {}
            },
            FocusPane::Prompt => {}
        }
    }

    fn go_bottom(&mut self, today: NaiveDate) {
        match self.focus {
            FocusPane::Notes => {
                let len = self.filtered_notes().len();
                self.note_selected = len.saturating_sub(1);
                self.preview_scroll = 0;
                if let Some(n) = self.selected_note() {
                    self.current_file = Some(n.file_path.clone());
                }
            }
            FocusPane::Tasks => {
                let len = self.filtered_tasks(today).len();
                self.task_selected = len.saturating_sub(1);
            }
            FocusPane::Workspace => match self.main_view {
                MainView::Preview => {
                    let line_count = self
                        .selected_note()
                        .map(|n| n.content.lines().count())
                        .unwrap_or(0);
                    self.preview_scroll = line_count.saturating_sub(1) as u16;
                }
                MainView::Tags => {
                    self.tag_selected = self.tags.len().saturating_sub(1);
                }
                MainView::Agent => {
                    self.chat_scroll_bottom = true;
                }
                MainView::Calendar => {}
            },
            FocusPane::Prompt => {}
        }
    }

    fn scroll_workspace_down(&mut self, lines: u16) {
        match self.main_view {
            MainView::Preview => self.preview_scroll = self.preview_scroll.saturating_add(lines),
            MainView::Agent => {
                self.chat_scroll_bottom = false;
                self.chat_scroll_offset = self.chat_scroll_offset.saturating_add(lines);
            }
            _ => {}
        }
    }

    fn scroll_workspace_up(&mut self, lines: u16) {
        match self.main_view {
            MainView::Preview => self.preview_scroll = self.preview_scroll.saturating_sub(lines),
            MainView::Agent => {
                self.chat_scroll_bottom = false;
                self.chat_scroll_offset = self.chat_scroll_offset.saturating_sub(lines);
            }
            _ => {}
        }
    }

    fn move_cal_day(&mut self, delta: i64) {
        use chrono::Datelike;
        self.cal_cursor += Duration::days(delta);
        self.cal_year = self.cal_cursor.year();
        self.cal_month = self.cal_cursor.month();
        self.cal_day_task_selected = 0;
    }
}

pub fn rect_contains(r: Rect, x: u16, y: u16) -> bool {
    x >= r.x && x < r.x.saturating_add(r.width) && y >= r.y && y < r.y.saturating_add(r.height)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn test_config() -> Config {
        Config {
            project_root: PathBuf::from("."),
            active_folder: PathBuf::from("."),
            db_path: PathBuf::from("notes.db"),
            api_host: "127.0.0.1".into(),
            api_port: 8765,
            api_enabled: true,
            todoist_enabled: false,
            llm_label: "claude".into(),
            has_llm_key: true,
            mouse_capture: true,
        }
    }

    fn sample_state() -> (AppState, NaiveDate) {
        let today = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();
        let mut st = AppState::new_with_today(&test_config(), today);
        st.apply_snapshot(VaultSnapshot {
            notes: vec![
                NoteEntry {
                    filename: "arch.md".into(),
                    file_path: "pages/arch.md".into(),
                    scope: NoteScope::Pages,
                    title: "Architecture".into(),
                    content: "# Architecture\nRust TUI notes #dev".into(),
                    modified_epoch: 200,
                    tags: vec!["dev".into()],
                },
                NoteEntry {
                    filename: "2026-12-17.md".into(),
                    file_path: "journals/2026-12-17.md".into(),
                    scope: NoteScope::Journals,
                    title: "2026-12-17".into(),
                    content: "# 2026-12-17\nDaily #uni".into(),
                    modified_epoch: 100,
                    tags: vec!["uni".into()],
                },
            ],
            tasks: vec![
                TaskRecord {
                    id: 1,
                    note_id: Some(1),
                    file_path: "pages/arch.md".into(),
                    title: "Write calendar tests".into(),
                    raw_text: "[ ] Write calendar tests".into(),
                    is_done: false,
                    due_date: Some("2026-12-16".into()),
                    priority: Some("high".into()),
                    tags: vec!["dev".into()],
                    recurrence: None,
                    todoist_id: None,
                    todoist_project_name: None,
                },
                TaskRecord {
                    id: 2,
                    note_id: Some(2),
                    file_path: "journals/2026-12-17.md".into(),
                    title: "Ship Rust TUI".into(),
                    raw_text: "[ ] Ship Rust TUI".into(),
                    is_done: false,
                    due_date: Some("2026-12-17".into()),
                    priority: Some("medium".into()),
                    tags: vec!["uni".into()],
                    recurrence: None,
                    todoist_id: None,
                    todoist_project_name: None,
                },
            ],
            tags: vec![
                TagStat {
                    name: "dev".into(),
                    note_count: 1,
                    task_count: 1,
                },
                TagStat {
                    name: "uni".into(),
                    note_count: 1,
                    task_count: 1,
                },
            ],
        });
        (st, today)
    }

    fn key(code: KeyCode) -> KeyEvent {
        KeyEvent::new(code, KeyModifiers::NONE)
    }

    #[test]
    fn pane_focus_cycles_and_chords_open_journal_or_page_modal() {
        let (mut st, today) = sample_state();
        assert_eq!(st.focus, FocusPane::Notes);

        st.handle_key(key(KeyCode::Char('2')), today);
        assert_eq!(st.focus, FocusPane::Tasks);

        st.handle_key(key(KeyCode::Char('g')), today);
        assert!(st.g_prefix);
        let eff = st.handle_key(key(KeyCode::Char('j')), today);
        assert_eq!(eff, vec![AppEffect::OpenTodayJournal]);
        assert!(!st.g_prefix);

        st.handle_key(key(KeyCode::Char('g')), today);
        st.handle_key(key(KeyCode::Char('p')), today);
        assert_eq!(st.mode, InputMode::NewNoteModal);
    }

    #[test]
    fn tasks_pane_filters_toggles_and_edits_via_modal_with_calendar() {
        let (mut st, today) = sample_state();
        st.handle_key(key(KeyCode::Char('2')), today);
        assert_eq!(st.filtered_tasks(today).len(), 2);

        // Toggle selected task -> marks done and emits UpdateTask
        let eff = st.handle_key(key(KeyCode::Char('x')), today);
        assert_eq!(
            eff,
            vec![AppEffect::UpdateTask {
                id: 1,
                title: None,
                is_done: Some(true),
                due_date: None,
                clear_due: false,
                priority: None,
                clear_priority: false,
                tags: None,
                recurrence: None,
                clear_recurrence: false,
            }]
        );
        assert_eq!(st.filtered_tasks(today).len(), 1);

        // Open Edit Task Modal on remaining task (id=2), shift due date via calendar cursor
        st.handle_key(key(KeyCode::Char('c')), today);
        assert_eq!(st.mode, InputMode::TaskModal);
        assert_eq!(st.task_modal.as_ref().unwrap().field, TaskField::Calendar);
        st.handle_key(key(KeyCode::Char('l')), today); // +1 day -> 2026-12-18
        let save_eff = st.handle_key(
            KeyEvent::new(KeyCode::Char('s'), KeyModifiers::CONTROL),
            today,
        );
        assert_eq!(st.mode, InputMode::Normal);
        assert_eq!(
            save_eff,
            vec![AppEffect::UpdateTask {
                id: 2,
                title: Some("Ship Rust TUI".into()),
                is_done: None,
                due_date: Some("2026-12-18".into()),
                clear_due: false,
                priority: Some("medium".into()),
                clear_priority: false,
                tags: Some(vec!["uni".into()]),
                recurrence: None,
                clear_recurrence: true,
            }]
        );
    }

    #[test]
    fn calendar_view_navigation_and_task_creation_prefill_date() {
        let (mut st, today) = sample_state();
        st.handle_key(key(KeyCode::Char('C')), today);
        assert_eq!(st.main_view, MainView::Calendar);
        assert_eq!(st.cal_cursor, today);

        st.handle_key(key(KeyCode::Char('l')), today);
        assert_eq!(st.cal_cursor, today + Duration::days(1));

        st.handle_key(key(KeyCode::Char('a')), today);
        assert_eq!(st.mode, InputMode::TaskModal);
        assert_eq!(st.task_modal.as_ref().unwrap().due_date, "2026-12-18");
    }

    #[test]
    fn search_modal_ranks_local_notes_and_opens_selected() {
        let (mut st, today) = sample_state();
        st.handle_key(key(KeyCode::Char('/')), today);
        assert_eq!(st.mode, InputMode::Search);
        for ch in "arch".chars() {
            st.handle_key(key(KeyCode::Char(ch)), today);
        }
        let hits = st.search_candidates();
        assert_eq!(hits[0].file_path, "pages/arch.md");

        let eff = st.handle_key(key(KeyCode::Enter), today);
        assert_eq!(eff, vec![AppEffect::OpenEditor("pages/arch.md".into())]);
        assert_eq!(st.mode, InputMode::Normal);
    }

    #[test]
    fn prompt_insert_and_bridge_streaming_handle_task_intent() {
        let (mut st, today) = sample_state();
        st.handle_key(key(KeyCode::Char('i')), today);
        assert_eq!(st.mode, InputMode::Insert);
        for ch in "add task buy coffee".chars() {
            st.handle_key(key(KeyCode::Char(ch)), today);
        }
        let eff = st.handle_key(key(KeyCode::Enter), today);
        assert_eq!(
            eff,
            vec![AppEffect::SendBridge(BridgeRequest::Ask {
                query: "add task buy coffee".into()
            })]
        );
        assert_eq!(st.main_view, MainView::Agent);
        assert!(st.thinking);

        st.apply_bridge_event(BridgeEvent::AgentChunk {
            text: "Added task in ".into(),
        });
        st.apply_bridge_event(BridgeEvent::AgentChunk {
            text: "journals/2026-12-17.md".into(),
        });
        let done_eff = st.apply_bridge_event(BridgeEvent::AgentDone {
            reply: "Added task in journals/2026-12-17.md".into(),
            intent: "task".into(),
            action_text: "buy coffee".into(),
            action_date: Some("2026-12-17".into()),
            action_time: None,
            action_tags: vec!["errand".into()],
            tool_calls: vec![],
            references: vec![],
        });
        assert_eq!(
            done_eff,
            vec![AppEffect::CreateTask {
                title: "buy coffee".into(),
                due_date: Some("2026-12-17".into()),
                priority: None,
                tags: vec!["errand".into()],
                recurrence: None,
                file_path: None,
            }]
        );
        assert_eq!(st.referenced_notes, vec!["journals/2026-12-17.md"]);

        // `y` copies last agent reply
        st.handle_key(key(KeyCode::Esc), today);
        st.focus = FocusPane::Workspace;
        let copy_eff = st.handle_key(key(KeyCode::Char('y')), today);
        assert_eq!(
            copy_eff,
            vec![AppEffect::CopyToClipboard(
                "Added task in journals/2026-12-17.md".into()
            )]
        );
    }

    #[test]
    fn confirm_delete_and_commands_behave_safely() {
        let (mut st, today) = sample_state();
        st.handle_key(key(KeyCode::Char('d')), today);
        assert_eq!(st.mode, InputMode::ConfirmDelete);

        // Cancel
        st.handle_key(key(KeyCode::Char('n')), today);
        assert_eq!(st.mode, InputMode::Normal);

        // Trigger again & confirm
        st.handle_key(key(KeyCode::Char('d')), today);
        let eff = st.handle_key(key(KeyCode::Char('y')), today);
        assert_eq!(
            eff,
            vec![AppEffect::DeleteNote {
                file_path: "pages/arch.md".into()
            }]
        );

        // Command palette `:page demo`
        st.handle_key(key(KeyCode::Char(':')), today);
        for ch in "page demo".chars() {
            st.handle_key(key(KeyCode::Char(ch)), today);
        }
        let cmd_eff = st.handle_key(key(KeyCode::Enter), today);
        assert_eq!(
            cmd_eff,
            vec![AppEffect::CreateAndOpenNote("pages/demo.md".into())]
        );
    }

    #[test]
    fn tag_view_filters_vault_and_esc_clears() {
        let (mut st, today) = sample_state();
        st.handle_key(key(KeyCode::Char('#')), today);
        assert_eq!(st.main_view, MainView::Tags);
        let eff = st.handle_key(key(KeyCode::Enter), today);
        assert!(eff.is_empty());
        assert_eq!(st.selected_tag_filter.as_deref(), Some("dev"));
        assert_eq!(st.filtered_notes().len(), 1);
        assert_eq!(st.filtered_tasks(today).len(), 1);

        st.handle_key(key(KeyCode::Esc), today);
        assert!(st.selected_tag_filter.is_none());
        assert_eq!(st.filtered_notes().len(), 2);
    }

    #[test]
    fn individual_response_selection_copy_and_clickable_refs_work() {
        let (mut st, today) = sample_state();
        st.submit_agent_query("first question".into());
        st.apply_bridge_event(BridgeEvent::AgentDone {
            reply: "First answer from ./arch.md".into(),
            intent: "question".into(),
            action_text: String::new(),
            action_date: None,
            action_time: None,
            action_tags: vec![],
            tool_calls: vec![],
            references: vec!["./arch.md".into()],
        });
        st.submit_agent_query("second question".into());
        st.apply_bridge_event(BridgeEvent::AgentDone {
            reply: "Second answer".into(),
            intent: "question".into(),
            action_text: String::new(),
            action_date: None,
            action_time: None,
            action_tags: vec![],
            tool_calls: vec![],
            references: vec!["journals/2026-12-17.md".into()],
        });

        // Both references resolved cleanly & deduplicated
        assert_eq!(
            st.referenced_notes,
            vec!["pages/arch.md", "journals/2026-12-17.md"]
        );

        // Selecting individual responses via `[` / `]` copies that exact response
        st.focus = FocusPane::Workspace;
        st.main_view = MainView::Agent;
        assert_eq!(
            st.handle_key(key(KeyCode::Char('y')), today),
            vec![AppEffect::CopyToClipboard("Second answer".into())]
        );
        // Step back twice: over "second question" -> "First answer..."
        st.handle_key(key(KeyCode::Char('[')), today);
        st.handle_key(key(KeyCode::Char('[')), today);
        assert_eq!(
            st.handle_key(key(KeyCode::Char('y')), today),
            vec![AppEffect::CopyToClipboard(
                "First answer from ./arch.md".into()
            )]
        );

        // `Y` copies full transcript
        let full_copy = st.handle_key(key(KeyCode::Char('Y')), today);
        match &full_copy[0] {
            AppEffect::CopyToClipboard(txt) => {
                assert!(txt.contains("first question"));
                assert!(txt.contains("First answer"));
                assert!(txt.contains("Second answer"));
            }
            other => panic!("expected CopyToClipboard, got {other:?}"),
        }

        // Cycle ref with Left and preview with `p`
        st.handle_key(key(KeyCode::Left), today);
        st.handle_key(key(KeyCode::Char('p')), today);
        assert_eq!(st.main_view, MainView::Preview);
        assert_eq!(st.current_file.as_deref(), Some("pages/arch.md"));

        // Clickable [copy] and clickable ref links via handle_mouse
        st.main_view = MainView::Agent;
        let hit_map = UiHitMap {
            notes_area: Rect::new(0, 0, 30, 15),
            tasks_area: Rect::new(0, 15, 30, 15),
            workspace_area: Rect::new(30, 0, 70, 25),
            prompt_area: Rect::new(30, 25, 70, 4),
            actions: vec![(Rect::new(50, 3, 6, 1), HitAction::CopyChatMsg(1))],
            ref_links: vec![(Rect::new(35, 23, 18, 1), "pages/arch.md".into())],
        };
        let click_copy = st.handle_mouse(
            MouseEvent {
                kind: MouseEventKind::Down(MouseButton::Left),
                column: 51,
                row: 3,
                modifiers: KeyModifiers::NONE,
            },
            &hit_map,
            today,
        );
        assert_eq!(
            click_copy,
            vec![AppEffect::CopyToClipboard(
                "First answer from ./arch.md".into()
            )]
        );

        let click_ref_preview = st.handle_mouse(
            MouseEvent {
                kind: MouseEventKind::Down(MouseButton::Left),
                column: 36,
                row: 23,
                modifiers: KeyModifiers::NONE,
            },
            &hit_map,
            today,
        );
        assert!(click_ref_preview.is_empty());
        assert_eq!(st.main_view, MainView::Preview);
        assert_eq!(st.current_file.as_deref(), Some("pages/arch.md"));

        let click_ref_open = st.handle_mouse(
            MouseEvent {
                kind: MouseEventKind::Down(MouseButton::Right),
                column: 36,
                row: 23,
                modifiers: KeyModifiers::NONE,
            },
            &hit_map,
            today,
        );
        assert_eq!(
            click_ref_open,
            vec![AppEffect::OpenEditor("pages/arch.md".into())]
        );

        // Toggle mouse capture off via `M` and `:mouse on`
        let off_eff = st.handle_key(key(KeyCode::Char('M')), today);
        assert_eq!(off_eff, vec![AppEffect::SetMouseCapture(false)]);
        assert!(!st.mouse_capture);
        assert!(
            st.handle_mouse(
                MouseEvent {
                    kind: MouseEventKind::Down(MouseButton::Left),
                    column: 51,
                    row: 3,
                    modifiers: KeyModifiers::NONE,
                },
                &hit_map,
                today,
            )
            .is_empty()
        );

        let on_eff = st.execute_command("mouse on", today);
        assert_eq!(on_eff, vec![AppEffect::SetMouseCapture(true)]);
        assert!(st.mouse_capture);
    }

    #[test]
    fn agent_done_combines_date_and_time_and_sync_triggers_bridge() {
        let (mut st, today) = sample_state();
        st.bridge_ready = true;
        st.todoist_enabled = true;
        st.current_file = Some("pages/current.md".into());

        // AgentDone with task intent combines action_date + action_time
        let effects = st.apply_bridge_event(BridgeEvent::AgentDone {
            intent: "task".into(),
            reply: "Added task".into(),
            action_text: "call mom".into(),
            action_date: Some("2026-12-25".into()),
            action_time: Some("10:00".into()),
            action_tags: vec!["personal".into()],
            tool_calls: vec![],
            references: vec![],
        });
        assert_eq!(
            effects,
            vec![AppEffect::CreateTask {
                title: "call mom".into(),
                due_date: Some("2026-12-25T10:00".into()),
                priority: None,
                tags: vec!["personal".into()],
                recurrence: None,
                file_path: Some("pages/current.md".into()),
            }]
        );

        // :sync emits TodoistSync + ReloadVault when bridge is ready
        let sync_eff = st.execute_command("sync", today);
        assert_eq!(
            sync_eff,
            vec![
                AppEffect::SendBridge(BridgeRequest::TodoistSync),
                AppEffect::ReloadVault,
            ]
        );

        // `r` emits TodoistSync + ReloadVault when bridge_ready && todoist_enabled
        let r_eff = st.handle_key(key(KeyCode::Char('r')), today);
        assert_eq!(
            r_eff,
            vec![
                AppEffect::SendBridge(BridgeRequest::TodoistSync),
                AppEffect::ReloadVault,
            ]
        );

        // VaultChanged must not hijack an already-open note
        let vc_eff = st.apply_bridge_event(BridgeEvent::VaultChanged {
            path: Some("/vault/journals/2026-12-24.md".into()),
        });
        assert_eq!(vc_eff, vec![AppEffect::ReloadVault]);
        assert_eq!(st.current_file.as_deref(), Some("pages/current.md"));

        // When no file is open, VaultChanged may select the changed note
        st.current_file = None;
        let vc_empty_eff = st.apply_bridge_event(BridgeEvent::VaultChanged {
            path: Some("/vault/journals/2026-12-24.md".into()),
        });
        assert_eq!(vc_empty_eff, vec![AppEffect::ReloadVault]);
        assert_eq!(st.current_file.as_deref(), Some("journals/2026-12-24.md"));
    }
}
