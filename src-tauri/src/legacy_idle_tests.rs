use super::{read_session_transcript, IsolatedCodexThreadNames};
use serde_json::{json, Value};
use std::fs;

fn rows() -> Vec<Value> {
    vec![
        json!({"type":"session","version":3,"id":"fixture","cwd":"/fixture/project","timestamp":"2027-01-01T00:00:00.000Z"}),
        json!({"type":"message","id":"kept","parentId":null,"message":{"role":"user","content":"Earlier prompt","timestamp":1}}),
        json!({"type":"compaction","id":"summary","parentId":"kept","timestamp":"2027-01-01T00:00:01.000Z","summary":"Resume point","firstKeptEntryId":"kept","tokensBefore":678603,"tokensAfter":80505,"method":"remote"}),
        json!({"type":"message","id":"eval","parentId":"summary","timestamp":"2027-01-01T00:00:02.000Z","message":{"role":"custom","customType":"eval-state-context","content":"state","display":false,"timestamp":2}}),
        json!({"type":"custom_message","customType":"idle-compaction-marker","id":"marker","parentId":"eval","timestamp":"2027-01-01T00:00:03.000Z","display":true,"attribution":"agent","excludeFromContext":true,"content":"Server compacted [cold] · 679K → 81K tokens","details":{"method":"remote","trigger":"cold-resume","tokensBefore":678603,"tokensAfter":80505}}),
        json!({"type":"message","id":"later","parentId":"marker","message":{"role":"assistant","content":"After","stopReason":"stop"}}),
    ]
}

fn read(rows: &[Value]) -> Vec<Value> {
    let _names = IsolatedCodexThreadNames::new();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("idle.jsonl");
    let bytes = rows
        .iter()
        .map(Value::to_string)
        .collect::<Vec<_>>()
        .join("\n")
        + "\n";
    fs::write(&path, &bytes).unwrap();
    let result = read_session_transcript(path.to_str().unwrap(), dir.path()).unwrap();
    assert_eq!(fs::read_to_string(path).unwrap(), bytes);
    result
        .entries
        .into_iter()
        .map(|e| serde_json::to_value(e).unwrap())
        .collect()
}

#[test]
fn legacy_idle_cold_resume_fixture_is_one_nontext_divider() {
    let entries = read(&rows());
    let ids = entries
        .iter()
        .map(|e| e["id"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(ids, ["kept", "compaction-2-summary", "eval", "later"]);
    let divider = &entries[1];
    assert_eq!(divider["idleCompaction"], json!({"trigger":"cold-resume"}));
    assert_eq!(divider["contextTokensBefore"], 678603);
    assert_eq!(divider["contextTokensAfter"], 80505);
    assert_eq!(divider["text"], "");
    assert!(divider["dialogueText"].is_null() && divider["model"].is_null());
}

fn adjacent() -> Vec<Value> {
    let mut r = rows();
    r.remove(3);
    r[3]["parentId"] = json!("summary");
    r
}

#[test]
fn legacy_idle_soft_with_fallback_preserves_the_original_accounting() {
    let mut r = adjacent();
    r[2]["method"] = json!("soft");
    r[2]["tokensBefore"] = json!(811);
    r[2]["tokensAfter"] = json!(704);
    r[3]["details"] = json!({"method":"soft","tokensBefore":811,"tokensAfter":704,"tokensFreed":107,
                             "fallbackFrom":"shake","trigger":"cold-resume"});
    r[3]["content"] = json!("Soft compacted [cold] · 811 → 704 tokens · fallback from Shake");
    let e = read(&r);
    assert_eq!(e.len(), 3);
    assert_eq!(
        e[1]["idleCompaction"],
        json!({"trigger":"cold-resume","fallbackFrom":"shake"})
    );
    assert_eq!(e[1]["compactionMethod"], "soft");
    assert_eq!(e[1]["contextTokensAfter"], 704);
    r[2].as_object_mut().unwrap().remove("method");
    for (before, trigger, label) in [
        (
            1250,
            "idle-timer",
            "Soft compacted · while idle · 1.3K tokens",
        ),
        (
            1150,
            "model-switch",
            "Soft compacted · on model switch · 1.1K tokens",
        ),
        (0, "cold-resume", "Soft compacted [cold] · 0 tokens"),
    ] {
        r[2]["tokensBefore"] = json!(before);
        r[2].as_object_mut().unwrap().remove("tokensAfter");
        r[3]["details"] = json!({"method":"soft","tokensBefore":before,"trigger":trigger});
        r[3]["content"] = json!(label);
        let e = read(&r);
        assert_eq!(e.len(), 3);
        assert_eq!(e[1]["idleCompaction"], json!({"trigger":trigger}));
        assert_eq!(e[1]["contextTokensBefore"], before);
        assert!(e[1].get("contextTokensAfter").is_none());
    }
}

fn preserved(r: &[Value]) {
    let e = read(r);
    assert!(e.iter().all(|v| v.get("idleCompaction").is_none()), "{r:?}");
    let marker = r.iter().find(|r| r["id"] == "marker").unwrap();
    assert!(
        e.iter()
            .any(|e| e["id"] == "marker" && e["text"] == marker["content"]),
        "{r:?}"
    );
}

#[test]
fn legacy_idle_ambiguous_mismatched_and_user_text_stay_in_history() {
    for (i, key, v) in [
        (2, "method", json!("handoff")),
        (2, "idle", json!({})),
        (2, "fromExtension", json!(true)),
        (2, "tokensBefore", json!(678604)),
        (2, "tokensAfter", json!(80504)),
        (2, "tokensAfter", Value::Null),
        (2, "parentId", json!("later")),
        (3, "parentId", json!("kept")),
        (4, "parentId", json!("summary")),
        (3, "activeLeafId", json!("kept")),
        (4, "display", json!(false)),
        (4, "excludeFromContext", Value::Null),
        (4, "attribution", json!("user")),
        (4, "customType", json!("other")),
        (
            4,
            "content",
            json!("Server compacted [cold] · 679K → 81K tokens (my note)"),
        ),
        (4, "annotation", json!("extension payload")),
        (5, "id", json!("summary")),
        (5, "id", json!("eval")),
        (5, "id", json!("marker")),
    ] {
        let mut r = rows();
        r[i][key] = v;
        preserved(&r);
    }
    for (k, v) in [
        ("trigger", json!("shake")),
        ("trigger", json!("other")),
        ("tokensFreed", json!(17)),
        ("tokensFreed", Value::Null),
        ("fallbackFrom", json!("unknown")),
        ("tokensBefore", json!(9007199254740992_u64)),
        ("extra", json!(true)),
    ] {
        let mut r = rows();
        r[4]["details"][k] = v;
        preserved(&r);
    }
    for (key, v) in [
        ("display", json!(true)),
        ("role", json!("assistant")),
        ("customType", json!("extension")),
    ] {
        let mut r = rows();
        r[3]["message"][key] = v;
        preserved(&r);
    }
    let mut r = rows();
    r.insert(
        4,
        json!({"type":"custom","id":"other","parentId":"eval","customType":"unknown"}),
    );
    r[5]["parentId"] = json!("other");
    preserved(&r);
}

#[test]
fn legacy_idle_never_folds_across_a_partial_capture() {
    let _names = IsolatedCodexThreadNames::new();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("idle.jsonl");
    let mut r = rows();
    r[1]["message"]["content"] = json!("x".repeat(9000));
    fs::write(
        &path,
        r.iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n")
            + "\n",
    )
    .unwrap();
    let t =
        super::read_session_transcript_with_limits(path.to_str().unwrap(), dir.path(), 200, 2500)
            .unwrap();
    assert!(t.truncated);
    let e = serde_json::to_value(t.entries).unwrap();
    assert!(e.as_array().unwrap().iter().any(|e| e["id"] == "marker"));
}

#[test]
fn legacy_idle_later_dialogue_anchor_still_points_to_the_same_row() {
    use crate::models::ProjectDialogueAnchor;
    let _names = IsolatedCodexThreadNames::new();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("idle.jsonl");
    let project = dir.path().join("project");
    fs::create_dir(&project).unwrap();
    let project = project.canonicalize().unwrap();
    assert!(project.is_absolute());
    let mut r = rows();
    r[0]["cwd"] = json!(project.to_str().unwrap());
    let mut bytes = String::new();
    for row in &r[..5] {
        bytes += &format!("{row}\n");
    }
    let offset = bytes.len();
    let later = format!("{}\n", r[5]);
    bytes += &later;
    fs::write(&path, bytes).unwrap();
    let anchor = ProjectDialogueAnchor {
        byte_offset: offset.to_string(),
        row_sha256: super::record_fingerprint(later.as_bytes()),
    };
    let t = super::read_session_transcript_at_match(path.to_str().unwrap(), dir.path(), &anchor)
        .unwrap();
    assert!(t.entries[1].idle_compaction.is_some());
    assert_eq!(t.matched_entry_index, Some(3));
    assert_eq!(t.entries[t.matched_entry_index.unwrap()].id, "later");
}

#[test]
fn legacy_idle_actual_writer_eval_is_preserved_in_place() {
    let mut r = rows();
    r[3]["message"]["attribution"] = json!("agent");
    r[4]["details"]["tokensFreed"] = json!(598098);
    let e = read(&r);
    let ids = e
        .iter()
        .map(|e| e["id"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(ids, ["kept", "compaction-2-summary", "eval", "later"]);
    assert_eq!(e[1]["idleCompaction"], json!({"trigger":"cold-resume"}));
    assert_eq!(e[2]["text"], "state");
    for invalid in [Value::Null, json!("user"), json!("other")] {
        r[3]["message"]["attribution"] = invalid;
        preserved(&r);
    }
    r[3]["message"]["attribution"] = json!("agent");
    r[3]["message"]["extra"] = json!("extension-owned eval");
    preserved(&r);
}

#[test]
fn legacy_idle_repeated_method_is_not_presented_as_a_fallback() {
    let mut r = adjacent();
    r[3]["details"]["fallbackFrom"] = json!("remote");
    let e = read(&r);
    assert_eq!(e.len(), 3);
    assert_eq!(e[1]["idleCompaction"], json!({"trigger":"cold-resume"}));
}

#[test]
fn legacy_idle_preserves_unverified_timestamps_and_conflicting_eval_envelopes() {
    for (i, key, v) in [
        (2, "timestamp", Some(json!("my imported summary note"))),
        (2, "timestamp", None),
        (4, "timestamp", Some(json!("my imported marker note"))),
        (4, "timestamp", Some(Value::Null)),
        (4, "timestamp", Some(json!("2027-01-01T00:00:00.500Z"))),
        (4, "timestamp", Some(json!("2027-02-31T00:00:03.000Z"))),
        (4, "timestamp", Some(json!("2027-01-01T00:00:03Z"))),
        (3, "timestamp", Some(json!("2027-01-01T00:00:04.000Z"))),
        (3, "timestamp", Some(json!("2027-01-01T00:00:00.500Z"))),
        (3, "display", Some(json!(true))),
        (3, "attribution", Some(json!("user"))),
    ] {
        let mut r = rows();
        if let Some(v) = v {
            r[i][key] = v;
        } else {
            r[i].as_object_mut().unwrap().remove(key);
        }
        preserved(&r);
    }
    for n in [json!(-1), json!(1798761610000_u64), json!("2")] {
        let mut r = rows();
        r[3]["message"]["timestamp"] = n;
        preserved(&r);
    }
}

#[test]
fn legacy_idle_conflicting_outer_eval_is_not_a_bridge() {
    for (key, value) in [("display", json!(true)), ("attribution", json!("user"))] {
        let mut r = rows();
        r[3][key] = value;
        preserved(&r);
    }
}

#[test]
fn legacy_idle_runtime_is_optional_but_must_be_stock_and_consistent() {
    let mut r = rows();
    let stamp = json!({"version":"19.5.1","commit":"fixture-revision","branch":"fixture","diff":"unknown","label":"fixture build"});
    for item in &mut r[2..=4] {
        item["runtime"] = stamp.clone();
    }
    assert_eq!(read(&r).len(), 4);
    for value in [
        Value::Null,
        json!("unstructured"),
        json!({"version":"other"}),
        json!({"version":"19.5.1","custom":"extra"}),
        json!({"version":"v".repeat(600)}),
    ] {
        r[3]["runtime"] = value;
        preserved(&r);
    }
}
