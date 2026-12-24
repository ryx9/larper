use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum BridgeRequest {
    Ping,
    Ask {
        query: String,
    },
    HybridSearch {
        query: String,
        limit: usize,
    },
    TaskCreate {
        title: String,
        due_date: Option<String>,
        priority: Option<String>,
        tags: Vec<String>,
        recurrence: Option<String>,
        file_path: Option<String>,
    },
    TaskUpdate {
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
    TaskDelete {
        id: i64,
    },
    NoteDelete {
        file_path: String,
    },
    NoteParse {
        file_path: String,
    },
    TodoistSync,
    Shutdown,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SearchHit {
    pub title: String,
    pub file_path: String,
    #[serde(default)]
    pub snippet: String,
    #[serde(default)]
    pub score: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum BridgeEvent {
    Ready {
        llm_label: String,
        has_llm_key: bool,
        api_running: bool,
        todoist_enabled: bool,
    },
    AgentThinking,
    AgentToolCall {
        tool: String,
    },
    AgentToolResult {
        tool: String,
        ok: bool,
    },
    AgentChunk {
        text: String,
    },
    AgentDone {
        reply: String,
        intent: String,
        #[serde(default)]
        action_text: String,
        #[serde(default)]
        action_date: Option<String>,
        #[serde(default)]
        action_time: Option<String>,
        #[serde(default)]
        action_tags: Vec<String>,
        #[serde(default)]
        tool_calls: Vec<String>,
        #[serde(default)]
        references: Vec<String>,
    },
    SearchResults {
        query: String,
        results: Vec<SearchHit>,
    },
    VaultChanged {
        path: Option<String>,
    },
    TaskApplied {
        op: String,
        ok: bool,
        error: Option<String>,
    },
    NoteApplied {
        op: String,
        file_path: String,
        ok: bool,
        error: Option<String>,
    },
    Status {
        message: String,
    },
    Error {
        message: String,
    },
}

pub fn serialize_request(req: &BridgeRequest) -> Result<String, serde_json::Error> {
    serde_json::to_string(req)
}

pub fn parse_event_line(line: &str) -> Option<BridgeEvent> {
    let trimmed = line.trim();
    if trimmed.is_empty() || !trimmed.starts_with('{') {
        return None;
    }
    serde_json::from_str::<BridgeEvent>(trimmed).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serialize_request_roundtrips_all_variants() {
        let reqs = vec![
            BridgeRequest::Ping,
            BridgeRequest::Ask {
                query: "what is due today?".into(),
            },
            BridgeRequest::HybridSearch {
                query: "lecture".into(),
                limit: 12,
            },
            BridgeRequest::TaskCreate {
                title: "Read paper".into(),
                due_date: Some("2026-12-20".into()),
                priority: Some("high".into()),
                tags: vec!["uni".into()],
                recurrence: None,
                file_path: None,
            },
            BridgeRequest::TaskUpdate {
                id: 42,
                title: Some("Updated".into()),
                is_done: Some(true),
                due_date: None,
                clear_due: true,
                priority: None,
                clear_priority: false,
                tags: None,
                recurrence: None,
                clear_recurrence: false,
            },
            BridgeRequest::TaskDelete { id: 42 },
            BridgeRequest::NoteDelete {
                file_path: "pages/old.md".into(),
            },
            BridgeRequest::NoteParse {
                file_path: "journals/2026-12-17.md".into(),
            },
            BridgeRequest::TodoistSync,
            BridgeRequest::Shutdown,
        ];

        for req in reqs {
            let line = serialize_request(&req).unwrap();
            let back: BridgeRequest = serde_json::from_str(&line).unwrap();
            assert_eq!(back, req);
        }
    }

    #[test]
    fn parse_event_line_handles_valid_json_and_ignores_noise() {
        assert_eq!(parse_event_line(""), None);
        assert_eq!(parse_event_line("INFO: something logged"), None);
        assert_eq!(parse_event_line("{not valid json}"), None);

        let ready_json = r#"{"event":"ready","llm_label":"claude","has_llm_key":true,"api_running":false,"todoist_enabled":true}"#;
        assert_eq!(
            parse_event_line(ready_json),
            Some(BridgeEvent::Ready {
                llm_label: "claude".into(),
                has_llm_key: true,
                api_running: false,
                todoist_enabled: true,
            })
        );

        let done_json = r#"{"event":"agent_done","reply":"done","intent":"task","action_text":"Buy milk","action_date":"2026-12-18","action_tags":["errand"],"references":["journals/2026-12-18.md"]}"#;
        assert_eq!(
            parse_event_line(done_json),
            Some(BridgeEvent::AgentDone {
                reply: "done".into(),
                intent: "task".into(),
                action_text: "Buy milk".into(),
                action_date: Some("2026-12-18".into()),
                action_time: None,
                action_tags: vec!["errand".into()],
                tool_calls: vec![],
                references: vec!["journals/2026-12-18.md".into()],
            })
        );
    }
}
