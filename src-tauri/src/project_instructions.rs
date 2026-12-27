use serde::Serialize;
use std::fs::File;
use std::io::{self, Read};
use std::path::Path;

const MAX_BYTES: usize = 64 * 1024;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "status", content = "text", rename_all = "snake_case")]
enum Preview {
    Ready(String),
    Missing,
    Unavailable,
    TooLarge,
    NotUtf8,
}

#[derive(Serialize)]
pub(crate) struct ProjectInstructionFile {
    name: &'static str,
    preview: Preview,
}

pub(crate) fn read_project_instructions(root: &Path) -> io::Result<Vec<ProjectInstructionFile>> {
    let directory = Directory::open_root(root)?;
    let dot_omp = directory.open_dir(".omp");
    let captured = [
        ("AGENTS.md", "AGENTS.md", Ok(&directory)),
        ("CLAUDE.md", "CLAUDE.md", Ok(&directory)),
        (".omp/AGENTS.md", "AGENTS.md", dot_omp.as_ref()),
        (".omp/RULES.md", "RULES.md", dot_omp.as_ref()),
    ]
    .map(|(name, basename, dir)| {
        let captured = dir
            .map_err(|error| io::Error::from(error.kind()))
            .and_then(|dir| dir.open_file(basename).map(|file| (dir, file)));
        let (held, preview) = match captured {
            Ok((dir, file)) => {
                let (preview, stamp) = preview(&file);
                (stamp.map(|stamp| (dir, file, stamp)), preview)
            }
            Err(error) => (None, preview_error(error)),
        };
        (name, basename, held, preview)
    });

    let current_root = Directory::open_root(root)?;
    if !same_file(directory.handle(), current_root.handle()) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let dot_still_current = dot_omp.as_ref().is_ok_and(|held| {
        current_root
            .open_dir(".omp")
            .is_ok_and(|current| same_file(held.handle(), current.handle()))
    });
    let result = captured
        .into_iter()
        .map(|(name, basename, held, preview)| {
            let preview = match held {
                Some((dir, file, stamp))
                    if (name.starts_with(".omp/") && !dot_still_current)
                        || !dir.open_file(basename).is_ok_and(|current| {
                            same_file(&file, &current)
                                && regular_metadata(&current).and_then(stamp_for) == Some(stamp)
                        }) =>
                {
                    Preview::Unavailable
                }
                _ => preview,
            };
            ProjectInstructionFile { name, preview }
        })
        .collect();
    if !Directory::open_root(root)
        .is_ok_and(|current| same_file(directory.handle(), current.handle()))
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(result)
}

/// Literal, project-local declarations only. Do not resolve model IDs, suffixes,
/// provider defaults, other scopes, or send unrelated YAML to the WebView.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(tag = "state", content = "value", rename_all = "camelCase")]
enum DeclaredField {
    #[default]
    Unset,
    Literal(String),
    Unsupported,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectLaunchDeclaration {
    model_selector: DeclaredField,
    default_thinking_level: DeclaredField,
}

fn declared_field(value: Option<&serde_json::Value>, accepts: fn(&str) -> bool) -> DeclaredField {
    match value {
        None | Some(serde_json::Value::Null) => DeclaredField::Unset,
        Some(serde_json::Value::String(value)) if accepts(value) => {
            DeclaredField::Literal(value.clone())
        }
        _ => DeclaredField::Unsupported,
    }
}

fn previewable_level(value: &str) -> bool {
    matches!(
        value,
        "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "persistent" | "auto"
    )
}

// Validate display spelling only. Never resolve a role or split a provider's model ID.
fn previewable_selector(value: &str) -> bool {
    if value.is_empty() || value.len() > 256 || value.bytes().any(|b| b.is_ascii_control()) {
        return false;
    }
    let segment = |s: &str, colon: bool| {
        s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b) || (colon && b == b':'))
    };
    value.split(',').all(|member| {
        let member = member.trim_matches(' ');
        if member == "*" {
            return true;
        }
        if let Some(role) = member.strip_prefix('@') {
            return match role.split_once(':') {
                Some((name, level)) => segment(name, false) && previewable_level(level),
                None => segment(role, false),
            };
        }
        member.split_once('/').is_some_and(|(provider, id)| {
            segment(provider, false) && id.split('/').all(|part| segment(part, true))
        })
    })
}

fn invalid_declaration() -> io::Error {
    io::ErrorKind::InvalidData.into()
}

fn parse_launch_declaration(text: &str) -> io::Result<ProjectLaunchDeclaration> {
    use serde_json::Value;
    let options = serde_saphyr::options! {
        budget: serde_saphyr::budget! { max_anchors: 0, max_aliases: 0, max_depth: 64 },
        merge_keys: serde_saphyr::options::MergeKeyPolicy::Error,
        reject_unsupported_tags: true,
        strict_indentation: true,
    };
    // A genuinely empty YAML stream deserializes as an empty map. A non-map
    // document (including explicit null) is not a project configuration.
    let fields: std::collections::BTreeMap<String, Value> =
        serde_saphyr::from_str_with_options(text, options).map_err(|_| invalid_declaration())?;
    let model_selector = match fields.get("modelRoles") {
        None | Some(Value::Null) => DeclaredField::Unset,
        Some(Value::Object(roles)) => declared_field(roles.get("default"), previewable_selector),
        _ => DeclaredField::Unsupported,
    };
    let default_thinking_level =
        declared_field(fields.get("defaultThinkingLevel"), previewable_level);
    Ok(ProjectLaunchDeclaration {
        model_selector,
        default_thinking_level,
    })
}

pub(crate) fn read_project_launch_declaration(
    root: &Path,
) -> io::Result<Option<ProjectLaunchDeclaration>> {
    let directory = Directory::open_root(root)?;
    let capture = || -> io::Result<_> {
        let dot = directory.open_dir(".omp")?;
        let file = dot.open_file("config.yml")?;
        Ok((dot, file))
    };
    let (dot, file) = match capture() {
        Ok(pair) => pair,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let (Preview::Ready(text), Some(stamp)) = preview(&file) else {
        return Err(invalid_declaration());
    };
    let declaration = parse_launch_declaration(&text)?;
    let current_root = Directory::open_root(root)?;
    let current_dot = current_root.open_dir(".omp")?;
    let current_file = current_dot.open_file("config.yml")?;
    if !same_file(directory.handle(), current_root.handle())
        || !same_file(dot.handle(), current_dot.handle())
        || !same_file(&file, &current_file)
        || regular_metadata(&current_file).and_then(stamp_for) != Some(stamp)
    {
        return Err(invalid_declaration());
    }
    Ok(Some(declaration))
}

fn preview_error(error: io::Error) -> Preview {
    if error.kind() == io::ErrorKind::NotFound {
        Preview::Missing
    } else {
        Preview::Unavailable
    }
}

fn regular_metadata(file: &File) -> Option<std::fs::Metadata> {
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.nlink() != 1 {
            return None;
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || !windows_information(file).is_some_and(|info| info.nNumberOfLinks == 1)
        {
            return None;
        }
    }
    Some(meta)
}

type Stamp = (u64, std::time::SystemTime);
fn stamp_for(meta: std::fs::Metadata) -> Option<Stamp> {
    Some((meta.len(), meta.modified().ok()?))
}

fn preview(file: &File) -> (Preview, Option<Stamp>) {
    let Some(stamp) = regular_metadata(file).and_then(stamp_for) else {
        return (Preview::Unavailable, None);
    };
    if stamp.0 > MAX_BYTES as u64 {
        return (Preview::TooLarge, None);
    }
    let mut bytes = Vec::new();
    if file
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return (Preview::Unavailable, None);
    }
    if bytes.len() > MAX_BYTES {
        return (Preview::TooLarge, None);
    }
    if bytes.len() as u64 != stamp.0 || regular_metadata(file).and_then(stamp_for) != Some(stamp) {
        return (Preview::Unavailable, None);
    }
    match String::from_utf8(bytes) {
        Ok(text) => (Preview::Ready(text), Some(stamp)),
        Err(_) => (Preview::NotUtf8, None),
    }
}

#[cfg(unix)]
fn same_file(held: &File, current: &File) -> bool {
    use std::os::unix::fs::MetadataExt;
    held.metadata()
        .ok()
        .zip(current.metadata().ok())
        .is_some_and(|(a, b)| a.dev() == b.dev() && a.ino() == b.ino())
}

#[cfg(windows)]
fn same_file(held: &File, current: &File) -> bool {
    windows_information(held)
        .zip(windows_information(current))
        .is_some_and(|(a, b)| {
            a.dwVolumeSerialNumber == b.dwVolumeSerialNumber
                && a.nFileIndexHigh == b.nFileIndexHigh
                && a.nFileIndexLow == b.nFileIndexLow
        })
}

#[cfg(unix)]
struct Directory {
    file: File,
}

#[cfg(windows)]
struct Directory(std::sync::Arc<WindowsDirectory>);

#[cfg(windows)]
struct WindowsDirectory {
    file: File,
    path: std::path::PathBuf,
    _parent: Option<std::sync::Arc<Self>>,
}

#[cfg(unix)]
impl Directory {
    fn handle(&self) -> &File {
        &self.file
    }

    fn open_root(path: &Path) -> io::Result<Self> {
        use std::os::unix::fs::OpenOptionsExt;
        let mut current = Self {
            file: std::fs::OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
                .open("/")?,
        };
        use std::path::Component;
        if !path.is_absolute() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        for part in path.components() {
            match part {
                Component::RootDir => {}
                Component::Normal(name) => {
                    current = Self {
                        file: current.open_at(name, libc::O_DIRECTORY)?,
                    };
                }
                _ => return Err(io::ErrorKind::InvalidInput.into()),
            }
        }
        Ok(current)
    }

    fn open_at(&self, name: &std::ffi::OsStr, flags: i32) -> io::Result<File> {
        use std::ffi::CString;
        use std::os::fd::{AsRawFd, FromRawFd};
        use std::os::unix::ffi::OsStrExt;
        let name = CString::new(name.as_bytes()).map_err(|_| io::ErrorKind::InvalidInput)?;
        // One fixed basename relative to an already open directory; never follow a link.
        let fd = unsafe {
            libc::openat(
                self.file.as_raw_fd(),
                name.as_ptr(),
                libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC | flags,
            )
        };
        if fd >= 0 {
            // openat returned a new descriptor owned by this read.
            Ok(unsafe { File::from_raw_fd(fd) })
        } else {
            Err(io::Error::last_os_error())
        }
    }

    fn open_dir(&self, name: &str) -> io::Result<Self> {
        use std::os::unix::fs::MetadataExt;
        let child = self.open_at(name.as_ref(), libc::O_DIRECTORY)?;
        if child.metadata()?.dev() != self.file.metadata()?.dev() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(Self { file: child })
    }

    fn open_file(&self, name: &str) -> io::Result<File> {
        use std::os::unix::fs::MetadataExt;
        #[cfg(target_os = "linux")]
        let file = {
            use std::os::fd::AsRawFd;
            // Inspect and pin the leaf without asking for read access to a special node.
            let descriptor = self.open_at(name.as_ref(), libc::O_PATH)?;
            if regular_metadata(&descriptor).is_none() {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            // This resolves the descriptor we own, never the project-supplied path again.
            let opened = File::open(format!("/proc/self/fd/{}", descriptor.as_raw_fd()))?;
            if !same_file(&descriptor, &opened) {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            opened
        };
        #[cfg(not(target_os = "linux"))]
        let file = self.open_at(name.as_ref(), 0)?;
        if file.metadata()?.dev() != self.file.metadata()?.dev() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(file)
    }
}

#[cfg(windows)]
impl Directory {
    fn handle(&self) -> &File {
        &self.0.file
    }

    fn open_root(path: &Path) -> io::Result<Self> {
        use std::path::{Component, Prefix};
        let mut segments = path.components();
        let Some(Component::Prefix(prefix)) = segments.next() else {
            return Err(io::ErrorKind::InvalidInput.into());
        };
        let (Prefix::Disk(drive) | Prefix::VerbatimDisk(drive)) = prefix.kind() else {
            return Err(io::ErrorKind::PermissionDenied.into());
        };
        if segments.next() != Some(Component::RootDir) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut dir = Self::open_node(format!(r"\\?\{}:\", char::from(drive)).into(), None)?;
        for part in segments {
            let Component::Normal(name) = part else {
                return Err(io::ErrorKind::InvalidInput.into());
            };
            dir = Self::open_node(dir.0.path.join(name), Some(dir.0))?;
        }
        Ok(dir)
    }

    fn open_node(
        path: std::path::PathBuf,
        parent: Option<std::sync::Arc<WindowsDirectory>>,
    ) -> io::Result<Self> {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
            FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES, FILE_SHARE_READ,
        };
        let file = std::fs::OpenOptions::new()
            .read(true)
            .access_mode(FILE_READ_ATTRIBUTES | FILE_LIST_DIRECTORY)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&path)?;
        let metadata = file.metadata()?;
        if !metadata.is_dir() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let actual = final_windows_path(&file)?;
        let in_scope = match &parent {
            Some(parent) => {
                actual.parent() == Some(&parent.path) && actual.file_name() == path.file_name()
            }
            None => {
                actual.components().count() == 2
                    && actual.to_string_lossy().starts_with(r"\\?\Volume{")
            }
        };
        if !in_scope {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(Self(std::sync::Arc::new(WindowsDirectory {
            file,
            path: actual,
            _parent: parent,
        })))
    }

    fn open_dir(&self, name: &str) -> io::Result<Self> {
        Self::open_node(self.0.path.join(name), Some(std::sync::Arc::clone(&self.0)))
    }

    fn open_file(&self, name: &str) -> io::Result<File> {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        };
        let file = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(self.0.path.join(name))?;
        let actual = final_windows_path(&file)?;
        if actual.parent() != Some(&self.0.path)
            || actual.file_name() != Some(std::ffi::OsStr::new(name))
        {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(file)
    }
}

#[cfg(windows)]
fn windows_information(
    file: &File,
) -> Option<windows_sys::Win32::Storage::FileSystem::BY_HANDLE_FILE_INFORMATION> {
    use std::mem::MaybeUninit;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::GetFileInformationByHandle;
    let mut information = MaybeUninit::uninit();
    // The OS writes the whole structure on success.
    unsafe {
        (GetFileInformationByHandle(file.as_raw_handle(), information.as_mut_ptr()) != 0)
            .then(|| information.assume_init())
    }
}

#[cfg(windows)]
fn final_windows_path(file: &File) -> io::Result<std::path::PathBuf> {
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;
    let mut path = vec![0u16; 32_768];
    // The buffer is writable for exactly the supplied size; the handle stays open.
    let len = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            path.as_mut_ptr(),
            path.len() as u32,
            windows_sys::Win32::Storage::FileSystem::VOLUME_NAME_GUID,
        )
    } as usize;
    if len == 0 {
        return Err(io::Error::last_os_error());
    }
    if len >= path.len() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(std::ffi::OsString::from_wide(&path[..len]).into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct DirectoryFixture(tempfile::TempDir);
    impl DirectoryFixture {
        fn new() -> Self {
            Self(
                tempfile::Builder::new()
                    .prefix("omp-instructions-")
                    .tempdir()
                    .unwrap(),
            )
        }

        fn path(&self) -> &Path {
            self.0.path()
        }
    }

    #[test]
    fn concurrent_directory_fixtures_own_distinct_paths_and_cleanup() {
        const WORKERS: usize = 8;
        const PER_WORKER: usize = 8;
        let sibling = DirectoryFixture::new();
        let sibling_file = sibling.path().join("owner");
        fs::write(&sibling_file, b"keep sibling").unwrap();

        let allocations = std::thread::scope(|scope| {
            let mut workers = Vec::new();
            let mut starts = Vec::new();
            for worker in 0..WORKERS {
                let (start, ready) = std::sync::mpsc::channel();
                starts.push(start);
                workers.push(scope.spawn(move || {
                    // A spawn unwind drops the senders and releases waiting workers.
                    if ready.recv().is_err() {
                        return Vec::new();
                    }
                    let mut fixtures = Vec::new();
                    for index in 0..PER_WORKER {
                        let fixture = DirectoryFixture::new();
                        let marker = format!("{worker}-{index}");
                        fs::write(fixture.path().join("owner"), marker.as_bytes()).unwrap();
                        fixtures.push((fixture, marker));
                    }
                    fixtures
                }));
            }
            for start in starts {
                start.send(()).unwrap();
            }
            workers
                .into_iter()
                .flat_map(|worker| worker.join().unwrap())
                .collect::<Vec<_>>()
        });

        let mut paths = std::collections::HashSet::new();
        for (fixture, marker) in &allocations {
            assert!(paths.insert(fixture.path().canonicalize().unwrap()));
            assert_eq!(
                fs::read_to_string(fixture.path().join("owner")).unwrap(),
                marker.as_str()
            );
        }
        assert_eq!(paths.len(), WORKERS * PER_WORKER);
        drop(allocations);

        for path in paths {
            assert!(!path.try_exists().unwrap(), "fixture leaked: {path:?}");
        }
        assert_eq!(fs::read(&sibling_file).unwrap(), b"keep sibling");
    }

    #[test]
    fn role_references_and_ordered_selectors_are_text_not_resolved_models() {
        for literal in ["@slow", "*", "p/first,p/second", "@slow, p/router:high"] {
            let text = format!("modelRoles: {{default: '{literal}', slow: unrelated/m}}\ndefaultThinkingLevel: low");
            let got = serde_json::to_value(parse_launch_declaration(&text).unwrap()).unwrap();
            assert_eq!(
                got["modelSelector"],
                serde_json::json!({"state":"literal", "value":literal})
            );
            assert_eq!(
                got["defaultThinkingLevel"],
                serde_json::json!({"state":"literal", "value":"low"})
            );
        }
    }

    #[test]
    fn role_effort_and_explicit_off_are_independent_literals() {
        let fields = parse_launch_declaration(
            "modelRoles: {default: '@slow:xhigh'}\ndefaultThinkingLevel: 'off'",
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(fields).unwrap(),
            serde_json::json!({
                "modelSelector": {"state":"literal","value":"@slow:xhigh"},
                "defaultThinkingLevel": {"state":"literal","value":"off"}
            })
        );
    }

    #[test]
    fn unreadable_selector_never_discards_explicit_level_or_leaks_its_input() {
        let overlong = format!("modelRoles: {{default: 'p/{}'}}", "opaque".repeat(98));
        for fields in [
            "modelRoles: {default: 'https://never-send.example/private'}",
            r#"modelRoles: {default: "p/never\u0007send"}"#,
            "modelRoles: {default: {nested: never-send}}",
            "modelRoles: {default: [p/first, [never-send]]}",
            "modelRoles: {default: 'p/first,,p/second'}",
            "modelRoles: {default: '@slow:never-send'}",
            "modelRoles: {default: '@slow:high:low'}",
            "modelRoles: [never-send]",
            &overlong,
        ] {
            let got = serde_json::to_value(
                parse_launch_declaration(&format!("{fields}\ndefaultThinkingLevel: low")).unwrap(),
            )
            .unwrap();
            assert_eq!(
                got,
                serde_json::json!({
                    "modelSelector": {"state":"unsupported"},
                    "defaultThinkingLevel": {"state":"literal","value":"low"}
                }),
                "{fields}"
            );
        }
    }

    #[test]
    fn unsupported_level_preserves_the_explicit_selector_and_is_not_reported_unset() {
        for level in [
            "ultra",
            "[never-send]",
            "{nested: never-send}",
            r#""low\u0000never-send""#,
        ] {
            let got = serde_json::to_value(
                parse_launch_declaration(&format!(
                    "modelRoles: {{default: p/router:high}}\ndefaultThinkingLevel: {level}"
                ))
                .unwrap(),
            )
            .unwrap();
            assert_eq!(
                got,
                serde_json::json!({
                    "modelSelector": {"state":"literal","value":"p/router:high"},
                    "defaultThinkingLevel": {"state":"unsupported"}
                })
            );
        }
        let got = serde_json::to_value(
            parse_launch_declaration("modelRoles: {default: '@slow'}").unwrap(),
        )
        .unwrap();
        assert_eq!(
            got["defaultThinkingLevel"],
            serde_json::json!({"state":"unset"})
        );
    }

    #[test]
    fn project_declaration_returns_two_independent_literal_fields_only() {
        let root = DirectoryFixture::new();
        let config_dir = root.path().join(".omp");
        fs::create_dir(&config_dir).unwrap();
        let root_path = root.path().canonicalize().unwrap();
        let config = config_dir.join("config.yml");
        // Project's native config does not fall back to .yaml, a parent's config or history.
        fs::write(config_dir.join("config.yaml"), "defaultThinkingLevel: max").unwrap();
        assert_eq!(read_project_launch_declaration(&root_path).unwrap(), None);
        let bytes = b"modelRoles:\n  default: p/router:high\n  fast: other/role\ndefaultThinkingLevel: low\nsecretKey: never-return-this\n";
        fs::write(&config, bytes).unwrap();
        let got = read_project_launch_declaration(&root_path)
            .unwrap()
            .unwrap();
        assert_eq!(
            serde_json::to_value(got).unwrap(),
            serde_json::json!({"modelSelector":{"state":"literal", "value":"p/router:high"},"defaultThinkingLevel":{"state":"literal","value":"low"}})
        );
        assert_eq!(fs::read(&config).unwrap(), bytes);
        fs::create_dir(root_path.join("child")).unwrap();
        assert_eq!(
            read_project_launch_declaration(&root_path.join("child")).unwrap(),
            None
        );
        for (text, selector, level) in [
            (
                "modelRoles: {default: p/model:high}",
                Some("p/model:high"),
                None,
            ),
            ("defaultThinkingLevel: auto", None, Some("auto")),
            ("modelRoles: {default: null}", None, None),
            ("# No project-local declarations\n", None, None),
        ] {
            let got = parse_launch_declaration(text).unwrap();
            let expected = |s: Option<&str>| {
                s.map_or(DeclaredField::Unset, |s| {
                    DeclaredField::Literal(s.to_owned())
                })
            };
            assert_eq!(got.model_selector, expected(selector));
            assert_eq!(got.default_thinking_level, expected(level));
        }
    }

    #[test]
    fn comment_only_config_cannot_hide_a_forbidden_yaml_character() {
        for text in [
            "# test\0x\n",
            "# test\u{7f}x",
            "# test\u{ffff}",
            "k: a\r# bad\u{b}",
        ] {
            assert!(parse_launch_declaration(text).is_err(), "{text:?}");
        }
    }

    #[test]
    fn unicode_whitespace_is_not_yaml_separation_before_a_comment() {
        for text in [
            "\u{c}\n",
            "\u{a0}#marker",
            "\u{2003}#marker",
            "\u{2028}#marker",
        ] {
            assert!(parse_launch_declaration(text).is_err(), "{text:?}");
        }
    }

    #[test]
    fn empty_config_uses_yaml_line_endings_and_comments_not_rust_lines() {
        for text in [
            "",
            " \t \n",
            "\t# Привет\r\n\t# 注释",
            "\u{feff}# BOM\r",
            "# note\u{a0}text\n",
            "# CR\r# again\r",
        ] {
            assert_eq!(
                parse_launch_declaration(text).unwrap(),
                ProjectLaunchDeclaration::default(),
                "{text:?}"
            );
        }
        let got = parse_launch_declaration("# comment\rdefaultThinkingLevel: low\r").unwrap();
        assert_eq!(
            got.default_thinking_level,
            DeclaredField::Literal("low".into())
        );
        for text in ["null", "---\n...", "[]", "# comment\r---\r[", "# c\nx: {"] {
            assert!(parse_launch_declaration(text).is_err(), "{text:?}");
        }
    }

    #[test]
    fn project_declaration_fails_closed_without_returning_raw_errors_or_broken_values() {
        for text in [
            "[]",
            "modelRoles: [",
            "modelRoles: {default: p/a, default: p/b}",
            "source: &one {default: p/hidden}\nmodelRoles: *one",
            "modelRoles: {<<: {default: p/hidden}}",
            "modelRoles: {default: !from p/hidden}",
            "modelRoles: {default: p/first}\n---\nmodelRoles: {default: p/other}",
        ] {
            assert!(parse_launch_declaration(text).is_err(), "{text}");
        }
        let root = DirectoryFixture::new();
        fs::create_dir(root.path().join(".omp")).unwrap();
        let config = root.path().join(".omp/config.yml");
        for content in [vec![b'a'; MAX_BYTES + 1], vec![0xff]] {
            fs::write(&config, content).unwrap();
            assert!(read_project_launch_declaration(&root.path().canonicalize().unwrap()).is_err());
        }
    }

    #[cfg(unix)]
    #[test]
    fn project_declaration_rejects_file_directory_and_registered_root_links() {
        use std::os::unix::fs::symlink;
        let root = DirectoryFixture::new();
        let other = DirectoryFixture::new();
        let root_path = root.path().canonicalize().unwrap();
        let other_path = other.path().canonicalize().unwrap();
        let cfg = root_path.join(".omp");
        fs::create_dir(&cfg).unwrap();
        let source = other_path.join("synthetic.yml");
        fs::write(&source, "modelRoles: {default: other/model}").unwrap();
        let leaf = cfg.join("config.yml");
        symlink(&source, &leaf).unwrap();
        assert!(read_project_launch_declaration(&root_path).is_err());
        fs::remove_file(&leaf).unwrap();
        fs::hard_link(&source, &leaf).unwrap();
        assert!(read_project_launch_declaration(&root_path).is_err());
        symlink(&cfg, other_path.join(".omp")).unwrap();
        assert!(read_project_launch_declaration(&other_path).is_err());
        symlink(&root_path, other_path.join("linked-project")).unwrap();
        assert!(read_project_launch_declaration(&other_path.join("linked-project")).is_err());
    }

    #[test]
    fn only_fixed_local_files_and_bounded_utf8_are_previewed() {
        let root = DirectoryFixture::new();
        fs::create_dir(root.path().join(".omp")).unwrap();
        let instructions = "## Правила\n@outside.md\n<script>plain text</script>";
        fs::write(root.path().join("AGENTS.md"), instructions).unwrap();
        fs::write(
            root.path().join("outside.md"),
            b"must not follow the import",
        )
        .unwrap();
        fs::write(
            root.path().join(".omp/AGENTS.md"),
            vec![b'a'; MAX_BYTES + 1],
        )
        .unwrap();
        fs::write(root.path().join(".omp/RULES.md"), [0xff]).unwrap();
        let files = read_project_instructions(&root.path().canonicalize().unwrap()).unwrap();
        assert_eq!(files[0].name, "AGENTS.md");
        assert_eq!(files[0].preview, Preview::Ready(instructions.to_owned()));
        assert_eq!(files[1].preview, Preview::Missing);
        assert_eq!(files[2].preview, Preview::TooLarge);
        assert_eq!(files[3].preview, Preview::NotUtf8);
    }

    #[test]
    fn refusing_a_linked_file_does_not_hide_the_other_previews() {
        let root = DirectoryFixture::new();
        let outside = DirectoryFixture::new();
        fs::write(outside.path().join("other.md"), b"outside").unwrap();
        fs::hard_link(
            outside.path().join("other.md"),
            root.path().join("AGENTS.md"),
        )
        .unwrap();
        fs::write(root.path().join("CLAUDE.md"), b"inside").unwrap();
        let files = read_project_instructions(&root.path().canonicalize().unwrap()).unwrap();
        assert_eq!(files[0].preview, Preview::Unavailable);
        assert_eq!(files[1].preview, Preview::Ready("inside".to_owned()));
    }

    #[cfg(unix)]
    #[test]
    fn links_at_either_component_and_non_regular_targets_are_refused() {
        use std::os::unix::fs::symlink;
        let root = DirectoryFixture::new();
        let outside = DirectoryFixture::new();
        fs::write(outside.path().join("AGENTS.md"), b"outside").unwrap();
        symlink(
            outside.path().join("AGENTS.md"),
            root.path().join("AGENTS.md"),
        )
        .unwrap();
        symlink(outside.path(), root.path().join(".omp")).unwrap();
        fs::create_dir(root.path().join("CLAUDE.md")).unwrap();
        let files = read_project_instructions(&root.path().canonicalize().unwrap()).unwrap();
        for file in files {
            assert_eq!(file.preview, Preview::Unavailable);
        }
    }
}
