// This editor changes existing bytes, not access to the file or its directory.
// Refuse cases where an atomic replacement cannot preserve known access controls.
use std::{
    fs::{File, Permissions},
    io,
    path::Path,
};

pub(crate) fn require_supported() -> Result<(), String> {
    if cfg!(target_os = "linux") {
        Ok(())
    } else {
        Err("Изменение окна контекста из Desktop пока доступно только в Linux.".to_owned())
    }
}

fn unsupported() -> io::Error {
    io::Error::new(
        io::ErrorKind::Unsupported,
        "cannot safely preserve the existing model file's access controls",
    )
}

#[cfg(target_os = "linux")]
pub(crate) fn preserve(source: &Path, temporary: &File) -> io::Result<Permissions> {
    use std::os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt},
    };
    let original = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(source)?;
    let before = original.metadata()?;
    let replacement = temporary.metadata()?;
    if !before.is_file()
        || before.nlink() != 1
        || before.uid() != replacement.uid()
        || before.gid() != replacement.gid()
        || before.mode() & 0o7000 != 0
        || before.permissions().readonly()
    {
        return Err(unsupported());
    }
    // Mode bits cannot carry a POSIX ACL (or other per-file extended
    // attributes). Refuse rather than broaden access or drop unknown metadata.
    let count_xattrs = |file: &File| -> io::Result<isize> {
        let count = unsafe { libc::flistxattr(file.as_raw_fd(), std::ptr::null_mut(), 0) };
        if count < 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() == Some(libc::ENOTSUP) {
                return Ok(0);
            }
            return Err(error);
        }
        Ok(count)
    };
    if count_xattrs(&original)? != 0 || count_xattrs(temporary)? != 0 {
        return Err(unsupported());
    }
    Ok(before.permissions())
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn preserve(_source: &Path, _temporary: &File) -> io::Result<Permissions> {
    Err(unsupported())
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt};

    #[test]
    fn model_context_replacement_keeps_modes_and_refuses_hard_links() {
        let directory =
            std::env::temp_dir().join(format!("omp-file-access-{}", rand::random::<u64>()));
        fs::create_dir(&directory).unwrap();
        fs::set_permissions(&directory, Permissions::from_mode(0o750)).unwrap();
        let file = directory.join("models.yml");
        fs::write(&file, b"old").unwrap();
        fs::set_permissions(&file, Permissions::from_mode(0o640)).unwrap();
        assert!(crate::sessions::replace_existing_file_preserving_access(&file, b"new").is_ok());
        assert_eq!(fs::read(&file).unwrap(), b"new");
        assert_eq!(
            fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o640
        );
        assert_eq!(
            fs::metadata(&directory).unwrap().permissions().mode() & 0o777,
            0o750
        );
        fs::hard_link(&file, directory.join("linked")).unwrap();
        assert!(crate::sessions::replace_existing_file_preserving_access(&file, b"later").is_err());
        assert_eq!(fs::read(&file).unwrap(), b"new");
        fs::remove_dir_all(directory).unwrap();
    }
}

#[cfg(all(test, not(target_os = "linux")))]
mod unsupported_platform_tests {
    #[test]
    fn model_context_does_not_touch_files_or_create_temporary_siblings() {
        use std::fs;
        let directory =
            std::env::temp_dir().join(format!("omp-context-refusal-{}", rand::random::<u64>()));
        fs::create_dir(&directory).unwrap();
        let path = directory.join("models.yml");
        fs::write(&path, b"synthetic original").unwrap();
        let expected = super::require_supported().unwrap_err();
        assert_eq!(
            crate::sessions::replace_existing_file_preserving_access(&path, b"rejected")
                .unwrap_err(),
            expected
        );
        assert_eq!(fs::read(&path).unwrap(), b"synthetic original");
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 1);
        fs::remove_dir_all(directory).unwrap();
    }
}
