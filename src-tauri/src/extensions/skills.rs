//! File skills only. Provenance is kept in Desktop data, never in the skill or project.
use super::{
    checked_dir, digest, fetch, read_limited, safe_name, write_atomic, Context, Item, Request,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs,
    io::{ErrorKind, Write},
    path::{Component, Path, PathBuf},
    time::{Duration, Instant},
};

const MANIFEST: &str = "SKILL.md";
const MAX_MANIFEST: u64 = 512 * 1024;
const MAX_FILE: u64 = 8 * 1024 * 1024;
const MAX_BYTES: u64 = 32 * 1024 * 1024;
const MAX_ENTRIES: usize = 512;
const MAX_DEPTH: usize = 16;
const LOCAL: &str = "local";
// The replacement transaction below only handles ordinary unwinding. It
// cannot recover a process kill/power loss between moving live and backup.
// Keep it unavailable until a tested durable journal and recovery exist.
const DURABLE_REPLACE_SUPPORTED: bool = false;
type Result<T, E = String> = std::result::Result<T, E>;

fn io(error: std::io::Error) -> String {
    match error.kind() {
        ErrorKind::AlreadyExists => "conflict",
        ErrorKind::NotFound => "missing",
        ErrorKind::PermissionDenied => "permission",
        _ => "failed",
    }
    .into()
}

// Check components before joining on either platform, including NTFS streams and devices.
fn portable(part: &str) -> bool {
    let stem = part
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    !part.is_empty()
        && part.len() <= 240
        && !part.ends_with(['.', ' '])
        && !part
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        && !matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
        && !["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(prefix).is_some_and(|s| {
                matches!(
                    s,
                    "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        })
        && !part.eq_ignore_ascii_case(".git")
}

fn valid_name(name: &str) -> bool {
    safe_name(name) && portable(name)
}

fn metadata(path: &Path) -> Result<Option<fs::Metadata>> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(io(e)),
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err("unsafe".into());
        }
    }
    if !(meta.is_dir() || meta.is_file()) {
        return Err("unsafe".into());
    }
    Ok(Some(meta))
}

fn directory(path: &Path) -> Result<bool> {
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("unsafe".into());
    }
    #[cfg(windows)]
    if !matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
    {
        return Err("unsafe".into());
    }
    let mut current = PathBuf::new();
    for component in path.components() {
        current.push(component);
        if matches!(component, Component::Prefix(_)) {
            continue;
        }
        match metadata(&current)? {
            Some(m) if m.is_dir() => (),
            None => return Ok(false),
            _ => return Err("unsafe".into()),
        }
    }
    Ok(true)
}

#[derive(Default)]
struct Tree {
    files: BTreeMap<String, (bool, String)>,
    document: String,
    fields: Value,
    hash: String,
}

fn frontmatter(document: &str) -> Result<Value> {
    let text = document.trim_start_matches('\u{feff}');
    let mut lines = text.split_inclusive('\n');
    let delimiter = lines.next().ok_or("invalid")?;
    if delimiter.trim_end() != "---" {
        return Err("invalid".into());
    }
    let start = delimiter.len();
    let mut end = start;
    for line in lines {
        if line.trim_end() == "---" {
            let options = serde_saphyr::options! { budget: serde_saphyr::budget! { max_anchors: 0, max_aliases: 0, max_depth: 16 } };
            return serde_saphyr::from_str_with_options(&text[start..end], options)
                .map_err(|_| "invalid".into());
        }
        end += line.len();
        if end - start > 64 * 1024 {
            break;
        }
    }
    Err("invalid".into())
}

fn create_file(path: &Path, bytes: &[u8], executable: bool) -> Result<()> {
    let mut options = fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(if executable { 0o700 } else { 0o600 });
    }
    #[cfg(not(unix))]
    let _ = executable;
    let mut file = options.open(path).map_err(io)?;
    file.write_all(bytes).map_err(io)?;
    file.sync_all().map_err(io)
}

impl Tree {
    fn read(path: &Path, destination: Option<&Path>, budget: &mut u64) -> Result<Self> {
        if !directory(path)? || !metadata(&path.join(MANIFEST))?.is_some_and(|m| m.is_file()) {
            return Err("missing".into());
        }
        let mut tree = Self::default();
        let mut remaining = MAX_BYTES.min(*budget);
        let before = remaining;
        let result = tree.walk(path, "", destination, &mut remaining, 0);
        *budget -= before - remaining;
        result?;
        tree.fields = frontmatter(&tree.document)?;
        tree.hash = digest(&serde_json::to_vec(&tree.files).map_err(|_| "failed")?);
        Ok(tree)
    }

    fn load(path: &Path) -> Result<Self> {
        let mut budget = MAX_BYTES;
        Self::read(path, None, &mut budget)
    }

    fn walk(
        &mut self,
        dir: &Path,
        prefix: &str,
        destination: Option<&Path>,
        remaining: &mut u64,
        depth: usize,
    ) -> Result<()> {
        if depth > MAX_DEPTH {
            return Err("unsupported".into());
        }
        for entry in fs::read_dir(dir).map_err(io)? {
            let entry = entry.map_err(io)?;
            let name = entry.file_name().into_string().map_err(|_| "unsafe")?;
            if !portable(&name) {
                return Err("unsafe".into());
            }
            if self.files.len() >= MAX_ENTRIES {
                return Err("unsupported".into());
            }
            let path = entry.path();
            let rel = format!("{prefix}{name}");
            let output = destination.map(|root| root.join(&name));
            let meta = metadata(&path)?.ok_or("missing")?;
            if meta.is_dir() {
                if let Some(to) = &output {
                    fs::create_dir(to).map_err(io)?;
                }
                self.files.insert(format!("{rel}/"), (false, String::new()));
                self.walk(
                    &path,
                    &format!("{rel}/"),
                    output.as_deref(),
                    remaining,
                    depth + 1,
                )?;
                continue;
            }
            #[cfg(unix)]
            let executable = {
                use std::os::unix::fs::MetadataExt;
                if meta.nlink() != 1 {
                    return Err("unsafe".into());
                }
                meta.mode() & 0o111 != 0
            };
            #[cfg(not(unix))]
            let executable = false;
            let limit = (*remaining).min(if rel == MANIFEST {
                MAX_MANIFEST
            } else {
                MAX_FILE
            });
            if meta.len() > limit {
                return Err("unsupported".into());
            }
            let bytes = read_limited(&path, limit)?;
            *remaining -= bytes.len() as u64;
            if let Some(to) = output {
                create_file(&to, &bytes, executable)?;
            }
            self.files.insert(rel.clone(), (executable, digest(&bytes)));
            if rel == MANIFEST {
                self.document = String::from_utf8(bytes).map_err(|_| "invalid")?;
            }
        }
        Ok(())
    }

    fn name(&self) -> Result<&str> {
        self.fields["name"]
            .as_str()
            .filter(|n| valid_name(n))
            .ok_or_else(|| "invalid".into())
    }

    fn field(&self, key: &str) -> String {
        for field in [&self.fields[key], &self.fields["metadata"][key]] {
            match field {
                Value::String(value) => return value.chars().take(1024).collect(),
                Value::Number(value) => return value.to_string(),
                _ => continue,
            }
        }
        String::new()
    }

    fn protect(&self, replacement: &Self, local: bool) -> Result<()> {
        for (path, (exec, _)) in &self.files {
            let file = path
                .rsplit('/')
                .next()
                .unwrap_or_default()
                .to_ascii_lowercase();
            // Windows does not retain Git mode bits. Don't assume an extensionless file is disposable.
            let protected = local
                || *exec
                || (cfg!(windows) && !file.contains('.'))
                || ["license", "licence", "copying", "notice", "copyright"]
                    .iter()
                    .any(|s| file.starts_with(s))
                || path.split('/').any(|p| matches!(p, "scripts" | "bin"))
                || matches!(
                    file.rsplit('.').next(),
                    Some("exe" | "bat" | "cmd" | "ps1" | "sh" | "py")
                );
            if protected
                && !replacement
                    .files
                    .get(path)
                    .is_some_and(|(new_exec, _)| !*exec || *new_exec)
            {
                return Err("modified".into());
            }
        }
        Ok(())
    }
}

struct Github<'a> {
    repo: String,
    reference: &'a str,
    path: &'a str,
    started: Instant,
}

fn sha(value: &Value) -> Result<&str> {
    value["sha"]
        .as_str()
        .filter(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(|| "network".into())
}

impl<'a> Github<'a> {
    fn parse(source: &'a str) -> Result<Self> {
        if source.len() > 1024 {
            return Err("invalid".into());
        }
        let mut parts = source
            .strip_prefix("https://github.com/")
            .ok_or("invalid")?
            .trim_end_matches('/')
            .splitn(5, '/');
        let owner = parts.next().ok_or("invalid")?;
        let repo = parts.next().ok_or("invalid")?;
        let (reference, path) = match parts.next() {
            None => ("HEAD", ""),
            Some("tree") => (
                parts.next().ok_or("invalid")?,
                parts.next().unwrap_or_default(),
            ),
            _ => return Err("invalid".into()),
        };
        if ![owner, repo, reference].into_iter().all(valid_name)
            || (!path.is_empty()
                && (!path.split('/').all(|s| {
                    portable(s)
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
                }) || path.split('/').count() > MAX_DEPTH))
        {
            return Err("invalid".into());
        }
        Ok(Self {
            repo: format!("{owner}/{repo}"),
            reference,
            path,
            started: Instant::now(),
        })
    }

    fn get(&self, url: &str, limit: usize) -> Result<Vec<u8>> {
        if self.started.elapsed() > Duration::from_secs(90) {
            return Err("timeout".into());
        }
        fetch(url, limit)
    }

    fn api(&self, endpoint: &str) -> Result<Value> {
        let url = format!("https://api.github.com/repos/{}/{endpoint}", self.repo);
        serde_json::from_slice(&self.get(&url, 2 * 1024 * 1024)?).map_err(|_| "network".into())
    }

    fn latest(&self) -> Result<String> {
        let mut query = format!("commits?per_page=1&sha={}", self.reference);
        if !self.path.is_empty() {
            query.push_str("&path=");
            query.push_str(self.path);
        }
        let commits = self.api(&query)?;
        Ok(sha(commits.get(0).ok_or("missing")?)?.into())
    }

    fn entries(&self, id: &str, recursive: bool) -> Result<Vec<Value>> {
        let suffix = if recursive { "?recursive=1" } else { "" };
        let mut response = self.api(&format!("git/trees/{id}{suffix}"))?;
        if response["truncated"] != false {
            return Err("unsupported".into());
        }
        response["tree"]
            .as_array_mut()
            .map(std::mem::take)
            .ok_or_else(|| "network".into())
    }

    // Descend one level at a time: never fetch a recursive listing of an entire monorepo.
    fn download(&self, commit: &str, dir: &Path) -> Result<Tree> {
        let mut id = commit.to_owned();
        for part in self.path.split('/').filter(|s| !s.is_empty()) {
            let entries = self.entries(&id, false)?;
            let child = entries
                .iter()
                .find(|e| e["path"] == part && e["mode"] == "040000")
                .ok_or("missing")?;
            id = sha(child)?.into();
        }
        let entries = self.entries(&id, true)?;
        if entries.len() > MAX_ENTRIES || !entries.iter().any(|e| e["path"] == MANIFEST) {
            return Err("invalid".into());
        }
        let mut remaining = MAX_BYTES;
        let mut files = Vec::new();
        for entry in &entries {
            let path = entry["path"].as_str().ok_or("invalid")?;
            if !path.split('/').all(portable) || path.split('/').count() > MAX_DEPTH + 1 {
                return Err("unsafe".into());
            }
            let executable = match entry["mode"].as_str() {
                Some("040000") => continue,
                Some("100644") => false,
                Some("100755") => true,
                _ => return Err("unsafe".into()), // links, submodules, unknown file modes
            };
            let size = entry["size"].as_u64().ok_or("network")?;
            if size > MAX_FILE || (path == MANIFEST && size > MAX_MANIFEST) {
                return Err("unsupported".into());
            }
            remaining = remaining.checked_sub(size).ok_or("unsupported")?;
            files.push((path, executable, size as usize));
        }
        let base = format!("https://raw.githubusercontent.com/{}/{commit}", self.repo);
        for (path, executable, size) in files {
            let mut url = url::Url::parse(&base).map_err(|_| "invalid")?;
            url.path_segments_mut()
                .map_err(|_| "invalid")?
                .extend(self.path.split('/').filter(|p| !p.is_empty()))
                .extend(path.split('/'));
            let bytes = self.get(url.as_str(), size.max(1))?;
            if bytes.len() != size {
                return Err("network".into());
            }
            let target = dir.join(path);
            checked_dir(dir, target.parent().ok_or("unsafe")?)?;
            create_file(&target, &bytes, executable)?;
        }
        Tree::load(dir)
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Snapshot {
    hash: String,
    source: String,
    version: String,
}

impl Snapshot {
    fn local(tree: &Tree) -> Self {
        Self {
            hash: tree.hash.clone(),
            source: LOCAL.into(),
            version: tree.field("version"),
        }
    }
}

#[derive(Default, Serialize, Deserialize)]
struct State {
    current: Option<Snapshot>,
    previous: Option<Snapshot>,
}

struct Store {
    root: PathBuf,
    data: PathBuf,
}

impl Store {
    fn new(ctx: &Context, scope: &str) -> Result<Self> {
        let root = ctx.root(scope)?;
        Ok(Self {
            root,
            data: ctx.data.join(format!("skill-origins-{scope}")),
        })
    }

    fn folder(&self, enabled: bool) -> PathBuf {
        self.root
            .join(if enabled { "skills" } else { "skills-disabled" })
    }

    fn state_file(&self, name: &str) -> PathBuf {
        self.data.join(format!("{}.json", digest(name.as_bytes())))
    }

    fn state(&self, name: &str) -> Result<State> {
        let path = self.state_file(name);
        if !directory(&self.data)? || metadata(&path)?.is_none() {
            return Ok(State::default());
        }
        let state: State =
            serde_json::from_slice(&read_limited(&path, 16 * 1024)?).map_err(|_| "invalid")?;
        for snapshot in state.current.iter().chain(&state.previous) {
            if snapshot.source != LOCAL {
                Github::parse(&snapshot.source)?;
            }
        }
        Ok(state)
    }

    fn save(&self, name: &str, state: &State) -> Result<()> {
        directory(&self.data)?;
        write_atomic(
            &self.state_file(name),
            &serde_json::to_vec(state).map_err(|_| "failed")?,
        )
    }

    fn describe(
        &self,
        scope: &str,
        name: &str,
        enabled: bool,
        tree: &Tree,
        state: &State,
    ) -> Result<Item> {
        let current = &state.current;
        let modified = current.as_ref().is_some_and(|s| s.hash != tree.hash);
        let source = current.as_ref().map_or(LOCAL, |s| s.source.as_str());
        let mut actions = vec!["detail", if enabled { "disable" } else { "enable" }];
        if source != LOCAL {
            actions.push("check");
        }
        if !modified {
            actions.push("track");
            if DURABLE_REPLACE_SUPPORTED {
                actions.push("remove");
                if source != LOCAL {
                    actions.push("update");
                }
                if state.previous.is_some() && current.is_some() {
                    actions.push("rollback");
                }
            }
        }
        let revision = digest(
            &serde_json::to_vec(&(name, scope, enabled, &tree.hash, state))
                .map_err(|_| "failed")?,
        );
        Ok(Item {
            kind: "skill".into(),
            name: name.into(),
            scope: scope.into(),
            enabled,
            revision,
            modified,
            source: source.into(),
            version: current
                .as_ref()
                .map_or_else(|| tree.field("version"), |s| s.version.clone()),
            description: tree.field("description"),
            author: tree.field("author"),
            actions: actions.into_iter().map(String::from).collect(),
            issue: if modified {
                "modified".into()
            } else {
                String::new()
            },
            ..Item::default()
        })
    }
}

pub(super) fn list(ctx: &Context, scope: &str) -> Result<Vec<Item>> {
    let store = Store::new(ctx, scope)?;
    let mut items = BTreeMap::<String, Item>::new();
    let mut budget = 256 * 1024 * 1024;
    for enabled in [true, false] {
        let folder = store.folder(enabled);
        if !directory(&folder)? {
            continue;
        }
        for (index, entry) in fs::read_dir(folder).map_err(io)?.enumerate() {
            if index >= 1024 {
                return Err("unsupported".into());
            }
            let entry = entry.map_err(io)?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if !valid_name(&name) {
                continue;
            }
            if entry.file_type().map_err(io)?.is_file() {
                continue;
            }
            let key = name.to_ascii_lowercase();
            let result = Tree::read(&entry.path(), None, &mut budget).and_then(|tree| {
                let state = store.state(&name)?;
                store.describe(scope, &name, enabled, &tree, &state)
            });
            let mut item = match result {
                Ok(item) => item,
                Err(issue) if issue == "missing" => continue,
                Err(issue) => Item {
                    name,
                    kind: "skill".into(),
                    enabled,
                    scope: scope.into(),
                    issue,
                    modified: true,
                    ..Item::default()
                },
            };
            if items.contains_key(&key) {
                item.issue = "conflict".into();
                item.actions.clear();
                item.modified = true;
            }
            items.insert(key, item);
        }
    }
    Ok(items.into_values().collect())
}

fn move_directory(from: &Path, to: &Path) -> Result<()> {
    if !directory(from)? {
        return Err("missing".into());
    }
    if !directory(to.parent().ok_or("unsafe")?)? || metadata(to)?.is_some() {
        return Err("conflict".into());
    }
    #[cfg(target_os = "linux")]
    {
        use rustix::fs::{renameat_with, RenameFlags, CWD};
        renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE).map_err(|e| io(e.into()))
    }
    #[cfg(not(target_os = "linux"))]
    fs::rename(from, to).map_err(io)
}

// Stage on the destination volume. Keep the recovery directory if an external
// writer prevents reversing a rename; never delete the user's only copy.
struct Transaction {
    work: Option<tempfile::TempDir>,
    moves: Vec<(PathBuf, PathBuf)>,
}

impl Transaction {
    fn new(store: &Store) -> Result<Self> {
        if !directory(&store.root)? {
            fs::create_dir_all(&store.root).map_err(io)?;
        }
        let work = tempfile::Builder::new()
            .prefix(".skill-")
            .tempdir_in(&store.root)
            .map_err(io)?;
        Ok(Self {
            work: Some(work),
            moves: Vec::new(),
        })
    }

    fn temp(&self, name: &str) -> PathBuf {
        self.work
            .as_ref()
            .expect("active transaction")
            .path()
            .join(name)
    }

    fn stage(&self) -> Result<PathBuf> {
        let path = self.temp("new");
        fs::create_dir(&path).map_err(io)?;
        Ok(path)
    }

    fn relocate(&mut self, from: &Path, to: &Path, hash: &str) -> Result<()> {
        move_directory(from, to)?;
        self.moves.push((from.into(), to.into()));
        if Tree::load(to)?.hash != hash {
            return Err("modified".into());
        }
        Ok(())
    }

    fn commit(mut self) {
        self.moves.clear();
    }
}

impl Drop for Transaction {
    fn drop(&mut self) {
        for (from, to) in self.moves.iter().rev() {
            if move_directory(to, from).is_err() {
                if let Some(work) = self.work.take() {
                    let _ = work.keep();
                }
                break;
            }
        }
    }
}

fn install(store: &Store, r: &Request) -> Result<Item> {
    let mut tx = Transaction::new(store)?;
    let stage = tx.stage()?;
    let (tree, snapshot) = match r.source.as_str() {
        "github" => {
            let remote = Github::parse(&r.value)?;
            let version = remote.latest()?;
            if !r.version.is_empty() && r.version != version {
                return Err("conflict".into());
            }
            let tree = remote.download(&version, &stage)?;
            let current = Snapshot {
                hash: tree.hash.clone(),
                source: r.value.clone(),
                version,
            };
            (tree, current)
        }
        LOCAL => {
            let path = Path::new(&r.value);
            if stage.starts_with(path) {
                return Err("unsafe".into());
            }
            let mut budget = MAX_BYTES;
            let tree = Tree::read(path, Some(&stage), &mut budget)?;
            let current = Snapshot::local(&tree);
            (tree, current)
        }
        _ => return Err("invalid".into()),
    };
    let name = tree.name()?;
    if !r.name.is_empty() && r.name != name {
        return Err("invalid".into());
    }
    for enabled in [true, false] {
        let folder = store.folder(enabled);
        if directory(&folder)? {
            for (index, entry) in fs::read_dir(&folder).map_err(io)?.enumerate() {
                if index >= 1024 {
                    return Err("unsupported".into());
                }
                if entry
                    .map_err(io)?
                    .file_name()
                    .to_string_lossy()
                    .eq_ignore_ascii_case(name)
                {
                    return Err("conflict".into());
                }
            }
        }
    }
    let mut state = store.state(name)?;
    // A prior removed installation is a separate generation. Its backup or
    // orphaned origin is recovery material, not a rollback target for an
    // unrelated new skill with the same name. Do not overwrite or adopt it.
    let backups = store.root.join("skills-backup");
    if state.current.is_some()
        || state.previous.is_some()
        || (directory(&backups)? && metadata(&backups.join(name))?.is_some())
    {
        return Err("conflict".into());
    }
    state.current = Some(snapshot);
    let folder = store.folder(true);
    checked_dir(&store.root, &folder)?;
    tx.relocate(&stage, &folder.join(name), &tree.hash)?;
    let result = store.describe(&r.scope, name, true, &tree, &state)?;
    store.save(name, &state)?;
    tx.commit();
    Ok(result)
}

fn replace(store: &Store, r: &Request, item: &Item, tree: &Tree, mut state: State) -> Result<Item> {
    if !DURABLE_REPLACE_SUPPORTED {
        return Err("unsupported".into());
    }
    let name = &item.name;
    let mut tx = Transaction::new(store)?;
    let live = store.folder(item.enabled).join(name);
    let backups = store.root.join("skills-backup");
    checked_dir(&store.root, &backups)?;
    let backup = backups.join(name);
    let previous = tx.temp("previous");
    let staged = if r.op == "update" {
        let remote = Github::parse(&item.source)?;
        let version = remote.latest()?;
        if version == item.version
            || ((!r.version.is_empty() || item.version.starts_with("local:"))
                && version != r.version)
        {
            return Err("conflict".into());
        }
        let stage = tx.stage()?;
        let next = remote.download(&version, &stage)?;
        if next.name()? != tree.name()? {
            return Err("conflict".into());
        }
        tree.protect(&next, item.version.starts_with("local:"))?;
        let snapshot = Snapshot {
            hash: next.hash.clone(),
            source: item.source.clone(),
            version,
        };
        Some((stage, next, snapshot))
    } else {
        None
    };
    if let Some(old) = &state.previous {
        tx.relocate(&backup, &previous, &old.hash)?;
    }
    tx.relocate(&live, &backup, &tree.hash)?;
    let old = state
        .current
        .take()
        .unwrap_or_else(|| Snapshot::local(tree));
    let incoming = if r.op == "rollback" {
        Some((
            previous.clone(),
            Tree::load(&previous)?,
            state.previous.take().ok_or("missing")?,
        ))
    } else {
        staged
    };
    state.previous = Some(old);
    let result = if let Some((from, next, snapshot)) = incoming {
        tx.relocate(&from, &live, &snapshot.hash)?;
        state.current = Some(snapshot);
        store.describe(&r.scope, name, item.enabled, &next, &state)?
    } else {
        if r.op != "remove" {
            return Err("unsupported".into());
        }
        let mut removed = item.clone();
        removed.enabled = false;
        removed.actions.clear();
        removed
    };
    store.save(name, &state)?;
    tx.commit();
    Ok(result)
}

pub(super) fn act(ctx: &Context, r: &Request, item: Option<&Item>) -> Result<Item> {
    let store = Store::new(ctx, &r.scope)?;
    if r.op == "install" {
        if item.is_some() {
            return Err("conflict".into());
        }
        return install(&store, r);
    }
    let item = item.ok_or("missing")?;
    if !valid_name(&item.name) || item.name != r.name || item.scope != r.scope {
        return Err("invalid".into());
    }
    let live = store.folder(item.enabled).join(&item.name);
    let tree = Tree::load(&live)?;
    let mut state = store.state(&item.name)?;
    let mut current = store.describe(&r.scope, &item.name, item.enabled, &tree, &state)?;
    if current.revision != item.revision {
        return Err("conflict".into());
    }
    if !current.actions.contains(&r.op) || !item.actions.contains(&r.op) {
        return Err(if current.modified {
            "modified"
        } else {
            "unsupported"
        }
        .into());
    }
    match r.op.as_str() {
        "detail" => current.detail = tree.document,
        "check" => current.latest = Github::parse(&current.source)?.latest()?,
        "enable" | "disable" => {
            let target = store.folder(!item.enabled);
            checked_dir(&store.root, &target)?;
            let mut tx = Transaction::new(&store)?;
            tx.relocate(&live, &target.join(&item.name), &tree.hash)?;
            current = store.describe(&r.scope, &item.name, !item.enabled, &tree, &state)?;
            tx.commit();
        }
        "track" => {
            let remote = Github::parse(&r.value)?;
            let latest = remote.latest()?;
            let tx = Transaction::new(&store)?;
            let upstream = remote.download(&latest, &tx.stage()?)?;
            if upstream.name()? != tree.name()? {
                return Err("conflict".into());
            }
            if Tree::load(&live)?.hash != tree.hash {
                return Err("modified".into());
            }
            let version = if tree.hash == upstream.hash {
                latest.clone()
            } else {
                format!("local:{}", &tree.hash[..12])
            };
            state.current = Some(Snapshot {
                hash: tree.hash.clone(),
                source: r.value.clone(),
                version,
            });
            current = store.describe(&r.scope, &item.name, item.enabled, &tree, &state)?;
            current.latest = latest;
            store.save(&item.name, &state)?;
        }
        "remove" | "update" | "rollback" => return replace(&store, r, &current, &tree, state),
        _ => return Err("unsupported".into()),
    }
    Ok(current)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DOC: &str = "---\r\nname: example\r\ndescription: bundled tools\r\nmetadata:\r\n  author: Test\r\n  source: https://github.com/untrusted/repo\r\n---\r\nReview the input.";

    fn fixture() -> (tempfile::TempDir, Context, Request) {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let source = root.join("source");
        fs::create_dir(&source).unwrap();
        fs::write(source.join(MANIFEST), DOC).unwrap();
        fs::write(source.join("LICENSE"), "License").unwrap();
        create_file(&source.join("tool"), b"content", true).unwrap();
        let ctx = Context {
            agent: root.join("agent"),
            agent_raw: root.join("agent"),
            runtime_version: "omp/19.8.14".into(),
            project: None,
            project_raw: None,
            data: root.join("data"),
            env: Default::default(),
            executable: String::new(),
        };
        let request = Request {
            op: "install".into(),
            scope: "user".into(),
            source: LOCAL.into(),
            value: source.to_str().unwrap().into(),
            ..Request::default()
        };
        (tmp, ctx, request)
    }

    #[test]
    fn ignores_untrusted_provenance_and_guards_all_files() {
        let (_tmp, ctx, mut r) = fixture();
        let first = act(&ctx, &r, None).unwrap();
        assert_eq!(first.name, "example");
        assert_eq!(first.author, "Test");
        assert!(!first.actions.iter().any(|a| a == "check"));
        assert_eq!(act(&ctx, &r, None).err().as_deref(), Some("conflict"));
        r.name = first.name.clone();
        r.op = "disable".into();
        let disabled = act(&ctx, &r, Some(&first)).unwrap();
        assert!(!ctx.agent.join("skills/example").exists());
        r.op = "enable".into();
        let active = act(&ctx, &r, Some(&disabled)).unwrap();
        let dir = ctx.agent.join("skills/example");
        assert_eq!(fs::read_to_string(dir.join("LICENSE")).unwrap(), "License");
        #[cfg(unix)]
        assert!(Tree::load(&dir).unwrap().files["tool"].0);
        fs::write(dir.join("tool"), "edited").unwrap();
        r.op = "remove".into();
        assert_eq!(
            act(&ctx, &r, Some(&active)).err().as_deref(),
            Some("conflict")
        );
        let changed = list(&ctx, "user").unwrap().pop().unwrap();
        assert!(changed.modified);
        assert_eq!(
            act(&ctx, &r, Some(&changed)).err().as_deref(),
            Some("modified")
        );
        assert_eq!(fs::read_to_string(dir.join("tool")).unwrap(), "edited");
    }

    #[test]
    fn multi_move_actions_are_not_admitted_without_durable_recovery() {
        let (_tmp, ctx, r) = fixture();
        let mut installed = act(&ctx, &r, None).unwrap();
        let original = fs::read(ctx.agent.join("skills/example/tool")).unwrap();
        for op in ["remove", "update", "rollback"] {
            assert!(!installed.actions.iter().any(|a| a == op));
            // Even a forged or stale row advertising the action cannot make
            // the filesystem adapter move the live directory.
            installed.actions.push(op.into());
            let action = Request {
                op: op.into(),
                name: installed.name.clone(),
                scope: r.scope.clone(),
                ..Request::default()
            };
            assert_eq!(
                act(&ctx, &action, Some(&installed)).err().as_deref(),
                Some("unsupported")
            );
            assert_eq!(
                fs::read(ctx.agent.join("skills/example/tool")).unwrap(),
                original
            );
            assert!(!ctx.agent.join("skills-backup").exists());
        }
    }

    #[test]
    fn removed_generation_and_orphan_backup_are_preserved() {
        let (_tmp, ctx, mut request) = fixture();
        let installed = act(&ctx, &request, None).unwrap();
        let store = Store::new(&ctx, "user").unwrap();
        let mut state = store.state(&installed.name).unwrap();
        let original = store.folder(true).join(&installed.name);
        let backups = store.root.join("skills-backup");
        fs::create_dir(&backups).unwrap();
        let backup = backups.join(&installed.name);
        fs::rename(&original, &backup).unwrap(); // fixture: pre-fix removal
        state.previous = state.current.take();
        store.save(&installed.name, &state).unwrap();
        let origin = fs::read(store.state_file(&installed.name)).unwrap();
        fs::write(Path::new(&request.value).join("tool"), "unrelated replacement").unwrap();
        request.name = installed.name.clone();
        assert_eq!(
            act(&ctx, &request, None).err().as_deref(),
            Some("conflict")
        );
        assert!(!original.exists());
        assert_eq!(fs::read(backup.join("tool")).unwrap(), b"content");
        assert_eq!(fs::read(store.state_file(&installed.name)).unwrap(), origin);

        // A backup without Desktop state is recovery material too.
        fs::remove_file(store.state_file(&installed.name)).unwrap();
        assert_eq!(
            act(&ctx, &request, None).err().as_deref(),
            Some("conflict")
        );
        assert!(!original.exists());
        assert_eq!(fs::read(backup.join("tool")).unwrap(), b"content");
    }

    #[test]
    fn rejects_nonportable_paths_and_ambiguous_origins() {
        for path in [
            "..",
            "CON.txt",
            "nul",
            "COM1",
            "a:b",
            "a\\b",
            "LPT².log",
            "file. ",
        ] {
            assert!(!portable(path));
        }
        for url in [
            "https://github.com.evil/a/b",
            "https://github.com/a/b/tree/main/a/../b",
            "https://github.com/a/b/tree/main/a%2fb",
            "https://github.com/a/b?token=value",
        ] {
            assert!(Github::parse(url).is_err());
        }
        let remote =
            Github::parse("https://github.com/owner/repo/tree/main/.agents/skills/example")
                .unwrap();
        assert_eq!(remote.path, ".agents/skills/example");
    }

    #[test]
    fn protects_licenses_and_executable_bits() {
        let (_tmp, ctx, r) = fixture();
        let dir = Path::new(&r.value);
        let original = Tree::load(dir).unwrap();
        fs::remove_file(dir.join("LICENSE")).unwrap();
        assert_eq!(
            original
                .protect(&Tree::load(dir).unwrap(), false)
                .unwrap_err(),
            "modified"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::{symlink, PermissionsExt};
            fs::write(dir.join("LICENSE"), "License").unwrap();
            fs::set_permissions(dir.join("tool"), fs::Permissions::from_mode(0o600)).unwrap();
            assert_eq!(
                original
                    .protect(&Tree::load(dir).unwrap(), false)
                    .unwrap_err(),
                "modified"
            );
            symlink(dir.join(MANIFEST), dir.join("link")).unwrap();
            assert_eq!(act(&ctx, &r, None).err().as_deref(), Some("unsafe"));
        }
        #[cfg(not(unix))]
        drop(ctx);
    }
}
