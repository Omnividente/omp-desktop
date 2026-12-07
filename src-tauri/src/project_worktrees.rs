use crate::{
    models::{AppError, AppSettings, WorkspaceSummary},
    project_prompts::{safe_segment, Directory},
    run_blocking,
    sessions::{lexical_path_key, path_key, workspace_name},
    settings::{save_settings, with_settings_transaction, SettingsState},
};
use serde::Serialize;
use std::{
    fs::File,
    io::{self, Read, Seek},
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
    read_record_from_handle(&dir.open_regular(name)?)
}

fn read_record_from_handle(mut file: &File) -> io::Result<String> {
    file.rewind()?;
    let before = file.metadata()?;
    if before.len() > MAX_RECORD {
        return Err(unavailable());
    }
    let mut value = String::new();
    file.take(MAX_RECORD + 1).read_to_string(&mut value)?;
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
    read_worktree_metadata(root, &works.subdir(id)?, id)
}

fn read_worktree_metadata(root: &Path, metadata: &Directory, id: &str) -> io::Result<Worktree> {
    let admin = root.join(".git").join("worktrees").join(id);
    if resolve_reference(&admin, &read_record(metadata, "commondir")?)? != root.join(".git") {
        return Err(unavailable());
    }
    let marker = resolve_reference(&admin, &read_record(metadata, "gitdir")?)?;
    if marker.file_name().and_then(|part| part.to_str()) != Some(".git") {
        return Err(unavailable());
    }
    let target = marker
        .parent()
        .filter(|target| *target != root)
        .ok_or_else(unavailable)?;
    let head = read_record(metadata, "HEAD")?;
    if !valid_worktree_head(&head) {
        return Err(unavailable());
    }
    let branch = head.strip_prefix("ref: refs/heads/").map(str::to_owned);
    Ok(Worktree {
        id: id.to_owned(),
        path: target.to_str().ok_or_else(unavailable)?.to_owned(),
        branch,
    })
}

fn valid_worktree_head(head: &str) -> bool {
    head.strip_prefix("ref: refs/heads/")
        .is_some_and(|branch| !branch.is_empty())
        || (matches!(head.len(), 40 | 64) && head.bytes().all(|byte| byte.is_ascii_hexdigit()))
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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Registration {
    workspace: WorkspaceSummary,
    recent_workspaces: Vec<String>,
    hidden_workspaces: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum AddResult {
    Added { registration: Registration },
    AlreadyAdded { registration: Registration },
    LimitReached,
}

fn registration(settings: &AppSettings, key: String, path: String) -> Registration {
    let favorite = settings
        .favorite_workspaces
        .iter()
        .any(|entry| crate::sessions::path_key(entry) == crate::sessions::path_key(&path));
    Registration {
        workspace: WorkspaceSummary {
            name: settings
                .workspace_names
                .get(&key)
                .cloned()
                .unwrap_or_else(|| workspace_name(&path)),
            key,
            path,
            session_count: 0,
            last_active: 0,
            pinned: true,
            favorite,
            favorite_unavailable: false,
            directory_missing: false,
        },
        recent_workspaces: settings.recent_workspaces.clone(),
        hidden_workspaces: settings.hidden_workspaces.clone(),
    }
}

fn saved_registration(settings: &AppSettings, path: &str) -> Option<Registration> {
    let key = lexical_path_key(path);
    let known = settings
        .recent_workspaces
        .iter()
        .find(|entry| path_key(entry) == key)?;
    if settings
        .hidden_workspaces
        .iter()
        .any(|entry| path_key(entry) == key)
    {
        return None;
    }
    Some(registration(settings, key, known.clone()))
}

#[tauri::command]
pub(crate) async fn read_project_worktree_registration(
    path: String,
    app: AppHandle,
) -> Result<Option<Registration>, AppError> {
    run_blocking(
        "проверки добавленной рабочей копии Git",
        "project_worktree_registration_failed",
        "Не удалось обновить состояние рабочей копии Git",
        move || {
            // Path aliases in settings may touch a mounted volume. Keep this
            // narrow committed-only lookup off the dispatch thread.
            let state = app.state::<SettingsState>();
            Ok(state
                .committed_snapshot()
                .and_then(|settings| saved_registration(&settings, &path)))
        },
    )
    .await
}

struct Marker {
    file: File,
    value: String,
}

impl Marker {
    fn open(directory: &Directory, name: &str) -> io::Result<Self> {
        let file = directory.open_regular(name)?;
        let value = read_record_from_handle(&file)?;
        Ok(Self { file, value })
    }

    fn matches(&self, other: &Self) -> io::Result<bool> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let a = self.file.metadata()?;
            let b = other.file.metadata()?;
            if (a.dev(), a.ino()) != (b.dev(), b.ino()) {
                return Ok(false);
            }
        }
        // On Windows both handles deny write/delete sharing. On Unix an
        // in-place edit may be possible, so re-read the exact held file.
        Ok(self.value == other.value && read_record_from_handle(&self.file)? == self.value)
    }
}

struct LinkPins {
    source: Directory,
    metadata: Directory,
    target: Directory,
    markers: [Marker; 4],
}

impl LinkPins {
    fn open(root: &Path, id: &str, path: &str) -> io::Result<Self> {
        if !safe_segment(id) {
            return Err(unavailable());
        }
        let source = Directory::project(root)?;
        let metadata = source.subdir(".git")?.subdir("worktrees")?.subdir(id)?;
        let target = Directory::project(Path::new(path))?;
        let markers = [
            Marker::open(&metadata, "commondir")?,
            Marker::open(&metadata, "gitdir")?,
            Marker::open(&target, ".git")?,
            Marker::open(&metadata, "HEAD")?,
        ];
        Ok(Self {
            source,
            metadata,
            target,
            markers,
        })
    }

    fn names_still_match(&self, other: &Self) -> io::Result<bool> {
        if !self.source.same_directory(&other.source)?
            || !self.metadata.same_directory(&other.metadata)?
            || !self.target.same_directory(&other.target)?
        {
            return Ok(false);
        }
        for (marker, observed) in self.markers.iter().zip(&other.markers) {
            if !marker.matches(observed)? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn verify(&self, root: &Path, id: &str, path: &str) -> io::Result<()> {
        let [common, forward, reverse, head] = &self.markers;
        let admin = root.join(".git").join("worktrees").join(id);
        let target = Path::new(path);
        let pointer = reverse
            .value
            .strip_prefix("gitdir: ")
            .ok_or_else(unavailable)?;
        if resolve_reference(&admin, &common.value)? != root.join(".git")
            || resolve_reference(&admin, &forward.value)? != target.join(".git")
            || resolve_reference(target, pointer)? != admin
            || !valid_worktree_head(&head.value)
            || !self.names_still_match(&Self::open(root, id, path)?)?
        {
            return Err(unavailable());
        }
        // A later rename on Unix is still possible; this is a fresh check,
        // not an exclusive Git lock over other programs.
        Ok(())
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum GitCheckout {
    Branch { name: String },
    Detached { short: String },
}

fn parse_checkout(head: &str) -> io::Result<GitCheckout> {
    if let Some(name) = head.strip_prefix("ref: refs/heads/") {
        // This is a conservative display subset of git-check-ref-format.
        // Never echo raw HEAD contents or ambiguous directional text.
        if name.len() <= 1024
            && name != "@"
            && !name.starts_with('-')
            && !name.ends_with('.')
            && !name.contains("..")
            && !name.contains("@{")
            && !name.chars().any(|c| {
                c.is_control()
                    || c.is_whitespace()
                    || matches!(
                        c,
                        '~' | '^' | ':' | '?' | '*' | '[' | '\\' | '\u{061c}' | '\u{200e}'
                            | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
                    )
            })
            && name.split('/').all(|segment| {
                !segment.is_empty() && !segment.starts_with('.') && !segment.ends_with(".lock")
            })
        {
            return Ok(GitCheckout::Branch {
                name: name.to_owned(),
            });
        }
    } else if matches!(head.len(), 40 | 64)
        && head.bytes().all(|byte| byte.is_ascii_hexdigit())
        && head.bytes().any(|byte| byte != b'0')
    {
        return Ok(GitCheckout::Detached {
            short: head[..12].to_ascii_lowercase(),
        });
    }
    Err(unavailable())
}

fn selected_checkout(
    project: &Path,
    allow_linked_home: impl Fn(&Path) -> bool,
) -> io::Result<GitCheckout> {
    let selected = Directory::project(project)?;
    if let Ok(admin) = selected.subdir(".git") {
        // No guessed ancestor repo, bare repo, explicit Git environment or git executable.
        // Only standard local metadata in the added checkout.
        admin.subdir("objects")?;
        admin.subdir("refs")?;
        let head = Marker::open(&admin, "HEAD")?;
        let observed = Directory::project(project)?;
        let observed_git = observed.subdir(".git")?;
        if !selected.same_directory(&observed)?
            || !admin.same_directory(&observed_git)?
            || !head.matches(&Marker::open(&observed_git, "HEAD")?)?
        {
            return Err(unavailable());
        }
        return parse_checkout(&head.value);
    }

    // Only linked worktrees of another already-added checkout. Reject submodules
    // and arbitrary, network, or unregistered gitdir pointers before opening them.
    let marker = Marker::open(&selected, ".git")?;
    let reference = marker
        .value
        .strip_prefix("gitdir: ")
        .ok_or_else(unavailable)?;
    let admin = resolve_reference(project, reference)?;
    let id = admin
        .file_name()
        .and_then(|part| part.to_str())
        .filter(|id| safe_segment(id))
        .ok_or_else(unavailable)?;
    let root = admin
        .parent()
        .filter(|parent| parent.file_name().and_then(|name| name.to_str()) == Some("worktrees"))
        .and_then(Path::parent)
        .filter(|parent| parent.file_name().and_then(|name| name.to_str()) == Some(".git"))
        .and_then(Path::parent)
        .filter(|root| *root != project && allow_linked_home(root))
        .ok_or_else(unavailable)?;
    let path = project.to_str().ok_or_else(unavailable)?;
    let pins = LinkPins::open(root, id, path)?;
    if !selected.same_directory(&pins.target)? || !marker.matches(&pins.markers[2])? {
        return Err(unavailable());
    }
    pins.verify(root, id, path)?;
    if !allow_linked_home(root) {
        return Err(unavailable());
    }
    parse_checkout(&pins.markers[3].value)
}

#[tauri::command]
pub(crate) async fn read_project_git_checkout(
    workspace_path: String,
    app: AppHandle,
) -> Result<GitCheckout, AppError> {
    run_blocking(
        "проверки текущей ветки Git",
        "project_checkout_failed",
        "Не удалось определить ветку Git в текущей папке",
        move || {
            let state = app.state::<SettingsState>();
            let allowed = |path: &Path| {
                path.to_str().is_some_and(|path| {
                    state
                        .committed_snapshot()
                        .is_some_and(|settings| allowed_project(&settings, path))
                })
            };
            let project = Path::new(&workspace_path);
            let failure = || "Текущая ветка Git недоступна".to_owned();
            if !allowed(project) {
                return Err(failure());
            }
            let checkout = selected_checkout(project, allowed).map_err(|_| failure())?;
            if !allowed(project) {
                return Err(failure());
            }
            Ok(checkout)
        },
    )
    .await
}

fn prepare_add(
    settings: &mut AppSettings,
    workspace_path: &str,
    worktree_id: &str,
    path: &str,
    persist: impl FnOnce(&AppSettings) -> Result<(), String>,
) -> Result<AddResult, String> {
    if !allowed_project(settings, workspace_path) {
        return Err("Исходный проект больше недоступен".to_owned());
    }
    let root = Path::new(workspace_path);
    let stale = |_| "Путь рабочей копии исчез или больше не связан с проектом".to_owned();
    let pins = LinkPins::open(root, worktree_id, path).map_err(stale)?;
    pins.verify(root, worktree_id, path).map_err(stale)?;
    // The verified target is already an exact no-link absolute path.
    // Do not canonicalize an unpinned future occupant of this pathname.
    let key = lexical_path_key(path);
    let known = settings
        .recent_workspaces
        .iter()
        .find(|entry| path_key(entry) == key);
    let hidden = settings
        .hidden_workspaces
        .iter()
        .any(|entry| path_key(entry) == key);
    if let Some(known) = known.filter(|_| !hidden) {
        return Ok(AddResult::AlreadyAdded {
            registration: registration(settings, key, known.clone()),
        });
    }
    if known.is_none() && settings.recent_workspaces.len() >= crate::MAX_RECENT_WORKSPACES {
        return Ok(AddResult::LimitReached);
    }
    settings
        .recent_workspaces
        .retain(|entry| path_key(entry) != key);
    settings
        .hidden_workspaces
        .retain(|entry| path_key(entry) != key);
    settings.recent_workspaces.insert(0, path.to_owned());
    pins.verify(root, worktree_id, path).map_err(stale)?;
    persist(settings)?;
    drop(pins);
    Ok(AddResult::Added {
        registration: registration(settings, key, path.to_owned()),
    })
}

#[tauri::command]
pub(crate) async fn add_project_worktree(
    workspace_path: String,
    worktree_id: String,
    path: String,
    app: AppHandle,
) -> Result<AddResult, AppError> {
    run_blocking(
        "добавления рабочей копии Git",
        "project_worktree_add_failed",
        "Не удалось добавить рабочую копию Git",
        move || {
            let state = app.state::<SettingsState>();
            if state.committed_snapshot().is_none() {
                return Err("Сначала дождитесь загрузки настроек Desktop".to_owned());
            }
            with_settings_transaction(&app, &state, |transaction| {
                prepare_add(
                    transaction.candidate_mut(),
                    &workspace_path,
                    &worktree_id,
                    &path,
                    |settings| save_settings(&app, settings),
                )
            })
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
    fn selected_checkout_reads_branch_and_detached_without_writing() {
        let fixture = Fixture::new();
        let project = fixture.project();
        let admin = project.join(".git");
        fs::create_dir_all(admin.join("objects")).unwrap();
        fs::create_dir(admin.join("refs")).unwrap();
        let files = admin.join("HEAD");
        let text = "ref: refs/heads/проверка/UI\n";
        fs::write(&files, text).unwrap();
        assert_eq!(
            selected_checkout(&project, |_| false).unwrap(),
            GitCheckout::Branch {
                name: "проверка/UI".to_owned()
            }
        );
        assert_eq!(fs::read_to_string(&files).unwrap(), text);
        let text = "0123456789abcdef0123456789abcdef01234567\r\n";
        fs::write(&files, text).unwrap();
        assert_eq!(
            selected_checkout(&project, |_| false).unwrap(),
            GitCheckout::Detached {
                short: "0123456789ab".to_owned()
            }
        );
        assert_eq!(fs::read_to_string(&files).unwrap(), text);
        let nested = project.join("src");
        fs::create_dir(&nested).unwrap();
        assert!(selected_checkout(&nested, |_| true).is_err());
    }

    #[test]
    fn selected_checkout_requires_a_still_registered_bidirectional_link() {
        for relative in [true, false] {
            let fixture = Fixture::new();
            fixture.init(relative);
            let project = fixture.project();
            let target = fixture.target();
            assert!(selected_checkout(&target, |_| false).is_err());
            assert!(selected_checkout(&target, |root| root != project).is_err());
            assert_eq!(
                selected_checkout(&target, |root| root == project).unwrap(),
                GitCheckout::Branch {
                    name: "fix/UI".to_owned()
                }
            );
            let allowed = |root: &Path| root == project;
            let lost = std::cell::Cell::new(false);
            let read = selected_checkout(&target, |root| allowed(root) && !lost.replace(true));
            assert!(read.is_err());
            assert_eq!(
                fs::read_to_string(fixture.admin().join("HEAD")).unwrap(),
                "ref: refs/heads/fix/UI\n"
            );
            fs::write(fixture.admin().join("gitdir"), "different/.git\n").unwrap();
            assert!(selected_checkout(&target, allowed).is_err());
        }
    }

    #[test]
    fn refuses_unsupported_or_misleading_head_forms() {
        for head in [
            "ref: refs/tags/not-a-branch",
            "ref: refs/heads/",
            "ref: refs/heads/fix//thing",
            "ref: refs/heads/../elsewhere",
            "ref: refs/heads/cat.lock/test",
            "ref: refs/heads/left\u{202e}right",
            "ref: refs/heads/ref@{1}",
            "ref: refs/heads/deceptive other",
            "ref: refs/heads/trailing.",
            "0000000000000000000000000000000000000000",
        ] {
            assert!(parse_checkout(head).is_err(), "unexpected display {head:?}");
        }
    }

    #[test]
    fn adds_verified_worktree_without_selecting_it_or_reordering_a_duplicate() {
        let fixture = Fixture::new();
        fixture.init(false);
        let source = fixture.project().into_os_string().into_string().unwrap();
        let target = fixture.target().into_os_string().into_string().unwrap();
        let marker = fs::read(fixture.target().join(".git")).unwrap();
        let mut settings = AppSettings {
            recent_workspaces: vec![source.clone()],
            last_workspace: Some(source.clone()),
            ..AppSettings::default()
        };
        assert!(matches!(
            prepare_add(&mut settings, &source, "selected", &target, |_| Ok(())),
            Ok(AddResult::Added { .. })
        ));
        assert_eq!(settings.last_workspace.as_deref(), Some(source.as_str()));
        assert_eq!(
            settings.recent_workspaces,
            vec![target.clone(), source.clone()]
        );
        settings.recent_workspaces.swap(0, 1);
        assert!(matches!(
            prepare_add(&mut settings, &source, "selected", &target, |_| panic!(
                "duplicate write"
            )),
            Ok(AddResult::AlreadyAdded { .. })
        ));
        assert_eq!(
            settings.recent_workspaces,
            vec![source.clone(), target.clone()]
        );
        assert_eq!(fs::read(fixture.target().join(".git")).unwrap(), marker);
        fs::remove_file(fixture.target().join(".git")).unwrap();
        assert!(
            prepare_add(&mut settings, &source, "selected", &target, |_| panic!(
                "stale write"
            ))
            .is_err()
        );
        assert_eq!(settings.recent_workspaces, vec![source, target]);
    }

    #[test]
    fn worktree_add_preserves_full_list_and_refuses_a_removed_source_or_stale_path() {
        let fixture = Fixture::new();
        fixture.init(true);
        let source = fixture.project().into_os_string().into_string().unwrap();
        let target = fixture.target().into_os_string().into_string().unwrap();
        let mut recent = vec![source.clone()];
        recent.extend((1..crate::MAX_RECENT_WORKSPACES).map(|i| format!("{source}/entry-{i}")));
        let mut settings = AppSettings {
            recent_workspaces: recent.clone(),
            ..AppSettings::default()
        };
        assert!(matches!(
            prepare_add(&mut settings, &source, "selected", &target, |_| panic!(
                "limit write"
            )),
            Ok(AddResult::LimitReached)
        ));
        assert!(
            prepare_add(&mut settings, &source, "selected", &source, |_| panic!(
                "stale write"
            ))
            .is_err()
        );
        assert_eq!(settings.recent_workspaces, recent);
        settings.hidden_workspaces.push(source.clone());
        assert!(
            prepare_add(&mut settings, &source, "selected", &target, |_| panic!(
                "stale write"
            ))
            .is_err()
        );
        assert_eq!(settings.recent_workspaces, recent);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_replaced_worktree_even_if_the_new_folder_copies_the_git_marker() {
        let fixture = Fixture::new();
        fixture.init(false);
        let source = fixture.project();
        let target = fixture.target();
        let path = target.to_str().unwrap();
        let pins = LinkPins::open(&source, "selected", path).unwrap();
        let original = fixture.0.join("original folder");
        fs::rename(&target, &original).unwrap();
        fs::create_dir(&target).unwrap();
        fs::copy(original.join(".git"), target.join(".git")).unwrap();
        assert!(confirm(&source, "selected", path).is_ok());
        assert!(pins.verify(&source, "selected", path).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_marker_replacement_with_the_same_contents_after_pin() {
        let fixture = Fixture::new();
        fixture.init(false);
        let source = fixture.project();
        let target = fixture.target();
        let path = target.to_str().unwrap();
        let pins = LinkPins::open(&source, "selected", path).unwrap();
        let marker = target.join(".git");
        let value = fs::read(&marker).unwrap();
        fs::remove_file(&marker).unwrap();
        fs::write(&marker, value).unwrap();
        assert!(confirm(&source, "selected", path).is_ok());
        assert!(pins.verify(&source, "selected", path).is_err());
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
