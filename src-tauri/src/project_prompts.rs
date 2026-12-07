use crate::{
    models::{AppError, AppSettings},
    run_blocking,
    sessions::path_key,
    settings::SettingsState,
};
use serde::Serialize;
use std::{
    fs::File,
    io::{self, Read},
    path::Path,
};
use tauri::{AppHandle, Manager};

#[cfg(unix)]
mod unix;
#[cfg(unix)]
pub(crate) use unix::Directory;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub(crate) use windows::Directory;

const MAX_SCANNED: usize = 512;
const MAX_TEMPLATES: usize = 80;
const MAX_DEPTH: usize = 5;
const MAX_NAME_BYTES: usize = 240;
const MAX_FILE_BYTES: u64 = 128 * 1024;

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub(crate) struct ProjectPromptCatalog {
    paths: Vec<String>,
    partial: bool,
}

fn allowed_project(settings: &AppSettings, project: &str) -> bool {
    if !Path::new(project).is_absolute()
        || !settings
            .recent_workspaces
            .iter()
            .any(|path| path == project)
    {
        return false;
    }
    let key = path_key(project);
    !settings
        .hidden_workspaces
        .iter()
        .any(|hidden| path_key(hidden) == key)
}

fn safe_name(name: &str) -> bool {
    !name.starts_with('.') && safe_segment(name)
}

pub(crate) fn safe_segment(name: &str) -> bool {
    // Match the visible project subset. Do not interpret DOS streams, backslashes,
    // dot-prefixed metadata, or pathname spellings Windows may silently normalize.
    !name.is_empty()
        && !matches!(name, "." | "..")
        && !name.ends_with(['.', ' '])
        && name.len() <= MAX_NAME_BYTES
        && !name.chars().any(|ch| {
            ch.is_control() || matches!(ch, '/' | '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*')
        })
        && !matches!(
            name.split('.')
                .next()
                .unwrap_or("")
                .trim_end()
                .to_ascii_uppercase()
                .as_str(),
            "CON"
                | "NUL"
                | "PRN"
                | "AUX"
                | "CONIN$"
                | "CONOUT$"
                | "COM1"
                | "COM2"
                | "COM3"
                | "COM4"
                | "COM5"
                | "COM6"
                | "COM7"
                | "COM8"
                | "COM9"
                | "LPT1"
                | "LPT2"
                | "LPT3"
                | "LPT4"
                | "LPT5"
                | "LPT6"
                | "LPT7"
                | "LPT8"
                | "LPT9"
                | "COM¹"
                | "COM²"
                | "COM³"
                | "LPT¹"
                | "LPT²"
                | "LPT³"
        )
}

fn is_template(name: &str) -> bool {
    name.ends_with(".md")
}

fn unavailable() -> io::Error {
    io::Error::other("Project template unavailable or outside preview limits")
}

// A checked ordinary file, in an explicitly selected local directory.
pub(crate) fn open_selected_regular(path: &Path, name: &str, max_bytes: u64) -> io::Result<File> {
    if path.file_name() != Some(std::ffi::OsStr::new(name)) || !safe_segment(name) {
        return Err(unavailable());
    }
    let directory = Directory::project(path.parent().ok_or_else(unavailable)?)?;
    directory.open_regular_bounded(name, max_bytes)
}

fn prompts_root(root: &Path) -> io::Result<Directory> {
    Directory::project(root)?.subdir(".omp")?.subdir("prompts")
}

enum Entry {
    Directory,
    Template,
    Ignored,
}

fn scan(
    dir: &Directory,
    prefix: &str,
    depth: usize,
    budget: &mut usize,
    result: &mut ProjectPromptCatalog,
) -> io::Result<()> {
    for name in dir.names()? {
        if *budget == 0 || result.paths.len() == MAX_TEMPLATES {
            result.partial = true;
            break;
        }
        *budget -= 1;
        let name = match name {
            Ok(Some(name)) if safe_name(&name) => name,
            Ok(Some(name)) if matches!(name.as_str(), "." | "..") => continue,
            _ => {
                result.partial = true;
                continue;
            }
        };
        let relative = format!("{prefix}{name}");
        match dir.entry(&name) {
            Ok(Entry::Directory) if depth < MAX_DEPTH => {
                let sub = dir.subdir(&name);
                if sub
                    .and_then(|sub| scan(&sub, &format!("{relative}/"), depth + 1, budget, result))
                    .is_err()
                {
                    result.partial = true;
                }
            }
            Ok(Entry::Template) if is_template(&name) => result.paths.push(relative),
            Ok(Entry::Ignored | Entry::Directory) | Err(_) => result.partial = true,
            Ok(Entry::Template) => {}
        }
    }
    Ok(())
}

fn list(path: &Path) -> io::Result<ProjectPromptCatalog> {
    let dir = match prompts_root(path) {
        Ok(dir) => dir,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            // A missing root project is not the same as a project without templates.
            Directory::project(path)?;
            return Ok(ProjectPromptCatalog::default());
        }
        Err(error) => return Err(error),
    };
    let mut result = ProjectPromptCatalog::default();
    let mut budget = MAX_SCANNED;
    scan(&dir, "", 0, &mut budget, &mut result)?;
    result.paths.sort_unstable();
    Ok(result)
}

fn read(path: &Path, relative_path: &str) -> io::Result<String> {
    let mut parts = relative_path
        .rsplitn(MAX_DEPTH + 2, '/')
        .collect::<Vec<_>>();
    parts.reverse();
    let (name, dirs) = parts.split_last().ok_or_else(unavailable)?;
    // Validate the entire wire input before touching the filesystem.
    if dirs.len() > MAX_DEPTH || !parts.iter().all(|part| safe_name(part)) || !is_template(name) {
        return Err(unavailable());
    }
    let mut dir = prompts_root(path)?;
    for segment in dirs {
        dir = dir.subdir(segment)?;
    }
    let file = dir.open_regular(name)?;
    read_bounded(file)
}

fn read_bounded(file: File) -> io::Result<String> {
    let before = file.metadata()?;
    if before.len() > MAX_FILE_BYTES {
        return Err(unavailable());
    }
    let mut data = Vec::new();
    (&file).take(MAX_FILE_BYTES + 1).read_to_end(&mut data)?;
    let after = file.metadata()?;
    if data.len() as u64 > MAX_FILE_BYTES
        || data.len() as u64 != before.len()
        || before.len() != after.len()
        || before.modified()? != after.modified()?
    {
        return Err(unavailable());
    }
    let text = String::from_utf8(data).map_err(|_| unavailable())?;
    // NUL and terminal controls are not practical Markdown source; keep copy inert.
    if text
        .chars()
        .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
    {
        return Err(unavailable());
    }
    Ok(text)
}

async fn with_project<T: Send + 'static>(
    app: AppHandle,
    workspace_path: String,
    operation: impl FnOnce(&Path) -> io::Result<T> + Send + 'static,
) -> Result<T, AppError> {
    run_blocking(
        "просмотра шаблонов проекта",
        "project_templates_failed",
        "Не удалось открыть шаблоны проекта",
        move || {
            let state = app.state::<SettingsState>();
            let snapshot = state
                .committed_snapshot()
                .ok_or_else(|| "Выберите проект после загрузки настроек Desktop".to_owned())?;
            if !allowed_project(&snapshot, &workspace_path) {
                return Err("Шаблоны доступны только для добавленного проекта".to_owned());
            }
            // Do not put filenames, source or host paths into diagnostics.
            operation(Path::new(&workspace_path))
                .map_err(|_| "Папка или файл шаблона недоступны для просмотра".to_owned())
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn list_project_prompts(
    workspace_path: String,
    app: AppHandle,
) -> Result<ProjectPromptCatalog, AppError> {
    with_project(app, workspace_path, list).await
}

#[tauri::command]
pub(crate) async fn read_project_prompt(
    workspace_path: String,
    relative_path: String,
    app: AppHandle,
) -> Result<String, AppError> {
    with_project(app, workspace_path, move |path| read(path, &relative_path)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        path::PathBuf,
        sync::atomic::{AtomicU64, Ordering},
    };

    pub(super) struct Fixture(pub(super) PathBuf);

    impl Fixture {
        pub(super) fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let root = std::env::temp_dir().canonicalize().unwrap().join(format!(
                "omp-project-prompts-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&root).unwrap();
            Self(root)
        }

        pub(super) fn prompts(&self) -> PathBuf {
            let path = self.0.join(".omp").join("prompts");
            fs::create_dir_all(&path).unwrap();
            path
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn exact_recent_non_hidden_project_only() {
        let project = Fixture::new();
        let other = Fixture::new();
        let path = project.0.to_str().unwrap();
        let mut settings = AppSettings {
            last_workspace: Some(path.to_owned()),
            ..AppSettings::default()
        };
        assert!(!allowed_project(&settings, path));
        settings.recent_workspaces.push(path.to_owned());
        assert!(allowed_project(&settings, path));
        assert!(!allowed_project(&settings, other.0.to_str().unwrap()));
        assert!(!allowed_project(&settings, &format!("{path}/")));
        settings.hidden_workspaces.push(path.to_owned());
        assert!(!allowed_project(&settings, path));
    }

    #[test]
    fn lists_nested_paths_but_reads_literal_source_only_on_selection() {
        let project = Fixture::new();
        assert_eq!(list(&project.0).unwrap(), ProjectPromptCatalog::default());
        let prompts = project.prompts();
        fs::create_dir(prompts.join("team")).unwrap();
        let template = "---\r\ndescription: Fixture\r\n---\r\nПроверь $1 {{ args[0] }}\n";
        fs::write(prompts.join("проверка.md"), template).unwrap();
        fs::write(prompts.join("team/проверка.md"), "Nested").unwrap();
        fs::write(prompts.join("ignored.txt"), "Other").unwrap();
        assert_eq!(
            list(&project.0).unwrap(),
            ProjectPromptCatalog {
                paths: vec!["team/проверка.md".to_owned(), "проверка.md".to_owned()],
                partial: false
            }
        );
        assert_eq!(read(&project.0, "проверка.md").unwrap(), template);
        assert_eq!(read(&project.0, "team/проверка.md").unwrap(), "Nested");
        assert!(read(&project.0, "ignored.txt").is_err());
    }

    #[test]
    fn refuses_escape_control_invalid_utf8_and_oversize() {
        let project = Fixture::new();
        let prompts = project.prompts();
        fs::write(prompts.join("binary.md"), [0xff]).unwrap();
        fs::write(prompts.join("control.md"), b"good\x1b").unwrap();
        fs::write(
            prompts.join("huge.md"),
            vec![b'a'; MAX_FILE_BYTES as usize + 1],
        )
        .unwrap();
        for path in [
            "../outside.md",
            "sub/../outside.md",
            "/outside.md",
            "sub//file.md",
            "x\\outside.md",
            "C:outside.md",
            "x.md:alternate",
            "failed\n.md",
            "./test.md",
            "a/b/c/d/e/f/foo.md",
            "COM¹.md",
            "binary.md",
            "control.md",
            "huge.md",
        ] {
            assert!(read(&project.0, path).is_err(), "{path:?}");
        }
    }

    #[test]
    fn reports_partial_catalog_at_bounds() {
        let project = Fixture::new();
        let prompts = project.prompts();
        for index in 0..MAX_TEMPLATES + 1 {
            fs::write(prompts.join(format!("{index}.md")), "fixture").unwrap();
        }
        let catalog = list(&project.0).unwrap();
        assert_eq!(catalog.paths.len(), MAX_TEMPLATES);
        assert!(catalog.partial);
    }

    #[test]
    fn does_not_read_hard_links() {
        let project = Fixture::new();
        let prompts = project.prompts();
        let outside = project.0.join("not-a-template.md");
        fs::write(&outside, "protected fixture").unwrap();
        fs::hard_link(outside, prompts.join("hard.md")).unwrap();
        assert!(read(&project.0, "hard.md").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinks_at_all_levels_and_after_listing() {
        use std::os::unix::fs::symlink;
        let outside = Fixture::new();
        let outside_prompts = outside.prompts();
        fs::write(outside_prompts.join("real.md"), "outside fixture").unwrap();
        let project = Fixture::new();
        let prompts = project.prompts();
        let regular = prompts.join("replace.md");
        fs::write(&regular, "normal").unwrap();
        assert_eq!(list(&project.0).unwrap().paths, vec!["replace.md"]);
        fs::remove_file(&regular).unwrap();
        symlink(outside_prompts.join("real.md"), regular).unwrap();
        symlink(&outside_prompts, prompts.join("relative")).unwrap();
        assert!(list(&project.0).unwrap().paths.is_empty());
        assert!(read(&project.0, "replace.md").is_err());
        assert!(read(&project.0, "relative/real.md").is_err());
        fs::rename(&prompts, project.0.join("renamed")).unwrap();
        symlink(outside_prompts, prompts).unwrap();
        assert!(list(&project.0).is_err());
    }
}
