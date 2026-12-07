use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::Path};

const MAX_JOURNAL_BYTES: usize = 2 * 1024 * 1024;
const MAX_VISIBLE_PATHS: usize = 100;
const MAX_PATH_BYTES: usize = 4_096;
const JS_MAX_DATE_MS: u64 = 8_640_000_000_000_000;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecordedFileChanges {
    files: Vec<RecordedFileChange>,
    omitted_paths: usize,
    skipped_records: usize,
    revision: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordedFileChange {
    path: String,
    changes: usize,
    last_change_at: u64,
}

#[derive(Deserialize)]
struct JournalRecord<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    #[serde(borrow)]
    path: Option<std::borrow::Cow<'a, str>>,
    at: Option<u64>,
}

pub(crate) fn exact_change_at(line: &[u8], literal_path: &str) -> Option<u64> {
    let identity = serde_json::from_slice::<JournalRecord<'_>>(line).ok()?;
    let at = identity.at?;
    (identity.kind == "change"
        && identity.path.as_deref() == Some(literal_path)
        && at > 0
        && at <= JS_MAX_DATE_MS)
        .then_some(at)
}

fn displayable_path(path: &str) -> bool {
    path.len() <= MAX_PATH_BYTES
        && Path::new(path).is_absolute()
        && !path.chars().any(|c| {
            c.is_control() || matches!(c, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
}

fn summarize(bytes: &[u8]) -> Option<RecordedFileChanges> {
    // Refuse an incomplete capture instead of presenting it as an entire journal.
    if bytes.len() > MAX_JOURNAL_BYTES || (!bytes.is_empty() && !bytes.ends_with(b"\n")) {
        return None;
    }
    let mut by_path: HashMap<_, RecordedFileChange> = HashMap::new();
    let mut skipped_records = 0;
    for line in bytes.split(|&byte| byte == b'\n') {
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let (path, at) = match serde_json::from_slice::<JournalRecord<'_>>(line) {
            Ok(JournalRecord { kind: "commit", .. }) => continue,
            Ok(JournalRecord {
                kind: "change",
                path: Some(path),
                at: Some(at),
            }) if at > 0 && at <= JS_MAX_DATE_MS && displayable_path(&path) => {
                (path.into_owned(), at)
            }
            _ => {
                skipped_records += 1;
                continue;
            }
        };
        let row = by_path.entry(path.clone()).or_insert(RecordedFileChange {
            path,
            changes: 0,
            last_change_at: 0,
        });
        row.changes += 1;
        row.last_change_at = row.last_change_at.max(at);
    }

    let mut files = by_path.into_values().collect::<Vec<_>>();
    files.sort_unstable_by(|a, b| {
        b.last_change_at
            .cmp(&a.last_change_at)
            .then_with(|| a.path.cmp(&b.path))
    });
    let omitted_paths = files.len().saturating_sub(MAX_VISIBLE_PATHS);
    files.truncate(MAX_VISIBLE_PATHS);
    Some(RecordedFileChanges {
        files,
        omitted_paths,
        skipped_records,
        revision: String::new(),
    })
}

const MAX_HEADER_BYTES: u64 = 16 * 1024;
const MAX_PARENT_ENTRIES: usize = 20_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecordedFileChangesRequest {
    path: String,
    id: String,
    pub(crate) cwd: String,
    created_at: String,
}

#[derive(Deserialize)]
struct Header<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    #[serde(borrow)]
    id: std::borrow::Cow<'a, str>,
    #[serde(borrow)]
    cwd: std::borrow::Cow<'a, str>,
    #[serde(borrow)]
    timestamp: std::borrow::Cow<'a, str>,
}

fn unavailable() -> std::io::Error {
    std::io::Error::other("Saved OMP file-change journal is unavailable")
}

fn native_stem<'a>(name: &'a str, id: &str, timestamp: &str) -> Option<&'a str> {
    if id.len() != 36
        || !id.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
    {
        return None;
    }
    let stem = name.strip_suffix(".jsonl")?;
    let (time, suffix) = stem.split_once('_')?;
    if suffix != id
        || time.len() != 24
        || !time.bytes().enumerate().all(|(i, b)| match i {
            4 | 7 | 13 | 16 | 19 => b == b'-',
            10 => b == b'T',
            23 => b == b'Z',
            _ => b.is_ascii_digit(),
        })
    {
        return None;
    }
    if time != timestamp.replace([':', '.'], "-") {
        return None;
    }
    Some(stem)
}

fn exact_header(
    session: &mut std::fs::File,
    request: &RecordedFileChangesRequest,
) -> std::io::Result<()> {
    use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
    session.seek(SeekFrom::Start(0))?;
    let mut reader = BufReader::new(session.take(MAX_HEADER_BYTES));
    let mut line = Vec::new();
    reader.read_until(b'\n', &mut line)?;
    if !line.ends_with(b"\n") {
        return Err(unavailable());
    }
    if line.len() == 256 {
        let title: serde_json::Value = serde_json::from_slice(&line).map_err(|_| unavailable())?;
        if title.get("type").and_then(serde_json::Value::as_str) == Some("title") {
            if title.get("v").and_then(serde_json::Value::as_u64) != Some(1)
                || !title.get("title").is_some_and(serde_json::Value::is_string)
                || !title
                    .get("updatedAt")
                    .is_some_and(serde_json::Value::is_string)
                || !title
                    .get("pad")
                    .and_then(serde_json::Value::as_str)
                    .is_some_and(|pad| pad.bytes().all(|byte| byte == b' '))
                || title
                    .get("source")
                    .is_some_and(|source| !matches!(source.as_str(), Some("auto" | "user")))
            {
                return Err(unavailable());
            }
            line.clear();
            reader.read_until(b'\n', &mut line)?;
        }
    }
    if !line.ends_with(b"\n") {
        return Err(unavailable());
    }
    let header: Header<'_> = serde_json::from_slice(&line).map_err(|_| unavailable())?;
    if header.kind != "session"
        || header.id != request.id
        || header.cwd != request.cwd
        || header.timestamp != request.created_at
    {
        return Err(unavailable());
    }
    Ok(())
}

fn read_journal<T>(
    root: &Path,
    request: &RecordedFileChangesRequest,
    decode: impl FnOnce(&[u8]) -> Option<T>,
) -> std::io::Result<T> {
    use crate::{project_prompts::Directory, sessions::normalize_windows_verbatim_path};
    use std::{io::Read, path::Component};

    let root = normalize_windows_verbatim_path(root.to_path_buf());
    let path = normalize_windows_verbatim_path(Path::new(&request.path).to_path_buf());
    let relative = path.strip_prefix(&root).map_err(|_| unavailable())?;
    if !root.is_absolute()
        || !path.is_absolute()
        || relative
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
        || request.created_at.is_empty()
        || !Path::new(&request.cwd).is_absolute()
    {
        return Err(unavailable());
    }
    let parent = path.parent().ok_or_else(unavailable)?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(unavailable)?;
    let stem = native_stem(name, &request.id, &request.created_at).ok_or_else(unavailable)?;
    let marker = format!(".{stem}.import-txn.");
    let dir = Directory::project(parent)?;

    let no_import = || -> std::io::Result<()> {
        for (index, entry) in dir.names()?.enumerate() {
            if index >= MAX_PARENT_ENTRIES || entry?.is_some_and(|entry| entry.starts_with(&marker))
            {
                return Err(unavailable());
            }
        }
        Ok(())
    };
    no_import()?;
    let mut session = dir.open_regular_bounded(name, u64::MAX)?;
    let before_session = session.metadata()?;
    exact_header(&mut session, request)?;
    let artifact = dir.subdir(stem)?;
    let journal = artifact.open_regular_bounded("changes.jsonl", MAX_JOURNAL_BYTES as u64)?;
    let before = journal.metadata()?;
    let mut bytes = Vec::new();
    (&journal)
        .take(MAX_JOURNAL_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    let after = journal.metadata()?;
    if bytes.len() as u64 != before.len()
        || before.len() != after.len()
        || before.modified()? != after.modified()?
    {
        return Err(unavailable());
    }
    exact_header(&mut session, request)?;
    let after_session = session.metadata()?;
    if before_session.len() != after_session.len()
        || before_session.modified()? != after_session.modified()?
    {
        return Err(unavailable());
    }
    // Unix directory descriptors are safe to read through even when a name is
    // concurrently replaced. Check that the selected names still denote what
    // was opened; Windows already pins these objects with deny-write/delete.
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        fn same_file(a: &std::fs::Metadata, b: &std::fs::Metadata) -> bool {
            a.dev() == b.dev()
                && a.ino() == b.ino()
                && a.len() == b.len()
                && a.mtime() == b.mtime()
                && a.mtime_nsec() == b.mtime_nsec()
        }
        let current_dir = Directory::project(parent)?;
        let current_artifact = current_dir.subdir(stem)?;
        if !dir.same_directory(&current_dir)?
            || !artifact.same_directory(&current_artifact)?
            || !same_file(
                &after_session,
                &current_dir
                    .open_regular_bounded(name, u64::MAX)?
                    .metadata()?,
            )
            || !same_file(
                &after,
                &current_artifact
                    .open_regular_bounded("changes.jsonl", MAX_JOURNAL_BYTES as u64)?
                    .metadata()?,
            )
        {
            return Err(unavailable());
        }
    }
    no_import()?;
    decode(&bytes).ok_or_else(unavailable)
}

pub(crate) fn read(
    root: &Path,
    request: &RecordedFileChangesRequest,
) -> std::io::Result<RecordedFileChanges> {
    read_journal(root, request, |bytes| {
        let mut result = summarize(bytes)?;
        result.revision = journal_revision(bytes);
        Some(result)
    })
}

pub(crate) fn read_edits(
    root: &Path,
    request: &RecordedFileChangesRequest,
    literal_path: &str,
    expected_revision: &str,
) -> std::io::Result<crate::session_inline_edits::RecordedEdits> {
    if !displayable_path(literal_path)
        || expected_revision.len() != 64
        || !expected_revision.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(unavailable());
    }
    read_journal(root, request, |bytes| {
        if journal_revision(bytes) != expected_revision
            || !summarize(bytes)?
                .files
                .iter()
                .any(|file| file.path == literal_path)
        {
            return None;
        }
        crate::session_inline_edits::parse(bytes, literal_path)
    })
}

fn journal_revision(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    use std::fmt::Write as _;
    let mut revision = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        write!(&mut revision, "{byte:02x}").expect("writing to a String cannot fail");
    }
    revision
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn path(name: &str) -> String {
        if cfg!(windows) {
            format!(r"C:\fixture\{name}")
        } else {
            format!("/fixture/{name}")
        }
    }

    #[test]
    fn only_change_paths_are_exposed_and_counts_use_exact_spelling() {
        let early = path("early.md");
        let later = path("позже.md");
        let journal = [
            json!({"type":"change","path":early,"at":30,"tool":"write","edit":[[0,0,["CANARY"]]]}),
            json!({"type":"commit","sha":"not used","paths":[path("not-a-write.md")]}),
            json!({"type":"change","path":early,"at":10,"base":"do-not-resolve"}),
            json!({"type":"change","path":later,"at":40}),
            json!({"type":"change","path":"relative.md","at":50}),
            json!({"type":"change","path":path("bad\u{202e}.md"),"at":50}),
            json!({"type":"change","path":path("bad-date.md"),"at":0}),
        ]
        .map(|x| format!("{x}\n"))
        .join("");
        let result = summarize(journal.as_bytes()).unwrap();
        assert_eq!(result.skipped_records, 3);
        assert_eq!(result.omitted_paths, 0);
        assert_eq!(
            result.files,
            [
                RecordedFileChange {
                    path: later,
                    changes: 1,
                    last_change_at: 40
                },
                RecordedFileChange {
                    path: early,
                    changes: 2,
                    last_change_at: 30
                },
            ]
        );
        assert!(!serde_json::to_string(&result).unwrap().contains("CANARY"));
    }

    #[test]
    fn reports_row_and_path_bounds_without_presenting_short_snapshot_as_complete() {
        assert!(summarize(b"{").is_none());
        assert!(summarize(&vec![b'\n'; MAX_JOURNAL_BYTES + 1]).is_none());
        let mut journal = String::new();
        for i in 0..MAX_VISIBLE_PATHS + 3 {
            journal += &format!(
                "{}\n",
                json!({"type":"change","path":path(&format!("{i}.txt")),"at":i+1})
            );
        }
        journal += "{bad}\n{\"type\":\"new\",\"at\":5}\n";
        let result = summarize(journal.as_bytes()).unwrap();
        assert_eq!(result.skipped_records, 2);
        assert_eq!(result.omitted_paths, 3);
        assert_eq!(result.files.len(), MAX_VISIBLE_PATHS);
        assert_eq!(result.files[0].path, path("102.txt"));
    }
    struct Fixture {
        root: std::path::PathBuf,
        journal: std::path::PathBuf,
        request: RecordedFileChangesRequest,
    }

    impl Fixture {
        fn new() -> Self {
            use std::{
                fs,
                sync::atomic::{AtomicU64, Ordering},
            };
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let root = crate::sessions::normalize_windows_verbatim_path(
                std::env::temp_dir().canonicalize().unwrap(),
            )
            .join(format!(
                "omp-session-file-changes-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let id = "01a2358b-9cf7-70f8-8e6c-123dce9587eb";
            let time = "2026-12-02T06:57:51.863Z";
            let stem = format!("2026-12-02T06-57-51-863Z_{id}");
            let cwd = path("project");
            let parent = root.join("session-parent");
            let log = parent.join(format!("{stem}.jsonl"));
            let artifact = parent.join(stem);
            let journal = artifact.join("changes.jsonl");
            fs::create_dir_all(&artifact).unwrap();
            let title =
                crate::sessions::serialize_title_slot("Fixture", Some("user"), time).unwrap();
            let header = json!({"type":"session","version":3,"id":id,"cwd":cwd,"timestamp":time});
            fs::write(&log, format!("{title}{header}\n")).unwrap();
            let row =
                json!({"type":"change","at":30,"path":path("file.md"),"edit":[[0,0,["CANARY"]]]});
            fs::write(&journal, format!("{row}\n")).unwrap();
            Self {
                root,
                journal,
                request: RecordedFileChangesRequest {
                    path: log.to_str().unwrap().to_owned(),
                    id: id.to_owned(),
                    cwd,
                    created_at: time.to_owned(),
                },
            }
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn exact_saved_session_snapshot_contains_only_recorded_paths() {
        let f = Fixture::new();
        let before = std::fs::read(&f.journal).unwrap();
        let result = read(&f.root, &f.request).unwrap();
        assert_eq!(result.files.len(), 1);
        assert_eq!(result.files[0].path, path("file.md"));
        assert!(!serde_json::to_string(&result).unwrap().contains("CANARY"));
        assert_eq!(std::fs::read(&f.journal).unwrap(), before);
        assert!(read(&f.root.join("different-root"), &f.request).is_err());
    }

    #[test]
    fn inline_edits_require_the_same_journal_bytes_and_exact_visible_path() {
        let f = Fixture::new();
        let initial = std::fs::read(&f.journal).unwrap();
        let result = read(&f.root, &f.request).unwrap();
        let request_path = path("file.md");
        assert_eq!(result.revision.len(), 64);
        let edits = read_edits(&f.root, &f.request, &request_path, &result.revision).unwrap();
        assert!(serde_json::to_string(&edits).unwrap().contains("CANARY"));
        assert!(read_edits(&f.root, &f.request, &path("other.md"), &result.revision).is_err());
        assert_eq!(std::fs::read(&f.journal).unwrap(), initial);
        // Same size, but different contents: refuse rather than showing edits
        // from a file list that described a different revision.
        let replacement = String::from_utf8(initial)
            .unwrap()
            .replace("CANARY", "OTHER!");
        std::fs::write(&f.journal, replacement).unwrap();
        assert!(read_edits(&f.root, &f.request, &request_path, &result.revision).is_err());
    }

    #[test]
    fn exact_revision_does_not_authorize_paths_excluded_from_the_file_list() {
        let f = Fixture::new();
        let journal = (0..=MAX_VISIBLE_PATHS)
            .map(|i| {
                let at = i as u64 + 1;
                let name = path(&format!("file-{i}.md"));
                let row = json!({"type":"change","at":at,"path":name,"edit":[[0,0,["fixture"]]]});
                format!("{row}\n")
            })
            .collect::<String>();
        std::fs::write(&f.journal, journal).unwrap();
        let result = read(&f.root, &f.request).unwrap();
        assert_eq!(result.omitted_paths, 1);
        assert!(read_edits(&f.root, &f.request, &path("file-0.md"), &result.revision).is_err());
        assert!(read_edits(&f.root, &f.request, &path("file-1.md"), &result.revision).is_ok());
    }

    #[test]
    fn refuses_wrong_raw_identity_and_unfinished_import_without_recovery() {
        let mut f = Fixture::new();
        f.request.cwd = path("different-project");
        assert!(read(&f.root, &f.request).is_err());
        f.request.cwd = path("project");
        let target = Path::new(&f.request.path);
        let marker = target.with_file_name(format!(
            ".{}.import-txn.fixture.0",
            target.file_stem().unwrap().to_str().unwrap(),
        ));
        std::fs::write(&marker, "untouched").unwrap();
        assert!(read(&f.root, &f.request).is_err());
        assert_eq!(std::fs::read_to_string(marker).unwrap(), "untouched");
    }

    #[test]
    fn absent_truncated_or_hardlinked_journal_is_unavailable_not_empty() {
        let f = Fixture::new();
        std::fs::remove_file(&f.journal).unwrap();
        assert!(read(&f.root, &f.request).is_err());
        std::fs::write(&f.journal, "{}").unwrap();
        assert!(read(&f.root, &f.request).is_err());
        std::fs::write(&f.journal, "").unwrap();
        assert!(read(&f.root, &f.request).unwrap().files.is_empty());
        std::fs::hard_link(&f.journal, f.root.join("second-name")).unwrap();
        assert!(read(&f.root, &f.request).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn redirected_session_artifact_is_not_a_valid_journal() {
        let f = Fixture::new();
        let sidecar = f.journal.parent().unwrap();
        let actual = f.root.join("other-artifacts");
        std::fs::rename(sidecar, &actual).unwrap();
        std::os::unix::fs::symlink(&actual, sidecar).unwrap();
        assert!(read(&f.root, &f.request).is_err());
    }
}
