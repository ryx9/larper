use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    pub project_root: PathBuf,
    pub active_folder: PathBuf,
    pub db_path: PathBuf,
    pub api_host: String,
    pub api_port: u16,
    pub api_enabled: bool,
    pub todoist_enabled: bool,
    pub llm_label: String,
    pub has_llm_key: bool,
    pub mouse_capture: bool,
}

impl Config {
    /// Walk upward from `start` until a directory containing `config.py` or
    /// `pyproject.toml` is found, falling back to `start`.
    pub fn detect_project_root(start: &Path) -> PathBuf {
        let abs = fs::canonicalize(start).unwrap_or_else(|_| start.to_path_buf());
        let mut cursor: Option<&Path> = Some(abs.as_path());
        while let Some(dir) = cursor {
            if dir.join("config.py").is_file() || dir.join("pyproject.toml").is_file() {
                return dir.to_path_buf();
            }
            cursor = dir.parent();
        }
        abs
    }

    pub fn load() -> Self {
        let cwd = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
        let root = Self::detect_project_root(&cwd);
        Self::load_from_root(&root)
    }

    pub fn load_from_root(project_root: &Path) -> Self {
        let env_path = project_root.join(".env");
        let dotenv_map = fs::read_to_string(&env_path)
            .map(|raw| parse_env_file(&raw))
            .unwrap_or_default();
        Self::from_sources(project_root, &dotenv_map, |key| env::var(key).ok())
    }

    pub fn from_sources(
        project_root: &Path,
        dotenv_map: &BTreeMap<String, String>,
        env_lookup: impl Fn(&str) -> Option<String>,
    ) -> Self {
        let get = |key: &str| -> Option<String> {
            env_lookup(key)
                .filter(|v| !v.is_empty())
                .or_else(|| dotenv_map.get(key).cloned())
        };

        let raw_active = get("ACTIVE_FOLDER").unwrap_or_else(|| ".".to_string());
        let active_folder = resolve_path_against(raw_active.trim(), project_root);

        let raw_db = get("DB_PATH").unwrap_or_else(|| "notes.db".to_string());
        let db_path = resolve_path_against(raw_db.trim(), &active_folder);

        let api_host = get("API_HOST").unwrap_or_else(|| "127.0.0.1".to_string());
        let api_port = get("API_PORT")
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(8765);
        let api_enabled = get("API_ENABLED").map(|v| parse_bool(&v)).unwrap_or(true);
        let todoist_enabled = get("TODOIST_ENABLED")
            .map(|v| parse_bool(&v))
            .unwrap_or(false);
        let mouse_capture = get("LARPER_MOUSE").map(|v| parse_bool(&v)).unwrap_or(true);

        let has_anthropic = get("ANTHROPIC_API_KEY")
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
        let has_gemini = get("GEMINI_API_KEY")
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
        let has_openrouter = get("OPENROUTER_API_KEY")
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);

        let (has_llm_key, llm_label) = if has_anthropic {
            (true, "claude".to_string())
        } else if has_gemini {
            (true, "gemini".to_string())
        } else if has_openrouter {
            (true, "openrouter".to_string())
        } else {
            (false, "local".to_string())
        };

        Self {
            project_root: project_root.to_path_buf(),
            active_folder,
            db_path,
            api_host,
            api_port,
            api_enabled,
            todoist_enabled,
            llm_label,
            has_llm_key,
            mouse_capture,
        }
    }

    pub fn resolve_editor(&self) -> Option<String> {
        self.resolve_editor_with(find_in_path, |k| env::var(k).ok())
    }

    pub fn resolve_editor_with(
        &self,
        which_fn: impl Fn(&str) -> Option<PathBuf>,
        env_lookup: impl Fn(&str) -> Option<String>,
    ) -> Option<String> {
        if let Some(val) = env_lookup("LARPER_EDITOR") {
            let trimmed = val.trim();
            if let Some(bin) = trimmed.split_whitespace().next()
                && (Path::new(bin).is_absolute() || which_fn(bin).is_some())
            {
                return Some(bin.to_string());
            }
        }
        for preferred in ["nvim", "vim"] {
            if let Some(found) = which_fn(preferred) {
                return Some(found.to_string_lossy().into_owned());
            }
        }
        for candidate_env in ["VISUAL", "EDITOR"] {
            if let Some(val) = env_lookup(candidate_env) {
                let trimmed = val.trim();
                if let Some(bin) = trimmed.split_whitespace().next()
                    && (Path::new(bin).is_absolute() || which_fn(bin).is_some())
                {
                    return Some(bin.to_string());
                }
            }
        }
        for fallback in ["vi", "nano"] {
            if let Some(found) = which_fn(fallback) {
                return Some(found.to_string_lossy().into_owned());
            }
        }
        None
    }

    pub fn resolve_python_command(&self) -> Option<(String, Vec<String>)> {
        self.resolve_python_command_with(find_in_path)
    }

    pub fn resolve_python_command_with(
        &self,
        which_fn: impl Fn(&str) -> Option<PathBuf>,
    ) -> Option<(String, Vec<String>)> {
        let venv_python = self.project_root.join(".venv").join("bin").join("python");
        if venv_python.is_file() {
            return Some((
                venv_python.to_string_lossy().into_owned(),
                vec!["-m".into(), "src.TUI.bridge".into()],
            ));
        }
        if let Some(uv) = which_fn("uv") {
            return Some((
                uv.to_string_lossy().into_owned(),
                vec![
                    "run".into(),
                    "python".into(),
                    "-m".into(),
                    "src.TUI.bridge".into(),
                ],
            ));
        }
        for bin in ["python3", "python"] {
            if let Some(py) = which_fn(bin) {
                return Some((
                    py.to_string_lossy().into_owned(),
                    vec!["-m".into(), "src.TUI.bridge".into()],
                ));
            }
        }
        None
    }
}

pub fn parse_env_file(contents: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for raw_line in contents.lines() {
        let mut line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(stripped) = line.strip_prefix("export ") {
            line = stripped.trim_start();
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let key = k.trim();
        if key.is_empty() {
            continue;
        }
        let val = clean_env_value(v.trim());
        map.insert(key.to_string(), val);
    }
    map
}

fn clean_env_value(raw: &str) -> String {
    if raw.len() >= 2
        && ((raw.starts_with('"') && raw.ends_with('"'))
            || (raw.starts_with('\'') && raw.ends_with('\'')))
    {
        return raw[1..raw.len() - 1].to_string();
    }
    if let Some((before_comment, _)) = raw.split_once(" #") {
        return before_comment.trim().to_string();
    }
    raw.to_string()
}

pub fn parse_bool(val: &str) -> bool {
    matches!(
        val.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "yes" | "on"
    )
}

pub fn resolve_path_against(raw: &str, base: &Path) -> PathBuf {
    let cleaned = raw.trim_matches(|c| c == '"' || c == '\'');
    let p = PathBuf::from(cleaned);
    let joined = if p.is_absolute() { p } else { base.join(p) };
    fs::canonicalize(&joined).unwrap_or(joined)
}

pub fn find_in_path(bin: &str) -> Option<PathBuf> {
    if bin.is_empty() {
        return None;
    }
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        let candidate = dir.join(bin);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn parse_env_file_handles_comments_exports_and_quotes() {
        let raw = r#"
# comment line
ACTIVE_FOLDER="/tmp/vault"
export DB_PATH='custom.db'
TODOIST_ENABLED=true # trailing inline comment
EMPTY=
MALFORMED_LINE
"#;
        let parsed = parse_env_file(raw);
        assert_eq!(
            parsed.get("ACTIVE_FOLDER").map(String::as_str),
            Some("/tmp/vault")
        );
        assert_eq!(parsed.get("DB_PATH").map(String::as_str), Some("custom.db"));
        assert_eq!(
            parsed.get("TODOIST_ENABLED").map(String::as_str),
            Some("true")
        );
        assert_eq!(parsed.get("EMPTY").map(String::as_str), Some(""));
        assert!(!parsed.contains_key("MALFORMED_LINE"));
    }

    #[test]
    fn parse_bool_handles_variants() {
        for truthy in ["1", "true", "TRUE", "yes", "on"] {
            assert!(parse_bool(truthy), "{truthy} should be true");
        }
        for falsy in ["0", "false", "no", "off", ""] {
            assert!(!parse_bool(falsy), "{falsy} should be false");
        }
    }

    #[test]
    fn from_sources_gives_process_env_precedence_and_resolves_paths() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        let vault = root.join("vault");
        fs::create_dir_all(&vault).unwrap();

        let mut dotenv = BTreeMap::new();
        dotenv.insert("ACTIVE_FOLDER".into(), "vault".into());
        dotenv.insert("DB_PATH".into(), "notes.db".into());
        dotenv.insert("API_PORT".into(), "8765".into());
        dotenv.insert("GEMINI_API_KEY".into(), "gem-key".into());

        let cfg = Config::from_sources(root, &dotenv, |k| match k {
            "API_PORT" => Some("9000".into()),
            "TODOIST_ENABLED" => Some("true".into()),
            _ => None,
        });

        assert_eq!(cfg.active_folder, fs::canonicalize(&vault).unwrap());
        assert_eq!(cfg.db_path, cfg.active_folder.join("notes.db"));
        assert_eq!(cfg.api_port, 9000);
        assert!(cfg.todoist_enabled);
        assert!(cfg.has_llm_key);
        assert_eq!(cfg.llm_label, "gemini");
        assert!(cfg.mouse_capture);

        let cfg_no_mouse = Config::from_sources(root, &dotenv, |k| match k {
            "LARPER_MOUSE" => Some("false".into()),
            _ => None,
        });
        assert!(!cfg_no_mouse.mouse_capture);
    }

    #[test]
    fn from_sources_prefers_claude_then_gemini_then_openrouter() {
        let dir = TempDir::new().unwrap();
        let mut dotenv = BTreeMap::new();
        dotenv.insert("OPENROUTER_API_KEY".into(), "or".into());
        let cfg_or = Config::from_sources(dir.path(), &dotenv, |_| None);
        assert_eq!(cfg_or.llm_label, "openrouter");

        dotenv.insert("ANTHROPIC_API_KEY".into(), "sk-ant".into());
        dotenv.insert("GEMINI_API_KEY".into(), "gem".into());
        let cfg_claude = Config::from_sources(dir.path(), &dotenv, |_| None);
        assert_eq!(cfg_claude.llm_label, "claude");
    }

    #[test]
    fn detect_project_root_walks_up_to_config_py() {
        let dir = TempDir::new().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        fs::write(root.join("config.py"), "").unwrap();
        let nested = root.join("a/b/c");
        fs::create_dir_all(&nested).unwrap();

        assert_eq!(Config::detect_project_root(&nested), root);
    }

    #[test]
    fn resolve_editor_prefers_nvim_over_generic_editor_env() {
        let dir = TempDir::new().unwrap();
        let cfg = Config::load_from_root(dir.path());

        let prefer_nvim = cfg.resolve_editor_with(
            |b| match b {
                "nvim" => Some(PathBuf::from("/usr/bin/nvim")),
                "hx" => Some(PathBuf::from("/usr/bin/hx")),
                _ => None,
            },
            |k| (k == "EDITOR" || k == "VISUAL").then(|| "hx".into()),
        );
        assert_eq!(prefer_nvim.as_deref(), Some("/usr/bin/nvim"));

        let explicit_override = cfg.resolve_editor_with(
            |b| match b {
                "nvim" => Some(PathBuf::from("/usr/bin/nvim")),
                "hx" => Some(PathBuf::from("/usr/bin/hx")),
                _ => None,
            },
            |k| (k == "LARPER_EDITOR").then(|| "hx".into()),
        );
        assert_eq!(explicit_override.as_deref(), Some("hx"));

        let fallback_env = cfg.resolve_editor_with(
            |b| (b == "hx").then(|| PathBuf::from("/usr/bin/hx")),
            |k| (k == "EDITOR").then(|| "hx --wait".into()),
        );
        assert_eq!(fallback_env.as_deref(), Some("hx"));
    }

    #[test]
    fn resolve_python_command_prefers_venv_then_uv() {
        let dir = TempDir::new().unwrap();
        let cfg = Config::load_from_root(dir.path());

        let uv_only =
            cfg.resolve_python_command_with(|b| (b == "uv").then(|| PathBuf::from("/usr/bin/uv")));
        assert_eq!(
            uv_only,
            Some((
                "/usr/bin/uv".into(),
                vec![
                    "run".into(),
                    "python".into(),
                    "-m".into(),
                    "src.TUI.bridge".into()
                ]
            ))
        );

        let venv_bin = dir.path().join(".venv/bin");
        fs::create_dir_all(&venv_bin).unwrap();
        fs::write(venv_bin.join("python"), "").unwrap();

        let with_venv = cfg.resolve_python_command_with(|_| None);
        assert_eq!(
            with_venv.as_ref().map(|x| x.0.clone()),
            Some(venv_bin.join("python").to_string_lossy().into_owned())
        );
    }
}
