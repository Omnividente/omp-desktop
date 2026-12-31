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

// OMP 19.9.1 repairs lone surrogate halves in retained remote-compaction
// user text on load. Desktop only needs proof of the saved graph, never that
// text. Keep this parser private to the failed, complete branch record.
mod legacy_compaction {
    use serde::{
        de::{Error, MapAccess, SeqAccess, Visitor},
        Deserialize, Deserializer,
    };
    use serde_json::value::RawValue;
    use serde_json::{Map, Value};
    use std::collections::{HashMap, HashSet};
    use std::ops::Range;

    const MAX_ROW_BYTES: usize = 256 * 1024;

    struct UniqueObject<'a>(HashMap<String, &'a RawValue>);

    impl<'de> Deserialize<'de> for UniqueObject<'de> {
        fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
            struct Object;
            impl<'de> Visitor<'de> for Object {
                type Value = UniqueObject<'de>;

                fn expecting(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    out.write_str("an object with unique decoded keys")
                }

                fn visit_map<A: MapAccess<'de>>(
                    self,
                    mut source: A,
                ) -> Result<Self::Value, A::Error> {
                    let mut fields = HashMap::new();
                    while let Some((key, raw)) = source.next_entry::<String, &'de RawValue>()? {
                        if fields.insert(key, raw).is_some() {
                            return Err(A::Error::custom("duplicate object key"));
                        }
                    }
                    Ok(UniqueObject(fields))
                }
            }
            deserializer.deserialize_map(Object)
        }
    }

    impl<'a> UniqueObject<'a> {
        fn get(&self, key: &str) -> Option<&'a RawValue> {
            self.0.get(key).copied()
        }

        fn field_is(&self, key: &str, expected: &str) -> bool {
            self.get(key)
                .and_then(|raw| serde_json::from_str::<String>(raw.get()).ok())
                .is_some_and(|text| text == expected)
        }
    }

    fn object(raw: &RawValue) -> Option<UniqueObject<'_>> {
        serde_json::from_str(raw.get()).ok()
    }

    // Strict validation of the *entire* ephemeral proof row, including the
    // normal JSON depth limit and duplicates in unknown/opaque subtrees.
    struct StrictJson;

    impl<'de> Deserialize<'de> for StrictJson {
        fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
            struct Strict;
            impl<'de> Visitor<'de> for Strict {
                type Value = StrictJson;

                fn expecting(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    out.write_str("strict JSON without duplicate object keys")
                }

                fn visit_unit<E: Error>(self) -> Result<StrictJson, E> {
                    Ok(StrictJson)
                }
                fn visit_bool<E: Error>(self, _: bool) -> Result<StrictJson, E> {
                    Ok(StrictJson)
                }
                fn visit_i64<E: Error>(self, _: i64) -> Result<StrictJson, E> {
                    Ok(StrictJson)
                }
                fn visit_u64<E: Error>(self, _: u64) -> Result<StrictJson, E> {
                    Ok(StrictJson)
                }
                fn visit_f64<E: Error>(self, _: f64) -> Result<StrictJson, E> {
                    Ok(StrictJson)
                }
                fn visit_str<E: Error>(self, _: &str) -> Result<StrictJson, E> {
                    Ok(StrictJson)
                }
                fn visit_seq<A: SeqAccess<'de>>(
                    self,
                    mut source: A,
                ) -> Result<StrictJson, A::Error> {
                    while source.next_element::<StrictJson>()?.is_some() {}
                    Ok(StrictJson)
                }
                fn visit_map<A: MapAccess<'de>>(
                    self,
                    mut source: A,
                ) -> Result<StrictJson, A::Error> {
                    let mut keys = HashSet::new();
                    while let Some(key) = source.next_key::<String>()? {
                        // Value's private serde_json map tokens can reinterpret
                        // an encoded inner JSON/number rather than a plain map.
                        // A recovered snapshot must not rely on that ambiguity.
                        if matches!(
                            key.as_str(),
                            "$serde_json::private::RawValue" | "$serde_json::private::Number"
                        ) {
                            return Err(A::Error::custom("private JSON map token"));
                        }
                        if !keys.insert(key) {
                            return Err(A::Error::custom("duplicate object key"));
                        }
                        source.next_value::<StrictJson>()?;
                    }
                    Ok(StrictJson)
                }
            }
            deserializer.deserialize_any(Strict)
        }
    }

    // deserialize_bytes is intentionally used only on exact quoted text
    // tokens. Its relaxed serde_json string path may emit WTF-8 surrogate
    // triples; any other invalid UTF-8 is disqualifying. No bytes escape it.
    struct RetainedText {
        has_lone_surrogate: bool,
    }

    impl<'de> Deserialize<'de> for RetainedText {
        fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
            struct Text;
            impl<'de> Visitor<'de> for Text {
                type Value = RetainedText;

                fn expecting(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    out.write_str("a retained user text string")
                }

                fn visit_bytes<E: Error>(self, mut bytes: &[u8]) -> Result<RetainedText, E> {
                    let mut has_lone_surrogate = false;
                    while let Err(error) = std::str::from_utf8(bytes) {
                        let Some(tail) = bytes.get(error.valid_up_to()..) else {
                            return Err(E::custom("invalid retained text"));
                        };
                        if tail.len() < 3
                            || tail[0] != 0xed
                            || !(0xa0..=0xbf).contains(&tail[1])
                            || !(0x80..=0xbf).contains(&tail[2])
                        {
                            return Err(E::custom("invalid retained text"));
                        }
                        has_lone_surrogate = true;
                        bytes = &tail[3..];
                    }
                    Ok(RetainedText { has_lone_surrogate })
                }

                // Arrays and other non-string forms have no visitor.
            }
            deserializer.deserialize_bytes(Text)
        }
    }

    pub(super) fn strict_row(row: &[u8]) -> bool {
        serde_json::from_slice::<StrictJson>(row).is_ok()
    }

    fn range_in(body: &[u8], raw: &RawValue) -> Option<Range<usize>> {
        let token = raw.get().as_bytes();
        let start = (token.as_ptr() as usize).checked_sub(body.as_ptr() as usize)?;
        let end = start.checked_add(token.len())?;
        (body.get(start..end)? == token).then_some(start..end)
    }

    pub(super) fn graph_record(row: &[u8]) -> Option<Value> {
        if row.len() > MAX_ROW_BYTES {
            return None;
        }
        let body = row.strip_suffix(b"\n")?;
        let body = body.strip_suffix(b"\r").unwrap_or(body);
        // The relaxed string parser also accepts raw control bytes, which
        // are never the legacy escape-only issue. Reject them before parsing.
        if body.iter().any(|byte| *byte < 0x20) || std::str::from_utf8(body).is_err() {
            return None;
        }
        let record: UniqueObject<'_> = serde_json::from_slice(body).ok()?;
        if !record.field_is("type", "compaction") {
            return None;
        }
        let preserve = object(record.get("preserveData")?)?;
        let remote = object(preserve.get("openaiRemoteCompaction")?)?;
        if !remote.field_is("version", "v2") || !remote.field_is("provider", "openai-codex") {
            return None;
        }
        let history: Vec<&RawValue> =
            serde_json::from_str(remote.get("replacementHistory")?.get()).ok()?;
        let mut excluded = Vec::new();
        for item in history {
            let item = object(item)?;
            if !item.field_is("role", "user") {
                continue;
            }
            let content: Vec<&RawValue> = serde_json::from_str(item.get("content")?.get()).ok()?;
            for part in content {
                let part = object(part)?;
                if !part.field_is("type", "input_text") {
                    continue;
                }
                let text = part.get("text")?;
                let token = text.get().as_bytes();
                if token.first() != Some(&b'"') || token.last() != Some(&b'"') {
                    return None;
                }
                let proof: RetainedText = serde_json::from_str(text.get()).ok()?;
                if proof.has_lone_surrogate {
                    excluded.push(range_in(body, text)?);
                }
            }
        }
        if excluded.is_empty() {
            return None;
        }
        excluded.sort_unstable_by_key(|range| range.start);
        // Redact only positively proven text tokens in a bounded throwaway
        // proof buffer. Never normalize, retain, or return repaired history.
        // Every other byte is parsed strictly, in its original context.
        let mut validation = Vec::with_capacity(body.len());
        let mut cursor = 0;
        for range in excluded {
            validation.extend_from_slice(body.get(cursor..range.start)?);
            validation.extend_from_slice(b"\"\"");
            cursor = range.end;
        }
        validation.extend_from_slice(body.get(cursor..)?);
        serde_json::from_slice::<StrictJson>(&validation).ok()?;
        // Also require the exact normal BranchRecord/Value semantics. The
        // validation-only visitor is not a substitute for the ordinary parser.
        let strict_record = serde_json::from_slice::<super::BranchRecord>(&validation).ok()?;
        if !strict_record.unique_fields {
            return None;
        }
        drop(strict_record);
        drop(validation);
        let mut graph = Map::new();
        for key in ["type", "id", "parentId", "activeLeafId"] {
            if let Some(raw) = record.get(key) {
                graph.insert(key.to_owned(), serde_json::from_str(raw.get()).ok()?);
            }
        }
        Some(Value::Object(graph))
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

pub(crate) struct BranchProjection {
    pub(crate) ids: HashSet<String>,
    pub(crate) legacy_rows: usize,
}

/// Shared graph capture for the scoped view and the malformed-only ordinary
/// capability. Valid histories retain the previous graph parser/behavior.
pub(crate) fn capture_snapshot(
    bytes: &[u8],
    expected_session_id: &str,
    expected_cwd: &str,
    expected_timestamp: &str,
    allow_legacy: bool,
) -> Option<BranchProjection> {
    let mut capture = SavedBranchCapture::default();
    let mut legacy_lines = Vec::new();
    for (physical_line, row) in bytes.split_inclusive(|byte| *byte == b'\n').enumerate() {
        if row.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        match serde_json::from_slice::<BranchRecord>(row) {
            Ok(record) => {
                if !record.unique_fields {
                    return None;
                }
                capture.observe(&record.value, physical_line, row)?;
            }
            Err(_) if allow_legacy => {
                let graph_only = legacy_compaction::graph_record(row)?;
                capture.observe(&graph_only, physical_line, row)?;
                legacy_lines.push(physical_line);
            }
            Err(_) => return None,
        }
    }
    let legacy_rows = legacy_lines.len();
    let ids = capture.finish(expected_session_id, expected_cwd, expected_timestamp)?;
    if legacy_rows != 0 {
        if !bytes.ends_with(b"\n") {
            return None;
        }
        // Only a recovered graph needs this stricter uniqueness proof for its
        // other records; healthy branch reads do not perform an extra scan.
        let mut recovered = legacy_lines.into_iter().peekable();
        for (physical_line, row) in bytes.split_inclusive(|byte| *byte == b'\n').enumerate() {
            if recovered.peek() == Some(&physical_line) {
                let _ = recovered.next();
            } else if !row.iter().all(u8::is_ascii_whitespace)
                && !legacy_compaction::strict_row(row)
            {
                return None;
            }
        }
    }
    Some(BranchProjection { ids, legacy_rows })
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

#[cfg(test)]
mod legacy_remote_compaction_tests {
    use super::*;
    use crate::models::{
        SavedBranchIdentity, ScopedTranscriptView, SessionTranscript, TranscriptEntryCategory,
    };
    use crate::sessions::{read_scoped_session_transcript, read_session_transcript};
    use std::{fs, path::Path};

    // Exact six-row fixture from the locked baseline reproduction. The escaped
    // high surrogate is not a Rust surrogate or malformed physical UTF-8.
    const FIXTURE: &str = r###"{"type":"session","version":3,"id":"018f0000-0000-7000-8000-000000000001","cwd":"/test/project","timestamp":"2026-01-01T00:00:00.000Z"}
{"type":"message","id":"aaaa0001","parentId":null,"timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"user","content":"shared","timestamp":1}}
{"type":"message","id":"aaaa0002","parentId":"aaaa0001","timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"assistant","content":[{"type":"text","text":"archived"}],"api":"anthropic-messages","provider":"openai-codex","model":"claude-opus","usage":{"input":1,"output":1,"cacheRead":0,"cacheWrite":0,"totalTokens":2,"cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"total":0}},"stopReason":"stop","timestamp":2}}
{"type":"message","id":"aaaa0003","parentId":"aaaa0001","timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"assistant","content":[{"type":"text","text":"current"}],"api":"anthropic-messages","provider":"openai-codex","model":"claude-opus","usage":{"input":1,"output":1,"cacheRead":0,"cacheWrite":0,"totalTokens":2,"cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"total":0}},"stopReason":"stop","timestamp":2}}
{"type":"compaction","id":"aaaa0004","parentId":"aaaa0003","timestamp":"2026-01-01T00:00:01.000Z","summary":"summary","firstKeptEntryId":"aaaa0001","tokensBefore":1000,"preserveData":{"openaiRemoteCompaction":{"version":"v2","provider":"openai-codex","replacementHistory":[{"role":"user","content":[{"type":"input_text","text":"head \ud83d…110 tokens truncated…tail"}]},{"role":"user","content":[{"type":"input_text","text":"intact \ud83d\ude21"},{"type":"input_text","text":"literal \\ud83d"}]},{"type":"compaction","encrypted_content":"enc_v2"}]}}}
{"type":"message","id":"aaaa0005","parentId":"aaaa0004","timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"user","content":"after compaction","timestamp":1}}
"###;

    fn remote_row() -> &'static str {
        FIXTURE.split_inclusive('\n').nth(4).unwrap()
    }

    fn legacy_snapshot(text: &str) -> Option<BranchProjection> {
        capture_snapshot(
            text.as_bytes(),
            "018f0000-0000-7000-8000-000000000001",
            "/test/project",
            "2026-01-01T00:00:00.000Z",
            true,
        )
    }

    #[test]
    fn legacy_compaction_proves_only_the_graph_not_retained_content() {
        let row = remote_row();
        assert!(serde_json::from_slice::<BranchRecord>(row.as_bytes()).is_err());
        assert!(serde_json::from_str::<Value>(row).is_err());
        let graph = serde_json::json!({
            "type": "compaction",
            "id": "aaaa0004",
            "parentId": "aaaa0003"
        });
        for candidate in [
            row.to_owned(),
            row.replace(r"head \ud83d", r"head \udc00"),
            row.replace(r"head \ud83d", r"head \ud83dA\udc00"),
            row.replace(
                r#""type":"compaction","id":"aaaa0004""#,
                r#""id":"aaaa0004","\u0074ype":"compaction""#,
            )
            .replace(r#""replacementHistory""#, r#""replacement\u0048istory""#)
            .replace(r#""text":"head"#, r#""te\u0078t":"head"#),
            row.replace('\n', "\r\n"),
        ] {
            assert_eq!(
                legacy_compaction::graph_record(candidate.as_bytes()),
                Some(graph.clone())
            );
        }
        let healthy = row.replace(r"head \ud83d", r"head \ud83d\ude21");
        let value: Value = serde_json::from_str(&healthy).unwrap();
        let history = value["preserveData"]["openaiRemoteCompaction"]["replacementHistory"]
            .as_array()
            .unwrap();
        assert_eq!(history[1]["content"][0]["text"].as_str(), Some("intact 😡"));
        assert_eq!(
            history[1]["content"][1]["text"].as_str(),
            Some(r"literal \ud83d")
        );
        assert_eq!(history[2]["encrypted_content"].as_str(), Some("enc_v2"));
        assert!(legacy_compaction::graph_record(healthy.as_bytes()).is_none());
        assert!(legacy_compaction::graph_record(
            row.replace(r"head \ud83d", r"head \\ud83d").as_bytes(),
        )
        .is_none());
    }

    #[test]
    fn legacy_compaction_rejects_all_unproven_bytes_and_ambiguous_structure() {
        let row = remote_row();
        let cases = [
            row.replace(r#""provider":"openai-codex""#, r#""provider":"other""#),
            row.replace(r#""version":"v2""#, r#""version":"v1""#),
            row.replacen(r#""role":"user""#, r#""role":"assistant""#, 1),
            row.replacen(r#""type":"input_text""#, r#""type":"input_image""#, 1),
            row.replace(r#""text":"head"#, r#""other":"head"#),
            row.replace(r#""summary":"summary""#, r#""summary":"\ud800""#),
            row.replace(r#""id":"aaaa0004""#, r#""id":"\ud800""#),
            row.replace(
                r#""encrypted_content":"enc_v2""#,
                r#""encrypted_content":"\ud800""#,
            ),
            row.replace(
                r#""tokensBefore":1000"#,
                r#""tokensBefore":1000,"unknown":{"text":"\ud800"}"#,
            ),
            row.replace(
                r#""type":"compaction","encrypted_content":"enc_v2""#,
                r#""type":"compaction","encrypted_content":"enc_v2","unknown":{"v":1,"\u0076":2}"#,
            ),
            row.replace(r#""id":"aaaa0004""#, r#""id":"aaaa0004","\u0069d":"other""#),
            row.replace(r#""version":"v2""#, r#""version":"v2","\u0076ersion":"v2""#),
            row.replace(r#""text":"head"#, r#""text":"duplicate","te\u0078t":"head"#),
            row.replace(r#""role":"user""#, r#""role":"user","\u0072ole":"user""#),
            row.replace(
                r#""preserveData":"#,
                r#""preserveData":{},"\u0070reserveData":"#,
            ),
            row.replace(
                r#""encrypted_content":"enc_v2""#,
                r#""encrypted_content":"enc_v2","summary":"\ud800""#,
            ),
            row.replace(r"head \ud83d", r"head \uZZZZ"),
            row.replace(r"head \ud83d", r"head \q"),
            row.replace(
                r#""text":"head \ud83d…110 tokens truncated…tail""#,
                r#""text":[237,160,128]"#,
            ),
            row.trim_end().to_owned(),
            format!("{}{}\n", row.trim_end(), " ".repeat(256 * 1024)),
            row.replace(
                r#""tokensBefore":1000"#,
                &format!(
                    "\"tokensBefore\":1000,\"unknown\":{}0{}",
                    "[".repeat(130),
                    "]".repeat(130)
                ),
            ),
        ];
        for (index, candidate) in cases.iter().enumerate() {
            assert!(
                legacy_compaction::graph_record(candidate.as_bytes()).is_none(),
                "case {index}"
            );
        }
        for invalid in [b'\t', 0x01, 0xff] {
            let mut raw = row.as_bytes().to_vec();
            raw.insert(row.find("head").unwrap(), invalid);
            assert!(legacy_compaction::graph_record(&raw).is_none());
        }

        let encoded_invalid = row.replace(
            r#""tokensBefore":1000"#,
            r#""tokensBefore":1000,"unknown":{"$serde_json::private::RawValue":"not-json"}"#,
        );
        let fixed_target = encoded_invalid.replace(r"head \ud83d", r"head \ufffd");
        // Even after the target text has become ordinary valid Unicode,
        // normal Value/BranchRecord reject this reserved-map inner payload.
        assert!(serde_json::from_str::<Value>(&fixed_target).is_err());
        assert!(serde_json::from_str::<BranchRecord>(&fixed_target).is_err());
        assert!(legacy_compaction::graph_record(encoded_invalid.as_bytes()).is_none());
        for pseudo in [
            r#""tokensBefore":1000,"unknown":{"\u0024serde_json::private::RawValue":"1"}"#,
            r#""tokensBefore":1000,"unknown":{"$serde_json::private::Number":"1"}"#,
        ] {
            let candidate = row.replace(r#""tokensBefore":1000"#, pseudo);
            assert!(legacy_compaction::graph_record(candidate.as_bytes()).is_none());
        }

        let mut raw_wtf8 = row.as_bytes().to_vec();
        let boundary = row.find("head").unwrap();
        drop(raw_wtf8.splice(boundary..boundary, [0xed, 0xa0, 0x80]));
        assert!(legacy_compaction::graph_record(&raw_wtf8).is_none());
    }

    #[test]
    fn legacy_capture_keeps_graph_guards_and_requires_every_bad_row() {
        let branch = legacy_snapshot(FIXTURE).unwrap();
        assert_eq!(branch.legacy_rows, 1);
        assert!(branch.ids.contains("aaaa0003"));
        assert!(!branch.ids.contains("aaaa0002"));
        assert!(capture_snapshot(
            FIXTURE.as_bytes(),
            "018f0000-0000-7000-8000-000000000001",
            "/test/project",
            "2026-01-01T00:00:00.000Z",
            false,
        )
        .is_none());
        let archived = FIXTURE.split_inclusive('\n').nth(2).unwrap();
        for bad in [
            FIXTURE.replace(archived, ""),
            FIXTURE.replace(r#""parentId":"aaaa0003""#, r#""parentId":"missing""#),
            FIXTURE.replace(r#""id":"aaaa0004""#, r#""id":"aaaa0003""#),
            FIXTURE.replace(r#""version":3"#, r#""version":2"#),
            FIXTURE.replace(
                r#""message":{"role":"user","content":"shared""#,
                r#""message":{"role":"user","content":"\ud800""#,
            ),
            FIXTURE.replace(
                r#""message":{"role":"user","content":"shared""#,
                r#""message":{"role":"user","\u0072ole":"user","content":"shared""#,
            ),
            FIXTURE.trim_end().to_owned(),
        ] {
            assert!(legacy_snapshot(&bad).is_none());
        }
        assert!(legacy_snapshot(&format!("{FIXTURE}{{bad}}\n")).is_none());
        let reserved_in_other_row = FIXTURE.replace(
            r#""message":{"role":"user","content":"shared""#,
            r#""unknown":{"$serde_json::private::RawValue":"1"},"message":{"role":"user","content":"shared""#,
        );
        assert!(legacy_snapshot(&reserved_in_other_row).is_none());
        for key in [
            "$serde_json::private::RawValue",
            r"\u0024serde_json::private::RawValue",
        ] {
            let encoded_message = r#""message":{"PLACEHOLDER":"{\"role\":\"user\",\"role\":\"assistant\",\"content\":\"synthetic\"}"}"#
                .replace("PLACEHOLDER", key);
            let ambiguous = FIXTURE.replace(
                r#""message":{"role":"user","content":"shared","timestamp":1}"#,
                &encoded_message,
            );
            let ordinary_row = ambiguous.split_inclusive('\n').nth(1).unwrap();
            let ordinary_value: Value = serde_json::from_str(ordinary_row).unwrap();
            assert_eq!(ordinary_value["message"]["role"], "assistant");
            assert!(legacy_snapshot(&ambiguous).is_none());
        }

        let mut oversized_graph = FIXTURE.to_owned();
        for index in 0..MAX_GRAPH_ROWS {
            oversized_graph.push_str(&format!(
                "{{\"type\":\"custom\",\"id\":\"fixture-{index}\",\"parentId\":\"aaaa0005\"}}\n"
            ));
        }
        assert!(legacy_snapshot(&oversized_graph).is_none());
    }

    fn dialogue_ids(transcript: &SessionTranscript) -> Vec<&str> {
        transcript
            .entries
            .iter()
            .filter(|entry| entry.category == TranscriptEntryCategory::Dialogue)
            .map(|entry| entry.id.as_str())
            .collect()
    }

    fn identity(transcript: &SessionTranscript) -> SavedBranchIdentity {
        SavedBranchIdentity {
            file_path: transcript.session.file_path.clone(),
            id: transcript.session.id.clone(),
            cwd: transcript.session.cwd.clone(),
            created_at: transcript.session.created_at.clone(),
        }
    }

    fn read(path: &Path, root: &Path) -> SessionTranscript {
        read_session_transcript(path.to_str().unwrap(), root).unwrap()
    }

    fn assert_legacy_ordinary(snapshot: &SessionTranscript) {
        assert_eq!(
            dialogue_ids(snapshot),
            ["aaaa0001", "aaaa0002", "aaaa0003", "aaaa0005"]
        );
        assert_eq!(snapshot.malformed_records, 1);
        assert!(snapshot.legacy_saved_branch_readable);
        assert!(!snapshot.source_identity_verified);
        assert!(!snapshot.truncated && !snapshot.incomplete_last_record);
        assert!(snapshot.omp_labels.is_none());
        assert!(snapshot.recorded_exit.is_none());
        assert!(snapshot.saved_schedule.is_none() && snapshot.session.saved_schedule.is_none());
        assert!(snapshot.entries.iter().all(|entry| !entry.bookmarkable));
    }

    #[test]
    fn legacy_saved_branch_is_read_only_scoped_and_preserves_every_original_byte() {
        let _isolated_names = crate::sessions::IsolatedCodexThreadNames::new();
        let sandbox = tempfile::tempdir().unwrap();
        let root = sandbox.path();
        assert_eq!(FIXTURE.len(), 1858);
        let path = root.join("legacy.jsonl");
        fs::write(&path, FIXTURE.as_bytes()).unwrap();
        let ordinary = read(&path, root);
        assert_legacy_ordinary(&ordinary);
        let expected = identity(&ordinary);
        let scoped =
            read_scoped_session_transcript(&expected, ScopedTranscriptView::Ordinary, root)
                .unwrap()
                .unwrap();
        assert_legacy_ordinary(&scoped);
        let branch =
            read_scoped_session_transcript(&expected, ScopedTranscriptView::SavedBranch, root)
                .unwrap()
                .unwrap();
        assert_eq!(dialogue_ids(&branch), ["aaaa0001", "aaaa0003", "aaaa0005"]);
        assert_eq!(branch.entries.len(), 3);
        assert_eq!(branch.malformed_records, 1);
        assert!(!branch.legacy_saved_branch_readable && !branch.source_identity_verified);
        assert!(branch.entries.iter().all(|entry| !entry.bookmarkable));
        assert!(branch.omp_labels.is_none() && branch.recorded_exit.is_none());
        assert!(branch.saved_schedule.is_none() && branch.session.saved_schedule.is_none());
        assert_eq!(fs::read(&path).unwrap().as_slice(), FIXTURE.as_bytes());

        // Repaired distinct file retains the old healthy path with no new flag.
        let repaired = FIXTURE.replace(r"head \ud83d", r"head \ufffd");
        let path2 = root.join("healthy.jsonl");
        fs::write(&path2, &repaired).unwrap();
        let healthy = read(&path2, root);
        assert_eq!(healthy.malformed_records, 0);
        assert!(healthy.source_identity_verified);
        assert!(!healthy.legacy_saved_branch_readable);
        assert!(serde_json::to_value(&healthy)
            .unwrap()
            .get("legacySavedBranchReadable")
            .is_none());
        let branch = read_scoped_session_transcript(
            &identity(&healthy),
            ScopedTranscriptView::SavedBranch,
            root,
        )
        .unwrap()
        .unwrap();
        assert_eq!(dialogue_ids(&branch), ["aaaa0001", "aaaa0003", "aaaa0005"]);
        assert_eq!(branch.malformed_records, 0);
        assert_eq!(fs::read(&path2).unwrap().as_slice(), repaired.as_bytes());
        assert_eq!(fs::read(&path).unwrap().as_slice(), FIXTURE.as_bytes());

        // Another complete bad row / linear branch / valid non-LF final row
        // must never grant the ordinary branch capability.
        let archived = FIXTURE.split_inclusive('\n').nth(2).unwrap();
        for (index, text) in [
            format!("{FIXTURE}{{bad}}\n"),
            FIXTURE.replace(archived, ""),
            FIXTURE.trim_end().to_owned(),
        ]
        .into_iter()
        .enumerate()
        {
            let candidate = root.join(format!("unavailable-{index}.jsonl"));
            fs::write(&candidate, &text).unwrap();
            let unavailable = read(&candidate, root);
            assert!(
                !unavailable.legacy_saved_branch_readable && !unavailable.source_identity_verified
            );
            assert!(read_scoped_session_transcript(
                &identity(&unavailable),
                ScopedTranscriptView::SavedBranch,
                root
            )
            .unwrap()
            .is_none());
            assert_eq!(fs::read(&candidate).unwrap().as_slice(), text.as_bytes());
        }

        // Existing action metadata remains withheld even when well-formed
        // metadata is present on the same saved graph.
        let schedule = serde_json::json!({
            "type": "custom", "id": "scheduled", "parentId": "aaaa0005",
            "customType": "scheduled_prompts",
            "data": {"nextId": 2, "prompts": [{
                "id": 1, "createdAt": 1750000000000_u64,
                "dueAt": 1760000000000_u64, "text": "UNSENT_SYNTHETIC"
            }]}
        });
        let label = serde_json::json!({
            "type": "label", "id": "labelled", "parentId": "scheduled",
            "targetId": "aaaa0005", "label": "synthetic label"
        });
        let exit = serde_json::json!({
            "type": "custom", "id": "exited", "parentId": "labelled", "customType": "session_exit",
            "data": {"reason": "synthetic", "kind": "signal", "recordedAt": "2026-01-01T00:00:02Z"}
        });
        let with_metadata = format!("{FIXTURE}{schedule}\n{label}\n{exit}\n");
        let metadata_path = root.join("metadata.jsonl");
        fs::write(&metadata_path, &with_metadata).unwrap();
        let metadata_ordinary = read(&metadata_path, root);
        assert_legacy_ordinary(&metadata_ordinary);
        let metadata_branch = read_scoped_session_transcript(
            &identity(&metadata_ordinary),
            ScopedTranscriptView::SavedBranch,
            root,
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            dialogue_ids(&metadata_branch),
            ["aaaa0001", "aaaa0003", "aaaa0005"]
        );
        assert!(metadata_branch.omp_labels.is_none() && metadata_branch.recorded_exit.is_none());
        assert!(
            metadata_branch.saved_schedule.is_none()
                && metadata_branch.session.saved_schedule.is_none()
        );
        assert!(!serde_json::to_string(&metadata_branch)
            .unwrap()
            .contains("UNSENT_SYNTHETIC"));
        assert!(metadata_branch
            .entries
            .iter()
            .all(|entry| !entry.bookmarkable));
        assert_eq!(
            fs::read(&metadata_path).unwrap().as_slice(),
            with_metadata.as_bytes()
        );

        // Clicking later is a fresh read: an in-place changed record must not
        // reuse the earlier graph proof even if the session header is unchanged.
        let changed = FIXTURE.replace(
            r#""summary":"summary""#,
            r#""summary":"\ud800 not legacy text""#,
        );
        fs::write(&path, changed.as_bytes()).unwrap();
        assert!(
            read_scoped_session_transcript(&expected, ScopedTranscriptView::SavedBranch, root)
                .unwrap()
                .is_none()
        );
        assert_eq!(fs::read(&path).unwrap().as_slice(), changed.as_bytes());
    }
}
