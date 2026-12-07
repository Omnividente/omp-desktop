use super::{safe_segment, unavailable, Entry};
use std::{
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io,
    mem::MaybeUninit,
    os::windows::{
        ffi::OsStringExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Path, PathBuf, Prefix},
    sync::Arc,
};
use windows_sys::Win32::Storage::FileSystem::{
    GetFileInformationByHandle, GetFinalPathNameByHandleW, BY_HANDLE_FILE_INFORMATION,
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, VOLUME_NAME_GUID,
};

fn final_path(handle: &File) -> io::Result<PathBuf> {
    let mut buffer = vec![0_u16; 32768];
    // SAFETY: the File owns a valid handle and the buffer is valid for this length.
    let length = unsafe {
        GetFinalPathNameByHandleW(
            handle.as_raw_handle(),
            buffer.as_mut_ptr(),
            buffer.len() as u32,
            VOLUME_NAME_GUID,
        )
    } as usize;
    if length == 0 || length >= buffer.len() {
        return Err(unavailable());
    }
    Ok(PathBuf::from(OsString::from_wide(&buffer[..length])))
}

fn exact_child(parent: &Path, expected_name: &std::ffi::OsStr, actual: &Path) -> bool {
    actual.parent() == Some(parent) && actual.file_name() == Some(expected_name)
}

struct DirectoryNode {
    path: PathBuf,
    // Pin every ancestor using share-read only until enumeration/reading ends.
    // Other opens cannot rename the pinned directory or turn it into a reparse point.
    _handle: File,
    _parent: Option<Arc<DirectoryNode>>,
}

pub(crate) struct Directory(Arc<DirectoryNode>);

impl Directory {
    fn open_dir(path: PathBuf, parent: Option<Arc<DirectoryNode>>) -> io::Result<Self> {
        let handle = OpenOptions::new()
            .read(true)
            .access_mode(FILE_READ_ATTRIBUTES | FILE_LIST_DIRECTORY)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&path)?;
        let metadata = handle.metadata()?;
        if !metadata.is_dir() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(unavailable());
        }
        let actual = final_path(&handle)?;
        // Use the stable volume GUID instead of a drive letter that can be remapped.
        // A child must actually belong to its still-open normalized parent.
        if let Some(parent) = &parent {
            let name = path.file_name().ok_or_else(unavailable)?;
            if !exact_child(&parent.path, name, &actual) {
                return Err(unavailable());
            }
        } else if actual.components().count() != 2
            || !actual.to_string_lossy().starts_with(r"\\?\Volume{")
        {
            return Err(unavailable());
        }
        Ok(Self(Arc::new(DirectoryNode {
            path: actual,
            _handle: handle,
            _parent: parent,
        })))
    }

    pub(crate) fn project(path: &Path) -> io::Result<Self> {
        let mut segments = path.components();
        let Some(Component::Prefix(prefix)) = segments.next() else {
            return Err(unavailable());
        };
        // This is restricted to regular drive roots; no device/UNC path assumptions.
        let (Prefix::Disk(drive) | Prefix::VerbatimDisk(drive)) = prefix.kind() else {
            return Err(unavailable());
        };
        if segments.next() != Some(Component::RootDir) {
            return Err(unavailable());
        }
        let mut dir = Self::open_dir(PathBuf::from(format!(r"\\?\{}:\", char::from(drive))), None)?;
        for segment in segments {
            let Component::Normal(segment) = segment else {
                return Err(unavailable());
            };
            let name = segment
                .to_str()
                .filter(|name| safe_segment(name))
                .ok_or_else(unavailable)?;
            dir = dir.subdir(name)?;
        }
        Ok(dir)
    }

    pub(crate) fn same_directory(&self, other: &Self) -> io::Result<bool> {
        // Both pathnames are volume GUID paths kept in place by the live handles.
        Ok(self.0.path == other.0.path)
    }

    pub(crate) fn subdir(&self, name: &str) -> io::Result<Self> {
        Self::open_dir(self.0.path.join(name), Some(Arc::clone(&self.0)))
    }

    pub(crate) fn names(&self) -> io::Result<impl Iterator<Item = io::Result<Option<String>>>> {
        // Preserve the pins even if this iterator outlives the Directory value.
        let pins = Arc::clone(&self.0);
        Ok(fs::read_dir(&self.0.path)?.map(move |item| {
            let _keep_alive = &pins;
            Ok(item?.file_name().into_string().ok())
        }))
    }

    pub(super) fn entry(&self, name: &str) -> io::Result<Entry> {
        let metadata = fs::symlink_metadata(self.0.path.join(name))?;
        Ok(
            if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                Entry::Ignored
            } else if metadata.is_dir() {
                Entry::Directory
            } else if metadata.is_file() {
                Entry::Template
            } else {
                Entry::Ignored
            },
        )
    }

    pub(crate) fn open_regular(&self, name: &str) -> io::Result<File> {
        self.open_regular_bounded(name, u64::MAX)
    }

    pub(crate) fn open_regular_bounded(&self, name: &str, max_bytes: u64) -> io::Result<File> {
        if !safe_segment(name) {
            return Err(unavailable());
        }
        // The entire ancestor chain is pinned and each step refused redirection.
        // Open the file itself without resolution and check the same handle we read.
        let file = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(self.0.path.join(name))?;
        let metadata = file.metadata()?;
        if !metadata.is_file()
            || metadata.len() > max_bytes
            || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        {
            return Err(unavailable());
        }
        if !exact_child(
            &self.0.path,
            std::ffi::OsStr::new(name),
            &final_path(&file)?,
        ) {
            return Err(unavailable());
        }
        let mut info = MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
        // SAFETY: the File owns a valid handle and Win32 initializes info on success.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: checked success above.
        if unsafe { info.assume_init() }.nNumberOfLinks != 1 {
            return Err(unavailable());
        }
        Ok(file)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project_prompts::tests::Fixture;

    #[test]
    fn checks_actual_long_name_not_only_parent() {
        let parent = Path::new(r"D:\fixture");
        assert!(exact_child(
            parent,
            std::ffi::OsStr::new("safe.md"),
            &parent.join("safe.md")
        ));
        assert!(!exact_child(
            parent,
            std::ffi::OsStr::new("ALIAS~1.md"),
            &parent.join("unsafe name.txt")
        ));
        assert!(!exact_child(
            parent,
            std::ffi::OsStr::new("note.md"),
            &parent.join("Note.md")
        ));
    }

    #[test]
    fn keeps_ancestor_pinned_until_preview_scope_ends() {
        let project = Fixture::new();
        let prompts = project.prompts();
        let dir = Directory::project(&project.0)
            .unwrap()
            .subdir(".omp")
            .unwrap()
            .subdir("prompts")
            .unwrap();
        let move_to = project.0.join("moved");
        assert!(fs::rename(project.0.join(".omp"), &move_to).is_err());
        assert!(fs::rename(&prompts, &move_to).is_err());
        drop(dir);
        fs::rename(project.0.join(".omp"), move_to).unwrap();
    }
}
