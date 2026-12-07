use crate::{models::AppError, project_prompts::open_selected_regular, run_blocking};
use std::{collections::HashSet, io::Read, path::Path};
use tauri::WebviewWindow;
use tauri_plugin_dialog::{DialogExt, FilePath};

const PIN_FILE: &str = "session-pins.json";
const MAX_BYTES: u64 = 128 * 1024;
const MAX_IDS: usize = 1024;
const MAX_ID_BYTES: usize = 256;

// Pin values are opaque, case-sensitive equality keys, not paths or text to display.
fn decode(bytes: &[u8]) -> Result<Vec<String>, String> {
    let ids: Vec<String> =
        serde_json::from_slice(bytes).map_err(|_| "Invalid OMP session-pin file".to_owned())?;
    if ids.len() > MAX_IDS
        || ids.iter().any(|id| {
            id.is_empty()
                || id.len() > MAX_ID_BYTES
                || id.trim() != id
                || id.chars().any(char::is_control)
        })
    {
        return Err("OMP session-pin file exceeds supported limits".to_owned());
    }
    let mut seen = HashSet::new();
    Ok(ids
        .into_iter()
        .filter(|id| seen.insert(id.clone()))
        .collect())
}

fn read_pins(path: &Path) -> Result<Vec<String>, String> {
    let file = open_selected_regular(path, PIN_FILE, MAX_BYTES)
        .map_err(|_| "Select a regular local session-pins.json file".to_owned())?;
    let stat = || {
        file.metadata()
            .map_err(|_| "Could not read the OMP session-pin file".to_owned())
    };
    let before = stat()?;
    let mut bytes = Vec::new();
    (&file)
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the OMP session-pin file".to_owned())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("OMP session-pin file exceeds supported limits".to_owned());
    }
    let after = stat()?;
    if bytes.len() as u64 != before.len()
        || before.len() != after.len()
        || before
            .modified()
            .ok()
            .zip(after.modified().ok())
            .is_none_or(|(a, b)| a != b)
    {
        return Err("The OMP session-pin file changed during reading".to_owned());
    }
    decode(&bytes)
}

#[tauri::command]
pub(crate) async fn pick_native_session_pins(
    window: WebviewWindow,
) -> Result<Option<Vec<String>>, AppError> {
    run_blocking(
        "session_pins.read",
        "session_pins_read_failed",
        "Не удалось прочитать файл закреплённых сессий OMP",
        move || {
            let Some(chosen) = window
                .dialog()
                .file()
                .set_parent(&window)
                .set_file_name(PIN_FILE)
                .add_filter("JSON", &["json"])
                .blocking_pick_file()
            else {
                return Ok(None);
            };
            let FilePath::Path(path) = chosen else {
                return Err("Select a regular local session-pins.json file".to_owned());
            };
            read_pins(&path).map(Some)
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir()
                .join(format!("omp-session-pins-{:016x}", rand::random::<u64>()));
            fs::create_dir(&path).unwrap();
            let path =
                crate::sessions::normalize_windows_verbatim_path(path.canonicalize().unwrap());
            Self(path)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn reads_only_the_selected_named_file_once_without_writing() {
        let root = Fixture::new();
        let data = b"[\n\t\"native-A\", \"native-B\", \"native-A\"\n]";
        let pins = root.0.join(PIN_FILE);
        fs::write(&pins, data).unwrap();
        assert_eq!(read_pins(&pins).unwrap(), ["native-A", "native-B"]);
        assert_eq!(fs::read(&pins).unwrap(), data);

        let other = root.0.join("other.json");
        fs::write(&other, data).unwrap();
        assert!(read_pins(&other).is_err());
        fs::remove_file(pins).unwrap();
        assert!(read_pins(&root.0.join(PIN_FILE)).is_err());
    }

    #[test]
    fn invalid_or_out_of_budget_is_not_empty() {
        assert_eq!(decode(b"[]").unwrap(), Vec::<String>::new());
        assert_eq!(decode(br#"["id","ID"]"#).unwrap(), ["id", "ID"]);
        for bytes in [
            b"null".as_slice(),
            b"[] []",
            br#"["ok",4]"#,
            br#"[" " ]"#,
            br#"["text\u0000"]"#,
            &[0xff],
        ] {
            assert!(decode(bytes).is_err());
        }
        let root = Fixture::new();
        let pins = root.0.join(PIN_FILE);
        let mut data = b"[]".to_vec();
        data.resize(MAX_BYTES as usize + 1, b' ');
        fs::write(&pins, data).unwrap();
        assert!(read_pins(&pins).is_err());
        let too_many = serde_json::to_vec(&vec!["id"; MAX_IDS + 1]).unwrap();
        assert!(decode(&too_many).is_err());
    }

    #[test]
    fn refuses_hardlinked_file() {
        let root = Fixture::new();
        let other = root.0.join("different.json");
        fs::write(&other, b"[]").unwrap();
        let pins = root.0.join(PIN_FILE);
        fs::hard_link(other, &pins).unwrap();
        assert!(read_pins(&pins).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlink_files_and_ancestors() {
        let root = Fixture::new();
        let folder = root.0.join("local");
        fs::create_dir(&folder).unwrap();
        let original = folder.join(PIN_FILE);
        fs::write(&original, b"[]").unwrap();
        std::os::unix::fs::symlink(&original, root.0.join(PIN_FILE)).unwrap();
        let linked = root.0.join("linked");
        std::os::unix::fs::symlink(folder, &linked).unwrap();
        assert!(read_pins(&root.0.join(PIN_FILE)).is_err());
        assert!(read_pins(&linked.join(PIN_FILE)).is_err());
    }
}
