use serde::{Deserialize, Serialize};
use std::borrow::Cow;

// A restore/view path, not an import: ignore all images, raw errors, model
// metadata, and the optional sidecar title. Never use text from a topic as a path.
const MAX_TOPIC_BYTES: usize = 512 * 1024;
const MAX_TURNS: usize = 12;
const MAX_DISPLAY_BYTES: usize = 32 * 1024;
const MAX_DATE_MS: u64 = 8_640_000_000_000_000;

#[derive(Clone, Copy, Deserialize, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum SavedTurnStatus {
    Running,
    Complete,
    Cancelled,
    Error,
    Interrupted,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredTurn<'a> {
    #[serde(borrow)]
    question: Cow<'a, str>,
    #[serde(borrow)]
    answer: Cow<'a, str>,
    status: SavedTurnStatus,
    created_at: u64,
    updated_at: u64,
}

// Native storage places the first turn's fields inline. Later turns are
// independent snapshots, including their own status and timestamps.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredTopic<'a> {
    id: String,
    leaf_id: serde_json::Value,
    #[serde(flatten, borrow)]
    first: StoredTurn<'a>,
    #[serde(default, borrow)]
    follow_ups: Vec<StoredTurn<'a>>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SideTurn {
    question: String,
    answer: String,
    status: SavedTurnStatus,
    updated_at: u64,
    text_shortened: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SideTopic {
    id: String,
    first: SideTurn,
    follow_ups: Vec<SideTurn>,
    omitted_follow_ups: usize,
}

fn topic_id(name: &str) -> Option<&str> {
    let id = name.strip_prefix("entry-")?.strip_suffix(".json")?;
    let first = *id.as_bytes().first()?;
    (id.len() <= 128
        && first.is_ascii_alphanumeric()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')))
    .then_some(id)
}

fn display_text(s: &str) -> (String, bool) {
    let mut end = s.len().min(MAX_DISPLAY_BYTES);
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    let text = s[..end]
        .chars()
        .filter(|&c| {
            (!c.is_control() || matches!(c, '\n' | '\t'))
                && !matches!(c, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .collect();
    (text, end < s.len())
}

fn valid_date(turn: &StoredTurn<'_>) -> bool {
    turn.created_at <= MAX_DATE_MS && turn.updated_at <= MAX_DATE_MS
}

fn display_turn(turn: StoredTurn<'_>) -> SideTurn {
    let (question, shortened_question) = display_text(&turn.question);
    let (answer, shortened_answer) = display_text(&turn.answer);
    SideTurn {
        question,
        answer,
        // A persisted running checkpoint cannot determine whether inference
        // is alive or whether the process exited before saving completion.
        status: turn.status,
        updated_at: turn.updated_at,
        text_shortened: shortened_question || shortened_answer,
    }
}

fn parse_topic(name: &str, bytes: &[u8]) -> Option<SideTopic> {
    let id = topic_id(name)?;
    if bytes.len() > MAX_TOPIC_BYTES {
        return None;
    }
    let topic = serde_json::from_slice::<StoredTopic<'_>>(bytes).ok()?;
    if topic.id != id
        || !(topic.leaf_id.is_null() || topic.leaf_id.is_string())
        || !valid_date(&topic.first)
        || !topic.follow_ups.iter().all(valid_date)
    {
        return None;
    }
    let omitted_follow_ups = topic.follow_ups.len().saturating_sub(MAX_TURNS - 1);
    Some(SideTopic {
        id: topic.id,
        first: display_turn(topic.first),
        follow_ups: topic
            .follow_ups
            .into_iter()
            .skip(omitted_follow_ups)
            .map(display_turn)
            .collect(),
        omitted_follow_ups,
    })
}

const MAX_DIRECTORY_ENTRIES: usize = 256;
const MAX_VISIBLE_TOPICS: usize = 16;
const MAX_TOTAL_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedSideQuestions {
    topics: Vec<SideTopic>,
    skipped_topics: usize,
    omitted_topics: usize,
}

pub(crate) fn read(
    root: &std::path::Path,
    request: &crate::saved_session_artifacts::SavedArtifactSessionRequest,
) -> std::io::Result<SavedSideQuestions> {
    use crate::saved_session_artifacts::{read_saved_artifact, with_saved_artifacts};
    let unavailable = || std::io::Error::other("Saved side question history is unavailable");
    with_saved_artifacts(root, request, |artifacts| {
        // Only the root session's topics; never enumerate sessions/ for children.
        let directory = artifacts.subdir("btw-history")?;
        let mut names = Vec::new();
        for (index, name) in directory.names()?.enumerate() {
            if index >= MAX_DIRECTORY_ENTRIES {
                return Err(unavailable());
            }
            if let Some(name) = name?.filter(|name| topic_id(name).is_some()) {
                names.push(name);
            }
        }
        names.sort_unstable();
        let mut topics = Vec::new();
        let mut budget = MAX_TOTAL_BYTES;
        let mut skipped_topics = 0;
        for name in names {
            let topic = if budget == 0 {
                None
            } else {
                read_saved_artifact(&directory, &name, MAX_TOPIC_BYTES, &mut budget)
                    .ok()
                    .and_then(|bytes| parse_topic(&name, &bytes))
            };
            if let Some(topic) = topic {
                topics.push(topic);
            } else {
                skipped_topics += 1;
            }
        }
        #[cfg(unix)]
        if !directory.same_directory(&artifacts.subdir("btw-history")?)? {
            return Err(unavailable());
        }
        topics.sort_unstable_by(|a, b| {
            let activity = |t: &SideTopic| t.follow_ups.last().unwrap_or(&t.first).updated_at;
            activity(b).cmp(&activity(a)).then_with(|| a.id.cmp(&b.id))
        });
        let omitted_topics = topics.len().saturating_sub(MAX_VISIBLE_TOPICS);
        topics.truncate(MAX_VISIBLE_TOPICS);
        Ok(SavedSideQuestions {
            topics,
            skipped_topics,
            omitted_topics,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NATIVE: &[u8] = br#"{
      "id":"a126-3","leafId":null,"question":"What changed?","answer":"<inject>literal</inject>",
      "status":"complete","createdAt":10,"updatedAt":20,"images":[{"type":"image","data":"SYNTHETIC_MEDIA","mimeType":"image/png"}],
      "followUps":[{"question":"And later?","answer":"partial","status":"running","createdAt":21,"updatedAt":22,"error":"SYNTHETIC_INTERNAL_ERROR"}]
    }"#;

    #[test]
    fn keeps_thread_and_saved_status_without_exposing_media_or_raw_errors() {
        let topic = parse_topic("entry-a126-3.json", NATIVE).unwrap();
        assert_eq!(topic.first.question, "What changed?");
        assert_eq!(topic.first.answer, "<inject>literal</inject>");
        assert_eq!(topic.follow_ups[0].status, SavedTurnStatus::Running);
        let wire = serde_json::to_string(&topic).unwrap();
        assert!(!wire.contains("SYNTHETIC_"));
        assert!(!wire.contains("leafId"));
    }

    #[test]
    fn rejects_mismatched_names_invalid_schema_and_dates() {
        assert!(parse_topic("entry-unrelated.json", NATIVE).is_none());
        assert!(parse_topic("entry-../a126-3.json", NATIVE).is_none());
        assert!(parse_topic("entry-a126-3.json", b"{}").is_none());
        let mut value: serde_json::Value = serde_json::from_slice(NATIVE).unwrap();
        value["updatedAt"] = json!(MAX_DATE_MS + 1);
        assert!(parse_topic("entry-a126-3.json", &serde_json::to_vec(&value).unwrap()).is_none());
    }

    #[test]
    fn bounds_long_multibyte_text_and_keeps_most_recent_followups() {
        let raw = format!("{}я", "a".repeat(MAX_DISPLAY_BYTES - 1));
        let (text, shorter) = display_text(&raw);
        assert_eq!(text.len(), MAX_DISPLAY_BYTES - 1);
        assert!(shorter);
        assert_eq!(display_text("a\u{202e}b\t\n\0").0, "ab\t\n");
        let mut value: serde_json::Value = serde_json::from_slice(NATIVE).unwrap();
        let follow = value["followUps"][0].clone();
        value["followUps"] = json!(vec![follow; MAX_TURNS + 2]);
        let topic = parse_topic("entry-a126-3.json", &serde_json::to_vec(&value).unwrap()).unwrap();
        assert_eq!(topic.omitted_follow_ups, 3);
        assert_eq!(topic.follow_ups.len(), MAX_TURNS - 1);
    }

    struct TestDir(std::path::PathBuf);

    impl TestDir {
        fn new() -> Self {
            use std::{
                fs,
                sync::atomic::{AtomicU64, Ordering},
            };
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let dir = crate::sessions::normalize_windows_verbatim_path(
                std::env::temp_dir().canonicalize().unwrap(),
            )
            .join(format!(
                "omp-saved-side-questions-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed),
            ));
            fs::create_dir(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn archive(
        dir: &std::path::Path,
    ) -> (
        crate::saved_session_artifacts::SavedArtifactSessionRequest,
        std::path::PathBuf,
    ) {
        use crate::saved_session_artifacts::SavedArtifactSessionRequest;
        let id = "12345678-1234-1234-1234-123456789abc";
        let stem = format!("2026-12-02T09-57-46-159Z_{id}");
        let path = dir.join(format!("{stem}.jsonl"));
        let side = dir.join(stem).join("btw-history");
        let timestamp = "2026-12-02T09:57:46.159Z";
        std::fs::create_dir_all(&side).unwrap();
        let body = json!({"type":"session","id":id,"cwd":dir,"timestamp":timestamp});
        std::fs::write(&path, format!("{body}\n")).unwrap();
        (
            SavedArtifactSessionRequest {
                path: path.to_str().unwrap().into(),
                id: id.into(),
                cwd: dir.to_str().unwrap().into(),
                created_at: timestamp.into(),
            },
            side,
        )
    }

    #[test]
    fn exact_archive_skips_corrupt_and_excludes_child_scope() {
        let temp = TestDir::new();
        let root = &temp.0;
        let (mut request, directory) = archive(root);
        assert!(read(root, &request).unwrap().topics.is_empty());
        std::fs::write(directory.join("entry-a126-3.json"), NATIVE).unwrap();
        std::fs::write(directory.join("entry-invalid.json"), NATIVE).unwrap();
        std::fs::write(directory.join("entry-a126-3.title"), b"TITLE_NOT_READ").unwrap();
        let child = directory.join("sessions/child");
        std::fs::create_dir_all(&child).unwrap();
        std::fs::write(child.join("entry-a126-3.json"), NATIVE).unwrap();
        let result = read(root, &request).unwrap();
        assert_eq!(result.topics.len(), 1);
        assert_eq!(result.skipped_topics, 1);
        let serialized = serde_json::to_string(&result).unwrap();
        assert!(!serialized.contains("TITLE_NOT_READ"));
        let sibling = root.join("other");
        std::fs::create_dir(&sibling).unwrap();
        request.cwd = sibling.to_str().unwrap().into();
        assert!(read(root, &request).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_redirected_history_and_never_uses_linked_topics() {
        use std::{fs, os::unix::fs::symlink};
        let temp = TestDir::new();
        let root = &temp.0;
        let (request, directory) = archive(root);
        let other = root.join("other");
        fs::create_dir(&other).unwrap();
        let source = other.join("entry-a126-3.json");
        fs::write(&source, NATIVE).unwrap();
        symlink(&source, directory.join("entry-a126-3.json")).unwrap();
        let result = read(root, &request).unwrap();
        assert_eq!(result.skipped_topics, 1);
        assert!(result.topics.is_empty());
        fs::remove_dir_all(&directory).unwrap();
        symlink(&other, &directory).unwrap();
        assert!(read(root, &request).is_err());
    }
}
