use chrono::NaiveDate;
use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use larper_tui::config::Config;
use larper_tui::data::{NoteEntry, NoteScope, TagStat, TaskRecord, VaultSnapshot};
use larper_tui::protocol::{BridgeEvent, SearchHit};
use larper_tui::state::{
    AppEffect, AppState, ChatMessage, ChatRole, FocusPane, InputMode, MainView, SearchState,
    TaskModalState, ToolTrace,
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
        llm_label: "gemini".into(),
        has_llm_key: true,
        mouse_capture: true,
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

#[derive(Clone, Copy)]
struct DemoHud<'a> {
    chapter: &'a str,
    keys: &'a str,
}

fn buffer_to_html(buf: &Buffer, title: &str, hud: Option<DemoHud<'_>>) -> String {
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

    let titlebar_html = if let Some(h) = hud {
        let key_badge = if h.keys.is_empty() {
            String::new()
        } else {
            format!(
                "<span class=\"key-label\">KEY</span><span class=\"key-pill\">{}</span>",
                escape_html(h.keys)
            )
        };
        format!(
            r#"<div class="titlebar">
  <div class="tb-left">
    <span class="dot red"></span><span class="dot yel"></span><span class="dot grn"></span>
    <span class="win-title">larper-tui</span>
    <span class="win-sub">~/vault</span>
  </div>
  <div class="tb-right">
    <span class="chapter-pill">{chapter}</span>
    {key_badge}
  </div>
</div>"#,
            chapter = escape_html(h.chapter),
        )
    } else {
        String::new()
    };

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
    background: #13141c;
    display: inline-block;
  }}
  .window {{
    background: #1a1b26;
    border: 1px solid #292e42;
    border-radius: 10px;
    overflow: hidden;
    display: inline-block;
  }}
  .titlebar {{
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 32px;
    padding: 0 14px;
    background: #16161e;
    border-bottom: 1px solid #292e42;
    font-family: "CaskaydiaMono Nerd Font", "CaskaydiaCove Nerd Font Mono", monospace;
    font-size: 12px;
    color: #a9b1d6;
    white-space: nowrap;
  }}
  .tb-left, .tb-right {{
    display: flex;
    align-items: center;
    gap: 8px;
  }}
  .dot {{
    width: 10px;
    height: 10px;
    border-radius: 50%;
    display: inline-block;
  }}
  .dot.red {{ background: #f7768e; }}
  .dot.yel {{ background: #e0af68; }}
  .dot.grn {{ background: #9ece6a; }}
  .win-title {{
    margin-left: 6px;
    color: #c0caf5;
    font-weight: 700;
  }}
  .win-sub {{
    color: #565f89;
  }}
  .chapter-pill {{
    background: #24283b;
    color: #7aa2f7;
    border: 1px solid #3b4261;
    padding: 2px 9px;
    border-radius: 999px;
    font-weight: 700;
    font-size: 11px;
  }}
  .key-label {{
    color: #565f89;
    font-size: 10px;
    letter-spacing: 0.06em;
  }}
  .key-pill {{
    background: #292e42;
    color: #73daca;
    border: 1px solid #414868;
    padding: 2px 8px;
    border-radius: 5px;
    font-weight: 700;
    font-size: 11px;
    min-width: 24px;
    text-align: center;
  }}
  .frame {{
    background: #1a1b26;
    padding: 10px 14px 12px 14px;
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
<div class="window">{titlebar_html}<div class="frame"><pre>{rows_html}</pre></div></div>
</body>
</html>
"#
    )
}

fn render_scene(
    out_dir: &Path,
    name: &str,
    state: &AppState,
    today: NaiveDate,
    hud: Option<DemoHud<'_>>,
) {
    let backend = TestBackend::new(120, 34);
    let mut term = Terminal::new(backend).unwrap();
    let theme = Theme::default();
    term.draw(|f| render_with_today(f, state, &theme, today))
        .unwrap();
    let html = buffer_to_html(term.backend().buffer(), name, hud);
    fs::write(out_dir.join(format!("{name}.html")), html).unwrap();
}

fn key(code: KeyCode) -> KeyEvent {
    KeyEvent::new(code, KeyModifiers::NONE)
}

fn ctrl(c: char) -> KeyEvent {
    KeyEvent::new(KeyCode::Char(c), KeyModifiers::CONTROL)
}

fn apply_demo_effects(state: &mut AppState, effects: Vec<AppEffect>) {
    for eff in effects {
        if let AppEffect::UpdateTask {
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
        } = eff
            && let Some(t) = state.tasks.iter_mut().find(|t| t.id == id)
        {
            if let Some(val) = title {
                t.title = val;
            }
            if let Some(done) = is_done {
                t.is_done = done;
            }
            if clear_due {
                t.due_date = None;
            } else if let Some(d) = due_date {
                t.due_date = Some(d);
            }
            if clear_priority {
                t.priority = None;
            } else if let Some(p) = priority {
                t.priority = Some(p);
            }
            if let Some(tg) = tags {
                t.tags = tg;
            }
            if clear_recurrence {
                t.recurrence = None;
            } else if let Some(r) = recurrence {
                t.recurrence = Some(r);
            }
        }
    }
}

fn send_keys(state: &mut AppState, keys: &[KeyEvent], today: NaiveDate) {
    for k in keys {
        let effs = state.handle_key(*k, today);
        apply_demo_effects(state, effs);
    }
}

fn render_demo_frames(out_dir: &Path, today: NaiveDate) {
    let mut state = base_state(today);
    state.focus = FocusPane::Notes;
    state.main_view = MainView::Preview;

    let mut manifest = String::new();
    let mut idx = 0usize;
    let mut snap = |st: &AppState, secs: f32, chapter: &str, keys: &str| {
        idx += 1;
        let name = format!("frame_{idx:03}");
        render_scene(out_dir, &name, st, today, Some(DemoHud { chapter, keys }));
        manifest.push_str(&format!("file '{name}.png'\nduration {secs:.2}\n"));
    };

    // 1. Notes & Live Filtering (`f` + Down navigation)
    let c1 = "1/6 · Notes & Live Filter";
    snap(&state, 0.90, c1, "1  Notes");
    send_keys(&mut state, &[key(KeyCode::Char('j'))], today);
    snap(&state, 0.65, c1, "j");
    send_keys(&mut state, &[key(KeyCode::Char('f'))], today);
    snap(&state, 0.35, c1, "f  Filter");
    for ch in ['r', 'a', 'g'] {
        send_keys(&mut state, &[key(KeyCode::Char(ch))], today);
        snap(&state, 0.16, c1, &format!("type '{ch}'"));
    }
    send_keys(&mut state, &[key(KeyCode::Down)], today);
    snap(&state, 0.65, c1, "↓  Preview");
    send_keys(&mut state, &[key(KeyCode::Esc)], today);
    send_keys(&mut state, &[key(KeyCode::Char('k'))], today);

    // 2. Tasks & Inline Calendar Scheduler (`x`, `]`, `c`, `Ctrl+s`)
    let c2 = "2/6 · Tasks & Schedule";
    send_keys(&mut state, &[key(KeyCode::Char('2'))], today);
    snap(&state, 0.45, c2, "2  Tasks");
    send_keys(&mut state, &[key(KeyCode::Char('j'))], today);
    snap(&state, 0.40, c2, "j");
    send_keys(&mut state, &[key(KeyCode::Char('x'))], today);
    snap(&state, 0.60, c2, "x  Done");
    send_keys(
        &mut state,
        &[
            key(KeyCode::Char(']')),
            key(KeyCode::Char(']')),
            key(KeyCode::Char(']')),
        ],
        today,
    );
    snap(&state, 0.60, c2, "]  Done tab");
    send_keys(&mut state, &[key(KeyCode::Char('x'))], today);
    send_keys(&mut state, &[key(KeyCode::Char(']'))], today);
    send_keys(&mut state, &[key(KeyCode::Char('j'))], today);

    send_keys(&mut state, &[key(KeyCode::Char('c'))], today);
    snap(&state, 0.70, c2, "c  Schedule");
    send_keys(&mut state, &[key(KeyCode::Char('l'))], today);
    snap(&state, 0.50, c2, "l  +1 day");
    send_keys(&mut state, &[key(KeyCode::Tab)], today);
    snap(&state, 0.45, c2, "Tab  Priority");
    send_keys(&mut state, &[ctrl('s')], today);
    snap(&state, 0.55, c2, "Ctrl+s  Save");

    // 3. Monthly Calendar & Tag Explorer (`C`, `#`)
    let c3 = "3/6 · Calendar & Tags";
    send_keys(&mut state, &[key(KeyCode::Char('C'))], today);
    snap(&state, 0.65, c3, "C  Calendar");
    send_keys(&mut state, &[key(KeyCode::Char('l'))], today);
    snap(&state, 0.45, c3, "l  Dec 18");
    send_keys(
        &mut state,
        &[key(KeyCode::Char('t')), key(KeyCode::Char(' '))],
        today,
    );
    snap(&state, 0.70, c3, "t + Space");

    send_keys(&mut state, &[key(KeyCode::Char('#'))], today);
    snap(&state, 0.55, c3, "#  Tags");
    send_keys(&mut state, &[key(KeyCode::Char('j'))], today);
    snap(&state, 0.40, c3, "j  #rag");
    send_keys(&mut state, &[key(KeyCode::Enter)], today);
    snap(&state, 0.55, c3, "Enter  Filter");
    send_keys(&mut state, &[key(KeyCode::Esc)], today);

    // 4. Vault-Wide Fuzzy + Hybrid Search (`/`)
    let c4 = "4/6 · Hybrid Search";
    send_keys(&mut state, &[key(KeyCode::Char('/'))], today);
    snap(&state, 0.35, c4, "/  Search");
    for ch in ['f', 'a', 'i', 's', 's'] {
        send_keys(&mut state, &[key(KeyCode::Char(ch))], today);
        snap(&state, 0.14, c4, &format!("type '{ch}'"));
    }
    state.apply_bridge_event(BridgeEvent::SearchResults {
        query: "faiss".into(),
        results: vec![SearchHit {
            title: "Hybrid RAG Pipeline".into(),
            file_path: "pages/rag-notes.md".into(),
            snippet: "FAISS + BM25 + graph expansion".into(),
            score: 0.94,
        }],
    });
    snap(&state, 0.85, c4, "Hybrid RAG");
    send_keys(&mut state, &[key(KeyCode::Esc)], today);

    // 5. Conversational Multi-Tool Agent (`i`)
    let c5 = "5/6 · Conversational Agent";
    send_keys(&mut state, &[key(KeyCode::Char('i'))], today);
    snap(&state, 0.35, c5, "i  Insert");
    let q1 = "what needs attention today?";
    for (i, ch) in q1.chars().enumerate() {
        send_keys(&mut state, &[key(KeyCode::Char(ch))], today);
        if i % 3 == 2 || i + 1 == q1.len() {
            snap(&state, 0.10, c5, "Prompting…");
        }
    }
    send_keys(&mut state, &[key(KeyCode::Enter)], today);
    state.apply_bridge_event(BridgeEvent::AgentThinking);
    snap(&state, 0.35, c5, "Enter  Ask");

    state.apply_bridge_event(BridgeEvent::AgentToolCall {
        tool: "get_todos".into(),
    });
    snap(&state, 0.28, c5, "tool: get_todos");
    state.apply_bridge_event(BridgeEvent::AgentToolResult {
        tool: "get_todos".into(),
        ok: true,
    });
    state.apply_bridge_event(BridgeEvent::AgentToolCall {
        tool: "search_notes".into(),
    });
    snap(&state, 0.28, c5, "tool: search_notes");
    state.apply_bridge_event(BridgeEvent::AgentToolResult {
        tool: "search_notes".into(),
        ok: true,
    });
    state.apply_bridge_event(BridgeEvent::AgentChunk {
        text: "You have **1 overdue** and **2 due today**:\n- Audit Todoist 429 backoff queue `due:2026-12-15` [!] #sync\n".into(),
    });
    snap(&state, 0.35, c5, "Streaming…");
    state.apply_bridge_event(BridgeEvent::AgentChunk {
        text: "- Weekly vault consistency check `due:2026-12-17` (weekly)\n- Benchmark hybrid FAISS + BM25 latency `due:2026-12-18` [!] #rag\n\nSee [[architecture]] and journals/2026-12-17.md.".into(),
    });
    state.apply_bridge_event(BridgeEvent::AgentDone {
        reply: "\
You have **1 overdue** and **2 due today**:
- Audit Todoist 429 backoff queue `due:2026-12-15` [!] #sync
- Weekly vault consistency check `due:2026-12-17` (weekly)
- Benchmark hybrid FAISS + BM25 latency `due:2026-12-18` [!] #rag

See [[architecture]] and journals/2026-12-17.md."
            .into(),
        intent: "question".into(),
        action_text: String::new(),
        action_date: None,
        action_time: None,
        action_tags: Vec::new(),
        tool_calls: vec!["get_todos".into(), "search_notes".into()],
        references: vec![
            "journals/2026-12-17.md".into(),
            "pages/architecture.md".into(),
        ],
    });
    snap(&state, 0.90, c5, "Cited refs");

    // Multi-turn conversational follow-up resolving "the first one"
    let q2 = "why is the first one queued?";
    for (i, ch) in q2.chars().enumerate() {
        send_keys(&mut state, &[key(KeyCode::Char(ch))], today);
        if i % 4 == 3 || i + 1 == q2.len() {
            snap(&state, 0.10, c5, "Follow-up…");
        }
    }
    send_keys(&mut state, &[key(KeyCode::Enter)], today);
    state.apply_bridge_event(BridgeEvent::AgentToolCall {
        tool: "get_note".into(),
    });
    snap(&state, 0.30, c5, "tool: get_note");
    state.apply_bridge_event(BridgeEvent::AgentToolResult {
        tool: "get_note".into(),
        ok: true,
    });
    state.apply_bridge_event(BridgeEvent::AgentDone {
        reply: "\
It hit a **Todoist HTTP 429** backoff window while reconciling `sync_status='pending'` tasks. Retry honors `Retry-After` without duplicating `<!-- todoist:9012 -->` — details in pages/architecture.md."
            .into(),
        intent: "question".into(),
        action_text: String::new(),
        action_date: None,
        action_time: None,
        action_tags: Vec::new(),
        tool_calls: vec!["get_note".into()],
        references: vec!["pages/architecture.md".into()],
    });
    snap(&state, 1.00, c5, "Turn memory");

    // 6. Per-Reply Copy (`y`) + Clickable Reference Jump (`p`)
    let c6 = "6/6 · Copy & Clickable Refs";
    send_keys(&mut state, &[key(KeyCode::Esc)], today);
    send_keys(&mut state, &[key(KeyCode::Char('3'))], today);
    snap(&state, 0.45, c6, "3  Workspace");
    send_keys(&mut state, &[key(KeyCode::Char('y'))], today);
    snap(&state, 0.80, c6, "y  Copy reply");
    send_keys(&mut state, &[key(KeyCode::Right)], today);
    snap(&state, 0.50, c6, "→  Select ref");
    send_keys(&mut state, &[key(KeyCode::Char('p'))], today);
    snap(&state, 1.50, c6, "p  Preview ref");

    // Final duplicate entry required by ffmpeg concat demuxer to hold last frame duration
    manifest.push_str(&format!("file 'frame_{idx:03}.png'\n"));
    fs::write(out_dir.join("frames.txt"), manifest).unwrap();
    println!("Rendered {idx} demo frames into {}", out_dir.display());
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let today = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();

    if args.get(1).map(String::as_str) == Some("--demo") {
        let out_dir = args
            .get(2)
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/tmp/larper_demo"));
        fs::create_dir_all(&out_dir).unwrap();
        render_demo_frames(&out_dir, today);
        return;
    }

    let out_dir = args
        .get(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("docs/screenshots"));
    fs::create_dir_all(&out_dir).unwrap();

    // 1. Main Preview workspace
    let mut preview_state = base_state(today);
    preview_state.focus = FocusPane::Notes;
    preview_state.main_view = MainView::Preview;
    render_scene(&out_dir, "tui-preview", &preview_state, today, None);

    // 2. Calendar + day task scheduler
    let mut cal_state = base_state(today);
    cal_state.focus = FocusPane::Workspace;
    cal_state.main_view = MainView::Calendar;
    render_scene(&out_dir, "tui-calendar", &cal_state, today, None);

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
    render_scene(&out_dir, "tui-task-modal", &modal_state, today, None);

    // 4. Agent conversation + tool traces + [copy] + clickable refs
    let mut agent_state = base_state(today);
    agent_state.focus = FocusPane::Workspace;
    agent_state.main_view = MainView::Agent;
    agent_state.chat = vec![
        ChatMessage {
            role: ChatRole::You,
            timestamp: "13:05".into(),
            text: "what needs attention today?".into(),
            references: Vec::new(),
        },
        ChatMessage {
            role: ChatRole::Agent,
            timestamp: "13:05".into(),
            text: "\
You have **1 overdue** and **2 due today**:
- Audit Todoist 429 backoff queue `due:2026-12-15` [!] #sync
- Benchmark hybrid FAISS + BM25 latency `due:2026-12-17` [!] #rag
- Weekly vault consistency check `due:2026-12-17` (weekly)

See [[architecture]] and journals/2026-12-17.md."
                .into(),
            references: vec![
                "journals/2026-12-17.md".into(),
                "pages/architecture.md".into(),
            ],
        },
    ];
    agent_state.chat_selected_msg = Some(1);
    agent_state.live_tools = vec![
        ToolTrace {
            name: "get_todos".into(),
            ok: Some(true),
        },
        ToolTrace {
            name: "search_notes".into(),
            ok: Some(true),
        },
    ];
    agent_state.referenced_notes = vec![
        "journals/2026-12-17.md".into(),
        "pages/architecture.md".into(),
    ];
    render_scene(&out_dir, "tui-agent", &agent_state, today, None);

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
    render_scene(&out_dir, "tui-search", &search_state, today, None);

    println!("Rendered HTML frames into {}", out_dir.display());
}
