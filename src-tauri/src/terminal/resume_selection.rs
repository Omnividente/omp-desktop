//! Resolve one explicitly resumed v3 journal, never the entire workspace.
//! This is saved state, not a fresh PTY acknowledgement. A failed proof leaves
//! the controls unconfirmed until the CLI reports a selector.
use super::{
    lock_processes, open_reopen_regular_file, validate_resume_selector, RuntimeFileIdentity,
    SessionRuntimeState, TerminalStarted, TerminalState, MAX_REOPEN_HEADER_BYTES, THINKING_LEVELS,
};
use crate::{
    saved_branch::{is_title_slot, BranchRecord},
    sessions::SESSION_SUMMARY_REGION_BYTES,
};
use serde::{Deserialize, Deserializer, Serialize};
use std::{
    collections::HashSet,
    fs::File,
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    path::Path,
    thread,
    time::{Duration, Instant, SystemTime},
};
use tauri::{AppHandle, Emitter, Manager};

const BLOCK: usize = 512 * 1024;
const MAX_RECORD: u64 = 16 * 1024 * 1024;
const MAX_SCAN: u64 = 512 * 1024 * 1024;
const MAX_ROWS: usize = 65_536;

pub(super) struct Snapshot {
    path: String,
    requested_path: String,
    file: File,
    identity: RuntimeFileIdentity,
    length: u64,
    modified: SystemTime,
}

#[derive(Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Identity {
    file_path: String,
    id: String,
    cwd: String,
    created_at: String,
}

impl Snapshot {
    pub(super) fn capture(path: &str, requested_path: &str) -> Option<Self> {
        let (file, metadata) = open_reopen_regular_file(Path::new(path))?;
        if metadata.len() <= (2 * SESSION_SUMMARY_REGION_BYTES) as u64 {
            return None;
        }
        let identity = RuntimeFileIdentity::from_file(&file, &metadata);
        #[cfg(windows)]
        identity.file_id?;
        Some(Self {
            path: path.to_owned(),
            // The archive may have used a symlinked root. Only the canonical
            // validated path is opened and matched to the running process.
            requested_path: requested_path.to_owned(),
            file,
            identity,
            length: metadata.len(),
            modified: metadata.modified().ok()?,
        })
    }

    fn unchanged(&self) -> bool {
        open_reopen_regular_file(Path::new(&self.path)).is_some_and(|(file, metadata)| {
            self.identity == RuntimeFileIdentity::from_file(&file, &metadata)
                && self.length == metadata.len()
                && Some(self.modified) == metadata.modified().ok()
        })
    }

    pub(super) fn resolve_for_tab(mut self, app: AppHandle, started: &TerminalStarted) {
        let terminal_id = started.terminal_id.clone();
        let scope = started.tool_approval_scope;
        let _ = thread::Builder::new()
            .name(format!("saved-selector-{terminal_id}"))
            .spawn(move || {
                let terminals = app.state::<TerminalState>();
                let path = self.path.clone();
                let current = || {
                    lock_processes(&terminals)
                        .get(&terminal_id)
                        .is_some_and(|p| {
                            p.tool_approval_scope == scope
                                && p.resume_path.as_deref() == Some(path.as_str())
                                && !p.exited
                                && !p.exit_pending
                                && !p.selection_invalidated
                                && !p.discovery_pending
                                && !p.switch_pending
                                && p.switch_generation == 0
                                && p.selector_generation == 0
                                && !p.temporary_model
                        })
                };
                if let Some((identity, state)) = self.read(current) {
                    if current() {
                        let _ = app.emit(
                            "pty-selection",
                            serde_json::json!({
                                "kind": "restored", "terminalId": terminal_id, "scope": scope,
                                "identity": identity, "through": self.length, "state": state,
                            }),
                        );
                    }
                }
            });
    }

    fn header(&mut self) -> Option<(Identity, u64)> {
        self.file.rewind().ok()?;
        let limit = MAX_REOPEN_HEADER_BYTES as u64;
        let mut reader = BufReader::new(&mut self.file).take(limit);
        let mut line = Vec::new();
        reader.read_until(b'\n', &mut line).ok()?;
        let mut record = serde_json::from_slice::<BranchRecord>(&line).ok()?;
        if record.unique_fields
            && record.value["type"] == "title"
            && is_title_slot(&record.value, &line)
        {
            line.clear();
            reader.read_until(b'\n', &mut line).ok()?;
            record = serde_json::from_slice::<BranchRecord>(&line).ok()?;
        }
        let value = record.value;
        if !record.unique_fields
            || value["type"] != "session"
            || value["version"] != 3
            || !line.ends_with(b"\n")
        {
            return None;
        }
        Some((
            Identity {
                file_path: self.requested_path.clone(),
                id: value["id"].as_str()?.to_owned(),
                cwd: value["cwd"].as_str()?.to_owned(),
                created_at: value["timestamp"].as_str()?.to_owned(),
            },
            limit - reader.limit(),
        ))
    }

    fn read(&mut self, current: impl Fn() -> bool) -> Option<(Identity, SessionRuntimeState)> {
        let deadline = Instant::now() + Duration::from_secs(8);
        let mut budget = MAX_SCAN;
        let (identity, body) = self.header()?;
        let first = self.scan(body, &current, deadline, &mut budget);
        if !current() || Instant::now() >= deadline {
            return None;
        }
        if self.unchanged() {
            return first.map(|state| (identity, state));
        }
        // OMP may append its activation during startup. Never bless the old
        // result on growth. Rewalk once on the same held file, from its new
        // leaf, under the original time/byte budget and strict final stamp.
        let metadata = self.file.metadata().ok()?;
        if metadata.len() <= self.length
            || self.identity != RuntimeFileIdentity::from_file(&self.file, &metadata)
        {
            return None;
        }
        self.length = metadata.len();
        self.modified = metadata.modified().ok()?;
        let (updated, offset) = self.header()?;
        if updated != identity || body != offset || !self.unchanged() {
            return None;
        }
        let state = self.scan(body, &current, deadline, &mut budget)?;
        (current() && Instant::now() < deadline && self.unchanged()).then_some((identity, state))
    }

    fn scan(
        &mut self,
        body: u64,
        current: &impl Fn() -> bool,
        deadline: Instant,
        budget: &mut u64,
    ) -> Option<SessionRuntimeState> {
        let mut branch = Branch::default();
        let mut block = vec![0; BLOCK];
        let mut spanning = Vec::new();
        let mut end = self.length;
        let mut record_end = end;
        let floor = (body - 1).max(self.length.saturating_sub(*budget));
        // Scan backwards to the first decisive model + effort on the saved
        // branch. Split only on LF; never interpret a clipped row as a record.
        while end > floor && current() && Instant::now() < deadline {
            let from = end.saturating_sub(BLOCK as u64).max(floor);
            *budget = budget.checked_sub(end - from)?;
            let bytes = &mut block[..(end - from) as usize];
            self.file.seek(SeekFrom::Start(from)).ok()?;
            self.file.read_exact(bytes).ok()?;
            for (index, &byte) in bytes.iter().enumerate().rev() {
                if byte != b'\n' {
                    continue;
                }
                let offset = from + index as u64 + 1;
                let len = record_end - offset;
                if len > MAX_RECORD {
                    return None;
                }
                let row = if record_end <= end {
                    &bytes[index + 1..(record_end - from) as usize]
                } else {
                    // A payload can exceed the watcher's live-event limit.
                    // Read the complete row once and deserialize only graph fields.
                    *budget = budget.checked_sub(len)?;
                    spanning.resize(len as usize, 0);
                    self.file.seek(SeekFrom::Start(offset)).ok()?;
                    self.file.read_exact(&mut spanning).ok()?;
                    &spanning[..]
                };
                record_end = offset - 1;
                if !row.iter().all(u8::is_ascii_whitespace) && branch.visit(row)? {
                    return Some(branch.state);
                }
            }
            if record_end.saturating_sub(from) > MAX_RECORD {
                return None;
            }
            end = from;
        }
        None
    }
}

// A missing activeLeafId selects the record itself. Explicit null selects
// nothing. Do not silently treat either a missing parentId or null leaf as a root.
fn present<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    #[serde(rename = "type")]
    kind: String,
    id: String,
    #[serde(deserialize_with = "Option::deserialize")]
    parent_id: Option<String>,
    #[serde(default, deserialize_with = "present")]
    active_leaf_id: Option<Option<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    model: String,
    role: Option<String>,
    resolved_model_is_fallback: Option<bool>,
    fallback: Option<serde::de::IgnoredAny>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Effort {
    #[serde(deserialize_with = "Option::deserialize")]
    thinking_level: Option<String>,
    configured: Option<String>,
}

#[derive(Default)]
struct Branch {
    next: Option<String>,
    seen: HashSet<String>,
    state: SessionRuntimeState,
    effort: bool,
}

impl Branch {
    fn visit(&mut self, row: &[u8]) -> Option<bool> {
        let entry = serde_json::from_str::<Entry>(std::str::from_utf8(row).ok()?).ok()?;
        if entry.id.is_empty()
            || entry.id.len() > 128
            || self.seen.len() >= MAX_ROWS
            || !self.seen.insert(entry.id.clone())
        {
            return None;
        }
        if self.next.is_none() {
            self.next = entry
                .active_leaf_id
                .unwrap_or_else(|| Some(entry.id.clone()));
        }
        if self.next.as_ref()? != &entry.id {
            return Some(false);
        }
        if entry
            .parent_id
            .as_ref()
            .is_some_and(|id| self.seen.contains(id))
        {
            return None;
        }
        self.next = entry.parent_id;
        match entry.kind.as_str() {
            "model_change" if self.state.model.is_none() => {
                let model = serde_json::from_slice::<Model>(row).ok()?;
                let restored = super::is_fallback_return(
                    model.role.as_deref().unwrap_or("default"),
                    model.resolved_model_is_fallback,
                );
                let role =
                    super::resolved_selector_role(model.role, model.resolved_model_is_fallback);
                // "temporary" is a persisted session-only choice, not a retry.
                if model.fallback.is_some()
                    || role == "fallback"
                    || role.is_empty()
                    || role.len() > 48
                {
                    return None;
                }
                validate_resume_selector(&model.model).ok()?;
                self.state.model = Some(model.model);
                self.state.model_role = Some(role);
                // Only a newer effort already seen on this branch belongs to the primary.
                if restored {
                    return Some(true);
                }
            }
            "thinking_level_change" if !self.effort => {
                let level = serde_json::from_slice::<Effort>(row).ok()?;
                if level
                    .thinking_level
                    .iter()
                    .chain(&level.configured)
                    .any(|s| !THINKING_LEVELS.contains(&s.as_str()))
                {
                    return None;
                }
                self.state.thinking_reset =
                    level.thinking_level.is_none() && level.configured.is_none();
                self.state.configured_thinking_level =
                    level.configured.or_else(|| level.thinking_level.clone());
                self.state.thinking_level = level.thinking_level;
                self.effort = true;
            }
            _ => {}
        }
        if self.next.is_none() && self.state.model.is_none() {
            return None;
        }
        Some(self.state.model.is_some() && (self.effort || self.next.is_none()))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, io::Write};

    fn fixture(path: &Path) {
        let mut out = File::create(path).unwrap();
        writeln!(out, r#"{{"type":"session","version":3,"id":"s","cwd":"project","timestamp":"2026-01-01T01:02:03Z"}}"#).unwrap();
        writeln!(
            out,
            r#"{{"type":"model_change","id":"first","parentId":null,"model":"test/old"}}"#
        )
        .unwrap();
        writeln!(out, r#"{{"type":"thinking_level_change","id":"a","parentId":"first","thinkingLevel":"max"}}"#).unwrap();
        let fill = "я".repeat(31_100);
        for side in ["a", "b"] {
            let mut last = side.to_owned();
            for index in 0..34 {
                let id = format!("{side}{index}");
                writeln!(out, r#"{{"type":"message","id":"{id}","parentId":"{last}","message":{{"role":"assistant","model":"wrong","content":"{fill}"}}}}"#).unwrap();
                last = id;
            }
            if side == "a" {
                writeln!(out, r#"{{"type":"model_change","id":"change","parentId":"a33","role":"temporary","model":"test/new"}}"#).unwrap();
                writeln!(out, r#"{{"type":"thinking_level_change","id":"b","parentId":"change","thinkingLevel":"high","configured":"high"}}"#).unwrap();
            }
        }
    }

    #[test]
    fn large_resume_reads_only_the_active_path_without_replaying_messages() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("saved.jsonl");
        fixture(&path);
        let summary = crate::sessions::parse_session(&path).unwrap().unwrap();
        assert!(summary.selection_truncated);
        assert!(summary.model.is_none());
        assert!(summary.thinking_level.is_none());
        let mut out = fs::OpenOptions::new().append(true).open(&path).unwrap();
        let huge = "字".repeat(380_000);
        writeln!(out, r#"{{"type":"message","id":"long","parentId":"b33","message":{{"role":"user","content":"{huge}"}}}}"#).unwrap();
        writeln!(
            out,
            r#"{{"type":"model_change","id":"other","parentId":"a","model":"test/other"}}"#
        )
        .unwrap();
        writeln!(
            out,
            r#"{{"type":"model_usage","id":"usage","parentId":"other","activeLeafId":"long"}}"#
        )
        .unwrap();
        drop(out);
        let before = fs::read(&path).unwrap();
        let mut snapshot =
            Snapshot::capture(path.to_str().unwrap(), path.to_str().unwrap()).unwrap();
        let (identity, state) = snapshot.read(|| true).unwrap();
        assert_eq!(identity.id, "s");
        assert_eq!(state.model.as_deref(), Some("test/new"));
        assert_eq!(state.model_role.as_deref(), Some("temporary"));
        assert_eq!(state.thinking_level.as_deref(), Some("high"));
        assert_eq!(state.configured_thinking_level.as_deref(), Some("high"));
        assert_eq!(fs::read(path).unwrap(), before);
    }

    #[test]
    fn large_resume_rejects_replaced_truncated_or_cancelled_snapshots() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("saved.jsonl");
        fixture(&path);
        let capture = || Snapshot::capture(path.to_str().unwrap(), path.to_str().unwrap()).unwrap();
        assert!(capture().read(|| false).is_none());
        let mut replaced = capture();
        fs::rename(&path, dir.path().join("old.jsonl")).unwrap();
        fixture(&path);
        assert!(replaced.read(|| true).is_none());
        let mut truncated = capture();
        File::create(&path).unwrap();
        assert!(truncated.read(|| true).is_none());
        assert!(Snapshot::capture(path.to_str().unwrap(), path.to_str().unwrap()).is_none());
    }

    #[test]
    fn large_resume_rescans_one_startup_append_but_rejects_continuous_growth() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("saved.jsonl");
        fixture(&path);
        let capture = || Snapshot::capture(path.to_str().unwrap(), path.to_str().unwrap()).unwrap();
        let append = |row: &str| {
            let mut out = fs::OpenOptions::new().append(true).open(&path).unwrap();
            writeln!(out, "{row}").unwrap();
        };
        let mut ordinary = capture();
        append(
            r#"{"type":"custom","id":"activated","parentId":"b33","customType":"session_activation"}"#,
        );
        let (_, state) = ordinary.read(|| true).unwrap();
        assert_eq!(state.model.as_deref(), Some("test/new"));
        assert_eq!(state.thinking_level.as_deref(), Some("high"));
        let mut changed = capture();
        append(
            r#"{"type":"model_change","id":"recent","parentId":"activated","model":"test/latest"}"#,
        );
        let (_, state) = changed.read(|| true).unwrap();
        assert_eq!(state.model.as_deref(), Some("test/latest"));
        let mut growing = capture();
        // Keep the file moving on both passes; never publish a partial proof.
        assert!(growing
            .read(|| {
                append("");
                true
            })
            .is_none());
    }

    #[cfg(unix)]
    #[test]
    fn large_resume_echoes_a_validated_root_alias_but_tracks_the_canonical_file() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("sessions");
        let alias = dir.path().join("alias");
        fs::create_dir(&root).unwrap();
        std::os::unix::fs::symlink(&root, &alias).unwrap();
        let requested = alias.join("saved.jsonl");
        fixture(&requested);
        let original = requested.to_str().unwrap();
        let path = super::super::validated_resume_path(original, &alias, "project", None).unwrap();
        assert_ne!(original, path);
        let mut snapshot = Snapshot::capture(&path, original).unwrap();
        let (identity, _) = snapshot.read(|| true).unwrap();
        assert_eq!(identity.file_path, original);
        assert_eq!(snapshot.path, path);
    }

    #[test]
    fn fallback_effort_gap_stops_large_resume_at_the_return() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("saved.jsonl");
        fixture(&path);
        let mut out = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(out, r#"{{"type":"model_change","id":"retry","parentId":"b33","model":"test/backup","role":"fallback","resolvedModelIsFallback":true}}"#).unwrap();
        writeln!(out, r#"{{"type":"thinking_level_change","id":"high","parentId":"retry","thinkingLevel":"high","configured":"high"}}"#).unwrap();
        writeln!(out, r#"{{"type":"model_change","id":"back","parentId":"high","model":"test/new","role":"fallback","resolvedModelIsFallback":false}}"#).unwrap();
        let read = || {
            let path = path.to_str().unwrap();
            Snapshot::capture(path, path)
                .unwrap()
                .read(|| true)
                .unwrap()
                .1
        };
        let state = read();
        assert_eq!(state.model.as_deref(), Some("test/new"));
        assert!(state.thinking_level.is_none());
        assert!(state.configured_thinking_level.is_none());
        assert!(!state.thinking_reset);
        writeln!(out, r#"{{"type":"thinking_level_change","id":"level","parentId":"back","thinkingLevel":"medium","configured":"auto"}}"#).unwrap();
        let state = read();
        assert_eq!(state.thinking_level.as_deref(), Some("medium"));
        assert_eq!(state.configured_thinking_level.as_deref(), Some("auto"));
    }

    #[test]
    fn fallback_return_restores_large_resume_selection() {
        let mut branch = Branch::default();
        assert_eq!(branch.visit(br#"{"type":"model_change","id":"m","parentId":null,"role":"fallback","model":"test/primary","resolvedModelIsFallback":false}"#), Some(true));
        assert_eq!(branch.state.model.as_deref(), Some("test/primary"));
        assert_eq!(branch.state.model_role.as_deref(), Some("default"));
    }

    #[test]
    fn large_resume_never_treats_an_unproven_model_or_effort_as_a_selection() {
        for row in [
            r#"{"type":"message","id":"m","parentId":null,"message":{"role":"assistant","model":"test/wrong"}}"#,
            r#"{"type":"model_change","id":"m","parentId":null,"role":"fallback","model":"test/fallback"}"#,
            r#"{"type":"model_change","id":"m","parentId":null,"resolvedModelIsFallback":true,"model":"test/wrong"}"#,
            r#"{"type":"model_change","id":"m","parentId":null,"resolvedModelIsFallback":false,"fallback":{},"model":"test/wrong"}"#,
            r#"{"type":"model_change","id":"m","parentId":"m","model":"test/loop"}"#,
            r#"{"type":"model_change","id":"m","model":"test/no-parent"}"#,
            r#"{"type":"model_change","id":"m","parentId":null,"activeLeafId":null,"model":"test/unselected"}"#,
            r#"{"type":"model_change","id":"m","id":"m2","parentId":null,"model":"test/duplicate"}"#,
        ] {
            assert!(Branch::default().visit(row.as_bytes()).is_none());
        }
        let mut branch = Branch::default();
        assert_eq!(branch.visit(br#"{"type":"thinking_level_change","id":"t","parentId":"m","thinkingLevel":null,"configured":null}"#), Some(false));
        assert_eq!(
            branch.visit(
                br#"{"type":"model_change","id":"m","parentId":null,"model":"test/chosen"}"#
            ),
            Some(true)
        );
        assert!(branch.state.thinking_reset);
        assert!(branch.state.thinking_level.is_none());
    }
}
