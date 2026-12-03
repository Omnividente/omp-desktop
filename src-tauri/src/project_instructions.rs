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

    struct DirectoryFixture(std::path::PathBuf);
    impl DirectoryFixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "omp-instructions-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for DirectoryFixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn only_fixed_local_files_and_bounded_utf8_are_previewed() {
        let root = DirectoryFixture::new();
        fs::create_dir(root.0.join(".omp")).unwrap();
        let instructions = "## Правила\n@outside.md\n<script>plain text</script>";
        fs::write(root.0.join("AGENTS.md"), instructions).unwrap();
        fs::write(root.0.join("outside.md"), b"must not follow the import").unwrap();
        fs::write(root.0.join(".omp/AGENTS.md"), vec![b'a'; MAX_BYTES + 1]).unwrap();
        fs::write(root.0.join(".omp/RULES.md"), [0xff]).unwrap();
        let files = read_project_instructions(&root.0.canonicalize().unwrap()).unwrap();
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
        fs::write(outside.0.join("other.md"), b"outside").unwrap();
        fs::hard_link(outside.0.join("other.md"), root.0.join("AGENTS.md")).unwrap();
        fs::write(root.0.join("CLAUDE.md"), b"inside").unwrap();
        let files = read_project_instructions(&root.0.canonicalize().unwrap()).unwrap();
        assert_eq!(files[0].preview, Preview::Unavailable);
        assert_eq!(files[1].preview, Preview::Ready("inside".to_owned()));
    }

    #[cfg(unix)]
    #[test]
    fn links_at_either_component_and_non_regular_targets_are_refused() {
        use std::os::unix::fs::symlink;
        let root = DirectoryFixture::new();
        let outside = DirectoryFixture::new();
        fs::write(outside.0.join("AGENTS.md"), b"outside").unwrap();
        symlink(outside.0.join("AGENTS.md"), root.0.join("AGENTS.md")).unwrap();
        symlink(&outside.0, root.0.join(".omp")).unwrap();
        fs::create_dir(root.0.join("CLAUDE.md")).unwrap();
        let files = read_project_instructions(&root.0.canonicalize().unwrap()).unwrap();
        for file in files {
            assert_eq!(file.preview, Preview::Unavailable);
        }
    }
}
