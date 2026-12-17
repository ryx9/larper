use crate::calendar::today_date;
use crate::clipboard::copy_to_clipboard;
use crate::config::Config;
use crate::data::{
    append_event_to_journal, append_note_bullet_to_file, create_local_task, create_note_if_missing,
    delete_local_note, delete_local_task, ensure_today_journal, load_snapshot, update_local_task,
};
use crate::protocol::{BridgeEvent, BridgeRequest, parse_event_line, serialize_request};
use crate::state::{AppEffect, AppState};
use crate::theme::Theme;
use crate::ui::render;
use crossterm::event::{self, Event, KeyEvent, KeyEventKind};
use crossterm::execute;
use crossterm::terminal::{
    EnterAlternateScreen, LeaveAlternateScreen, disable_raw_mode, enable_raw_mode,
};
use ratatui::Terminal;
use ratatui::backend::CrosstermBackend;
use std::io::{self, BufRead, BufReader, BufWriter, Stdout, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CliArgs {
    pub no_api: bool,
    pub no_backend: bool,
    pub with_api: bool,
    pub show_help: bool,
    pub show_version: bool,
}

impl CliArgs {
    pub fn parse<'a, I>(args: I) -> Result<Self, String>
    where
        I: IntoIterator<Item = &'a str>,
    {
        let mut parsed = Self::default();
        for arg in args {
            match arg {
                "--no-api" => parsed.no_api = true,
                "--no-backend" => {
                    parsed.no_backend = true;
                    parsed.no_api = true;
                }
                "--with-api" => parsed.with_api = true,
                "-h" | "--help" => parsed.show_help = true,
                "-V" | "--version" => parsed.show_version = true,
                other => return Err(format!("unknown flag: {other}")),
            }
        }
        Ok(parsed)
    }

    pub fn usage() -> &'static str {
        "larper-tui [OPTIONS]\n\nOPTIONS:\n  --no-api       Disable embedded FastAPI background server\n  --no-backend   Run pure-Rust local SQLite/vault mode without Python bridge\n  --with-api     Force enable embedded FastAPI server\n  -h, --help     Show help\n  -V, --version  Show version"
    }
}

#[derive(Debug)]
enum AppEvent {
    Input(Event),
    Bridge(BridgeEvent),
    BridgeExited(String),
    Tick,
}

struct TerminalGuard {
    terminal: Terminal<CrosstermBackend<Stdout>>,
    active: bool,
}

impl TerminalGuard {
    fn enter() -> io::Result<Self> {
        enable_raw_mode()?;
        let mut stdout = io::stdout();
        if let Err(err) = execute!(stdout, EnterAlternateScreen) {
            let _ = disable_raw_mode();
            return Err(err);
        }
        let backend = CrosstermBackend::new(stdout);
        let mut terminal = match Terminal::new(backend) {
            Ok(t) => t,
            Err(err) => {
                let _ = disable_raw_mode();
                let _ = execute!(io::stdout(), LeaveAlternateScreen);
                return Err(err);
            }
        };
        if let Err(err) = terminal.clear() {
            let _ = disable_raw_mode();
            let _ = execute!(terminal.backend_mut(), LeaveAlternateScreen);
            let _ = terminal.show_cursor();
            return Err(err);
        }
        Ok(Self {
            terminal,
            active: true,
        })
    }

    fn suspend(&mut self) -> io::Result<()> {
        if self.active {
            disable_raw_mode()?;
            execute!(self.terminal.backend_mut(), LeaveAlternateScreen)?;
            self.terminal.show_cursor()?;
            self.active = false;
        }
        Ok(())
    }

    fn resume(&mut self) -> io::Result<()> {
        if !self.active {
            enable_raw_mode()?;
            execute!(self.terminal.backend_mut(), EnterAlternateScreen)?;
            self.terminal.clear()?;
            self.active = true;
        }
        Ok(())
    }
}

impl Drop for TerminalGuard {
    fn drop(&mut self) {
        if self.active {
            let _ = disable_raw_mode();
            let _ = execute!(self.terminal.backend_mut(), LeaveAlternateScreen);
            let _ = self.terminal.show_cursor();
            self.active = false;
        }
    }
}

struct BridgeProcess {
    child: Child,
    stdin: BufWriter<ChildStdin>,
    _reader_thread: JoinHandle<()>,
}

impl BridgeProcess {
    fn spawn(config: &Config, tx: Sender<AppEvent>) -> Result<Self, String> {
        let Some((program, args)) = config.resolve_python_command() else {
            return Err("python runtime not found".into());
        };

        let mut cmd = Command::new(&program);
        cmd.args(&args)
            .current_dir(&config.project_root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .env("LARPER_ROOT", &config.project_root)
            .env(
                "API_ENABLED",
                if config.api_enabled { "true" } else { "false" },
            );

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to spawn bridge: {e}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "bridge stdin unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "bridge stdout unavailable".to_string())?;

        let reader_thread = thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                match line {
                    Ok(raw) => {
                        if let Some(ev) = parse_event_line(&raw)
                            && tx.send(AppEvent::Bridge(ev)).is_err()
                        {
                            break;
                        }
                    }
                    Err(e) => {
                        let _ = tx.send(AppEvent::BridgeExited(e.to_string()));
                        return;
                    }
                }
            }
            let _ = tx.send(AppEvent::BridgeExited("bridge closed".into()));
        });

        Ok(Self {
            child,
            stdin: BufWriter::new(stdin),
            _reader_thread: reader_thread,
        })
    }

    fn send(&mut self, req: &BridgeRequest) -> Result<(), String> {
        let line = serialize_request(req).map_err(|e| e.to_string())?;
        writeln!(self.stdin, "{line}").map_err(|e| e.to_string())?;
        self.stdin.flush().map_err(|e| e.to_string())
    }
}

impl Drop for BridgeProcess {
    fn drop(&mut self) {
        let _ = self.send(&BridgeRequest::Shutdown);
        for _ in 0..10 {
            if let Ok(Some(_)) = self.child.try_wait() {
                return;
            }
            thread::sleep(Duration::from_millis(25));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub fn run(args: CliArgs) -> Result<(), String> {
    let mut config = Config::load();
    if args.no_api {
        config.api_enabled = false;
    } else if args.with_api {
        config.api_enabled = true;
    }

    let mut state = AppState::new(&config);
    state.apply_snapshot(load_snapshot(&config.active_folder, &config.db_path));
    if let Some(first_note) = state.filtered_notes().first() {
        state.current_file = Some(first_note.file_path.clone());
    }

    let theme = Theme::default();
    let mut guard = TerminalGuard::enter().map_err(|e| e.to_string())?;

    let (tx, rx): (Sender<AppEvent>, Receiver<AppEvent>) = mpsc::channel();

    // Start Python backend bridge unless --no-backend
    let mut bridge = if args.no_backend {
        state.status_msg = "local mode (--no-backend)".into();
        None
    } else {
        match BridgeProcess::spawn(&config, tx.clone()) {
            Ok(proc) => Some(proc),
            Err(err) => {
                state.status_msg = format!("local fallback ({err})");
                None
            }
        }
    };

    // Input + tick thread
    let input_tx = tx;
    let _input_thread = thread::spawn(move || {
        let tick_rate = Duration::from_millis(200);
        let mut last_tick = Instant::now();
        loop {
            let timeout = tick_rate
                .checked_sub(last_tick.elapsed())
                .unwrap_or(Duration::from_millis(10));
            if event::poll(timeout).unwrap_or(false) {
                match event::read() {
                    Ok(ev) => {
                        if input_tx.send(AppEvent::Input(ev)).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            if last_tick.elapsed() >= tick_rate {
                if input_tx.send(AppEvent::Tick).is_err() {
                    break;
                }
                last_tick = Instant::now();
            }
        }
    });

    let mut last_refresh = Instant::now();

    loop {
        guard
            .terminal
            .draw(|f| render(f, &state, &theme))
            .map_err(|e| e.to_string())?;

        let Ok(ev) = rx.recv() else {
            break;
        };

        let mut effects = Vec::new();
        match ev {
            AppEvent::Input(Event::Key(key)) => {
                if is_press_key(&key) {
                    effects.extend(state.handle_key(key, today_date()));
                }
            }
            AppEvent::Input(Event::Resize(_, _)) => {}
            AppEvent::Input(_) => {}
            AppEvent::Bridge(bev) => {
                let needs_reload = matches!(
                    bev,
                    BridgeEvent::VaultChanged { .. }
                        | BridgeEvent::TaskApplied { ok: true, .. }
                        | BridgeEvent::NoteApplied { ok: true, .. }
                );
                state.apply_bridge_event(bev);
                if needs_reload {
                    effects.push(AppEffect::ReloadVault);
                }
            }
            AppEvent::BridgeExited(_reason) => {
                state.bridge_ready = false;
                state.thinking = false;
                bridge = None;
            }
            AppEvent::Tick => {
                // Drain queued key/bridge events before redrawing, and refresh periodically
                if last_refresh.elapsed() >= Duration::from_secs(5) {
                    state.apply_snapshot(load_snapshot(&config.active_folder, &config.db_path));
                    last_refresh = Instant::now();
                }
            }
        }

        // Drain any bursts waiting in channel so scrolling & typing stay crisp
        while let Ok(queued) = rx.try_recv() {
            match queued {
                AppEvent::Input(Event::Key(key)) if is_press_key(&key) => {
                    effects.extend(state.handle_key(key, today_date()));
                }
                AppEvent::Bridge(bev) => {
                    let needs_reload = matches!(
                        bev,
                        BridgeEvent::VaultChanged { .. }
                            | BridgeEvent::TaskApplied { ok: true, .. }
                            | BridgeEvent::NoteApplied { ok: true, .. }
                    );
                    state.apply_bridge_event(bev);
                    if needs_reload {
                        effects.push(AppEffect::ReloadVault);
                    }
                }
                AppEvent::BridgeExited(_) => {
                    state.bridge_ready = false;
                    state.thinking = false;
                    bridge = None;
                }
                _ => {}
            }
        }

        let should_quit = process_effects(
            effects,
            &config,
            &mut state,
            bridge.as_mut(),
            Some(&mut guard),
        );
        if should_quit {
            break;
        }
    }

    Ok(())
}

fn is_press_key(key: &KeyEvent) -> bool {
    matches!(key.kind, KeyEventKind::Press | KeyEventKind::Repeat)
}

fn open_in_editor(
    config: &Config,
    rel_path: &str,
    guard: Option<&mut TerminalGuard>,
) -> Result<(), String> {
    let full = config.active_folder.join(rel_path);
    if !full.exists() {
        create_note_if_missing(&config.active_folder, rel_path)?;
    }
    let Some(editor) = config.resolve_editor() else {
        return Err("no $EDITOR or nvim found in PATH".into());
    };

    if let Some(g) = guard {
        g.suspend().map_err(|e| e.to_string())?;
        let status = Command::new(&editor).arg(&full).status();
        let _ = g.resume();
        match status {
            Ok(st) if st.success() => Ok(()),
            Ok(st) => Err(format!("{editor} exited with {st}")),
            Err(e) => Err(format!("failed to launch {editor}: {e}")),
        }
    } else {
        Ok(())
    }
}

fn process_effects(
    effects: Vec<AppEffect>,
    config: &Config,
    state: &mut AppState,
    mut bridge: Option<&mut BridgeProcess>,
    mut guard: Option<&mut TerminalGuard>,
) -> bool {
    let today = today_date();
    let mut need_reload = false;

    for eff in effects {
        match eff {
            AppEffect::Quit => return true,
            AppEffect::ReloadVault => {
                need_reload = true;
            }
            AppEffect::CopyToClipboard(text) => match copy_to_clipboard(&text) {
                Ok(method) => state.status_msg = format!("copied ({method})"),
                Err(e) => state.status_msg = format!("copy failed: {e}"),
            },
            AppEffect::OpenEditor(rel_path) => {
                match open_in_editor(config, &rel_path, guard.as_deref_mut()) {
                    Ok(()) => {
                        state.current_file = Some(rel_path.clone());
                        if let Some(b) = bridge.as_deref_mut()
                            && state.bridge_ready
                        {
                            let _ = b.send(&BridgeRequest::NoteParse {
                                file_path: rel_path,
                            });
                        }
                        need_reload = true;
                        state.status_msg = "ready".into();
                    }
                    Err(e) => state.status_msg = e,
                }
            }
            AppEffect::OpenTodayJournal => {
                match ensure_today_journal(&config.active_folder, today) {
                    Ok(rel) => {
                        if let Err(e) = open_in_editor(config, &rel, guard.as_deref_mut()) {
                            state.status_msg = e;
                        } else {
                            state.current_file = Some(rel.clone());
                            if let Some(b) = bridge.as_deref_mut()
                                && state.bridge_ready
                            {
                                let _ = b.send(&BridgeRequest::NoteParse { file_path: rel });
                            }
                            need_reload = true;
                            state.status_msg = "ready".into();
                        }
                    }
                    Err(e) => state.status_msg = format!("journal error: {e}"),
                }
            }
            AppEffect::CreateAndOpenNote(raw_path) => {
                match create_note_if_missing(&config.active_folder, &raw_path) {
                    Ok(full) => {
                        let rel = full
                            .strip_prefix(&config.active_folder)
                            .unwrap_or(&full)
                            .to_string_lossy()
                            .replace('\\', "/");
                        if let Err(e) = open_in_editor(config, &rel, guard.as_deref_mut()) {
                            state.status_msg = e;
                        } else {
                            state.current_file = Some(rel.clone());
                            if let Some(b) = bridge.as_deref_mut()
                                && state.bridge_ready
                            {
                                let _ = b.send(&BridgeRequest::NoteParse { file_path: rel });
                            }
                            need_reload = true;
                            state.status_msg = "ready".into();
                        }
                    }
                    Err(e) => state.status_msg = e,
                }
            }
            AppEffect::SendBridge(req) => {
                if let Some(b) = bridge.as_deref_mut() {
                    if let Err(e) = b.send(&req) {
                        state.thinking = false;
                        state.status_msg = format!("bridge error: {e}");
                    }
                } else {
                    state.thinking = false;
                    if matches!(req, BridgeRequest::Ask { .. }) {
                        state.status_msg = "agent requires Python backend".into();
                    }
                }
            }
            AppEffect::CreateTask {
                title,
                due_date,
                priority,
                tags,
                recurrence,
                file_path,
            } => {
                if let Some(b) = bridge.as_deref_mut()
                    && state.bridge_ready
                {
                    let _ = b.send(&BridgeRequest::TaskCreate {
                        title,
                        due_date,
                        priority,
                        tags,
                        recurrence,
                        file_path,
                    });
                } else {
                    match create_local_task(
                        &config.active_folder,
                        &config.db_path,
                        &title,
                        due_date.as_deref(),
                        priority.as_deref(),
                        &tags,
                        recurrence.as_deref(),
                        file_path.as_deref(),
                        today,
                    ) {
                        Ok(_) => {
                            need_reload = true;
                            state.status_msg = "task created".into();
                        }
                        Err(e) => state.status_msg = format!("create failed: {e}"),
                    }
                }
            }
            AppEffect::UpdateTask {
                id,
                title,
                is_done,
                due_date,
                clear_due,
                priority,
                clear_priority,
                tags,
                recurrence,
                clear_recurrence,
            } => {
                if let Some(b) = bridge.as_deref_mut()
                    && state.bridge_ready
                {
                    let _ = b.send(&BridgeRequest::TaskUpdate {
                        id,
                        title,
                        is_done,
                        due_date,
                        clear_due,
                        priority,
                        clear_priority,
                        tags,
                        recurrence,
                        clear_recurrence,
                    });
                } else if let Some(task) = state.tasks.iter().find(|t| t.id == id).cloned() {
                    let due_opt = if clear_due {
                        Some(None)
                    } else {
                        due_date.as_deref().map(Some)
                    };
                    let prio_opt = if clear_priority {
                        Some(None)
                    } else {
                        priority.as_deref().map(Some)
                    };
                    let rec_opt = if clear_recurrence {
                        Some(None)
                    } else {
                        recurrence.as_deref().map(Some)
                    };
                    match update_local_task(
                        &config.active_folder,
                        &config.db_path,
                        &task,
                        title.as_deref(),
                        is_done,
                        due_opt,
                        prio_opt,
                        tags.as_deref(),
                        rec_opt,
                    ) {
                        Ok(()) => {
                            need_reload = true;
                            state.status_msg = "task updated".into();
                        }
                        Err(e) => state.status_msg = format!("update failed: {e}"),
                    }
                }
            }
            AppEffect::DeleteTask { id } => {
                if let Some(b) = bridge.as_deref_mut()
                    && state.bridge_ready
                {
                    let _ = b.send(&BridgeRequest::TaskDelete { id });
                } else if let Some(task) = state.tasks.iter().find(|t| t.id == id).cloned() {
                    match delete_local_task(&config.active_folder, &config.db_path, &task) {
                        Ok(()) => {
                            need_reload = true;
                            state.status_msg = "task deleted".into();
                        }
                        Err(e) => state.status_msg = format!("delete failed: {e}"),
                    }
                }
            }
            AppEffect::DeleteNote { file_path } => {
                if let Some(b) = bridge.as_deref_mut()
                    && state.bridge_ready
                {
                    let _ = b.send(&BridgeRequest::NoteDelete { file_path });
                } else {
                    match delete_local_note(&config.active_folder, &config.db_path, &file_path) {
                        Ok(()) => {
                            need_reload = true;
                            state.status_msg = "note deleted".into();
                        }
                        Err(e) => state.status_msg = format!("delete failed: {e}"),
                    }
                }
            }
            AppEffect::AppendJournalEvent {
                text,
                date,
                time,
                tags,
            } => {
                match append_event_to_journal(
                    &config.active_folder,
                    today,
                    &text,
                    date.as_deref(),
                    time.as_deref(),
                    &tags,
                ) {
                    Ok(rel) => {
                        if let Some(b) = bridge.as_deref_mut()
                            && state.bridge_ready
                        {
                            let _ = b.send(&BridgeRequest::NoteParse { file_path: rel });
                        }
                        need_reload = true;
                        state.status_msg = "logged to journal".into();
                    }
                    Err(e) => state.status_msg = format!("log failed: {e}"),
                }
            }
            AppEffect::AppendNoteLine {
                file_path,
                text,
                tags,
            } => {
                let rel_target = PathBuf::from(&file_path)
                    .to_string_lossy()
                    .replace('\\', "/");
                match append_note_bullet_to_file(&config.active_folder, &rel_target, &text, &tags) {
                    Ok(()) => {
                        if let Some(b) = bridge.as_deref_mut()
                            && state.bridge_ready
                        {
                            let _ = b.send(&BridgeRequest::NoteParse {
                                file_path: rel_target,
                            });
                        }
                        need_reload = true;
                        state.status_msg = "noted".into();
                    }
                    Err(e) => state.status_msg = format!("note failed: {e}"),
                }
            }
        }
    }

    if need_reload {
        state.apply_snapshot(load_snapshot(&config.active_folder, &config.db_path));
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::create_local_task;
    use chrono::NaiveDate;
    use rusqlite::Connection;
    use tempfile::tempdir;

    fn test_config(root: &std::path::Path) -> Config {
        Config {
            project_root: root.to_path_buf(),
            active_folder: root.to_path_buf(),
            db_path: root.join("notes.db"),
            api_host: "127.0.0.1".into(),
            api_port: 8765,
            api_enabled: false,
            todoist_enabled: false,
            llm_label: "local".into(),
            has_llm_key: false,
        }
    }

    fn init_test_db(db_path: &std::path::Path) {
        let conn = Connection::open(db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                file_path TEXT UNIQUE NOT NULL,
                title TEXT NOT NULL,
                note_type TEXT NOT NULL,
                raw_content TEXT DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                deleted_at TEXT,
                revision INTEGER DEFAULT 1
            );
            CREATE TABLE tasks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                note_id INTEGER,
                raw_text TEXT DEFAULT '',
                title TEXT NOT NULL,
                is_done INTEGER DEFAULT 0,
                is_deleted INTEGER DEFAULT 0,
                due_date TEXT,
                priority TEXT,
                tags TEXT,
                recurrence TEXT,
                todolist_id TEXT,
                todoist_project_name TEXT,
                sync_status TEXT DEFAULT 'synced',
                revision INTEGER DEFAULT 1,
                updated_at TEXT
            );",
        )
        .unwrap();
    }

    #[test]
    fn cli_args_parse_flags_and_reject_unknown() {
        let ok = CliArgs::parse(["--no-api", "--with-api"]).unwrap();
        assert!(ok.no_api);
        assert!(ok.with_api);
        assert!(!ok.no_backend);

        let offline = CliArgs::parse(["--no-backend"]).unwrap();
        assert!(offline.no_backend);
        assert!(offline.no_api);

        let help = CliArgs::parse(["--help"]).unwrap();
        assert!(help.show_help);

        let ver = CliArgs::parse(["-V"]).unwrap();
        assert!(ver.show_version);

        assert!(CliArgs::parse(["--bogus"]).is_err());
    }

    #[test]
    fn process_effects_handles_quit_reload_and_local_crud_without_bridge() {
        let dir = tempdir().unwrap();
        let cfg = test_config(dir.path());
        init_test_db(&cfg.db_path);
        let today = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();

        let _id = create_local_task(
            &cfg.active_folder,
            &cfg.db_path,
            "Initial",
            Some("2026-12-17"),
            None,
            &[],
            None,
            None,
            today,
        )
        .unwrap();

        let mut st = AppState::new_with_today(&cfg, today);
        st.apply_snapshot(load_snapshot(&cfg.active_folder, &cfg.db_path));
        assert_eq!(st.tasks.len(), 1);
        let tid = st.tasks[0].id;

        // Update + append journal event + create new task + delete first task
        let quit = process_effects(
            vec![
                AppEffect::UpdateTask {
                    id: tid,
                    title: Some("Renamed".into()),
                    is_done: Some(true),
                    due_date: None,
                    clear_due: false,
                    priority: Some("high".into()),
                    clear_priority: false,
                    tags: None,
                    recurrence: None,
                    clear_recurrence: false,
                },
                AppEffect::CreateTask {
                    title: "Followup".into(),
                    due_date: Some("2026-12-18".into()),
                    priority: None,
                    tags: vec!["work".into()],
                    recurrence: None,
                    file_path: None,
                },
                AppEffect::AppendJournalEvent {
                    text: "Synced".into(),
                    date: Some("2026-12-17".into()),
                    time: Some("14:00".into()),
                    tags: vec!["log".into()],
                },
            ],
            &cfg,
            &mut st,
            None,
            None,
        );
        assert!(!quit);
        assert_eq!(st.tasks.len(), 2);
        assert!(st.tasks.iter().any(|t| t.title == "Renamed" && t.is_done));
        assert!(st.tasks.iter().any(|t| t.title == "Followup" && !t.is_done));

        let quit2 = process_effects(vec![AppEffect::Quit], &cfg, &mut st, None, None);
        assert!(quit2);
    }
}
