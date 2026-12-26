use serde::Deserialize;
use std::path::Path;

const MAX_HEADER_BYTES: u64 = 16 * 1024;
pub(crate) const MAX_PARENT_ENTRIES: usize = 20_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedArtifactSessionRequest {
    pub(crate) path: String,
    pub(crate) id: String,
    pub(crate) cwd: String,
    pub(crate) created_at: String,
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
    std::io::Error::other("The saved session artifact is unavailable")
}

pub(crate) fn native_stem<'a>(name: &'a str, id: &str, timestamp: &str) -> Option<&'a str> {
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

pub(crate) fn exact_header(
    session: &mut std::fs::File,
    request: &SavedArtifactSessionRequest,
) -> std::io::Result<()> {
    with_header(session, |header| {
        if header.id != request.id
            || header.cwd != request.cwd
            || header.timestamp != request.created_at
        {
            return Err(unavailable());
        }
        Ok(())
    })
}

pub(crate) fn read_title_identity(
    session: &mut std::fs::File,
) -> std::io::Result<crate::models::SessionTranscriptIdentity> {
    with_header(session, |header| {
        Ok(crate::models::SessionTranscriptIdentity {
            id: header.id.into_owned(),
            cwd: header.cwd.into_owned(),
            created_at: header.timestamp.into_owned(),
        })
    })
}

fn with_header<T>(
    session: &mut std::fs::File,
    read: impl FnOnce(Header<'_>) -> std::io::Result<T>,
) -> std::io::Result<T> {
    let line = read_header_line(session)?;
    let header: Header<'_> = serde_json::from_slice(&line).map_err(|_| unavailable())?;
    if header.kind != "session" {
        return Err(unavailable());
    }
    read(header)
}

pub(crate) fn read_header_line(session: &mut std::fs::File) -> std::io::Result<Vec<u8>> {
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
    Ok(line)
}

pub(crate) fn with_saved_artifacts<T>(
    root: &Path,
    request: &SavedArtifactSessionRequest,
    read: impl FnOnce(&crate::project_prompts::Directory) -> std::io::Result<T>,
) -> std::io::Result<T> {
    with_saved_artifacts_session(root, request, |artifacts, _session| read(artifacts))
}

pub(crate) fn with_saved_artifacts_session<T>(
    root: &Path,
    request: &SavedArtifactSessionRequest,
    read: impl FnOnce(&crate::project_prompts::Directory, &mut std::fs::File) -> std::io::Result<T>,
) -> std::io::Result<T> {
    with_saved_artifacts_access(root, request, false, |artifact, session| {
        read(artifact.ok_or_else(unavailable)?, session)
    })
}

pub(crate) fn with_optional_saved_artifacts_session<T>(
    root: &Path,
    request: &SavedArtifactSessionRequest,
    read: impl FnOnce(
        Option<&crate::project_prompts::Directory>,
        &mut std::fs::File,
    ) -> std::io::Result<T>,
) -> std::io::Result<T> {
    with_saved_artifacts_access(root, request, true, read)
}

fn with_saved_artifacts_access<T>(
    root: &Path,
    request: &SavedArtifactSessionRequest,
    allow_absent: bool,
    read: impl FnOnce(
        Option<&crate::project_prompts::Directory>,
        &mut std::fs::File,
    ) -> std::io::Result<T>,
) -> std::io::Result<T> {
    use crate::{project_prompts::Directory, sessions::normalize_windows_verbatim_path};
    use std::path::Component;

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
    let open_artifact = |dir: &Directory| match dir.subdir(stem) {
        Ok(artifact) => Ok(Some(artifact)),
        Err(error) if allow_absent && error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    };
    let artifact = open_artifact(&dir)?;
    let result = read(artifact.as_ref(), &mut session)?;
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
        if !same_file(&before_session, &after_session) {
            return Err(unavailable());
        }
        let current_dir = Directory::project(parent)?;
        let current_artifact = open_artifact(&current_dir)?;
        let same_artifact = match (&artifact, &current_artifact) {
            (Some(old), Some(current)) => old.same_directory(current)?,
            (None, None) => true,
            _ => false,
        };
        if !dir.same_directory(&current_dir)?
            || !same_artifact
            || !same_file(
                &after_session,
                &current_dir
                    .open_regular_bounded(name, u64::MAX)?
                    .metadata()?,
            )
        {
            return Err(unavailable());
        }
    }
    #[cfg(windows)]
    if artifact.is_none() && open_artifact(&dir)?.is_some() {
        return Err(unavailable());
    }
    no_import()?;
    Ok(result)
}

#[cfg(unix)]
fn same_file(a: &std::fs::Metadata, b: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    a.dev() == b.dev()
        && a.ino() == b.ino()
        && a.len() == b.len()
        && a.mtime() == b.mtime()
        && a.mtime_nsec() == b.mtime_nsec()
        && a.ctime() == b.ctime()
        && a.ctime_nsec() == b.ctime_nsec()
}

pub(crate) fn read_saved_artifact(
    parent: &crate::project_prompts::Directory,
    name: &str,
    per_file_limit: usize,
    remaining: &mut usize,
) -> std::io::Result<Vec<u8>> {
    use std::io::Read;
    let max_bytes = per_file_limit.min(*remaining);
    let file = parent.open_regular_bounded(name, max_bytes as u64)?;
    let before = file.metadata()?;
    let mut bytes = Vec::new();
    let captured = (&file).take(max_bytes as u64).read_to_end(&mut bytes);
    // read_to_end can fail after consuming some bytes. Debit the actual
    // capture even on that path or when the snapshot subsequently fails.
    *remaining -= bytes.len();
    captured?;
    let after = file.metadata()?;
    if bytes.len() > max_bytes
        || bytes.len() as u64 != before.len()
        || before.len() != after.len()
        || before.modified()? != after.modified()?
    {
        return Err(unavailable());
    }
    #[cfg(unix)]
    if !same_file(&before, &after)
        || !same_file(
            &after,
            &parent
                .open_regular_bounded(name, max_bytes as u64)?
                .metadata()?,
        )
    {
        return Err(unavailable());
    }
    Ok(bytes)
}
