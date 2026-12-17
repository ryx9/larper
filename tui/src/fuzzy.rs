/// Score how well `query` matches `haystack` (case-insensitive).
///
/// Combines multi-word token substring matching with character subsequence
/// fallback so short abbreviations and partial words both rank sensibly.
pub fn fuzzy_score(query: &str, haystack: &str) -> Option<i64> {
    let q_trim = query.trim();
    if q_trim.is_empty() {
        return Some(0);
    }
    let hay_lower = haystack.to_ascii_lowercase();
    let q_lower = q_trim.to_ascii_lowercase();

    // Exact or prefix match boosts strongly
    if hay_lower == q_lower {
        return Some(10_000);
    }
    if hay_lower.starts_with(&q_lower) {
        return Some(5_000 - hay_lower.len() as i64);
    }
    if let Some(pos) = hay_lower.find(&q_lower) {
        let boundary_bonus = if pos == 0
            || hay_lower
                .as_bytes()
                .get(pos - 1)
                .is_some_and(|b| !b.is_ascii_alphanumeric())
        {
            400
        } else {
            0
        };
        return Some(2_000 + boundary_bonus - pos as i64 * 4);
    }

    // Multi-word AND substring check
    let words: Vec<&str> = q_lower.split_whitespace().collect();
    if words.len() > 1 && words.iter().all(|w| hay_lower.contains(w)) {
        return Some(1_200 - hay_lower.len() as i64);
    }

    // Subsequence match across characters
    let q_chars: Vec<char> = q_lower.chars().filter(|c| !c.is_whitespace()).collect();
    if q_chars.is_empty() {
        return Some(0);
    }

    let mut qi = 0usize;
    let mut score: i64 = 100;
    let mut prev_matched = false;
    let mut last_match_idx = 0usize;
    let mut prev_char = '\0';

    for (hi, hc) in hay_lower.chars().enumerate() {
        if qi < q_chars.len() && hc == q_chars[qi] {
            if hi == 0 || !prev_char.is_ascii_alphanumeric() {
                score += 25;
            }
            if prev_matched {
                score += 30;
            } else if qi > 0 {
                score -= ((hi - last_match_idx) as i64).min(20);
            }
            prev_matched = true;
            last_match_idx = hi;
            qi += 1;
        } else {
            prev_matched = false;
        }
        prev_char = hc;
    }

    if qi == q_chars.len() {
        Some(score.max(1))
    } else {
        None
    }
}

pub fn extract_snippet(content: &str, query: &str, max_chars: usize) -> String {
    let q_lower = query.trim().to_ascii_lowercase();
    if !q_lower.is_empty() {
        for line in content.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if trimmed.to_ascii_lowercase().contains(&q_lower) {
                return truncate_chars(trimmed, max_chars);
            }
        }
    }
    for line in content.lines() {
        let trimmed = line.trim();
        if !trimmed.is_empty() && !trimmed.starts_with('#') {
            return truncate_chars(trimmed, max_chars);
        }
    }
    truncate_chars(content.trim(), max_chars)
}

pub fn truncate_chars(s: &str, max_chars: usize) -> String {
    let count = s.chars().count();
    if count <= max_chars {
        return s.to_string();
    }
    if max_chars <= 1 {
        return "…".to_string();
    }
    let mut out: String = s.chars().take(max_chars - 1).collect();
    out.push('…');
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RankedIndex {
    pub index: usize,
    pub score: i64,
}

pub fn rank_indices<T>(
    query: &str,
    items: &[T],
    key_fn: impl Fn(&T) -> (&str, &str),
) -> Vec<RankedIndex> {
    let q = query.trim();
    let mut ranked = Vec::new();
    for (idx, item) in items.iter().enumerate() {
        let (primary, secondary) = key_fn(item);
        if q.is_empty() {
            ranked.push(RankedIndex {
                index: idx,
                score: 0,
            });
            continue;
        }
        let s1 = fuzzy_score(q, primary).map(|s| s + 500);
        let s2 = fuzzy_score(q, secondary);
        if let Some(best) = match (s1, s2) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        } {
            ranked.push(RankedIndex {
                index: idx,
                score: best,
            });
        }
    }
    if !q.is_empty() {
        ranked.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.index.cmp(&b.index)));
    }
    ranked
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fuzzy_score_ranks_exact_prefix_over_subsequence() {
        let exact = fuzzy_score("tasks", "tasks").unwrap();
        let prefix = fuzzy_score("tasks", "tasks_service").unwrap();
        let subseq = fuzzy_score("tasks", "track_all_small_keys").unwrap();
        assert!(exact > prefix);
        assert!(prefix > subseq);
        assert!(fuzzy_score("zzz", "tasks").is_none());
    }

    #[test]
    fn fuzzy_score_handles_multiword_queries() {
        assert!(fuzzy_score("lecture prep", "Prepare final lecture notes").is_some());
        assert!(fuzzy_score("lecture missing", "Prepare final lecture notes").is_none());
    }

    #[test]
    fn extract_snippet_finds_matching_line_and_truncates() {
        let content = "# Heading\nFirst line\nImportant budget review tomorrow\nEnd";
        assert_eq!(
            extract_snippet(content, "budget", 40),
            "Important budget review tomorrow"
        );
        assert_eq!(truncate_chars("abcdef", 4), "abc…");
    }

    #[test]
    fn rank_indices_orders_title_matches_above_body_matches() {
        let items = [
            ("random note", "talks about architecture"),
            ("architecture", "notes"),
        ];
        let ranked = rank_indices("arch", &items, |x| (x.0, x.1));
        assert_eq!(ranked.len(), 2);
        assert_eq!(ranked[0].index, 1);
    }
}
