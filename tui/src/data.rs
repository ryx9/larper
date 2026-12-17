use crate::calendar::{format_iso_day, parse_iso_day};
use crate::markdown::{
    TaskPrefixStyle, clean_tags, extract_tags_from_text, format_task_line, remove_task_line,
    upsert_task_line,
};
use chrono::{NaiveDate, Utc};
use rusqlite::{Connection, OpenFlags, params};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NoteScope {
    Pages,
    Journals,
    All,
}

impl NoteScope {
    pub fn next(self) -> Self {
        match self {
            Self::Pages => Self::Journals,
            Self::Journals => Self::All,
            Self::All => Self::Pages,
        }
    }

    pub fn prev(self) -> Self {
        match self {
            Self::Pages => Self::All,
            Self::Journals => Self::Pages,
            Self::All => Self::Journals,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Pages => "Pages",
            Self::Journals => "Journals",
            Self::All => "All",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoteEntry {
    pub filename: String,
    pub file_path: String,
    pub scope: NoteScope,
    pub title: String,
    pub content: String,
    pub modified_epoch: u64,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskRecord {
    pub id: i64,
    pub note_id: Option<i64>,
    pub file_path: String,
    pub title: String,
    pub raw_text: String,
    pub is_done: bool,
    pub due_date: Option<String>,
    pub priority: Option<String>,
    pub tags: Vec<String>,
    pub recurrence: Option<String>,
    pub todoist_id: Option<String>,
    pub todoist_project_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TagStat {
    pub name: String,
    pub note_count: usize,
    pub task_count: usize,
}

#[derive(Debug, Clone, Default)]
pub struct VaultSnapshot {
    pub notes: Vec<NoteEntry>,
    pub tasks: Vec<TaskRecord>,
    pub tags: Vec<TagStat>,
}

pub fn load_snapshot(active_folder: &Path, db_path: &Path) -> VaultSnapshot {
    let notes = load_notes_from_disk(active_folder);
    let tasks = load_tasks_from_db(db_path).unwrap_or_default();
    let tags = compute_tag_stats(&notes, &tasks);
    VaultSnapshot { notes, tasks, tags }
}

fn is_always_excluded_dir(name: &str) -> bool {
    name.starts_with('.')
        || matches!(
            name.to_ascii_lowercase().as_str(),
            "node_modules" | "target" | "dist" | "build" | "__pycache__" | "venv" | "vendor"
        )
}

fn is_root_repo_dir(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "mobile"
            | "tui"
            | "src"
            | "tests"
            | "docs"
            | "scripts"
            | "vector_db"
            | "assets"
            | "examples"
            | "screenshots"
    )
}

fn is_root_repo_doc(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "readme.md"
            | "contributing.md"
            | "code_of_conduct.md"
            | "security.md"
            | "changelog.md"
            | "license.md"
            | "agents.md"
            | "claude.md"
            | "support.md"
            | "authors.md"
    )
}

pub fn load_notes_from_disk(active_folder: &Path) -> Vec<NoteEntry> {
    let mut entries = Vec::new();
    if !active_folder.exists() {
        return entries;
    }
    let pages_dir = active_folder.join("pages");
    let journals_dir = active_folder.join("journals");
    if pages_dir.is_dir() || journals_dir.is_dir() {
        for dir in [&pages_dir, &journals_dir] {
            if dir.is_dir() {
                collect_markdown_files(active_folder, dir, &mut entries);
            }
        }
    } else {
        collect_markdown_files(active_folder, active_folder, &mut entries);
    }
    entries.sort_by(|a, b| {
        b.modified_epoch
            .cmp(&a.modified_epoch)
            .then_with(|| a.file_path.cmp(&b.file_path))
    });
    entries
}

fn collect_markdown_files(root: &Path, dir: &Path, out: &mut Vec<NoteEntry>) {
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    for entry in rd.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if is_always_excluded_dir(&name_str) {
            continue;
        }
        let path = entry.path();
        if ft.is_dir() {
            if dir == root && is_root_repo_dir(&name_str) {
                continue;
            }
            collect_markdown_files(root, &path, out);
            continue;
        }
        if !ft.is_file() && !ft.is_symlink() {
            continue;
        }
        if path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let Ok(rel) = path.strip_prefix(root) else {
            continue;
        };
        let rel_posix = rel.to_string_lossy().replace('\\', "/");
        if dir == root && is_root_repo_doc(&rel_posix) {
            continue;
        }
        let content = fs::read_to_string(&path).unwrap_or_default();
        let modified_epoch = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let scope = classify_note_scope(&rel_posix);
        let filename = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| rel_posix.clone());
        let title = extract_note_title(&content, &filename);
        let tags = extract_tags_from_text(&content);
        out.push(NoteEntry {
            filename,
            file_path: rel_posix,
            scope,
            title,
            content,
            modified_epoch,
            tags,
        });
    }
}

pub fn classify_note_scope(rel_path: &str) -> NoteScope {
    let lower = rel_path.to_ascii_lowercase();
    if lower.starts_with("journals/")
        || lower.starts_with("journal/")
        || lower.contains("/journals/")
    {
        NoteScope::Journals
    } else {
        NoteScope::Pages
    }
}

pub fn extract_note_title(content: &str, fallback_filename: &str) -> String {
    for line in content.lines() {
        let trimmed = line.trim();
        if let Some(h) = trimmed.strip_prefix("# ") {
            let clean = h.trim();
            if !clean.is_empty() {
                return clean.to_string();
            }
        }
    }
    fallback_filename.trim_end_matches(".md").to_string()
}

pub fn parse_db_tags(raw: Option<&str>) -> Vec<String> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Vec::new();
    };
    if s.starts_with('[')
        && let Ok(list) = serde_json::from_str::<Vec<String>>(s)
    {
        return clean_tags(&list);
    }
    let parts: Vec<String> = s.split(',').map(|p| p.trim().to_string()).collect();
    clean_tags(&parts)
}

pub fn load_tasks_from_db(db_path: &Path) -> Result<Vec<TaskRecord>, rusqlite::Error> {
    if !db_path.is_file() {
        return Ok(Vec::new());
    }
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.busy_timeout(Duration::from_millis(5000))?;

    let mut stmt = conn.prepare(
        "SELECT
            t.id,
            t.note_id,
            COALESCE(n.file_path, '') AS file_path,
            t.title,
            t.raw_text,
            COALESCE(t.is_done, 0) AS is_done,
            t.due_date,
            t.priority,
            t.tags,
            t.recurrence,
            t.todolist_id,
            t.todoist_project_name
         FROM tasks t
         LEFT JOIN notes n ON t.note_id = n.id
         WHERE COALESCE(t.is_deleted, 0) = 0
         ORDER BY
            COALESCE(t.is_done, 0) ASC,
            CASE WHEN t.due_date IS NULL OR t.due_date = '' THEN 1 ELSE 0 END ASC,
            t.due_date ASC,
            CASE LOWER(COALESCE(t.priority, ''))
                WHEN 'high' THEN 0
                WHEN 'p1' THEN 0
                WHEN 'medium' THEN 1
                WHEN 'p2' THEN 1
                WHEN 'low' THEN 2
                WHEN 'p3' THEN 2
                ELSE 3
            END ASC,
            t.id DESC",
    )?;

    let rows = stmt.query_map([], |row| {
        let raw_tags: Option<String> = row.get(8)?;
        let raw_file: String = row.get(2)?;
        Ok(TaskRecord {
            id: row.get(0)?,
            note_id: row.get(1)?,
            file_path: display_rel_path(&raw_file),
            title: row.get(3)?,
            raw_text: row.get(4)?,
            is_done: row.get::<_, i64>(5)? != 0,
            due_date: clean_opt_str(row.get(6)?),
            priority: clean_opt_str(row.get(7)?),
            tags: parse_db_tags(raw_tags.as_deref()),
            recurrence: clean_opt_str(row.get(9)?),
            todoist_id: clean_opt_str(row.get(10)?),
            todoist_project_name: clean_opt_str(row.get(11)?),
        })
    })?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

fn clean_opt_str(val: Option<String>) -> Option<String> {
    val.and_then(|s| {
        let t = s.trim();
        if t.is_empty() || t.eq_ignore_ascii_case("none") {
            None
        } else {
            Some(t.to_string())
        }
    })
}

fn display_rel_path(raw: &str) -> String {
    let normalized = raw.replace('\\', "/");
    for marker in ["/pages/", "/journals/"] {
        if let Some(idx) = normalized.find(marker) {
            return normalized[idx + 1..].to_string();
        }
    }
    normalized
}

pub fn compute_tag_stats(notes: &[NoteEntry], tasks: &[TaskRecord]) -> Vec<TagStat> {
    let mut map: BTreeMap<String, (usize, usize)> = BTreeMap::new();
    for n in notes {
        for tag in &n.tags {
            let key = tag.to_ascii_lowercase();
            let entry = map.entry(key).or_insert((0, 0));
            entry.0 += 1;
        }
    }
    for t in tasks {
        if t.is_done {
            continue;
        }
        for tag in &t.tags {
            let key = tag.to_ascii_lowercase();
            let entry = map.entry(key).or_insert((0, 0));
            entry.1 += 1;
        }
    }
    let mut out: Vec<TagStat> = map
        .into_iter()
        .map(|(name, (note_count, task_count))| TagStat {
            name,
            note_count,
            task_count,
        })
        .collect();
    out.sort_by(|a, b| {
        (b.note_count + b.task_count)
            .cmp(&(a.note_count + a.task_count))
            .then_with(|| a.name.cmp(&b.name))
    });
    out
}

pub fn normalize_note_rel_path(input: &str, default_dir: &str) -> Result<String, String> {
    let trimmed = input.trim().replace('\\', "/");
    if trimmed.is_empty() {
        return Err("empty path".into());
    }
    let p = Path::new(&trimmed);
    for comp in p.components() {
        match comp {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("path traversal or absolute path is not allowed".into());
            }
            _ => {}
        }
    }
    let mut rel = trimmed.trim_start_matches("./").to_string();
    if !rel.ends_with(".md") {
        rel.push_str(".md");
    }
    if !default_dir.is_empty() && !rel.starts_with("pages/") && !rel.starts_with("journals/") {
        rel = format!("{}/{}", default_dir.trim_end_matches('/'), rel);
    }
    Ok(rel)
}

pub fn ensure_today_journal(
    active_folder: &Path,
    today: NaiveDate,
) -> Result<String, std::io::Error> {
    let iso = format_iso_day(today);
    let rel = format!("journals/{iso}.md");
    let full = active_folder.join(&rel);
    if !full.exists() {
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&full, format!("# {iso}\n\n"))?;
    }
    Ok(rel)
}

pub fn create_note_if_missing(active_folder: &Path, rel_path: &str) -> Result<PathBuf, String> {
    let clean = normalize_note_rel_path(rel_path, "pages")?;
    let full = active_folder.join(&clean);
    if !full.exists() {
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let stem = full
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "note".into());
        fs::write(&full, format!("# {stem}\n\n")).map_err(|e| e.to_string())?;
    }
    Ok(full)
}

pub fn append_note_bullet_to_file(
    active_folder: &Path,
    rel_path: &str,
    text: &str,
    tags: &[String],
) -> Result<(), String> {
    let full = create_note_if_missing(active_folder, rel_path)?;
    let existing = fs::read_to_string(&full).unwrap_or_default();
    let tag_suffix = format_tag_suffix(text, tags);
    let line = format!("- {}{tag_suffix}", text.trim());
    let mut updated = existing;
    if !updated.is_empty() && !updated.ends_with('\n') {
        updated.push('\n');
    }
    updated.push_str(&line);
    updated.push('\n');
    fs::write(&full, updated).map_err(|e| e.to_string())
}

pub fn append_event_to_journal(
    active_folder: &Path,
    today: NaiveDate,
    text: &str,
    date: Option<&str>,
    time: Option<&str>,
    tags: &[String],
) -> Result<String, std::io::Error> {
    let rel = ensure_today_journal(active_folder, today)?;
    let full = active_folder.join(&rel);
    let existing = fs::read_to_string(&full).unwrap_or_default();
    let when_parts: Vec<&str> = [date, time]
        .into_iter()
        .flatten()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    let tag_suffix = format_tag_suffix(text, tags);
    let line = if when_parts.is_empty() {
        format!("- {}{tag_suffix}", text.trim())
    } else {
        format!("- [{}] {}{tag_suffix}", when_parts.join(" "), text.trim())
    };
    let mut updated = existing;
    if !updated.is_empty() && !updated.ends_with('\n') {
        updated.push('\n');
    }
    updated.push_str(&line);
    updated.push('\n');
    fs::write(&full, updated)?;
    Ok(rel)
}

fn format_tag_suffix(text: &str, tags: &[String]) -> String {
    let extra: Vec<String> = clean_tags(tags)
        .into_iter()
        .filter(|t| !text.contains(&format!("#{t}")))
        .map(|t| format!("#{t}"))
        .collect();
    if extra.is_empty() {
        String::new()
    } else {
        format!(" {}", extra.join(" "))
    }
}

/// Fallback local SQLite + Markdown task creation when Python bridge isn't active.
#[allow(clippy::too_many_arguments)]
pub fn create_local_task(
    active_folder: &Path,
    db_path: &Path,
    title: &str,
    due_date: Option<&str>,
    priority: Option<&str>,
    tags: &[String],
    recurrence: Option<&str>,
    file_path: Option<&str>,
    today: NaiveDate,
) -> Result<i64, String> {
    let clean_title = title.trim();
    if clean_title.is_empty() {
        return Err("task title cannot be empty".into());
    }
    let rel = match file_path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(fp) => normalize_note_rel_path(fp, "pages")?,
        None => {
            let target_day = due_date.and_then(parse_iso_day).unwrap_or(today);
            ensure_today_journal(active_folder, target_day).map_err(|e| e.to_string())?
        }
    };
    let full = active_folder.join(&rel);
    if !full.exists() {
        create_note_if_missing(active_folder, &rel)?;
    }

    let cleaned_tags = clean_tags(tags);
    let line = format_task_line(
        clean_title,
        false,
        due_date,
        priority,
        &cleaned_tags,
        recurrence,
        None,
        None,
        "",
        TaskPrefixStyle::Checkbox,
    );

    let existing = fs::read_to_string(&full).unwrap_or_default();
    let updated_md = upsert_task_line(&existing, Some(&line), clean_title, None, &line);
    fs::write(&full, &updated_md).map_err(|e| e.to_string())?;

    let conn = open_rw(db_path).map_err(|e| e.to_string())?;
    let note_id = ensure_note_row(&conn, &rel, &updated_md).map_err(|e| e.to_string())?;
    let raw_text = line.trim_start_matches("- ").to_string();
    let tags_json = serde_json::to_string(&cleaned_tags).unwrap_or_else(|_| "[]".into());
    let now = Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO tasks (note_id, raw_text, title, is_done, is_deleted, due_date, priority, tags, recurrence, sync_status, revision, updated_at)
         VALUES (?1, ?2, ?3, 0, 0, ?4, ?5, ?6, ?7, 'pending', 1, ?8)",
        params![
            note_id,
            raw_text,
            clean_title,
            due_date.map(str::trim).filter(|s| !s.is_empty()),
            priority.map(str::trim).filter(|s| !s.is_empty()),
            tags_json,
            recurrence.map(str::trim).filter(|s| !s.is_empty()),
            now
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

#[allow(clippy::too_many_arguments)]
pub fn update_local_task(
    active_folder: &Path,
    db_path: &Path,
    task: &TaskRecord,
    title: Option<&str>,
    is_done: Option<bool>,
    due_date: Option<Option<&str>>,
    priority: Option<Option<&str>>,
    tags: Option<&[String]>,
    recurrence: Option<Option<&str>>,
) -> Result<(), String> {
    let new_title = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&task.title)
        .to_string();
    let new_done = is_done.unwrap_or(task.is_done);
    let new_due = match due_date {
        Some(v) => v
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        None => task.due_date.clone(),
    };
    let new_prio = match priority {
        Some(v) => v
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        None => task.priority.clone(),
    };
    let new_tags = match tags {
        Some(v) => clean_tags(v),
        None => clean_tags(&task.tags),
    };
    let new_rec = match recurrence {
        Some(v) => v
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        None => task.recurrence.clone(),
    };

    let formatted = format_task_line(
        &new_title,
        new_done,
        new_due.as_deref(),
        new_prio.as_deref(),
        &new_tags,
        new_rec.as_deref(),
        task.todoist_project_name.as_deref(),
        task.todoist_id.as_deref(),
        "",
        TaskPrefixStyle::Checkbox,
    );

    if !task.file_path.is_empty() {
        let full = active_folder.join(&task.file_path);
        if full.is_file() {
            let existing = fs::read_to_string(&full).unwrap_or_default();
            let updated_md = upsert_task_line(
                &existing,
                Some(&task.raw_text),
                &task.title,
                task.todoist_id.as_deref(),
                &formatted,
            );
            fs::write(&full, &updated_md).map_err(|e| e.to_string())?;
            if let Ok(conn) = open_rw(db_path) {
                let _ = conn.execute(
                    "UPDATE notes SET raw_content = ?1, revision = COALESCE(revision, 1) + 1 WHERE file_path = ?2",
                    params![updated_md, task.file_path],
                );
            }
        }
    }

    if db_path.is_file() {
        let conn = open_rw(db_path).map_err(|e| e.to_string())?;
        let new_raw = formatted.trim_start_matches("- ").to_string();
        let tags_json = serde_json::to_string(&new_tags).unwrap_or_else(|_| "[]".into());
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE tasks
             SET title = ?1, is_done = ?2, due_date = ?3, priority = ?4, tags = ?5,
                 recurrence = ?6, raw_text = ?7, sync_status = 'pending',
                 revision = COALESCE(revision, 1) + 1, updated_at = ?8
             WHERE id = ?9",
            params![
                new_title,
                i64::from(new_done),
                new_due,
                new_prio,
                tags_json,
                new_rec,
                new_raw,
                now,
                task.id
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn delete_local_task(
    active_folder: &Path,
    db_path: &Path,
    task: &TaskRecord,
) -> Result<(), String> {
    if !task.file_path.is_empty() {
        let full = active_folder.join(&task.file_path);
        if full.is_file() {
            let existing = fs::read_to_string(&full).unwrap_or_default();
            let updated_md = remove_task_line(
                &existing,
                Some(&task.raw_text),
                &task.title,
                task.todoist_id.as_deref(),
            );
            fs::write(&full, &updated_md).map_err(|e| e.to_string())?;
            if let Ok(conn) = open_rw(db_path) {
                let _ = conn.execute(
                    "UPDATE notes SET raw_content = ?1, revision = COALESCE(revision, 1) + 1 WHERE file_path = ?2",
                    params![updated_md, task.file_path],
                );
            }
        }
    }
    if db_path.is_file() {
        let conn = open_rw(db_path).map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE tasks SET is_deleted = 1, sync_status = 'pending', revision = COALESCE(revision, 1) + 1, updated_at = ?1 WHERE id = ?2",
            params![now, task.id],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn delete_local_note(
    active_folder: &Path,
    db_path: &Path,
    rel_path: &str,
) -> Result<(), String> {
    let clean = normalize_note_rel_path(rel_path, "")?;
    let full = active_folder.join(&clean);
    if full.is_file() {
        fs::remove_file(&full).map_err(|e| e.to_string())?;
    }
    if db_path.is_file() {
        let conn = open_rw(db_path).map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let _ = conn.execute(
            "UPDATE notes SET deleted_at = ?1 WHERE file_path = ?2",
            params![now, clean],
        );
    }
    Ok(())
}

fn open_rw(db_path: &Path) -> Result<Connection, rusqlite::Error> {
    let conn = Connection::open(db_path)?;
    conn.busy_timeout(Duration::from_millis(5000))?;
    Ok(conn)
}

fn ensure_note_row(
    conn: &Connection,
    rel_path: &str,
    raw_content: &str,
) -> Result<i64, rusqlite::Error> {
    if let Ok(id) = conn.query_row(
        "SELECT id FROM notes WHERE file_path = ?1",
        params![rel_path],
        |r| r.get::<_, i64>(0),
    ) {
        conn.execute(
            "UPDATE notes SET raw_content = ?1, deleted_at = NULL, revision = COALESCE(revision, 1) + 1 WHERE id = ?2",
            params![raw_content, id],
        )?;
        return Ok(id);
    }
    let now = Utc::now().to_rfc3339();
    let title = extract_note_title(raw_content, rel_path);
    let note_type = if classify_note_scope(rel_path) == NoteScope::Journals {
        "journal"
    } else {
        "page"
    };
    conn.execute(
        "INSERT INTO notes (file_path, title, note_type, raw_content, created_at, updated_at, revision)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5, 1)",
        params![rel_path, title, note_type, raw_content, now],
    )?;
    Ok(conn.last_insert_rowid())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn setup_test_db(db_path: &Path) {
        let conn = Connection::open(db_path).unwrap();
        conn.execute_batch(
            "
            CREATE TABLE notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                file_path TEXT UNIQUE NOT NULL,
                title TEXT NOT NULL,
                note_type TEXT NOT NULL,
                raw_content TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                deleted_at TEXT,
                revision INTEGER NOT NULL DEFAULT 1
            );
            CREATE TABLE tasks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                note_id INTEGER,
                block_id INTEGER,
                raw_text TEXT NOT NULL,
                title TEXT NOT NULL,
                is_done INTEGER DEFAULT 0,
                is_deleted INTEGER DEFAULT 0,
                due_date TEXT,
                todoist_due_timezone TEXT,
                priority TEXT,
                tags TEXT,
                recurrence TEXT,
                start_date TEXT,
                todolist_id TEXT UNIQUE,
                todoist_project_id TEXT,
                todoist_project_name TEXT,
                gcal_event_id TEXT,
                sync_status TEXT DEFAULT 'pending',
                last_synced_at TEXT,
                revision INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT
            );
            ",
        )
        .unwrap();
    }

    #[test]
    fn normalize_note_rel_path_blocks_traversal_and_adds_defaults() {
        assert_eq!(
            normalize_note_rel_path("roadmap", "pages").unwrap(),
            "pages/roadmap.md"
        );
        assert_eq!(
            normalize_note_rel_path("journals/2026-12-17", "pages").unwrap(),
            "journals/2026-12-17.md"
        );
        assert!(normalize_note_rel_path("../secret.md", "pages").is_err());
        assert!(normalize_note_rel_path("/etc/passwd", "pages").is_err());
        assert!(normalize_note_rel_path("", "pages").is_err());
    }

    #[test]
    fn load_notes_skips_hidden_dirs_and_classifies_scopes() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("pages")).unwrap();
        fs::create_dir_all(root.join("journals")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();

        fs::write(root.join("pages/arch.md"), "# Architecture\n#dev #rust").unwrap();
        fs::write(
            root.join("journals/2026-12-17.md"),
            "# 2026-12-17\nDaily log #None",
        )
        .unwrap();
        fs::write(root.join(".git/ignored.md"), "# secret").unwrap();

        let notes = load_notes_from_disk(root);
        assert_eq!(notes.len(), 2);
        let arch = notes
            .iter()
            .find(|n| n.file_path == "pages/arch.md")
            .unwrap();
        assert_eq!(arch.scope, NoteScope::Pages);
        assert_eq!(arch.title, "Architecture");
        assert_eq!(arch.tags, vec!["dev".to_string(), "rust".to_string()]);

        let j = notes
            .iter()
            .find(|n| n.file_path == "journals/2026-12-17.md")
            .unwrap();
        assert_eq!(j.scope, NoteScope::Journals);
        assert!(j.tags.is_empty());
    }

    #[test]
    fn parse_db_tags_handles_json_csv_and_none() {
        assert_eq!(
            parse_db_tags(Some(r##"["None", "uni", "#work"]"##)),
            vec!["uni", "work"]
        );
        assert_eq!(parse_db_tags(Some("None, dev, #ops")), vec!["dev", "ops"]);
        assert!(parse_db_tags(Some("None")).is_empty());
        assert!(parse_db_tags(None).is_empty());
    }

    #[test]
    fn local_task_crud_syncs_db_and_markdown_without_duplicates() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        let db = root.join("notes.db");
        setup_test_db(&db);
        let today = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();

        let id = create_local_task(
            root,
            &db,
            "Review PR",
            Some("2026-12-18"),
            Some("high"),
            &["dev".into(), "None".into()],
            None,
            None,
            today,
        )
        .unwrap();
        assert!(id > 0);

        let tasks = load_tasks_from_db(&db).unwrap();
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].title, "Review PR");
        assert_eq!(tasks[0].file_path, "journals/2026-12-18.md");
        assert_eq!(tasks[0].tags, vec!["dev".to_string()]);

        update_local_task(
            root,
            &db,
            &tasks[0],
            Some("Review PR v2"),
            Some(true),
            Some(Some("2026-12-19")),
            Some(Some("medium")),
            Some(&["ops".into()]),
            Some(None),
        )
        .unwrap();

        let updated_tasks = load_tasks_from_db(&db).unwrap();
        assert_eq!(updated_tasks.len(), 1);
        assert!(updated_tasks[0].is_done);
        assert_eq!(updated_tasks[0].title, "Review PR v2");

        let md = fs::read_to_string(root.join("journals/2026-12-18.md")).unwrap();
        assert_eq!(md.matches("Review PR v2").count(), 1);
        assert!(md.contains("- [x] Review PR v2 #ops @due 2026-12-19 !medium"));

        delete_local_task(root, &db, &updated_tasks[0]).unwrap();
        assert!(load_tasks_from_db(&db).unwrap().is_empty());
        let md_after_del = fs::read_to_string(root.join("journals/2026-12-18.md")).unwrap();
        assert!(!md_after_del.contains("Review PR v2"));
    }

    #[test]
    fn compute_tag_stats_and_journal_helpers_work() {
        let dir = TempDir::new().unwrap();
        let today = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();
        let rel = append_event_to_journal(
            dir.path(),
            today,
            "Team sync",
            Some("2026-12-17"),
            Some("15:00"),
            &["work".into()],
        )
        .unwrap();
        assert_eq!(rel, "journals/2026-12-17.md");
        let md = fs::read_to_string(dir.path().join(&rel)).unwrap();
        assert!(md.contains("- [2026-12-17 15:00] Team sync #work"));

        let notes = load_notes_from_disk(dir.path());
        let stats = compute_tag_stats(&notes, &[]);
        assert_eq!(
            stats,
            vec![TagStat {
                name: "work".into(),
                note_count: 1,
                task_count: 0,
            }]
        );
    }

    #[test]
    fn load_notes_ignores_repo_docs_and_repo_dirs_in_structured_vault() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("pages")).unwrap();
        fs::create_dir_all(root.join("journals")).unwrap();
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::create_dir_all(root.join("tui")).unwrap();
        fs::create_dir_all(root.join("mobile/node_modules/pkg")).unwrap();
        fs::create_dir_all(root.join(".github")).unwrap();
        fs::create_dir_all(root.join("benchmarks")).unwrap();

        fs::write(root.join("pages/arch.md"), "# Arch").unwrap();
        fs::write(root.join("journals/2026-12-17.md"), "# Today").unwrap();
        fs::write(root.join("README.md"), "# Repo Readme").unwrap();
        fs::write(root.join("CONTRIBUTING.md"), "# Contributing").unwrap();
        fs::write(root.join("CODE_OF_CONDUCT.md"), "# CoC").unwrap();
        fs::write(root.join("SECURITY.md"), "# Security").unwrap();
        fs::write(root.join("CHANGELOG.md"), "# Changelog").unwrap();
        fs::write(root.join("docs/TUI.md"), "# TUI Docs").unwrap();
        fs::write(root.join("tui/README.md"), "# Rust TUI").unwrap();
        fs::write(root.join("mobile/node_modules/pkg/index.md"), "# Pkg").unwrap();
        fs::write(root.join(".github/PULL_REQUEST_TEMPLATE.md"), "# PR").unwrap();
        fs::write(root.join("benchmarks/report.md"), "# Bench").unwrap();

        let paths: Vec<String> = load_notes_from_disk(root)
            .into_iter()
            .map(|n| n.file_path)
            .collect();
        assert_eq!(paths.len(), 2);
        assert!(paths.contains(&"pages/arch.md".to_string()));
        assert!(paths.contains(&"journals/2026-12-17.md".to_string()));
    }

    #[test]
    fn load_notes_skips_repo_boilerplate_and_build_dirs_in_flat_vault() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::create_dir_all(root.join("nested/node_modules/pkg")).unwrap();

        fs::write(root.join("scratch.md"), "# Scratch").unwrap();
        fs::write(root.join("README.md"), "# Repo Readme").unwrap();
        fs::write(root.join("CONTRIBUTING.md"), "# Contributing").unwrap();
        fs::write(root.join("CODE_OF_CONDUCT.md"), "# CoC").unwrap();
        fs::write(root.join("SECURITY.md"), "# Security").unwrap();
        fs::write(root.join("docs/TUI.md"), "# Docs").unwrap();
        fs::write(root.join("nested/node_modules/pkg/readme.md"), "# Dep").unwrap();

        let paths: Vec<String> = load_notes_from_disk(root)
            .into_iter()
            .map(|n| n.file_path)
            .collect();
        assert_eq!(paths, vec!["scratch.md".to_string()]);
    }
}
