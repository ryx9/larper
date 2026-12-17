use crate::calendar::{
    DueUrgency, build_day_markers, build_month_grid, format_due_badge, format_iso_day, month_title,
    today_date,
};
use crate::markdown::render_markdown_lines;
use crate::state::{
    AppState, ChatRole, ConfirmTarget, FocusPane, InputMode, MainView, TaskField, TaskFilter,
    TaskModalState,
};
use crate::theme::Theme;
use chrono::{Datelike, NaiveDate};
use ratatui::Frame;
use ratatui::layout::{Constraint, Direction, Layout, Position, Rect};
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{
    Block, BorderType, Borders, Clear, List, ListItem, ListState, Paragraph, Wrap,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UiAreas {
    pub notes: Rect,
    pub tasks: Rect,
    pub workspace: Rect,
    pub prompt: Rect,
    pub statusline: Rect,
}

/// Compute the responsive nvim/lazygit grid layout.
pub fn compute_layout(area: Rect, prompt_lines: u16) -> UiAreas {
    let prompt_h = prompt_lines.clamp(3, 5);
    let status_h = u16::from(area.height >= 4);

    let outer = Layout::default()
        .direction(Direction::Vertical)
        .constraints([Constraint::Min(3), Constraint::Length(status_h)])
        .split(area);

    let body = outer[0];
    let statusline = outer[1];

    // Narrow terminals stack cleanly without collapsing panes to zero width.
    if body.width < 60 {
        let vertical = Layout::default()
            .direction(Direction::Vertical)
            .constraints([
                Constraint::Percentage(26),
                Constraint::Percentage(26),
                Constraint::Min(5),
                Constraint::Length(prompt_h.min(body.height.saturating_sub(6).max(3))),
            ])
            .split(body);
        return UiAreas {
            notes: vertical[0],
            tasks: vertical[1],
            workspace: vertical[2],
            prompt: vertical[3],
            statusline,
        };
    }

    let left_pct = if body.width >= 140 { 30 } else { 34 };
    let cols = Layout::default()
        .direction(Direction::Horizontal)
        .constraints([Constraint::Percentage(left_pct), Constraint::Min(24)])
        .split(body);

    let left_rows = Layout::default()
        .direction(Direction::Vertical)
        .constraints([Constraint::Percentage(50), Constraint::Percentage(50)])
        .split(cols[0]);

    let max_prompt = body.height.saturating_sub(6).max(3);
    let right_rows = Layout::default()
        .direction(Direction::Vertical)
        .constraints([
            Constraint::Min(5),
            Constraint::Length(prompt_h.min(max_prompt)),
        ])
        .split(cols[1]);

    UiAreas {
        notes: left_rows[0],
        tasks: left_rows[1],
        workspace: right_rows[0],
        prompt: right_rows[1],
        statusline,
    }
}

pub fn render(frame: &mut Frame, state: &AppState, theme: &Theme) {
    render_with_today(frame, state, theme, today_date());
}

pub fn render_with_today(frame: &mut Frame, state: &AppState, theme: &Theme, today: NaiveDate) {
    let area = frame.area();
    if area.width == 0 || area.height == 0 {
        return;
    }

    // Fill background strictly with terminal default (Color::Reset)
    frame.render_widget(Block::default().style(theme.base()), area);

    let prompt_lines = (state.prompt_input.lines().count().max(1) as u16) + 2;
    let areas = compute_layout(area, prompt_lines);

    render_notes_pane(frame, state, theme, areas.notes);
    render_tasks_pane(frame, state, theme, areas.tasks, today);
    render_workspace_pane(frame, state, theme, areas.workspace, today);
    render_prompt_pane(frame, state, theme, areas.prompt);
    render_statusline(frame, state, theme, areas.statusline, today);

    // Command bar sits directly over the prompt bottom / statusline edge
    if state.mode == InputMode::Command {
        render_command_bar(frame, state, theme, area);
    }

    match state.mode {
        InputMode::Search => render_search_modal(frame, state, theme, area),
        InputMode::TaskModal => render_task_modal(frame, state, theme, area, today),
        InputMode::NewNoteModal => render_new_note_modal(frame, state, theme, area),
        InputMode::ConfirmDelete => render_confirm_modal(frame, state, theme, area),
        InputMode::Help => render_help_modal(frame, theme, area),
        _ => {}
    }
}

fn pane_block<'a>(title: Line<'a>, focused: bool, theme: &Theme) -> Block<'a> {
    Block::default()
        .borders(Borders::ALL)
        .border_type(if focused {
            BorderType::Rounded
        } else {
            BorderType::Plain
        })
        .border_style(theme.border(focused))
        .title(title)
}

fn render_notes_pane(frame: &mut Frame, state: &AppState, theme: &Theme, area: Rect) {
    let focused = state.focus == FocusPane::Notes && state.mode == InputMode::Normal;
    let notes = state.filtered_notes();

    let scope_spans = [
        crate::data::NoteScope::Pages,
        crate::data::NoteScope::Journals,
        crate::data::NoteScope::All,
    ]
    .into_iter()
    .flat_map(|s| {
        let active = s == state.note_scope;
        let style = if active {
            theme.tab_active(focused)
        } else {
            theme.tab_inactive()
        };
        [Span::raw(" "), Span::styled(s.label(), style)]
    });

    let mut title_spans = vec![
        Span::styled(" [1] Notes ", theme.border_title(focused)),
        Span::styled(format!("({})", notes.len()), theme.muted()),
    ];
    title_spans.extend(scope_spans);
    title_spans.push(Span::raw(" "));

    let block = pane_block(Line::from(title_spans), focused, theme);
    let inner = block.inner(area);
    frame.render_widget(block, area);

    if inner.width == 0 || inner.height == 0 {
        return;
    }

    let has_filter_bar = state.mode == InputMode::FilterNotes
        || !state.note_filter.is_empty()
        || state.selected_tag_filter.is_some();

    let (filter_rect, list_rect) = if has_filter_bar && inner.height >= 2 {
        let split = Layout::default()
            .direction(Direction::Vertical)
            .constraints([Constraint::Length(1), Constraint::Min(1)])
            .split(inner);
        (Some(split[0]), split[1])
    } else {
        (None, inner)
    };

    if let Some(frect) = filter_rect {
        let mut fspans = Vec::new();
        if state.mode == InputMode::FilterNotes || !state.note_filter.is_empty() {
            fspans.push(Span::styled("/", theme.warn()));
            fspans.push(Span::styled(state.note_filter.clone(), theme.text()));
        }
        if let Some(tag) = &state.selected_tag_filter {
            if !fspans.is_empty() {
                fspans.push(Span::raw(" "));
            }
            fspans.push(Span::styled(format!("#{tag}"), theme.tag()));
        }
        frame.render_widget(Paragraph::new(Line::from(fspans)), frect);
        if state.mode == InputMode::FilterNotes {
            let cx = (frect.x + 1 + state.note_filter.chars().count() as u16)
                .min(frect.x + frect.width.saturating_sub(1));
            frame.set_cursor_position(Position::new(cx, frect.y));
        }
    }

    if notes.is_empty() {
        frame.render_widget(
            Paragraph::new(Span::styled("  no matching notes", theme.muted())),
            list_rect,
        );
        return;
    }

    let items: Vec<ListItem> = notes
        .iter()
        .map(|n| {
            let is_cur = state
                .current_file
                .as_deref()
                .is_some_and(|cf| cf == n.file_path);
            let prefix = if is_cur { "• " } else { "  " };
            let prefix_style = if is_cur { theme.ok() } else { theme.muted() };
            let name_display = if n.file_path.starts_with("journals/") {
                format!("j/{}", n.filename.trim_end_matches(".md"))
            } else {
                n.title.clone()
            };
            let max_w = list_rect.width.saturating_sub(4) as usize;
            let trimmed_name = truncate_chars(&name_display, max_w);
            ListItem::new(Line::from(vec![
                Span::styled(prefix, prefix_style),
                Span::styled(trimmed_name, theme.text()),
            ]))
        })
        .collect();

    let mut list_state = ListState::default().with_selected(Some(state.note_selected));
    let list = List::new(items).highlight_style(theme.selection(focused));
    frame.render_stateful_widget(list, list_rect, &mut list_state);
}

fn render_tasks_pane(
    frame: &mut Frame,
    state: &AppState,
    theme: &Theme,
    area: Rect,
    today: NaiveDate,
) {
    let focused = state.focus == FocusPane::Tasks && state.mode == InputMode::Normal;
    let tasks = state.filtered_tasks(today);

    let compact_tabs = area.width < 44;
    let filter_spans = [
        (
            TaskFilter::Active,
            if compact_tabs { "Act" } else { "Active" },
        ),
        (TaskFilter::Today, "Today"),
        (
            TaskFilter::Overdue,
            if compact_tabs { "Late" } else { "Overdue" },
        ),
        (TaskFilter::Done, "Done"),
    ]
    .into_iter()
    .flat_map(|(f, lbl)| {
        let active = f == state.task_filter;
        let style = if active {
            theme.tab_active(focused)
        } else {
            theme.tab_inactive()
        };
        [Span::raw(" "), Span::styled(lbl, style)]
    });

    let mut title_spans = vec![
        Span::styled(" [2] Tasks ", theme.border_title(focused)),
        Span::styled(format!("({})", tasks.len()), theme.muted()),
    ];
    title_spans.extend(filter_spans);
    title_spans.push(Span::raw(" "));

    let block = pane_block(Line::from(title_spans), focused, theme);
    let inner = block.inner(area);
    frame.render_widget(block, area);

    if inner.width == 0 || inner.height == 0 {
        return;
    }

    if tasks.is_empty() {
        frame.render_widget(
            Paragraph::new(Span::styled("  empty  [a] add task", theme.muted())),
            inner,
        );
        return;
    }

    let items: Vec<ListItem> = tasks
        .iter()
        .map(|t| {
            let check = if t.is_done { "[x] " } else { "[ ] " };
            let check_style = if t.is_done {
                theme.ok()
            } else {
                theme.accent()
            };
            let prio_str = match t
                .priority
                .as_deref()
                .map(|p| p.trim().to_ascii_lowercase())
                .as_deref()
            {
                Some("high") | Some("p1") | Some("1") => "! ",
                Some("medium") | Some("med") | Some("p2") | Some("2") => "~ ",
                _ => "",
            };
            let (badge, urgency) = format_due_badge(t.due_date.as_deref(), t.is_done, today);
            let badge_style = match urgency {
                DueUrgency::Overdue => theme.overdue(),
                DueUrgency::Today => theme.today(),
                DueUrgency::Tomorrow => theme.warn(),
                DueUrgency::Done => theme.done(),
                _ => theme.muted(),
            };
            let rec_len = usize::from(t.recurrence.is_some()) * 4;
            let right_len = if badge.is_empty() {
                rec_len
            } else {
                badge.chars().count() + 1 + rec_len
            };
            let left_budget = (inner.width as usize)
                .saturating_sub(4 + prio_str.len() + right_len)
                .max(4);
            let title = truncate_chars(&t.title, left_budget);
            let title_style = if t.is_done {
                theme.done()
            } else {
                theme.text()
            };

            let used = 4 + prio_str.len() + title.chars().count() + right_len;
            let pad = (inner.width as usize).saturating_sub(used);

            let mut spans = vec![Span::styled(check, check_style)];
            if !prio_str.is_empty() {
                spans.push(Span::styled(
                    prio_str,
                    theme.priority(t.priority.as_deref()),
                ));
            }
            spans.push(Span::styled(title, title_style));
            if pad > 0 {
                spans.push(Span::raw(" ".repeat(pad)));
            }
            if t.recurrence.is_some() {
                spans.push(Span::styled("(r) ", theme.muted()));
            }
            if !badge.is_empty() {
                spans.push(Span::styled(badge, badge_style));
            }
            ListItem::new(Line::from(spans))
        })
        .collect();

    let mut list_state = ListState::default().with_selected(Some(state.task_selected));
    let list = List::new(items).highlight_style(theme.selection(focused));
    frame.render_stateful_widget(list, inner, &mut list_state);
}

fn render_workspace_pane(
    frame: &mut Frame,
    state: &AppState,
    theme: &Theme,
    area: Rect,
    today: NaiveDate,
) {
    let focused = state.focus == FocusPane::Workspace && state.mode == InputMode::Normal;
    let views = [
        (MainView::Agent, "Agent"),
        (MainView::Preview, "Preview"),
        (MainView::Calendar, "Calendar"),
        (MainView::Tags, "Tags"),
    ];

    let mut title_spans = vec![Span::styled(" [3] Workspace ", theme.border_title(focused))];
    for (v, label) in views {
        let active = state.main_view == v;
        let style = if active {
            theme.tab_active(focused)
        } else {
            theme.tab_inactive()
        };
        title_spans.push(Span::raw(" "));
        title_spans.push(Span::styled(label, style));
    }

    match state.main_view {
        MainView::Preview => {
            if let Some(note) = state.selected_note() {
                title_spans.push(Span::styled(
                    format!("  {} ", note.file_path),
                    theme.muted(),
                ));
            } else {
                title_spans.push(Span::raw(" "));
            }
        }
        MainView::Calendar => {
            title_spans.push(Span::styled(
                format!("  {} ", month_title(state.cal_year, state.cal_month)),
                theme.muted(),
            ));
        }
        MainView::Tags => {
            if let Some(tag) = &state.selected_tag_filter {
                title_spans.push(Span::styled(format!("  filter:#{tag} "), theme.tag()));
            } else {
                title_spans.push(Span::raw(" "));
            }
        }
        MainView::Agent => {
            if state.thinking {
                title_spans.push(Span::styled("  [working] ", theme.warn()));
            } else {
                title_spans.push(Span::raw(" "));
            }
        }
    }

    let block = pane_block(Line::from(title_spans), focused, theme);
    let inner = block.inner(area);
    frame.render_widget(block, area);

    if inner.width == 0 || inner.height == 0 {
        return;
    }

    match state.main_view {
        MainView::Agent => render_agent_view(frame, state, theme, inner),
        MainView::Preview => render_preview_view(frame, state, theme, inner),
        MainView::Calendar => render_calendar_view(frame, state, theme, inner, today, focused),
        MainView::Tags => render_tags_view(frame, state, theme, inner, focused),
    }
}

fn render_agent_view(frame: &mut Frame, state: &AppState, theme: &Theme, area: Rect) {
    let ref_h = u16::from(!state.referenced_notes.is_empty() && area.height >= 4);
    let split = Layout::default()
        .direction(Direction::Vertical)
        .constraints([Constraint::Min(1), Constraint::Length(ref_h)])
        .split(area);
    let chat_area = split[0];
    let ref_area = split[1];

    if state.chat.is_empty() && state.live_tools.is_empty() && !state.thinking {
        let lines = vec![
            Line::from(""),
            Line::from(vec![
                Span::styled("  i", theme.accent_bold()),
                Span::styled(" prompt   ", theme.muted()),
                Span::styled("/", theme.accent_bold()),
                Span::styled(" search   ", theme.muted()),
                Span::styled("v", theme.accent_bold()),
                Span::styled(" view   ", theme.muted()),
                Span::styled("?", theme.accent_bold()),
                Span::styled(" keys", theme.muted()),
            ]),
        ];
        frame.render_widget(Paragraph::new(lines), chat_area);
    } else {
        let mut lines: Vec<Line<'static>> = Vec::new();
        for msg in &state.chat {
            let (role_lbl, role_style) = match msg.role {
                ChatRole::You => ("you", theme.role_you()),
                ChatRole::Agent => ("agent", theme.role_agent()),
                ChatRole::System => ("sys", theme.warn()),
            };
            lines.push(Line::from(vec![
                Span::styled(role_lbl, role_style),
                Span::styled(format!(" {}", msg.timestamp), theme.muted()),
            ]));
            if msg.text.is_empty() {
                lines.push(Line::from(Span::styled("  …", theme.muted())));
            } else {
                for md_line in render_markdown_lines(&msg.text, theme) {
                    let mut spans = vec![Span::raw("  ")];
                    spans.extend(md_line.spans);
                    lines.push(Line::from(spans));
                }
            }
            lines.push(Line::from(""));
        }

        if !state.live_tools.is_empty() {
            let tool_spans: Vec<Span<'static>> = state
                .live_tools
                .iter()
                .flat_map(|t| {
                    let (badge, style) = match t.ok {
                        Some(true) => ("ok", theme.ok()),
                        Some(false) => ("err", theme.err()),
                        None => ("..", theme.warn()),
                    };
                    [Span::styled(format!("[{badge}:{}] ", t.name), style)]
                })
                .collect();
            lines.push(Line::from(tool_spans));
        }

        let total_lines = lines.len() as u16;
        let max_scroll = total_lines.saturating_sub(chat_area.height);
        let scroll_y = if state.chat_scroll_bottom {
            max_scroll
        } else {
            state.chat_scroll_offset.min(max_scroll)
        };
        let para = Paragraph::new(lines)
            .wrap(Wrap { trim: false })
            .scroll((scroll_y, 0));
        frame.render_widget(para, chat_area);
    }

    if ref_h > 0 {
        let mut rspans = vec![Span::styled("ref: ", theme.muted())];
        for (i, path) in state.referenced_notes.iter().enumerate() {
            if i > 0 {
                rspans.push(Span::styled("  ", theme.muted()));
            }
            rspans.push(Span::styled(path.clone(), theme.link()));
        }
        frame.render_widget(Paragraph::new(Line::from(rspans)), ref_area);
    }
}

fn render_preview_view(frame: &mut Frame, state: &AppState, theme: &Theme, area: Rect) {
    let Some(note) = state.selected_note() else {
        frame.render_widget(
            Paragraph::new(Span::styled("  no note selected", theme.muted())),
            area,
        );
        return;
    };

    let md_lines = render_markdown_lines(&note.content, theme);
    let total = md_lines.len().max(1);
    let max_scroll = (total as u16).saturating_sub(area.height);
    let scroll_y = state.preview_scroll.min(max_scroll);

    let para = Paragraph::new(md_lines)
        .wrap(Wrap { trim: false })
        .scroll((scroll_y, 0));
    frame.render_widget(para, area);
}

fn render_calendar_view(
    frame: &mut Frame,
    state: &AppState,
    theme: &Theme,
    area: Rect,
    today: NaiveDate,
    focused: bool,
) {
    // Split Workspace into calendar grid and selected-day tasks panel
    let (cal_rect, day_rect) = if area.width >= 68 && area.height >= 10 {
        let cols = Layout::default()
            .direction(Direction::Horizontal)
            .constraints([Constraint::Length(34), Constraint::Min(20)])
            .split(area);
        (cols[0], cols[1])
    } else {
        let rows = Layout::default()
            .direction(Direction::Vertical)
            .constraints([Constraint::Length(9), Constraint::Min(3)])
            .split(area);
        (rows[0], rows[1])
    };

    let markers = build_day_markers(
        state
            .tasks
            .iter()
            .filter(|t| {
                state
                    .selected_tag_filter
                    .as_deref()
                    .is_none_or(|tag| t.tags.iter().any(|x| x.eq_ignore_ascii_case(tag)))
            })
            .map(|t| (t.due_date.as_deref(), t.is_done)),
        today,
    );

    let grid_lines = render_calendar_grid_lines(
        state.cal_year,
        state.cal_month,
        state.cal_cursor,
        today,
        &markers,
        theme,
        focused && !state.cal_focus_tasks,
    );
    frame.render_widget(Paragraph::new(grid_lines), cal_rect);

    // Day tasks panel
    let day_tasks = state.tasks_on_day(state.cal_cursor);
    let day_header = format!(
        " {} ({}) ",
        format_iso_day(state.cal_cursor),
        day_tasks.len()
    );
    let day_block = Block::default()
        .borders(Borders::TOP | Borders::LEFT)
        .border_style(theme.border(focused && state.cal_focus_tasks))
        .title(Line::from(Span::styled(
            day_header,
            theme.border_title(focused && state.cal_focus_tasks),
        )));
    let day_inner = day_block.inner(day_rect);
    frame.render_widget(day_block, day_rect);

    if day_inner.width == 0 || day_inner.height == 0 {
        return;
    }

    if day_tasks.is_empty() {
        frame.render_widget(
            Paragraph::new(Span::styled("  no tasks due  [a] add here", theme.muted())),
            day_inner,
        );
        return;
    }

    let items: Vec<ListItem> = day_tasks
        .iter()
        .map(|t| {
            let check = if t.is_done { "[x] " } else { "[ ] " };
            let check_style = if t.is_done {
                theme.ok()
            } else {
                theme.accent()
            };
            let title_style = if t.is_done {
                theme.done()
            } else {
                theme.text()
            };
            let mut spans = vec![
                Span::styled(check, check_style),
                Span::styled(t.title.clone(), title_style),
            ];
            if let Some(p) = &t.priority {
                spans.push(Span::styled(format!(" [{p}]"), theme.priority(Some(p))));
            }
            if !t.tags.is_empty() {
                spans.push(Span::styled(
                    format!(" #{}", t.tags.join(" #")),
                    theme.tag(),
                ));
            }
            ListItem::new(Line::from(spans))
        })
        .collect();

    let mut list_state = ListState::default().with_selected(Some(state.cal_day_task_selected));
    let list = List::new(items).highlight_style(theme.selection(focused && state.cal_focus_tasks));
    frame.render_stateful_widget(list, day_inner, &mut list_state);
}

#[allow(clippy::too_many_arguments)]
fn render_calendar_grid_lines(
    year: i32,
    month: u32,
    cursor: NaiveDate,
    today: NaiveDate,
    markers: &std::collections::BTreeMap<NaiveDate, crate::calendar::DayMarker>,
    theme: &Theme,
    focused: bool,
) -> Vec<Line<'static>> {
    let mut lines = Vec::new();
    lines.push(Line::from(vec![
        Span::styled(" < ", theme.muted()),
        Span::styled(month_title(year, month), theme.accent_bold()),
        Span::styled(" >", theme.muted()),
    ]));
    lines.push(Line::from(Span::styled(
        "  Mo  Tu  We  Th  Fr  Sa  Su",
        theme.muted(),
    )));

    let weeks = build_month_grid(year, month);
    for week in weeks {
        let mut spans = vec![Span::raw(" ")];
        for cell in week {
            let is_cursor = cell.date == cursor;
            let is_today = cell.date == today;
            let marker = markers.get(&cell.date).copied().unwrap_or_default();
            let mark = if marker.overdue > 0 {
                '!'
            } else if marker.active > 0 {
                '*'
            } else if marker.completed > 0 {
                '+'
            } else {
                ' '
            };

            let day_num = cell.date.day();
            let text = if is_cursor {
                format!("[{day_num:02}]")
            } else {
                format!(" {day_num:02}{mark}")
            };

            let mut style = if !cell.in_current_month {
                theme.dim()
            } else if marker.overdue > 0 {
                theme.overdue()
            } else if is_today {
                theme.today()
            } else if marker.active > 0 {
                theme.accent()
            } else {
                theme.text()
            };

            if is_today {
                style = style.add_modifier(Modifier::UNDERLINED);
            }
            if is_cursor {
                style = theme.selection(focused);
            }
            spans.push(Span::styled(text, style));
        }
        lines.push(Line::from(spans));
    }

    lines.push(Line::from(vec![
        Span::styled(" *active ", theme.accent()),
        Span::styled("!overdue ", theme.overdue()),
        Span::styled("+done", theme.muted()),
    ]));
    lines
}

fn render_tags_view(frame: &mut Frame, state: &AppState, theme: &Theme, area: Rect, focused: bool) {
    if state.tags.is_empty() {
        frame.render_widget(
            Paragraph::new(Span::styled("  no tags found", theme.muted())),
            area,
        );
        return;
    }

    let items: Vec<ListItem> = state
        .tags
        .iter()
        .map(|tag| {
            let is_filtered = state
                .selected_tag_filter
                .as_deref()
                .is_some_and(|f| f.eq_ignore_ascii_case(&tag.name));
            let prefix = if is_filtered { "* " } else { "  " };
            ListItem::new(Line::from(vec![
                Span::styled(prefix, theme.ok()),
                Span::styled(format!("#{:<20}", tag.name), theme.tag()),
                Span::styled(
                    format!("notes:{:<3} tasks:{}", tag.note_count, tag.task_count),
                    theme.muted(),
                ),
            ]))
        })
        .collect();

    let mut list_state = ListState::default().with_selected(Some(state.tag_selected));
    let list = List::new(items).highlight_style(theme.selection(focused));
    frame.render_stateful_widget(list, area, &mut list_state);
}

fn render_prompt_pane(frame: &mut Frame, state: &AppState, theme: &Theme, area: Rect) {
    let focused = state.focus == FocusPane::Prompt || state.mode == InputMode::Insert;
    let title_spans = if state.mode == InputMode::Insert {
        vec![
            Span::styled(" [4] Prompt ", theme.ok().add_modifier(Modifier::BOLD)),
            Span::styled("(INSERT) ", theme.ok()),
        ]
    } else {
        vec![Span::styled(" [4] Prompt ", theme.border_title(focused))]
    };

    let block = pane_block(Line::from(title_spans), focused, theme);
    let inner = block.inner(area);
    frame.render_widget(block, area);

    if inner.width == 0 || inner.height == 0 {
        return;
    }

    let text = if state.prompt_input.is_empty() && state.mode != InputMode::Insert {
        Line::from(vec![
            Span::styled("> ", theme.accent()),
            Span::styled("press i to ask or log…", theme.muted()),
        ])
    } else {
        Line::from(vec![
            Span::styled("> ", theme.ok()),
            Span::styled(state.prompt_input.clone(), theme.text()),
        ])
    };
    frame.render_widget(Paragraph::new(text).wrap(Wrap { trim: false }), inner);

    if state.mode == InputMode::Insert {
        let usable_w = inner.width.saturating_sub(2).max(1) as usize;
        let char_count = state.prompt_input.chars().count();
        let row_offset = (char_count / usable_w) as u16;
        let col_offset = (char_count % usable_w) as u16;
        let cx = (inner.x + 2 + col_offset).min(inner.x + inner.width.saturating_sub(1));
        let cy = (inner.y + row_offset).min(inner.y + inner.height.saturating_sub(1));
        frame.set_cursor_position(Position::new(cx, cy));
    }
}

fn render_statusline(
    frame: &mut Frame,
    state: &AppState,
    theme: &Theme,
    area: Rect,
    today: NaiveDate,
) {
    if area.width == 0 || area.height == 0 {
        return;
    }

    let mode_name = state.mode.badge_name();
    let mode_style = theme.mode_badge(mode_name);

    let file_part = state
        .current_file
        .as_deref()
        .unwrap_or(match state.main_view {
            MainView::Agent => "agent",
            MainView::Preview => "preview",
            MainView::Calendar => "calendar",
            MainView::Tags => "tags",
        });

    let active_tasks = state.tasks.iter().filter(|t| !t.is_done).count();
    let overdue_tasks = state
        .tasks
        .iter()
        .filter(|t| crate::calendar::is_overdue(t.due_date.as_deref(), t.is_done, today))
        .count();

    let right_counts = if overdue_tasks > 0 {
        format!(
            " N:{} T:{} !{} ",
            state.notes.len(),
            active_tasks,
            overdue_tasks
        )
    } else {
        format!(" N:{} T:{} ", state.notes.len(), active_tasks)
    };

    let center_hint = if state.status_msg != "ready" && !state.status_msg.is_empty() {
        state.status_msg.as_str()
    } else {
        state.active_key_hints()
    };

    let llm_chip = format!(" [{}]", state.llm_label);
    let fixed_len = mode_name.len()
        + 2
        + 1
        + file_part.chars().count()
        + llm_chip.len()
        + right_counts.len()
        + 2;
    let avail = (area.width as usize).saturating_sub(fixed_len);
    let hint_text = truncate_chars(center_hint, avail);
    let pad = avail.saturating_sub(hint_text.chars().count());

    let spans = vec![
        Span::styled(format!(" {mode_name} "), mode_style),
        Span::styled(format!(" {file_part}"), theme.text()),
        Span::styled(llm_chip, theme.muted()),
        Span::raw("  "),
        Span::styled(hint_text, theme.muted()),
        Span::raw(" ".repeat(pad)),
        Span::styled(right_counts, theme.accent()),
    ];
    frame.render_widget(Paragraph::new(Line::from(spans)), area);
}

fn render_command_bar(frame: &mut Frame, state: &AppState, theme: &Theme, area: Rect) {
    let y = area.y + area.height.saturating_sub(1);
    let bar = Rect::new(area.x, y, area.width, 1);
    frame.render_widget(Clear, bar);
    let line = Line::from(vec![
        Span::styled(":", theme.warn().add_modifier(Modifier::BOLD)),
        Span::styled(state.command_input.clone(), theme.text()),
    ]);
    frame.render_widget(Paragraph::new(line), bar);
    let cx = (bar.x + 1 + state.command_input.chars().count() as u16)
        .min(bar.x + bar.width.saturating_sub(1));
    frame.set_cursor_position(Position::new(cx, bar.y));
}

fn centered_rect(area: Rect, pct_w: u16, pct_h: u16, min_w: u16, min_h: u16) -> Rect {
    let w = ((area.width as u32 * pct_w as u32) / 100)
        .max(min_w as u32)
        .min(area.width as u32) as u16;
    let h = ((area.height as u32 * pct_h as u32) / 100)
        .max(min_h as u32)
        .min(area.height as u32) as u16;
    let x = area.x + area.width.saturating_sub(w) / 2;
    let y = area.y + area.height.saturating_sub(h) / 2;
    Rect::new(x, y, w, h)
}

fn render_search_modal(frame: &mut Frame, state: &AppState, theme: &Theme, area: Rect) {
    let modal_rect = centered_rect(area, 72, 68, 36, 10);
    frame.render_widget(Clear, modal_rect);

    let block = Block::default()
        .borders(Borders::ALL)
        .border_type(BorderType::Rounded)
        .border_style(theme.border(true))
        .title(Line::from(Span::styled(
            " Search Vault ",
            theme.accent_bold(),
        )));
    let inner = block.inner(modal_rect);
    frame.render_widget(block, modal_rect);

    if inner.width == 0 || inner.height < 3 {
        return;
    }

    let split = Layout::default()
        .direction(Direction::Vertical)
        .constraints([Constraint::Length(2), Constraint::Min(1)])
        .split(inner);

    let query = state
        .search_modal
        .as_ref()
        .map(|s| s.query.as_str())
        .unwrap_or("");
    let selected = state.search_modal.as_ref().map(|s| s.selected).unwrap_or(0);
    let hits = state.search_candidates();

    frame.render_widget(
        Paragraph::new(vec![
            Line::from(vec![
                Span::styled("> ", theme.accent_bold()),
                Span::styled(query.to_string(), theme.text()),
            ]),
            Line::from(Span::styled(
                "─".repeat(split[0].width as usize),
                theme.muted(),
            )),
        ]),
        split[0],
    );
    let cx = (split[0].x + 2 + query.chars().count() as u16)
        .min(split[0].x + split[0].width.saturating_sub(1));
    frame.set_cursor_position(Position::new(cx, split[0].y));

    if hits.is_empty() {
        frame.render_widget(
            Paragraph::new(Span::styled("  no matches", theme.muted())),
            split[1],
        );
        return;
    }

    let items: Vec<ListItem> = hits
        .iter()
        .map(|h| {
            let total_w = split[1].width as usize;
            let max_title = (total_w / 3).max(12);
            let t = truncate_chars(&h.title, max_title);
            let path = truncate_chars(&h.file_path, 28);
            let used = 1 + t.chars().count() + 2 + path.chars().count();
            let rem = total_w.saturating_sub(used + 2);
            let mut spans = vec![
                Span::styled(format!(" {t}"), theme.text()),
                Span::styled(format!("  {path}"), theme.muted()),
            ];
            if !h.snippet.is_empty() && rem >= 8 {
                spans.push(Span::styled(
                    format!("  {}", truncate_chars(&h.snippet, rem)),
                    theme.dim(),
                ));
            }
            ListItem::new(Line::from(spans))
        })
        .collect();

    let mut list_state = ListState::default().with_selected(Some(selected.min(hits.len() - 1)));
    let list = List::new(items).highlight_style(theme.selection(true));
    frame.render_stateful_widget(list, split[1], &mut list_state);
}

fn render_task_modal(
    frame: &mut Frame,
    state: &AppState,
    theme: &Theme,
    area: Rect,
    today: NaiveDate,
) {
    let Some(modal) = &state.task_modal else {
        return;
    };
    let modal_rect = centered_rect(area, 76, 78, 42, 16);
    frame.render_widget(Clear, modal_rect);

    let title = if modal.task_id.is_some() {
        " Edit Task & Schedule "
    } else {
        " New Task "
    };
    let block = Block::default()
        .borders(Borders::ALL)
        .border_type(BorderType::Rounded)
        .border_style(theme.border(true))
        .title(Line::from(Span::styled(title, theme.accent_bold())));
    let inner = block.inner(modal_rect);
    frame.render_widget(block, modal_rect);

    if inner.width == 0 || inner.height < 6 {
        return;
    }

    let chunks = Layout::default()
        .direction(Direction::Vertical)
        .constraints([Constraint::Min(10), Constraint::Length(1)])
        .split(inner);

    let body = chunks[0];
    let footer = chunks[1];

    // Left: fields, Right: interactive calendar picker (when wide enough)
    let (fields_rect, cal_rect) = if body.width >= 64 {
        let cols = Layout::default()
            .direction(Direction::Horizontal)
            .constraints([Constraint::Min(26), Constraint::Length(34)])
            .split(body);
        (cols[0], Some(cols[1]))
    } else {
        (body, None)
    };

    render_task_modal_fields(frame, modal, theme, fields_rect);

    if let Some(crect) = cal_rect {
        let markers = build_day_markers(
            state
                .tasks
                .iter()
                .map(|t| (t.due_date.as_deref(), t.is_done)),
            today,
        );
        let cal_lines = render_calendar_grid_lines(
            modal.cal_year,
            modal.cal_month,
            modal.cal_cursor,
            today,
            &markers,
            theme,
            modal.field == TaskField::Calendar,
        );
        let cblock = Block::default()
            .borders(Borders::LEFT)
            .border_style(theme.border(modal.field == TaskField::Calendar));
        let cinner = cblock.inner(crect);
        frame.render_widget(cblock, crect);
        frame.render_widget(Paragraph::new(cal_lines), cinner);
    }

    frame.render_widget(
        Paragraph::new(Line::from(Span::styled(
            "tab:field  hjkl/t:date  [/]:month  ctrl+s:save  esc:cancel",
            theme.muted(),
        ))),
        footer,
    );
}

fn render_task_modal_fields(frame: &mut Frame, modal: &TaskModalState, theme: &Theme, area: Rect) {
    let field_line = |active: bool, label: &str, value: &str, placeholder: &str| -> Line<'static> {
        let lstyle = if active {
            theme.accent_bold()
        } else {
            theme.muted()
        };
        let ptr = if active { "> " } else { "  " };
        let vspan = if value.is_empty() {
            Span::styled(placeholder.to_string(), theme.dim())
        } else {
            Span::styled(value.to_string(), theme.text())
        };
        Line::from(vec![
            Span::styled(ptr, lstyle),
            Span::styled(format!("{label:<11} "), lstyle),
            vspan,
        ])
    };

    let prio_str = modal.priority.as_deref().unwrap_or("none");
    let lines = vec![
        field_line(
            modal.field == TaskField::Title,
            "Title",
            &modal.title,
            "(required)",
        ),
        Line::from(""),
        field_line(
            modal.field == TaskField::Due,
            "Due",
            &modal.due_date,
            "YYYY-MM-DD (or pick date)",
        ),
        Line::from(""),
        Line::from(vec![
            Span::styled(
                if modal.field == TaskField::Calendar {
                    "> "
                } else {
                    "  "
                },
                if modal.field == TaskField::Calendar {
                    theme.accent_bold()
                } else {
                    theme.muted()
                },
            ),
            Span::styled(
                format!("{:<11} ", "Calendar"),
                if modal.field == TaskField::Calendar {
                    theme.accent_bold()
                } else {
                    theme.muted()
                },
            ),
            Span::styled(
                format!("{} (t:today  c:clear)", format_iso_day(modal.cal_cursor)),
                theme.secondary_style(),
            ),
        ]),
        Line::from(""),
        Line::from(vec![
            Span::styled(
                if modal.field == TaskField::Priority {
                    "> "
                } else {
                    "  "
                },
                if modal.field == TaskField::Priority {
                    theme.accent_bold()
                } else {
                    theme.muted()
                },
            ),
            Span::styled(
                format!("{:<11} ", "Priority"),
                if modal.field == TaskField::Priority {
                    theme.accent_bold()
                } else {
                    theme.muted()
                },
            ),
            Span::styled(
                format!("< {prio_str} >"),
                theme.priority(modal.priority.as_deref()),
            ),
        ]),
        Line::from(""),
        field_line(
            modal.field == TaskField::Tags,
            "Tags",
            &modal.tags,
            "comma-separated",
        ),
        Line::from(""),
        field_line(
            modal.field == TaskField::Recurrence,
            "Repeat",
            &modal.recurrence,
            "daily / weekly / monthly",
        ),
    ];

    frame.render_widget(Paragraph::new(lines), area);

    let active_text_row: Option<(u16, usize)> = match modal.field {
        TaskField::Title => Some((0, modal.title.chars().count())),
        TaskField::Due => Some((2, modal.due_date.chars().count())),
        TaskField::Tags => Some((8, modal.tags.chars().count())),
        TaskField::Recurrence => Some((10, modal.recurrence.chars().count())),
        _ => None,
    };
    if let Some((row, len)) = active_text_row
        && row < area.height
    {
        let cx = (area.x + 14 + len as u16).min(area.x + area.width.saturating_sub(1));
        frame.set_cursor_position(Position::new(cx, area.y + row));
    }
}

trait ThemeExt {
    fn secondary_style(&self) -> Style;
}

impl ThemeExt for Theme {
    fn secondary_style(&self) -> Style {
        Style::default().fg(self.secondary)
    }
}

fn render_new_note_modal(frame: &mut Frame, state: &AppState, theme: &Theme, area: Rect) {
    let modal_rect = centered_rect(area, 64, 58, 34, 10);
    frame.render_widget(Clear, modal_rect);

    let block = Block::default()
        .borders(Borders::ALL)
        .border_type(BorderType::Rounded)
        .border_style(theme.border(true))
        .title(Line::from(Span::styled(
            " Open / New Note ",
            theme.accent_bold(),
        )));
    let inner = block.inner(modal_rect);
    frame.render_widget(block, modal_rect);

    if inner.width == 0 || inner.height < 3 {
        return;
    }

    let split = Layout::default()
        .direction(Direction::Vertical)
        .constraints([Constraint::Length(2), Constraint::Min(1)])
        .split(inner);

    let input = state
        .new_note_modal
        .as_ref()
        .map(|m| m.input.as_str())
        .unwrap_or("");
    let selected = state
        .new_note_modal
        .as_ref()
        .map(|m| m.selected)
        .unwrap_or(0);

    frame.render_widget(
        Paragraph::new(vec![
            Line::from(vec![
                Span::styled("Path > ", theme.accent_bold()),
                Span::styled(input.to_string(), theme.text()),
            ]),
            Line::from(Span::styled(
                "─".repeat(split[0].width as usize),
                theme.muted(),
            )),
        ]),
        split[0],
    );
    let cx = (split[0].x + 7 + input.chars().count() as u16)
        .min(split[0].x + split[0].width.saturating_sub(1));
    frame.set_cursor_position(Position::new(cx, split[0].y));

    let notes = state.new_note_candidates();
    let items: Vec<ListItem> = notes
        .iter()
        .map(|n| {
            ListItem::new(Line::from(vec![
                Span::styled(format!(" {}", n.file_path), theme.text()),
                Span::styled(format!("  {}", n.title), theme.muted()),
            ]))
        })
        .collect();

    if items.is_empty() {
        frame.render_widget(
            Paragraph::new(Span::styled("  enter to create new page", theme.ok())),
            split[1],
        );
    } else {
        let mut list_state =
            ListState::default().with_selected(Some(selected.min(items.len() - 1)));
        let list = List::new(items).highlight_style(theme.selection(true));
        frame.render_stateful_widget(list, split[1], &mut list_state);
    }
}

fn render_confirm_modal(frame: &mut Frame, state: &AppState, theme: &Theme, area: Rect) {
    let Some(target) = &state.confirm_delete else {
        return;
    };
    let modal_rect = centered_rect(area, 54, 24, 32, 6);
    frame.render_widget(Clear, modal_rect);

    let block = Block::default()
        .borders(Borders::ALL)
        .border_type(BorderType::Rounded)
        .border_style(Style::default().fg(theme.err).add_modifier(Modifier::BOLD))
        .title(Line::from(Span::styled(
            " Confirm Delete ",
            theme.err().add_modifier(Modifier::BOLD),
        )));
    let inner = block.inner(modal_rect);
    frame.render_widget(block, modal_rect);

    let label = match target {
        ConfirmTarget::Note { file_path, .. } => format!("note: {file_path}"),
        ConfirmTarget::Task { title, .. } => format!("task: {title}"),
    };
    let text = vec![
        Line::from(""),
        Line::from(Span::styled(format!("  Delete {label}?"), theme.text())),
        Line::from(""),
        Line::from(vec![
            Span::styled("  y/enter", theme.err().add_modifier(Modifier::BOLD)),
            Span::styled(" delete   ", theme.muted()),
            Span::styled("n/esc", theme.accent_bold()),
            Span::styled(" cancel", theme.muted()),
        ]),
    ];
    frame.render_widget(Paragraph::new(text), inner);
}

fn render_help_modal(frame: &mut Frame, theme: &Theme, area: Rect) {
    let modal_rect = centered_rect(area, 74, 72, 42, 16);
    frame.render_widget(Clear, modal_rect);

    let block = Block::default()
        .borders(Borders::ALL)
        .border_type(BorderType::Rounded)
        .border_style(theme.border(true))
        .title(Line::from(Span::styled(
            " Keybindings ",
            theme.accent_bold(),
        )));
    let inner = block.inner(modal_rect);
    frame.render_widget(block, modal_rect);

    let row = |k: &str, desc: &str| -> Line<'static> {
        Line::from(vec![
            Span::styled(format!("  {k:<14}"), theme.accent_bold()),
            Span::styled(desc.to_string(), theme.text()),
        ])
    };
    let lines = vec![
        Line::from(Span::styled(" Global", theme.heading(2))),
        row("1 / 2 / 3 / 4", "focus Notes / Tasks / Workspace / Prompt"),
        row("Tab / S-Tab", "cycle panes"),
        row(
            "v  (P/A/C/#)",
            "cycle Workspace view (Preview/Agent/Cal/Tags)",
        ),
        row("/  :  r  ?", "search / command / refresh / help"),
        row("gj  gp", "open today's journal / open or create page"),
        row("i  q", "prompt insert mode / quit"),
        Line::from(""),
        Line::from(Span::styled(" Notes & Tasks", theme.heading(2))),
        row("j / k  [ / ]", "move / cycle scope or task filter"),
        row("enter / e", "edit note in $EDITOR or edit task modal"),
        row("a  d  x", "new / delete / toggle task"),
        row("c", "open task calendar scheduler"),
        Line::from(""),
        Line::from(Span::styled(" Calendar", theme.heading(2))),
        row("h j k l  [ ]", "move day / previous & next month"),
        row("t  Tab  a  e", "jump today / day tasks / add due / edit"),
    ];
    frame.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let count = s.chars().count();
    if count <= max_chars {
        return s.to_string();
    }
    if max_chars == 1 {
        return "…".into();
    }
    let mut out: String = s.chars().take(max_chars - 1).collect();
    out.push('…');
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;
    use crate::data::{NoteEntry, NoteScope, TagStat, TaskRecord, VaultSnapshot};
    use crate::state::{ChatMessage, NewNoteState, SearchState};
    use ratatui::Terminal;
    use ratatui::backend::TestBackend;
    use std::path::PathBuf;

    fn sample_state(today: NaiveDate) -> AppState {
        let cfg = Config {
            project_root: PathBuf::from("."),
            active_folder: PathBuf::from("."),
            db_path: PathBuf::from("notes.db"),
            api_host: "127.0.0.1".into(),
            api_port: 8765,
            api_enabled: true,
            todoist_enabled: false,
            llm_label: "claude".into(),
            has_llm_key: true,
        };
        let mut st = AppState::new_with_today(&cfg, today);
        st.apply_snapshot(VaultSnapshot {
            notes: vec![
                NoteEntry {
                    filename: "2026-12-17.md".into(),
                    file_path: "journals/2026-12-17.md".into(),
                    scope: NoteScope::Journals,
                    title: "2026-12-17".into(),
                    content: "# 2026-12-17\n\n- [ ] Write Rust TUI tests #dev\n".into(),
                    modified_epoch: 100,
                    tags: vec!["dev".into()],
                },
                NoteEntry {
                    filename: "architecture.md".into(),
                    file_path: "pages/architecture.md".into(),
                    scope: NoteScope::Pages,
                    title: "Architecture".into(),
                    content: "# Architecture\n\nClean ANSI layout.\n".into(),
                    modified_epoch: 90,
                    tags: vec!["arch".into()],
                },
            ],
            tasks: vec![TaskRecord {
                id: 1,
                note_id: Some(1),
                file_path: "journals/2026-12-17.md".into(),
                title: "Ship Rust TUI".into(),
                raw_text: "- [ ] Ship Rust TUI due:2026-12-17 #dev".into(),
                is_done: false,
                due_date: Some("2026-12-17".into()),
                priority: Some("high".into()),
                tags: vec!["dev".into()],
                recurrence: Some("weekly".into()),
                todoist_id: None,
                todoist_project_name: None,
            }],
            tags: vec![TagStat {
                name: "dev".into(),
                note_count: 1,
                task_count: 1,
            }],
        });
        st.current_file = Some("journals/2026-12-17.md".into());
        st
    }

    fn buffer_text(term: &Terminal<TestBackend>) -> String {
        let buf = term.backend().buffer();
        let mut out = String::new();
        for y in 0..buf.area.height {
            for x in 0..buf.area.width {
                out.push_str(buf[(x, y)].symbol());
            }
            out.push('\n');
        }
        out
    }

    #[test]
    fn renders_all_views_cleanly_at_standard_and_narrow_sizes() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();
        let theme = Theme::default();

        for (w, h) in [(120, 36), (80, 24), (40, 15)] {
            for view in [
                MainView::Agent,
                MainView::Preview,
                MainView::Calendar,
                MainView::Tags,
            ] {
                let mut st = sample_state(today);
                st.main_view = view;
                if view == MainView::Agent {
                    st.chat.push(ChatMessage {
                        role: ChatRole::You,
                        timestamp: "10:00".into(),
                        text: "summarize tasks".into(),
                    });
                    st.chat.push(ChatMessage {
                        role: ChatRole::Agent,
                        timestamp: "10:01".into(),
                        text: "You have **1** active task in journals/2026-12-17.md".into(),
                    });
                    st.referenced_notes.push("journals/2026-12-17.md".into());
                }

                let backend = TestBackend::new(w, h);
                let mut term = Terminal::new(backend).unwrap();
                term.draw(|f| render_with_today(f, &st, &theme, today))
                    .unwrap();
                let rendered = buffer_text(&term);
                assert!(
                    rendered.contains("[1] Notes"),
                    "missing Notes pane at {w}x{h}"
                );
                assert!(
                    rendered.contains("[2] Tasks"),
                    "missing Tasks pane at {w}x{h}"
                );
                assert!(
                    rendered.contains("[3] Workspace"),
                    "missing Workspace pane at {w}x{h}"
                );
                assert!(
                    rendered.contains("[4] Prompt"),
                    "missing Prompt pane at {w}x{h}"
                );
                assert!(rendered.contains("NORMAL"), "missing mode badge at {w}x{h}");
                if view == MainView::Calendar && w >= 80 {
                    assert!(rendered.contains("Mo  Tu  We"), "missing calendar grid");
                    assert!(rendered.contains("Ship Rust TUI"), "missing day task");
                }
                if view == MainView::Tags && w >= 80 {
                    assert!(rendered.contains("#dev"), "missing tag row");
                }

                // Verify every rendered cell uses strictly terminal-native ANSI colors
                let buf = term.backend().buffer();
                for y in 0..h {
                    for x in 0..w {
                        let cell = &buf[(x, y)];
                        assert!(Theme::is_terminal_native_color(cell.fg));
                        assert!(Theme::is_terminal_native_color(cell.bg));
                    }
                }
            }
        }
    }

    #[test]
    fn renders_all_modals_and_command_bar_without_panicking() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();
        let theme = Theme::default();

        type ModalSetup<'a> = Box<dyn Fn(&mut AppState) + 'a>;
        let cases: Vec<ModalSetup<'_>> = vec![
            Box::new(|st| {
                st.mode = InputMode::Search;
                st.search_modal = Some(SearchState {
                    query: "Rust".into(),
                    selected: 0,
                    remote_hits: vec![],
                });
            }),
            Box::new(|st| {
                st.mode = InputMode::TaskModal;
                st.task_modal = Some(TaskModalState::from_task(&st.tasks[0], true, today));
            }),
            Box::new(|st| {
                st.mode = InputMode::NewNoteModal;
                st.new_note_modal = Some(NewNoteState {
                    input: "arch".into(),
                    selected: 0,
                });
            }),
            Box::new(|st| {
                st.mode = InputMode::ConfirmDelete;
                st.confirm_delete = Some(ConfirmTarget::Task {
                    id: 1,
                    title: "Ship Rust TUI".into(),
                });
            }),
            Box::new(|st| {
                st.mode = InputMode::Help;
            }),
            Box::new(|st| {
                st.mode = InputMode::Command;
                st.command_input = "cal".into();
            }),
        ];

        for setup in cases {
            let mut st = sample_state(today);
            setup(&mut st);
            let backend = TestBackend::new(100, 30);
            let mut term = Terminal::new(backend).unwrap();
            term.draw(|f| render_with_today(f, &st, &theme, today))
                .unwrap();
            let text = buffer_text(&term);
            match st.mode {
                InputMode::Search => assert!(text.contains("Search Vault")),
                InputMode::TaskModal => assert!(text.contains("Edit Task & Schedule")),
                InputMode::NewNoteModal => assert!(text.contains("Open / New Note")),
                InputMode::ConfirmDelete => assert!(text.contains("Confirm Delete")),
                InputMode::Help => assert!(text.contains("Keybindings")),
                InputMode::Command => assert!(text.contains(":cal")),
                _ => {}
            }
        }
    }
}
