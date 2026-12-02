use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

const MAX_WRITES: usize = 20;
const MAX_HUNKS: usize = 12;
const MAX_POSITION: u64 = 8 * 1024 * 1024 + 1;
const MAX_VISIBLE_HUNK_BYTES: usize = 2048;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecordedEdits {
    writes: Vec<RecordedEdit>,
    omitted_writes: usize,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordedEdit {
    at: u64,
    preview: EditPreview,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum EditPreview {
    Inline {
        hunks: Vec<EditHunk>,
        omitted_hunks: usize,
    },
    External,
    Unavailable,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct EditHunk {
    original_line: u64,
    removed_lines: u64,
    inserted_lines: usize,
    inserted_text: String,
    shortened: bool,
}

fn visible_lines(lines: &[&str]) -> (String, bool) {
    let mut body = String::new();
    let mut shortened = false;
    'lines: for (i, line) in lines.iter().enumerate() {
        for c in (if i == 0 { None } else { Some('\n') })
            .into_iter()
            .chain(line.chars())
        {
            if (c.is_control() && !matches!(c, '\t' | '\n'))
                || matches!(c, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            {
                shortened = true;
                continue;
            }
            if body.len() + c.len_utf8() > MAX_VISIBLE_HUNK_BYTES {
                shortened = true;
                break 'lines;
            }
            body.push(c);
        }
    }
    (body, shortened)
}

fn decode_inline(values: &[serde_json::Value]) -> Option<EditPreview> {
    let mut previous_end = 0;
    let mut hunks = Vec::new();
    for (i, value) in values.iter().enumerate() {
        let [start, removed, inserted] = value.as_array()?.as_slice() else {
            return None;
        };
        let start = start.as_u64()?;
        let removed = removed.as_u64()?;
        let next = start.checked_add(removed)?;
        if start < previous_end || next > MAX_POSITION {
            return None;
        }
        let raw_lines = inserted.as_array()?;
        let lines = raw_lines
            .iter()
            .map(|value| value.as_str().filter(|s| !s.contains('\n')))
            .collect::<Option<Vec<_>>>()?;
        previous_end = next;
        if i < MAX_HUNKS {
            let (inserted_text, shortened) = visible_lines(&lines);
            hunks.push(EditHunk {
                original_line: start + 1,
                removed_lines: removed,
                inserted_lines: lines.len(),
                inserted_text,
                shortened,
            });
        }
    }
    Some(EditPreview::Inline {
        hunks,
        omitted_hunks: values.len().saturating_sub(MAX_HUNKS),
    })
}

#[derive(Deserialize)]
struct EditField {
    edit: Option<serde_json::Value>,
}

pub(crate) fn parse(bytes: &[u8], exact_path: &str) -> Option<RecordedEdits> {
    if !bytes.is_empty() && !bytes.ends_with(b"\n") {
        return None;
    }
    let mut writes = VecDeque::new();
    let mut omitted_writes = 0;
    for line in bytes.split(|&byte| byte == b'\n') {
        let Some(at) = crate::session_file_changes::exact_change_at(line, exact_path) else {
            continue;
        };
        // Deserialize just this field as well: duplicated edit keys never
        // supply text, but a valid identity still accounts for the write.
        let preview = match serde_json::from_slice::<EditField>(line)
            .ok()
            .and_then(|row| row.edit)
        {
            Some(serde_json::Value::Array(values)) => {
                decode_inline(&values).unwrap_or(EditPreview::Unavailable)
            }
            // Never interpret or open a blob key, even if it looks like a path.
            Some(serde_json::Value::String(_)) => EditPreview::External,
            _ => EditPreview::Unavailable,
        };
        if writes.len() == MAX_WRITES {
            writes.pop_front();
            omitted_writes += 1;
        }
        writes.push_back(RecordedEdit { at, preview });
    }
    // Runtime appends in action order; do not reorder equal/skewed wall times.
    let writes = writes.into_iter().rev().collect::<Vec<_>>();
    (!writes.is_empty()).then_some(RecordedEdits {
        writes,
        omitted_writes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn previews_only_selected_exact_path_and_agent_edits_not_gaps_or_bases() {
        let rows = [
            json!({"type":"change","path":"/root/same","at":30,"gap":[[0,0,["gap-canary"]]],"base":"base-canary","edit":[[1,2,["replacement"]]]}),
            json!({"type":"change","path":"/root/other","at":31,"edit":[[0,0,["other-canary"]]]}),
            json!({"type":"change","path":"/root/same","at":29,"edit":"blob-canary"}),
            json!({"type":"commit","at":33,"path":"/root/same","edit":[[0,0,["commit-canary"]]]}),
        ];
        let bytes = rows.iter().map(|x| format!("{x}\n")).collect::<String>();
        let r = parse(bytes.as_bytes(), "/root/same").unwrap();
        assert_eq!(r.writes.len(), 2);
        assert_eq!(r.writes[0].at, 29);
        assert_eq!(r.writes[0].preview, EditPreview::External);
        assert!(matches!(&r.writes[1].preview,
            EditPreview::Inline {hunks, omitted_hunks: 0}
            if hunks[0].original_line == 2 && hunks[0].removed_lines == 2
                && hunks[0].inserted_text == "replacement"));
        assert!(!serde_json::to_string(&r).unwrap().contains("canary"));
        assert!(parse(bytes.as_bytes(), "/root/./same").is_none());
    }

    #[test]
    fn ambiguous_identity_is_excluded_and_duplicate_edit_cannot_reveal_text() {
        let bytes = br#"{"type":"change","path":"/root/no","path":"/root/test","at":1,"edit":[[0,0,["identity-canary"]]]}
{"type":"change","path":"/root/test","at":2,"edit":[],"edit":[[0,0,["edit-canary"]]]}
"#;
        let result = parse(bytes, "/root/test").unwrap();
        assert_eq!(result.writes.len(), 1);
        assert_eq!(result.writes[0].at, 2);
        assert_eq!(result.writes[0].preview, EditPreview::Unavailable);
    }

    #[test]
    fn unavailable_shapes_are_not_empty_edits_and_bounds_are_explicit() {
        let path = "/root/test";
        let a = json!({"type":"change","path":path,"at":20});
        let b = json!({"type":"change","path":path,"at":21,"edit":[[9,2,[]],[10,0,["overlap"]]]});
        let c = json!({"type":"change","path":path,"at":22,"edit":[[0,0,["я".repeat(2000)]]]});
        let rows = format!("{a}\n{b}\n{c}\n");
        let text = rows.repeat(MAX_WRITES);
        let r = parse(text.as_bytes(), path).unwrap();
        assert_eq!(r.omitted_writes, MAX_WRITES * 2);
        assert!(
            matches!(&r.writes[0].preview, EditPreview::Inline {hunks,..}
            if hunks[0].shortened && hunks[0].inserted_text.len() <= MAX_VISIBLE_HUNK_BYTES)
        );
        assert_eq!(r.writes[1].preview, EditPreview::Unavailable);
        assert_eq!(r.writes[2].preview, EditPreview::Unavailable);
        assert!(parse(&text.as_bytes()[..text.len() - 1], path).is_none());
    }
}
