use crate::theme::Theme;
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use std::collections::HashSet;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InlineToken {
    Text(String),
    Bold(String),
    Italic(String),
    Code(String),
    NotePath(String),
    WikiLink(String),
    Tag(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskPrefixStyle {
    Checkbox,
    TodoDone,
}

/// Tokenize inline markdown (`**bold**`, `*italic*`, `` `code` ``, `[[wiki]]`, `#tag`, `path/note.md`).
pub fn parse_inline_tokens(raw: &str) -> Vec<InlineToken> {
    let mut tokens = Vec::new();
    let bytes = raw.as_bytes();
    let mut i = 0;
    let mut text_start = 0;

    let flush_text = |start: usize, end: usize, out: &mut Vec<InlineToken>| {
        if start < end {
            out.push(InlineToken::Text(raw[start..end].to_string()));
        }
    };

    while i < bytes.len() {
        // `code`
        if bytes[i] == b'`'
            && let Some(end_rel) = raw[i + 1..].find('`')
            && end_rel > 0
        {
            flush_text(text_start, i, &mut tokens);
            let inner = &raw[i + 1..i + 1 + end_rel];
            tokens.push(InlineToken::Code(inner.to_string()));
            i += 1 + end_rel + 1;
            text_start = i;
            continue;
        }

        // **bold**
        if raw[i..].starts_with("**")
            && let Some(end_rel) = raw[i + 2..].find("**")
            && end_rel > 0
        {
            flush_text(text_start, i, &mut tokens);
            let inner = &raw[i + 2..i + 2 + end_rel];
            tokens.push(InlineToken::Bold(inner.to_string()));
            i += 2 + end_rel + 2;
            text_start = i;
            continue;
        }

        // *italic*
        if bytes[i] == b'*'
            && !raw[i..].starts_with("**")
            && let Some(end_rel) = raw[i + 1..].find('*')
            && end_rel > 0
        {
            flush_text(text_start, i, &mut tokens);
            let inner = &raw[i + 1..i + 1 + end_rel];
            tokens.push(InlineToken::Italic(inner.to_string()));
            i += 1 + end_rel + 1;
            text_start = i;
            continue;
        }

        // [[wikilink]]
        if raw[i..].starts_with("[[")
            && let Some(end_rel) = raw[i + 2..].find("]]")
            && end_rel > 0
        {
            flush_text(text_start, i, &mut tokens);
            let inner = raw[i + 2..i + 2 + end_rel].trim();
            tokens.push(InlineToken::WikiLink(inner.to_string()));
            i += 2 + end_rel + 2;
            text_start = i;
            continue;
        }

        // #tag (must start at boundary)
        if bytes[i] == b'#'
            && (i == 0 || !is_word_char(bytes[i - 1]))
            && i + 1 < bytes.len()
            && is_tag_start(bytes[i + 1])
        {
            let mut j = i + 1;
            while j < bytes.len() && is_tag_char(bytes[j]) {
                j += 1;
            }
            let tag_name = &raw[i + 1..j];
            if !tag_name.eq_ignore_ascii_case("none") {
                flush_text(text_start, i, &mut tokens);
                tokens.push(InlineToken::Tag(tag_name.to_string()));
                i = j;
                text_start = i;
                continue;
            }
        }

        // foo/bar.md note link
        if (i == 0 || is_path_boundary(bytes[i - 1])) && is_path_char(bytes[i]) {
            let mut j = i;
            while j < bytes.len() && is_path_char(bytes[j]) {
                j += 1;
            }
            let candidate = &raw[i..j];
            if candidate.ends_with(".md")
                && candidate.len() > 3
                && !candidate.starts_with("http")
                && (j == bytes.len() || is_path_end_boundary(bytes[j]))
            {
                flush_text(text_start, i, &mut tokens);
                tokens.push(InlineToken::NotePath(candidate.to_string()));
                i = j;
                text_start = i;
                continue;
            }
        }

        // Advance cleanly to next UTF-8 char boundary
        let step = raw[i..].chars().next().map_or(1, char::len_utf8);
        i += step;
    }

    flush_text(text_start, raw.len(), &mut tokens);
    tokens
}

fn is_word_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
}

fn is_tag_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

fn is_tag_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'/'
}

fn is_path_boundary(b: u8) -> bool {
    b.is_ascii_whitespace() || matches!(b, b'(' | b'[' | b'\'' | b'"' | b':' | b',')
}

fn is_path_end_boundary(b: u8) -> bool {
    b.is_ascii_whitespace() || matches!(b, b')' | b']' | b'\'' | b'"' | b'.' | b',' | b';' | b':')
}

fn is_path_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'/' | b'.' | b'_' | b'-' | b'~')
}

pub type RichSpan = (Span<'static>, Option<String>);

pub fn render_inline_rich(raw: &str, base: Style, theme: &Theme) -> Vec<RichSpan> {
    parse_inline_tokens(raw)
        .into_iter()
        .map(|tok| match tok {
            InlineToken::Text(s) => (Span::styled(s, base), None),
            InlineToken::Bold(s) => (Span::styled(s, base.add_modifier(Modifier::BOLD)), None),
            InlineToken::Italic(s) => (Span::styled(s, base.add_modifier(Modifier::ITALIC)), None),
            InlineToken::Code(s) => (Span::styled(s, theme.code()), None),
            InlineToken::NotePath(p) => {
                let name = p
                    .rsplit('/')
                    .next()
                    .unwrap_or(&p)
                    .trim_end_matches(".md")
                    .to_string();
                (Span::styled(name, theme.link()), Some(p))
            }
            InlineToken::WikiLink(w) => {
                let target = if w.ends_with(".md") {
                    w.clone()
                } else {
                    format!("pages/{w}.md")
                };
                (Span::styled(format!("[[{w}]]"), theme.link()), Some(target))
            }
            InlineToken::Tag(t) => (Span::styled(format!("#{t}"), theme.tag()), None),
        })
        .collect()
}

pub fn render_inline_spans(raw: &str, base: Style, theme: &Theme) -> Vec<Span<'static>> {
    render_inline_rich(raw, base, theme)
        .into_iter()
        .map(|(span, _)| span)
        .collect()
}

pub fn render_markdown_lines_rich(content: &str, theme: &Theme) -> Vec<Vec<RichSpan>> {
    let mut out: Vec<Vec<RichSpan>> = Vec::new();
    let mut in_fence = false;

    for raw_line in content.lines() {
        let trimmed = raw_line.trim_end();
        if trimmed.trim_start().starts_with("```") {
            in_fence = !in_fence;
            if in_fence {
                let lang = trimmed.trim_start().trim_start_matches('`').trim();
                let hdr = if lang.is_empty() {
                    "───".to_string()
                } else {
                    format!("─── {lang}")
                };
                out.push(vec![(Span::styled(hdr, theme.muted()), None)]);
            } else {
                out.push(vec![(Span::styled("───", theme.muted()), None)]);
            }
            continue;
        }

        if in_fence {
            out.push(vec![(
                Span::styled(format!("  {trimmed}"), theme.code()),
                None,
            )]);
            continue;
        }

        // Ignore HTML comment lines like <!-- todoist:... -->
        let t_start = trimmed.trim_start();
        if t_start.starts_with("<!--") && t_start.ends_with("-->") {
            out.push(vec![(Span::styled(trimmed.to_string(), theme.dim()), None)]);
            continue;
        }

        if let Some(h) = t_start.strip_prefix("### ") {
            out.push(vec![(Span::styled(h.to_string(), theme.heading(3)), None)]);
            continue;
        }
        if let Some(h) = t_start.strip_prefix("## ") {
            out.push(vec![(Span::styled(h.to_string(), theme.heading(2)), None)]);
            continue;
        }
        if let Some(h) = t_start.strip_prefix("# ") {
            out.push(vec![(Span::styled(h.to_string(), theme.heading(1)), None)]);
            continue;
        }

        if t_start.len() >= 3 && t_start.chars().all(|c| c == '-' || c == '─') {
            out.push(vec![(Span::styled("─".repeat(36), theme.muted()), None)]);
            continue;
        }

        if let Some(q) = t_start.strip_prefix("> ") {
            let mut spans = vec![(Span::styled("│ ", theme.accent()), None)];
            spans.extend(render_inline_rich(q, theme.muted(), theme));
            out.push(spans);
            continue;
        }

        // Task checkboxes
        let indent_len = trimmed.len() - t_start.len();
        let indent = " ".repeat(indent_len);
        if let Some(rest) = strip_task_marker(t_start, false) {
            let mut spans = vec![(Span::styled(format!("{indent}[ ] "), theme.accent()), None)];
            spans.extend(render_inline_rich(rest, theme.text(), theme));
            out.push(spans);
            continue;
        }
        if let Some(rest) = strip_task_marker(t_start, true) {
            let mut spans = vec![(Span::styled(format!("{indent}[x] "), theme.ok()), None)];
            spans.extend(render_inline_rich(rest, theme.done(), theme));
            out.push(spans);
            continue;
        }

        // Bullet list items
        if let Some(rest) = t_start
            .strip_prefix("- ")
            .or_else(|| t_start.strip_prefix("* "))
            .or_else(|| t_start.strip_prefix("+ "))
        {
            let glyph = if indent_len >= 2 { "◦ " } else { "• " };
            let mut spans = vec![(
                Span::styled(format!("{indent}{glyph}"), theme.muted()),
                None,
            )];
            spans.extend(render_inline_rich(rest, theme.text(), theme));
            out.push(spans);
            continue;
        }

        if trimmed.is_empty() {
            out.push(Vec::new());
            continue;
        }

        out.push(render_inline_rich(trimmed, theme.text(), theme));
    }

    out
}

pub fn render_markdown_lines(content: &str, theme: &Theme) -> Vec<Line<'static>> {
    render_markdown_lines_rich(content, theme)
        .into_iter()
        .map(|rich| {
            if rich.is_empty() {
                Line::from("")
            } else {
                Line::from(rich.into_iter().map(|(s, _)| s).collect::<Vec<_>>())
            }
        })
        .collect()
}

fn strip_task_marker(t_start: &str, done: bool) -> Option<&str> {
    if done {
        for prefix in ["- [x] ", "- [X] ", "* [x] ", "* [X] ", "[x] ", "[X] "] {
            if let Some(rest) = t_start.strip_prefix(prefix) {
                return Some(rest);
            }
        }
        if let Some(rest) = strip_ci_prefix(t_start, "done:") {
            return Some(rest.trim_start());
        }
    } else {
        for prefix in ["- [ ] ", "* [ ] ", "[ ] "] {
            if let Some(rest) = t_start.strip_prefix(prefix) {
                return Some(rest);
            }
        }
        if let Some(rest) = strip_ci_prefix(t_start, "todo:") {
            return Some(rest.trim_start());
        }
    }
    None
}

fn strip_ci_prefix<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    s.get(..prefix.len())
        .filter(|head| head.eq_ignore_ascii_case(prefix))
        .and_then(|_| s.get(prefix.len()..))
}

pub fn extract_note_links(content: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut links = Vec::new();
    for line in content.lines() {
        for tok in parse_inline_tokens(line) {
            let candidate = match tok {
                InlineToken::NotePath(p) => Some(p),
                InlineToken::WikiLink(w) => {
                    if w.ends_with(".md") {
                        Some(w)
                    } else {
                        Some(format!("pages/{w}.md"))
                    }
                }
                _ => None,
            };
            if let Some(path) = candidate
                && seen.insert(path.clone())
            {
                links.push(path);
            }
        }
    }
    links
}

pub fn extract_tags_from_text(content: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for line in content.lines() {
        for tok in parse_inline_tokens(line) {
            if let InlineToken::Tag(tag) = tok {
                let lower = tag.to_ascii_lowercase();
                if seen.insert(lower.clone()) {
                    out.push(lower);
                }
            }
        }
    }
    out
}

pub fn clean_tags(tags: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in tags {
        let cleaned = raw.trim().trim_start_matches('#').trim();
        if cleaned.is_empty() || cleaned.eq_ignore_ascii_case("none") {
            continue;
        }
        let key = cleaned.to_ascii_lowercase();
        if seen.insert(key) {
            out.push(cleaned.to_string());
        }
    }
    out
}

pub fn is_task_line(line: &str) -> bool {
    let trimmed = line.trim_start();
    if trimmed.is_empty() {
        return false;
    }
    for prefix in [
        "- [ ] ", "- [x] ", "- [X] ", "* [ ] ", "* [x] ", "* [X] ", "[ ] ", "[x] ", "[X] ",
    ] {
        if trimmed.starts_with(prefix) {
            return true;
        }
    }
    let after_bullet = trimmed
        .strip_prefix("- ")
        .or_else(|| trimmed.strip_prefix("* "))
        .unwrap_or(trimmed);
    strip_ci_prefix(after_bullet, "todo:").is_some()
        || strip_ci_prefix(after_bullet, "done:").is_some()
}

pub fn extract_todoist_id(line: &str) -> Option<String> {
    let start = line.find("<!-- todoist:")?;
    let rest = &line[start + "<!-- todoist:".len()..];
    let end = rest.find("-->")?;
    let id = rest[..end].trim();
    if id.is_empty() {
        None
    } else {
        Some(id.to_string())
    }
}

pub fn extract_todoist_project(line: &str) -> Option<String> {
    let start = line.find("proj:\"")?;
    let rest = &line[start + "proj:\"".len()..];
    let end = rest.find('"')?;
    let val = rest[..end].trim();
    if val.is_empty() || val.eq_ignore_ascii_case("none") {
        None
    } else {
        Some(val.to_string())
    }
}

#[allow(clippy::too_many_arguments)]
pub fn format_task_line(
    title: &str,
    is_done: bool,
    due_date: Option<&str>,
    priority: Option<&str>,
    tags: &[String],
    recurrence: Option<&str>,
    project_name: Option<&str>,
    todoist_id: Option<&str>,
    indent: &str,
    prefix_style: TaskPrefixStyle,
) -> String {
    let prefix = match prefix_style {
        TaskPrefixStyle::Checkbox => {
            if is_done {
                "- [x]"
            } else {
                "- [ ]"
            }
        }
        TaskPrefixStyle::TodoDone => {
            if is_done {
                "done:"
            } else {
                "todo:"
            }
        }
    };

    let mut parts = vec![format!("{indent}{prefix} {}", title.trim())];
    for tag in clean_tags(tags) {
        parts.push(format!("#{tag}"));
    }
    if let Some(due) = due_date.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(format!("@due {due}"));
    }
    if let Some(prio) = priority
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty() && s != "none")
    {
        parts.push(format!("!{prio}"));
    }
    if let Some(rec) = recurrence
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("none"))
    {
        parts.push(format!("@every {rec}"));
    }
    if let Some(proj) = project_name
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("none"))
    {
        let escaped = proj.replace('"', "\\\"");
        parts.push(format!("proj:\"{escaped}\""));
    }
    if let Some(tid) = todoist_id
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("none"))
    {
        parts.push(format!("<!-- todoist:{tid} -->"));
    }
    parts.join(" ")
}

fn line_matches_task(
    line: &str,
    match_raw_text: Option<&str>,
    match_title: &str,
    match_todoist_id: Option<&str>,
) -> bool {
    if !is_task_line(line) {
        return false;
    }
    if let Some(tid) = match_todoist_id.filter(|s| !s.is_empty())
        && extract_todoist_id(line).as_deref() == Some(tid)
    {
        return true;
    }
    let norm_line = normalize_ws(line);
    if let Some(raw) = match_raw_text.map(str::trim).filter(|s| !s.is_empty()) {
        let norm_raw = normalize_ws(raw);
        if norm_line == norm_raw
            || norm_line == format!("- {norm_raw}")
            || format!("- {norm_line}") == norm_raw
        {
            return true;
        }
    }
    let clean_title = match_title.trim();
    if !clean_title.is_empty() {
        let stripped = strip_task_prefix(line.trim_start());
        let extracted = strip_task_metadata(stripped);
        if extracted.eq_ignore_ascii_case(clean_title) {
            return true;
        }
    }
    false
}

fn normalize_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn strip_task_prefix(t_start: &str) -> &str {
    for prefix in [
        "- [ ] ", "- [x] ", "- [X] ", "* [ ] ", "* [x] ", "* [X] ", "[ ] ", "[x] ", "[X] ", "- ",
        "* ",
    ] {
        if let Some(rest) = t_start.strip_prefix(prefix) {
            return strip_ci_prefix(rest, "todo:")
                .or_else(|| strip_ci_prefix(rest, "done:"))
                .unwrap_or(rest)
                .trim_start();
        }
    }
    strip_ci_prefix(t_start, "todo:")
        .or_else(|| strip_ci_prefix(t_start, "done:"))
        .unwrap_or(t_start)
        .trim_start()
}

fn strip_task_metadata(s: &str) -> &str {
    let mut end = s.len();
    for marker in [
        " @due ",
        " !",
        " #",
        " @every ",
        " proj:\"",
        " <!-- todoist:",
    ] {
        if let Some(idx) = s.find(marker) {
            end = end.min(idx);
        }
    }
    s[..end].trim()
}

/// Replace an existing matching task line in-place (deduplicating extra matches),
/// or append `formatted_line` if no match exists.
pub fn upsert_task_line(
    content: &str,
    match_raw_text: Option<&str>,
    match_title: &str,
    match_todoist_id: Option<&str>,
    formatted_line: &str,
) -> String {
    let had_trailing_nl = content.ends_with('\n') || content.is_empty();
    let mut out_lines: Vec<String> = Vec::new();
    let mut replaced = false;

    for line in content.lines() {
        let same_exact = normalize_ws(line) == normalize_ws(formatted_line);
        let matches =
            same_exact || line_matches_task(line, match_raw_text, match_title, match_todoist_id);
        if matches {
            if !replaced {
                out_lines.push(formatted_line.to_string());
                replaced = true;
            }
        } else {
            out_lines.push(line.to_string());
        }
    }

    if !replaced {
        out_lines.push(formatted_line.to_string());
    }

    let mut joined = out_lines.join("\n");
    if had_trailing_nl && !joined.is_empty() {
        joined.push('\n');
    }
    joined
}

/// Remove any task line matching the given task identity without touching headings or prose.
pub fn remove_task_line(
    content: &str,
    match_raw_text: Option<&str>,
    match_title: &str,
    match_todoist_id: Option<&str>,
) -> String {
    let had_trailing_nl = content.ends_with('\n');
    let out_lines: Vec<&str> = content
        .lines()
        .filter(|line| !line_matches_task(line, match_raw_text, match_title, match_todoist_id))
        .collect();
    let mut joined = out_lines.join("\n");
    if had_trailing_nl && !joined.is_empty() {
        joined.push('\n');
    }
    joined
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_inline_tokens_extracts_styles_links_and_tags() {
        let toks = parse_inline_tokens(
            "Check **urgent** `cmd` in pages/plan.md and [[roadmap]] #work #None",
        );
        assert!(toks.contains(&InlineToken::Bold("urgent".into())));
        assert!(toks.contains(&InlineToken::Code("cmd".into())));
        assert!(toks.contains(&InlineToken::NotePath("pages/plan.md".into())));
        assert!(toks.contains(&InlineToken::WikiLink("roadmap".into())));
        assert!(toks.contains(&InlineToken::Tag("work".into())));
        assert!(!toks.contains(&InlineToken::Tag("None".into())));
    }

    #[test]
    fn render_markdown_lines_formats_headings_fences_and_tasks() {
        let theme = Theme::default();
        let md = "# Title\n- [ ] Do task #uni\n- [x] Finished\n```rust\nlet x = 1;\n```\n";
        let lines = render_markdown_lines(md, &theme);
        assert!(lines.len() >= 6);
        let first_text: String = lines[0].spans.iter().map(|s| s.content.as_ref()).collect();
        assert_eq!(first_text, "Title");
    }

    #[test]
    fn extract_note_links_and_tags_deduplicate() {
        let content = "See pages/a.md and [[Topic]] and pages/a.md #Dev #dev #None";
        assert_eq!(
            extract_note_links(content),
            vec!["pages/a.md".to_string(), "pages/Topic.md".to_string()]
        );
        assert_eq!(extract_tags_from_text(content), vec!["dev".to_string()]);
    }

    #[test]
    fn format_task_line_strips_none_and_preserves_todoist_metadata() {
        let formatted = format_task_line(
            "Prepare lecture",
            false,
            Some("2026-12-20"),
            Some("high"),
            &["None".into(), "#Uni".into(), "uni".into()],
            Some("every week"),
            Some("School"),
            Some("abc123"),
            "",
            TaskPrefixStyle::Checkbox,
        );
        assert_eq!(
            formatted,
            "- [ ] Prepare lecture #Uni @due 2026-12-20 !high @every every week proj:\"School\" <!-- todoist:abc123 -->"
        );
    }

    #[test]
    fn upsert_task_line_updates_in_place_and_deduplicates_without_touching_heading() {
        let doc = "# Prepare lecture\n- [ ] Prepare lecture @due 2026-12-17 <!-- todoist:t1 -->\n- [ ] Prepare lecture @due 2026-12-17 <!-- todoist:t1 -->\n";
        let updated_line = format_task_line(
            "Prepare lecture",
            true,
            Some("2026-12-18"),
            None,
            &[],
            None,
            None,
            Some("t1"),
            "",
            TaskPrefixStyle::Checkbox,
        );
        let result = upsert_task_line(
            doc,
            Some("[ ] Prepare lecture @due 2026-12-17 <!-- todoist:t1 -->"),
            "Prepare lecture",
            Some("t1"),
            &updated_line,
        );
        assert_eq!(
            result,
            "# Prepare lecture\n- [x] Prepare lecture @due 2026-12-18 <!-- todoist:t1 -->\n"
        );
    }

    #[test]
    fn remove_task_line_preserves_headings_and_removes_task() {
        let doc = "# Demo\n- [ ] Demo\nSome prose\n";
        let result = remove_task_line(doc, Some("[ ] Demo"), "Demo", None);
        assert_eq!(result, "# Demo\nSome prose\n");
    }

    #[test]
    fn render_and_task_matching_handle_multibyte_utf8_at_byte_five() {
        let theme = Theme::default();
        let md = "\
# Unicode Test
30–130 animals per video
RGB ───────┐
├── States (S)
🟢 Direction 1 — Test
TODO: check unicode – dash
";
        let lines = render_markdown_lines_rich(md, &theme);
        assert_eq!(lines.len(), 6);
        assert!(is_task_line("TODO: check unicode – dash"));
        assert!(!is_task_line("RGB ───────┐"));
        assert!(!is_task_line("├── States (S)"));
        assert_eq!(strip_task_prefix("RGB ───────┐"), "RGB ───────┐");
    }
}
