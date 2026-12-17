use chrono::NaiveDate;
use larper_tui::config::Config;
use larper_tui::data::{NoteEntry, NoteScope, TagStat, TaskRecord, VaultSnapshot};
use larper_tui::protocol::SearchHit;
use larper_tui::state::{
    AppState, ChatMessage, ChatRole, FocusPane, InputMode, MainView, SearchState, TaskModalState,
    ToolTrace,
};
use larper_tui::theme::Theme;
use larper_tui::ui::render_with_today;
use ratatui::Terminal;
use ratatui::backend::TestBackend;
use ratatui::buffer::Buffer;
use ratatui::style::{Color, Modifier, Style};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn sample_snapshot() -> VaultSnapshot {
    VaultSnapshot {
        notes: vec![
            NoteEntry {
                filename: "2026-12-17.md".into(),
                file_path: "journals/2026-12-17.md".into(),
                scope: NoteScope::Journals,
                title: "2026-12-17".into(),
                content: "\
# 2026-12-17

## Focus
- Ship Rust `ratatui` TUI with `nvim` / `lazygit` layout #rust #tui
- Verify zero-duplication Todoist + Markdown sync #sync

## Tasks
- [ ] Benchmark hybrid FAISS + BM25 latency due:2026-12-17 [!] #rag #perf
- [ ] Review Tailscale Serve auth token rotation due:2026-12-18 #mobile
- [x] Pause stdin reader thread while nvim runs #tui

## Notes
See [[architecture]] and `src/TUI/bridge.py` for the NDJSON protocol.
> Keep terminal palette strictly native ANSI 16.
"
                .into(),
                modified_epoch: 1_797_500_000,
                tags: vec!["rust".into(), "tui".into(), "rag".into(), "sync".into()],
            },
            NoteEntry {
                filename: "architecture.md".into(),
                file_path: "pages/architecture.md".into(),
                scope: NoteScope::Pages,
                title: "Architecture".into(),
                content: "\
# Architecture

LARPer pairs a native Rust terminal frontend with a local Python worker core.

```text
larper-tui (Rust) <--NDJSON--> bridge.py (Python)
     |                               |
  SQLite / .md                 Watchdog / FAISS / Agent
```
"
                .into(),
                modified_epoch: 1_797_490_000,
                tags: vec!["architecture".into(), "rust".into()],
            },
            NoteEntry {
                filename: "mobile-companion.md".into(),
                file_path: "pages/mobile-companion.md".into(),
                scope: NoteScope::Pages,
                title: "Android Companion & Widgets".into(),
                content: "\
# Android Companion

Expo React Native client synced over private Tailscale Serve HTTPS.
"
                .into(),
                modified_epoch: 1_797_480_000,
                tags: vec!["mobile".into(), "android".into()],
            },
            NoteEntry {
                filename: "2026-12-16.md".into(),
                file_path: "journals/2026-12-16.md".into(),
                scope: NoteScope::Journals,
                title: "2026-12-16".into(),
                content: "# 2026-12-16\n\n- [x] Publish v1.0.8 mobile widget updates\n".into(),
                modified_epoch: 1_797_400_000,
                tags: vec!["mobile".into()],
            },
            NoteEntry {
                filename: "rag-notes.md".into(),
                file_path: "pages/rag-notes.md".into(),
                scope: NoteScope::Pages,
                title: "Hybrid RAG Pipeline".into(),
                content: "# Hybrid RAG Pipeline\n\nFAISS + BM25 + graph expansion.\n".into(),
                modified_epoch: 1_797_300_000,
                tags: vec!["rag".into()],
            },
        ],
        tasks: vec![
            TaskRecord {
                id: 1,
                note_id: Some(1),
                file_path: "journals/2026-12-15.md".into(),
                title: "Audit Todoist 429 backoff queue".into(),
                raw_text: "- [ ] Audit Todoist 429 backoff queue due:2026-12-15".into(),
                is_done: false,
                due_date: Some("2026-12-15".into()),
                priority: Some("high".into()),
                tags: vec!["sync".into()],
                recurrence: None,
                todoist_id: Some("9012".into()),
                todoist_project_name: Some("LARPer".into()),
            },
            TaskRecord {
                id: 2,
                note_id: Some(1),
                file_path: "journals/2026-12-17.md".into(),
                title: "Benchmark hybrid FAISS + BM25 latency".into(),
                raw_text: "- [ ] Benchmark hybrid FAISS + BM25 latency due:2026-12-17".into(),
                is_done: false,
                due_date: Some("2026-12-17".into()),
                priority: Some("high".into()),
                tags: vec!["rag".into(), "perf".into()],
                recurrence: None,
                todoist_id: None,
                todoist_project_name: None,
            },
            TaskRecord {
                id: 3,
                note_id: Some(1),
                file_path: "journals/2026-12-17.md".into(),
                title: "Weekly vault consistency check".into(),
                raw_text: "- [ ] Weekly vault consistency check due:2026-12-17".into(),
                is_done: false,
                due_date: Some("2026-12-17".into()),
                priority: Some("medium".into()),
                tags: vec!["ops".into()],
                recurrence: Some("weekly".into()),
                todoist_id: None,
                todoist_project_name: None,
            },
            TaskRecord {
                id: 4,
                note_id: Some(1),
                file_path: "journals/2026-12-17.md".into(),
                title: "Review Tailscale Serve token rotation".into(),
                raw_text: "- [ ] Review Tailscale Serve token rotation due:2026-12-18".into(),
                is_done: false,
                due_date: Some("2026-12-18".into()),
                priority: Some("medium".into()),
                tags: vec!["mobile".into()],
                recurrence: None,
                todoist_id: None,
                todoist_project_name: None,
            },
            TaskRecord {
                id: 5,
                note_id: Some(2),
                file_path: "pages/architecture.md".into(),
                title: "Document REST sync endpoints".into(),
                raw_text: "- [ ] Document REST sync endpoints due:2026-12-21".into(),
                is_done: false,
                due_date: Some("2026-12-21".into()),
                priority: Some("low".into()),
                tags: vec!["docs".into()],
                recurrence: None,
                todoist_id: None,
                todoist_project_name: None,
            },
            TaskRecord {
                id: 6,
                note_id: Some(1),
                file_path: "journals/2026-12-17.md".into(),
                title: "Pause stdin reader thread while nvim runs".into(),
                raw_text: "- [x] Pause stdin reader thread while nvim runs".into(),
                is_done: true,
                due_date: Some("2026-12-17".into()),
                priority: None,
                tags: vec!["tui".into()],
                recurrence: None,
                todoist_id: None,
                todoist_project_name: None,
            },
        ],
        tags: vec![
            TagStat {
                name: "rust".into(),
                note_count: 2,
                task_count: 0,
            },
            TagStat {
                name: "rag".into(),
                note_count: 2,
                task_count: 1,
            },
            TagStat {
                name: "mobile".into(),
                note_count: 2,
                task_count: 1,
            },
            TagStat {
                name: "sync".into(),
                note_count: 1,
                task_count: 1,
            },
        ],
    }
}

fn base_state(today: NaiveDate) -> AppState {
    let cfg = Config {
        project_root: PathBuf::from("."),
        active_folder: PathBuf::from("."),
        db_path: PathBuf::from("notes.db"),
        api_host: "127.0.0.1".into(),
        api_port: 8765,
        api_enabled: true,
        todoist_enabled: true,
        llm_label: "claude".into(),
        has_llm_key: true,
    };
    let mut st = AppState::new_with_today(&cfg, today);
    st.apply_snapshot(sample_snapshot());
    st.current_file = Some("journals/2026-12-17.md".into());
    st
}

fn ansi_hex(color: Color, default_hex: &str) -> &str {
    match color {
        Color::Reset => default_hex,
        Color::Black => "#15161e",
        Color::Red => "#f7768e",
        Color::Green => "#9ece6a",
        Color::Yellow => "#e0af68",
        Color::Blue => "#7aa2f7",
        Color::Magenta => "#bb9af7",
        Color::Cyan => "#7dcfff",
        Color::Gray => "#a9b1d6",
        Color::DarkGray => "#565f89",
        Color::LightRed => "#ff9e64",
        Color::LightGreen => "#73daca",
        Color::LightYellow => "#e0af68",
        Color::LightBlue => "#7aa2f7",
        Color::LightMagenta => "#bb9af7",
        Color::LightCyan => "#b4f9f8",
        Color::White => "#c0caf5",
        Color::Rgb(_, _, _) | Color::Indexed(_) => default_hex,
    }
}

fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
    out
}

fn style_css(style: Style) -> String {
    let reversed = style.add_modifier.contains(Modifier::REVERSED);
    let mut fg = ansi_hex(style.fg.unwrap_or(Color::Reset), "#c0caf5");
    let mut bg = ansi_hex(style.bg.unwrap_or(Color::Reset), "#1a1b26");
    if reversed {
        std::mem::swap(&mut fg, &mut bg);
    }
    let mut css = format!("color:{fg};background:{bg};");
    if style.add_modifier.contains(Modifier::BOLD) {
        css.push_str("font-weight:700;");
    }
    if style.add_modifier.contains(Modifier::DIM) {
        css.push_str("opacity:0.62;");
    }
    if style.add_modifier.contains(Modifier::ITALIC) {
        css.push_str("font-style:italic;");
    }
    let underline = style.add_modifier.contains(Modifier::UNDERLINED);
    let strike = style.add_modifier.contains(Modifier::CROSSED_OUT);
    if underline && strike {
        css.push_str("text-decoration:underline line-through;");
    } else if underline {
        css.push_str("text-decoration:underline;");
    } else if strike {
        css.push_str("text-decoration:line-through;");
    }
    css
}

fn buffer_to_html(buf: &Buffer, title: &str) -> String {
    let mut rows_html = String::new();
    for y in 0..buf.area.height {
        let mut x = 0;
        while x < buf.area.width {
            let start_style = buf[(x, y)].style();
            let mut text = String::new();
            while x < buf.area.width && buf[(x, y)].style() == start_style {
                text.push_str(buf[(x, y)].symbol());
                x += 1;
            }
            let css = style_css(start_style);
            rows_html.push_str(&format!(
                "<span style=\"{css}\">{}</span>",
                escape_html(&text)
            ));
        }
        rows_html.push('\n');
    }

    format!(
        r#"<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>{title}</title>
<style>
  html, body {{
    margin: 0;
    padding: 0;
    background: #1a1b26;
    display: inline-block;
  }}
  .frame {{
    background: #1a1b26;
    padding: 12px 14px;
    border-radius: 8px;
  }}
  pre {{
    margin: 0;
    font-family: "CaskaydiaMono Nerd Font", "CaskaydiaCove Nerd Font Mono", monospace;
    font-size: 14px;
    line-height: 1.15;
    white-space: pre;
    font-variant-ligatures: none;
  }}
</style>
</head>
<body>
<div class="frame"><pre>{rows_html}</pre></div>
</body>
</html>
"#
    )
}

fn render_scene(out_dir: &Path, name: &str, state: &AppState, today: NaiveDate) {
    let backend = TestBackend::new(120, 34);
    let mut term = Terminal::new(backend).unwrap();
    let theme = Theme::default();
    term.draw(|f| render_with_today(f, state, &theme, today))
        .unwrap();
    let html = buffer_to_html(term.backend().buffer(), name);
    fs::write(out_dir.join(format!("{name}.html")), html).unwrap();
}

fn main() {
    let out_dir = env::args()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("docs/screenshots"));
    fs::create_dir_all(&out_dir).unwrap();

    let today = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();

    // 1. Main Preview workspace
    let mut preview_state = base_state(today);
    preview_state.focus = FocusPane::Notes;
    preview_state.main_view = MainView::Preview;
    render_scene(&out_dir, "tui-preview", &preview_state, today);

    // 2. Calendar + day task scheduler
    let mut cal_state = base_state(today);
    cal_state.focus = FocusPane::Workspace;
    cal_state.main_view = MainView::Calendar;
    render_scene(&out_dir, "tui-calendar", &cal_state, today);

    // 3. Task & Calendar Edit Modal
    let mut modal_state = base_state(today);
    modal_state.focus = FocusPane::Tasks;
    modal_state.task_selected = 1;
    modal_state.mode = InputMode::TaskModal;
    modal_state.task_modal = Some(TaskModalState::from_task(
        &modal_state.tasks[1],
        true,
        today,
    ));
    render_scene(&out_dir, "tui-task-modal", &modal_state, today);

    // 4. Agent conversation + tool traces
    let mut agent_state = base_state(today);
    agent_state.focus = FocusPane::Prompt;
    agent_state.main_view = MainView::Agent;
    agent_state.chat = vec![
        ChatMessage {
            role: ChatRole::You,
            timestamp: "13:05".into(),
            text: "what needs attention today?".into(),
        },
        ChatMessage {
            role: ChatRole::Agent,
            timestamp: "13:05".into(),
            text: "\
You have **1 overdue** and **2 due today**:
- Audit Todoist 429 backoff queue `due:2026-12-15` [!] #sync
- Benchmark hybrid FAISS + BM25 latency `due:2026-12-17` [!] #rag
- Weekly vault consistency check `due:2026-12-17` (weekly)

Logged findings in journals/2026-12-17.md."
                .into(),
        },
    ];
    agent_state.live_tools = vec![
        ToolTrace {
            name: "list_tasks".into(),
            ok: Some(true),
        },
        ToolTrace {
            name: "hybrid_search".into(),
            ok: Some(true),
        },
    ];
    agent_state.referenced_notes = vec![
        "journals/2026-12-17.md".into(),
        "pages/architecture.md".into(),
    ];
    render_scene(&out_dir, "tui-agent", &agent_state, today);

    // 5. Telescope-style Vault Search modal
    let mut search_state = base_state(today);
    search_state.mode = InputMode::Search;
    search_state.search_modal = Some(SearchState {
        query: "faiss".into(),
        selected: 0,
        remote_hits: vec![SearchHit {
            title: "Hybrid RAG Pipeline".into(),
            file_path: "pages/rag-notes.md".into(),
            snippet: "FAISS + BM25 + graph expansion".into(),
            score: 0.94,
        }],
    });
    render_scene(&out_dir, "tui-search", &search_state, today);

    println!("Rendered HTML frames into {}", out_dir.display());
}
