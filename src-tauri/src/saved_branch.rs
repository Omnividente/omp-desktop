use serde::{
    de::{MapAccess, Visitor},
    Deserialize, Deserializer,
};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

const MAX_GRAPH_ROWS: usize = 16_384;
const MAX_ID_BYTES: usize = 128;
const TITLE_SLOT_BYTES: usize = 256;

/// Retain ordinary JSON-object semantics, but don't treat a duplicate graph key as proof.
pub(crate) struct BranchRecord {
    pub(crate) value: Value,
    pub(crate) unique_fields: bool,
}

impl<'de> Deserialize<'de> for BranchRecord {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Object;
        impl<'de> Visitor<'de> for Object {
            type Value = BranchRecord;
            fn expecting(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                out.write_str("a saved session record")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut source: A) -> Result<Self::Value, A::Error> {
                let mut map = Map::new();
                let mut unique_fields = true;
                while let Some((key, value)) = source.next_entry::<String, Value>()? {
                    if matches!(
                        key.as_str(),
                        "type"
                            | "id"
                            | "parentId"
                            | "activeLeafId"
                            | "cwd"
                            | "timestamp"
                            | "version"
                            | "v"
                            | "title"
                            | "source"
                            | "updatedAt"
                            | "pad"
                            | "message"
                    ) && map.contains_key(&key)
                    {
                        unique_fields = false;
                    }
                    map.insert(key, value);
                }
                Ok(BranchRecord {
                    value: Value::Object(map),
                    unique_fields,
                })
            }
        }
        deserializer.deserialize_map(Object)
    }
}

pub(crate) fn is_title_slot(value: &Value, bytes: &[u8]) -> bool {
    bytes.len() == TITLE_SLOT_BYTES
        && bytes.last() == Some(&b'\n')
        && value.get("v").and_then(Value::as_u64) == Some(1)
        && value.get("title").and_then(Value::as_str).is_some()
        && value.get("updatedAt").and_then(Value::as_str).is_some()
        && value.get("pad").and_then(Value::as_str).is_some()
        && value.get("id").is_none()
        && value
            .get("source")
            .is_none_or(|source| matches!(source.as_str(), Some("auto" | "user")))
}

/// Bind the ordinary projection to the leading header of the exact displayed bytes,
/// rather than trusting a summary read that opened the path at a different time.
pub(crate) fn matches_snapshot_header(
    bytes: &[u8],
    expected: &crate::models::SavedBranchIdentity,
) -> bool {
    let mut rows = bytes.split_inclusive(|byte| *byte == b'\n');
    let header = rows.next().and_then(|row| {
        let first = serde_json::from_slice::<BranchRecord>(row).ok()?;
        if !first.unique_fields {
            return None;
        }
        if first.value.get("type").and_then(Value::as_str) == Some("title") {
            if !is_title_slot(&first.value, row) {
                return None;
            }
            serde_json::from_slice::<BranchRecord>(rows.next()?).ok()
        } else {
            Some(first)
        }
    });
    let matches = header.is_some_and(|record| {
        let value = record.value;
        record.unique_fields
            && value.get("type").and_then(Value::as_str) == Some("session")
            && value.get("id").and_then(Value::as_str) == Some(expected.id.as_str())
            && value.get("cwd").and_then(Value::as_str) == Some(expected.cwd.as_str())
            && value.get("timestamp").and_then(Value::as_str) == Some(expected.created_at.as_str())
    });
    // The ordinary summary inspects at most 12 leading nonempty rows for
    // session headers. Refuse shadowing within that same decision range.
    matches
        && rows.filter(|row| !row.is_empty()).take(11).all(|row| {
            serde_json::from_slice::<BranchRecord>(row).map_or(true, |r| {
                r.value.get("type").and_then(Value::as_str) != Some("session")
            })
        })
}

fn id(value: &Value) -> Option<&str> {
    let text = value.as_str()?;
    (!text.is_empty() && text.len() <= MAX_ID_BYTES && !text.chars().any(char::is_control))
        .then_some(text)
}

struct Node {
    parent: Option<String>,
    dialogue: bool,
}

#[derive(Default)]
pub(crate) struct SavedBranchCapture {
    header: Option<(String, String, String)>,
    nodes: HashMap<String, Node>,
    leaf: Option<String>,
    saw_title_slot: bool,
}

impl SavedBranchCapture {
    /// Returns None if this record is outside the positively understood saved graph.
    pub(crate) fn observe(
        &mut self,
        value: &Value,
        physical_line: usize,
        bytes: &[u8],
    ) -> Option<()> {
        let kind = value.get("type")?.as_str()?;
        if kind == "title" {
            if physical_line != 0
                || self.header.is_some()
                || self.saw_title_slot
                || !is_title_slot(value, bytes)
            {
                return None;
            }
            self.saw_title_slot = true;
            return Some(());
        }
        let entry_id = id(value.get("id")?)?;
        if kind == "session" {
            if self.header.is_some()
                || physical_line != usize::from(self.saw_title_slot)
                || value.get("version")?.as_u64()? != 3
            {
                return None;
            }
            let cwd = value.get("cwd")?.as_str()?;
            let timestamp = value.get("timestamp")?.as_str()?;
            if cwd.is_empty() || timestamp.is_empty() {
                return None;
            }
            self.header = Some((entry_id.to_owned(), cwd.to_owned(), timestamp.to_owned()));
            return Some(());
        }
        let (header, _, _) = self.header.as_ref()?;
        if self.nodes.len() >= MAX_GRAPH_ROWS
            || self.nodes.contains_key(entry_id)
            || entry_id == header
            || !matches!(
                kind,
                "message"
                    | "model_usage"
                    | "thinking_level_change"
                    | "model_change"
                    | "service_tier_change"
                    | "compaction"
                    | "branch_summary"
                    | "reset_boundary"
                    | "custom"
                    | "label"
                    | "title_change"
                    | "ttsr_injection"
                    | "credential_pin"
                    | "session_init"
                    | "mode_change"
                    | "custom_message"
            )
        {
            return None;
        }
        let parent = match value.get("parentId")? {
            // Rewind can start a new root in the same version-3 journal.
            Value::Null => None,
            p => Some(id(p)?.to_owned()),
        };
        if parent.as_ref().is_some_and(|p| !self.nodes.contains_key(p)) {
            return None;
        }
        let dialogue = kind == "message"
            && matches!(
                value
                    .get("message")
                    .and_then(|v| v.get("role"))
                    .and_then(Value::as_str),
                Some("user" | "assistant")
            );
        self.nodes
            .insert(entry_id.to_owned(), Node { parent, dialogue });
        self.leaf = match value.get("activeLeafId") {
            Some(Value::Null) => None,
            Some(leaf) => Some(id(leaf)?.to_owned()),
            None => Some(entry_id.to_owned()),
        };
        Some(())
    }

    /// The file's saved path, not the live runtime's selected branch or inference context.
    /// No separate projection is needed for a linear history or a graph that hides no dialogue.
    pub(crate) fn finish(
        self,
        expected_session_id: &str,
        expected_cwd: &str,
        expected_timestamp: &str,
    ) -> Option<HashSet<String>> {
        let (id, cwd, timestamp) = self.header.as_ref()?;
        if id != expected_session_id || cwd != expected_cwd || timestamp != expected_timestamp {
            return None;
        }
        let mut current = self.leaf.as_deref();
        let mut members = HashSet::new();
        let mut branch_dialogue = false;
        while let Some(entry) = current {
            let item = self.nodes.get(entry)?;
            if !members.insert(entry.to_owned()) {
                return None;
            }
            branch_dialogue |= item.dialogue;
            current = item.parent.as_deref();
        }
        (branch_dialogue
            && self
                .nodes
                .iter()
                .any(|(id, item)| item.dialogue && !members.contains(id)))
        .then_some(members)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn branch(rows: &[Value]) -> Option<HashSet<String>> {
        let mut graph = SavedBranchCapture::default();
        for (index, row) in rows.iter().enumerate() {
            let bytes = format!("{row}\n");
            graph.observe(row, index, bytes.as_bytes())?;
        }
        graph.finish("fixture", "/fixture", "2026-01-01T00:00:00Z")
    }

    fn prototype() -> Vec<Value> {
        vec![
            json!({"type":"session","version":3,"id":"fixture","cwd":"/fixture","timestamp":"2026-01-01T00:00:00Z"}),
            json!({"type":"message","id":"shared","parentId":null,"message":{"role":"user"}}),
            json!({"type":"custom","id":"meta","parentId":"shared"}),
            json!({"type":"message","id":"left","parentId":"meta","message":{"role":"assistant"}}),
            json!({"type":"message","id":"right","parentId":"meta","message":{"role":"assistant"}}),
        ]
    }

    #[test]
    fn honors_a_captured_leaf_in_late_metadata_without_changing_a_branch() {
        let mut rows = prototype();
        assert_eq!(
            branch(&rows).unwrap(),
            HashSet::from(["shared".into(), "meta".into(), "right".into()])
        );
        rows.push(
            json!({"type":"model_usage","id":"late","parentId":"right","activeLeafId":"left"}),
        );
        assert_eq!(
            branch(&rows).unwrap(),
            HashSet::from(["shared".into(), "meta".into(), "left".into()])
        );
    }

    #[test]
    fn does_not_guess_at_lost_ids_or_non_native_rows() {
        for invalid in [
            json!({"type":"custom","id":"x","parentId":"missing"}),
            json!({"type":"custom","id":"x"}),
            json!({"type":"custom","id":"x","parentId":"left","activeLeafId":"missing"}),
            json!({"type":"custom","id":"left","parentId":"right"}),
            json!({"type":"custom","id":"x","parentId":"right","activeLeafId":null}),
            json!({"type":"future","id":"x","parentId":"right"}),
        ] {
            let mut rows = prototype();
            rows.push(invalid);
            assert!(branch(&rows).is_none());
        }
        let mut rows = prototype();
        rows[0]["version"] = json!(2);
        assert!(branch(&rows).is_none());
    }

    #[test]
    fn does_not_make_a_new_mode_for_linear_dialogue_or_an_off_path_service_event() {
        let mut rows = prototype();
        rows.pop();
        assert!(branch(&rows).is_none());
        rows.push(json!({"type":"custom","id":"side","parentId":"meta","activeLeafId":"left"}));
        assert!(branch(&rows).is_none());
    }
    #[test]
    fn ordinary_return_accepts_only_the_leading_identity_of_the_displayed_bytes() {
        let header = "{\"type\":\"session\",\"version\":3,\"id\":\"native\",\"cwd\":\"/sample\",\"timestamp\":\"now\"}\n";
        let expected = crate::models::SavedBranchIdentity {
            file_path: "/storage/test.jsonl".into(),
            id: "native".into(),
            cwd: "/sample".into(),
            created_at: "now".into(),
        };
        let matches = |body: &str| matches_snapshot_header(body.as_bytes(), &expected);
        assert!(matches(header));
        assert!(matches(&format!("{header}{{partial")));
        assert!(!matches(&format!("{{malformed}}\n{header}")));
        assert!(!matches(&format!("{{\"type\":\"message\"}}\n{header}")));
        assert!(!matches(&format!("{header}{header}")));
        assert!(!matches(&header.replace("/sample", "/replacement")));
        let mut slot = json!({"type":"title","v":1,"title":"Fixture","updatedAt":"2026","pad":""});
        assert!(!matches(&format!("{slot}\n{header}")));
        let padding = TITLE_SLOT_BYTES - format!("{slot}\n").len();
        slot["pad"] = Value::String(" ".repeat(padding));
        assert!(matches(&format!("{slot}\n{header}")));
    }

    #[test]
    fn checks_the_physical_title_slot_and_same_raw_header_identity() {
        let mut slot = json!({"type":"title","v":1,"title":"Fixture","updatedAt":"2026","pad":""});
        let padding = TITLE_SLOT_BYTES - format!("{slot}\n").len();
        slot["pad"] = Value::String(" ".repeat(padding));
        let bytes = format!("{slot}\n");
        assert_eq!(bytes.len(), TITLE_SLOT_BYTES);
        let make_graph = || {
            let mut graph = SavedBranchCapture::default();
            graph.observe(&slot, 0, bytes.as_bytes()).unwrap();
            for (index, row) in prototype().iter().enumerate() {
                let bytes = format!("{row}\n");
                graph.observe(row, index + 1, bytes.as_bytes()).unwrap();
            }
            graph
        };
        assert!(make_graph()
            .finish("fixture", "/fixture", "2026-01-01T00:00:00Z")
            .is_some());
        assert!(make_graph()
            .finish("fixture", "/different", "2026-01-01T00:00:00Z")
            .is_none());
        assert!(make_graph()
            .finish("fixture", "/fixture", "2026-01-02T00:00:00Z")
            .is_none());
        let mut graph = SavedBranchCapture::default();
        assert!(graph.observe(&slot, 1, bytes.as_bytes()).is_none());
        assert!(graph
            .observe(&json!({"type":"title"}), 0, bytes.as_bytes())
            .is_none());
        assert!(graph
            .observe(&slot, 0, b"not a full physical line")
            .is_none());
    }

    #[test]
    fn duplicate_graph_keys_do_not_authorize_a_projection() {
        let duplicate = br#"{"type":"message","id":"one","parentId":"x","parentId":"y"}"#;
        let observed: BranchRecord = serde_json::from_slice(duplicate).unwrap();
        assert!(!observed.unique_fields);
        assert_eq!(observed.value["parentId"], "y");
        assert_eq!(
            observed.value,
            serde_json::from_slice::<Value>(duplicate).unwrap()
        );
    }
}
