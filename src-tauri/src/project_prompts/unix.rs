use super::{safe_segment, unavailable, Entry, MAX_FILE_BYTES};
use rustix::fs::{fstat, open, openat, statat, AtFlags, Dir, FileType, Mode, OFlags};
use std::{
    fs::File,
    io,
    os::fd::OwnedFd,
    path::{Component, Path},
};

pub(crate) struct Directory(OwnedFd);

const DIRECTORY: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);

impl Directory {
    pub(crate) fn project(path: &Path) -> io::Result<Self> {
        let mut components = path.components();
        if components.next() != Some(Component::RootDir) {
            return Err(unavailable());
        }
        let mut dir = open("/", DIRECTORY, Mode::empty())?;
        for component in components {
            let Component::Normal(name) = component else {
                return Err(unavailable());
            };
            dir = openat(&dir, name, DIRECTORY, Mode::empty())?;
        }
        Ok(Self(dir))
    }

    pub(crate) fn subdir(&self, name: &str) -> io::Result<Self> {
        let child = openat(&self.0, name, DIRECTORY, Mode::empty())?;
        if fstat(&child)?.st_dev != fstat(&self.0)?.st_dev {
            return Err(unavailable());
        }
        Ok(Self(child))
    }

    pub(crate) fn same_inode(&self, other: &Self) -> io::Result<bool> {
        let left = fstat(&self.0)?;
        let right = fstat(&other.0)?;
        Ok(left.st_dev == right.st_dev && left.st_ino == right.st_ino)
    }

    pub(crate) fn names(&self) -> io::Result<impl Iterator<Item = io::Result<Option<String>>>> {
        Ok(Dir::read_from(&self.0)?.map(|entry| {
            let entry = entry?;
            Ok(entry.file_name().to_str().ok().map(str::to_owned))
        }))
    }

    pub(super) fn entry(&self, name: &str) -> io::Result<Entry> {
        let stat = statat(&self.0, name, AtFlags::SYMLINK_NOFOLLOW)?;
        Ok(match FileType::from_raw_mode(stat.st_mode) {
            FileType::Directory => Entry::Directory,
            FileType::RegularFile if stat.st_nlink == 1 => Entry::Template,
            _ => Entry::Ignored,
        })
    }

    pub(super) fn open_template(&self, name: &str) -> io::Result<File> {
        self.open_regular(name, MAX_FILE_BYTES)
    }

    pub(crate) fn open_regular(&self, name: &str, max_bytes: u64) -> io::Result<File> {
        if !safe_segment(name) {
            return Err(unavailable());
        }
        let before = statat(&self.0, name, AtFlags::SYMLINK_NOFOLLOW)?;
        if FileType::from_raw_mode(before.st_mode) != FileType::RegularFile || before.st_nlink != 1
        {
            return Err(unavailable());
        }
        let opened = openat(
            &self.0,
            name,
            OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
            Mode::empty(),
        )?;
        let after = fstat(&opened)?;
        if FileType::from_raw_mode(after.st_mode) != FileType::RegularFile
            || after.st_dev != fstat(&self.0)?.st_dev
            || after.st_dev != before.st_dev
            || after.st_ino != before.st_ino
            || after.st_nlink != 1
            || after.st_size < 0
            || after.st_size as u64 > max_bytes
        {
            return Err(unavailable());
        }
        Ok(File::from(opened))
    }
}
