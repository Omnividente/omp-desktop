//! Runtime capability admission is content-addressed, never release-number based.
//! Only the Desktop-owned live synthetic probe can produce a receipt. A row,
//! CLI help/version output, or a persisted external receipt cannot grant writes.
use super::Context;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    ffi::{OsStr, OsString},
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::{Duration, Instant, SystemTime},
};

const MAX_PROOF_FILE: u64 = 2 * 1024 * 1024 * 1024;
const MAX_PROOF_FILES: usize = 32;
const MAX_CACHE_ENTRIES: usize = 8;
const RETRY_DELAY: Duration = Duration::from_secs(30);

#[derive(Clone, Debug, Eq, PartialEq, Hash)]
struct Fingerprint {
    len: u64,
    modified: SystemTime,
    file_id: String,
    #[cfg(unix)]
    change: (i64, i64),
    #[cfg(windows)]
    change: i64,
}

impl Fingerprint {
    fn new(file: &fs::File) -> Result<Self, String> {
        let info = file.metadata().map_err(|_| "lockContract")?;
        if !info.is_file() || info.len() == 0 || info.len() > MAX_PROOF_FILE {
            return Err("lockContract".into());
        }
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        #[cfg(windows)]
        let change = {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Storage::FileSystem::{
                FileBasicInfo, GetFileInformationByHandleEx, FILE_BASIC_INFO,
            };
            let mut basic = std::mem::MaybeUninit::<FILE_BASIC_INFO>::uninit();
            if unsafe {
                GetFileInformationByHandleEx(
                    file.as_raw_handle(),
                    FileBasicInfo,
                    basic.as_mut_ptr().cast(),
                    std::mem::size_of::<FILE_BASIC_INFO>() as u32,
                )
            } == 0
            {
                return Err("lockContract".into());
            }
            let change = unsafe { basic.assume_init() }.ChangeTime;
            if change <= 0 {
                return Err("lockContract".into());
            }
            change
        };
        let file_id = crate::terminal::saved_work_file_stamp(file, &info);
        #[cfg(unix)]
        let file_id = file_id
            .or_else(|| (info.ino() != 0).then(|| format!("unix:{}:{}", info.dev(), info.ino())));
        Ok(Self {
            len: info.len(),
            modified: info.modified().map_err(|_| "lockContract")?,
            file_id: file_id.ok_or("lockContract")?,
            #[cfg(windows)]
            change,
            #[cfg(unix)]
            change: (info.ctime(), info.ctime_nsec()),
        })
    }
}

/// Actual bytes loaded by the probe, including path resolution and replacement
/// checks. List uses a cheap fingerprint; mutation checks the entire file hash.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct FileIdentity {
    raw: PathBuf,
    canonical: PathBuf,
    fingerprint: Fingerprint,
    digest: [u8; 32],
}

impl FileIdentity {
    pub(super) fn capture(path: &Path) -> Result<Self, String> {
        Self::capture_with_stamp(path, Fingerprint::new)
    }

    fn capture_with_stamp(
        path: &Path,
        stamp: impl Fn(&fs::File) -> Result<Fingerprint, String>,
    ) -> Result<Self, String> {
        if !path.is_absolute() {
            return Err("lockContract".into());
        }
        let canonical = path.canonicalize().map_err(|_| "lockContract")?;
        let mut file = fs::File::open(&canonical).map_err(|_| "lockContract")?;
        let before = stamp(&file)?;
        // A filesystem stamp is not a content generation. Only a fresh read
        // may authorize a probe receipt or a write; listing does not call this.
        let mut hash = Sha256::new();
        let mut bytes = 0u64;
        let mut buf = vec![0u8; 128 * 1024];
        loop {
            let count = file.read(&mut buf).map_err(|_| "lockContract")?;
            if count == 0 {
                break;
            }
            bytes += count as u64;
            if bytes > before.len {
                return Err("lockContract".into());
            }
            hash.update(&buf[..count]);
        }
        let digest = hash.finalize().into();
        if bytes != before.len
            || stamp(&file)? != before
            || path.canonicalize().map_err(|_| "lockContract")? != canonical
            || stamp(&fs::File::open(&canonical).map_err(|_| "lockContract")?)? != before
        {
            return Err("lockContract".into());
        }
        Ok(Self {
            raw: path.to_path_buf(),
            canonical,
            fingerprint: before,
            digest,
        })
    }

    fn unchanged(&self, verify_content: bool) -> bool {
        if verify_content {
            return Self::capture(&self.raw).is_ok_and(|f| f == *self);
        }
        self.raw.canonicalize().is_ok_and(|p| p == self.canonical)
            && fs::File::open(&self.canonical)
                .ok()
                .and_then(|f| Fingerprint::new(&f).ok())
                .is_some_and(|m| m == self.fingerprint)
    }

    pub(super) fn digest(&self) -> [u8; 32] {
        self.digest
    }

    pub(super) fn path(&self) -> &Path {
        &self.canonical
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Hash)]
pub(super) struct ProbeKey {
    launcher: PathBuf,
    launcher_stamp: Fingerprint,
    execution_paths: Vec<PathBuf>,
    native_root: PathBuf,
    // These are path/profile-selection keys only. No provider or registry
    // credentials are copied to the probe or retained in the cache.
    selection: Vec<(String, Option<OsString>)>,
}

pub(super) fn effective_env(ctx: &Context, key: &str) -> Option<OsString> {
    ctx.env
        .get(key)
        .cloned()
        .map(OsString::from)
        .or_else(|| {
            if cfg!(windows) {
                ctx.env
                    .iter()
                    .find_map(|(k, v)| k.eq_ignore_ascii_case(key).then(|| OsString::from(v)))
            } else {
                None
            }
        })
        .or_else(|| std::env::var_os(key))
}

/// Only absolute path or a uniquely resolved PATH launcher. The actual probe
/// must verify the live process image and module closure independently, so a
/// PATH lookup is not itself proof of a runtime.
pub(super) fn resolve_program(ctx: &Context, program: &str) -> Result<PathBuf, String> {
    let path = Path::new(program);
    let trusted = |p: &Path| super::packages::trusted_file(ctx, p);
    if path.is_absolute() {
        if !trusted(path) {
            return Err("lockContract".into());
        }
        return path.canonicalize().map_err(|_| "lockContract".into());
    }
    if path.components().count() != 1 || program.is_empty() {
        return Err("lockContract".into());
    }
    let search = effective_env(ctx, "PATH").ok_or("lockContract")?;
    for dir in std::env::split_paths(&search) {
        // A preceding relative/empty entry may shadow this executable.
        if !dir.is_absolute() {
            return Err("lockContract".into());
        }
        #[cfg(not(windows))]
        let candidates = vec![dir.join(path)];
        #[cfg(windows)]
        let candidates = if path.extension().is_none() {
            vec![
                dir.join(path).with_extension("exe"),
                dir.join(path).with_extension("cmd"),
                dir.join(path).with_extension("bat"),
            ]
        } else {
            vec![dir.join(path)]
        };
        let mut hits = Vec::new();
        for p in candidates {
            if p.exists() {
                if !trusted(&p) {
                    return Err("lockContract".into());
                }
                hits.push(p.canonicalize().map_err(|_| "lockContract")?);
            }
        }
        hits.sort();
        hits.dedup();
        match hits.as_slice() {
            [one] => return Ok(one.clone()),
            [] => (),
            _ => return Err("lockContract".into()),
        }
    }
    Err("lockContract".into())
}

fn selected_native_root(selection: &[(String, Option<OsString>)]) -> Result<PathBuf, String> {
    let get = |key: &str| {
        selection
            .iter()
            .find(|(k, _)| k == key)
            .and_then(|(_, v)| v.as_deref())
    };
    let home = get(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or("lockContract")?;
    if let Some(raw) = get("PI_NATIVES_DIR") {
        let raw = raw.to_str().ok_or("lockContract")?.trim();
        if !raw.is_empty() {
            if !cfg!(windows) && raw.starts_with(r"~\") {
                return Err("lockContract".into());
            }
            let candidate = if raw == "~" {
                home.clone()
            } else if let Some(s) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix(r"~\")) {
                home.join(s)
            } else {
                PathBuf::from(raw)
            };
            if !candidate.is_absolute() {
                return Err("lockContract".into());
            }
            return Ok(candidate);
        }
    }
    if let Some(xdg) = get("XDG_DATA_HOME")
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
    {
        if !xdg.is_absolute() {
            return Err("lockContract".into());
        }
        let base = xdg.join("omp");
        if base.exists() {
            if !base.is_dir() {
                return Err("lockContract".into());
            }
            return Ok(base.join("natives"));
        }
    }
    Ok(home.join(".omp/natives"))
}

impl ProbeKey {
    pub(super) fn resolve(ctx: &Context) -> Result<Self, String> {
        let selection: Vec<_> = [
            "PATH",
            "PI_NATIVES_DIR",
            "XDG_DATA_HOME",
            "XDG_CACHE_HOME",
            "HOME",
            "USERPROFILE",
            "PI_CONFIG_DIR",
        ]
        .into_iter()
        .map(|k| (k.to_owned(), effective_env(ctx, k)))
        .collect();
        let launcher = resolve_program(ctx, &ctx.executable)?;
        let launcher_stamp =
            Fingerprint::new(&fs::File::open(&launcher).map_err(|_| "lockContract")?)?;
        let execution_paths = super::mcp::runtime_probe::select_paths(ctx, &launcher)?;
        let native_root = selected_native_root(&selection)?;
        Ok(Self {
            launcher,
            launcher_stamp,
            execution_paths,
            native_root,
            selection,
        })
    }

    pub(super) fn launcher(&self) -> &Path {
        &self.launcher
    }
    pub(super) fn execution_paths(&self) -> &[PathBuf] {
        &self.execution_paths
    }
    pub(super) fn native_root(&self) -> &Path {
        &self.native_root
    }
    pub(super) fn authority(&self) -> String {
        super::digest(format!("{self:?}").as_bytes())
    }
}

/// Real loaded identity. For a split launcher, the actual runtime image and
/// module closure are distinct from the npm shim. A standalone exe does not
/// implicitly prove the real cached native leaf (stock's cache checks size).
#[derive(Clone, Debug)]
pub(super) struct RuntimeIdentity {
    launcher: FileIdentity,
    runtime: FileIdentity,
    bundle: Vec<FileIdentity>,
    native_module_dir: Option<PathBuf>,
    native: FileIdentity,
}

impl RuntimeIdentity {
    pub(super) fn from_observed(
        key: &ProbeKey,
        launcher: FileIdentity,
        runtime: FileIdentity,
        bundle: Vec<FileIdentity>,
        native_module_dir: Option<PathBuf>,
        native: FileIdentity,
    ) -> Result<Self, String> {
        if launcher.path() != key.launcher()
            || launcher.fingerprint != key.launcher_stamp
            || bundle.len() > MAX_PROOF_FILES
            || (bundle.is_empty() && launcher != runtime)
            || (bundle.is_empty() != native_module_dir.is_none())
            || native.path() == runtime.path()
        {
            return Err("lockContract".into());
        }
        Ok(Self {
            launcher,
            runtime,
            bundle,
            native_module_dir,
            native,
        })
    }

    fn unchanged(&self, verify_content: bool) -> bool {
        if let Some(dir) = &self.native_module_dir {
            let Ok(entries) = fs::read_dir(dir) else {
                return false;
            };
            let mut actual = Vec::new();
            for entry in entries {
                let Ok(entry) = entry else { return false };
                let path = entry.path();
                if path
                    .extension()
                    .and_then(OsStr::to_str)
                    .is_some_and(|x| matches!(x, "js" | "mjs" | "cjs" | "json"))
                {
                    let Ok(kind) = entry.file_type() else {
                        return false;
                    };
                    if !kind.is_file() {
                        return false;
                    }
                    actual.push(path);
                }
            }
            actual.sort();
            let mut expected: Vec<_> = self
                .bundle
                .iter()
                .map(|f| f.path().to_path_buf())
                .filter(|p| p.parent() == Some(dir.as_path()))
                .collect();
            expected.sort();
            if actual != expected {
                return false;
            }
        }
        let mut seen = std::collections::HashSet::new();
        [&self.launcher, &self.runtime, &self.native]
            .into_iter()
            .chain(&self.bundle)
            .all(|f| !seen.insert(f.path()) || f.unchanged(verify_content))
    }
}

/// Evidence is assembled by the trusted Rust controller as each independent
/// cross-process fixture check succeeds. No deserialization/public constructor
/// from the renderer. Separate scope controls prevent guessing capabilities.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Evidence {
    pub user_scope: bool,
    pub project_scope: bool,
    pub discovery_user: bool,
    pub discovery_project: bool,
    pub writer: bool,
    pub cleanup: bool,
}

impl Evidence {
    fn supports(self, scope: &str) -> bool {
        self.cleanup
            && self.writer
            && self.discovery_user
            && match scope {
                "user" => self.user_scope,
                "project" => self.user_scope && self.project_scope && self.discovery_project,
                _ => false,
            }
    }
}

#[derive(Clone, Debug)]
pub(super) struct Receipt {
    identity: RuntimeIdentity,
    evidence: Evidence,
}

impl Receipt {
    pub(super) fn from_owned_probe(
        identity: RuntimeIdentity,
        evidence: Evidence,
    ) -> Result<Self, String> {
        if !evidence.supports("user") || !identity.unchanged(true) {
            return Err("lockContract".into());
        }
        Ok(Self { identity, evidence })
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Admission {
    Available,
    Pending,
    Unconfirmed,
}
impl Admission {
    pub(super) fn reason(self) -> Option<&'static str> {
        match self {
            Self::Available => None,
            Self::Pending => Some("contractPending"),
            Self::Unconfirmed => Some("lockContract"),
        }
    }
}

#[derive(Clone, Debug)]
enum Entry {
    Pending(u64, u64),
    Ready(u64, Box<Receipt>),
    Failed(u64, Instant),
}

#[derive(Default)]
struct Cache {
    entries: HashMap<ProbeKey, Entry>,
    ticket: u64,
}

impl Cache {
    fn current(&self, key: &ProbeKey, scope: &str) -> Admission {
        match self.entries.get(key) {
            Some(Entry::Pending(..)) => Admission::Pending,
            Some(Entry::Ready(_, proof))
                if proof.evidence.supports(scope) && proof.identity.unchanged(false) =>
            {
                Admission::Available
            }
            _ => Admission::Unconfirmed,
        }
    }

    fn snapshot(&self, key: &ProbeKey, scope: &str) -> Result<(u64, Receipt), Admission> {
        match self.entries.get(key) {
            Some(Entry::Pending(..)) => Err(Admission::Pending),
            Some(Entry::Ready(ticket, proof)) if proof.evidence.supports(scope) => {
                Ok((*ticket, (**proof).clone()))
            }
            _ => Err(Admission::Unconfirmed),
        }
    }

    fn settle(&mut self, key: &ProbeKey, ticket: u64, verified: bool) -> Admission {
        match self.entries.get(key) {
            Some(Entry::Pending(..)) => return Admission::Pending,
            Some(Entry::Ready(active, proof)) if *active == ticket => {
                // Check cheaply for visible drift since the out-of-lock read.
                if verified && proof.identity.unchanged(false) {
                    return Admission::Available;
                }
            }
            _ => return Admission::Unconfirmed,
        }
        // Only this supported snapshot's exact generation may be invalidated.
        // Otherwise begin() could suppress the fresh probe after a refused write.
        self.entries.remove(key);
        Admission::Unconfirmed
    }

    fn generation(&self, key: &ProbeKey) -> Option<u64> {
        match self.entries.get(key)? {
            Entry::Pending(_, settled) => Some(*settled),
            Entry::Ready(t, _) | Entry::Failed(t, _) => Some(*t),
        }
    }

    fn begin(&mut self, key: &ProbeKey, now: Instant) -> Option<u64> {
        match self.entries.get(key) {
            Some(Entry::Pending(..)) => return None,
            Some(Entry::Ready(_, proof)) if proof.identity.unchanged(false) => return None,
            Some(Entry::Failed(_, until)) if *until > now => return None,
            _ => (),
        }
        if self.entries.len() >= MAX_CACHE_ENTRIES {
            self.entries.retain(|_, e| matches!(e, Entry::Pending(..)));
            if self.entries.len() >= MAX_CACHE_ENTRIES {
                return None;
            }
        }
        let settled = self.generation(key).unwrap_or(0);
        self.ticket = self.ticket.checked_add(1)?;
        self.entries
            .insert(key.clone(), Entry::Pending(self.ticket, settled));
        Some(self.ticket)
    }

    fn pending(&self, key: &ProbeKey, ticket: u64) -> bool {
        matches!(self.entries.get(key), Some(Entry::Pending(active,_)) if *active == ticket)
    }

    fn finish(
        &mut self,
        key: &ProbeKey,
        ticket: u64,
        verified: Option<Receipt>,
        now: Instant,
    ) -> Option<bool> {
        if !self.pending(key, ticket) {
            return None;
        }
        // All content was verified outside the lock. Refuse visible drift
        // since that read before settling this exact in-flight ticket.
        let result = verified.filter(|proof| proof.identity.unchanged(false));
        let success = result.is_some();
        let entry = result.map_or(Entry::Failed(ticket, now + RETRY_DELAY), |proof| {
            Entry::Ready(ticket, Box::new(proof))
        });
        self.entries.insert(key.clone(), entry);
        Some(success)
    }
}

/// Read-only display never enters the expensive verification path.
/// Strict requests must settle the exact receipt generation they hashed.
fn current_for_key(
    cache: &Mutex<Cache>,
    key: &ProbeKey,
    scope: &str,
    verify_content: bool,
) -> Admission {
    let (ticket, proof) = {
        let Ok(cache) = cache.lock() else {
            return Admission::Unconfirmed;
        };
        if !verify_content {
            return cache.current(key, scope);
        }
        match cache.snapshot(key, scope) {
            Ok(snapshot) => snapshot,
            Err(admission) => return admission,
        }
    };
    let verified = proof.identity.unchanged(true);
    cache.lock().map_or(Admission::Unconfirmed, |mut cache| {
        cache.settle(key, ticket, verified)
    })
}

/// A pending ticket remains single-flight during the expensive read.
/// A stale verifier cannot complete another probe's ticket or emit its event.
fn finish_for_key(
    cache: &Mutex<Cache>,
    key: &ProbeKey,
    ticket: u64,
    result: Result<Receipt, String>,
) -> Option<bool> {
    if !cache.lock().ok()?.pending(key, ticket) {
        return None;
    }
    let verified = result.ok().filter(|proof| {
        proof.identity.launcher.path() == key.launcher()
            && proof.identity.launcher.fingerprint == key.launcher_stamp
            && proof.identity.unchanged(true)
    });
    cache
        .lock()
        .ok()?
        .finish(key, ticket, verified, Instant::now())
}

static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(|| Mutex::new(Cache::default()));

// Test-only fixture permit: explicit isolated agent identity instead of an
// old/future OMP version. This is absent from every production build.
#[cfg(test)]
thread_local! {
    static TEST_AGENT: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}
#[cfg(test)]
pub(super) fn fixture_permit(agent: Option<PathBuf>) {
    TEST_AGENT.with(|slot| *slot.borrow_mut() = agent);
}

pub(super) fn current(ctx: &Context, scope: &str, verify_content: bool) -> Admission {
    #[cfg(not(test))]
    if !ctx.runtime_pinned {
        return Admission::Unconfirmed;
    }
    #[cfg(test)]
    if TEST_AGENT.with(|slot| slot.borrow().as_ref() == Some(&ctx.agent)) {
        return Admission::Available;
    }
    if !matches!(scope, "user" | "project") || !cfg!(any(target_os = "linux", windows)) {
        return Admission::Unconfirmed;
    }
    let Ok(key) = ProbeKey::resolve(ctx) else {
        return Admission::Unconfirmed;
    };
    current_for_key(&CACHE, &key, scope, verify_content)
}

/// One flight per actual launcher selection. Never block independent rows.
/// The closure is a private Rust adapter, never data supplied by IPC.
pub(super) fn start(
    key: ProbeKey,
    probe: impl FnOnce(&ProbeKey) -> Result<Receipt, String> + Send + 'static,
    completed: impl FnOnce(u64) + Send + 'static,
) -> Option<u64> {
    let (ticket, generation) = {
        let mut cache = CACHE.lock().ok()?;
        let ticket = cache.begin(&key, Instant::now());
        (ticket, cache.generation(&key))
    };
    let Some(ticket) = ticket else {
        return generation;
    };
    let worker_key = key.clone();
    if std::thread::Builder::new()
        .name("omp-extension-contract".into())
        .spawn(move || {
            let result =
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| probe(&worker_key)))
                    .unwrap_or_else(|_| Err("lockContract".into()));
            if finish_for_key(&CACHE, &worker_key, ticket, result).is_some() {
                completed(ticket);
            }
        })
        .is_err()
    {
        let _ = finish_for_key(&CACHE, &key, ticket, Err("lockContract".into()));
    }
    generation.or(Some(0))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn file(root: &Path, name: &str, bytes: &[u8]) -> FileIdentity {
        let path = root.join(name);
        fs::write(&path, bytes).unwrap();
        FileIdentity::capture(&path).unwrap()
    }
    fn evidence() -> Evidence {
        Evidence {
            user_scope: true,
            project_scope: true,
            discovery_user: true,
            discovery_project: true,
            writer: true,
            cleanup: true,
        }
    }
    #[test]
    fn captures_read_fresh_bytes_even_with_equal_file_stamps() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().canonicalize().unwrap().join("native.node");
        fs::write(&path, b"before").unwrap();
        let initial = Fingerprint::new(&fs::File::open(&path).unwrap()).unwrap();
        // Keep real length and handle identity, but model a filesystem on
        // which a second write lands on the same pair of timestamps.
        let stamp = |f: &fs::File| {
            let mut observed = Fingerprint::new(f)?;
            observed.modified = initial.modified;
            observed.change = initial.change;
            Ok(observed)
        };
        let before = FileIdentity::capture_with_stamp(&path, stamp).unwrap();
        fs::write(&path, b"after!").unwrap();
        let after = FileIdentity::capture_with_stamp(&path, stamp).unwrap();
        assert_eq!(before.fingerprint, after.fingerprint);
        assert_eq!(before.digest, <[u8; 32]>::from(Sha256::digest(b"before")));
        assert_eq!(after.digest, <[u8; 32]>::from(Sha256::digest(b"after!")));
    }
    #[test]
    fn exact_identity_scope_and_replacement() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let launcher = file(&root, "omp", b"standalone");
        let native = file(&root, "native.node", b"actual native");
        let key = ProbeKey {
            launcher: launcher.path().into(),
            launcher_stamp: launcher.fingerprint.clone(),
            execution_paths: vec![launcher.path().into()],
            native_root: root.clone(),
            selection: vec![],
        };
        let cache = Mutex::new(Cache::default());
        let now = Instant::now();
        let ticket = cache.lock().unwrap().begin(&key, now).unwrap();
        assert_eq!(
            current_for_key(&cache, &key, "user", false),
            Admission::Pending
        );
        assert!(cache.lock().unwrap().begin(&key, now).is_none());
        let identity = RuntimeIdentity::from_observed(
            &key,
            launcher.clone(),
            launcher,
            vec![],
            None,
            native.clone(),
        )
        .unwrap();
        let proof = Receipt::from_owned_probe(
            identity,
            Evidence {
                project_scope: false,
                ..evidence()
            },
        )
        .unwrap();
        assert_eq!(
            finish_for_key(&cache, &key, ticket, Ok(proof.clone())),
            Some(true)
        );
        assert_eq!(
            current_for_key(&cache, &key, "user", true),
            Admission::Available
        );
        assert_eq!(
            current_for_key(&cache, &key, "project", true),
            Admission::Unconfirmed
        );
        assert_eq!(cache.lock().unwrap().generation(&key), Some(ticket));
        fs::write(native.path(), b"other native!").unwrap();
        let fresh = FileIdentity::capture(native.path()).unwrap();
        assert_ne!(native.digest(), fresh.digest());
        // Deterministically model identical metadata even on filesystems
        // with finer clocks: only the old proved digest is now different.
        let stale_identity = {
            let mut cache = cache.lock().unwrap();
            let Some(Entry::Ready(_, cached)) = cache.entries.get_mut(&key) else {
                panic!("missing user receipt")
            };
            cached.identity.native.fingerprint = fresh.fingerprint.clone();
            cached.identity.clone()
        };
        assert!(Receipt::from_owned_probe(stale_identity, proof.evidence).is_err());
        assert_eq!(
            current_for_key(&cache, &key, "project", true),
            Admission::Unconfirmed
        );
        assert_eq!(cache.lock().unwrap().generation(&key), Some(ticket));
        assert_eq!(
            current_for_key(&cache, &key, "user", false),
            Admission::Available
        );
        assert_eq!(
            current_for_key(&cache, &key, "user", true),
            Admission::Unconfirmed
        );
        assert_eq!(cache.lock().unwrap().generation(&key), None);
        let next = cache.lock().unwrap().begin(&key, now).unwrap();
        assert_ne!(next, ticket);
        assert_eq!(
            current_for_key(&cache, &key, "user", true),
            Admission::Pending
        );
        let mut new_identity = proof.identity;
        new_identity.native = fresh;
        let new_proof = Receipt::from_owned_probe(new_identity, proof.evidence).unwrap();
        assert_eq!(
            finish_for_key(&cache, &key, next, Ok(new_proof)),
            Some(true)
        );
        assert_eq!(
            current_for_key(&cache, &key, "user", true),
            Admission::Available
        );
    }
    #[test]
    fn split_identity_requires_actual_bundle_and_rechecks_bytes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let launch = file(&root, "omp.cmd", b"shim");
        let runtime = file(&root, "bun.exe", b"runtime");
        let module_dir = root.join("native-js");
        fs::create_dir(&module_dir).unwrap();
        let bundle = file(&module_dir, "cli.js", b"bundle");
        let native = file(&root, "native.node", b"leaf");
        let key = ProbeKey {
            launcher: launch.path().into(),
            launcher_stamp: launch.fingerprint.clone(),
            execution_paths: vec![launch.path().into()],
            native_root: root.clone(),
            selection: vec![],
        };
        assert!(RuntimeIdentity::from_observed(
            &key,
            launch.clone(),
            runtime.clone(),
            vec![],
            None,
            native.clone()
        )
        .is_err());
        let id = RuntimeIdentity::from_observed(
            &key,
            launch,
            runtime,
            vec![bundle.clone()],
            Some(module_dir.clone()),
            native,
        )
        .unwrap();
        assert!(id.unchanged(true));
        let before = bundle.digest();
        fs::write(bundle.path(), b"Bundle").unwrap();
        assert_ne!(
            FileIdentity::capture(bundle.path()).unwrap().digest(),
            before
        );
        assert!(!id.unchanged(true));
    }
    #[test]
    fn stale_ticket_not_installed_after_replacement() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let launch = file(&root, "omp", b"one");
        let native = file(&root, "native.node", b"leaf");
        let key = ProbeKey {
            launcher: launch.path().into(),
            launcher_stamp: launch.fingerprint.clone(),
            execution_paths: vec![launch.path().into()],
            native_root: root.clone(),
            selection: vec![],
        };
        let cache = Mutex::new(Cache::default());
        let now = Instant::now();
        let old = cache.lock().unwrap().begin(&key, now).unwrap();
        let proof = Receipt::from_owned_probe(
            RuntimeIdentity::from_observed(&key, launch.clone(), launch, vec![], None, native)
                .unwrap(),
            evidence(),
        )
        .unwrap();
        assert!(cache.lock().unwrap().pending(&key, old));
        let verified = proof.identity.unchanged(true);
        assert!(verified);
        // Model a completed out-of-lock read whose Pending was replaced
        // before it could acquire the lock to settle.
        {
            let mut cache = cache.lock().unwrap();
            cache.entries.remove(&key);
        }
        let new = cache.lock().unwrap().begin(&key, now).unwrap();
        assert_ne!(old, new);
        assert_eq!(
            cache
                .lock()
                .unwrap()
                .finish(&key, old, Some(proof.clone()), now),
            None
        );
        assert_eq!(
            current_for_key(&cache, &key, "user", true),
            Admission::Pending
        );
        assert_eq!(
            finish_for_key(&cache, &key, new, Ok(proof.clone())),
            Some(true)
        );
        assert_eq!(cache.lock().unwrap().finish(&key, old, None, now), None);
        assert_eq!(
            current_for_key(&cache, &key, "user", true),
            Admission::Available
        );
        assert_eq!(cache.lock().unwrap().generation(&key), Some(new));
        // An older failure is not meaningful. A genuine failure settles
        // this ticket and retains the ordinary retry deadline.
        cache.lock().unwrap().entries.remove(&key);
        let failed = cache.lock().unwrap().begin(&key, now).unwrap();
        assert_eq!(
            finish_for_key(&cache, &key, failed, Err("lockContract".into())),
            Some(false)
        );
        {
            let mut cache = cache.lock().unwrap();
            let Some(Entry::Failed(t, until)) = cache.entries.get(&key) else {
                panic!("missing failure backoff")
            };
            assert_eq!(*t, failed);
            let retry = *until;
            assert!(cache
                .begin(&key, retry - Duration::from_millis(1))
                .is_none());
            assert!(cache.begin(&key, retry).is_some());
        }
    }

    #[test]
    fn stale_strict_verifier_cannot_admit_or_evict_a_new_generation() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let launch = file(&root, "omp", b"one");
        let native = file(&root, "native.node", b"leaf");
        let key = ProbeKey {
            launcher: launch.path().into(),
            launcher_stamp: launch.fingerprint.clone(),
            execution_paths: vec![launch.path().into()],
            native_root: root.clone(),
            selection: vec![],
        };
        let cache = Mutex::new(Cache::default());
        let now = Instant::now();
        let old = cache.lock().unwrap().begin(&key, now).unwrap();
        let proof = Receipt::from_owned_probe(
            RuntimeIdentity::from_observed(&key, launch.clone(), launch, vec![], None, native)
                .unwrap(),
            evidence(),
        )
        .unwrap();
        assert_eq!(
            finish_for_key(&cache, &key, old, Ok(proof.clone())),
            Some(true)
        );
        let (ticket, snapshot) = cache.lock().unwrap().snapshot(&key, "user").unwrap();
        assert_eq!(ticket, old);
        assert!(snapshot.identity.unchanged(true));
        // A second verifier can invalidate the first while it hashes. The
        // first may not return Available from its stale success, or remove
        // the newer ready receipt from its stale failure.
        assert_eq!(
            cache.lock().unwrap().settle(&key, old, false),
            Admission::Unconfirmed
        );
        let new = cache.lock().unwrap().begin(&key, now).unwrap();
        assert_eq!(
            cache.lock().unwrap().settle(&key, old, true),
            Admission::Pending
        );
        assert_eq!(finish_for_key(&cache, &key, new, Ok(proof)), Some(true));
        for verified in [true, false] {
            assert_eq!(
                cache.lock().unwrap().settle(&key, old, verified),
                Admission::Unconfirmed
            );
        }
        assert_eq!(cache.lock().unwrap().generation(&key), Some(new));
        assert_eq!(
            current_for_key(&cache, &key, "user", true),
            Admission::Available
        );
    }
    #[test]
    fn native_root_selection_drift_and_relative_rejection() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let home = root.join("home");
        let xdg = root.join("xdg");
        fs::create_dir(&home).unwrap();
        fs::create_dir(&xdg).unwrap();
        let home_key = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
        let mut selection = vec![
            (home_key.into(), Some(home.clone().into_os_string())),
            ("XDG_DATA_HOME".into(), Some(xdg.clone().into_os_string())),
        ];
        assert_eq!(
            selected_native_root(&selection).unwrap(),
            home.join(".omp/natives")
        );
        fs::create_dir(xdg.join("omp")).unwrap();
        assert_eq!(
            selected_native_root(&selection).unwrap(),
            xdg.join("omp/natives")
        );
        selection[1].1 = Some("relative".into());
        assert!(selected_native_root(&selection).is_err());
    }
    #[test]
    fn project_shadow_and_relative_path_never_launch_later_candidate() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let project = root.join("project");
        let bin = root.join("bin");
        fs::create_dir(&project).unwrap();
        fs::create_dir(&bin).unwrap();
        let suffix = std::env::consts::EXE_SUFFIX;
        fs::write(project.join(format!("omp{suffix}")), b"unsafe").unwrap();
        fs::write(bin.join(format!("omp{suffix}")), b"safe").unwrap();
        let mut ctx = Context {
            agent: root.clone(),
            agent_raw: root.clone(),
            runtime_version: String::new(),
            project: Some(project.clone()),
            project_raw: Some(project.clone()),
            data: root.clone(),
            executable: "omp".into(),
            env: HashMap::from([(
                "PATH".into(),
                std::env::join_paths([&project, &bin])
                    .unwrap()
                    .into_string()
                    .unwrap(),
            )]),
        };
        assert!(resolve_program(&ctx, "omp").is_err());
        ctx.env.insert(
            "PATH".into(),
            std::env::join_paths([Path::new("relative"), bin.as_path()])
                .unwrap()
                .into_string()
                .unwrap(),
        );
        assert!(resolve_program(&ctx, "omp").is_err());
        ctx.env
            .insert("PATH".into(), bin.to_string_lossy().into_owned());
        assert_eq!(
            resolve_program(&ctx, "omp").unwrap(),
            bin.join(format!("omp{suffix}")).canonicalize().unwrap()
        );
    }
}
