use crate::{
    models::{AppError, AppSettings},
    project_prompts::{safe_segment, Directory},
    run_blocking,
    sessions::path_key,
    settings::SettingsState,
};
use serde::Serialize;
use std::{
    io::{self, Read},
    path::{Component, Path, PathBuf},
};

use tauri::{AppHandle, Manager};

const MAX_SCAN: usize = 128;
const MAX_ROWS: usize = 32;
const MAX_RECORD: u64 = 8192;

#[derive(Debug, PartialEq, Eq, Serialize)]
struct Worktree {
    id: String,
    path: String,
    branch: Option<String>,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub(crate) struct Catalog {
    rows: Vec<Worktree>,
    partial: bool,
}

fn unavailable() -> io::Error {
    io::Error::other("Linked worktree unavailable")
}

fn read_record(dir: &Directory, name: &str) -> io::Result<String> {
    let file = dir.open_regular(name)?;
    let before = file.metadata()?;
    if before.len() > MAX_RECORD {
        return Err(unavailable());
    }
    let mut value = String::new();
    (&file).take(MAX_RECORD + 1).read_to_string(&mut value)?;
    let after = file.metadata()?;
    if value.len() as u64 != before.len()
        || before.len() != after.len()
        || before.modified()? != after.modified()?
    {
        return Err(unavailable());
    }
    if value.ends_with('\n') {
        value.pop();
        if value.ends_with('\r') {
            value.pop();
        }
    }
    if value.is_empty() || value.chars().any(char::is_control) {
        return Err(unavailable());
    }
    Ok(value)
}

fn resolve_reference(base: &Path, reference: &str) -> io::Result<PathBuf> {
    let raw = Path::new(reference);
    let absolute = raw.is_absolute();
    if !absolute
        && (raw.has_root() || matches!(raw.components().next(), Some(Component::Prefix(_))))
    {
        return Err(unavailable());
    }
    let mut resolved = if absolute {
        PathBuf::new()
    } else {
        base.to_owned()
    };
    let mut seen_name = false;
    for component in raw.components() {
        match component {
            Component::CurDir if !absolute && !seen_name => {}
            Component::ParentDir if !absolute && !seen_name && resolved.pop() => {}
            Component::CurDir | Component::ParentDir => return Err(unavailable()),
            Component::Normal(name) if name.to_str().is_some_and(safe_segment) => {
                seen_name = true;
                resolved.push(name);
            }
            Component::Normal(_) => return Err(unavailable()),
            segment => resolved.push(segment.as_os_str()),
        }
    }
    if !resolved.is_absolute() {
        return Err(unavailable());
    }
    #[cfg(windows)]
    if !matches!(
        resolved.components().next(),
        Some(Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_))
    ) {
        // Explicit Windows volume/device/UNC references are out of scope.
        return Err(unavailable());
    }
    Ok(resolved)
}

fn read_worktree(root: &Path, works: &Directory, id: &str) -> io::Result<Worktree> {
    if !safe_segment(id) {
        return Err(unavailable());
    }
    let metadata = works.subdir(id)?;
    let admin = root.join(".git").join("worktrees").join(id);
    if resolve_reference(&admin, &read_record(&metadata, "commondir")?)? != root.join(".git") {
        return Err(unavailable());
    }
    let marker = resolve_reference(&admin, &read_record(&metadata, "gitdir")?)?;
    if marker.file_name().and_then(|part| part.to_str()) != Some(".git") {
        return Err(unavailable());
    }
    let target = marker
        .parent()
        .filter(|target| *target != root)
        .ok_or_else(unavailable)?;
    let head = read_record(&metadata, "HEAD")?;
    let branch = if let Some(branch) = head.strip_prefix("ref: refs/heads/") {
        if branch.is_empty() {
            return Err(unavailable());
        }
        Some(branch.to_owned())
    } else if matches!(head.len(), 40 | 64) && head.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        None
    } else {
        return Err(unavailable());
    };
    Ok(Worktree {
        id: id.to_owned(),
        path: target.to_str().ok_or_else(unavailable)?.to_owned(),
        branch,
    })
}

fn list(root: &Path) -> io::Result<Catalog> {
    let admin = Directory::project(root)?.subdir(".git")?;
    let works = match admin.subdir("worktrees") {
        Ok(works) => works,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Catalog::default()),
        Err(error) => return Err(error),
    };
    let mut catalog = Catalog::default();
    for (index, entry) in works.names()?.enumerate() {
        if index >= MAX_SCAN || catalog.rows.len() == MAX_ROWS {
            catalog.partial = true;
            break;
        }
        match entry {
            Ok(Some(id)) if matches!(id.as_str(), "." | "..") => {}
            Ok(Some(id)) => match read_worktree(root, &works, &id) {
                Ok(row) => catalog.rows.push(row),
                Err(_) => catalog.partial = true,
            },
            _ => catalog.partial = true,
        }
    }
    catalog
        .rows
        .sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.id.cmp(&b.id)));
    Ok(catalog)
}

fn confirm(root: &Path, id: &str, requested_path: &str) -> io::Result<()> {
    let works = Directory::project(root)?
        .subdir(".git")?
        .subdir("worktrees")?;
    let row = read_worktree(root, &works, id)?;
    if row.path != requested_path {
        return Err(unavailable());
    }
    let target_path = Path::new(&row.path);
    let target = Directory::project(target_path)?;
    let reverse = read_record(&target, ".git")?;
    let reference = reverse.strip_prefix("gitdir: ").ok_or_else(unavailable)?;
    if resolve_reference(target_path, reference)? != root.join(".git").join("worktrees").join(id) {
        return Err(unavailable());
    }
    Ok(())
}

fn allowed_project(settings: &AppSettings, project: &str) -> bool {
    Path::new(project).is_absolute()
        && settings
            .recent_workspaces
            .iter()
            .any(|entry| entry == project)
        && !settings
            .hidden_workspaces
            .iter()
            .any(|entry| path_key(entry) == path_key(project))
}

#[tauri::command]
pub(crate) async fn list_project_worktrees(
    workspace_path: String,
    app: AppHandle,
) -> Result<Catalog, AppError> {
    run_blocking(
        "поиска рабочих копий Git",
        "project_worktrees_failed",
        "Не удалось показать рабочие копии Git",
        move || {
            let state = app.state::<SettingsState>();
            let snapshot = state
                .committed_snapshot()
                .ok_or_else(|| "Сначала дождитесь загрузки настроек Desktop".to_owned())?;
            if !allowed_project(&snapshot, &workspace_path) {
                return Err("Выберите уже добавленный проект".to_owned());
            }
            list(Path::new(&workspace_path))
                .map_err(|_| "Папка не является доступной основной рабочей копией Git".to_owned())
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn confirm_project_worktree_path(
    workspace_path: String,
    worktree_id: String,
    path: String,
    app: AppHandle,
) -> Result<String, AppError> {
    run_blocking(
        "проверки пути рабочей копии Git",
        "project_worktree_path_failed",
        "Не удалось подтвердить путь рабочей копии Git",
        move || {
            let state = app.state::<SettingsState>();
            let snapshot = state
                .committed_snapshot()
                .ok_or_else(|| "Сначала дождитесь загрузки настроек Desktop".to_owned())?;
            if !allowed_project(&snapshot, &workspace_path) {
                return Err("Исходный проект больше недоступен".to_owned());
            }
            confirm(Path::new(&workspace_path), &worktree_id, &path).map_err(|_| {
                "Путь рабочей копии исчез или больше не связан с проектом".to_owned()
            })?;
            Ok(path)
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        time::{SystemTime, UNIX_EPOCH},
    };

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let time = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let root =
                std::env::temp_dir().join(format!("omp-linked-{}-{time}", std::process::id()));
            fs::create_dir(&root).unwrap();
            // The test runner can supply an alias or differently cased TEMP path.
            // Fixtures must use the actual directory spelling, just like Git writes
            // to its linked-worktree metadata. Windows Git uses ordinary drive paths.
            Self(crate::sessions::normalize_windows_verbatim_path(
                root.canonicalize().unwrap(),
            ))
        }
        fn project(&self) -> PathBuf {
            self.0.join("project")
        }
        fn target(&self) -> PathBuf {
            self.0.join("папка тест")
        }
        fn admin(&self) -> PathBuf {
            self.project().join(".git/worktrees/selected")
        }
        fn init(&self, relative: bool) {
            fs::create_dir_all(self.admin()).unwrap();
            fs::create_dir(self.target()).unwrap();
            fs::write(self.admin().join("commondir"), "../..\n").unwrap();
            fs::write(self.admin().join("HEAD"), "ref: refs/heads/fix/UI\n").unwrap();
            fs::write(
                self.admin().join("gitdir"),
                if relative {
                    "../../../../папка тест/.git".to_owned()
                } else {
                    self.target().join(".git").display().to_string()
                } + "\n",
            )
            .unwrap();
            fs::write(
                self.target().join(".git"),
                format!(
                    "gitdir: {}\n",
                    if relative {
                        "../project/.git/worktrees/selected".to_owned()
                    } else {
                        self.admin().display().to_string()
                    }
                ),
            )
            .unwrap();
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn lists_links_and_requires_reciprocal_git_marker_to_confirm_path() {
        for relative in [false, true] {
            let fixture = Fixture::new();
            fixture.init(relative);
            let result = list(&fixture.project()).unwrap();
            assert!(!result.partial);
            let [row] = result.rows.as_slice() else {
                panic!("expected exactly one row")
            };
            assert_eq!(Path::new(&row.path), fixture.target());
            assert_eq!(row.branch.as_deref(), Some("fix/UI"));
            confirm(&fixture.project(), &row.id, &row.path).unwrap();
            assert!(confirm(&fixture.project(), &row.id, "../renamed").is_err());
            fs::write(fixture.target().join(".git"), "gitdir: ../unrelated\n").unwrap();
            assert!(confirm(&fixture.project(), &row.id, &row.path).is_err());
        }
    }

    #[test]
    fn only_a_current_explicit_project_can_be_used_as_the_source() {
        let fixture = Fixture::new();
        let project = fixture.project().into_os_string().into_string().unwrap();
        let mut settings = AppSettings {
            last_workspace: Some(project.clone()),
            ..AppSettings::default()
        };
        assert!(!allowed_project(&settings, &project));
        settings.recent_workspaces.push(project.clone());
        assert!(allowed_project(&settings, &project));
        assert!(!allowed_project(
            &settings,
            fixture.target().to_str().unwrap()
        ));
        settings.hidden_workspaces.push(project.clone());
        assert!(!allowed_project(&settings, &project));
    }

    #[test]
    fn relative_references_cannot_be_reinterpreted_after_a_named_component() {
        let fixture = Fixture::new();
        assert!(resolve_reference(&fixture.0, "junction/../other").is_err());
        assert!(resolve_reference(&fixture.0, "ordinary/../../other").is_err());
        assert!(resolve_reference(&fixture.0, "/parent/../other").is_err());
        assert_eq!(
            resolve_reference(&fixture.project(), "../other").unwrap(),
            fixture.0.join("other")
        );
    }

    #[test]
    fn detached_records_and_stale_paths_are_distinct() {
        let fixture = Fixture::new();
        fixture.init(false);
        fs::write(fixture.admin().join("HEAD"), "a".repeat(40)).unwrap();
        fs::rename(fixture.target(), fixture.0.join("moved")).unwrap();
        let row = list(&fixture.project()).unwrap().rows.remove(0);
        assert!(row.branch.is_none());
        assert!(confirm(&fixture.project(), &row.id, &row.path).is_err());
    }

    #[test]
    #[ignore = "requires a synthetic Git-created fixture"]
    fn checks_real_git_fixture() {
        let project = std::env::var("OMP_DOT_GIT_FIXTURE_ROOT").unwrap();
        let wanted = std::env::var("OMP_DOT_GIT_FIXTURE_BRANCH").unwrap();
        let root = Path::new(&project);
        let catalog = list(root).unwrap();
        let row = catalog
            .rows
            .iter()
            .find(|row| row.branch.as_deref() == Some(&wanted))
            .unwrap();
        confirm(root, &row.id, &row.path).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlinked_admin_files_and_linked_directories() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new();
        fixture.init(false);
        let row = list(&fixture.project()).unwrap().rows.remove(0);
        let renamed = fixture.0.join("moved");
        fs::rename(fixture.target(), &renamed).unwrap();
        symlink(renamed, fixture.target()).unwrap();
        assert!(confirm(&fixture.project(), &row.id, &row.path).is_err());
        let ordinary = fixture.admin().join("gitdir");
        let intermediate = fixture.0.join("ordinary");
        fs::rename(&ordinary, &intermediate).unwrap();
        symlink(intermediate, ordinary).unwrap();
        assert!(list(&fixture.project()).unwrap().rows.is_empty());
    }

    #[test]
    fn refuses_oversized_and_foreign_records() {
        let fixture = Fixture::new();
        fixture.init(false);
        fs::write(
            fixture.admin().join("gitdir"),
            "a".repeat(MAX_RECORD as usize + 1),
        )
        .unwrap();
        assert_eq!(
            list(&fixture.project()).unwrap(),
            Catalog {
                rows: vec![],
                partial: true
            }
        );
        fs::write(fixture.admin().join("commondir"), "../../../other/.git\n").unwrap();
        assert!(confirm(
            &fixture.project(),
            "selected",
            fixture.target().to_str().unwrap()
        )
        .is_err());
    }
}
