// Saved direct task history, not the live Agent Hub. No subagent is opened by OMP.
use crate::{
    project_prompts::{safe_segment, Directory},
    saved_session_artifacts::{
        read_header_line, with_optional_saved_artifacts_session, with_saved_artifacts_session,
        SavedArtifactSessionRequest,
    },
    sessions::normalize_windows_verbatim_path,
    terminal::saved_work_file_stamp,
};
use serde::{de::IgnoredAny, Deserialize, Deserializer, Serialize};
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    collections::VecDeque,
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::{Component, Path, PathBuf},
    time::UNIX_EPOCH,
};

const MAX_DIRECTORY_ENTRIES: usize = 256;
const MAX_CHECKED_HEADERS: usize = 32;
const MAX_VISIBLE_AGENTS: usize = 16;
const MAX_TAIL_BYTES: usize = 1024 * 1024;
const MAX_ROW_BYTES: usize = 256 * 1024;
const MAX_MESSAGES: usize = 40;
const MAX_MESSAGE_BYTES: usize = 32 * 1024;
const MAX_DIALOGUE_BYTES: usize = 256 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedDelegatedAgents {
    agents: Vec<SavedDelegatedAgent>,
    skipped: usize,
    unchecked: usize,
    omitted: usize,
    directory_limited: bool,
    artifacts_absent: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SavedDelegatedAgent {
    agent_id: String,
    session_id: String,
    created_at: String,
    revision: String,
    #[serde(skip)]
    child_cwd: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum DialogueRole {
    User,
    Assistant,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct DialogueMessage {
    role: DialogueRole,
    text: String,
    shortened: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedDelegatedDialogue {
    messages: Vec<DialogueMessage>,
    earlier_bytes_omitted: bool,
    omitted_messages: usize,
    skipped_long_records: usize,
    unreadable_records: usize,
    incomplete_last_record: bool,
    #[serde(skip)]
    child_cwd: String,
}

impl SavedDelegatedAgents {
    pub(crate) fn child_workspaces(&self) -> impl Iterator<Item = &str> {
        self.agents.iter().map(|agent| agent.child_cwd.as_str())
    }
}

impl SavedDelegatedDialogue {
    pub(crate) fn child_workspace(&self) -> &str {
        &self.child_cwd
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NativeHeader<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    version: Option<u32>,
    #[serde(borrow)]
    id: Cow<'a, str>,
    #[serde(borrow)]
    cwd: Cow<'a, str>,
    #[serde(borrow)]
    timestamp: Cow<'a, str>,
    #[serde(default, borrow)]
    parent_session: Option<Cow<'a, str>>,
    fork_trigger: Option<String>,
    #[serde(default, deserialize_with = "present")]
    import_source: bool,
    #[serde(default, deserialize_with = "present")]
    branch_of: bool,
    #[serde(default, deserialize_with = "present")]
    forked_at: bool,
    #[serde(default, deserialize_with = "present")]
    continuation_of: bool,
    #[serde(default, deserialize_with = "present")]
    origin: bool,
    #[serde(default, deserialize_with = "present")]
    inherited_through_entry_id: bool,
    #[serde(default, deserialize_with = "present")]
    fork_baseline: bool,
}

fn present<'de, D: Deserializer<'de>>(deserializer: D) -> Result<bool, D::Error> {
    IgnoredAny::deserialize(deserializer)?;
    Ok(true)
}

fn unavailable() -> io::Error {
    io::Error::other("Saved delegated history is unavailable")
}

fn safe_agent_id(id: &str) -> bool {
    // Official task ids keep ASCII letters, digits, underscores and hyphens.
    // Accept a conservative extra suffix allowance for disambiguated root ids.
    const RESERVED: &[&str] = &[
        "local",
        "btw-history",
        "annotation-drafts",
        "blobs",
        "changes",
        "mcp",
        "url-search",
    ];
    !id.is_empty()
        && id.len() <= 64
        && !id.starts_with("__")
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        && !RESERVED.iter().any(|name| id.eq_ignore_ascii_case(name))
        && safe_segment(id)
}

fn candidate_id(name: &str) -> Option<&str> {
    let id = name.strip_suffix(".jsonl")?;
    safe_agent_id(id).then_some(id)
}

fn absolute_literal(value: &str) -> Option<PathBuf> {
    if value.is_empty() || value.len() > 16_384 || value.chars().any(char::is_control) {
        return None;
    }
    let path = normalize_windows_verbatim_path(PathBuf::from(value));
    // Path equality alone folds '.' and repeated separators. Require the exact
    // normal-component spelling; do not resolve a recorded relative path or id.
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, Component::CurDir | Component::ParentDir))
        || path.components().collect::<PathBuf>().as_os_str() != path.as_os_str()
    {
        return None;
    }
    Some(path)
}

fn uuid_like(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(index, b)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

fn native_header(line: &[u8]) -> io::Result<NativeHeader<'_>> {
    let header: NativeHeader<'_> = serde_json::from_slice(line).map_err(|_| unavailable())?;
    if header.kind != "session"
        || header.import_source
        || header.origin
        || !uuid_like(&header.id)
        || absolute_literal(&header.cwd).is_none()
        || header.timestamp.len() > 64
        || time::OffsetDateTime::parse(
            &header.timestamp,
            &time::format_description::well_known::Rfc3339,
        )
        .is_err()
    {
        return Err(unavailable());
    }
    Ok(header)
}

fn child_header<'a>(
    line: &'a [u8],
    parent: &Path,
    parent_id: &str,
) -> io::Result<NativeHeader<'a>> {
    let header = native_header(line)?;
    if header.version != Some(3)
        || header.id.eq_ignore_ascii_case(parent_id)
        || header.branch_of
        || header.forked_at
        || header.continuation_of
        || header.inherited_through_entry_id
        || header.fork_baseline
        || header.fork_trigger.as_deref() != Some("task")
        || header
            .parent_session
            .as_deref()
            .and_then(absolute_literal)
            .as_deref()
            .map(Path::as_os_str)
            != Some(parent.as_os_str())
    {
        return Err(unavailable());
    }
    Ok(header)
}

fn snapshot_stamp(file: &File) -> io::Result<String> {
    let metadata = file.metadata()?;
    let identity = saved_work_file_stamp(file, &metadata).ok_or_else(unavailable)?;
    let modified = metadata
        .modified()?
        .duration_since(UNIX_EPOCH)
        .map_err(|_| unavailable())?
        .as_nanos();
    #[cfg(unix)]
    let changed = {
        use std::os::unix::fs::MetadataExt;
        format!("{}:{}", metadata.ctime(), metadata.ctime_nsec())
    };
    #[cfg(windows)]
    let changed = {
        use std::{
            mem::{size_of, MaybeUninit},
            os::windows::io::AsRawHandle,
        };
        use windows_sys::Win32::Storage::FileSystem::{
            FileBasicInfo, GetFileInformationByHandleEx, FILE_BASIC_INFO,
        };
        let mut info = MaybeUninit::<FILE_BASIC_INFO>::uninit();
        // LastWriteTime can be restored by a writer. ChangeTime on this opened
        // handle detects that metadata change even when file index/size match.
        let ok = unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileBasicInfo,
                info.as_mut_ptr().cast(),
                size_of::<FILE_BASIC_INFO>() as u32,
            )
        };
        if ok == 0 {
            return Err(unavailable());
        }
        let info = unsafe { info.assume_init() };
        if info.ChangeTime <= 0 {
            return Err(unavailable());
        }
        info.ChangeTime.to_string()
    };
    Ok(format!(
        "{identity}:{}:{modified}:{changed}",
        metadata.len()
    ))
}

fn parent_snapshot(
    file: &mut File,
    request: &SavedArtifactSessionRequest,
) -> io::Result<(PathBuf, String)> {
    let path = absolute_literal(&request.path).ok_or_else(unavailable)?;
    let before = snapshot_stamp(file)?;
    let line = read_header_line(file)?;
    let header = native_header(&line)?;
    if header.id != request.id
        || header.cwd != request.cwd
        || header.timestamp != request.created_at
        || snapshot_stamp(file)? != before
    {
        return Err(unavailable());
    }
    let revision = revision(&[
        before.as_bytes(),
        path.as_os_str().as_encoded_bytes(),
        &line,
    ]);
    Ok((path, revision))
}

fn revision(parts: &[&[u8]]) -> String {
    use std::fmt::Write as _;
    let mut hash = Sha256::new();
    for part in parts {
        // Length framing makes the opaque snapshot token unambiguous.
        hash.update((part.len() as u64).to_le_bytes());
        hash.update(part);
    }
    let mut result = String::with_capacity(64);
    for byte in hash.finalize() {
        write!(&mut result, "{byte:02x}").expect("writing to a String cannot fail");
    }
    result
}

fn child_snapshot(
    file: &mut File,
    parent: &Path,
    parent_revision: &str,
    parent_id: &str,
    agent_id: &str,
) -> io::Result<(SavedDelegatedAgent, String)> {
    let before = snapshot_stamp(file)?;
    let line = read_header_line(file)?;
    let header = child_header(&line, parent, parent_id)?;
    if snapshot_stamp(file)? != before {
        return Err(unavailable());
    }
    Ok((
        SavedDelegatedAgent {
            agent_id: agent_id.to_owned(),
            session_id: header.id.into_owned(),
            created_at: header.timestamp.into_owned(),
            child_cwd: header.cwd.into_owned(),
            revision: revision(&[
                parent_revision.as_bytes(),
                agent_id.as_bytes(),
                before.as_bytes(),
                &line,
            ]),
        },
        before,
    ))
}

fn same_open_child(dir: &Directory, name: &str, file: &File, stamp: &str) -> io::Result<()> {
    if snapshot_stamp(file)? != stamp
        || snapshot_stamp(&dir.open_regular_bounded(name, u64::MAX)?)? != stamp
    {
        return Err(unavailable());
    }
    Ok(())
}

pub(crate) fn list(
    root: &Path,
    request: &SavedArtifactSessionRequest,
    visible_child: impl Fn(&str) -> bool,
) -> io::Result<SavedDelegatedAgents> {
    with_optional_saved_artifacts_session(root, request, |dir, parent_file| {
        let (parent, parent_revision) = parent_snapshot(parent_file, request)?;
        let Some(dir) = dir else {
            if parent_snapshot(parent_file, request)?.1 != parent_revision {
                return Err(unavailable());
            }
            return Ok(SavedDelegatedAgents {
                agents: Vec::new(),
                skipped: 0,
                unchecked: 0,
                omitted: 0,
                directory_limited: false,
                artifacts_absent: true,
            });
        };
        let mut names = Vec::new();
        let mut directory_limited = false;
        for (index, entry) in dir.names()?.enumerate() {
            if index >= MAX_DIRECTORY_ENTRIES {
                directory_limited = true;
                break;
            }
            if let Some(name) = entry?.filter(|name| candidate_id(name).is_some()) {
                names.push(name);
            }
        }
        names.sort_unstable();
        let unchecked = names.len().saturating_sub(MAX_CHECKED_HEADERS);
        let mut agents = Vec::new();
        let mut skipped = 0;
        for name in names.into_iter().take(MAX_CHECKED_HEADERS) {
            let agent_id = candidate_id(&name).ok_or_else(unavailable)?;
            let found = (|| {
                let mut file = dir.open_regular_bounded(&name, u64::MAX)?;
                let (agent, stamp) =
                    child_snapshot(&mut file, &parent, &parent_revision, &request.id, agent_id)?;
                same_open_child(dir, &name, &file, &stamp)?;
                if !visible_child(&agent.child_cwd) {
                    return Err(unavailable());
                }
                Ok::<_, io::Error>(agent)
            })();
            match found {
                Ok(agent) => agents.push(agent),
                Err(_) => skipped += 1,
            }
        }
        // Do not collapse exact case-sensitive names or duplicate session ids.
        let omitted = agents.len().saturating_sub(MAX_VISIBLE_AGENTS);
        agents.truncate(MAX_VISIBLE_AGENTS);
        if parent_snapshot(parent_file, request)?.1 != parent_revision {
            return Err(unavailable());
        }
        Ok(SavedDelegatedAgents {
            agents,
            skipped,
            unchecked,
            omitted,
            directory_limited,
            artifacts_absent: false,
        })
    })
}

pub(crate) fn read(
    root: &Path,
    request: &SavedArtifactSessionRequest,
    agent_id: &str,
    expected_session_id: &str,
    expected_revision: &str,
    visible_child: impl Fn(&str) -> bool,
) -> io::Result<SavedDelegatedDialogue> {
    if !safe_agent_id(agent_id)
        || !uuid_like(expected_session_id)
        || expected_revision.len() != 64
        || !expected_revision.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(unavailable());
    }
    with_saved_artifacts_session(root, request, |dir, parent_file| {
        let (parent, parent_revision) = parent_snapshot(parent_file, request)?;
        let name = format!("{agent_id}.jsonl");
        let mut file = dir.open_regular_bounded(&name, u64::MAX)?;
        let (agent, stamp) =
            child_snapshot(&mut file, &parent, &parent_revision, &request.id, agent_id)?;
        if agent.session_id != expected_session_id
            || agent.revision != expected_revision
            || !visible_child(&agent.child_cwd)
        {
            return Err(unavailable());
        }
        let len = file.metadata()?.len();
        let start = len.saturating_sub(MAX_TAIL_BYTES as u64);
        let aligned = if start == 0 {
            true
        } else {
            file.seek(SeekFrom::Start(start - 1))?;
            let mut previous = [0];
            file.read_exact(&mut previous)?;
            previous[0] == b'\n'
        };
        file.seek(SeekFrom::Start(start))?;
        let mut bytes = vec![0; (len - start) as usize];
        file.read_exact(&mut bytes)?;
        let mut result = parse_dialogue(&bytes, start > 0, aligned);
        same_open_child(dir, &name, &file, &stamp)?;
        if parent_snapshot(parent_file, request)?.1 != parent_revision {
            return Err(unavailable());
        }
        result.child_cwd = agent.child_cwd;
        Ok(result)
    })
}

// Select the event and message role first; serde ignores fields we do not
// consume. Never materialize or return session_init's systemPrompt/context,
// tool arguments/results, errors, images, thinking or service records.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MessageKind<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    message: Option<MessageRole<'a>>,
    #[serde(default)]
    exclude_from_context: bool,
    #[serde(default = "default_display")]
    display: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MessageRole<'a> {
    role: &'a str,
    #[serde(default)]
    exclude_from_context: bool,
    #[serde(default = "default_display")]
    display: bool,
}

fn default_display() -> bool {
    true
}

#[derive(Deserialize)]
struct MessageText<'a> {
    #[serde(borrow)]
    message: TextMessage<'a>,
}

#[derive(Deserialize)]
struct TextMessage<'a> {
    #[serde(borrow)]
    content: Option<DialogueContent<'a>>,
}

enum DialogueContent<'a> {
    String(Cow<'a, str>),
    Blocks(Vec<TextBlock<'a>>),
}

// A streaming visitor avoids serde's untagged-enum intermediate Content tree,
// which otherwise materializes unrelated tool arguments and media fields.
impl<'de: 'a, 'a> Deserialize<'de> for DialogueContent<'a> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ContentVisitor<'a>(std::marker::PhantomData<&'a str>);
        impl<'de: 'a, 'a> serde::de::Visitor<'de> for ContentVisitor<'a> {
            type Value = DialogueContent<'a>;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("a message string or content blocks")
            }

            fn visit_borrowed_str<E: serde::de::Error>(
                self,
                value: &'de str,
            ) -> Result<Self::Value, E> {
                Ok(DialogueContent::String(Cow::Borrowed(value)))
            }

            fn visit_str<E: serde::de::Error>(self, value: &str) -> Result<Self::Value, E> {
                Ok(DialogueContent::String(Cow::Owned(value.to_owned())))
            }

            fn visit_string<E: serde::de::Error>(self, value: String) -> Result<Self::Value, E> {
                Ok(DialogueContent::String(Cow::Owned(value)))
            }

            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut sequence: A,
            ) -> Result<Self::Value, A::Error> {
                let mut blocks = Vec::new();
                while let Some(block) = sequence.next_element::<TextBlock<'a>>()? {
                    if block.kind == Some("text") && !block.exclude_from_context && block.display {
                        blocks.push(block);
                    }
                }
                Ok(DialogueContent::Blocks(blocks))
            }
        }
        deserializer.deserialize_any(ContentVisitor(std::marker::PhantomData))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TextBlock<'a> {
    #[serde(rename = "type")]
    kind: Option<&'a str>,
    #[serde(borrow)]
    text: Option<Cow<'a, str>>,
    #[serde(default)]
    exclude_from_context: bool,
    #[serde(default = "default_display")]
    display: bool,
}

fn dialogue_message(row: &[u8]) -> Result<Option<DialogueMessage>, serde_json::Error> {
    let kind: MessageKind<'_> = serde_json::from_slice(row)?;
    if kind.kind != "message" || kind.exclude_from_context || !kind.display {
        return Ok(None);
    }
    let role = match kind
        .message
        .filter(|message| !message.exclude_from_context && message.display)
        .map(|message| message.role)
    {
        Some("user") => DialogueRole::User,
        Some("assistant") => DialogueRole::Assistant,
        _ => return Ok(None),
    };
    let record: MessageText<'_> = serde_json::from_slice(row)?;
    let text = match record.message.content {
        Some(DialogueContent::String(text)) => text.into_owned(),
        Some(DialogueContent::Blocks(blocks)) => blocks
            .into_iter()
            .filter_map(|block| block.text)
            .collect::<Vec<_>>()
            .join("\n"),
        None => return Ok(None),
    };
    if text.trim().is_empty() {
        return Ok(None);
    }
    let mut end = text.len().min(MAX_MESSAGE_BYTES);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let shortened = end < text.len();
    Ok(Some(DialogueMessage {
        role,
        text: text[..end].to_owned(),
        shortened,
    }))
}

fn parse_dialogue(
    bytes: &[u8],
    earlier_bytes_omitted: bool,
    aligned: bool,
) -> SavedDelegatedDialogue {
    let mut result = SavedDelegatedDialogue {
        messages: Vec::new(),
        earlier_bytes_omitted,
        omitted_messages: 0,
        skipped_long_records: 0,
        unreadable_records: 0,
        incomplete_last_record: false,
        child_cwd: String::new(),
    };
    let bytes = if aligned {
        bytes
    } else {
        match bytes.iter().position(|&b| b == b'\n') {
            Some(end) => &bytes[end + 1..],
            None => {
                result.incomplete_last_record = !bytes.is_empty();
                return result;
            }
        }
    };
    let mut messages = VecDeque::new();
    let mut text_bytes = 0;
    for row in bytes.split_inclusive(|&b| b == b'\n') {
        if row.last() != Some(&b'\n') {
            result.incomplete_last_record = true;
            break;
        }
        if row.len() > MAX_ROW_BYTES {
            result.skipped_long_records += 1;
            continue;
        }
        if row.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        match dialogue_message(row) {
            Ok(Some(message)) => {
                text_bytes += message.text.len();
                messages.push_back(message);
                while messages.len() > MAX_MESSAGES || text_bytes > MAX_DIALOGUE_BYTES {
                    if let Some(previous) = messages.pop_front() {
                        text_bytes -= previous.text.len();
                        result.omitted_messages += 1;
                    }
                }
            }
            Ok(None) => {}
            Err(_) => result.unreadable_records += 1,
        }
    }
    result.messages = messages.into_iter().collect();
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{fs, path::PathBuf};

    const PARENT_ID: &str = "019c625b-b900-7000-8000-000000000001";
    const CHILD_ID: &str = "019c625b-b900-7000-8000-000000000002";
    const OTHER_ID: &str = "019c625b-b900-7000-8000-000000000003";
    const CREATED: &str = "2026-02-20T10:20:30.000Z";

    struct Fixture {
        temp: tempfile::TempDir,
        request: SavedArtifactSessionRequest,
        parent: PathBuf,
        artifacts: PathBuf,
    }

    fn line(value: serde_json::Value) -> Vec<u8> {
        format!("{value}\n").into_bytes()
    }

    impl Fixture {
        fn new() -> Self {
            // The Windows runner may expose TEMP through a case or short-name
            // alias. The production artifact reader intentionally refuses these.
            // Create this positive fixture under the actual long-name directory.
            let temp_root =
                normalize_windows_verbatim_path(std::env::temp_dir().canonicalize().unwrap());
            let temp = tempfile::tempdir_in(temp_root).unwrap();
            let cwd = temp.path().join("project");
            fs::create_dir(&cwd).unwrap();
            let parent = temp
                .path()
                .join(format!("2026-02-20T10-20-30-000Z_{PARENT_ID}.jsonl"));
            let artifacts = parent.with_extension("");
            fs::write(
                &parent,
                line(json!({"type":"session","version":3,"id":PARENT_ID,"timestamp":CREATED,"cwd":cwd})),
            )
            .unwrap();
            fs::create_dir(&artifacts).unwrap();
            Self {
                request: SavedArtifactSessionRequest {
                    path: parent.to_str().unwrap().to_owned(),
                    id: PARENT_ID.to_owned(),
                    cwd: cwd.to_str().unwrap().to_owned(),
                    created_at: CREATED.to_owned(),
                },
                temp,
                parent,
                artifacts,
            }
        }

        fn child_header(&self, id: &str) -> serde_json::Value {
            json!({
                "type":"session","version":3,"id":id,"timestamp":CREATED,"cwd":self.request.cwd,
                "parentSession":self.request.path,"forkTrigger":"task"
            })
        }

        fn child(&self, name: &str, id: &str, extra: &[u8]) -> PathBuf {
            let path = self.artifacts.join(name);
            let mut bytes = line(self.child_header(id));
            bytes.extend_from_slice(extra);
            fs::write(&path, bytes).unwrap();
            path
        }

        fn list(&self) -> SavedDelegatedAgents {
            list(self.temp.path(), &self.request, |_| true).unwrap()
        }

        fn read(&self, agent: &SavedDelegatedAgent) -> io::Result<SavedDelegatedDialogue> {
            read(
                self.temp.path(),
                &self.request,
                &agent.agent_id,
                &agent.session_id,
                &agent.revision,
                |_| true,
            )
        }
    }

    #[test]
    fn native_direct_task_fixture_lists_then_opens_only_explicit_dialogue() {
        let f = Fixture::new();
        let mut bytes = line(json!({
            "type":"session_init","systemPrompt":["SYSTEM_CANARY"],"context":"CONTEXT_CANARY",
            "task":"INIT_TASK_CANARY","parentToolCallId":"tool-1"
        }));
        bytes.extend(line(
            json!({"type":"message","message":{"role":"user","content":"  Проверь\t世界\n"}}),
        ));
        bytes.extend(line(
            json!({"type":"message","message":{"role":"assistant","content":[
                {"type":"thinking","thinking":"THINKING_CANARY","text":"HIDDEN_THINKING"},
                {"type":"toolCall","arguments":{"value":"ARG_CANARY"},"text":"HIDDEN_TOOL"},
                {"type":"text","text":"  Проверка 😀\n\tточно  "},
                {"type":"image","data":"MEDIA_CANARY","text":"HIDDEN_IMAGE"},
                {"type":"text","text":"next"}
            ]}}),
        ));
        bytes.extend(line(json!({"type":"message","message":{"role":"toolResult","content":[{"type":"text","text":"RESULT_CANARY"}]}})));
        bytes.extend(line(
            json!({"type":"message","message":{"role":"system","content":"SYSTEM_MESSAGE_CANARY"}}),
        ));
        bytes.extend(line(json!({"type":"message","message":{"role":"assistant","errorMessage":"ERROR_CANARY","content":[]}})));
        bytes.extend(line(json!({"type":"message","display":false,"message":{"role":"assistant","content":"EXCLUDED_RECORD_CANARY"}})));
        bytes.extend(line(json!({"type":"message","message":{"role":"user","excludeFromContext":true,"content":"EXCLUDED_MESSAGE_CANARY"}})));
        let review = f.child("Reviewer.jsonl", CHILD_ID, &bytes);
        let scout = f.child("Scout.jsonl", OTHER_ID, &line(json!({"type":"message","message":{"role":"assistant","content":"OTHER_AGENT_CANARY"}})));
        let parent_before = fs::read(&f.parent).unwrap();
        let review_before = fs::read(&review).unwrap();
        let scout_before = fs::read(&scout).unwrap();
        f.child("__advisor.jsonl", OTHER_ID, b"");
        f.child("changes.jsonl", OTHER_ID, b"");
        f.child("Archived.jsonl.gz", OTHER_ID, b"");
        fs::create_dir(f.artifacts.join("Reviewer")).unwrap();
        fs::write(f.artifacts.join("Reviewer/Nested.jsonl"), b"NESTED_CANARY").unwrap();
        let result = f.list();
        assert_eq!(
            result
                .agents
                .iter()
                .map(|a| a.agent_id.as_str())
                .collect::<Vec<_>>(),
            ["Reviewer", "Scout"]
        );
        assert_eq!(result.skipped, 0);
        let wire = serde_json::to_string(&result).unwrap();
        assert!(!wire.contains("CANARY"));
        assert!(!wire.contains(&f.request.path));
        assert_eq!(result.agents[0].revision.len(), 64);
        let selected = f.read(&result.agents[0]).unwrap();
        assert_eq!(
            selected.messages,
            [
                DialogueMessage {
                    role: DialogueRole::User,
                    text: "  Проверь\t世界\n".into(),
                    shortened: false
                },
                DialogueMessage {
                    role: DialogueRole::Assistant,
                    text: "  Проверка 😀\n\tточно  \nnext".into(),
                    shortened: false
                },
            ]
        );
        assert!(!serde_json::to_string(&selected).unwrap().contains("CANARY"));
        assert_eq!(fs::read(&f.parent).unwrap(), parent_before);
        assert_eq!(fs::read(&review).unwrap(), review_before);
        assert_eq!(fs::read(&scout).unwrap(), scout_before);
    }

    #[test]
    fn rejects_relative_aliased_foreign_and_imported_task_headers() {
        let f = Fixture::new();
        let values = [
            ("Relative", json!("parent.jsonl")),
            ("OpaqueId", json!(PARENT_ID)),
            ("Traversal", json!(f.temp.path().join("../wrong.jsonl"))),
            ("Other", json!(f.temp.path().join("other.jsonl"))),
        ];
        for (name, parent) in values {
            let mut header = f.child_header(CHILD_ID);
            header["parentSession"] = parent;
            fs::write(f.artifacts.join(format!("{name}.jsonl")), line(header)).unwrap();
        }
        let mut header = f.child_header(CHILD_ID);
        header["forkTrigger"] = json!("fork");
        fs::write(f.artifacts.join("Fork.jsonl"), line(header)).unwrap();
        let mut header = f.child_header(CHILD_ID);
        header["importSource"] = json!(null);
        fs::write(f.artifacts.join("Imported.jsonl"), line(header)).unwrap();
        fs::write(f.artifacts.join("Corrupt.jsonl"), b"{").unwrap();
        for (name, field, value) in [
            ("Legacy", "version", json!(2)),
            ("SameID", "id", json!(PARENT_ID)),
            ("Branch", "branchOf", json!(PARENT_ID)),
            ("Forked", "forkedAt", json!("message-id")),
            ("Continued", "continuationOf", json!(null)),
            ("Browser", "origin", json!("chrome")),
            ("Inherited", "inheritedThroughEntryId", json!("message-id")),
            ("Baseline", "forkBaseline", json!({})),
        ] {
            let mut header = f.child_header(CHILD_ID);
            header[field] = value;
            fs::write(f.artifacts.join(format!("{name}.jsonl")), line(header)).unwrap();
        }
        let listed = f.list();
        assert!(listed.agents.is_empty());
        assert_eq!(listed.skipped, 15);
        let mut parent = json!({"type":"session","version":3,"id":PARENT_ID,"timestamp":CREATED,"cwd":f.request.cwd});
        parent["importSource"] = json!({"type":"omp"});
        fs::write(&f.parent, line(parent)).unwrap();
        assert!(list(f.temp.path(), &f.request, |_| true).is_err());
    }

    #[test]
    fn missing_artifacts_is_distinct_from_missing_parent() {
        let f = Fixture::new();
        fs::remove_dir(&f.artifacts).unwrap();
        assert!(f.list().artifacts_absent);
        fs::remove_file(&f.parent).unwrap();
        assert!(list(f.temp.path(), &f.request, |_| true).is_err());
    }

    #[test]
    fn append_or_same_header_file_replacement_rejects_stale_child_and_parent() {
        let f = Fixture::new();
        let child = f.child("Reviewer.jsonl", CHILD_ID, b"");
        let listed = f.list();
        use std::io::Write;
        fs::OpenOptions::new()
            .append(true)
            .open(&child)
            .unwrap()
            .write_all(&line(
                json!({"type":"message","message":{"role":"assistant","content":"new response"}}),
            ))
            .unwrap();
        assert!(f.read(&listed.agents[0]).is_err());
        let listed = f.list();
        assert_eq!(
            f.read(&listed.agents[0]).unwrap().messages[0].text,
            "new response"
        );
        let replace = |path: &Path| {
            let other = path.with_extension("replacement");
            fs::write(&other, fs::read(path).unwrap()).unwrap();
            fs::File::options()
                .write(true)
                .open(&other)
                .unwrap()
                .set_modified(fs::metadata(path).unwrap().modified().unwrap())
                .unwrap();
            fs::remove_file(path).unwrap();
            fs::rename(&other, path).unwrap();
        };
        replace(&child);
        assert!(f.read(&listed.agents[0]).is_err());
        let listed = f.list();
        replace(&f.parent);
        assert!(f.read(&listed.agents[0]).is_err());
        for id in [
            "../Reviewer",
            "changes",
            "__advisor",
            "Nested/Reviewer",
            "CON",
            "a:stream",
        ] {
            assert!(read(
                f.temp.path(),
                &f.request,
                id,
                CHILD_ID,
                &listed.agents[0].revision,
                |_| true
            )
            .is_err());
        }
    }

    #[test]
    fn same_length_same_inode_rewrite_with_restored_mtime_invalidates_both_snapshots() {
        let f = Fixture::new();
        let child = f.child(
            "Reviewer.jsonl",
            CHILD_ID,
            &line(json!({"type":"message","message":{"role":"assistant","content":"sentinel-A"}})),
        );
        let rewrite = |path: &Path| {
            let before = fs::metadata(path).unwrap();
            let old = fs::read_to_string(path).unwrap();
            let new = old.replace("sentinel-A", "sentinel-B");
            assert_ne!(old, new);
            assert_eq!(old.len(), new.len());
            // Make the change observable even on filesystems with coarse timestamps.
            std::thread::sleep(std::time::Duration::from_millis(25));
            fs::write(path, new).unwrap();
            fs::File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(before.modified().unwrap())
                .unwrap();
            let after = fs::metadata(path).unwrap();
            assert_eq!(before.len(), after.len());
            assert_eq!(before.modified().unwrap(), after.modified().unwrap());
            let file = File::open(path).unwrap();
            assert_eq!(
                saved_work_file_stamp(&file, &before),
                saved_work_file_stamp(&file, &after)
            );
        };
        let listed = f.list();
        rewrite(&child);
        assert!(f.read(&listed.agents[0]).is_err());
        let mut bytes = fs::read(&f.parent).unwrap();
        bytes.extend(line(
            json!({"type":"message","message":{"role":"assistant","content":"sentinel-A"}}),
        ));
        fs::write(&f.parent, bytes).unwrap();
        let listed = f.list();
        assert_eq!(
            f.read(&listed.agents[0]).unwrap().messages[0].text,
            "sentinel-B"
        );
        rewrite(&f.parent);
        assert!(f.read(&listed.agents[0]).is_err());
    }

    #[test]
    fn visible_worktree_is_allowed_but_hidden_child_is_never_returned_or_read() {
        let f = Fixture::new();
        let worktree = f.temp.path().join("worktree-secret-cwd");
        let worktree_text = worktree.to_str().unwrap();
        let mut header = f.child_header(CHILD_ID);
        header["cwd"] = json!(worktree);
        let mut bytes = line(header);
        bytes.extend(line(
            json!({"type":"message","message":{"role":"assistant","content":"WORKTREE_TEXT"}}),
        ));
        fs::write(f.artifacts.join("Worktree.jsonl"), bytes).unwrap();
        f.child("Original.jsonl", OTHER_ID, b"");
        let allowed = f.list();
        assert_eq!(
            allowed.child_workspaces().collect::<Vec<_>>(),
            [f.request.cwd.as_str(), worktree_text]
        );
        let selected = &allowed.agents[1];
        let detail = f.read(selected).unwrap();
        assert_eq!(detail.child_workspace(), worktree_text);
        assert_eq!(detail.messages[0].text, "WORKTREE_TEXT");
        assert!(!serde_json::to_string(&allowed)
            .unwrap()
            .contains("worktree-secret-cwd"));
        assert!(!serde_json::to_string(&detail)
            .unwrap()
            .contains("worktree-secret-cwd"));
        let visible = |cwd: &str| cwd != worktree_text;
        let hidden = list(f.temp.path(), &f.request, visible).unwrap();
        assert_eq!(hidden.agents.len(), 1);
        assert_eq!(hidden.agents[0].agent_id, "Original");
        assert_eq!(hidden.skipped, 1);
        assert!(read(
            f.temp.path(),
            &f.request,
            &selected.agent_id,
            &selected.session_id,
            &selected.revision,
            visible
        )
        .is_err());
    }

    #[cfg(windows)]
    #[test]
    fn refuses_case_alias_for_saved_parent_without_relaxing_native_file_identity() {
        let f = Fixture::new();
        f.child("Reviewer.jsonl", CHILD_ID, b"");
        let actual_name = f.temp.path().file_name().unwrap().to_str().unwrap();
        let alias_root = f
            .temp
            .path()
            .with_file_name(actual_name.to_ascii_uppercase());
        assert_ne!(alias_root.as_os_str(), f.temp.path().as_os_str());
        let alias_request = SavedArtifactSessionRequest {
            path: alias_root
                .join(f.parent.file_name().unwrap())
                .to_str()
                .unwrap()
                .to_owned(),
            id: f.request.id.clone(),
            cwd: f.request.cwd.clone(),
            created_at: f.request.created_at.clone(),
        };
        assert!(list(&alias_root, &alias_request, |_| true).is_err());
        assert_eq!(f.list().agents.len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_links_non_regular_files_and_replaced_open_child() {
        let f = Fixture::new();
        let reviewer = f.child("Reviewer.jsonl", CHILD_ID, b"");
        std::os::unix::fs::symlink(&reviewer, f.artifacts.join("Symlink.jsonl")).unwrap();
        // Hard links are rejected for both names by Directory::open_regular_bounded.
        fs::hard_link(&reviewer, f.artifacts.join("Hardlink.jsonl")).unwrap();
        fs::create_dir(f.artifacts.join("Folder.jsonl")).unwrap();
        assert!(f.list().agents.is_empty());
        fs::remove_file(f.artifacts.join("Hardlink.jsonl")).unwrap();
        let listed = f.list();
        assert_eq!(listed.agents.len(), 1);
        let dir = Directory::project(&f.artifacts).unwrap();
        let opened = dir
            .open_regular_bounded("Reviewer.jsonl", u64::MAX)
            .unwrap();
        let stamp = snapshot_stamp(&opened).unwrap();
        let replacement = f.artifacts.join("Replacement.tmp");
        fs::write(&replacement, fs::read(&reviewer).unwrap()).unwrap();
        fs::rename(&replacement, &reviewer).unwrap();
        assert!(same_open_child(&dir, "Reviewer.jsonl", &opened, &stamp).is_err());
    }

    #[test]
    fn list_bounds_candidate_reads_and_reports_omissions() {
        let f = Fixture::new();
        for index in 0..MAX_CHECKED_HEADERS + 2 {
            f.child(&format!("Agent{index:02}.jsonl"), CHILD_ID, b"");
        }
        let listed = f.list();
        assert_eq!(listed.agents.len(), MAX_VISIBLE_AGENTS);
        assert_eq!(listed.unchecked, 2);
        assert_eq!(listed.omitted, MAX_CHECKED_HEADERS - MAX_VISIBLE_AGENTS);
        for index in 0..MAX_DIRECTORY_ENTRIES {
            fs::write(f.artifacts.join(format!("not-child-{index}.txt")), b"").unwrap();
        }
        assert!(f.list().directory_limited);
    }

    #[test]
    fn bounded_tail_keeps_complete_text_and_labels_partial_records() {
        let f = Fixture::new();
        let mut bytes = line(
            json!({"type":"message","message":{"role":"toolResult","content":"x".repeat(MAX_TAIL_BYTES + 100)}}),
        );
        bytes.extend(line(
            json!({"type":"message","message":{"role":"assistant","content":"  LAST 世界\t\n"}}),
        ));
        bytes.extend(b"{\"type\":\"message\"");
        f.child("Reviewer.jsonl", CHILD_ID, &bytes);
        let selected = f.read(&f.list().agents[0]).unwrap();
        assert!(selected.earlier_bytes_omitted);
        assert!(selected.incomplete_last_record);
        assert_eq!(selected.messages.len(), 1);
        assert_eq!(selected.messages[0].text, "  LAST 世界\t\n");
    }

    #[test]
    fn dialogue_bounds_unicode_message_count_and_raw_canaries() {
        let mut data = Vec::new();
        for index in 0..MAX_MESSAGES + 2 {
            data.extend(line(json!({"type":"message","message":{"role":"assistant","content":format!("Message {index}")}})));
        }
        data.extend(line(json!({"type":"message","message":{"role":"assistant","content":format!("{}я", "a".repeat(MAX_MESSAGE_BYTES - 1))}})));
        data.extend(line(json!({"type":"message","message":{"role":"toolResult","content":"x".repeat(MAX_ROW_BYTES)}})));
        data.extend(b"bad json\n");
        let result = parse_dialogue(&data, false, true);
        assert_eq!(result.messages.len(), MAX_MESSAGES);
        assert_eq!(result.omitted_messages, 3);
        assert!(result.messages.last().unwrap().shortened);
        assert_eq!(
            result.messages.last().unwrap().text.len(),
            MAX_MESSAGE_BYTES - 1
        );
        assert_eq!(result.skipped_long_records, 1);
        assert_eq!(result.unreadable_records, 1);
    }
}
