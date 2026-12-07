use std::{
    io::{self, Write},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
use tauri_plugin_dialog::{DialogExt, FilePath};

const MAX_DIALOGUE_UNITS: usize = 4 * 1024 * 1024;
const MAX_EXPORT_NAMES: usize = 100;
static EXPORT_PENDING: AtomicBool = AtomicBool::new(false);

struct PendingExport;

impl PendingExport {
    fn acquire() -> Option<Self> {
        EXPORT_PENDING
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self)
    }
}

impl Drop for PendingExport {
    fn drop(&mut self) {
        EXPORT_PENDING.store(false, Ordering::Release);
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ExportLanguage {
    Ru,
    En,
    Zh,
}

impl ExportLanguage {
    fn folder_title(&self) -> &'static str {
        match self {
            Self::Ru => "Выберите папку для Markdown-файла",
            Self::En => "Choose a folder for the Markdown file",
            Self::Zh => "选择 Markdown 文件的保存文件夹",
        }
    }
}

fn valid_dialogue(markdown: &str) -> bool {
    !markdown.trim().is_empty()
        && markdown.encode_utf16().take(MAX_DIALOGUE_UNITS + 1).count() <= MAX_DIALOGUE_UNITS
}

#[tauri::command]
pub(crate) async fn save_loaded_dialogue(
    window: tauri::WebviewWindow,
    markdown: String,
    language: ExportLanguage,
) -> Result<Option<String>, &'static str> {
    if !valid_dialogue(&markdown) {
        return Err("invalid_dialogue_export");
    }
    let pending = PendingExport::acquire().ok_or("dialogue_export_in_progress")?;
    tauri::async_runtime::spawn_blocking(move || {
        let _pending = pending;
        // Native picker owns the destination. The webview does not provide a path or name.
        match window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title(language.folder_title())
            .blocking_pick_folder()
        {
            None => Ok(None),
            Some(FilePath::Path(folder)) if folder.is_absolute() => {
                write_new_dialogue(&folder, markdown.as_bytes())
                    .map(Some)
                    .map_err(|_| "dialogue_export_failed")
            }
            Some(_) => Err("dialogue_export_failed"),
        }
    })
    .await
    .map_err(|_| "dialogue_export_failed")?
}

fn write_new_dialogue(folder: &Path, contents: &[u8]) -> io::Result<String> {
    let mut temp = tempfile::Builder::new()
        .prefix(".omp-dialogue-")
        .suffix(".tmp")
        .tempfile_in(folder)?;
    temp.write_all(contents)?;
    temp.as_file().sync_all()?;
    for index in 1..=MAX_EXPORT_NAMES {
        let name = if index == 1 {
            "omp-dialogue.md".to_owned()
        } else {
            format!("omp-dialogue-{index}.md")
        };
        // Do not overwrite an older export or any file created while the export is running.
        match temp.persist_noclobber(folder.join(&name)) {
            Ok(_) => return Ok(name),
            Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => temp = error.file,
            Err(error) => return Err(error.error),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "all dialogue export names are in use",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn dialogue_export_is_utf8_and_never_overwrites_earlier_files() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path();
        fs::write(path.join("omp-dialogue.md"), b"earlier file").unwrap();
        let bytes = "## Привет\n\n会议 🧪\n".as_bytes();
        assert_eq!(
            write_new_dialogue(path, bytes).unwrap(),
            "omp-dialogue-2.md"
        );
        assert_eq!(
            write_new_dialogue(path, b"newer").unwrap(),
            "omp-dialogue-3.md"
        );
        assert_eq!(
            fs::read(path.join("omp-dialogue.md")).unwrap(),
            b"earlier file"
        );
        assert_eq!(fs::read(path.join("omp-dialogue-2.md")).unwrap(), bytes);
        assert_eq!(fs::read(path.join("omp-dialogue-3.md")).unwrap(), b"newer");
        assert_eq!(fs::read_dir(path).unwrap().count(), 3);
    }

    #[test]
    fn dialogue_export_name_exhaustion_writes_no_final_or_temporary_file() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path();
        fs::write(path.join("omp-dialogue.md"), b"earlier").unwrap();
        for index in 2..=MAX_EXPORT_NAMES {
            fs::write(path.join(format!("omp-dialogue-{index}.md")), b"earlier").unwrap();
        }
        assert_eq!(
            write_new_dialogue(path, b"must not be saved")
                .unwrap_err()
                .kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(fs::read_dir(path).unwrap().count(), MAX_EXPORT_NAMES);
        assert!(fs::read_dir(path)
            .unwrap()
            .all(|entry| fs::read(entry.unwrap().path()).unwrap() == b"earlier"));
    }

    #[test]
    fn dialogue_export_bound_is_the_renderer_utf16_limit() {
        assert!(!valid_dialogue(" \t\n"));
        let max = "🧪".repeat(MAX_DIALOGUE_UNITS / 2);
        assert!(valid_dialogue(&max));
        assert!(!valid_dialogue(&(max + "x")));
    }

    #[test]
    fn dialogue_export_busy_guard_releases_only_when_the_pending_work_ends() {
        let pending = PendingExport::acquire().unwrap();
        assert!(PendingExport::acquire().is_none());
        drop(pending);
        assert!(PendingExport::acquire().is_some());
    }
}
