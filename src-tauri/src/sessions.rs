use crate::{
    diagnostics,
    models::{
        AppSettings, BootstrapPayload, CodexSessionSummary, CommittedSessionCopy, ImportItemResult,
        ImportItemStatus, ImportMode, ImportSessionRequest, ProjectDialogueAnchor,
        ProjectDialogueCandidate, ProjectDialogueHit, ProjectDialogueReadScope,
        ProjectDialogueSearch, RecordedModelEvent, RecordedModelFallback, RecordedSessionExit,
        RecordedSessionExitKind, SavedAnswerModel, SavedAnswerOutcome, SavedAnswerPreview,
        SavedAnswerPreviewBatch, SavedAnswerTokens, SavedScheduleSummary, SessionScanWarning,
        SessionSummary, SessionTranscript, SessionTranscriptIdentity, TranscriptCompactionMethod,
        TranscriptEntry, TranscriptEntryCategory, TranscriptOmpLabel, TranscriptOmpLabels,
        TranscriptPage, TranscriptPageMessage, TranscriptPageRequest, TranscriptPageRole,
        WorkspaceSummary,
    },
    session_lease::{SessionLease, SessionLeasePurpose},
    settings::runtime_info,
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque},
    env, fs,
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::AppHandle;
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;

pub(crate) const TITLE_SLOT_BYTES: usize = 256;
const CODEX_DISCOVERY_MAX_LINES: usize = 80;
const CODEX_DISCOVERY_MAX_BYTES: usize = 256 * 1024;
pub(crate) const SESSION_SUMMARY_REGION_BYTES: usize = 2 * 1024 * 1024;
// An oversized parent still participates in exact lookups, but is never kept in the cache.
const MAX_CACHED_CODEX_PARENT_BYTES: usize = 1024;
const TRANSCRIPT_PREFIX_BYTES: usize = 4 * 1024 * 1024;
const TRANSCRIPT_TAIL_BYTES: usize = 12 * 1024 * 1024;
const PROJECT_DIALOGUE_MAX_SESSIONS: usize = 20;
const PROJECT_DIALOGUE_PREFIX_BYTES: usize = 48 * 1024;
const PROJECT_DIALOGUE_TAIL_BYTES: usize = 144 * 1024;
const PROJECT_DIALOGUE_EXCERPT_CHARS: usize = 160;
const SAVED_ANSWER_PREVIEW_BYTES: usize = 128 * 1024;
const SAVED_ANSWER_PREVIEW_BATCH: usize = 8;
const SAVED_ANSWER_HEADER_BYTES: u64 = 64 * 1024;
const MAX_IMPORT_BYTES: u64 = 256 * 1024 * 1024;
const IMPORT_TARGET_HEADER_BYTES: u64 = 64 * 1024;
const MAX_IMPORT_ARTIFACT_BYTES: u64 = 512 * 1024 * 1024;
const MAX_IMPORT_ARTIFACT_ENTRIES: usize = 10_000;
const MAX_IMPORT_ARTIFACT_DEPTH: usize = 16;
const SESSION_TITLE_MAX_CHARS: usize = 80;

#[derive(Clone, Copy, PartialEq, Eq)]
struct SessionFileStamp {
    modified: SystemTime,
    size: u64,
}

#[derive(Clone)]
struct ParsedSessionSummary {
    // Contains the local title or the original fallback, never an index overlay.
    summary: SessionSummary,
    codex_parent_id: Option<String>,
}

impl ParsedSessionSummary {
    fn with_names(mut self, names: &HashMap<String, String>) -> SessionSummary {
        if let Some(title) = self.codex_parent_id.as_ref().and_then(|id| names.get(id)) {
            self.summary.title.clone_from(title);
        }
        self.summary
    }
}

#[derive(Clone)]
struct CachedSessionSummary {
    stamp: SessionFileStamp,
    parsed: Arc<ParsedSessionSummary>,
    thread_names_stamp: u64,
}

impl CachedSessionSummary {
    fn for_path(
        &self,
        path: &Path,
        names_stamp: u64,
        resolve_project_key: &mut impl FnMut(&str) -> String,
    ) -> ParsedSessionSummary {
        let mut parsed = self.parsed.as_ref().clone();
        // PathBuf equality can collapse different literal spellings. Never return
        // another spelling from the cache as the identity of this catalog row.
        if path.to_str() != Some(parsed.summary.file_path.as_str()) {
            parsed.summary.file_path = path.to_string_lossy().into_owned();
        }
        // The journal stamp and the title index do not track cwd symlink or
        // junction targets. Resolve against the current filesystem (or this
        // scan's first resolution of the exact literal cwd).
        parsed.summary.project_key = resolve_project_key(&parsed.summary.cwd);
        if self.thread_names_stamp != names_stamp {
            let refreshed = Arc::new(parsed.clone());
            let mut cache = session_summary_cache()
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            // A concurrent scan may have evicted or replaced this exact snapshot.
            if let Some(current) = cache
                .get_mut(path)
                .filter(|entry| Arc::ptr_eq(&entry.parsed, &self.parsed))
            {
                current.parsed = refreshed;
                current.thread_names_stamp = names_stamp;
            }
        }
        parsed
    }
}

static SESSION_SUMMARY_CACHE: LazyLock<Mutex<HashMap<PathBuf, CachedSessionSummary>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static IMPORT_TRANSACTION_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

fn session_summary_cache() -> &'static Mutex<HashMap<PathBuf, CachedSessionSummary>> {
    &SESSION_SUMMARY_CACHE
}

fn session_file_stamp(path: &Path) -> Result<SessionFileStamp, String> {
    let metadata = fs::metadata(path).map_err(|error| {
        format!(
            "Не удалось прочитать метаданные {}: {error}",
            path.display()
        )
    })?;
    let modified = metadata
        .modified()
        .map_err(|error| format!("Не удалось прочитать время {}: {error}", path.display()))?;
    Ok(SessionFileStamp {
        modified,
        size: metadata.len(),
    })
}

fn thread_names_stamp(thread_names: &HashMap<String, String>) -> u64 {
    let mut entries = thread_names.iter().collect::<Vec<_>>();
    entries.sort_unstable_by(|left, right| left.0.cmp(right.0));
    let mut hash = 0xcbf29ce484222325_u64;
    for (id, title) in entries {
        for byte in id.bytes().chain(std::iter::once(0)).chain(title.bytes()) {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(0x100000001b3);
        }
    }
    hash
}

fn parse_session_cached(
    path: &Path,
    thread_names: &HashMap<String, String>,
    names_stamp: u64,
) -> Result<Option<SessionSummary>, String> {
    // Direct lookups (including ordinary Resume) never reuse a scan's resolution.
    parse_session_cached_with_project_key(path, thread_names, names_stamp, &mut path_key)
}

fn parse_session_cached_with_project_key(
    path: &Path,
    thread_names: &HashMap<String, String>,
    names_stamp: u64,
    resolve_project_key: &mut impl FnMut(&str) -> String,
) -> Result<Option<SessionSummary>, String> {
    let stamp = session_file_stamp(path)?;
    let cached = session_summary_cache()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(path)
        .filter(|cached| cached.stamp == stamp)
        .cloned();
    if let Some(cached) = cached {
        // Metadata remains readable under some sharing locks or permission changes.
        fs::File::open(path)
            .map_err(|error| format!("Не удалось открыть {}: {error}", path.display()))?;
        return Ok(Some(
            cached
                .for_path(path, names_stamp, resolve_project_key)
                .with_names(thread_names),
        ));
    }

    let mut parsed = read_session_summary(path, resolve_project_key)?;
    if let Some(parsed) = parsed.as_mut() {
        // Reuse the discovery stamp; no extra file reads or directory traversal.
        parsed.summary.file_size_bytes = Some(stamp.size);
    }
    let cacheable = parsed.as_ref().filter(|parsed| {
        parsed
            .codex_parent_id
            .as_ref()
            .is_none_or(|id| id.len() <= MAX_CACHED_CODEX_PARENT_BYTES)
    });
    let mut cache = session_summary_cache()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(parsed) = cacheable {
        cache.insert(
            path.to_path_buf(),
            CachedSessionSummary {
                stamp,
                parsed: Arc::new(parsed.clone()),
                thread_names_stamp: names_stamp,
            },
        );
    } else {
        cache.remove(path);
    }
    drop(cache);
    Ok(parsed.map(|parsed| parsed.with_names(thread_names)))
}

pub fn build_bootstrap(
    app: &AppHandle,
    settings: &AppSettings,
) -> Result<BootstrapPayload, String> {
    build_project_bootstrap(app, settings, true)
}

pub(crate) fn build_reconnect_bootstrap(
    app: &AppHandle,
    settings: &AppSettings,
) -> Result<BootstrapPayload, String> {
    build_project_bootstrap(app, settings, false)
}

fn build_project_bootstrap(
    app: &AppHandle,
    settings: &AppSettings,
    recover_history: bool,
) -> Result<BootstrapPayload, String> {
    let mut bootstrap = build_bootstrap_with_history_mode(app, settings, None, recover_history)?;
    // Remembered selection never adds a workspace or revives one hidden by the user.
    bootstrap.settings.last_workspace = settings.last_workspace.as_ref().and_then(|path| {
        let key = path_key(path);
        bootstrap
            .workspaces
            .iter()
            .find(|workspace| workspace.key == key && Path::new(&workspace.path).is_dir())
            .map(|workspace| workspace.path.clone())
    });
    Ok(bootstrap)
}

pub(crate) fn build_bootstrap_excluding(
    app: &AppHandle,
    settings: &AppSettings,
    excluded_session_key: Option<&str>,
) -> Result<BootstrapPayload, String> {
    build_bootstrap_with_history_mode(app, settings, excluded_session_key, true)
}

fn build_bootstrap_with_history_mode(
    app: &AppHandle,
    settings: &AppSettings,
    excluded_session_key: Option<&str>,
    recover_history: bool,
) -> Result<BootstrapPayload, String> {
    let runtime = runtime_info(app, settings)?;
    let SessionScan {
        mut sessions,
        mut warnings,
    } = scan_sessions_with_mode(Path::new(&runtime.session_root), recover_history)?;
    if let Some(excluded) = excluded_session_key {
        sessions.retain(|session| path_key(&session.file_path) != excluded);
        warnings.retain(|warning| path_key(&warning.path) != excluded);
    }
    warnings.extend(apply_bootstrap_pins(
        &mut sessions,
        settings,
        Path::new(&runtime.session_root),
        bootstrap_pin_key(),
    ));
    sessions.sort_by_key(|session| std::cmp::Reverse(session.updated_at));
    let workspaces = build_workspaces(&sessions, settings);

    Ok(BootstrapPayload {
        settings: settings.clone(),
        runtime,
        workspaces,
        sessions,
        session_warnings: warnings,
        startup_workspace_warning: None,
    })
}

fn apply_bootstrap_pins(
    sessions: &mut Vec<SessionSummary>,
    settings: &AppSettings,
    root: &Path,
    mut key: impl FnMut(&str) -> String,
) -> Vec<SessionScanWarning> {
    let mut warnings = Vec::new();
    sessions.retain_mut(|session| {
        if let Err(message) = apply_session_title_pin_with(session, settings, Some(root), &mut key)
        {
            warnings.push(SessionScanWarning {
                path: session.file_path.clone(),
                message,
            });
            return false;
        }
        // Never reuse a filesystem key across separate title and provider lookups.
        apply_session_primary_provider_pin_with(session, &settings.primary_provider_pins, &mut key);
        true
    });
    warnings
}

#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
fn bootstrap_pin_key() -> impl FnMut(&str) -> String {
    path_key
}

#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn bootstrap_pin_key() -> impl FnMut(&str) -> String {
    use rustix::fs::{openat2, Mode, OFlags, ResolveFlags, CWD};

    linux_pin_key(
        // A sandbox can kill the caller rather than returning an errno.
        || fs::read_to_string("/proc/thread-self/status").is_ok_and(|s| seccomp_disabled(&s)),
        |path| {
            openat2(
                CWD,
                path,
                OFlags::PATH | OFlags::CLOEXEC,
                Mode::empty(),
                ResolveFlags::NO_SYMLINKS,
            )
            .map(drop)
            .is_ok()
        },
    )
}

#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn seccomp_disabled(status: &str) -> bool {
    let mut modes = status.lines().filter_map(|s| s.strip_prefix("Seccomp:"));
    modes.next().map(str::trim) == Some("0") && modes.next().is_none()
}

#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn linux_pin_key(
    allowed: impl Fn() -> bool,
    mut no_symlinks: impl FnMut(&str) -> bool,
) -> impl FnMut(&str) -> String {
    // Only the ability to try the syscall lives for this bootstrap, not a path or fd.
    let mut enabled = None;
    move |path| {
        // Check the original spelling, not components(), which collapses "." and "//".
        // For this subset, a successful no-symlink walk proves glibc realpath would
        // preserve the spelling. This is only for comparing pins, never validating I/O.
        if !path.contains(['\0', '\\', '\u{fffd}'])
            && path
                .strip_prefix('/')
                .is_some_and(|rest| rest.split('/').all(|c| !matches!(c, "" | "." | "..")))
            && *enabled.get_or_insert_with(&allowed)
        {
            if no_symlinks(path) {
                return path.to_owned();
            }
            enabled = Some(false);
        }
        path_key(path)
    }
}

pub fn path_key(path: &str) -> String {
    let resolved = Path::new(path)
        .canonicalize()
        .unwrap_or_else(|_| PathBuf::from(path));
    let normalized = normalize_windows_verbatim_path(resolved);
    lexical_path_key(&normalized.to_string_lossy())
}

pub(crate) fn lexical_path_key(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let normalized = normalized.trim_end_matches('/');
    if cfg!(windows) {
        normalized.to_lowercase()
    } else {
        normalized.to_owned()
    }
}

pub fn canonical_project_path(path: &str) -> Result<PathBuf, String> {
    let candidate = Path::new(path);
    if !candidate.is_dir() {
        return Err(format!("Папка проекта не найдена: {}", candidate.display()));
    }
    candidate
        .canonicalize()
        .map(normalize_windows_verbatim_path)
        .map_err(|error| {
            format!(
                "Не удалось определить физический путь {}: {error}",
                candidate.display()
            )
        })
}

pub(crate) fn title_key(row: &SessionSummary) -> crate::tab_title_pins::Key<'_> {
    (&row.file_path, &row.id, &row.cwd, &row.created_at)
}

pub(crate) fn apply_session_title_pin(
    session: &mut SessionSummary,
    settings: &AppSettings,
    root: Option<&Path>,
) -> Result<(), String> {
    apply_session_title_pin_with(session, settings, root, path_key)
}

fn apply_session_title_pin_with(
    session: &mut SessionSummary,
    settings: &AppSettings,
    root: Option<&Path>,
    key: impl FnOnce(&str) -> String,
) -> Result<(), String> {
    // A cached summary can survive a same-size, same-mtime replacement. Only
    // scoped matches need a bounded header read; ordinary legacy pins are unchanged.
    let scoped = settings.session_tab_title_pins.get(title_key(session));
    session.pinned_title = match scoped {
        Some(title) => {
            if !root.is_some_and(|root| confirm_title_key(title_key(session), root)) {
                // A matched but contradicted identity must not be handed to the
                // UI as an ordinary unpinned row. Evict only this known stale
                // parse; the next normal scan will read its replacement.
                evict_title_summary(session);
                return Err("Не удалось подтвердить текущий файл истории".into());
            }
            title.clone()
        }
        None => {
            let pins = &settings.session_title_pins;
            if pins.is_empty() {
                None
            } else {
                pins.get(&key(&session.file_path))
                    .or_else(|| pins.get(&lexical_path_key(&session.file_path)))
                    .cloned()
            }
        }
    };
    if let Some(title) = session.pinned_title.as_ref() {
        session.title.clone_from(title);
    }
    Ok(())
}

fn evict_title_summary(row: &SessionSummary) {
    let mut cache = session_summary_cache()
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    let path = Path::new(&row.file_path);
    if cache.get(path).is_some_and(|entry| {
        let cached = &entry.parsed.summary;
        cached.id == row.id && cached.cwd == row.cwd && cached.created_at == row.created_at
    }) {
        cache.remove(path);
    }
}

// The only alternative spelling allowed is substitution of the configured root
// itself. A link inside that root or an arbitrary alternate path is not a match.
fn title_catalog_spelling(requested: &str, validated: &Path, root: &Path) -> Option<String> {
    if !matches_transcript_path(requested, root, validated) {
        return None;
    }
    let canonical_root = normalize_windows_verbatim_path(root.canonicalize().ok()?);
    root.join(validated.strip_prefix(canonical_root).ok()?)
        .to_str()
        .map(str::to_owned)
}

pub(crate) fn watcher_title_catalog_path(
    file: &fs::File,
    requested: &str,
    root: &Path,
) -> Option<String> {
    let path = validated_session_file(requested, root).ok()?;
    if !file.metadata().ok()?.is_file() || opened_session_snapshot_path(file).ok()? != path {
        return None;
    }
    title_catalog_spelling(requested, &path, root)
}

pub(crate) fn discovered_title_alias(
    row: &SessionSummary,
    watcher_path: &str,
    root: &Path,
) -> Option<(String, SessionTranscriptIdentity)> {
    // The ordinary path needs no alias evidence or header read. A raw path
    // owned by a different event is never used to bind this row by ID alone.
    if row.file_path != watcher_path || Path::new(watcher_path).starts_with(root) {
        return None;
    }
    let path = validated_session_file(watcher_path, root).ok()?;
    let literal = title_catalog_spelling(watcher_path, &path, root)?;
    if literal == watcher_path {
        return None;
    }
    let canonical_root = normalize_windows_verbatim_path(root.canonicalize().ok()?);
    let mut file = open_regular_session_snapshot(&path, &canonical_root).ok()?;
    let identity = crate::saved_session_artifacts::read_title_identity(&mut file).ok()?;
    (identity.id == row.id
        && identity.cwd == row.cwd
        && identity.created_at == row.created_at
        && !identity.id.is_empty()
        && !identity.cwd.is_empty()
        && !identity.created_at.is_empty()
        && watcher_title_catalog_path(&file, watcher_path, root).as_ref() == Some(&literal))
    .then_some((literal, identity))
}

pub(crate) fn runtime_title_catalog_path(
    row: &SessionSummary,
    settings: &AppSettings,
    root: &Path,
) -> String {
    if !settings.session_tab_title_pins.is_empty() {
        if let Some(path) = validated_session_file(&row.file_path, root)
            .ok()
            .and_then(|path| title_catalog_spelling(&row.file_path, &path, root))
        {
            return path;
        }
    }
    row.file_path.clone()
}

pub(crate) fn apply_runtime_title_pin(
    row: &mut SessionSummary,
    settings: &AppSettings,
    root: &Path,
) -> Result<String, String> {
    // Restore the PTY's original path after projecting. Other runtime events and
    // command validation still use the exact spelling owned by that process.
    let path = runtime_title_catalog_path(row, settings, root);
    let original = std::mem::replace(&mut row.file_path, path);
    let result = apply_session_title_pin(row, settings, Some(root));
    let path = std::mem::replace(&mut row.file_path, original);
    if result.is_err() && row.file_path != path {
        evict_title_summary(row);
    }
    result.map(|()| path)
}

fn read_title_identity(
    requested: &str,
    path: &Path,
    session_root: &Path,
) -> Option<SessionTranscriptIdentity> {
    let root = normalize_windows_verbatim_path(session_root.canonicalize().ok()?);
    if !matches_transcript_path(requested, session_root, path) {
        return None;
    }
    let mut file = open_regular_session_snapshot(path, &root).ok()?;
    crate::saved_session_artifacts::read_title_identity(&mut file).ok()
}

fn confirm_title_key(key: crate::tab_title_pins::Key<'_>, root: &Path) -> bool {
    validated_session_file(key.0, root)
        .ok()
        .and_then(|path| read_title_identity(key.0, &path, root))
        .is_some_and(|identity| {
            identity.id == key.1 && identity.cwd == key.2 && identity.created_at == key.3
        })
}

// Build a transaction candidate before the bootstrap/uncached verification;
// errors never publish this candidate.
pub(crate) fn stage_title_pin(
    settings: &mut AppSettings,
    path: &str,
    validated: &Path,
    root: &Path,
    expected: Option<&SessionTranscriptIdentity>,
    title: Option<String>,
) -> Result<(), String> {
    let key = path_key(&validated.to_string_lossy());
    if let Some(identity) = expected {
        let has_legacy = settings.session_title_pins.contains_key(&key)
            || settings
                .session_title_pins
                .contains_key(&lexical_path_key(path));
        return settings.session_tab_title_pins.set(
            (path, &identity.id, &identity.cwd, &identity.created_at),
            title,
            has_legacy,
        );
    }
    // A catalog action intentionally retains its path-wide semantics. A live
    // row may carry the physical path while a scoped title uses the configured
    // root's literal spelling. Supersede that identity, never a different
    // history's overlay or a spelling reached via an arbitrary alias.
    let scoped = &mut settings.session_tab_title_pins;
    let catalog_path = title_catalog_spelling(path, validated, root);
    if scoped.has_path(path)
        || catalog_path
            .as_deref()
            .is_some_and(|literal| scoped.has_path(literal))
    {
        let identity = read_title_identity(path, validated, root)
            .filter(|_| title_catalog_spelling(path, validated, root) == catalog_path)
            .ok_or_else(|| "Не удалось подтвердить текущий файл истории".to_owned())?;
        for literal in std::iter::once(path).chain(catalog_path.as_deref()) {
            scoped.remove((literal, &identity.id, &identity.cwd, &identity.created_at));
        }
    }
    remove_session_title_pin(&key, &mut settings.session_title_pins);
    if let Some(title) = title {
        settings.session_title_pins.insert(key, title);
    }
    Ok(())
}

pub(crate) fn remove_deleted_title_overlays(
    settings: &mut AppSettings,
    requested: &str,
    validated: &Path,
    root: &Path,
) -> bool {
    let removed = settings.session_tab_title_pins.remove_path(requested);
    // Just the exact requested spelling and its proved catalog root
    // substitution, not any other spelling resolving to the file.
    let catalog_removed =
        title_catalog_spelling(requested, validated, root).is_some_and(|literal| {
            literal != requested && settings.session_tab_title_pins.remove_path(&literal)
        });
    removed || catalog_removed
}

pub(crate) fn apply_session_primary_provider_pin(
    session: &mut SessionSummary,
    pins: &BTreeSet<String>,
) {
    apply_session_primary_provider_pin_with(session, pins, path_key);
}

fn apply_session_primary_provider_pin_with(
    session: &mut SessionSummary,
    pins: &BTreeSet<String>,
    key: impl FnOnce(&str) -> String,
) {
    if pins.is_empty() {
        session.primary_provider_pinned = false;
        return;
    }
    session.primary_provider_pinned = pins.contains(&key(&session.file_path))
        || pins.contains(&lexical_path_key(&session.file_path));
}

/// Check the exact catalog row and the currently opened header, not just the
/// cached summary. Called inside the settings transaction after discovery,
/// immediately before its candidate is saved. The journal itself is not edited.
pub(crate) fn verify_tab_title_target<'a>(
    requested: &str,
    original: &Path,
    session_root: &Path,
    expected: &SessionTranscriptIdentity,
    rows: &'a [SessionSummary],
) -> Result<&'a SessionSummary, String> {
    let unavailable = || "Не удалось подтвердить файл истории вкладки".to_owned();
    let key = lexical_path_key(requested);
    let mut candidates = rows
        .iter()
        .filter(|row| lexical_path_key(&row.file_path) == key);
    let row = candidates.next().ok_or_else(unavailable)?;
    if candidates.next().is_some()
        || row.file_path != requested
        || row.id != expected.id
        || row.cwd != expected.cwd
        || row.created_at != expected.created_at
        || expected.id.is_empty()
        || expected.cwd.is_empty()
        || expected.created_at.is_empty()
    {
        return Err(unavailable());
    }
    let path = validated_session_file(requested, session_root)?;
    if path == original
        && read_title_identity(requested, &path, session_root).is_some_and(|identity| {
            identity.id == expected.id
                && identity.cwd == expected.cwd
                && identity.created_at == expected.created_at
        })
    {
        Ok(row)
    } else {
        Err(unavailable())
    }
}

pub(crate) fn remove_session_title_pin(path: &str, pins: &mut BTreeMap<String, String>) -> bool {
    let target = path_key(path);
    let previous_len = pins.len();
    pins.retain(|candidate, _| path_key(candidate) != target);
    pins.len() != previous_len
}

pub(crate) fn remove_session_primary_provider_pin(path: &str, pins: &mut BTreeSet<String>) -> bool {
    let target = path_key(path);
    let previous_len = pins.len();
    pins.retain(|candidate| path_key(candidate) != target);
    pins.len() != previous_len
}

pub(crate) fn transfer_session_primary_provider_pin(
    previous_path: &str,
    active_path: &str,
    pins: &mut BTreeSet<String>,
) -> bool {
    if !remove_session_primary_provider_pin(previous_path, pins) {
        return false;
    }
    remove_session_primary_provider_pin(active_path, pins);
    pins.insert(path_key(active_path));
    true
}

pub(crate) fn normalize_windows_verbatim_path(path: PathBuf) -> PathBuf {
    if !cfg!(windows) {
        return path;
    }
    let normalized = {
        let text = path.to_string_lossy();
        text.strip_prefix(r"\\?\UNC\")
            .map(|stripped| PathBuf::from(format!(r"\\{stripped}")))
            .or_else(|| text.strip_prefix(r"\\?\").map(PathBuf::from))
    };
    normalized.unwrap_or(path)
}

/// Source contract: keep the `-`, `-tmp`, and `--…--` encodings, including case and separator handling, because existing session directories depend on them.
pub fn encode_session_dir_name(cwd: &str) -> String {
    let resolved = PathBuf::from(cwd);
    let resolved = normalize_windows_verbatim_path(
        resolved
            .canonicalize()
            .unwrap_or_else(|_| PathBuf::from(cwd)),
    );
    let home = env::var_os("USERPROFILE")
        .or_else(|| env::var_os("HOME"))
        .map(PathBuf::from)
        .map(normalize_windows_verbatim_path);
    let temp = normalize_windows_verbatim_path(env::temp_dir());

    if let Some(home) = home.as_ref() {
        if let Ok(rel) = resolved.strip_prefix(home) {
            return encode_relative_session_dir_name("-", &rel.to_string_lossy());
        }
    }
    if let Ok(rel) = resolved.strip_prefix(&temp) {
        return encode_relative_session_dir_name("-tmp", &rel.to_string_lossy());
    }

    let text = resolved.to_string_lossy();
    let stripped = text.trim_start_matches(['/', '\\']);
    format!(
        "--{}--",
        stripped.replace(['/', '\\', ':'], "-").trim_matches('-')
    )
}

fn encode_relative_session_dir_name(prefix: &str, relative: &str) -> String {
    let encoded = relative.replace(['/', '\\', ':'], "-");
    if encoded.is_empty() {
        prefix.trim_end_matches('-').to_owned()
    } else if prefix.ends_with('-') {
        format!("{prefix}{encoded}")
    } else {
        format!("{prefix}-{encoded}")
    }
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum AtomicWriteMode {
    Regular,
    Private,
    PreserveExistingAccess,
}

pub(crate) fn atomic_write_file(destination: &Path, contents: &[u8]) -> Result<(), String> {
    atomic_write_file_with(destination, contents, replace_file_atomically)
}

pub(crate) fn atomic_write_private_file(destination: &Path, contents: &[u8]) -> Result<(), String> {
    atomic_write_file_with_mode(
        destination,
        contents,
        AtomicWriteMode::Private,
        replace_file_atomically,
    )
}

pub(crate) fn replace_existing_file_preserving_access(
    destination: &Path,
    contents: &[u8],
) -> Result<(), String> {
    crate::model_file_access::require_supported()?;
    atomic_write_file_with_mode(
        destination,
        contents,
        AtomicWriteMode::PreserveExistingAccess,
        replace_file_atomically,
    )
}

fn atomic_write_file_with<F>(destination: &Path, contents: &[u8], replace: F) -> Result<(), String>
where
    F: FnOnce(&Path, &Path) -> io::Result<()>,
{
    atomic_write_file_with_mode(destination, contents, AtomicWriteMode::Regular, replace)
}

fn atomic_write_file_with_mode<F>(
    destination: &Path,
    contents: &[u8],
    mode: AtomicWriteMode,
    replace: F,
) -> Result<(), String>
where
    F: FnOnce(&Path, &Path) -> io::Result<()>,
{
    let parent = destination.parent().ok_or_else(|| {
        format!(
            "Не удалось определить каталог для {}",
            destination.display()
        )
    })?;
    let permissions = (mode == AtomicWriteMode::Regular)
        .then(|| {
            fs::metadata(destination)
                .ok()
                .map(|metadata| metadata.permissions())
        })
        .flatten();

    if mode == AtomicWriteMode::Private {
        harden_private_directory(parent).map_err(|error| {
            format!(
                "Не удалось ограничить права каталога {}: {error}",
                parent.display()
            )
        })?;
        harden_existing_private_file(destination).map_err(|error| {
            format!(
                "Не удалось ограничить права {}: {error}",
                destination.display()
            )
        })?;
    }

    let mut temporary = None;
    for _ in 0..16 {
        let candidate = parent.join(format!(
            ".atomic-{}-{}.tmp",
            std::process::id(),
            rand::random::<u64>()
        ));
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        match options.open(&candidate) {
            Ok(file) => {
                if mode == AtomicWriteMode::Private {
                    if let Err(error) = harden_private_file(&candidate) {
                        drop(file);
                        let _ = fs::remove_file(&candidate);
                        return Err(format!(
                            "Не удалось ограничить права временного файла {}: {error}",
                            candidate.display()
                        ));
                    }
                }
                temporary = Some((candidate, file));
                break;
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(format!(
                    "Не удалось создать временный файл рядом с {}: {error}",
                    destination.display()
                ))
            }
        }
    }
    let (temporary_path, mut temporary_file) = temporary.ok_or_else(|| {
        format!(
            "Не удалось создать уникальный временный файл рядом с {}",
            destination.display()
        )
    })?;

    let result = (|| -> io::Result<()> {
        let preserved_permissions = if mode == AtomicWriteMode::PreserveExistingAccess {
            Some(crate::model_file_access::preserve(
                destination,
                &temporary_file,
            )?)
        } else {
            permissions
        };
        temporary_file.write_all(contents)?;
        temporary_file.flush()?;
        if let Some(permissions) = preserved_permissions {
            temporary_file.set_permissions(permissions)?;
        }
        temporary_file.sync_all()?;
        drop(temporary_file);
        replace(&temporary_path, destination)?;
        sync_parent_directory(parent)
    })();

    if let Err(error) = result {
        let _ = fs::remove_file(&temporary_path);
        return Err(format!(
            "Не удалось атомарно записать {}: {error}",
            destination.display()
        ));
    }
    Ok(())
}

fn harden_existing_private_file(path: &Path) -> io::Result<()> {
    match harden_private_file(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

pub(crate) fn harden_private_file(path: &Path) -> io::Result<()> {
    harden_private_path(path, false)
}

pub(crate) fn harden_private_directory(path: &Path) -> io::Result<()> {
    harden_private_path(path, true)
}

fn harden_private_path(path: &Path, directory: bool) -> io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_type().is_symlink() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!(
                "private path must not be a symbolic link: {}",
                path.display()
            ),
        ));
    }
    if metadata.is_dir() != directory {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("private path has an unexpected type: {}", path.display()),
        ));
    }
    if directory {
        set_private_directory_permissions(path)
    } else {
        set_private_file_permissions(path)
    }
}

#[cfg(unix)]
fn set_private_file_permissions(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;

    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
}

#[cfg(unix)]
fn set_private_directory_permissions(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;

    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
}

#[cfg(windows)]
fn set_private_file_permissions(path: &Path) -> io::Result<()> {
    set_private_windows_acl(path, false)
}

#[cfg(windows)]
fn set_private_directory_permissions(path: &Path) -> io::Result<()> {
    set_private_windows_acl(path, true)
}

// Win32 ACL and rename APIs require an absolute verbatim path for long names.
// Convert only at the FFI boundary; persisted filesystem identities stay unchanged.
#[cfg(windows)]
pub(crate) fn windows_api_path(path: &Path) -> io::Result<Vec<u16>> {
    use std::{
        os::windows::ffi::OsStrExt,
        path::{Component, Prefix},
    };

    let absolute = std::path::absolute(path)?;
    let (prefix, skip) = match absolute.components().next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::Disk(_) => (r"\\?\", 0),
            Prefix::UNC(_, _) => (r"\\?\UNC\", 2),
            _ => ("", 0),
        },
        _ => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Windows path has no prefix",
            ))
        }
    };
    let mut wide = Vec::with_capacity(absolute.as_os_str().len() + prefix.len() + 1);
    wide.extend(prefix.encode_utf16());
    wide.extend(absolute.as_os_str().encode_wide().skip(skip).map(|unit| {
        if unit == u16::from(b'/') {
            u16::from(b'\\')
        } else {
            unit
        }
    }));
    wide.push(0);
    Ok(wide)
}

#[cfg(windows)]
pub(crate) fn current_process_user_sid(
    storage: &mut Vec<usize>,
) -> io::Result<windows_sys::Win32::Security::PSID> {
    use std::{ffi::c_void, ptr};
    use windows_sys::Win32::{
        Foundation::{CloseHandle, HANDLE},
        Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER},
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    };

    struct TokenHandle(HANDLE);

    impl Drop for TokenHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    let mut token = ptr::null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let token = TokenHandle(token);
    let mut required = 0_u32;
    unsafe {
        GetTokenInformation(token.0, TokenUser, ptr::null_mut(), 0, &mut required);
    }
    if required < std::mem::size_of::<TOKEN_USER>() as u32 {
        return Err(io::Error::last_os_error());
    }
    let word_size = std::mem::size_of::<usize>();
    let words = (required as usize).div_ceil(word_size);
    storage.clear();
    storage.resize(words, 0);
    if unsafe {
        GetTokenInformation(
            token.0,
            TokenUser,
            storage.as_mut_ptr().cast::<c_void>(),
            required,
            &mut required,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let user = unsafe { &*storage.as_ptr().cast::<TOKEN_USER>() };
    if user.User.Sid.is_null() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Windows did not return the current user SID",
        ));
    }
    Ok(user.User.Sid)
}

#[cfg(windows)]
fn well_known_windows_sid(
    kind: i32,
    storage: &mut [u32; 17],
) -> io::Result<windows_sys::Win32::Security::PSID> {
    use std::{ffi::c_void, ptr};
    use windows_sys::Win32::Security::{CreateWellKnownSid, SECURITY_MAX_SID_SIZE};

    let mut size = SECURITY_MAX_SID_SIZE;
    let sid = storage.as_mut_ptr().cast::<c_void>();
    if unsafe { CreateWellKnownSid(kind, ptr::null_mut(), sid, &mut size) } == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(sid)
    }
}

#[cfg(windows)]
fn set_private_windows_acl(path: &Path, directory: bool) -> io::Result<()> {
    use std::{ffi::c_void, ptr};
    use windows_sys::Win32::{
        Foundation::{LocalFree, ERROR_SUCCESS},
        Security::{
            Authorization::{
                SetEntriesInAclW, SetNamedSecurityInfoW, EXPLICIT_ACCESS_W, NO_MULTIPLE_TRUSTEE,
                SET_ACCESS, SE_FILE_OBJECT, TRUSTEE_IS_SID, TRUSTEE_IS_USER,
                TRUSTEE_IS_WELL_KNOWN_GROUP, TRUSTEE_W,
            },
            WinBuiltinAdministratorsSid, WinLocalSystemSid, DACL_SECURITY_INFORMATION,
            PROTECTED_DACL_SECURITY_INFORMATION, PSID, SUB_CONTAINERS_AND_OBJECTS_INHERIT,
        },
        Storage::FileSystem::FILE_ALL_ACCESS,
    };

    struct LocalAllocation(*mut c_void);

    impl Drop for LocalAllocation {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    LocalFree(self.0);
                }
            }
        }
    }

    fn win32_status(status: u32) -> io::Result<()> {
        if status == ERROR_SUCCESS {
            Ok(())
        } else {
            Err(io::Error::from_raw_os_error(status as i32))
        }
    }

    fn access_entry(sid: PSID, inheritance: u32, trustee_type: i32) -> EXPLICIT_ACCESS_W {
        EXPLICIT_ACCESS_W {
            grfAccessPermissions: FILE_ALL_ACCESS,
            grfAccessMode: SET_ACCESS,
            grfInheritance: inheritance,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: ptr::null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: trustee_type,
                ptstrName: sid.cast::<u16>(),
            },
        }
    }

    let path = windows_api_path(path)?;
    let mut current_user_storage = Vec::new();
    let current_user = current_process_user_sid(&mut current_user_storage)?;
    let mut system_storage = [0_u32; 17];
    let mut administrators_storage = [0_u32; 17];
    let system = well_known_windows_sid(WinLocalSystemSid, &mut system_storage)?;
    let administrators =
        well_known_windows_sid(WinBuiltinAdministratorsSid, &mut administrators_storage)?;
    let inheritance = if directory {
        SUB_CONTAINERS_AND_OBJECTS_INHERIT
    } else {
        0
    };
    let entries = [
        access_entry(current_user, inheritance, TRUSTEE_IS_USER),
        access_entry(system, inheritance, TRUSTEE_IS_USER),
        access_entry(administrators, inheritance, TRUSTEE_IS_WELL_KNOWN_GROUP),
    ];
    let mut acl = ptr::null_mut();
    let status = unsafe {
        SetEntriesInAclW(
            entries.len() as u32,
            entries.as_ptr(),
            ptr::null(),
            &mut acl,
        )
    };
    win32_status(status)?;
    let _acl = LocalAllocation(acl.cast::<c_void>());
    let status = unsafe {
        SetNamedSecurityInfoW(
            path.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            ptr::null_mut(),
            ptr::null_mut(),
            acl,
            ptr::null_mut(),
        )
    };
    win32_status(status)
}

#[cfg(all(test, windows))]
pub(crate) fn windows_private_acl_summary(
    path: &Path,
) -> io::Result<(bool, u32, bool, bool, bool)> {
    use std::{ffi::c_void, ptr};
    use windows_sys::Win32::{
        Foundation::{LocalFree, ERROR_SUCCESS},
        Security::{
            AclSizeInformation,
            Authorization::{GetNamedSecurityInfoW, SE_FILE_OBJECT},
            EqualSid, GetAce, GetAclInformation, GetSecurityDescriptorControl,
            WinBuiltinAdministratorsSid, WinLocalSystemSid, ACCESS_ALLOWED_ACE, ACE_HEADER,
            ACL_SIZE_INFORMATION, DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR,
            SE_DACL_PROTECTED,
        },
        Storage::FileSystem::FILE_ALL_ACCESS,
    };

    struct LocalAllocation(*mut c_void);

    impl Drop for LocalAllocation {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    LocalFree(self.0);
                }
            }
        }
    }

    let path = windows_api_path(path)?;
    let mut dacl = ptr::null_mut();
    let mut descriptor: PSECURITY_DESCRIPTOR = ptr::null_mut();
    let status = unsafe {
        GetNamedSecurityInfoW(
            path.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            ptr::null_mut(),
            ptr::null_mut(),
            &mut dacl,
            ptr::null_mut(),
            &mut descriptor,
        )
    };
    if status != ERROR_SUCCESS {
        return Err(io::Error::from_raw_os_error(status as i32));
    }
    let _descriptor = LocalAllocation(descriptor);
    if descriptor.is_null() || dacl.is_null() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Windows did not return a private DACL",
        ));
    }

    let mut control = 0;
    let mut revision = 0;
    if unsafe { GetSecurityDescriptorControl(descriptor, &mut control, &mut revision) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut information = ACL_SIZE_INFORMATION::default();
    if unsafe {
        GetAclInformation(
            dacl,
            (&mut information as *mut ACL_SIZE_INFORMATION).cast(),
            std::mem::size_of::<ACL_SIZE_INFORMATION>() as u32,
            AclSizeInformation,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let mut current_user_storage = Vec::new();
    let current_user = current_process_user_sid(&mut current_user_storage)?;
    let mut system_storage = [0_u32; 17];
    let mut administrators_storage = [0_u32; 17];
    let system = well_known_windows_sid(WinLocalSystemSid, &mut system_storage)?;
    let administrators =
        well_known_windows_sid(WinBuiltinAdministratorsSid, &mut administrators_storage)?;
    let mut has_current_user = false;
    let mut has_system = false;
    let mut has_administrators = false;
    for index in 0..information.AceCount {
        let mut raw_ace = ptr::null_mut();
        if unsafe { GetAce(dacl, index, &mut raw_ace) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let header = unsafe { &*raw_ace.cast::<ACE_HEADER>() };
        if header.AceType != 0 {
            continue;
        }
        let ace = unsafe { &*raw_ace.cast::<ACCESS_ALLOWED_ACE>() };
        if ace.Mask != FILE_ALL_ACCESS {
            continue;
        }
        let sid = (&ace.SidStart as *const u32).cast_mut().cast::<c_void>();
        has_current_user |= unsafe { EqualSid(sid, current_user) } != 0;
        has_system |= unsafe { EqualSid(sid, system) } != 0;
        has_administrators |= unsafe { EqualSid(sid, administrators) } != 0;
    }
    Ok((
        control & SE_DACL_PROTECTED != 0,
        information.AceCount,
        has_current_user,
        has_system,
        has_administrators,
    ))
}

#[cfg(unix)]
pub(crate) fn sync_parent_directory(parent: &Path) -> io::Result<()> {
    fs::File::open(parent)?.sync_all()
}

#[cfg(not(unix))]
pub(crate) fn sync_parent_directory(_parent: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(not(windows))]
fn replace_file_atomically(temporary: &Path, destination: &Path) -> io::Result<()> {
    fs::rename(temporary, destination)
}

#[cfg(windows)]
fn replace_file_atomically(temporary: &Path, destination: &Path) -> io::Result<()> {
    const MOVEFILE_REPLACE_EXISTING: u32 = 0x1;
    const MOVEFILE_WRITE_THROUGH: u32 = 0x8;

    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(
            existing_file_name: *const u16,
            new_file_name: *const u16,
            flags: u32,
        ) -> i32;
    }

    let temporary = windows_api_path(temporary)?;
    let destination = windows_api_path(destination)?;
    let moved = unsafe {
        MoveFileExW(
            temporary.as_ptr(),
            destination.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if moved == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

pub fn validated_session_file(path: &str, session_root: &Path) -> Result<PathBuf, String> {
    let root = session_root
        .canonicalize()
        .map(normalize_windows_verbatim_path)
        .map_err(|error| {
            format!(
                "Не удалось открыть папку сессий {}: {error}",
                session_root.display()
            )
        })?;
    let file = Path::new(path)
        .canonicalize()
        .map(normalize_windows_verbatim_path)
        .map_err(|error| format!("Файл сессии не найден: {path}: {error}"))?;
    if !file.starts_with(&root)
        || file
            .extension()
            .and_then(|value| value.to_str())
            .is_none_or(|extension| !extension.eq_ignore_ascii_case("jsonl"))
        || !file.is_file()
    {
        return Err("Разрешены только JSONL-файлы из папки сессий OMP".to_owned());
    }
    Ok(file)
}

pub(crate) fn delete_session(
    path: &str,
    session_root: &Path,
    lease: &SessionLease,
) -> Result<crate::session_deletion::DeleteOutcome, String> {
    let _import_guard = IMPORT_TRANSACTION_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let file = validated_session_file(path, session_root)?;
    if !lease.owns_path(&file) {
        return Err("[session_lease_failed] Lease не соответствует удаляемой сессии".to_owned());
    }
    let mut warnings = Vec::new();
    let mut blocked = HashSet::new();
    recover_imports_in_directory(
        file.parent().unwrap_or(session_root),
        &mut warnings,
        &mut blocked,
        &HashSet::new(),
        Some(lease),
    );
    if blocked.contains(&file) {
        return Err(format!(
            "Незавершённый импорт {}: восстановление не удалось",
            file.display()
        ));
    }

    crate::session_deletion::delete(&file)
}

pub fn import_sessions(
    requests: &[ImportSessionRequest],
    session_root: &Path,
    active_paths: &HashSet<String>,
) -> Vec<ImportItemResult> {
    requests
        .iter()
        .map(
            |request| match import_session_inactive(request, session_root, active_paths) {
                Ok(result) => result,
                Err(message) => ImportItemResult {
                    source_path: request.path.clone(),
                    destination_path: None,
                    status: ImportItemStatus::Failed,
                    message: Some(message),
                    committed_copy: None,
                },
            },
        )
        .collect()
}

#[cfg(test)]
fn import_session(
    request: &ImportSessionRequest,
    session_root: &Path,
) -> Result<ImportItemResult, String> {
    import_session_inactive(request, session_root, &HashSet::new())
}

fn import_session_inactive(
    request: &ImportSessionRequest,
    session_root: &Path,
    active_paths: &HashSet<String>,
) -> Result<ImportItemResult, String> {
    let source = validated_external_import_source(&request.path)?;
    let target = canonical_project_path(&request.target_cwd)?;
    let target_cwd = target.to_string_lossy().into_owned();
    let bytes = read_bounded_import_source(&source)?;
    let _import_guard = IMPORT_TRANSACTION_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut recovery_warnings = Vec::new();
    let mut blocked = HashSet::new();
    recover_imports_in_directory(
        &session_root.join(encode_session_dir_name(&target_cwd)),
        &mut recovery_warnings,
        &mut blocked,
        active_paths,
        None,
    );
    for warning in recovery_warnings {
        diagnostics::warn("session.import.recovery", &warning.message);
    }
    let text = String::from_utf8_lossy(&bytes);
    let imported = if looks_like_codex_session(&text) {
        import_codex_session(
            &source,
            (&text, &bytes),
            &target_cwd,
            session_root,
            request.mode,
            active_paths,
            &blocked,
        )?
    } else {
        import_omp_session(
            &source,
            &bytes,
            &target_cwd,
            session_root,
            request.mode,
            active_paths,
            &blocked,
        )?
    };
    Ok(ImportItemResult {
        source_path: request.path.clone(),
        destination_path: Some(imported.path.to_string_lossy().into_owned()),
        status: imported.status,
        message: imported
            .local_links_may_not_open
            .then(|| "session_copy_local_links_may_not_open".to_owned()),
        committed_copy: imported.committed_copy,
    })
}

fn import_size_error() -> String {
    format!(
        "Файл импорта больше поддерживаемого лимита {} MiB",
        MAX_IMPORT_BYTES / (1024 * 1024)
    )
}

fn open_regular_import_file(source: &Path) -> Result<(fs::File, fs::Metadata), String> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // A validated regular file can become a FIFO before open. Reach the
        // descriptor check below without waiting for a FIFO writer.
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options
        .open(source)
        .map_err(|error| format!("Не удалось открыть {}: {error}", source.display()))?;
    let metadata = file.metadata().map_err(|error| {
        format!(
            "Не удалось прочитать метаданные {}: {error}",
            source.display()
        )
    })?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err("Импортировать можно только обычный JSONL-файл, не ссылку".to_owned());
    }
    Ok((file, metadata))
}

fn read_bounded_import_source(source: &Path) -> Result<Vec<u8>, String> {
    let (file, metadata) = open_regular_import_file(source)?;
    if metadata.len() > MAX_IMPORT_BYTES {
        return Err(import_size_error());
    }

    let (bytes, overflow) = read_import_bytes(file, MAX_IMPORT_BYTES)
        .map_err(|error| format!("Не удалось прочитать {}: {error}", source.display()))?;
    if overflow {
        return Err(import_size_error());
    }
    // Reject before recovery or destination writes can turn corrupt bytes into
    // apparently valid history through the importers' lossy text projection.
    let text = std::str::from_utf8(&bytes).map_err(|_| {
        "[session_import_invalid_encoding] Файл сессии содержит некорректный UTF-8".to_owned()
    })?;
    // Codex conversion omits unreadable records. Reject the captured snapshot
    // before recovery or writes can replace intact history with a partial copy.
    // Valid unknown records and a complete final record without LF remain valid.
    if looks_like_codex_session(text) {
        for (index, line) in text.lines().enumerate() {
            if !line.trim().is_empty()
                && serde_json::from_str::<serde::de::IgnoredAny>(line).is_err()
            {
                return Err(format!(
                    "[session_import_invalid_codex_json] Некорректная или незавершённая запись Codex JSONL в строке {}",
                    index + 1
                ));
            }
        }
    }
    Ok(bytes)
}

fn read_import_bytes<R: Read>(reader: R, max_bytes: u64) -> io::Result<(Vec<u8>, bool)> {
    let mut bytes = Vec::new();
    reader.take(max_bytes + 1).read_to_end(&mut bytes)?;
    let overflow = bytes.len() as u64 > max_bytes;
    if overflow {
        bytes.truncate(max_bytes as usize);
    }
    Ok((bytes, overflow))
}

fn validated_external_import_source(path: &str) -> Result<PathBuf, String> {
    let candidate = Path::new(path);
    let metadata = fs::symlink_metadata(candidate)
        .map_err(|error| format!("Файл сессии не найден: {path}: {error}"))?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err("Импортировать можно только обычный JSONL-файл, не ссылку".to_owned());
    }
    if metadata.len() > MAX_IMPORT_BYTES {
        return Err(import_size_error());
    }
    if candidate
        .extension()
        .and_then(|extension| extension.to_str())
        .is_none_or(|extension| !extension.eq_ignore_ascii_case("jsonl"))
    {
        return Err("Импортировать можно только JSONL-файл".to_owned());
    }
    candidate
        .canonicalize()
        .map(normalize_windows_verbatim_path)
        .map_err(|error| format!("Не удалось определить путь {path}: {error}"))
}

struct TranscriptRegions {
    file_size_at_open: u64,
    prefix: Vec<u8>,
    tail: Vec<u8>,
    tail_record_start: u64,
    truncated: bool,
    tail_reaches_end: bool,
    whole_file_stamp_stable: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum TranscriptEntryFilter {
    All,
    VerifiedCrossProject,
    CompletedAnswers,
    ComparisonAnswers,
}

#[derive(Default)]
struct AnswerRecordHeader {
    message_type: bool,
    assistant_role: bool,
    message_role: Option<bool>,
}

#[derive(serde::Deserialize)]
#[serde(field_identifier)]
enum AnswerHeaderField {
    #[serde(rename = "type")]
    Kind,
    #[serde(rename = "role")]
    Role,
    #[serde(rename = "message")]
    Message,
    #[serde(other)]
    Other,
}

#[derive(Clone, Copy)]
enum AnswerJsonProbe {
    Ignore,
    MessageType,
    AssistantRole,
}

impl<'de> serde::de::DeserializeSeed<'de> for AnswerJsonProbe {
    type Value = bool;

    fn deserialize<D: serde::Deserializer<'de>>(self, deserializer: D) -> Result<bool, D::Error> {
        deserializer.deserialize_any(self)
    }
}

// IgnoredAny skips Unicode validation. Walk discarded values without building a
// Value tree so malformed tool payloads still produce corruption warnings.
impl<'de> serde::de::Visitor<'de> for AnswerJsonProbe {
    type Value = bool;

    fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("a JSON value")
    }

    fn visit_unit<E: serde::de::Error>(self) -> Result<bool, E> {
        Ok(false)
    }

    fn visit_bool<E: serde::de::Error>(self, _value: bool) -> Result<bool, E> {
        Ok(false)
    }

    fn visit_i64<E: serde::de::Error>(self, _value: i64) -> Result<bool, E> {
        Ok(false)
    }

    fn visit_u64<E: serde::de::Error>(self, _value: u64) -> Result<bool, E> {
        Ok(false)
    }

    fn visit_f64<E: serde::de::Error>(self, _value: f64) -> Result<bool, E> {
        Ok(false)
    }

    fn visit_str<E: serde::de::Error>(self, value: &str) -> Result<bool, E> {
        Ok(match self {
            Self::Ignore => false,
            Self::MessageType => value == "message",
            Self::AssistantRole => value.trim().eq_ignore_ascii_case("assistant"),
        })
    }

    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut values: A) -> Result<bool, A::Error> {
        while values.next_element_seed(Self::Ignore)?.is_some() {}
        Ok(false)
    }

    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut values: A) -> Result<bool, A::Error> {
        while values.next_key_seed(Self::Ignore)?.is_some() {
            values.next_value_seed(Self::Ignore)?;
        }
        Ok(false)
    }
}

impl<'de> serde::Deserialize<'de> for AnswerRecordHeader {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct HeaderVisitor;

        impl<'de> serde::de::Visitor<'de> for HeaderVisitor {
            type Value = AnswerRecordHeader;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("a JSON value")
            }

            fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(AnswerRecordHeader::default())
            }

            fn visit_bool<E: serde::de::Error>(self, _value: bool) -> Result<Self::Value, E> {
                Ok(AnswerRecordHeader::default())
            }

            fn visit_i64<E: serde::de::Error>(self, _value: i64) -> Result<Self::Value, E> {
                Ok(AnswerRecordHeader::default())
            }

            fn visit_u64<E: serde::de::Error>(self, _value: u64) -> Result<Self::Value, E> {
                Ok(AnswerRecordHeader::default())
            }

            fn visit_f64<E: serde::de::Error>(self, _value: f64) -> Result<Self::Value, E> {
                Ok(AnswerRecordHeader::default())
            }

            fn visit_str<E: serde::de::Error>(self, _value: &str) -> Result<Self::Value, E> {
                Ok(AnswerRecordHeader::default())
            }

            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut values: A,
            ) -> Result<Self::Value, A::Error> {
                while values.next_element_seed(AnswerJsonProbe::Ignore)?.is_some() {}
                Ok(AnswerRecordHeader::default())
            }

            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut values: A,
            ) -> Result<Self::Value, A::Error> {
                let mut header = AnswerRecordHeader::default();
                while let Some(field) = values.next_key::<AnswerHeaderField>()? {
                    match field {
                        AnswerHeaderField::Kind => {
                            header.message_type =
                                values.next_value_seed(AnswerJsonProbe::MessageType)?;
                        }
                        AnswerHeaderField::Role => {
                            header.assistant_role =
                                values.next_value_seed(AnswerJsonProbe::AssistantRole)?;
                        }
                        AnswerHeaderField::Message => {
                            header.message_role =
                                Some(values.next_value::<AnswerRecordHeader>()?.assistant_role);
                        }
                        AnswerHeaderField::Other => {
                            values.next_value_seed(AnswerJsonProbe::Ignore)?;
                        }
                    }
                }
                Ok(header)
            }
        }

        deserializer.deserialize_any(HeaderVisitor)
    }
}

pub(crate) fn search_project_dialogue(
    workspace_path: &str,
    candidates: &[ProjectDialogueCandidate],
    query: &str,
    session_root: &Path,
) -> Result<ProjectDialogueSearch, String> {
    let query = query.trim();
    if !(2..=100).contains(&query.chars().count()) || query.chars().any(char::is_control) {
        return Err("Для поиска нужен текст от 2 до 100 символов".to_owned());
    }
    if candidates.len() > PROJECT_DIALOGUE_MAX_SESSIONS
        || workspace_path.len() > 16_384
        || !Path::new(workspace_path).is_absolute()
        || candidates.iter().any(|candidate| {
            candidate.path.len() > 16_384
                || !Path::new(&candidate.path).is_absolute()
                || candidate.session_id.is_empty()
                || candidate.session_id.len() > 1024
        })
    {
        return Err("Некорректная область поиска по проекту".to_owned());
    }
    // No follow-up operation may queue multiple transcript scans at once.
    static ACTIVE: Mutex<()> = Mutex::new(());
    let _guard = ACTIVE
        .try_lock()
        .map_err(|_| "Поиск по истории уже выполняется".to_owned())?;
    search_project_dialogue_in_files(workspace_path, candidates, query, session_root)
}

fn search_project_dialogue_in_files(
    workspace_path: &str,
    candidates: &[ProjectDialogueCandidate],
    query: &str,
    session_root: &Path,
) -> Result<ProjectDialogueSearch, String> {
    let expected_cwd = normalize_windows_verbatim_path(PathBuf::from(workspace_path));
    let canonical_cwd = canonical_project_path(workspace_path).ok();
    let canonical_root = session_root
        .canonicalize()
        .map(normalize_windows_verbatim_path)
        .map_err(|_| "Папка сессий недоступна".to_owned())?;
    let folded_query = fold_dialogue_query(query);
    let mut result = ProjectDialogueSearch::default();
    let mut seen = HashSet::new();
    for candidate in candidates {
        let requested_path = &candidate.path;
        let Ok(path) = validated_session_file(requested_path, session_root) else {
            result.skipped_sessions += 1;
            continue;
        };
        if !seen.insert(path.clone()) {
            continue;
        }
        let Ok(mut file) = open_regular_session_snapshot(&path, &canonical_root) else {
            result.skipped_sessions += 1;
            continue;
        };
        let matches = |bytes: &[u8]| {
            project_dialogue_header(bytes).is_some_and(|(id, cwd)| {
                id == candidate.session_id
                    && (cwd == expected_cwd || canonical_cwd.as_ref() == Some(&cwd))
            })
        };
        // Check the project and session on this descriptor before reading the tail.
        // Never canonicalize a path that came from untrusted session content.
        let read_header = |file: &mut fs::File| -> io::Result<Vec<u8>> {
            file.seek(SeekFrom::Start(0))?;
            let mut header = Vec::new();
            Read::by_ref(file)
                .take(PROJECT_DIALOGUE_PREFIX_BYTES as u64)
                .read_to_end(&mut header)?;
            file.seek(SeekFrom::Start(0))?;
            Ok(header)
        };
        if !read_header(&mut file).is_ok_and(|header| matches(&header)) {
            result.skipped_sessions += 1;
            continue;
        }
        let Ok(regions) = read_transcript_regions_from_file(
            &mut file,
            &path,
            PROJECT_DIALOGUE_PREFIX_BYTES,
            PROJECT_DIALOGUE_TAIL_BYTES,
            false,
        ) else {
            result.skipped_sessions += 1;
            continue;
        };
        // A concurrent rewrite between reading the header and the retained
        // regions must not move a result into a different project.
        if !matches(&regions.prefix) || !read_header(&mut file).is_ok_and(|header| matches(&header))
        {
            result.skipped_sessions += 1;
            continue;
        }
        result.scanned_sessions += 1;
        if regions.truncated {
            result.partial_sessions += 1;
        }
        if let Some(hit) = recent_dialogue_match(&regions, &folded_query, requested_path) {
            result.hits.push(hit);
        }
    }
    Ok(result)
}

fn project_dialogue_header_record(prefix: &[u8]) -> Option<Value> {
    prefix
        .split(|byte| *byte == b'\n')
        .filter(|row| !row.iter().all(u8::is_ascii_whitespace))
        .take(12)
        .filter_map(|row| serde_json::from_slice::<Value>(row).ok())
        .find(|value| value.get("type").and_then(Value::as_str) == Some("session"))
}

fn project_dialogue_header(prefix: &[u8]) -> Option<(String, PathBuf)> {
    let value = project_dialogue_header_record(prefix)?;
    let id = value.get("id")?.as_str()?.to_owned();
    let cwd = PathBuf::from(value.get("cwd")?.as_str()?);
    cwd.is_absolute()
        .then(|| (id, normalize_windows_verbatim_path(cwd)))
}

fn fold_dialogue_query(query: &str) -> String {
    query.chars().flat_map(char::to_lowercase).collect()
}

fn record_fingerprint(row: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut output = String::with_capacity(64);
    for byte in Sha256::digest(row.strip_suffix(b"\n").unwrap_or(row)) {
        let _ = write!(output, "{byte:02x}");
    }
    output
}

fn reverse_records(region: &[u8], start: u64) -> impl Iterator<Item = (u64, &[u8])> {
    let mut remaining = region.len();
    region.rsplit(|byte| *byte == b'\n').map(move |row| {
        remaining = remaining.saturating_sub(row.len());
        let offset = start + remaining as u64;
        remaining = remaining.saturating_sub(1);
        (offset, row)
    })
}

fn recent_dialogue_match(
    regions: &TranscriptRegions,
    query: &str,
    path: &str,
) -> Option<ProjectDialogueHit> {
    for (offset, row) in reverse_records(&regions.tail, regions.tail_record_start)
        .chain(reverse_records(&regions.prefix, 0))
    {
        let Ok(value) = serde_json::from_slice::<Value>(row) else {
            continue;
        };
        if value.get("type").and_then(Value::as_str) != Some("message") {
            continue;
        }
        let message = value.get("message").unwrap_or(&value);
        let Some(role) = message
            .get("role")
            .and_then(Value::as_str)
            .map(|role| role.trim().to_ascii_lowercase())
            .filter(|role| matches!(role.as_str(), "user" | "assistant"))
        else {
            continue;
        };
        let (_, dialogue, _) = transcript_content_texts(message.get("content"));
        if let Some(excerpt) = project_dialogue_excerpt(&dialogue, query) {
            return Some(ProjectDialogueHit {
                path: path.to_owned(),
                role,
                excerpt,
                anchor: ProjectDialogueAnchor {
                    byte_offset: offset.to_string(),
                    row_sha256: record_fingerprint(row),
                },
            });
        }
    }
    None
}

fn project_dialogue_excerpt(dialogue: &str, query: &str) -> Option<String> {
    let folded = fold_dialogue_query(dialogue);
    let byte_offset = folded.find(query)?;
    let focus = folded[..byte_offset].chars().count();
    let origin = dialogue
        .chars()
        .scan(0, |offset, ch| {
            *offset += ch.to_lowercase().count();
            Some(*offset)
        })
        .position(|end| focus < end)?;
    let left = origin.saturating_sub(36);
    let mut chars = dialogue.chars().skip(left);
    let text: String = chars
        .by_ref()
        .take(PROJECT_DIALOGUE_EXCERPT_CHARS)
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect();
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    Some(format!(
        "{}{}{}",
        if left != 0 { "…" } else { "" },
        text,
        if chars.next().is_some() { "…" } else { "" },
    ))
}

fn open_regular_session_snapshot(path: &Path, canonical_root: &Path) -> io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "not a regular session file",
        ));
    }
    let final_path = opened_session_snapshot_path(&file)?;
    if final_path != path || !final_path.starts_with(canonical_root) {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "session file identity changed",
        ));
    }
    Ok(file)
}

#[cfg(target_os = "linux")]
fn opened_session_snapshot_path(file: &fs::File) -> io::Result<PathBuf> {
    use std::os::fd::AsRawFd;
    fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd()))
}

#[cfg(windows)]
fn opened_session_snapshot_path(file: &fs::File) -> io::Result<PathBuf> {
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;
    let mut units = vec![0_u16; 32_768];
    // Both the open handle and writable UTF-16 buffer outlive this call.
    let len = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            units.as_mut_ptr(),
            units.len() as u32,
            0,
        )
    } as usize;
    if len == 0 {
        return Err(io::Error::last_os_error());
    }
    if len >= units.len() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "session path is too long",
        ));
    }
    Ok(normalize_windows_verbatim_path(PathBuf::from(
        std::ffi::OsString::from_wide(&units[..len]),
    )))
}

#[cfg(not(any(target_os = "linux", windows)))]
fn opened_session_snapshot_path(_file: &fs::File) -> io::Result<PathBuf> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "session snapshot platform",
    ))
}

pub(crate) fn with_session_import_guard<T>(read: impl FnOnce() -> T) -> T {
    let _guard = IMPORT_TRANSACTION_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    read()
}

pub fn read_session_transcript(
    path: &str,
    session_root: &Path,
) -> Result<SessionTranscript, String> {
    read_session_transcript_with_limits(
        path,
        session_root,
        TRANSCRIPT_PREFIX_BYTES,
        TRANSCRIPT_TAIL_BYTES,
    )
}

pub(crate) fn read_session_transcript_at_match(
    path: &str,
    session_root: &Path,
    anchor: &ProjectDialogueAnchor,
) -> Result<SessionTranscript, String> {
    read_session_transcript_with_filter(
        path,
        session_root,
        TRANSCRIPT_PREFIX_BYTES,
        TRANSCRIPT_TAIL_BYTES,
        TranscriptEntryFilter::All,
        Some(anchor),
    )
}

pub(crate) fn read_scoped_project_dialogue(
    requested: &str,
    session_root: &Path,
    scope: &ProjectDialogueReadScope,
    anchor: Option<&ProjectDialogueAnchor>,
) -> Result<SessionTranscript, String> {
    let unverified = || "Не удалось подтвердить выбранную сессию".to_owned();
    if scope.session_id.is_empty()
        || scope.session_id.len() > 1024
        || scope.created_at.len() > 1024
        || scope.cwd.len() > 16_384
        || !Path::new(&scope.cwd).is_absolute()
        || scope.workspace_path.len() > 16_384
        || !Path::new(&scope.workspace_path).is_absolute()
    {
        return Err(unverified());
    }
    let cwd = normalize_windows_verbatim_path(PathBuf::from(&scope.cwd));
    let workspace = normalize_windows_verbatim_path(PathBuf::from(&scope.workspace_path));
    if cwd != workspace && canonical_project_path(&scope.workspace_path).ok().as_ref() != Some(&cwd)
    {
        return Err(unverified());
    }
    let path = validated_session_file(requested, session_root)?;
    let root = session_root
        .canonicalize()
        .map(normalize_windows_verbatim_path)
        .map_err(|_| unverified())?;
    let mut file = open_regular_session_snapshot(&path, &root).map_err(|_| unverified())?;
    let stamp = |file: &fs::File| -> io::Result<SessionFileStamp> {
        let metadata = file.metadata()?;
        Ok(SessionFileStamp {
            size: metadata.len(),
            modified: metadata.modified()?,
        })
    };
    let before = stamp(&file).map_err(|_| unverified())?;
    let regions = read_transcript_regions_from_file(
        &mut file,
        &path,
        TRANSCRIPT_PREFIX_BYTES,
        TRANSCRIPT_TAIL_BYTES,
        false, // Scoped reads never surface saved launch schedules.
    )?;
    let header = project_dialogue_header_record(&regions.prefix).ok_or_else(unverified)?;
    if stamp(&file).ok() != Some(before)
        || opened_session_snapshot_path(&file).ok().as_ref() != Some(&path)
        || header.get("id").and_then(Value::as_str) != Some(scope.session_id.as_str())
        || header.get("cwd").and_then(Value::as_str) != Some(scope.cwd.as_str())
        || header
            .get("timestamp")
            .and_then(Value::as_str)
            .unwrap_or_default()
            != scope.created_at
    {
        return Err(unverified());
    }
    // Both metadata and dialogue come from the same captured bytes. Never attach
    // a matching summary read from a previous file to a replacement's messages.
    let names = load_codex_thread_names();
    let session = parse_session_regions(&path, &regions)?
        .map(|parsed| parsed.with_names(&names.titles))
        .filter(|session| {
            session.id == scope.session_id
                && session.cwd == scope.cwd
                && session.created_at == scope.created_at
        })
        .ok_or_else(unverified)?;
    let transcript =
        assemble_session_transcript(&path, session, regions, TranscriptEntryFilter::All, anchor);
    if anchor.is_some() && transcript.matched_entry_index.is_none() {
        return Err(
            "[project_dialogue_match_stale] Исходное совпадение больше недоступно".to_owned(),
        );
    }
    Ok(transcript)
}

pub fn read_session_answers(path: &str, session_root: &Path) -> Result<SessionTranscript, String> {
    read_session_transcript_with_filter(
        path,
        session_root,
        TRANSCRIPT_PREFIX_BYTES,
        TRANSCRIPT_TAIL_BYTES,
        TranscriptEntryFilter::CompletedAnswers,
        None,
    )
}

pub(crate) fn read_saved_answer_preview(
    requested: &str,
    session_root: &Path,
    expected_id: &str,
    expected_project_key: &str,
    expected_created_at: &str,
) -> Result<SavedAnswerPreview, String> {
    read_verified_saved_answer_regions(
        requested,
        session_root,
        expected_id,
        expected_project_key,
        expected_created_at,
        None,
    )
    .map(saved_answer_preview_from_regions)
}

pub(crate) fn read_saved_answer_previews(
    requested: &str,
    session_root: &Path,
    expected_id: &str,
    expected_project_key: &str,
    expected_created_at: &str,
    expected_cwd: &str,
) -> Result<SavedAnswerPreviewBatch, String> {
    read_verified_saved_answer_regions(
        requested,
        session_root,
        expected_id,
        expected_project_key,
        expected_created_at,
        Some(expected_cwd),
    )
    .map(saved_answer_previews_from_regions)
}

// This reader checks identity against the very same retained bytes that feed answer
// extraction. Do not take identity from the discovery cache or a separate file open.
fn read_verified_saved_answer_regions(
    requested: &str,
    session_root: &Path,
    expected_id: &str,
    expected_project_key: &str,
    expected_created_at: &str,
    expected_cwd: Option<&str>,
) -> Result<TranscriptRegions, String> {
    let path = validated_session_file(requested, session_root)?;
    // Canonicalization can otherwise redirect an exact selection to another file inside the root.
    if expected_cwd.is_some() && !matches_transcript_path(requested, session_root, &path) {
        return Err("Не удалось подтвердить выбранную сессию".to_owned());
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let mut file = options
        .open(&path)
        .map_err(|error| format!("Не удалось открыть {}: {error}", path.display()))?;
    let is_regular = file
        .metadata()
        .map(|metadata| metadata.is_file() && !metadata.file_type().is_symlink())
        .unwrap_or(false);
    if !is_regular {
        return Err("Ожидался обычный файл сессии OMP".to_owned());
    }
    let check_header = |file: &mut fs::File| -> Result<(), String> {
        file.seek(SeekFrom::Start(0))
            .map_err(|_| "Не удалось проверить заголовок сессии OMP".to_owned())?;
        let mut metadata = Vec::new();
        Read::by_ref(file)
            .take(SAVED_ANSWER_HEADER_BYTES)
            .read_to_end(&mut metadata)
            .map_err(|_| "Не удалось проверить заголовок сессии OMP".to_owned())?;
        verify_saved_answer_header(
            &metadata,
            expected_id,
            expected_project_key,
            expected_created_at,
            expected_cwd,
        )
    };
    let before = open_transcript_stamp(&file)
        .ok_or_else(|| "Не удалось подтвердить выбранный файл сессии".to_owned())?;
    check_header(&mut file)?;
    file.seek(SeekFrom::Start(0))
        .map_err(|_| "Не удалось перейти к началу сессии OMP".to_owned())?;
    let regions = read_transcript_regions_from_file(
        &mut file,
        &path,
        TRANSCRIPT_PREFIX_BYTES,
        TRANSCRIPT_TAIL_BYTES,
        false,
    )?;
    verify_saved_answer_header(
        &regions.prefix,
        expected_id,
        expected_project_key,
        expected_created_at,
        expected_cwd,
    )?;
    // An in-place rewrite can preserve the open descriptor but replace the header
    // between prefix and tail reads. Check the header again on that descriptor.
    check_header(&mut file)?;
    if open_transcript_stamp(&file) != Some(before)
        || validated_session_file(requested, session_root)? != path
    {
        return Err("Сохранённая сессия изменилась во время чтения".to_owned());
    }
    Ok(regions)
}

fn verify_saved_answer_header(
    prefix: &[u8],
    expected_id: &str,
    expected_project_key: &str,
    expected_created_at: &str,
    expected_cwd: Option<&str>,
) -> Result<(), String> {
    let mismatch = || "Сохранённая сессия больше не соответствует выбранной".to_owned();
    // OMP may write a title slot before the session record. A random later JSONL
    // record must not stand in for the header of the captured file.
    let mut metadata = prefix
        .split(|byte| *byte == b'\n')
        .filter(|row| !row.iter().all(u8::is_ascii_whitespace));
    let mut header: Value =
        serde_json::from_slice(metadata.next().ok_or_else(mismatch)?).map_err(|_| mismatch())?;
    if header.get("type").and_then(Value::as_str) == Some("title") {
        header = serde_json::from_slice(metadata.next().ok_or_else(mismatch)?)
            .map_err(|_| mismatch())?;
    }
    // path_key("/") is empty on Unix; the header cwd, not its normalized key,
    // is required to be nonempty.
    if expected_id.is_empty()
        || expected_created_at.is_empty()
        || header.get("timestamp").and_then(Value::as_str) != Some(expected_created_at)
        || header.get("type").and_then(Value::as_str) != Some("session")
        || header.get("id").and_then(Value::as_str) != Some(expected_id)
        || header
            .get("cwd")
            .and_then(Value::as_str)
            .filter(|cwd| !cwd.trim().is_empty())
            .is_none_or(|cwd| {
                expected_cwd.is_some_and(|expected| cwd != expected)
                    || path_key(cwd) != expected_project_key
            })
    {
        return Err(mismatch());
    }
    Ok(())
}

fn saved_answer_preview_from_regions(regions: TranscriptRegions) -> SavedAnswerPreview {
    // Preserve the original latest-answer behavior and only crop its final
    // selected body, not every older answer during a default comparison.
    let mut newest = None;
    let partial = visit_saved_comparison_answers(&regions, |entry, record| {
        newest = Some(saved_answer_preview_for_record(entry, record));
    });
    let mut preview = newest.unwrap_or(SavedAnswerPreview {
        body: String::new(),
        timestamp: None,
        author_model: None,
        recorded_tokens: None,
        recorded_timing: None,
        partial: false,
        cropped: false,
    });
    crop_saved_answer_preview(&mut preview);
    preview.partial = partial;
    preview
}

fn saved_answer_previews_from_regions(regions: TranscriptRegions) -> SavedAnswerPreviewBatch {
    let mut answers = VecDeque::with_capacity(SAVED_ANSWER_PREVIEW_BATCH);
    let mut older_omitted = false;
    let partial = visit_saved_comparison_answers(&regions, |entry, record| {
        if answers.len() == SAVED_ANSWER_PREVIEW_BATCH {
            let _ = answers.pop_front();
            older_omitted = true;
        }
        // Crop immediately; at most eight bounded bodies are retained, and
        // attribution comes exclusively from this same record.
        let mut preview = saved_answer_preview_for_record(entry, record);
        crop_saved_answer_preview(&mut preview);
        answers.push_back(preview);
    });
    for answer in &mut answers {
        answer.partial = partial;
    }
    SavedAnswerPreviewBatch {
        answers: answers.into(),
        partial,
        older_omitted,
    }
}

fn saved_answer_preview_for_record(entry: TranscriptEntry, record: &Value) -> SavedAnswerPreview {
    let timestamp =
        (!entry.timestamp.is_empty() && entry.timestamp.len() <= 64).then_some(entry.timestamp);
    SavedAnswerPreview {
        body: entry.dialogue_text.unwrap_or_default(),
        timestamp,
        author_model: saved_answer_model(record),
        recorded_tokens: saved_answer_tokens(record),
        recorded_timing: recorded_answer_timing(record),
        partial: false,
        cropped: false,
    }
}

fn crop_saved_answer_preview(preview: &mut SavedAnswerPreview) {
    if preview.body.len() > SAVED_ANSWER_PREVIEW_BYTES {
        let mut boundary = SAVED_ANSWER_PREVIEW_BYTES;
        while !preview.body.is_char_boundary(boundary) {
            boundary -= 1;
        }
        // Do not retain a potentially much larger allocation after cropping.
        preview.body = preview.body[..boundary].to_owned();
        preview.cropped = true;
    }
}

fn visit_saved_comparison_answers(
    regions: &TranscriptRegions,
    mut remember_answer: impl FnMut(TranscriptEntry, &Value),
) -> bool {
    let mut index = 0;
    let mut accepted_count = 0;
    let mut schedule = None;
    let (prefix_malformed, prefix_incomplete, _) = parse_transcript_region(
        &regions.prefix,
        0,
        !regions.truncated,
        &mut index,
        &mut accepted_count,
        &mut remember_answer,
        TranscriptEntryFilter::ComparisonAnswers,
        &mut schedule,
        None,
        None,
    );
    let (tail_malformed, tail_incomplete, _) = parse_transcript_region(
        &regions.tail,
        regions.tail_record_start,
        regions.tail_reaches_end,
        &mut index,
        &mut accepted_count,
        &mut remember_answer,
        TranscriptEntryFilter::ComparisonAnswers,
        &mut schedule,
        None,
        None,
    );
    regions.truncated
        || prefix_malformed > 0
        || tail_malformed > 0
        || prefix_incomplete
        || tail_incomplete
}

// Use only attribution on the same message as the returned dialogue.
fn saved_answer_model(record: &Value) -> Option<SavedAnswerModel> {
    fn identifier(value: Option<&Value>, max_bytes: usize) -> Option<String> {
        let text = value?.as_str()?;
        (!text.is_empty()
            && text.len() <= max_bytes
            && text.trim() == text
            && !text.chars().any(|ch| {
                ch.is_control()
                    || matches!(
                        ch,
                        '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
                    )
            }))
        .then(|| text.to_owned())
    }

    let message = record.get("message").unwrap_or(record);
    Some(SavedAnswerModel {
        id: identifier(message.get("model"), 256)?,
        provider: identifier(message.get("provider"), 128),
    })
}

// An OMP completion can persist four zeroes if the provider never sent usage.
fn saved_answer_tokens(record: &Value) -> Option<SavedAnswerTokens> {
    let stats = record.get("message").unwrap_or(record).get("usage")?;
    let tokens = SavedAnswerTokens {
        input: stats.get("input")?.as_u64()?,
        cache_read: stats.get("cacheRead")?.as_u64()?,
        cache_write: stats.get("cacheWrite")?.as_u64()?,
        output: stats.get("output")?.as_u64()?,
    };
    let sum = tokens
        .input
        .checked_add(tokens.cache_read)?
        .checked_add(tokens.cache_write)?
        .checked_add(tokens.output)?;
    // Keep every number and the sum exact in the frontend.
    (1..=(1u64 << 53) - 1).contains(&sum).then_some(tokens)
}

fn read_session_transcript_with_limits(
    path: &str,
    session_root: &Path,
    prefix_limit: usize,
    tail_limit: usize,
) -> Result<SessionTranscript, String> {
    read_session_transcript_with_filter(
        path,
        session_root,
        prefix_limit,
        tail_limit,
        TranscriptEntryFilter::All,
        None,
    )
}

pub(crate) fn read_verified_session_transcript(
    requested: &str,
    session_root: &Path,
    expected: &SessionTranscriptIdentity,
) -> Result<SessionTranscript, String> {
    let (path, mut file) = open_verified_transcript(requested, session_root)?;
    let unverified = || "Не удалось подтвердить выбранную сессию".to_owned();
    let before = open_transcript_stamp(&file).ok_or_else(unverified)?;
    let before_matches = before.size <= (TRANSCRIPT_PREFIX_BYTES + TRANSCRIPT_TAIL_BYTES) as u64
        && open_header_matches(&mut file, |bytes| {
            transcript_header_matches(bytes, expected)
        });
    file.seek(SeekFrom::Start(0)).map_err(|_| unverified())?;
    let regions = read_transcript_regions_from_file(
        &mut file,
        &path,
        TRANSCRIPT_PREFIX_BYTES,
        TRANSCRIPT_TAIL_BYTES,
        false, // Cross-project reading does not surface saved launch schedules.
    )?;
    // Bind both the metadata and the returned body to the captured bytes.
    // Prefix and tail use the same open file; cached discovery is not evidence.
    if open_transcript_stamp(&file) != Some(before)
        || !transcript_header_matches(&regions.prefix, expected)
        || validated_session_file(requested, session_root)? != path
    {
        return Err(unverified());
    }
    let names = load_codex_thread_names();
    let session = parse_session_regions(&path, &regions)?
        .map(|parsed| parsed.with_names(&names.titles))
        .filter(|session| {
            session.id == expected.id
                && session.cwd == expected.cwd
                && session.created_at == expected.created_at
        })
        .ok_or_else(unverified)?;
    // Only opt into unique message IDs. The ordinary whole-file metadata
    // (schedules, labels and exit annotations) stays out of this route.
    let verified =
        before_matches && transcript_source_still_matches(&mut file, before, &regions, &session);
    let filter = if verified {
        TranscriptEntryFilter::VerifiedCrossProject
    } else {
        TranscriptEntryFilter::All
    };
    let mut result = assemble_session_transcript(&path, session, regions, filter, None);
    result.source_identity_verified =
        verified && result.malformed_records == 0 && !result.incomplete_last_record;
    Ok(result)
}

fn open_verified_transcript(
    requested: &str,
    session_root: &Path,
) -> Result<(PathBuf, fs::File), String> {
    let path = validated_session_file(requested, session_root)?;
    let unverified = || "Не удалось подтвердить выбранную сессию".to_owned();
    if path.to_str() != Some(requested) {
        return Err(unverified());
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(&path).map_err(|_| unverified())?;
    Ok((path, file))
}

fn open_transcript_stamp(file: &fs::File) -> Option<SessionFileStamp> {
    let metadata = file.metadata().ok()?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return None;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes()
            & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
            != 0
        {
            return None;
        }
    }
    Some(SessionFileStamp {
        size: metadata.len(),
        modified: metadata.modified().ok()?,
    })
}

fn transcript_header_matches(bytes: &[u8], expected: &SessionTranscriptIdentity) -> bool {
    if expected.id.is_empty() || expected.cwd.is_empty() || expected.created_at.is_empty() {
        return false;
    }
    let parse_header = |row: &[u8]| {
        (row.len() <= 16 * 1024 && row.last() == Some(&b'\n'))
            .then(|| serde_json::from_slice::<Value>(row).ok())
            .flatten()
    };
    let mut rows = bytes.split_inclusive(|byte| *byte == b'\n');
    let Some(row) = rows.next() else {
        return false;
    };
    let Some(first) = parse_header(row) else {
        return false;
    };
    let header = if row.len() == TITLE_SLOT_BYTES
        && first.get("type").and_then(Value::as_str) == Some("title")
        && first.get("v").and_then(Value::as_u64) == Some(1)
        && ["title", "updatedAt", "pad"]
            .iter()
            .all(|key| first.get(key).is_some_and(Value::is_string))
        && first
            .get("source")
            .is_none_or(|source| matches!(source.as_str(), Some("auto" | "user")))
    {
        let Some(header) = rows.next().and_then(parse_header) else {
            return false;
        };
        header
    } else {
        first
    };
    header.get("type").and_then(Value::as_str) == Some("session")
        && header.get("id").and_then(Value::as_str) == Some(expected.id.as_str())
        && header.get("cwd").and_then(Value::as_str) == Some(expected.cwd.as_str())
        && header.get("timestamp").and_then(Value::as_str) == Some(expected.created_at.as_str())
}

const TRANSCRIPT_PAGE_BYTES: u64 = 1024 * 1024;
const TRANSCRIPT_PAGE_ROW_BYTES: usize = 256 * 1024;
const TRANSCRIPT_PAGE_HEADER_BYTES: u64 = 257 + 16 * 1024;

pub(crate) fn read_transcript_page(
    request: &TranscriptPageRequest,
    session_root: &Path,
) -> Result<TranscriptPage, String> {
    let changed = || "Не удалось открыть часть истории: файл изменился или недоступен".to_owned();
    let (path, mut file) = open_verified_transcript(&request.path, session_root)?;
    let stamp = open_transcript_stamp(&file).ok_or_else(changed)?;
    let modified = stamp
        .modified
        .duration_since(UNIX_EPOCH)
        .map_err(|_| changed())?;
    if stamp.size <= (TRANSCRIPT_PREFIX_BYTES + TRANSCRIPT_TAIL_BYTES) as u64
        || modified.as_millis() != u128::from(request.overview_updated_at)
    {
        return Err(changed());
    }
    let mut header = Vec::new();
    Read::by_ref(&mut file)
        .take(TRANSCRIPT_PAGE_HEADER_BYTES)
        .read_to_end(&mut header)
        .map_err(|_| changed())?;
    if !transcript_header_matches(&header, &request.expected_identity) {
        return Err(changed());
    }
    let identity = transcript_page_file_identity(&file).ok_or_else(changed)?;
    let mut token = Sha256::new();
    token.update(request.path.as_bytes());
    token.update([0]);
    token.update(identity.as_bytes());
    token.update(stamp.size.to_le_bytes());
    token.update(modified.as_nanos().to_le_bytes());
    let mut snapshot = String::with_capacity(64);
    for byte in token.finalize() {
        use std::fmt::Write as _;
        write!(&mut snapshot, "{byte:02x}").expect("writing to a String cannot fail");
    }
    let index = match &request.continuation {
        Some(next) if next.snapshot == snapshot => next.index,
        Some(_) => return Err(changed()),
        None => TRANSCRIPT_PREFIX_BYTES as u64 / TRANSCRIPT_PAGE_BYTES,
    };
    let total = stamp.size.div_ceil(TRANSCRIPT_PAGE_BYTES);
    if index >= total {
        return Err(changed());
    }
    let start = index * TRANSCRIPT_PAGE_BYTES;
    let owned = (stamp.size - start).min(TRANSCRIPT_PAGE_BYTES) as usize;
    let amount = (stamp.size - start).min(TRANSCRIPT_PAGE_BYTES + TRANSCRIPT_PAGE_ROW_BYTES as u64);
    let aligned = if start == 0 {
        file.seek(SeekFrom::Start(0)).map_err(|_| changed())?;
        true
    } else {
        file.seek(SeekFrom::Start(start - 1))
            .map_err(|_| changed())?;
        let mut preceding = [0];
        file.read_exact(&mut preceding).map_err(|_| changed())?;
        preceding[0] == b'\n'
    };
    let mut bytes = vec![0; amount as usize];
    file.read_exact(&mut bytes).map_err(|_| changed())?;
    let (dialogue, skipped_long_record, unreadable_records) =
        parse_transcript_page(&bytes, owned, aligned, start + amount == stamp.size);
    let (same_path, current) = open_verified_transcript(&request.path, session_root)?;
    if same_path != path
        || open_transcript_stamp(&file) != Some(stamp)
        || open_transcript_stamp(&current) != Some(stamp)
        || transcript_page_file_identity(&file).as_ref() != Some(&identity)
        || transcript_page_file_identity(&current).as_ref() != Some(&identity)
    {
        return Err(changed());
    }
    Ok(TranscriptPage {
        index,
        total,
        snapshot,
        dialogue,
        skipped_long_record,
        unreadable_records,
    })
}

fn transcript_page_file_identity(file: &fs::File) -> Option<String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let metadata = file.metadata().ok()?;
        Some(format!(
            "{}:{}:{}:{}",
            metadata.dev(),
            metadata.ino(),
            metadata.ctime(),
            metadata.ctime_nsec()
        ))
    }
    #[cfg(windows)]
    {
        use std::{mem::MaybeUninit, os::windows::io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        };
        let mut information = MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), information.as_mut_ptr()) }
            == 0
        {
            return None;
        }
        let info = unsafe { information.assume_init() };
        Some(format!(
            "{}:{}:{}:{}:{}",
            info.dwVolumeSerialNumber,
            info.nFileIndexHigh,
            info.nFileIndexLow,
            info.ftCreationTime.dwHighDateTime,
            info.ftCreationTime.dwLowDateTime,
        ))
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = file;
        None
    }
}

fn parse_transcript_page(
    bytes: &[u8],
    owned: usize,
    aligned: bool,
    reaches_end: bool,
) -> (Vec<TranscriptPageMessage>, bool, usize) {
    // Each complete row belongs to the page containing its first byte. Lookahead
    // completes ordinary boundary rows. A giant row cannot block later pages.
    let mut entries = Vec::new();
    let mut offset = if aligned {
        0
    } else {
        let Some(end) = bytes[..owned].iter().position(|byte| *byte == b'\n') else {
            // A short final fragment may already have been returned by its owner.
            return (entries, owned > TRANSCRIPT_PAGE_ROW_BYTES, 0);
        };
        end + 1
    };
    let mut skipped_long = offset > TRANSCRIPT_PAGE_ROW_BYTES;
    let mut unreadable = 0;
    while offset < owned {
        let capped_end = (offset + TRANSCRIPT_PAGE_ROW_BYTES + 1).min(bytes.len());
        let next = bytes[offset..capped_end]
            .iter()
            .position(|byte| *byte == b'\n');
        let end = match next {
            Some(end) => offset + end + 1,
            None if reaches_end && capped_end == bytes.len() => bytes.len(),
            None => {
                skipped_long = true;
                // The remaining owned portion may still contain the end of the giant row.
                let Some(end) = bytes[capped_end..owned.max(capped_end)]
                    .iter()
                    .position(|byte| *byte == b'\n')
                else {
                    break;
                };
                offset = capped_end + end + 1;
                continue;
            }
        };
        let start = offset;
        offset = end;
        let row = &bytes[start..end];
        if row.len() > TRANSCRIPT_PAGE_ROW_BYTES {
            skipped_long = true;
        } else if !row.iter().all(u8::is_ascii_whitespace) {
            match serde_json::from_slice::<Value>(row) {
                Ok(value) if value.get("type").and_then(Value::as_str) == Some("message") => {
                    if let Some(message) = transcript_page_message(&value, start) {
                        entries.push(message);
                    }
                }
                Ok(_) => {}
                Err(_) => unreadable += 1,
            }
        }
    }
    (entries, skipped_long, unreadable)
}

fn transcript_page_message(value: &Value, row_offset: usize) -> Option<TranscriptPageMessage> {
    let entry = transcript_entry_from_value(value, row_offset)?;
    let role = match entry.role.trim().to_ascii_lowercase().as_str() {
        "user" => TranscriptPageRole::User,
        "assistant" => TranscriptPageRole::Assistant,
        _ => return None,
    };
    Some(TranscriptPageMessage {
        role,
        text: entry.dialogue_text?,
    })
}

// Keep the scanner's spelling of an aliased root across ordinary and scoped
// reads, without accepting aliases inside the root or changing the file we open.
pub(crate) fn preserve_transcript_root_alias(
    session: &mut SessionSummary,
    requested: &str,
    session_root: &Path,
    path: &Path,
) {
    if requested != session.file_path && matches_transcript_path(requested, session_root, path) {
        requested.clone_into(&mut session.file_path);
    }
}

fn matches_transcript_path(requested: &str, session_root: &Path, path: &Path) -> bool {
    if path.to_str() == Some(requested) {
        return true;
    }
    // Substitute only the configured root. Path equality alone collapses ./ and
    // repeated separators, which would let an unscanned spelling pass as exact.
    let Ok(root) = session_root
        .canonicalize()
        .map(normalize_windows_verbatim_path)
    else {
        return false;
    };
    path.strip_prefix(root)
        .is_ok_and(|relative| session_root.join(relative).to_str() == Some(requested))
}

fn read_session_transcript_with_filter(
    path: &str,
    session_root: &Path,
    prefix_limit: usize,
    tail_limit: usize,
    entry_filter: TranscriptEntryFilter,
    anchor: Option<&ProjectDialogueAnchor>,
) -> Result<SessionTranscript, String> {
    let requested = path;
    let path = validated_session_file(requested, session_root)?;
    let mut session = parse_session(&path)?
        .ok_or_else(|| format!("Не удалось найти session header в {}", path.display()))?;
    preserve_transcript_root_alias(&mut session, requested, session_root, &path);
    let (regions, source_binding) = if entry_filter == TranscriptEntryFilter::All {
        read_transcript_with_source_binding(&path, prefix_limit, tail_limit, &session)?
    } else {
        (
            read_transcript_regions(&path, prefix_limit, tail_limit, false)?,
            false,
        )
    };
    let mut result = assemble_session_transcript(&path, session, regions, entry_filter, anchor);
    result.source_identity_verified =
        source_binding && result.malformed_records == 0 && !result.incomplete_last_record;
    Ok(result)
}

pub(crate) fn read_scoped_session_transcript(
    expected: &crate::models::SavedBranchIdentity,
    view: crate::models::ScopedTranscriptView,
    session_root: &Path,
) -> Result<Option<SessionTranscript>, String> {
    read_scoped_session_transcript_with_limits(
        expected,
        view,
        session_root,
        TRANSCRIPT_PREFIX_BYTES,
        TRANSCRIPT_TAIL_BYTES,
    )
}

fn read_scoped_session_transcript_with_limits(
    expected: &crate::models::SavedBranchIdentity,
    view: crate::models::ScopedTranscriptView,
    session_root: &Path,
    prefix_limit: usize,
    tail_limit: usize,
) -> Result<Option<SessionTranscript>, String> {
    use crate::{models::ScopedTranscriptView, saved_branch};
    let path = validated_session_file(&expected.file_path, session_root)?;
    let unavailable = || "Could not verify the selected session snapshot".to_owned();
    let mut session = parse_session(&path)?.ok_or_else(unavailable)?;
    preserve_transcript_root_alias(&mut session, &expected.file_path, session_root, &path);
    if expected.file_path != session.file_path
        || expected.id != session.id
        || expected.cwd != session.cwd
        || expected.created_at != session.created_at
    {
        return Err(unavailable());
    }
    let (regions, verified) =
        read_transcript_with_source_binding(&path, prefix_limit, tail_limit, &session)?;
    if !verified
        || !regions.whole_file_stamp_stable
        || regions.truncated
        || !saved_branch::matches_snapshot_header(&regions.prefix, expected)
    {
        return if view == ScopedTranscriptView::Ordinary {
            Err(unavailable())
        } else {
            Ok(None)
        };
    }
    let branch = if view == ScopedTranscriptView::SavedBranch {
        let mut capture = saved_branch::SavedBranchCapture::default();
        for (physical_line, row) in regions
            .prefix
            .split_inclusive(|byte| *byte == b'\n')
            .enumerate()
        {
            if row.iter().all(u8::is_ascii_whitespace) {
                continue;
            }
            let Ok(record) = serde_json::from_slice::<saved_branch::BranchRecord>(row) else {
                return Ok(None);
            };
            if !record.unique_fields || capture.observe(&record.value, physical_line, row).is_none()
            {
                return Ok(None);
            }
        }
        let Some(ids) = capture.finish(&session.id, &session.cwd, &session.created_at) else {
            return Ok(None);
        };
        Some(ids)
    } else {
        None
    };
    let mut result =
        assemble_session_transcript(&path, session, regions, TranscriptEntryFilter::All, None);
    let complete = result.malformed_records == 0 && !result.incomplete_last_record;
    if view == ScopedTranscriptView::SavedBranch && !complete {
        return Ok(None);
    }
    if let Some(ids) = branch {
        result.entries.retain_mut(|entry| {
            if entry.category != crate::models::TranscriptEntryCategory::Dialogue
                || !ids.contains(&entry.id)
            {
                return false;
            }
            let Some(dialogue) = entry.dialogue_text.as_ref() else {
                return false;
            };
            entry.text.clone_from(dialogue);
            entry.bookmarkable = false;
            true
        });
        if result.entries.is_empty() {
            return Ok(None);
        }
        result.omp_labels = None;
        result.recorded_exit = None;
        result.saved_schedule = None;
    } else {
        result.source_identity_verified = complete;
    }
    Ok(Some(result))
}

fn assemble_session_transcript(
    path: &Path,
    mut session: SessionSummary,
    regions: TranscriptRegions,
    entry_filter: TranscriptEntryFilter,
    anchor: Option<&ProjectDialogueAnchor>,
) -> SessionTranscript {
    let anchor = anchor.and_then(|anchor| {
        let offset = anchor.byte_offset.parse::<u64>().ok()?;
        if anchor.byte_offset.len() > 20
            || anchor.row_sha256.len() != 64
            || !anchor.row_sha256.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return None;
        }
        // Verify against the header in the same retained bytes as the match.
        let (id, cwd) = project_dialogue_header(&regions.prefix)?;
        (id == session.id && cwd == normalize_windows_verbatim_path(PathBuf::from(&session.cwd)))
            .then_some((offset, anchor.row_sha256.as_str()))
    });
    // Only a complete snapshot can prove that a source ID is unique. Bind it
    // to the header in the same bytes rather than the earlier summary alone.
    let mut bookmark_reader = (entry_filter == TranscriptEntryFilter::VerifiedCrossProject
        || (entry_filter == TranscriptEntryFilter::All
            && !regions.truncated
            && regions.whole_file_stamp_stable
            && bookmark_header_matches(&regions.prefix, &session)))
    .then(TranscriptBookmarkReader::default);
    let mut entries = Vec::new();
    let mut collect_entry = |entry, _: &Value| entries.push(entry);
    let mut accepted_count = 0;
    let mut line_index = 0_usize;
    let mut saved_schedule = None;
    let (prefix_malformed, prefix_incomplete, prefix_match) = parse_transcript_region(
        &regions.prefix,
        0,
        !regions.truncated,
        &mut line_index,
        &mut accepted_count,
        &mut collect_entry,
        entry_filter,
        &mut saved_schedule,
        bookmark_reader.as_mut(),
        anchor,
    );
    let (tail_malformed, tail_incomplete, tail_match) = parse_transcript_region(
        &regions.tail,
        regions.tail_record_start,
        regions.tail_reaches_end,
        &mut line_index,
        &mut accepted_count,
        &mut collect_entry,
        entry_filter,
        &mut saved_schedule,
        None,
        anchor,
    );

    let malformed_records = prefix_malformed + tail_malformed;
    let incomplete_last_record = prefix_incomplete || tail_incomplete;
    if saved_schedule.is_some()
        && (regions.truncated
            || !regions.whole_file_stamp_stable
            || malformed_records != 0
            || incomplete_last_record
            || !schedule_capture_matches_session(&regions.prefix, &session))
    {
        saved_schedule = None;
    }

    if let Some(reader) = &bookmark_reader {
        // A real ID can also collide with another row's generated display ID.
        let mut display_ids = HashMap::new();
        for entry in &entries {
            *display_ids.entry(entry.id.clone()).or_insert(0_usize) += 1;
        }
        for entry in &mut entries {
            entry.bookmarkable = entry.bookmarkable
                && prefix_malformed == 0
                && !prefix_incomplete
                && reader.source_ids.get(&entry.id) == Some(&1)
                && display_ids.get(&entry.id) == Some(&1);
        }
    }

    let omp_labels = bookmark_reader
        .filter(|_| {
            entry_filter == TranscriptEntryFilter::All
                && malformed_records == 0
                && !incomplete_last_record
        })
        .and_then(|reader| reader.finish(&entries));
    let recorded_exit = if matches!(entry_filter, TranscriptEntryFilter::All)
        && !regions.truncated
        && regions.whole_file_stamp_stable
        && malformed_records == 0
        && !incomplete_last_record
    {
        recorded_session_exit(&regions.prefix, &session)
    } else {
        None
    };

    session.file_size_bytes = Some(regions.file_size_at_open);
    SessionTranscript {
        session,
        entries,
        source_identity_verified: false,
        omp_labels,
        updated_at: modified_millis(path),
        truncated: regions.truncated,
        malformed_records,
        incomplete_last_record,
        recorded_exit,
        saved_schedule,
        matched_entry_index: prefix_match.or(tail_match),
    }
}

fn bookmark_header_matches(bytes: &[u8], session: &SessionSummary) -> bool {
    let parse_header = |row: &[u8]| {
        (row.len() <= 16 * 1024)
            .then(|| serde_json::from_slice::<Value>(row).ok())
            .flatten()
    };
    let mut rows = bytes.split_inclusive(|byte| *byte == b'\n').enumerate();
    let Some((index, row)) = rows.find(|(_, row)| !row.iter().all(u8::is_ascii_whitespace)) else {
        return false;
    };
    let Some(first) = parse_header(row) else {
        return false;
    };
    let value = if index == 0 && is_bookmark_title_slot(row, &first) {
        let Some(header) = rows.next().and_then(|(_, row)| parse_header(row)) else {
            return false;
        };
        header
    } else {
        first
    };
    value.get("type").and_then(Value::as_str) == Some("session")
        && bookmark_source_id(&value) == Some(session.id.as_str())
        && value.get("cwd").and_then(Value::as_str) == Some(session.cwd.as_str())
        && !session.created_at.is_empty()
        && session.created_at.len() <= 128
        && value.get("timestamp").and_then(Value::as_str) == Some(session.created_at.as_str())
}

fn is_bookmark_title_slot(row: &[u8], value: &Value) -> bool {
    // Official OMP places a physical 256-byte slot before the header, even
    // when the title is empty. Do not skip other preambles or a second slot.
    row.len() == TITLE_SLOT_BYTES
        && row.last() == Some(&b'\n')
        && value.get("type").and_then(Value::as_str) == Some("title")
        && value.get("v").and_then(Value::as_u64) == Some(1)
        && ["title", "updatedAt", "pad"]
            .iter()
            .all(|key| value.get(key).is_some_and(Value::is_string))
        && value
            .get("source")
            .is_none_or(|source| matches!(source.as_str(), Some("auto" | "user")))
}

fn bookmark_source_id(value: &Value) -> Option<&str> {
    bookmark_id(value.get("id"))
}

fn bookmark_id(value: Option<&Value>) -> Option<&str> {
    value.and_then(Value::as_str).filter(|id| {
        !id.is_empty()
            && id.len() <= 128
            && id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    })
}

// A historical annotation about the final physical record, not about the runtime state or
// the branch an active process has selected. Require a matching native header in this snapshot;
// never scan old exits or interpret absent output as a failure.
fn recorded_session_exit(snapshot: &[u8], session: &SessionSummary) -> Option<RecordedSessionExit> {
    if session.source != "omp" || snapshot.last() != Some(&b'\n') {
        return None;
    }
    let mut rows = snapshot.split_inclusive(|byte| *byte == b'\n');
    let first = rows.next()?;
    if first.len() > 64 * 1024 {
        return None;
    }
    let mut header: Value = serde_json::from_slice(first).ok()?;
    if header.get("type").and_then(Value::as_str) == Some("title") {
        if first.len() != TITLE_SLOT_BYTES
            || header.get("v").and_then(Value::as_u64) != Some(1)
            || header.get("title").and_then(Value::as_str).is_none()
            || header.get("updatedAt").and_then(Value::as_str).is_none()
            || !header
                .get("pad")
                .and_then(Value::as_str)
                .is_some_and(|pad| pad.bytes().all(|byte| byte == b' '))
            || header
                .get("source")
                .is_some_and(|source| !matches!(source.as_str(), Some("auto" | "user")))
        {
            return None;
        }
        let row = rows.next()?;
        if row.len() > 64 * 1024 {
            return None;
        }
        header = serde_json::from_slice(row).ok()?;
    }
    let tail = rows.rfind(|row| !row.iter().all(u8::is_ascii_whitespace))?;
    if tail.len() > 64 * 1024 {
        return None;
    }
    if header.get("type").and_then(Value::as_str) != Some("session")
        || header.get("version").and_then(Value::as_u64) != Some(3)
        || header.get("id").and_then(Value::as_str) != Some(session.id.as_str())
        || header.get("cwd").and_then(Value::as_str) != Some(session.cwd.as_str())
        || header.get("timestamp").and_then(Value::as_str) != Some(session.created_at.as_str())
        || header
            .get("parentSession")
            .and_then(Value::as_str)
            .is_some_and(|parent| parent.starts_with("codex:"))
    {
        return None;
    }
    let record: Value = serde_json::from_slice(tail).ok()?;
    if record.get("type").and_then(Value::as_str) != Some("custom")
        || record.get("customType").and_then(Value::as_str) != Some("session_exit")
    {
        return None;
    }
    let data = record.get("data")?;
    data.get("reason")?.as_str()?;
    let kind = match data.get("kind")?.as_str()? {
        "signal" => RecordedSessionExitKind::Signal,
        "fatal" => RecordedSessionExitKind::Fatal,
        "process_exit" => RecordedSessionExitKind::ProcessExit,
        _ => return None,
    };
    let recorded_at = data.get("recordedAt")?.as_str()?;
    if recorded_at.len() > 35 || !recorded_at.ends_with('Z') {
        return None;
    }
    OffsetDateTime::parse(recorded_at, &Rfc3339).ok()?;
    Some(RecordedSessionExit {
        kind,
        recorded_at: recorded_at.to_owned(),
    })
}

const TRANSCRIPT_SOURCE_HEADER_BYTES: u64 = 32 * 1024;

fn check_open_transcript_header(file: &mut fs::File, session: &SessionSummary) -> bool {
    open_header_matches(file, |bytes| {
        transcript_snapshot_header_matches(bytes, session)
    })
}

fn open_header_matches(file: &mut fs::File, matches: impl FnOnce(&[u8]) -> bool) -> bool {
    if file.seek(SeekFrom::Start(0)).is_err() {
        return false;
    }
    let mut bytes = Vec::new();
    Read::by_ref(file)
        .take(TRANSCRIPT_SOURCE_HEADER_BYTES)
        .read_to_end(&mut bytes)
        .is_ok()
        && matches(&bytes)
}

fn transcript_source_still_matches(
    file: &mut fs::File,
    before: SessionFileStamp,
    regions: &TranscriptRegions,
    session: &SessionSummary,
) -> bool {
    !regions.truncated
        && regions.prefix.len() as u64 == before.size
        && transcript_snapshot_header_matches(&regions.prefix, session)
        && check_open_transcript_header(file, session)
        && open_transcript_stamp(file) == Some(before)
}

fn read_transcript_with_source_binding(
    path: &Path,
    prefix_limit: usize,
    tail_limit: usize,
    session: &SessionSummary,
) -> Result<(TranscriptRegions, bool), String> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let Ok(mut file) = options.open(path) else {
        // Ordinary history keeps its existing reader. That result cannot stage a prompt.
        return read_transcript_regions(path, prefix_limit, tail_limit, true)
            .map(|regions| (regions, false));
    };
    let Some(stamp) = open_transcript_stamp(&file) else {
        return read_transcript_regions(path, prefix_limit, tail_limit, true)
            .map(|regions| (regions, false));
    };
    let can_read_whole = prefix_limit
        .checked_add(tail_limit)
        .is_some_and(|budget| stamp.size <= budget as u64);
    let before_matches = can_read_whole && check_open_transcript_header(&mut file, session);
    file.seek(SeekFrom::Start(0))
        .map_err(|error| format!("Не удалось перейти к началу {}: {error}", path.display()))?;
    let regions =
        read_transcript_regions_from_file(&mut file, path, prefix_limit, tail_limit, true)?;
    // Bind to the header in the captured body and to the same descriptor before
    // and after the read. An ordinary in-place rewrite must not stage another
    // project's text even when the descriptor remains open.
    let verified =
        before_matches && transcript_source_still_matches(&mut file, stamp, &regions, session);
    Ok((regions, verified))
}

fn transcript_snapshot_header_matches(bytes: &[u8], session: &SessionSummary) -> bool {
    session.created_at.len() <= 128 && bookmark_header_matches(bytes, session)
}

fn read_transcript_regions(
    path: &Path,
    prefix_limit: usize,
    tail_limit: usize,
    observe_whole_stamp: bool,
) -> Result<TranscriptRegions, String> {
    let mut file = fs::File::open(path)
        .map_err(|error| format!("Не удалось открыть {}: {error}", path.display()))?;
    read_transcript_regions_from_file(
        &mut file,
        path,
        prefix_limit,
        tail_limit,
        observe_whole_stamp,
    )
}

fn read_transcript_regions_from_file(
    file: &mut fs::File,
    path: &Path,
    prefix_limit: usize,
    tail_limit: usize,
    observe_whole_stamp: bool,
) -> Result<TranscriptRegions, String> {
    #[cfg(test)]
    TEST_TRANSCRIPT_REGION_READS.set(TEST_TRANSCRIPT_REGION_READS.get() + 1);
    if prefix_limit == 0 || tail_limit == 0 {
        return Err("Лимиты чтения транскрипта должны быть больше нуля".to_owned());
    }
    let total_limit = prefix_limit
        .checked_add(tail_limit)
        .ok_or_else(|| "Лимит чтения транскрипта слишком велик".to_owned())?;
    let before = file.metadata().map_err(|error| {
        format!(
            "Не удалось прочитать метаданные {}: {error}",
            path.display()
        )
    })?;
    let declared_size = before.len();

    if declared_size <= total_limit as u64 {
        let mut full = Vec::new();
        Read::by_ref(file)
            .take(total_limit as u64 + 1)
            .read_to_end(&mut full)
            .map_err(|error| format!("Не удалось прочитать {}: {error}", path.display()))?;
        if full.len() <= total_limit {
            return Ok(TranscriptRegions {
                file_size_at_open: declared_size,
                whole_file_stamp_stable: observe_whole_stamp
                    && full.len() as u64 == declared_size
                    && before.is_file()
                    && before.modified().ok().is_some_and(|modified| {
                        file.metadata().ok().is_some_and(|after| {
                            after.len() == declared_size && after.modified().ok() == Some(modified)
                        })
                    }),
                prefix: full,
                tail: Vec::new(),
                tail_record_start: 0,
                truncated: false,
                tail_reaches_end: false,
            });
        }
    }

    file.seek(SeekFrom::Start(0))
        .map_err(|error| format!("Не удалось перейти к началу {}: {error}", path.display()))?;
    let mut prefix = Vec::with_capacity(prefix_limit);
    Read::by_ref(file)
        .take(prefix_limit as u64)
        .read_to_end(&mut prefix)
        .map_err(|error| format!("Не удалось прочитать начало {}: {error}", path.display()))?;
    trim_trailing_partial_line(&mut prefix);

    let current_size = file
        .metadata()
        .map_err(|error| format!("Не удалось обновить метаданные {}: {error}", path.display()))?
        .len()
        .max(declared_size);
    // Never overlap the prefix, including when the file shrinks between metadata reads.
    let tail_start = current_size
        .saturating_sub(tail_limit as u64)
        .max(prefix_limit as u64);
    file.seek(SeekFrom::Start(tail_start - 1))
        .map_err(|error| format!("Не удалось перейти к концу {}: {error}", path.display()))?;
    let mut preceding_byte = [0_u8; 1];
    let starts_at_record = file
        .read(&mut preceding_byte)
        .map_err(|error| format!("Не удалось прочитать границу {}: {error}", path.display()))?
        == 1
        && preceding_byte[0] == b'\n';
    let mut tail = Vec::with_capacity(tail_limit + 1);
    // Probe one byte beyond the budget: concurrent append can turn the old EOF into
    // an artificial boundary. Never report the clipped record as file corruption.
    Read::by_ref(file)
        .take(tail_limit as u64 + 1)
        .read_to_end(&mut tail)
        .map_err(|error| format!("Не удалось прочитать конец {}: {error}", path.display()))?;
    let tail_reaches_end = tail.len() <= tail_limit;
    if !tail_reaches_end {
        tail.truncate(tail_limit);
        trim_trailing_partial_line(&mut tail);
    }
    let mut tail_record_start = tail_start;
    if !starts_at_record {
        if let Some(first_newline) = tail.iter().position(|byte| *byte == b'\n') {
            tail_record_start += first_newline as u64 + 1;
            tail.drain(..=first_newline);
        } else {
            tail.clear();
        }
    }

    Ok(TranscriptRegions {
        file_size_at_open: declared_size,
        prefix,
        tail,
        tail_record_start,
        truncated: true,
        tail_reaches_end,
        whole_file_stamp_stable: false,
    })
}

fn trim_trailing_partial_line(bytes: &mut Vec<u8>) {
    if bytes.last() == Some(&b'\n') {
        return;
    }
    if let Some(last_newline) = bytes.iter().rposition(|byte| *byte == b'\n') {
        bytes.truncate(last_newline + 1);
    } else {
        bytes.clear();
    }
}

fn schedule_capture_matches_session(bytes: &[u8], session: &SessionSummary) -> bool {
    // Match the summary against the header in the same captured bytes as the
    // schedule. A concurrent ordinary path replacement must not mix two sessions.
    let parse_header = |row: &[u8]| {
        (row.len() <= 16 * 1024)
            .then(|| serde_json::from_slice::<Value>(row).ok())
            .flatten()
    };
    let mut rows = bytes.split_inclusive(|byte| *byte == b'\n').enumerate();
    let Some((index, row)) = rows.find(|(_, row)| !row.iter().all(u8::is_ascii_whitespace)) else {
        return false;
    };
    let Some(first) = parse_header(row) else {
        return false;
    };
    let value = if index == 0
        && row.len() == TITLE_SLOT_BYTES
        && row.last() == Some(&b'\n')
        && first.get("type").and_then(Value::as_str) == Some("title")
        && first.get("v").and_then(Value::as_u64) == Some(1)
        && ["title", "updatedAt", "pad"]
            .iter()
            .all(|key| first.get(key).is_some_and(Value::is_string))
        && first
            .get("source")
            .is_none_or(|source| matches!(source.as_str(), Some("auto" | "user")))
    {
        let Some(header) = rows.next().and_then(|(_, row)| parse_header(row)) else {
            return false;
        };
        header
    } else {
        first
    };
    value.get("type").and_then(Value::as_str) == Some("session")
        && !session.id.is_empty()
        && !session.cwd.is_empty()
        && !session.created_at.is_empty()
        && value.get("id").and_then(Value::as_str) == Some(session.id.as_str())
        && value.get("cwd").and_then(Value::as_str) == Some(session.cwd.as_str())
        && value.get("timestamp").and_then(Value::as_str) == Some(session.created_at.as_str())
}

// Copy remains available for larger or unverified journals, but not one-click resume.
pub(crate) const MAX_VERIFIED_COPY_RESUME_BYTES: u64 = 16 * 1024 * 1024;

pub(crate) fn is_saved_schedule_snapshot(value: &Value) -> bool {
    value.get("type").and_then(Value::as_str) == Some("custom")
        && value.get("customType").and_then(Value::as_str) == Some("scheduled_prompts")
}

fn saved_schedule_summary(value: &Value) -> Option<SavedScheduleSummary> {
    // OMP 19.4 writes complete snapshots. Do not carry older metadata past a
    // cancelled or unrecognized latest snapshot or return private prompt text.
    const MAX_JS_DATE_MS: u64 = 8_640_000_000_000_000;
    const MAX_JS_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
    let data = value.get("data")?;
    let next_id = data.get("nextId")?.as_u64()?;
    if next_id > MAX_JS_SAFE_INTEGER {
        return None;
    }
    let prompts = data.get("prompts")?.as_array()?;
    let mut earliest_due_at = MAX_JS_DATE_MS;
    let mut ids = HashSet::new();
    for prompt in prompts {
        let id = prompt.get("id")?.as_u64()?;
        let due_at = prompt.get("dueAt")?.as_u64()?;
        let created_at = prompt.get("createdAt")?.as_u64()?;
        if id == 0
            || id >= next_id
            || !ids.insert(id)
            || due_at > MAX_JS_DATE_MS
            || created_at > MAX_JS_DATE_MS
            || !prompt.get("text")?.is_string()
        {
            return None;
        }
        earliest_due_at = earliest_due_at.min(due_at);
    }
    (!prompts.is_empty()).then_some(SavedScheduleSummary {
        count: prompts.len(),
        earliest_due_at,
    })
}

const MAX_TRANSCRIPT_OMP_LABELS: usize = 100;
const MAX_OMP_LABEL_PREVIEW_CHARS: usize = 120;

#[derive(Default)]
struct TranscriptBookmarkReader {
    source_ids: HashMap<String, usize>,
    labels: HashMap<String, String>,
}

impl TranscriptBookmarkReader {
    fn observe_label(&mut self, value: &Value) {
        if value.get("type").and_then(Value::as_str) != Some("label") {
            return;
        }
        let Some(target) = bookmark_id(value.get("targetId")) else {
            return;
        };
        match value.get("label").and_then(Value::as_str) {
            Some(label) if !label.is_empty() => {
                let mut chars = label.chars();
                let mut preview: String =
                    chars.by_ref().take(MAX_OMP_LABEL_PREVIEW_CHARS).collect();
                if chars.next().is_some() {
                    preview.push('…');
                }
                self.labels.insert(target.to_owned(), preview);
            }
            // OMP clears with an empty label or an omitted field. Do not retain
            // an older label after an unrecognizable value for the same target.
            _ => {
                self.labels.remove(target);
            }
        }
    }

    fn finish(mut self, entries: &[TranscriptEntry]) -> Option<TranscriptOmpLabels> {
        if self.labels.is_empty() {
            return None;
        }
        let mut items = Vec::new();
        for entry in entries.iter().filter(|entry| entry.bookmarkable) {
            if let Some(label) = self.labels.remove(&entry.id) {
                if items.len() == MAX_TRANSCRIPT_OMP_LABELS {
                    return Some(TranscriptOmpLabels {
                        items,
                        limited: true,
                    });
                }
                items.push(TranscriptOmpLabel {
                    entry_id: entry.id.clone(),
                    label,
                });
            }
        }
        (!items.is_empty()).then_some(TranscriptOmpLabels {
            items,
            limited: false,
        })
    }
}

#[allow(clippy::too_many_arguments)] // Shared bounded reader state across prefix and tail.
fn parse_transcript_region(
    region: &[u8],
    start: u64,
    reaches_end: bool,
    line_index: &mut usize,
    accepted_count: &mut usize,
    mut accept_entry: impl FnMut(TranscriptEntry, &Value),
    entry_filter: TranscriptEntryFilter,
    saved_schedule: &mut Option<SavedScheduleSummary>,
    mut bookmark_reader: Option<&mut TranscriptBookmarkReader>,
    anchor: Option<(u64, &str)>,
) -> (usize, bool, Option<usize>) {
    let mut malformed_records = 0;
    let mut incomplete_last_record = false;
    let mut matched_entry = None;
    let mut saw_session_header = false;
    let mut offset = start;
    for row in region.split_inclusive(|byte| *byte == b'\n') {
        let row_offset = offset;
        offset = offset.saturating_add(row.len() as u64);
        let current_index = *line_index;
        *line_index = line_index.saturating_add(1);
        let terminated = row.last() == Some(&b'\n');
        if !terminated && !reaches_end {
            continue;
        }
        if row.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        if entry_filter == TranscriptEntryFilter::ComparisonAnswers {
            match serde_json::from_slice::<AnswerRecordHeader>(row) {
                Ok(header)
                    if header.message_type
                        && header.message_role.unwrap_or(header.assistant_role) => {}
                Ok(_) => continue,
                Err(_) => {
                    if terminated {
                        malformed_records += 1;
                    } else {
                        incomplete_last_record = true;
                    }
                    continue;
                }
            }
        }
        match serde_json::from_slice::<Value>(row) {
            Ok(value) => {
                // A concatenated journal cannot attest any message to one session,
                // even if the second header lies beyond the discovery window.
                if value.get("type").and_then(Value::as_str) == Some("session") {
                    if saw_session_header {
                        malformed_records += 1;
                    }
                    saw_session_header = true;
                }
                let bookmark_id = bookmark_reader.as_mut().and_then(|reader| {
                    if entry_filter == TranscriptEntryFilter::All {
                        reader.observe_label(&value);
                    }
                    let id = bookmark_source_id(&value)?;
                    *reader.source_ids.entry(id.to_owned()).or_default() += 1;
                    Some(id)
                });
                if is_saved_schedule_snapshot(&value) {
                    *saved_schedule = saved_schedule_summary(&value);
                    continue;
                }
                if entry_filter.allows(&value) {
                    if let Some(mut entry) = transcript_entry_with_timing(
                        &value,
                        current_index,
                        matches!(
                            entry_filter,
                            TranscriptEntryFilter::All
                                | TranscriptEntryFilter::VerifiedCrossProject
                        ),
                    ) {
                        entry.bookmarkable = bookmark_id.is_some()
                            && entry.category == TranscriptEntryCategory::Dialogue;
                        if entry.dialogue_text.is_some()
                            && anchor.is_some_and(|(offset, fingerprint)| {
                                row_offset == offset && record_fingerprint(row) == fingerprint
                            })
                        {
                            matched_entry = Some(*accepted_count);
                        }
                        accept_entry(entry, &value);
                        *accepted_count += 1;
                    }
                }
            }
            Err(_) if !terminated => incomplete_last_record = true,
            Err(_) => malformed_records += 1,
        }
    }
    (malformed_records, incomplete_last_record, matched_entry)
}

impl TranscriptEntryFilter {
    fn allows(self, value: &Value) -> bool {
        match self {
            Self::All | Self::VerifiedCrossProject => true,
            Self::CompletedAnswers | Self::ComparisonAnswers => {
                is_completed_assistant_answer(value)
            }
        }
    }
}

pub(crate) fn is_completed_assistant_answer(value: &Value) -> bool {
    if value.get("type").and_then(Value::as_str) != Some("message") {
        return false;
    }
    let message = value.get("message").unwrap_or(value);
    if message
        .get("role")
        .and_then(Value::as_str)
        .is_none_or(|role| !role.trim().eq_ignore_ascii_case("assistant"))
    {
        return false;
    }
    if message
        .get("errorMessage")
        .and_then(Value::as_str)
        .is_some_and(|error| !error.trim().is_empty())
    {
        return false;
    }
    let has_tool_call = message
        .get("content")
        .and_then(Value::as_array)
        .is_some_and(|items| {
            items.iter().any(|item| {
                matches!(
                    item.get("type").and_then(Value::as_str),
                    Some("toolCall" | "tool_use" | "function_call")
                )
            })
        });
    if has_tool_call {
        return false;
    }
    match message.get("stopReason") {
        Some(Value::String(reason)) => {
            let reason = reason.trim();
            if !(reason.eq_ignore_ascii_case("stop")
                || reason.eq_ignore_ascii_case("endTurn")
                || reason.eq_ignore_ascii_case("length"))
            {
                return false;
            }
        }
        Some(_) => return false,
        None => {}
    }
    has_dialogue_content(message.get("content"))
}

fn has_dialogue_content(content: Option<&Value>) -> bool {
    let Some(content) = content else {
        return false;
    };
    if content.as_str().is_some_and(|text| !text.trim().is_empty()) {
        return true;
    }
    content.as_array().is_some_and(|items| {
        items.iter().any(|item| {
            if item.as_str().is_some_and(|text| !text.trim().is_empty()) {
                return true;
            }
            let item_type = item.get("type").and_then(Value::as_str);
            matches!(item_type, Some("text" | "input_text" | "output_text"))
                && item
                    .get("text")
                    .and_then(Value::as_str)
                    .is_some_and(|text| !text.trim().is_empty())
        })
    })
}

/// A persisted partial turn the CLI explicitly continued, not a completed answer.
pub(crate) fn is_continued_assistant_error(value: &Value) -> bool {
    let message = &value["message"];
    let recovery = &message["retryRecovery"];
    if value["type"] != "message"
        || message["role"] != "assistant"
        || message["stopReason"] != "error"
        || recovery["kind"] != "auto-retry"
        || recovery["status"] != "continued"
        || recovery["attempt"].as_u64().unwrap_or(0) == 0
    {
        return false;
    }
    let Some(blocks) = message["content"].as_array() else {
        return false;
    };
    let mut has_text = false;
    for block in blocks {
        match block["type"].as_str() {
            Some("text") => {
                let Some(text) = block["text"].as_str() else {
                    return false;
                };
                // The CLI uses JavaScript /\S/, whose whitespace differs from Rust trim.
                has_text |= text.chars().any(|c| {
                    !matches!(
                        c,
                        '\u{0009}'..='\u{000d}'
                            | ' '
                            | '\u{00a0}'
                            | '\u{1680}'
                            | '\u{2000}'..='\u{200a}'
                            | '\u{2028}'
                            | '\u{2029}'
                            | '\u{202f}'
                            | '\u{205f}'
                            | '\u{3000}'
                            | '\u{feff}'
                    )
                });
            }
            Some("thinking") if block["thinking"].is_string() => {}
            Some("redactedThinking") if block["data"].is_string() => {}
            Some("fallback")
                if block["from"]["model"].is_string() && block["to"]["model"].is_string() => {}
            _ => return false,
        }
    }
    has_text
}

fn saved_answer_outcome(
    role: &str,
    message: &Value,
    continued: bool,
) -> Option<SavedAnswerOutcome> {
    if !role.trim().eq_ignore_ascii_case("assistant") {
        return None;
    }
    let reason = message.get("stopReason")?.as_str()?.trim();
    if reason.eq_ignore_ascii_case("aborted") || reason.eq_ignore_ascii_case("cancelled") {
        Some(SavedAnswerOutcome::Interrupted)
    } else if reason.eq_ignore_ascii_case("error") {
        (!continued).then_some(SavedAnswerOutcome::Error)
    } else if reason.eq_ignore_ascii_case("length") {
        Some(SavedAnswerOutcome::Limit)
    } else {
        None
    }
}

fn recorded_model_label(value: Option<&Value>, max_bytes: usize) -> Option<&str> {
    let label = value?.as_str()?;
    if label.is_empty()
        || label.len() > max_bytes
        || label.trim() != label
        || label.chars().any(|c| {
            c.is_control() || matches!(c, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
    {
        return None;
    }
    Some(label)
}

pub(crate) fn model_fallback_flag(value: &Value) -> Option<bool> {
    if value.get("fallback").is_some_and(Value::is_object) {
        Some(true)
    } else {
        value
            .get("resolvedModelIsFallback")
            .and_then(Value::as_bool)
    }
}

// Stock OMP uses the same transition role on the way out and back. The
// return confirms the model, not the effort used during the retry.
pub(crate) fn is_fallback_return(role: &str, fallback: Option<bool>) -> bool {
    role == "fallback" && fallback == Some(false)
}

pub(crate) fn selector_role(role: &str, fallback: Option<bool>) -> &str {
    if is_fallback_return(role, fallback) {
        "default"
    } else if fallback == Some(true) {
        "fallback"
    } else {
        role
    }
}

fn recorded_model_event(value: &Value, event_type: &str) -> Option<RecordedModelEvent> {
    match event_type {
        "model_change" => {
            recorded_model_label(value.get("model"), 256)?;
            let role = match value.get("role") {
                None => "default",
                role => recorded_model_label(role, 48)?,
            };
            let fallback = if selector_role(role, model_fallback_flag(value)) == "fallback" {
                Some(
                    match value
                        .get("fallback")
                        .and_then(|fallback| fallback.get("trigger"))
                        .and_then(Value::as_str)
                    {
                        Some("request-error") => RecordedModelFallback::RequestError,
                        Some("agent-loop") => RecordedModelFallback::AgentLoop,
                        Some("usage-preflight") => RecordedModelFallback::UsagePreflight,
                        Some("missing-credential") => RecordedModelFallback::MissingCredential,
                        _ => RecordedModelFallback::Unspecified,
                    },
                )
            } else {
                None
            };
            // These are runtime transition markers, not model roles; mirror
            // Oh My Pi's modelRoleOf without inferring which model is now active.
            let role =
                (!matches!(role, "fallback" | "prewalk" | "temporary")).then(|| role.to_owned());
            Some(RecordedModelEvent::Model { role, fallback })
        }
        "thinking_level_change" => {
            let effective = recorded_model_label(value.get("thinkingLevel"), 48).map(str::to_owned);
            let configured = recorded_model_label(value.get("configured"), 48).map(str::to_owned);
            (effective.is_some() || configured.is_some()).then_some(RecordedModelEvent::Thinking {
                effective,
                configured,
            })
        }
        _ => None,
    }
}

fn transcript_entry_from_value(value: &Value, line_index: usize) -> Option<TranscriptEntry> {
    transcript_entry_with_timing(value, line_index, false)
}

pub(crate) fn explicit_thinking_reset(value: &Value) -> bool {
    value.get("thinkingLevel").is_some_and(Value::is_null)
        && value.get("configured").is_none_or(Value::is_null)
}

fn recorded_answer_timing(value: &Value) -> Option<crate::models::TranscriptAnswerTiming> {
    let message = value.get("message")?;
    let measured_ms = |name| {
        message
            .get(name)
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite() && *value > 0.0 && *value <= f64::from(u32::MAX))
    };
    let request_ms = measured_ms("duration")?;
    // Only a completed text answer, not the aborted/error/tool turns around it.
    if message.get("stopReason").and_then(Value::as_str) != Some("stop")
        || !is_completed_assistant_answer(value)
    {
        return None;
    }
    Some(crate::models::TranscriptAnswerTiming {
        request_ms,
        first_token_ms: measured_ms("ttft").filter(|value| *value <= request_ms),
    })
}

fn transcript_entry_with_timing(
    value: &Value,
    line_index: usize,
    include_timing: bool,
) -> Option<TranscriptEntry> {
    let event_type = value.get("type").and_then(Value::as_str)?;
    let id = value
        .get("id")
        .and_then(value_to_string)
        .unwrap_or_else(|| format!("transcript-{line_index}"));
    let timestamp = value
        .get("timestamp")
        .and_then(value_to_string)
        .or_else(|| {
            value
                .get("message")
                .and_then(|message| message.get("timestamp"))
                .and_then(value_to_string)
        })
        .unwrap_or_default();

    match event_type {
        "message" => {
            let message = value.get("message").unwrap_or(value);
            let role = message.get("role").and_then(Value::as_str)?.to_owned();
            if role == "bashExecution" {
                // Only inline output; do not extract commands, images or spill metadata.
                // The native flag is nested. A contradictory/unknown envelope must not
                // reveal the text of an otherwise excluded record.
                let message = value.get("message")?;
                let included = |part: &Value| {
                    matches!(
                        part.get("excludeFromContext"),
                        None | Some(Value::Bool(false))
                    ) && matches!(part.get("display"), None | Some(Value::Bool(true)))
                };
                if !included(value) || !included(message) || !message.get("command")?.is_string() {
                    return None;
                }
                let truncated = message.get("truncated")?.as_bool()?;
                let output = message.get("output")?.as_str()?;
                if output.is_empty() {
                    return None;
                }
                return Some(TranscriptEntry {
                    id,
                    timestamp,
                    role,
                    text: output.to_owned(),
                    category: TranscriptEntryCategory::Service,
                    kind: truncated.then(|| "bashOutputTruncated".to_owned()),
                    bookmarkable: false,
                    dialogue_text: None,
                    answer_outcome: None,
                    has_audio: false,
                    context_tokens_before: None,
                    context_tokens_after: None,
                    compaction_method: None,
                    model: None,
                    recorded_model_event: None,
                    answer_timing: None,
                });
            }
            let (mut text, mut dialogue_text, audio_block) =
                transcript_content_texts(message.get("content"));
            let has_audio = audio_block && matches!(role.as_str(), "user" | "toolResult");
            if !matches!(
                role.trim().to_ascii_lowercase().as_str(),
                "user" | "assistant"
            ) {
                dialogue_text.clear();
            }
            let continued = is_continued_assistant_error(value);
            // A confirmed partial turn has CLI-visible text even when Rust trim considers
            // that text empty (e.g. U+0085). Keep its actual text instead of an error stub.
            if !continued && text.trim().is_empty() {
                if let Some(error) = message.get("errorMessage").and_then(Value::as_str) {
                    text = format!("Ошибка: {error}");
                }
            }
            if !continued && text.trim().is_empty() {
                if !has_audio {
                    return None;
                }
                text.clear();
            }
            let dialogue_text =
                (continued || !dialogue_text.trim().is_empty()).then_some(dialogue_text);
            let category = if dialogue_text.is_some() {
                TranscriptEntryCategory::Dialogue
            } else {
                TranscriptEntryCategory::Service
            };
            Some(TranscriptEntry {
                answer_outcome: saved_answer_outcome(&role, message, continued),
                id,
                bookmarkable: false,
                timestamp,
                role,
                text,
                dialogue_text,
                has_audio,
                category,
                kind: Some(event_type.to_owned()),
                context_tokens_before: None,
                context_tokens_after: None,
                compaction_method: None,
                answer_timing: include_timing
                    .then(|| recorded_answer_timing(value))
                    .flatten(),
                recorded_model_event: None,
                model: message
                    .get("model")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .or_else(|| {
                        value
                            .get("model")
                            .and_then(Value::as_str)
                            .map(str::to_owned)
                    }),
            })
        }
        "model_change" => {
            let model = value.get("model").and_then(Value::as_str)?.to_owned();
            Some(TranscriptEntry {
                answer_outcome: None,
                id,
                bookmarkable: false,
                timestamp,
                role: "system".to_owned(),
                text: format!("Модель: {model}"),
                dialogue_text: None,
                has_audio: false,
                category: TranscriptEntryCategory::Service,
                kind: Some(event_type.to_owned()),
                context_tokens_before: None,
                context_tokens_after: None,
                compaction_method: None,
                recorded_model_event: recorded_model_event(value, event_type),
                model: Some(model),
                answer_timing: None,
            })
        }
        "compaction" => {
            // Only the top-level persisted boundary. Never return summary, details,
            // retained entry IDs or provider replay state to the transcript UI.
            value.get("summary").and_then(Value::as_str)?;
            // Native full-tail compaction uses an empty retained-entry ID.
            value.get("firstKeptEntryId").and_then(Value::as_str)?;
            let count = |key: &str| {
                value
                    .get(key)
                    .and_then(Value::as_u64)
                    .filter(|n| (1..=(1u64 << 53) - 1).contains(n))
            };
            Some(TranscriptEntry {
                id: format!("compaction-{line_index}-{id}"),
                bookmarkable: false,
                answer_outcome: None,
                timestamp,
                role: "system".to_owned(),
                text: String::new(),
                dialogue_text: None,
                has_audio: false,
                category: TranscriptEntryCategory::Compaction,
                kind: None,
                recorded_model_event: None,
                answer_timing: None,
                context_tokens_before: count("tokensBefore"),
                context_tokens_after: count("tokensAfter"),
                compaction_method: match value.get("method").and_then(Value::as_str) {
                    Some("remote") => Some(TranscriptCompactionMethod::Remote),
                    Some("snapcompact") => Some(TranscriptCompactionMethod::Snapcompact),
                    Some("handoff") => Some(TranscriptCompactionMethod::Handoff),
                    Some("shake") => Some(TranscriptCompactionMethod::Shake),
                    Some("soft") => Some(TranscriptCompactionMethod::Soft),
                    _ => None,
                },
                model: None,
            })
        }
        "thinking_level_change" => {
            let level = value
                .get("thinkingLevel")
                .and_then(Value::as_str)
                .or_else(|| value.get("configured").and_then(Value::as_str))?;
            Some(TranscriptEntry {
                answer_outcome: None,
                id,
                bookmarkable: false,
                timestamp,
                role: "system".to_owned(),
                text: format!("Уровень рассуждений: {level}"),
                dialogue_text: None,
                has_audio: false,
                category: TranscriptEntryCategory::Service,
                kind: Some(event_type.to_owned()),
                context_tokens_before: None,
                context_tokens_after: None,
                compaction_method: None,
                recorded_model_event: recorded_model_event(value, event_type),
                model: None,
                answer_timing: None,
            })
        }
        "custom" if value.get("customType").and_then(Value::as_str) == Some("shake-delta-v1") => {
            transcript_shake_marker(value, line_index, &id, timestamp)
        }
        "custom" | "custom_message" => {
            let custom_type = value
                .get("customType")
                .and_then(Value::as_str)
                .unwrap_or(event_type);
            let text = value
                .get("content")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .or_else(|| {
                    // Visible custom messages may persist text/image blocks (for example
                    // Collab prompts). Keep hidden messages and non-text payloads unchanged.
                    if event_type != "custom_message"
                        || value.get("display").and_then(Value::as_bool) != Some(true)
                    {
                        return None;
                    }
                    let text = value
                        .get("content")?
                        .as_array()?
                        .iter()
                        .filter(|block| block.get("type").and_then(Value::as_str) == Some("text"))
                        .filter_map(|block| block.get("text").and_then(Value::as_str))
                        .collect::<Vec<_>>()
                        .join("\n\n");
                    (!text.trim().is_empty()).then_some(text)
                })
                .or_else(|| value.get("data").map(render_json_value))
                .filter(|text| !text.trim().is_empty())?;
            Some(TranscriptEntry {
                answer_outcome: None,
                id,
                bookmarkable: false,
                timestamp,
                role: "event".to_owned(),
                text,
                dialogue_text: None,
                has_audio: false,
                category: TranscriptEntryCategory::Service,
                kind: Some(custom_type.to_owned()),
                context_tokens_before: None,
                context_tokens_after: None,
                compaction_method: None,
                recorded_model_event: None,
                model: None,
                answer_timing: None,
            })
        }
        _ => None,
    }
}

fn transcript_shake_marker(
    value: &Value,
    line_index: usize,
    id: &str,
    timestamp: String,
) -> Option<TranscriptEntry> {
    // OMP stores model-only reductions as custom/shake-delta-v1. The
    // optional marker, not the replay operations, is its transcript record.
    let marker = value.get("data")?.as_object()?.get("marker")?.as_object()?;
    let is_method = |method: &Value| {
        matches!(
            method.as_str(),
            Some(
                "remote" | "snapcompact" | "handoff" | "soft" | "spotlight" | "shake" | "smolscan"
            )
        )
    };
    let method = marker.get("method").filter(|method| is_method(method))?;
    if !matches!(
        marker.get("trigger")?.as_str(),
        Some("idle-timer" | "cold-resume" | "model-switch" | "shake")
    ) || marker
        .get("fallbackFrom")
        .is_some_and(|method| !is_method(method))
    {
        return None;
    }
    // Mirror OMP's nonnegative JS safe-integer marker predicate; zero is
    // valid, but the existing reader only displays strictly positive counts.
    let token_count = |value: &Value| {
        let n = value.as_f64()?;
        ((0.0..=((1u64 << 53) - 1) as f64).contains(&n) && n.fract() == 0.0).then_some(n as u64)
    };
    let optional_count = |key| match marker.get(key) {
        Some(value) => Some(Some(token_count(value)?)),
        None => Some(None),
    };
    let before = token_count(marker.get("tokensBefore")?)?;
    let after = optional_count("tokensAfter")?;
    let _ = optional_count("tokensFreed")?;
    Some(TranscriptEntry {
        id: format!("compaction-{line_index}-{id}"),
        timestamp,
        role: "system".to_owned(),
        text: String::new(),
        dialogue_text: None,
        bookmarkable: false,
        answer_outcome: None,
        has_audio: false,
        category: TranscriptEntryCategory::Compaction,
        kind: None,
        recorded_model_event: None,
        answer_timing: None,
        context_tokens_before: (before > 0).then_some(before),
        context_tokens_after: after.filter(|n| *n > 0),
        compaction_method: match method.as_str() {
            Some("remote") => Some(TranscriptCompactionMethod::Remote),
            Some("snapcompact") => Some(TranscriptCompactionMethod::Snapcompact),
            Some("handoff") => Some(TranscriptCompactionMethod::Handoff),
            Some("shake") => Some(TranscriptCompactionMethod::Shake),
            Some("soft") => Some(TranscriptCompactionMethod::Soft),
            _ => None,
        },
        model: None,
    })
}

fn transcript_content_texts(content: Option<&Value>) -> (String, String, bool) {
    let Some(content) = content else {
        return (String::new(), String::new(), false);
    };
    if let Some(text) = content.as_str() {
        return (text.to_owned(), text.to_owned(), false);
    }
    let Some(items) = content.as_array() else {
        return (String::new(), String::new(), false);
    };
    let mut has_audio = false;
    let mut parts = Vec::new();
    let mut dialogue_parts = Vec::new();
    for item in items {
        let Some(item_type) = item.get("type").and_then(Value::as_str) else {
            if let Some(text) = item.as_str() {
                parts.push(text.to_owned());
                dialogue_parts.push(text.to_owned());
            }
            continue;
        };
        match item_type {
            "text" | "input_text" | "output_text" => {
                if let Some(text) = item.get("text").and_then(Value::as_str) {
                    parts.push(text.to_owned());
                    dialogue_parts.push(text.to_owned());
                }
            }
            "audio" => {
                // Both inline data and blob references stay opaque: the reader records only presence.
                has_audio |= item
                    .get("data")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.is_empty())
                    && item
                        .get("mimeType")
                        .and_then(Value::as_str)
                        .and_then(|mime| mime.strip_prefix("audio/"))
                        .is_some_and(|subtype| !subtype.is_empty());
            }
            "thinking" => {
                if let Some(text) = item
                    .get("thinking")
                    .and_then(Value::as_str)
                    .or_else(|| item.get("text").and_then(Value::as_str))
                {
                    parts.push(text.to_owned());
                }
            }
            "toolCall" | "tool_use" | "function_call" => {
                let name = item.get("name").and_then(Value::as_str).unwrap_or("tool");
                let arguments = item
                    .get("arguments")
                    .or_else(|| item.get("input"))
                    .map(render_json_value)
                    .unwrap_or_default();
                if arguments.is_empty() {
                    parts.push(format!("Инструмент: {name}"));
                } else {
                    parts.push(format!("Инструмент: {name}\n{arguments}"));
                }
            }
            _ => {
                if let Some(text) = item.get("text").and_then(Value::as_str) {
                    parts.push(text.to_owned());
                }
            }
        }
    }
    (parts.join("\n\n"), dialogue_parts.join("\n\n"), has_audio)
}

fn value_to_string(value: &Value) -> Option<String> {
    value
        .as_str()
        .map(str::to_owned)
        .or_else(|| value.as_number().map(ToString::to_string))
}

fn render_json_value(value: &Value) -> String {
    serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string())
}

pub fn list_codex_sessions() -> Result<Vec<CodexSessionSummary>, String> {
    list_codex_sessions_from_root(&codex_sessions_root()?)
}

fn list_codex_sessions_from_root(root: &Path) -> Result<Vec<CodexSessionSummary>, String> {
    if !root.exists() {
        return Ok(Vec::new());
    }

    let mut files = Vec::new();
    collect_jsonl_files(root, 0, 8, &mut files, &mut Vec::new())?;
    let thread_names = load_codex_thread_names_from_root(root);
    let sessions = files
        .into_iter()
        .filter_map(|path| {
            parse_codex_session_with_names(&path, &thread_names.titles)
                .ok()
                .flatten()
        })
        .collect::<Vec<_>>();
    Ok(deduplicate_codex_sessions(sessions))
}

fn deduplicate_codex_sessions(mut sessions: Vec<CodexSessionSummary>) -> Vec<CodexSessionSummary> {
    sessions.sort_by_key(|session| std::cmp::Reverse(session.updated_at));
    let mut seen = HashSet::with_capacity(sessions.len());
    sessions.retain(|session| seen.insert(session.id.clone()));
    sessions
}

#[derive(Debug)]
struct ImportedSession {
    path: PathBuf,
    status: ImportItemStatus,
    local_links_may_not_open: bool,
    committed_copy: Option<CommittedSessionCopy>,
}

struct ImportDestination {
    path: PathBuf,
    session_id: String,
    status: ImportItemStatus,
    should_write: bool,
}

fn stable_import_hash(bytes: &[u8]) -> u64 {
    let mut hash = 0xcbf29ce484222325_u64;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn import_destination(
    session_root: &Path,
    target_cwd: &str,
    source_kind: &str,
    source_id: &str,
    mode: ImportMode,
    active_paths: &HashSet<String>,
    blocked: &HashSet<PathBuf>,
) -> Result<ImportDestination, String> {
    let destination_directory = session_root.join(encode_session_dir_name(target_cwd));
    if blocked.contains(&destination_directory) {
        return Err(
            "[session_import_recovery_pending] Каталог содержит неопознанный журнал удаления"
                .to_owned(),
        );
    }
    fs::create_dir_all(&destination_directory).map_err(|error| {
        format!(
            "Не удалось создать {}: {error}",
            destination_directory.display()
        )
    })?;
    let import_key = stable_import_hash(format!("{source_kind}\0{source_id}").as_bytes());
    let stem = format!("imported-{source_kind}-{import_key:016x}");
    let primary = destination_directory.join(format!("{stem}.jsonl"));
    let primary_exists = match fs::symlink_metadata(&primary) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.is_file() {
                return Err(format!(
                    "Путь назначения импорта занят посторонним объектом: {}",
                    primary.display()
                ));
            }
            true
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => false,
        Err(error) => {
            return Err(format!(
                "Не удалось проверить назначение импорта {}: {error}",
                primary.display()
            ))
        }
    };
    if primary_exists
        && mode != ImportMode::Copy
        && !existing_import_matches_source(&primary, source_kind, source_id)?
    {
        return Err(format!(
            "Конфликт идентификатора импорта: {} принадлежит другому источнику",
            primary.display()
        ));
    }

    if blocked.contains(&primary)
        && mode != ImportMode::Copy
        && !(mode == ImportMode::Skip && primary_exists)
    {
        return Err(format!(
            "[session_import_recovery_pending] Не восстановлен прерванный импорт {}",
            primary.display()
        ));
    }

    if mode == ImportMode::Update || (mode == ImportMode::Skip && !primary_exists) {
        ensure_import_inactive(&primary, active_paths)?;
    }

    match mode {
        ImportMode::Skip if primary_exists => Ok(ImportDestination {
            path: primary,
            session_id: stem,
            status: ImportItemStatus::Skipped,
            should_write: false,
        }),
        ImportMode::Update => Ok(ImportDestination {
            status: if primary_exists {
                ImportItemStatus::Updated
            } else {
                ImportItemStatus::Imported
            },
            path: primary,
            session_id: stem,
            should_write: true,
        }),
        ImportMode::Copy => {
            let mut copy_index = 1_u64;
            loop {
                let copy_stem = format!("{stem}-copy-{copy_index}");
                let path = destination_directory.join(format!("{copy_stem}.jsonl"));
                if !path.exists()
                    && !blocked.contains(&path)
                    && !active_paths.contains(&path_key(&path.to_string_lossy()))
                {
                    break Ok(ImportDestination {
                        path,
                        session_id: copy_stem,
                        status: ImportItemStatus::Copied,
                        should_write: true,
                    });
                }
                copy_index = copy_index
                    .checked_add(1)
                    .ok_or_else(|| "Исчерпан диапазон имён копий импорта".to_owned())?;
            }
        }
        ImportMode::Skip => Ok(ImportDestination {
            path: primary,
            session_id: stem,
            status: ImportItemStatus::Imported,
            should_write: true,
        }),
    }
}

fn ensure_import_inactive(path: &Path, active_paths: &HashSet<String>) -> Result<(), String> {
    if active_paths.contains(&path_key(&path.to_string_lossy())) {
        return Err(format!(
            "[session_lease_active] Сессия используется активным терминалом: {}",
            path.display()
        ));
    }
    Ok(())
}

fn existing_import_matches_source(
    path: &Path,
    source_kind: &str,
    source_id: &str,
) -> Result<bool, String> {
    let file = if source_kind == "omp" {
        // The target may have changed since path selection. Do not follow a
        // replacement symlink or block opening a FIFO before the import lease.
        open_regular_import_file(path)?.0
    } else {
        fs::File::open(path)
            .map_err(|error| format!("Не удалось открыть {}: {error}", path.display()))?
    };
    let mut prefix = Vec::new();
    file.take(IMPORT_TARGET_HEADER_BYTES)
        .read_to_end(&mut prefix)
        .map_err(|error| format!("Не удалось прочитать {}: {error}", path.display()))?;
    for line in prefix.split(|byte| *byte == b'\n').take(16) {
        let Ok(value) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        if value.get("type").and_then(Value::as_str) != Some("session") {
            continue;
        }
        let direct_match = value.get("importSource").is_some_and(|source| {
            source.get("type").and_then(Value::as_str) == Some(source_kind)
                && source.get("id").and_then(Value::as_str) == Some(source_id)
        });
        let codex_match = source_kind == "codex"
            && value.get("parentSession").and_then(Value::as_str)
                == Some(format!("codex:{source_id}").as_str());
        return Ok(direct_match || codex_match);
    }
    Ok(false)
}

#[derive(Clone, Copy)]
struct ArtifactLimits {
    max_bytes: u64,
    max_entries: usize,
    max_depth: usize,
}

struct ArtifactBudget {
    bytes: u64,
    entries: usize,
}

fn stage_import_artifacts(source: &Path, destination: &Path) -> Result<Option<PathBuf>, String> {
    stage_import_artifacts_with_limits(
        source,
        destination,
        ArtifactLimits {
            max_bytes: MAX_IMPORT_ARTIFACT_BYTES,
            max_entries: MAX_IMPORT_ARTIFACT_ENTRIES,
            max_depth: MAX_IMPORT_ARTIFACT_DEPTH,
        },
    )
}

fn stage_import_artifacts_with_limits(
    source: &Path,
    destination: &Path,
    limits: ArtifactLimits,
) -> Result<Option<PathBuf>, String> {
    let source_artifacts = source.with_extension("");
    let metadata = match fs::symlink_metadata(&source_artifacts) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(format!(
                "Не удалось проверить артефакты {}: {error}",
                source_artifacts.display()
            ))
        }
    };
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(format!(
            "Артефакты импорта должны быть обычным каталогом: {}",
            source_artifacts.display()
        ));
    }

    let staging = create_import_sidecar_directory(destination, "artifacts-stage")?;
    let mut budget = ArtifactBudget {
        bytes: 0,
        entries: 0,
    };
    if let Err(error) =
        copy_import_artifact_directory(&source_artifacts, &staging, 0, &limits, &mut budget)
    {
        let _ = fs::remove_dir_all(&staging);
        return Err(error);
    }
    Ok(Some(staging))
}

fn create_import_sidecar_directory(destination: &Path, label: &str) -> Result<PathBuf, String> {
    let parent = destination.parent().unwrap_or_else(|| Path::new("."));
    let stem = destination
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("import");
    for _ in 0..16 {
        let candidate = parent.join(format!(
            ".{stem}.{label}.{}.{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        match fs::create_dir(&candidate) {
            Ok(()) => return Ok(candidate),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(format!(
                    "Не удалось создать временный каталог рядом с {}: {error}",
                    destination.display()
                ))
            }
        }
    }
    Err(format!(
        "Не удалось создать уникальный временный каталог рядом с {}",
        destination.display()
    ))
}

fn unique_import_sidecar_path(destination: &Path, label: &str) -> Result<PathBuf, String> {
    let parent = destination.parent().unwrap_or_else(|| Path::new("."));
    let stem = destination
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("import");
    for _ in 0..16 {
        let candidate = parent.join(format!(
            ".{stem}.{label}.{}.{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        match fs::symlink_metadata(&candidate) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(candidate),
            Ok(_) => continue,
            Err(error) => {
                return Err(format!(
                    "Не удалось проверить временный путь {}: {error}",
                    candidate.display()
                ))
            }
        }
    }
    Err(format!(
        "Не удалось подобрать уникальный временный путь рядом с {}",
        destination.display()
    ))
}

fn copy_import_artifact_directory(
    source: &Path,
    destination: &Path,
    depth: usize,
    limits: &ArtifactLimits,
    budget: &mut ArtifactBudget,
) -> Result<(), String> {
    if depth > limits.max_depth {
        return Err(format!(
            "Артефакты импорта глубже поддерживаемого лимита {}",
            limits.max_depth
        ));
    }
    let source_metadata = fs::symlink_metadata(source)
        .map_err(|error| format!("Не удалось проверить {}: {error}", source.display()))?;
    if source_metadata.file_type().is_symlink() || !source_metadata.is_dir() {
        return Err(format!(
            "Артефакты импорта содержат ссылку или не-каталог: {}",
            source.display()
        ));
    }
    let entries = fs::read_dir(source)
        .map_err(|error| format!("Не удалось прочитать {}: {error}", source.display()))?;
    for entry in entries {
        let entry =
            entry.map_err(|error| format!("Не удалось прочитать {}: {error}", source.display()))?;
        budget.entries = budget
            .entries
            .checked_add(1)
            .ok_or_else(|| "Слишком много артефактов импорта".to_owned())?;
        if budget.entries > limits.max_entries {
            return Err(format!(
                "Артефактов импорта больше поддерживаемого лимита {}",
                limits.max_entries
            ));
        }

        let source_path = entry.path();
        let destination_path = destination.join(entry.file_name());
        let metadata = fs::symlink_metadata(&source_path)
            .map_err(|error| format!("Не удалось проверить {}: {error}", source_path.display()))?;
        if metadata.file_type().is_symlink() {
            return Err(format!(
                "Артефакты импорта не могут содержать ссылки: {}",
                source_path.display()
            ));
        }
        if metadata.is_dir() {
            fs::create_dir(&destination_path).map_err(|error| {
                format!("Не удалось создать {}: {error}", destination_path.display())
            })?;
            copy_import_artifact_directory(
                &source_path,
                &destination_path,
                depth + 1,
                limits,
                budget,
            )?;
            continue;
        }
        if !metadata.is_file() {
            return Err(format!(
                "Артефакты импорта могут содержать только обычные файлы и каталоги: {}",
                source_path.display()
            ));
        }

        let input = fs::File::open(&source_path)
            .map_err(|error| format!("Не удалось открыть {}: {error}", source_path.display()))?;
        let opened_metadata = fs::symlink_metadata(&source_path).map_err(|error| {
            format!(
                "Не удалось повторно проверить {}: {error}",
                source_path.display()
            )
        })?;
        if opened_metadata.file_type().is_symlink()
            || !input
                .metadata()
                .map_err(|error| {
                    format!(
                        "Не удалось прочитать метаданные {}: {error}",
                        source_path.display()
                    )
                })?
                .is_file()
        {
            return Err(format!(
                "Артефакты импорта не могут содержать ссылки: {}",
                source_path.display()
            ));
        }
        let remaining = limits.max_bytes.saturating_sub(budget.bytes);
        if metadata.len() > remaining {
            return Err(format!(
                "Артефакты импорта больше поддерживаемого лимита {} MiB",
                limits.max_bytes / (1024 * 1024)
            ));
        }
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&destination_path)
            .map_err(|error| {
                format!("Не удалось создать {}: {error}", destination_path.display())
            })?;
        let copied = io::copy(&mut input.take(remaining + 1), &mut output).map_err(|error| {
            format!("Не удалось скопировать {}: {error}", source_path.display())
        })?;
        if copied > remaining {
            return Err(format!(
                "Артефакты импорта больше поддерживаемого лимита {} MiB",
                limits.max_bytes / (1024 * 1024)
            ));
        }
        output.sync_all().map_err(|error| {
            format!(
                "Не удалось сохранить {}: {error}",
                destination_path.display()
            )
        })?;
        budget.bytes += copied;
    }
    Ok(())
}

fn remove_import_artifacts(path: &Path) -> Result<(), String> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("Не удалось проверить {}: {error}", path.display())),
    };
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(format!(
            "Отказ удаления постороннего объекта на пути артефактов {}",
            path.display()
        ));
    }
    fs::remove_dir_all(path)
        .map_err(|error| format!("Не удалось удалить артефакты {}: {error}", path.display()))
}

// ACP thread membership belongs to the existing session, not to an imported copy.
// A prior import might have copied that identity, but its provenance cannot be
// inferred from the current source (or from matching thread IDs).
enum OmpImportTarget<'a> {
    New,
    Update {
        id: &'a str,
        cwd: &'a str,
        source_id: &'a str,
    },
}

fn omp_import_identity_error() -> String {
    "[session_import_thread_identity] Нельзя безопасно перезаписать сессию OMP: принадлежность потоку ACP есть или идентичность назначения не подтверждена. Создайте новую копию."
        .to_owned()
}

#[derive(serde::Deserialize)]
struct OmpImportRecordKind {
    #[serde(rename = "type")]
    kind: String,
}

#[derive(serde::Deserialize)]
struct OmpImportSourceIdentity {
    #[serde(rename = "type")]
    kind: String,
    id: String,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct OmpImportExistingHeader {
    #[serde(rename = "type")]
    kind: String,
    id: String,
    cwd: String,
    import_source: OmpImportSourceIdentity,
    // Presence matters, even when the value is null, malformed or the same
    // as the source thread. A typed struct also rejects duplicate identity keys.
    #[serde(default, deserialize_with = "present_import_thread_id")]
    thread_id: bool,
}

fn present_import_thread_id<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<bool, D::Error> {
    <serde::de::IgnoredAny as serde::Deserialize>::deserialize(deserializer)?;
    Ok(true)
}

// Called after the existing destination lease has been acquired, if any.
// Parse only a complete canonical header from a bounded file prefix.
fn verify_omp_import_target(
    destination: &Path,
    target: &OmpImportTarget<'_>,
    lease: Option<&SessionLease>,
) -> Result<(), String> {
    let (id, cwd, source_id) = match target {
        OmpImportTarget::New => {
            // This is a prepublication check, not an exclusive create against
            // arbitrary external writers racing a new destination's publication.
            if lease.is_some() || checked_import_entry(destination, false)? {
                return Err(omp_import_identity_error());
            }
            return Ok(());
        }
        OmpImportTarget::Update { id, cwd, source_id }
            if lease.is_some_and(|lease| lease.owns_path(destination)) =>
        {
            (id, cwd, source_id)
        }
        OmpImportTarget::Update { .. } => return Err(omp_import_identity_error()),
    };
    let (file, _) =
        open_regular_import_file(destination).map_err(|_| omp_import_identity_error())?;
    let (prefix, _) = read_import_bytes(file, IMPORT_TARGET_HEADER_BYTES)
        .map_err(|_| omp_import_identity_error())?;
    let mut rows = prefix.split_inclusive(|byte| *byte == b'\n');
    let first = rows
        .next()
        .filter(|row| row.ends_with(b"\n"))
        .ok_or_else(omp_import_identity_error)?;
    let first_kind: OmpImportRecordKind =
        serde_json::from_slice(first).map_err(|_| omp_import_identity_error())?;
    // OMP's canonical header position is the first record or the one
    // immediately following its title slot. Do not recover a later header.
    let header_row = match first_kind.kind.as_str() {
        "session" => first,
        "title" => rows
            .next()
            .filter(|row| row.ends_with(b"\n"))
            .ok_or_else(omp_import_identity_error)?,
        _ => return Err(omp_import_identity_error()),
    };
    let header: OmpImportExistingHeader =
        serde_json::from_slice(header_row).map_err(|_| omp_import_identity_error())?;
    if header.kind != "session"
        || header.id != *id
        || header.cwd != *cwd
        || header.import_source.kind != "omp"
        || header.import_source.id != *source_id
        || header.thread_id
    {
        return Err(omp_import_identity_error());
    }
    Ok(())
}

fn commit_import(
    destination: &Path,
    body: &[u8],
    staged_artifacts: Option<PathBuf>,
    omp_target: Option<OmpImportTarget<'_>>,
) -> Result<(), String> {
    commit_import_with(
        destination,
        body,
        staged_artifacts,
        omp_target,
        atomic_write_file,
        |source, target| {
            fs::rename(source, target).map_err(|error| {
                format!(
                    "Не удалось переместить {} в {}: {error}",
                    source.display(),
                    target.display()
                )
            })
        },
    )
}

fn commit_import_with<W, R>(
    destination: &Path,
    body: &[u8],
    staged_artifacts: Option<PathBuf>,
    omp_target: Option<OmpImportTarget<'_>>,
    mut write_session: W,
    mut rename: R,
) -> Result<(), String>
where
    W: FnMut(&Path, &[u8]) -> Result<(), String>,
    R: FnMut(&Path, &Path) -> Result<(), String>,
{
    // Keep ownership through JSONL/artifact publication AND inline rollback/cleanup.
    // The sidecar survives atomic inode replacement, unlike a lock on the JSONL itself.
    let lease = match acquire_import_lease(destination) {
        Ok(lease) => lease,
        Err(error) => {
            if let Some(staging) = staged_artifacts.as_deref() {
                let _ = remove_import_artifacts(staging);
            }
            return Err(error);
        }
    };
    // Verify the exact existing OMP destination while its lease is held, before
    // publishing a JSONL or moving any existing artifacts. Never adopt a source thread.
    if let Some(target) = omp_target {
        if let Err(error) = verify_omp_import_target(destination, &target, lease.as_ref()) {
            let cleanup = staged_artifacts
                .as_deref()
                .and_then(|staging| remove_import_artifacts(staging).err());
            return Err(import_transaction_error(
                error,
                cleanup.into_iter().collect(),
            ));
        }
    }
    // A JSONL-only update must not erase artifacts that are absent from the selected source.
    let Some(staging) = staged_artifacts else {
        return write_session(destination, body);
    };
    let target_artifacts = destination.with_extension("");
    let existing_metadata = match fs::symlink_metadata(&target_artifacts) {
        Ok(metadata) => Some(metadata),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => {
            let _ = remove_import_artifacts(&staging);
            return Err(format!(
                "Не удалось проверить артефакты {}: {error}",
                target_artifacts.display()
            ));
        }
    };
    if existing_metadata
        .as_ref()
        .is_some_and(|metadata| metadata.file_type().is_symlink() || !metadata.is_dir())
    {
        let _ = remove_import_artifacts(&staging);
        return Err(format!(
            "Нельзя заменить посторонний объект на пути артефактов {}",
            target_artifacts.display()
        ));
    }

    let prepare = (|| -> Result<(PathBuf, PathBuf, ImportTransaction), String> {
        let session_stage = unique_import_sidecar_path(destination, "jsonl-stage")?;
        let marker = unique_import_sidecar_path(destination, "import-txn")?;
        let backup = existing_metadata
            .as_ref()
            .map(|_| unique_import_sidecar_path(destination, "artifacts-backup"))
            .transpose()?;
        if let Err(error) = write_session(&session_stage, body) {
            let _ = fs::remove_file(&session_stage);
            return Err(error);
        }
        if !checked_import_entry(&session_stage, false)? {
            return Err(format!(
                "Не создан временный файл сессии {}",
                session_stage.display()
            ));
        }
        if let Ok(metadata) = fs::metadata(destination) {
            if let Err(error) = fs::set_permissions(&session_stage, metadata.permissions()) {
                let _ = fs::remove_file(&session_stage);
                return Err(format!(
                    "Не удалось сохранить права файла {}: {error}",
                    destination.display()
                ));
            }
        }
        let transaction =
            ImportTransaction::new(destination, &session_stage, &staging, backup.as_deref())?;
        let serialized = serde_json::to_vec(&transaction).map_err(|error| error.to_string())?;
        if let Err(error) = atomic_write_file(&marker, &serialized) {
            if let Err(recovery_error) = recover_import_transaction_locked(&marker) {
                return Err(import_transaction_error(error, vec![recovery_error]));
            }
            let _ = fs::remove_file(&session_stage);
            return Err(error);
        }
        Ok((marker, session_stage, transaction))
    })();
    let (marker, session_stage, transaction) = match prepare {
        Ok(prepared) => prepared,
        Err(error) => {
            let _ = remove_import_artifacts(&staging);
            return Err(error);
        }
    };

    // The durable marker precedes both artifact renames. The staged JSONL disappears only
    // after its atomic publication, so a later cold scan can roll back or finish cleanup.
    let result = (|| -> Result<(), String> {
        if let Some(backup) = transaction.backup_path(&marker) {
            rename(&target_artifacts, &backup)?;
        }
        rename(&staging, &target_artifacts)?;
        replace_file_atomically(&session_stage, destination).map_err(|error| {
            format!("Не удалось опубликовать {}: {error}", destination.display())
        })?;
        sync_parent_directory(destination.parent().unwrap_or_else(|| Path::new(".")))
            .map_err(|error| format!("Не удалось синхронизировать импорт: {error}"))
    })();
    let committed = !checked_import_entry(&session_stage, false)?;
    let recovery = recover_import_transaction_locked(&marker);
    if let Err(error) = result {
        if committed {
            if let Err(cleanup_error) = recovery {
                if !checked_import_entry(destination, false)?
                    || !checked_import_entry(&target_artifacts, true)?
                {
                    return Err(import_transaction_error(error, vec![cleanup_error]));
                }
                diagnostics::warn("session.import.cleanup", &cleanup_error);
            }
            return Ok(());
        }
        return Err(import_transaction_error(
            error,
            recovery.err().into_iter().collect(),
        ));
    }
    if let Err(cleanup_error) = recovery {
        diagnostics::warn("session.import.cleanup", &cleanup_error);
    }
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
enum ImportPhase {
    Prepared,
    RolledBack,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct ImportTransaction {
    destination: String,
    session_stage: String,
    artifact_stage: String,
    artifact_backup: Option<String>,
    phase: ImportPhase,
}

impl ImportTransaction {
    fn new(
        destination: &Path,
        session_stage: &Path,
        artifact_stage: &Path,
        artifact_backup: Option<&Path>,
    ) -> Result<Self, String> {
        fn name(path: &Path) -> Result<String, String> {
            path.file_name()
                .and_then(|value| value.to_str())
                .map(str::to_owned)
                .ok_or_else(|| format!("Некорректное имя файла импорта: {}", path.display()))
        }
        Ok(Self {
            destination: name(destination)?,
            session_stage: name(session_stage)?,
            artifact_stage: name(artifact_stage)?,
            artifact_backup: artifact_backup.map(name).transpose()?,
            phase: ImportPhase::Prepared,
        })
    }

    fn backup_path(&self, marker: &Path) -> Option<PathBuf> {
        self.artifact_backup
            .as_ref()
            .map(|name| marker.with_file_name(name))
    }

    fn validate(&self, marker: &Path) -> Result<(), String> {
        let stem = Path::new(&self.destination)
            .file_stem()
            .and_then(|value| value.to_str())
            .filter(|value| !value.is_empty())
            .ok_or_else(|| "Некорректное назначение импорта".to_owned())?;
        let expected_marker = format!(".{stem}.import-txn.");
        if Path::new(&self.destination).components().count() != 1
            || !stem
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
            || !self.destination.ends_with(".jsonl")
            || !marker
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with(&expected_marker))
        {
            return Err("Файл намерений не соответствует сессии импорта".to_owned());
        }
        for (name, label) in [
            (&self.session_stage, "jsonl-stage"),
            (&self.artifact_stage, "artifacts-stage"),
        ]
        .into_iter()
        .chain(
            self.artifact_backup
                .as_ref()
                .map(|name| (name, "artifacts-backup")),
        ) {
            if Path::new(name).components().count() != 1
                || !name.starts_with(&format!(".{stem}.{label}."))
            {
                return Err("Файл намерений содержит посторонний путь".to_owned());
            }
        }
        Ok(())
    }
}

fn checked_import_entry(path: &Path, directory: bool) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if !metadata.file_type().is_symlink() && metadata.is_dir() == directory => {
            Ok(true)
        }
        Ok(_) => Err(format!(
            "Посторонний объект на пути импорта {}",
            path.display()
        )),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("Не удалось проверить {}: {error}", path.display())),
    }
}

fn acquire_import_lease(destination: &Path) -> Result<Option<SessionLease>, String> {
    if !checked_import_entry(destination, false)? {
        // New Copy/Skip/Update destinations have no history writer to exclude.
        return Ok(None);
    }
    SessionLease::acquire(destination, SessionLeasePurpose::Import, false).map(Some)
}

fn recover_import_transaction(
    marker: &Path,
    held_lease: Option<&SessionLease>,
) -> Result<(), String> {
    let Some(destination) = transaction_destination(marker) else {
        return Err("Некорректное имя файла намерений импорта".to_owned());
    };
    if held_lease.is_some_and(|lease| lease.owns_path(&destination)) {
        return recover_import_transaction_locked(marker);
    }
    // A live owner (even in this Desktop) leaves the marker and stages untouched.
    let _lease = acquire_import_lease(&destination)?;
    recover_import_transaction_locked(marker)
}

// Caller owns the destination lease, or the destination does not exist yet.
fn recover_import_transaction_locked(marker: &Path) -> Result<(), String> {
    if !checked_import_entry(marker, false)? {
        return Ok(());
    }
    if fs::metadata(marker)
        .map_err(|error| error.to_string())?
        .len()
        > 4096
    {
        return Err(format!(
            "Слишком большой файл намерений {}",
            marker.display()
        ));
    }
    let bytes = fs::read(marker)
        .map_err(|error| format!("Не удалось прочитать {}: {error}", marker.display()))?;
    let mut transaction: ImportTransaction = serde_json::from_slice(&bytes)
        .map_err(|error| format!("Некорректный файл намерений {}: {error}", marker.display()))?;
    transaction.validate(marker)?;
    let destination = marker.with_file_name(&transaction.destination);
    let session_stage = marker.with_file_name(&transaction.session_stage);
    let artifact_stage = marker.with_file_name(&transaction.artifact_stage);
    let backup = transaction.backup_path(marker);
    let target_artifacts = destination.with_extension("");
    if transaction.phase == ImportPhase::RolledBack {
        if checked_import_entry(&artifact_stage, true)? {
            remove_import_artifacts(&artifact_stage)?;
        }
        if checked_import_entry(&session_stage, false)? {
            fs::remove_file(&session_stage).map_err(|error| {
                format!("Не удалось очистить {}: {error}", session_stage.display())
            })?;
        }
        return fs::remove_file(marker)
            .map_err(|error| format!("Не удалось очистить {}: {error}", marker.display()));
    }

    if checked_import_entry(&session_stage, false)? {
        // JSONL is still old. Restore the old artifact directory before exposing the session.
        let staged_artifacts_present = checked_import_entry(&artifact_stage, true)?;
        if let Some(backup) = backup.as_ref() {
            if checked_import_entry(backup, true)? {
                if checked_import_entry(&target_artifacts, true)? {
                    if staged_artifacts_present {
                        return Err(format!(
                            "Путь артефактов {} занят во время отката импорта",
                            target_artifacts.display()
                        ));
                    }
                    remove_import_artifacts(&target_artifacts)?;
                }
                fs::rename(backup, &target_artifacts).map_err(|error| {
                    format!(
                        "Не удалось восстановить {}: {error}",
                        target_artifacts.display()
                    )
                })?;
            } else if !checked_import_entry(&target_artifacts, true)? {
                return Err(format!(
                    "Утеряны исходные артефакты {}",
                    destination.display()
                ));
            }
        } else if checked_import_entry(&target_artifacts, true)? && !staged_artifacts_present {
            remove_import_artifacts(&target_artifacts)?;
        }
        if staged_artifacts_present {
            remove_import_artifacts(&artifact_stage)?;
        }
        transaction.phase = ImportPhase::RolledBack;
        let serialized = serde_json::to_vec(&transaction).map_err(|error| error.to_string())?;
        atomic_write_file(marker, &serialized)?;
        fs::remove_file(&session_stage)
            .map_err(|error| format!("Не удалось очистить {}: {error}", session_stage.display()))?;
    } else {
        // Atomic JSONL publication removed the staged file: the new artifacts must stay.
        if !checked_import_entry(&destination, false)?
            || !checked_import_entry(&target_artifacts, true)?
        {
            return Err(format!("Неполный импорт {}", destination.display()));
        }
        if let Some(backup) = backup.as_ref() {
            if checked_import_entry(backup, true)? {
                remove_import_artifacts(backup)?;
            }
        }
        if checked_import_entry(&artifact_stage, true)? {
            remove_import_artifacts(&artifact_stage)?;
        }
    }
    fs::remove_file(marker)
        .map_err(|error| format!("Не удалось очистить {}: {error}", marker.display()))
}

fn transaction_destination(marker: &Path) -> Option<PathBuf> {
    let filename = marker.file_name()?.to_str()?.strip_prefix('.')?;
    let (stem, suffix) = filename.split_once(".import-txn.")?;
    if stem.is_empty()
        || suffix.is_empty()
        || !stem
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return None;
    }
    Some(marker.with_file_name(format!("{stem}.jsonl")))
}

fn recover_imports_in_directory(
    directory: &Path,
    warnings: &mut Vec<SessionScanWarning>,
    blocked: &mut HashSet<PathBuf>,
    active_paths: &HashSet<String>,
    held_lease: Option<&SessionLease>,
) {
    crate::session_deletion::recover_directory(directory, warnings, blocked, held_lease);
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return,
        Err(error) => {
            warnings.push(SessionScanWarning {
                path: directory.to_string_lossy().into_owned(),
                message: format!("Не удалось проверить незавершённые импорты: {error}"),
            });
            return;
        }
    };
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                warnings.push(SessionScanWarning {
                    path: directory.to_string_lossy().into_owned(),
                    message: format!("Не удалось проверить незавершённые импорты: {error}"),
                });
                continue;
            }
        };
        let marker = entry.path();
        let Some(destination) = transaction_destination(&marker) else {
            continue;
        };
        if blocked.contains(&destination) {
            continue;
        }
        let recovery = ensure_import_inactive(&destination, active_paths)
            .and_then(|()| recover_import_transaction(&marker, held_lease));
        if let Err(message) = recovery {
            blocked.insert(destination);
            warnings.push(SessionScanWarning {
                path: marker.to_string_lossy().into_owned(),
                message,
            });
        }
    }
}

fn recover_interrupted_imports(
    root: &Path,
    warnings: &mut Vec<SessionScanWarning>,
    blocked: &mut HashSet<PathBuf>,
) {
    let active_paths = HashSet::new();
    recover_imports_in_directory(root, warnings, blocked, &active_paths, None);
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() && !entry.file_name().to_string_lossy().starts_with('.') {
            recover_imports_in_directory(&entry.path(), warnings, blocked, &active_paths, None);
        }
    }
}

fn import_transaction_error(primary: String, rollback_errors: Vec<String>) -> String {
    if rollback_errors.is_empty() {
        primary
    } else {
        format!(
            "{primary}; откат не завершён: {}",
            rollback_errors.join("; ")
        )
    }
}

pub(crate) fn windows_session_local_uses_temp(session: &Path) -> bool {
    session
        .with_extension("")
        .join("local")
        .to_string_lossy()
        .encode_utf16()
        .count()
        >= 180
}

fn copy_local_links_may_not_open_on(
    windows: bool,
    status: ImportItemStatus,
    source: &Path,
    destination: &Path,
) -> bool {
    windows
        && matches!(
            status,
            ImportItemStatus::Imported | ImportItemStatus::Copied
        )
        && (windows_session_local_uses_temp(source)
            || windows_session_local_uses_temp(
                &destination_with_canonical_parent(destination)
                    .unwrap_or_else(|| destination.to_path_buf()),
            ))
}

// Match the path representation used when opening a link, without requiring the
// new file to exist or changing how the import writes it.
fn destination_with_canonical_parent(destination: &Path) -> Option<PathBuf> {
    Some(
        destination
            .parent()?
            .canonicalize()
            .ok()
            .map(normalize_windows_verbatim_path)?
            .join(destination.file_name()?),
    )
}

// Check retained message text already parsed during the bounded import. This is a
// warning about possible unavailable links, not a link resolver or a file probe.
fn retained_omp_message_mentions_local_link(value: &Value) -> bool {
    let content = match value.get("type").and_then(Value::as_str) {
        Some("message") => value
            .get("message")
            .and_then(|message| message.get("content")),
        Some("custom_message") if value.get("display").and_then(Value::as_bool) != Some(false) => {
            value.get("content")
        }
        _ => None,
    };
    let mentions = |text: &str| {
        const PREFIX: &[u8] = b"local://";
        text.as_bytes()
            .windows(PREFIX.len())
            .enumerate()
            .filter(|(_, bytes)| bytes.eq_ignore_ascii_case(PREFIX))
            .any(|(offset, _)| {
                // Matching the ASCII scheme also guarantees a UTF-8 boundary.
                text[offset + PREFIX.len()..]
                    .chars()
                    .next()
                    .is_some_and(|next| {
                        !next.is_whitespace() && !matches!(next, ')' | '>' | '"' | '\x60')
                    })
            })
    };
    content.is_some_and(|content| {
        content.as_str().is_some_and(mentions)
            || content.as_array().is_some_and(|items| {
                items.iter().any(|item| {
                    item.as_str().is_some_and(mentions)
                        || (matches!(
                            item.get("type").and_then(Value::as_str),
                            Some("text" | "input_text" | "output_text")
                        ) && item
                            .get("text")
                            .and_then(Value::as_str)
                            .is_some_and(mentions))
                })
            })
    })
}

fn import_omp_session(
    source: &Path,
    bytes: &[u8],
    target_cwd: &str,
    session_root: &Path,
    mode: ImportMode,
    active_paths: &HashSet<String>,
    blocked: &HashSet<PathBuf>,
) -> Result<ImportedSession, String> {
    let text = String::from_utf8_lossy(bytes);
    if text.trim().is_empty() {
        return Err("Пустой файл сессии".to_owned());
    }
    let mut header = None;
    let mut title_slot = None;
    for line in text.lines().take(12) {
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        match value.get("type").and_then(Value::as_str) {
            Some("session") if header.is_none() => header = Some(value),
            Some("title") => {
                title_slot = value
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            }
            _ => {}
        }
    }
    let mut header = header.ok_or_else(|| "В файле нет session header".to_owned())?;
    let source_id = header
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| format!("content-{:016x}", stable_import_hash(bytes)));
    let destination = import_destination(
        session_root,
        target_cwd,
        "omp",
        &source_id,
        mode,
        active_paths,
        blocked,
    )?;
    if !destination.should_write {
        return Ok(ImportedSession {
            path: destination.path,
            status: destination.status,
            local_links_may_not_open: false,
            committed_copy: None,
        });
    }

    let now = now_iso();
    let title = header
        .get("title")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or(title_slot)
        .unwrap_or_else(|| "Imported session".to_owned());
    let source_cwd = header.get("cwd").and_then(Value::as_str).map(str::to_owned);
    header["id"] = Value::String(destination.session_id.clone());
    header["cwd"] = Value::String(target_cwd.to_owned());
    // An independent import must not join the source ACP client thread.
    header
        .as_object_mut()
        .ok_or_else(|| "Некорректный session header".to_owned())?
        .remove("threadId");
    header["importSource"] = serde_json::json!({
        "type": "omp",
        "id": source_id.clone(),
        "fingerprint": format!("{:016x}", stable_import_hash(bytes)),
        "path": source.to_string_lossy(),
    });

    let copy_write_nonce = matches!(
        destination.status,
        ImportItemStatus::Imported | ImportItemStatus::Copied
    )
    .then(|| format!("{:032x}", rand::random::<u128>()));
    if let Some(nonce) = &copy_write_nonce {
        header["importSource"]["copyWriteNonce"] = Value::String(nonce.clone());
    }

    let mut body = serialize_title_slot(&title, Some("user"), &now)?;
    body.push_str(&serde_json::to_string(&header).unwrap_or_default());
    body.push('\n');
    let check_for_local_links = copy_local_links_may_not_open_on(
        cfg!(windows),
        destination.status,
        source,
        &destination.path,
    );
    let mut local_links_may_not_open = false;
    let mut copy_can_open = true;
    for line in text.lines() {
        if line.trim().is_empty() {
            continue;
        }
        if let Ok(value) = serde_json::from_str::<Value>(line) {
            if matches!(
                value.get("type").and_then(Value::as_str),
                Some("title" | "session")
            ) {
                continue;
            }
            if check_for_local_links && !local_links_may_not_open {
                local_links_may_not_open = retained_omp_message_mentions_local_link(&value);
            }
            // Oh My Pi may send retained scheduled prompts when resumed. Preserve
            // the copy itself, but do not present it as safe to open here.
            if is_saved_schedule_snapshot(&value) {
                copy_can_open = false;
            }
        } else {
            copy_can_open = false;
        }
        body.push_str(line);
        body.push('\n');
    }
    let marker = serde_json::json!({
        "type": "custom",
        "id": format!("{:08x}", rand::random::<u32>()),
        "timestamp": now,
        "customType": "omp-desktop-import",
        "data": {
            "sourceType": "omp",
            "sourceId": source_id,
            "sourcePath": source.to_string_lossy(),
            "sourceFingerprint": format!("{:016x}", stable_import_hash(bytes)),
        }
    });
    body.push_str(&serde_json::to_string(&marker).unwrap_or_default());
    body.push('\n');

    let target = if destination.status == ImportItemStatus::Updated {
        OmpImportTarget::Update {
            id: &destination.session_id,
            cwd: target_cwd,
            source_id: &source_id,
        }
    } else {
        OmpImportTarget::New
    };
    let staged_artifacts = stage_import_artifacts(source, &destination.path)?;
    commit_import(
        &destination.path,
        body.as_bytes(),
        staged_artifacts,
        Some(target),
    )?;
    // Bind the result to the header this writer just committed, not to whatever
    // an independent catalog refresh may later find at the destination.
    let committed_copy = source_cwd
        .zip(
            copy_write_nonce
                .filter(|_| copy_can_open && body.len() as u64 <= MAX_VERIFIED_COPY_RESUME_BYTES),
        )
        .zip(
            header
                .get("timestamp")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty()),
        )
        .map(
            |((source_cwd, write_nonce), created_at)| CommittedSessionCopy {
                id: destination.session_id,
                cwd: target_cwd.to_owned(),
                created_at: created_at.to_owned(),
                source_id,
                source_cwd,
                write_nonce,
            },
        );
    Ok(ImportedSession {
        path: destination.path,
        status: destination.status,
        local_links_may_not_open,
        committed_copy,
    })
}

fn import_codex_session(
    source: &Path,
    (text, bytes): (&str, &[u8]),
    target_cwd: &str,
    session_root: &Path,
    mode: ImportMode,
    active_paths: &HashSet<String>,
    blocked: &HashSet<PathBuf>,
) -> Result<ImportedSession, String> {
    let summary = parse_codex_session(source)?
        .ok_or_else(|| "Не удалось разобрать Codex session".to_owned())?;
    let destination = import_destination(
        session_root,
        target_cwd,
        "codex",
        &summary.id,
        mode,
        active_paths,
        blocked,
    )?;
    if !destination.should_write {
        return Ok(ImportedSession {
            path: destination.path,
            status: destination.status,
            local_links_may_not_open: false,
            committed_copy: None,
        });
    }
    let now = now_iso();
    let mut body = serialize_title_slot(&summary.title, Some("user"), &now)?;
    let header = serde_json::json!({
        "type": "session",
        "version": 3,
        "id": destination.session_id.clone(),
        "timestamp": summary.created_at.clone().if_empty(&now),
        "cwd": target_cwd,
        "title": summary.title,
        "titleSource": "user",
        "parentSession": format!("codex:{}", summary.id),
        "importSource": {
            "type": "codex",
            "id": summary.id,
            "fingerprint": format!("{:016x}", stable_import_hash(bytes)),
            "path": source.to_string_lossy(),
        },
    });
    body.push_str(&serde_json::to_string(&header).unwrap_or_default());
    body.push('\n');
    if let Some(model) = summary.model.as_ref() {
        let model_change = serde_json::json!({
            "type": "model_change",
            "id": format!("{:08x}", rand::random::<u32>()),
            "parentId": Value::Null,
            "timestamp": now,
            "model": model,
        });
        body.push_str(&serde_json::to_string(&model_change).unwrap_or_default());
        body.push('\n');
    }

    let model_selector = summary.model.as_deref().unwrap_or("openai/codex");
    let (assistant_provider, assistant_model) = model_selector
        .split_once('/')
        .unwrap_or(("openai", model_selector));

    let mut parent = Value::Null;
    for line in text.lines() {
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let event_type = value.get("type").and_then(Value::as_str).unwrap_or("");
        let timestamp = value
            .get("timestamp")
            .and_then(Value::as_str)
            .unwrap_or(&now)
            .to_owned();
        match event_type {
            "response_item" => {
                let payload = value.get("payload").cloned().unwrap_or(Value::Null);
                let role = payload.get("role").and_then(Value::as_str).unwrap_or("");
                let content = extract_text_content(payload.get("content"));
                if content.trim().is_empty() {
                    continue;
                }
                if role != "user" && role != "assistant" && role != "developer" {
                    continue;
                }
                let id = format!("{:08x}", rand::random::<u32>());
                let message_timestamp = codex_message_timestamp(&timestamp);
                let message = if role == "assistant" {
                    serde_json::json!({
                        "role": "assistant",
                        "content": [{"type": "text", "text": content}],
                        "api": "openai-codex-responses",
                        "provider": assistant_provider,
                        "model": assistant_model,
                        "usage": {
                            "input": 0,
                            "output": 0,
                            "cacheRead": 0,
                            "cacheWrite": 0,
                            "totalTokens": 0,
                            "cost": {
                                "input": 0,
                                "output": 0,
                                "cacheRead": 0,
                                "cacheWrite": 0,
                                "total": 0
                            }
                        },
                        "stopReason": "stop",
                        "timestamp": message_timestamp
                    })
                } else {
                    serde_json::json!({
                        "role": if role == "developer" { "user" } else { role },
                        "content": [{"type": "text", "text": content}],
                        "timestamp": message_timestamp
                    })
                };
                let entry = serde_json::json!({
                    "type": "message",
                    "id": id,
                    "parentId": parent,
                    "timestamp": timestamp,
                    "message": message
                });
                body.push_str(&serde_json::to_string(&entry).unwrap_or_default());
                body.push('\n');
                parent = Value::String(id);
            }
            "event_msg" => {
                let payload = value.get("payload").cloned().unwrap_or(Value::Null);
                if payload.get("type").and_then(Value::as_str) == Some("user_message") {
                    let message = payload
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_owned();
                    if message.trim().is_empty() {
                        continue;
                    }
                    let id = format!("{:08x}", rand::random::<u32>());
                    let entry = serde_json::json!({
                        "type": "message",
                        "id": id,
                        "parentId": parent,
                        "timestamp": timestamp,
                        "message": {
                            "role": "user",
                            "content": [{"type": "text", "text": message}],
                            "timestamp": codex_message_timestamp(&timestamp)
                        }
                    });
                    body.push_str(&serde_json::to_string(&entry).unwrap_or_default());
                    body.push('\n');
                    parent = Value::String(id);
                }
            }
            _ => {}
        }
    }

    let note = serde_json::json!({
        "type": "custom",
        "id": format!("{:08x}", rand::random::<u32>()),
        "parentId": parent,
        "timestamp": now,
        "customType": "omp-desktop-import",
        "data": {
            "sourceType": "codex",
            "sourcePath": source.to_string_lossy(),
            "sourceId": summary.id,
            "sourceCwd": summary.cwd,
            "sourceFingerprint": format!("{:016x}", stable_import_hash(bytes)),
        }
    });
    body.push_str(&serde_json::to_string(&note).unwrap_or_default());
    body.push('\n');

    commit_import(&destination.path, body.as_bytes(), None, None)?;
    Ok(ImportedSession {
        path: destination.path,
        status: destination.status,
        local_links_may_not_open: false,
        committed_copy: None,
    })
}

#[derive(Default)]
struct SessionScan {
    sessions: Vec<SessionSummary>,
    warnings: Vec<SessionScanWarning>,
}

#[cfg(test)]
pub(crate) fn scan_deletion_fixture(
    root: &Path,
) -> Result<(Vec<SessionSummary>, Vec<SessionScanWarning>), String> {
    let scan = scan_sessions(root)?;
    Ok((scan.sessions, scan.warnings))
}

#[cfg(test)]
fn scan_sessions(root: &Path) -> Result<SessionScan, String> {
    scan_sessions_with_mode(root, true)
}

// Use literal cwd as the key: distinct spellings must each resolve independently.
// The owner of this map is one scan, never the persistent summary cache.
fn scan_project_key(keys: &mut HashMap<String, String>, cwd: &str) -> String {
    if let Some(key) = keys.get(cwd) {
        return key.clone();
    }
    #[cfg(test)]
    TEST_SCAN_PROJECT_KEY_RESOLUTIONS.set(TEST_SCAN_PROJECT_KEY_RESOLUTIONS.get() + 1);
    let key = path_key(cwd);
    keys.insert(cwd.to_owned(), key.clone());
    key
}

fn scan_sessions_with_mode(root: &Path, recover_history: bool) -> Result<SessionScan, String> {
    match fs::metadata(root) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(SessionScan::default());
        }
        Err(error) => {
            return Err(format!(
                "Не удалось прочитать метаданные {}: {error}",
                root.display()
            ));
        }
        Ok(metadata) if !metadata.is_dir() => {
            return Err(format!(
                "Папка сессий не является каталогом: {}",
                root.display()
            ));
        }
        Ok(_) => {}
    }
    let _import_guard = IMPORT_TRANSACTION_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let mut scan = SessionScan::default();
    let mut blocked = HashSet::new();
    if recover_history {
        crate::session_deletion::recover_tree(root, 0, &mut scan.warnings, &mut blocked);
        recover_interrupted_imports(root, &mut scan.warnings, &mut blocked);
    }
    let mut files = Vec::new();
    collect_jsonl_files_guarded(
        root,
        0,
        3,
        &mut files,
        &mut scan.warnings,
        &blocked,
        !recover_history,
    )?;
    let current_files = files
        .iter()
        .filter(|path| !blocked.contains(*path))
        .cloned()
        .collect::<HashSet<_>>();
    let thread_names = load_codex_thread_names();
    let names_stamp = thread_names.stamp();
    let mut project_keys = HashMap::new();
    let mut resolve_project_key = |cwd: &str| scan_project_key(&mut project_keys, cwd);
    for path in files {
        if blocked.contains(&path) {
            continue;
        }
        match parse_session_cached_with_project_key(
            &path,
            &thread_names.titles,
            names_stamp,
            &mut resolve_project_key,
        ) {
            Ok(Some(session)) => scan.sessions.push(session),
            result => {
                let message = match result {
                    Err(error) => error,
                    _ => "Не найден распознаваемый заголовок сессии".to_owned(),
                };
                scan.warnings.push(SessionScanWarning {
                    path: path.to_string_lossy().into_owned(),
                    message,
                });
                session_summary_cache()
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .remove(&path);
            }
        }
    }
    session_summary_cache()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .retain(|path, _| current_files.contains(path));

    scan.sessions
        .sort_by_key(|session| std::cmp::Reverse(session.updated_at));
    Ok(scan)
}

fn collect_jsonl_files(
    directory: &Path,
    depth: usize,
    max_depth: usize,
    files: &mut Vec<PathBuf>,
    warnings: &mut Vec<SessionScanWarning>,
) -> Result<(), String> {
    collect_jsonl_files_guarded(
        directory,
        depth,
        max_depth,
        files,
        warnings,
        &HashSet::new(),
        false,
    )
}

fn collect_jsonl_files_guarded(
    directory: &Path,
    depth: usize,
    max_depth: usize,
    files: &mut Vec<PathBuf>,
    warnings: &mut Vec<SessionScanWarning>,
    blocked: &HashSet<PathBuf>,
    refuse_pending_recovery: bool,
) -> Result<(), String> {
    let directory_entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) => {
            let message = format!("Не удалось прочитать каталог: {error}");
            if depth == 0 {
                return Err(format!("{}: {message}", directory.display()));
            }
            warnings.push(SessionScanWarning {
                path: directory.to_string_lossy().into_owned(),
                message,
            });
            return Ok(());
        }
    };
    let mut entries = Vec::new();
    for entry in directory_entries {
        match entry {
            Ok(entry) => {
                let file_type = entry.file_type();
                entries.push((entry, file_type));
            }
            Err(error) => warnings.push(SessionScanWarning {
                path: directory.to_string_lossy().into_owned(),
                message: format!("Не удалось прочитать элемент каталога: {error}"),
            }),
        }
    }
    // Reserve same-stem artifact directories even if the parent file's metadata is unavailable.
    // Task and subagent JSONLs must never leak into the discussion list on a partial scan.
    let artifact_directory_names = entries
        .iter()
        .filter_map(|(entry, file_type)| {
            let path = entry.path();
            if file_type.as_ref().is_ok_and(|kind| !kind.is_file())
                || !path
                    .extension()
                    .and_then(|extension| extension.to_str())
                    .is_some_and(|extension| extension.eq_ignore_ascii_case("jsonl"))
            {
                return None;
            }
            path.file_stem().map(|name| name.to_os_string())
        })
        .collect::<HashSet<_>>();

    for (entry, file_type) in entries {
        let path = entry.path();
        if refuse_pending_recovery
            && (crate::session_deletion::is_private_directory_name(&entry.file_name())
                || transaction_destination(&path).is_some())
        {
            return Err(
                "В истории есть незавершённая операция. Сначала обновите список сессий".to_owned(),
            );
        }
        if blocked.contains(&path) {
            continue;
        }
        if crate::session_deletion::is_private_directory_name(&entry.file_name())
            && file_type.as_ref().map_or(true, |kind| kind.is_dir())
        {
            continue;
        }
        let is_import_sidecar = entry
            .file_name()
            .to_str()
            .is_some_and(|name| name.starts_with('.') && name.contains(".artifacts-"));
        let is_artifact_directory = artifact_directory_names.contains(&entry.file_name());
        let is_auxiliary = path
            .file_stem()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with("__"))
            && path
                .extension()
                .and_then(|extension| extension.to_str())
                .is_some_and(|extension| extension.eq_ignore_ascii_case("jsonl"));
        if is_auxiliary
            || ((is_import_sidecar || is_artifact_directory)
                && file_type.as_ref().map_or(true, |kind| kind.is_dir()))
        {
            continue;
        }
        let file_type = match file_type {
            Ok(file_type) => file_type,
            Err(error) => {
                warnings.push(SessionScanWarning {
                    path: path.to_string_lossy().into_owned(),
                    message: format!("Не удалось прочитать тип элемента: {error}"),
                });
                continue;
            }
        };

        if file_type.is_dir() && depth < max_depth {
            collect_jsonl_files_guarded(
                &path,
                depth + 1,
                max_depth,
                files,
                warnings,
                blocked,
                refuse_pending_recovery,
            )?;
            continue;
        }

        if !file_type.is_file()
            || !path
                .extension()
                .and_then(|extension| extension.to_str())
                .is_some_and(|extension| extension.eq_ignore_ascii_case("jsonl"))
        {
            continue;
        }

        files.push(path);
    }

    Ok(())
}

pub(crate) fn parse_session(path: &Path) -> Result<Option<SessionSummary>, String> {
    let thread_names = load_codex_thread_names();
    let names_stamp = thread_names.stamp();
    parse_session_cached(path, &thread_names.titles, names_stamp)
}

fn restorable_session_model(
    models: &HashMap<String, String>,
    last_role: Option<&str>,
) -> Option<String> {
    let default_model = models.get("default");
    match last_role {
        None | Some("default" | "fallback") => default_model.cloned(),
        Some(role) => models.get(role).or(default_model).cloned(),
    }
}

#[cfg(test)]
fn parse_session_with_names(
    path: &Path,
    thread_names: &HashMap<String, String>,
) -> Result<Option<SessionSummary>, String> {
    Ok(read_session_summary(path, &mut path_key)?.map(|parsed| parsed.with_names(thread_names)))
}

fn read_session_summary(
    path: &Path,
    resolve_project_key: &mut impl FnMut(&str) -> String,
) -> Result<Option<ParsedSessionSummary>, String> {
    let regions = read_transcript_regions(
        path,
        SESSION_SUMMARY_REGION_BYTES,
        SESSION_SUMMARY_REGION_BYTES,
        true,
    )?;
    parse_session_regions_with_project_key(path, &regions, resolve_project_key)
}

// A selected ordinary Resume must authorize the current journal, not a
// discovery cache entry whose size and modification time may have been reused.
// Keep the existing bounded summary grammar, without a title-index overlay.
pub(crate) fn read_resume_project_key_from_file(
    path: &Path,
    file: &mut fs::File,
) -> Result<Option<String>, String> {
    let regions = read_transcript_regions_from_file(
        file,
        path,
        SESSION_SUMMARY_REGION_BYTES,
        SESSION_SUMMARY_REGION_BYTES,
        true,
    )?;
    Ok(parse_session_regions(path, &regions)?.map(|parsed| parsed.summary.project_key))
}

fn transcript_snapshot_end(regions: &TranscriptRegions) -> u64 {
    if let Some(last) = regions.tail.iter().rposition(|byte| *byte == b'\n') {
        return regions.tail_record_start.saturating_add(last as u64 + 1);
    }
    regions
        .prefix
        .iter()
        .rposition(|byte| *byte == b'\n')
        .map_or(0, |last| last as u64 + 1)
}

fn parse_session_regions(
    path: &Path,
    regions: &TranscriptRegions,
) -> Result<Option<ParsedSessionSummary>, String> {
    parse_session_regions_with_project_key(path, regions, &mut path_key)
}

fn parse_session_regions_with_project_key(
    path: &Path,
    regions: &TranscriptRegions,
    resolve_project_key: &mut impl FnMut(&str) -> String,
) -> Result<Option<ParsedSessionSummary>, String> {
    #[derive(serde::Deserialize)]
    struct RecordType<'a> {
        #[serde(rename = "type", borrow)]
        kind: Cow<'a, str>,
    }

    #[derive(serde::Deserialize)]
    struct CustomType<'a> {
        #[serde(rename = "customType", borrow)]
        kind: Cow<'a, str>,
    }

    // A retry can record its temporary effort in the normal thinking row. Keep the
    // raw archive values but do not use that row as a live resume acknowledgement.
    // Physical neighbors can be siblings after a journal branch. Only the recorded
    // parent is the previous entry on this choice's path. This set contains only
    // retry IDs in the already-bounded short archive; it does not read other files.
    let mut fallback_parents = HashSet::new();
    let mut historical_retry_effort = false;
    let mut schedule_capture_clean =
        regions.whole_file_stamp_stable && regions.prefix.ends_with(b"\n");
    let mut saved_schedule = None;
    let mut line_index = 0_usize;
    let mut id = None;
    let mut cwd = None;
    let mut title = None;
    let mut session_title = None;
    let mut fallback_title = None;
    let mut codex_parent_id = None;
    let mut parent_session_path = None;
    let mut created_at = None;
    let mut models = HashMap::new();
    let mut last_model_role = None;
    let mut thinking_level = None;
    let mut configured_thinking_level = None;
    let mut thinking_reset = false;
    let mut has_messages = false;

    // A selector before a hole is not a restore point. Keep the existing
    // archive I/O budget; only a selected resume can resolve the missing state.
    for (selector_region, line) in regions
        .prefix
        .split(|byte| *byte == b'\n')
        .map(|line| (!regions.truncated, line))
        .chain(
            regions
                .tail
                .split(|byte| *byte == b'\n')
                .map(|line| (true, line)),
        )
    {
        if line.is_empty() {
            continue;
        }
        let parse_prefix = line_index < 12;
        line_index += 1;
        // A compact OMP dialogue row no longer affects the summary once both
        // pieces of dialogue state are known. Check only the literal first
        // field; metadata and other JSON spellings still use the real parser.
        // Count the row above even here so the initial header region is stable.
        if has_messages
            && fallback_title.is_some()
            && (line.starts_with(br#"{"type":"message","#)
                || line.starts_with(br#"{"type":"custom_message","#))
        {
            continue;
        }
        let Ok(record) = serde_json::from_slice::<RecordType<'_>>(line) else {
            schedule_capture_clean = false;
            continue;
        };
        let kind = record.kind.as_ref();
        if schedule_capture_clean && kind == "custom" {
            match serde_json::from_slice::<CustomType<'_>>(line) {
                Ok(custom) if custom.kind == "scheduled_prompts" => {
                    // A complete snapshot replaces older evidence, even when invalid or empty.
                    saved_schedule = serde_json::from_slice::<Value>(line)
                        .ok()
                        .and_then(|value| saved_schedule_summary(&value));
                }
                Ok(_) => {}
                Err(_) => schedule_capture_clean = false,
            }
        }
        if !parse_prefix && matches!(kind, "session" | "title") {
            continue;
        }
        // Once dialogue presence and its fallback title are known, message bodies add no state.
        if !matches!(
            kind,
            "session" | "title" | "title_change" | "model_change" | "thinking_level_change"
        ) && (!matches!(kind, "message" | "custom_message")
            || (has_messages && fallback_title.is_some()))
        {
            continue;
        }

        let Ok(value) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        match kind {
            "title" | "title_change" => {
                let candidate = value
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                if candidate.as_ref().is_some_and(|t| !t.trim().is_empty()) {
                    title = candidate;
                }
            }
            "session" => {
                id = value.get("id").and_then(Value::as_str).map(str::to_owned);
                cwd = value.get("cwd").and_then(Value::as_str).map(str::to_owned);
                created_at = value
                    .get("timestamp")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                session_title = value
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                if let Some(parent) = value.get("parentSession").and_then(Value::as_str) {
                    if let Some(codex_id) = parent.strip_prefix("codex:") {
                        codex_parent_id = Some(codex_id.to_owned());
                    } else if !parent.trim().is_empty() {
                        parent_session_path = Some(parent.to_owned());
                    }
                }
            }
            "model_change" if selector_region => {
                if let Some(model) = value.get("model").and_then(Value::as_str) {
                    let role = value
                        .get("role")
                        .and_then(Value::as_str)
                        .unwrap_or("default");
                    let fallback = model_fallback_flag(&value);
                    if is_fallback_return(role, fallback) {
                        thinking_level = None;
                        configured_thinking_level = None;
                        thinking_reset = false;
                        // The restored level is a separate record. Until it arrives,
                        // legacy resume must not cycle from the configured default.
                        historical_retry_effort = true;
                    }
                    let role = selector_role(role, fallback);
                    if !regions.truncated && role == "fallback" {
                        if let Some(id) = value
                            .get("id")
                            .and_then(Value::as_str)
                            .filter(|id| !id.is_empty() && id.len() <= 128)
                        {
                            fallback_parents.insert(id.to_owned());
                        }
                    }
                    if role != "fallback" {
                        models.insert(role.to_owned(), model.to_owned());
                    }
                    last_model_role = Some(role.to_owned());
                }
            }
            "thinking_level_change" if selector_region => {
                let effective = value
                    .get("thinkingLevel")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                let configured = value
                    .get("configured")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .or_else(|| effective.clone());
                let reset = explicit_thinking_reset(&value);
                if effective.is_some() || configured.is_some() || reset {
                    historical_retry_effort = value
                        .get("parentId")
                        .and_then(Value::as_str)
                        .is_some_and(|parent| fallback_parents.contains(parent));
                    thinking_reset = reset;
                    configured_thinking_level = configured;
                    thinking_level = effective;
                }
            }
            "message" | "custom_message" => {
                let message = value.get("message").unwrap_or(&value);
                let role = message.get("role").and_then(Value::as_str);
                if role == Some("user") || role == Some("assistant") {
                    has_messages = true;
                }
                if fallback_title.is_none() {
                    fallback_title = session_title_fallback_from_message(message);
                }
            }
            _ => {}
        }
    }
    if regions.truncated && !has_messages {
        // A multi-megabyte session is never hidden merely because all dialogue fell in the
        // skipped middle region. The sidebar may over-report a service-only file, but not lose it.
        has_messages = true;
    }
    let model = restorable_session_model(&models, last_model_role.as_deref());

    let (Some(id), Some(cwd)) = (id, cwd) else {
        return Ok(None);
    };
    let updated_at = modified_millis(path);
    let local_title = title
        .or(session_title)
        .filter(|value| !value.trim().is_empty())
        .filter(|value| !is_synthetic_codex_text(value));
    let codex_parent_id = codex_parent_id.filter(|_| local_title.is_none());

    let mut summary = SessionSummary {
        id,
        title: local_title
            .or(fallback_title)
            .unwrap_or_else(|| "Новая сессия".to_owned()),
        pinned_title: None,
        project_key: resolve_project_key(&cwd),
        cwd,
        file_path: path.to_string_lossy().into_owned(),
        file_size_bytes: None,
        parent_session_path,
        created_at: created_at.unwrap_or_default(),
        updated_at,
        model,
        thinking_level,
        configured_thinking_level,
        thinking_reset,
        runtime_snapshot_end: Some(transcript_snapshot_end(regions)),
        selection_truncated: regions.truncated,
        historical_retry_effort,
        source: "omp".to_owned(),
        has_messages,
        primary_provider_pinned: false,
        saved_schedule: None,
    };
    if schedule_capture_clean
        && saved_schedule.is_some()
        && schedule_capture_matches_session(&regions.prefix, &summary)
        // The metadata fast path skips compact dialogue rows. Validate the
        // complete capture separately only when a schedule would be exposed.
        && regions.prefix.split(|byte| *byte == b'\n').all(|line| {
            line.iter().all(u8::is_ascii_whitespace)
                || serde_json::from_slice::<Value>(line).is_ok()
        })
    {
        summary.saved_schedule = saved_schedule;
    }
    Ok(Some(ParsedSessionSummary {
        summary,
        codex_parent_id,
    }))
}

fn read_codex_discovery_prefix(path: &Path) -> Result<String, String> {
    let file = fs::File::open(path)
        .map_err(|error| format!("Не удалось открыть {}: {error}", path.display()))?;
    let mut reader = std::io::BufReader::new(file).take(CODEX_DISCOVERY_MAX_BYTES as u64);
    let mut bytes = Vec::with_capacity(CODEX_DISCOVERY_MAX_BYTES.min(16 * 1024));
    let mut line = Vec::with_capacity(1024);
    for _ in 0..CODEX_DISCOVERY_MAX_LINES {
        line.clear();
        let read = std::io::BufRead::read_until(&mut reader, b'\n', &mut line)
            .map_err(|error| format!("Не удалось прочитать {}: {error}", path.display()))?;
        if read == 0 {
            break;
        }
        bytes.extend_from_slice(&line);
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn parse_codex_session(path: &Path) -> Result<Option<CodexSessionSummary>, String> {
    let thread_names = load_codex_thread_names();
    parse_codex_session_with_names(path, &thread_names.titles)
}

fn parse_codex_session_with_names(
    path: &Path,
    thread_names: &HashMap<String, String>,
) -> Result<Option<CodexSessionSummary>, String> {
    let text = read_codex_discovery_prefix(path)?;
    if !looks_like_codex_session(&text) {
        return Ok(None);
    }

    let mut id = None;
    let mut cwd = None;
    let mut created_at = None;
    let mut model = None;
    let mut model_provider = None;
    let mut title = None;
    let mut preview = String::new();

    for line in text.lines().take(CODEX_DISCOVERY_MAX_LINES) {
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        match value.get("type").and_then(Value::as_str) {
            Some("session_meta") => {
                let payload = value.get("payload").cloned().unwrap_or(Value::Null);
                id = payload
                    .get("session_id")
                    .or_else(|| payload.get("id"))
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .or(id);
                cwd = payload
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .or(cwd);
                created_at = value
                    .get("timestamp")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .or(created_at);
                model_provider = payload
                    .get("model_provider")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .or(model_provider);
            }
            Some("turn_context") => {
                let payload = value.get("payload").cloned().unwrap_or(Value::Null);
                cwd = payload
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .or(cwd);
                if let Some(m) = payload.get("model").and_then(Value::as_str) {
                    let provider = model_provider.as_deref().unwrap_or_default();
                    model = Some(if provider.is_empty() || m.contains('/') {
                        m.to_owned()
                    } else {
                        format!("{provider}/{m}")
                    });
                }
            }
            Some("event_msg") => {
                let payload = value.get("payload").cloned().unwrap_or(Value::Null);
                if payload.get("type").and_then(Value::as_str) == Some("user_message") {
                    if let Some(message) = payload.get("message").and_then(Value::as_str) {
                        if !is_synthetic_codex_text(message) {
                            if title.is_none() {
                                title = Some(truncate_title(message));
                            }
                            if preview.is_empty() {
                                preview = truncate_preview(message);
                            }
                        }
                    }
                }
            }
            Some("response_item") => {
                let payload = value.get("payload").cloned().unwrap_or(Value::Null);
                if payload.get("role").and_then(Value::as_str) == Some("user") {
                    let content = extract_text_content(payload.get("content"));
                    if !content.trim().is_empty() && !is_synthetic_codex_text(&content) {
                        if title.is_none() {
                            title = Some(truncate_title(&content));
                        }
                        if preview.is_empty() {
                            preview = truncate_preview(&content);
                        }
                    }
                }
            }
            _ => {}
        }
    }

    let id = id.unwrap_or_else(|| {
        path.file_stem()
            .and_then(|name| name.to_str())
            .unwrap_or("codex-session")
            .to_owned()
    });
    let cwd = cwd.unwrap_or_else(|| "?".to_owned());
    let indexed_title = thread_names.get(&id).cloned();
    Ok(Some(CodexSessionSummary {
        id,
        title: indexed_title
            .or(title)
            .unwrap_or_else(|| "Codex session".to_owned()),
        cwd,
        file_path: path.to_string_lossy().into_owned(),
        created_at: created_at.unwrap_or_default(),
        updated_at: modified_millis(path),
        model: model.or(model_provider),
        preview,
    }))
}

fn is_synthetic_codex_text(value: &str) -> bool {
    let normalized = value.trim_start().to_ascii_lowercase();
    [
        "# agents.md",
        "agents.md instructions",
        "<instructions>",
        "<permissions instructions>",
        "<collaboration_mode>",
        "<multi_agent_mode>",
        "<system-reminder>",
        "<environment_context>",
        "<developer>",
    ]
    .iter()
    .any(|prefix| normalized.starts_with(prefix))
}

fn truncate_preview(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(160)
        .collect()
}
fn looks_like_codex_session(text: &str) -> bool {
    let bytes = text.as_bytes();
    let prefix = &bytes[..bytes.len().min(CODEX_DISCOVERY_MAX_BYTES)];
    prefix
        .split(|byte| *byte == b'\n')
        .take(CODEX_DISCOVERY_MAX_LINES)
        .filter_map(|line| serde_json::from_slice::<Value>(line).ok())
        .any(|value| {
            matches!(
                value.get("type").and_then(Value::as_str),
                Some("session_meta" | "turn_context")
            ) || value
                .get("originator")
                .and_then(Value::as_str)
                .is_some_and(|originator| originator.starts_with("codex"))
        })
}

fn extract_text_content(content: Option<&Value>) -> String {
    let Some(content) = content else {
        return String::new();
    };
    if let Some(text) = content.as_str() {
        return text.to_owned();
    }
    let Some(items) = content.as_array() else {
        return String::new();
    };
    items
        .iter()
        .filter(|item| item.get("type").and_then(Value::as_str) != Some("audio"))
        .filter_map(|item| {
            item.get("text")
                .and_then(Value::as_str)
                .or_else(|| item.get("input_text").and_then(Value::as_str))
                .or_else(|| item.get("output_text").and_then(Value::as_str))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn compact_session_title(value: &str) -> Option<String> {
    if is_synthetic_codex_text(value) {
        return None;
    }

    let mut title = String::with_capacity(value.len().min(SESSION_TITLE_MAX_CHARS * 4));
    let mut title_chars = 0_usize;
    for word in value.split_whitespace() {
        if title_chars >= SESSION_TITLE_MAX_CHARS {
            break;
        }
        let separator_chars = usize::from(!title.is_empty());
        let available = SESSION_TITLE_MAX_CHARS
            .saturating_sub(title_chars)
            .saturating_sub(separator_chars);
        if available == 0 {
            break;
        }
        let mut word_chars = word.chars().filter(|character| !character.is_control());
        let Some(first) = word_chars.next() else {
            continue;
        };
        if separator_chars > 0 {
            title.push(' ');
            title_chars += 1;
        }
        title.push(first);
        title_chars += 1;
        for character in word_chars.take(available.saturating_sub(1)) {
            title.push(character);
            title_chars += 1;
        }
    }

    (!title.is_empty()).then_some(title)
}

fn session_title_fallback_from_message(message: &Value) -> Option<String> {
    if message.get("role").and_then(Value::as_str) != Some("user") {
        return None;
    }
    compact_session_title(&extract_text_content(message.get("content")))
}

pub(crate) fn session_title_fallback_from_line(line: &[u8]) -> Option<String> {
    let value = serde_json::from_slice::<Value>(line).ok()?;
    if !matches!(
        value.get("type").and_then(Value::as_str),
        Some("message" | "custom_message")
    ) {
        return None;
    }
    session_title_fallback_from_message(value.get("message").unwrap_or(&value))
}

pub(crate) fn workspace_lexical_path_key(path: &Path) -> String {
    lexical_path_key(&normalize_windows_verbatim_path(path.to_path_buf()).to_string_lossy())
}

pub(crate) fn reconnect_path_has_legacy_collision(path: &str) -> bool {
    cfg!(unix) && path.contains('\\')
}

pub(crate) fn workspace_directory_missing(path: &Path) -> bool {
    path.is_absolute()
        && std::fs::symlink_metadata(path)
            .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
}

fn build_workspaces(sessions: &[SessionSummary], settings: &AppSettings) -> Vec<WorkspaceSummary> {
    let mut recent_rank = HashMap::<String, usize>::new();
    for (index, path) in settings.recent_workspaces.iter().enumerate() {
        recent_rank.entry(path_key(path)).or_insert(index);
    }
    let hidden = settings
        .hidden_workspaces
        .iter()
        .map(|path| path_key(path))
        .collect::<HashSet<_>>();
    let favorites = settings
        .favorite_workspaces
        .iter()
        .take(crate::MAX_FAVORITE_WORKSPACES)
        .map(|path| (path_key(path), path))
        .collect::<HashMap<_, _>>();
    let mut workspaces = HashMap::<String, WorkspaceSummary>::new();

    for path in &settings.recent_workspaces {
        let key = path_key(path);
        if hidden.contains(&key) {
            continue;
        }
        workspaces
            .entry(key.clone())
            .or_insert_with(|| WorkspaceSummary {
                name: settings
                    .workspace_names
                    .get(&key)
                    .cloned()
                    .unwrap_or_else(|| workspace_name(path)),
                favorite: favorites.contains_key(&key),
                favorite_unavailable: false,
                key,
                path: path.clone(),
                session_count: 0,
                last_active: 0,
                pinned: true,
                directory_missing: !reconnect_path_has_legacy_collision(path)
                    && workspace_directory_missing(Path::new(path)),
            });
    }

    for session in sessions {
        let key = session.project_key.clone();
        if hidden.contains(&key) {
            continue;
        }
        let workspace = workspaces
            .entry(key.clone())
            .or_insert_with(|| WorkspaceSummary {
                name: settings
                    .workspace_names
                    .get(&key)
                    .cloned()
                    .unwrap_or_else(|| workspace_name(&session.cwd)),
                key,
                path: session.cwd.clone(),
                session_count: 0,
                last_active: 0,
                pinned: false,
                favorite: favorites.contains_key(&session.project_key),
                favorite_unavailable: false,
                directory_missing: false,
            });
        workspace.session_count += 1;
        workspace.last_active = workspace.last_active.max(session.updated_at);
        workspace.pinned |= recent_rank.contains_key(&session.project_key);
    }

    // Keep unavailable favorite-only folders visible so they can still be unstarred.
    // Do not revive an explicitly hidden project.
    for (key, path) in favorites {
        if workspaces.contains_key(&key) || hidden.contains(&key) {
            continue;
        }
        workspaces.insert(
            key.clone(),
            WorkspaceSummary {
                name: settings
                    .workspace_names
                    .get(&key)
                    .cloned()
                    .unwrap_or_else(|| workspace_name(path)),
                key,
                path: path.clone(),
                session_count: 0,
                last_active: 0,
                pinned: false,
                favorite: true,
                favorite_unavailable: !Path::new(path).is_dir(),
                directory_missing: false,
            },
        );
    }

    let mut result: Vec<_> = workspaces.into_values().collect();
    result.sort_by(|left, right| {
        let left_rank = recent_rank.get(&left.key).copied();
        let right_rank = recent_rank.get(&right.key).copied();
        match (left_rank, right_rank) {
            (Some(left), Some(right)) => left.cmp(&right),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => right
                .last_active
                .cmp(&left.last_active)
                .then_with(|| left.key.cmp(&right.key)),
        }
    });
    result
}

pub(crate) fn workspace_name(path: &str) -> String {
    path.trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .find(|part| !part.is_empty())
        .unwrap_or(path)
        .to_owned()
}

fn clean_title(title: &str) -> Result<String, String> {
    let cleaned = title
        .chars()
        .filter(|ch| !ch.is_control())
        .collect::<String>()
        .trim()
        .to_owned();
    if cleaned.is_empty() {
        return Err("Название сессии не может быть пустым".to_owned());
    }
    Ok(cleaned)
}

pub(crate) fn normalize_pinned_title(title: &str) -> Result<String, String> {
    Ok(truncate_title(&clean_title(title)?))
}

fn truncate_title(value: &str) -> String {
    let one_line = value.lines().next().unwrap_or(value).trim();
    one_line.chars().take(SESSION_TITLE_MAX_CHARS).collect()
}

fn strip_generated_handoff_suffix(title: &str) -> &str {
    let title = title.trim();
    for marker in [" · handoff", " · archive", " · 归档", " · архив"] {
        let Some((base, suffix)) = title.rsplit_once(marker) else {
            continue;
        };
        let numbered = suffix.strip_prefix(' ').is_some_and(|number| {
            !number.is_empty() && number.chars().all(|ch| ch.is_ascii_digit())
        });
        if suffix.is_empty() || numbered {
            return base.trim_end();
        }
    }
    title
}

fn title_with_suffix(base: &str, suffix: &str) -> String {
    let max_base_chars = SESSION_TITLE_MAX_CHARS.saturating_sub(suffix.chars().count());
    let base = base
        .chars()
        .take(max_base_chars.max(1))
        .collect::<String>()
        .trim_end()
        .to_owned();
    format!("{base}{suffix}")
}

fn handoff_session_titles<'a>(
    current_title: &str,
    title_pins: impl Iterator<Item = &'a String>,
    archive_label: &str,
) -> Result<(String, String), String> {
    let active_title = normalize_pinned_title(strip_generated_handoff_suffix(current_title))?;
    let archive_label = clean_title(archive_label)?;
    let occupied = title_pins
        .map(|title| title.trim().to_lowercase())
        .collect::<HashSet<_>>();

    for index in 1_u64.. {
        let suffix = if index == 1 {
            format!(" · {archive_label}")
        } else {
            format!(" · {archive_label} {index}")
        };
        let archive_title = title_with_suffix(&active_title, &suffix);
        if !occupied.contains(&archive_title.to_lowercase()) {
            return Ok((active_title, archive_title));
        }
    }
    unreachable!("archive title suffix space is unbounded")
}

pub(crate) fn apply_handoff_title_pins(
    previous: crate::tab_title_pins::Key<'_>,
    active: crate::tab_title_pins::Key<'_>,
    current_title: &str,
    settings: &mut AppSettings,
    archive_label: &str,
    root: &Path,
) -> Result<(String, String), String> {
    let (active_title, archive_title) = handoff_session_titles(
        current_title,
        settings
            .session_title_pins
            .values()
            .chain(settings.session_tab_title_pins.titles()),
        archive_label,
    )?;
    if settings.session_tab_title_pins.get(previous).is_some()
        || settings.session_tab_title_pins.get(active).is_some()
    {
        // Never leak a scoped title into a legacy path-wide handoff assignment.
        if !confirm_title_key(previous, root) || !confirm_title_key(active, root) {
            return Err("Не удалось подтвердить историю handoff-сессии".into());
        }
        let mut next = settings.session_tab_title_pins.clone();
        next.set(previous, Some(archive_title.clone()), false)?;
        next.set(active, Some(active_title.clone()), false)?;
        settings.session_tab_title_pins = next;
    } else {
        let pins = &mut settings.session_title_pins;
        remove_session_title_pin(previous.0, pins);
        remove_session_title_pin(active.0, pins);
        pins.insert(path_key(previous.0), archive_title.clone());
        pins.insert(path_key(active.0), active_title.clone());
    }
    Ok((active_title, archive_title))
}

pub(crate) fn serialize_title_slot(
    title: &str,
    source: Option<&str>,
    updated_at: &str,
) -> Result<String, String> {
    let mut low = 0usize;
    let chars = title.chars().collect::<Vec<_>>();
    let mut high = chars.len();
    let mut best = String::new();
    while low <= high {
        let mid = (low + high) / 2;
        let candidate: String = chars.iter().take(mid).collect();
        let line = title_slot_line(&candidate, source, updated_at, "");
        if line.len() <= TITLE_SLOT_BYTES {
            best = candidate;
            low = mid + 1;
        } else if mid == 0 {
            break;
        } else {
            high = mid - 1;
        }
    }
    let unpadded = title_slot_line(&best, source, updated_at, "");
    if unpadded.len() > TITLE_SLOT_BYTES {
        return Err("Название слишком длинное для title slot".to_owned());
    }
    let pad = " ".repeat(TITLE_SLOT_BYTES - unpadded.len());
    let line = title_slot_line(&best, source, updated_at, &pad);
    if line.len() != TITLE_SLOT_BYTES {
        return Err("Не удалось сериализовать title slot".to_owned());
    }
    Ok(line)
}

fn title_slot_line(title: &str, source: Option<&str>, updated_at: &str, pad: &str) -> String {
    let mut slot = serde_json::json!({
        "type": "title",
        "v": 1,
        "title": title,
        "updatedAt": updated_at,
        "pad": pad,
    });
    if let Some(source) = source {
        slot["source"] = Value::String(source.to_owned());
    }
    format!("{}\n", serde_json::to_string(&slot).unwrap_or_default())
}

fn modified_millis(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or_default()
}

fn codex_message_timestamp(timestamp: &str) -> u64 {
    OffsetDateTime::parse(timestamp, &Rfc3339)
        .ok()
        .and_then(|parsed| u64::try_from(parsed.unix_timestamp_nanos() / 1_000_000).ok())
        .or_else(|| {
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .ok()
                .map(|duration| duration.as_millis() as u64)
        })
        .unwrap_or_default()
}

fn now_iso() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .unwrap_or_else(|_| {
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.as_secs().to_string())
                .unwrap_or_default()
        })
}

// Share the immutable title map between readers. Only callers that need the
// summary-cache stamp pay to sort and hash it, at most once per snapshot.
#[derive(Default)]
struct CodexThreadNamesSnapshot {
    titles: HashMap<String, String>,
    stamp: OnceLock<u64>,
    #[cfg(test)]
    stamp_computations: std::sync::atomic::AtomicUsize,
}

impl CodexThreadNamesSnapshot {
    fn new(titles: HashMap<String, String>) -> Self {
        Self {
            titles,
            ..Self::default()
        }
    }

    fn stamp(&self) -> u64 {
        *self.stamp.get_or_init(|| {
            #[cfg(test)]
            self.stamp_computations
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            thread_names_stamp(&self.titles)
        })
    }
}

struct CachedCodexIndex {
    path: PathBuf,
    modified: SystemTime,
    len: u64,
    snapshot: Arc<CodexThreadNamesSnapshot>,
}

static CODEX_INDEX_CACHE: LazyLock<Mutex<Option<CachedCodexIndex>>> =
    LazyLock::new(|| Mutex::new(None));

#[cfg(test)]
thread_local! {
    static TEST_TRANSCRIPT_REGION_READS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    static TEST_SCAN_PROJECT_KEY_RESOLUTIONS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    // A per-test-thread seam avoids consulting the real user profile or sharing
    // a process-wide environment override with concurrently running tests.
    static TEST_CODEX_THREAD_NAMES: std::cell::RefCell<Option<HashMap<String, String>>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(crate) struct IsolatedCodexThreadNames(Option<HashMap<String, String>>);

#[cfg(test)]
impl IsolatedCodexThreadNames {
    pub(crate) fn new() -> Self {
        Self(TEST_CODEX_THREAD_NAMES.with(|names| names.replace(Some(HashMap::new()))))
    }
}

#[cfg(test)]
impl Drop for IsolatedCodexThreadNames {
    fn drop(&mut self) {
        TEST_CODEX_THREAD_NAMES.with(|names| {
            names.replace(self.0.take());
        });
    }
}

#[cfg(all(test, unix))]
pub(crate) fn lock_session_cache_for_test() -> std::sync::MutexGuard<'static, ()> {
    IMPORT_TRANSACTION_LOCK
        .lock()
        .unwrap_or_else(|p| p.into_inner())
}

fn load_codex_thread_names() -> Arc<CodexThreadNamesSnapshot> {
    #[cfg(test)]
    if let Some(names) = TEST_CODEX_THREAD_NAMES.with(|names| names.borrow().clone()) {
        return Arc::new(CodexThreadNamesSnapshot::new(names));
    }
    let Ok(root) = codex_sessions_root() else {
        // An invalid explicit home must not read titles from a different profile.
        return Arc::default();
    };
    load_codex_thread_names_from_root(&root)
}

fn load_codex_thread_names_from_root(root: &Path) -> Arc<CodexThreadNamesSnapshot> {
    let Some(index_path) = root
        .parent()
        .map(|directory| directory.join("session_index.jsonl"))
    else {
        return Arc::default();
    };
    load_codex_thread_names_from_path(&index_path)
}

fn load_codex_thread_names_from_path(index_path: &Path) -> Arc<CodexThreadNamesSnapshot> {
    load_codex_thread_names_cached(index_path, &CODEX_INDEX_CACHE)
}

fn load_codex_thread_names_cached(
    index_path: &Path,
    cache: &Mutex<Option<CachedCodexIndex>>,
) -> Arc<CodexThreadNamesSnapshot> {
    let Ok(metadata) = fs::metadata(index_path) else {
        let mut cache = cache.lock().unwrap_or_else(|p| p.into_inner());
        *cache = None;
        return Arc::default();
    };
    let modified = metadata.modified().unwrap_or(UNIX_EPOCH);
    let len = metadata.len();

    {
        let cache = cache.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(cached) = cache.as_ref() {
            if cached.path == index_path && cached.modified == modified && cached.len == len {
                return Arc::clone(&cached.snapshot);
            }
        }
    }

    let Ok(text) = fs::read_to_string(index_path) else {
        return Arc::default();
    };

    let names: HashMap<String, String> = text
        .lines()
        .filter_map(|line| {
            let value = serde_json::from_str::<Value>(line).ok()?;
            let id = value.get("id").and_then(Value::as_str)?.trim();
            let thread_name = value.get("thread_name").and_then(Value::as_str)?.trim();
            if id.is_empty() || thread_name.is_empty() {
                return None;
            }
            Some((id.to_owned(), thread_name.to_owned()))
        })
        .collect();

    let snapshot = Arc::new(CodexThreadNamesSnapshot::new(names));
    let mut cache = cache.lock().unwrap_or_else(|p| p.into_inner());
    *cache = Some(CachedCodexIndex {
        path: index_path.to_path_buf(),
        modified,
        len,
        snapshot: Arc::clone(&snapshot),
    });
    snapshot
}

fn codex_sessions_root() -> Result<PathBuf, String> {
    let codex_home = env::var_os("CODEX_HOME");
    let home = env::var_os("USERPROFILE").or_else(|| env::var_os("HOME"));
    codex_sessions_root_from(codex_home.as_deref(), home.as_deref().map(Path::new))
}

fn codex_sessions_root_from(
    codex_home: Option<&std::ffi::OsStr>,
    home: Option<&Path>,
) -> Result<PathBuf, String> {
    if let Some(configured) = codex_home.filter(|value| !value.is_empty()) {
        // Match Codex: explicit homes must exist, relative paths use the process cwd,
        // and whitespace is part of the path. Never fall back to a different profile.
        let root = Path::new(configured)
            .canonicalize()
            .map_err(|error| format!("Не удалось открыть каталог CODEX_HOME: {error}"))?;
        if !root.is_dir() {
            return Err("CODEX_HOME должен указывать на каталог".to_owned());
        }
        return Ok(root.join("sessions"));
    }
    Ok(home
        .unwrap_or_else(|| Path::new(""))
        .join(".codex")
        .join("sessions"))
}

trait IfEmpty {
    fn if_empty(self, fallback: &str) -> String;
}

impl IfEmpty for String {
    fn if_empty(self, fallback: &str) -> String {
        if self.trim().is_empty() {
            fallback.to_owned()
        } else {
            self
        }
    }
}

#[cfg(test)]
mod tests {
    use super::IsolatedCodexThreadNames;
    use super::{
        apply_handoff_title_pins, apply_session_primary_provider_pin, apply_session_title_pin,
        atomic_write_file, atomic_write_file_with, atomic_write_private_file, build_workspaces,
        collect_jsonl_files, commit_import_with, deduplicate_codex_sessions, delete_session,
        encode_relative_session_dir_name, encode_session_dir_name, handoff_session_titles,
        import_destination, import_session, import_sessions, parse_codex_session_with_names,
        parse_session, parse_session_with_names, path_key, read_codex_discovery_prefix,
        read_import_bytes, read_session_answers, read_session_transcript,
        read_session_transcript_with_limits, recover_imports_in_directory, replace_file_atomically,
        restorable_session_model, scan_sessions, serialize_title_slot,
        stage_import_artifacts_with_limits, transfer_session_primary_provider_pin,
        validated_external_import_source, AppSettings, ArtifactLimits, CodexSessionSummary,
        ImportItemStatus, ImportMode, ImportPhase, ImportSessionRequest, ImportTransaction,
        SessionLease, SessionLeasePurpose, SessionSummary, TranscriptEntryCategory,
        CODEX_DISCOVERY_MAX_BYTES, CODEX_DISCOVERY_MAX_LINES, IMPORT_TRANSACTION_LOCK,
        MAX_IMPORT_BYTES,
    };
    use std::{
        collections::{BTreeMap, BTreeSet, HashMap, HashSet},
        fs, io,
        io::{Seek, SeekFrom, Write},
        path::Path,
        thread,
        time::{Duration, Instant, SystemTime, UNIX_EPOCH},
    };

    #[test]
    fn tab_title_pin_verifies_unique_catalog_entry_and_uncached_current_header() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("a.jsonl");
        let body = |id: &str, timestamp: &str| {
            format!(
                "{}\n",
                serde_json::json!({"type":"session","id":id,"cwd":root.path(),"timestamp":timestamp})
            )
        };
        let original = body("fixture", "2026-07-22T00:00:00Z");
        fs::write(&path, &original).unwrap();
        let row = parse_session_with_names(&path, &HashMap::new())
            .unwrap()
            .unwrap();
        let expected = super::SessionTranscriptIdentity {
            id: row.id.clone(),
            cwd: row.cwd.clone(),
            created_at: row.created_at.clone(),
        };
        let target = super::validated_session_file(&row.file_path, root.path()).unwrap();
        let verify = |rows: &[SessionSummary]| {
            super::verify_tab_title_target(&row.file_path, &target, root.path(), &expected, rows)
                .map(|_| ())
        };
        let one = std::slice::from_ref(&row);
        assert!(verify(one).is_ok());
        assert!(verify(&[]).is_err());
        assert!(verify(&[row.clone(), row.clone()]).is_err());
        let mut b = row.clone();
        b.file_path = root.path().join("b.jsonl").to_string_lossy().into_owned();
        assert!(verify(&[b.clone(), row.clone()]).is_ok());
        assert!(verify(&[row.clone(), b.clone()]).is_ok());
        assert!(verify(&[b]).is_err());
        for changed in [
            body("changed", &expected.created_at),
            body("fixture", "2026-07-23T00:00:00Z"),
        ] {
            fs::write(&path, changed).unwrap();
            assert!(verify(one).is_err());
        }
        fs::write(&path, format!("{original}not a transcript row\n")).unwrap();
        assert!(verify(one).is_ok());
        fs::remove_file(&path).unwrap();
        assert!(verify(one).is_err());
    }

    struct ProjectDialogueFixture(std::path::PathBuf);

    impl ProjectDialogueFixture {
        fn new() -> Self {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "omp-project-dialogue-{}-{stamp}",
                std::process::id()
            ));
            fs::create_dir_all(path.join("sessions")).unwrap();
            fs::create_dir_all(path.join("project")).unwrap();
            Self(path)
        }

        fn write_session(&self, name: &str, cwd: &Path, records: &[serde_json::Value]) -> String {
            let path = self.0.join(name);
            let mut file = fs::File::create(&path).unwrap();
            writeln!(
                file,
                "{}",
                serde_json::json!({"type": "session", "id": "fixture", "cwd": cwd})
            )
            .unwrap();
            for record in records {
                writeln!(file, "{record}").unwrap();
            }
            path.to_string_lossy().into_owned()
        }

        fn workspace(&self) -> String {
            self.0.join("project").to_string_lossy().into_owned()
        }
    }

    impl Drop for ProjectDialogueFixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn project_dialogue_candidate(path: String) -> super::ProjectDialogueCandidate {
        super::ProjectDialogueCandidate {
            path,
            session_id: "fixture".to_owned(),
        }
    }

    #[test]
    fn project_dialogue_prefers_latest_dialogue_ignoring_tools_and_other_projects() {
        let fixture = ProjectDialogueFixture::new();
        let project = fixture.0.join("project");
        let visible = fixture.write_session("sessions/visible.jsonl", &project, &[
            serde_json::json!({"type":"message","message":{"role":"user","content":"старый протокол"}}),
            serde_json::json!({"type":"message","message":{"role":"assistant","content":[
                {"type":"text","text":"Новый ПРОТОКОЛ"},
                {"type":"thinking","thinking":"fixture-shadow-diagnostic"}
            ]}}),
            serde_json::json!({"type":"message","message":{"role":"toolResult","content":"протокол скрытого инструмента"}}),
        ]);
        let other = fixture.write_session("sessions/other.jsonl", &fixture.0.join("other"), &[
            serde_json::json!({"type":"message","message":{"role":"user","content":"протокол другого проекта"}}),
        ]);
        let outside = fixture.write_session("outside.jsonl", &project, &[
            serde_json::json!({"type":"message","message":{"role":"user","content":"протокол внешней сессии"}}),
        ]);
        let result = super::search_project_dialogue_in_files(
            &fixture.workspace(),
            &[other, visible.clone(), visible.clone(), outside].map(project_dialogue_candidate),
            "Протокол",
            &fixture.0.join("sessions"),
        )
        .unwrap();
        assert_eq!(
            (
                result.scanned_sessions,
                result.partial_sessions,
                result.skipped_sessions
            ),
            (1, 0, 2)
        );
        assert_eq!(result.hits.len(), 1);
        assert_eq!(result.hits[0].path, visible);
        assert_eq!(result.hits[0].role, "assistant");
        assert_eq!(result.hits[0].excerpt, "Новый ПРОТОКОЛ");
    }

    #[test]
    fn project_dialogue_reopens_the_reported_record_not_the_earlier_repeat() {
        let fixture = ProjectDialogueFixture::new();
        let path = fixture.write_session("sessions/repeat.jsonl", &fixture.0.join("project"), &[
            serde_json::json!({"type":"message","id":"repeat","message":{"role":"user","content":"needle early"}}),
            serde_json::json!({"type":"message","id":"repeat","message":{"role":"assistant","content":"needle later"}}),
        ]);
        // A valid final JSON record without LF, following CRLF records.
        let bytes = fs::read_to_string(&path).unwrap();
        fs::write(&path, bytes.trim_end_matches('\n').replace('\n', "\r\n")).unwrap();
        let root = fixture.0.join("sessions");
        let result = super::search_project_dialogue_in_files(
            &fixture.workspace(),
            &[project_dialogue_candidate(path.clone())],
            "needle",
            &root,
        )
        .unwrap();
        let hit = &result.hits[0];
        assert_eq!(hit.excerpt, "needle later");
        let hit_transcript =
            super::read_session_transcript_at_match(&path, &root, &hit.anchor).unwrap();
        assert_eq!(hit_transcript.matched_entry_index, Some(1));
        assert_eq!(
            hit_transcript.entries[1].dialogue_text.as_deref(),
            Some("needle later")
        );
        assert!(read_session_transcript(&path, &root)
            .unwrap()
            .matched_entry_index
            .is_none());
        // Keep the session header, row ID and byte length unchanged. A row
        // digest mismatch must never fall back to the other matching message.
        let original = fs::read_to_string(&path).unwrap();
        fs::write(&path, original.replace("needle later", "needle newer")).unwrap();
        assert_eq!(
            super::read_session_transcript_at_match(&path, &root, &hit.anchor)
                .unwrap()
                .matched_entry_index,
            None,
        );
    }

    #[test]
    fn project_dialogue_anchor_survives_a_different_retained_window_and_append() {
        let fixture = ProjectDialogueFixture::new();
        let wide =
            "x".repeat(super::PROJECT_DIALOGUE_PREFIX_BYTES + super::PROJECT_DIALOGUE_TAIL_BYTES);
        let path = fixture.write_session("sessions/window.jsonl", &fixture.0.join("project"), &[
            serde_json::json!({"type":"message","message":{"role":"user","content":"needle early"}}),
            serde_json::json!({"type":"message","message":{"role":"assistant","content":wide}}),
            serde_json::json!({"type":"message","message":{"role":"assistant","content":"needle retained row"}}),
        ]);
        let root = fixture.0.join("sessions");
        let result = super::search_project_dialogue_in_files(
            &fixture.workspace(),
            &[project_dialogue_candidate(path.clone())],
            "needle",
            &root,
        )
        .unwrap();
        assert_eq!(result.partial_sessions, 1);
        let hit = &result.hits[0];
        assert_eq!(hit.excerpt, "needle retained row");
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(file, "{}", serde_json::json!({"type":"message","message":{"role":"user","content":"needle after search"}})).unwrap();
        let transcript =
            super::read_session_transcript_at_match(&path, &root, &hit.anchor).unwrap();
        assert!(!transcript.truncated);
        let selected = transcript.matched_entry_index.unwrap();
        assert_eq!(selected, 2);
        assert_eq!(
            transcript.entries[selected].dialogue_text.as_deref(),
            Some("needle retained row")
        );
        // Change the transcript budget so the record now falls in the omitted gap.
        let before = fs::read(&path).unwrap();
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(file, "{}", serde_json::json!({"type":"message","message":{"role":"user","content":"z".repeat(1024)}})).unwrap();
        let truncated = super::read_session_transcript_with_filter(
            &path,
            &root,
            512,
            300,
            super::TranscriptEntryFilter::All,
            Some(&hit.anchor),
        )
        .unwrap();
        assert!(truncated.truncated && truncated.matched_entry_index.is_none());
        assert_eq!(
            truncated.entries[0].dialogue_text.as_deref(),
            Some("needle early")
        );
        assert!(fs::read(&path).unwrap().starts_with(&before));
    }

    #[test]
    fn scoped_dialogue_binds_both_results_and_refresh_to_the_expected_header() {
        let fixture = ProjectDialogueFixture::new();
        let workspace = fixture.workspace();
        let message = serde_json::json!({
            "type": "message",
            "message": { "role": "assistant", "content": "synthetic result" }
        });
        let schedule = serde_json::json!({
            "type": "custom", "customType": "scheduled_prompts",
            "data": {"nextId": 2, "prompts": [
                {"id": 1, "dueAt": 1000, "createdAt": 500, "text": "PRIVATE_PENDING_FIXTURE"}
            ]}
        });
        let path = fixture.write_session(
            "sessions/current.jsonl",
            Path::new(&workspace),
            &[message, schedule],
        );
        let timestamp = "2026-07-22T00:00:00Z";
        let initial = fs::read_to_string(&path).unwrap();
        let (header, remaining) = initial.split_once('\n').unwrap();
        let mut header: serde_json::Value = serde_json::from_str(header).unwrap();
        header["timestamp"] = serde_json::json!(timestamp);
        fs::write(&path, format!("{header}\n{remaining}")).unwrap();
        let root = fixture.0.join("sessions");
        let scope = super::ProjectDialogueReadScope {
            workspace_path: workspace.clone(),
            session_id: "fixture".to_owned(),
            cwd: workspace.clone(),
            created_at: timestamp.to_owned(),
        };
        let found = super::search_project_dialogue_in_files(
            &workspace,
            &[project_dialogue_candidate(path.clone())],
            "synthetic",
            &root,
        )
        .unwrap();
        let anchor = &found.hits[0].anchor;
        let result = super::read_scoped_project_dialogue(&path, &root, &scope, Some(anchor))
            .expect("exact record opens");
        assert_eq!(result.matched_entry_index, Some(0));
        assert!(result.saved_schedule.is_none());
        let serialized = serde_json::to_string(&result).unwrap();
        assert!(!serialized.contains("PRIVATE_PENDING_FIXTURE"));
        assert!(!serialized.contains("savedSchedule"));
        let refreshed = super::read_scoped_project_dialogue(&path, &root, &scope, None).unwrap();
        assert!(refreshed.saved_schedule.is_none());
        let ordinary = super::read_session_transcript(&path, &root).unwrap();
        assert_eq!(
            ordinary.saved_schedule.map(|schedule| schedule.count),
            Some(1)
        );

        let original = fs::read_to_string(&path).unwrap();
        let (header, remaining) = original.split_once('\n').unwrap();
        let mut header: serde_json::Value = serde_json::from_str(header).unwrap();
        header["timestamp"] = serde_json::json!("replacement");
        fs::write(&path, format!("{header}\n{remaining}")).unwrap();
        assert!(super::read_scoped_project_dialogue(&path, &root, &scope, None).is_err());
        assert!(super::read_scoped_project_dialogue(&path, &root, &scope, Some(anchor)).is_err());

        fs::write(
            &path,
            original.replace("synthetic result", "synthetic change"),
        )
        .unwrap();
        let stale = super::read_scoped_project_dialogue(&path, &root, &scope, Some(anchor))
            .expect_err("an obsolete match does not return a replacement transcript");
        let fault = crate::models::AppError::from_internal(
            "transcript_read_failed",
            "Could not read the transcript",
            stale,
        );
        assert_eq!(fault.code, "project_dialogue_match_stale");
    }

    #[test]
    fn project_dialogue_skips_replaced_session_at_same_path_and_workspace() {
        let fixture = ProjectDialogueFixture::new();
        let path = fixture.write_session("sessions/replaced.jsonl", &fixture.0.join("project"), &[
            serde_json::json!({"type":"message","message":{"role":"user","content":"phrase from new history"}}),
        ]);
        let candidate = super::ProjectDialogueCandidate {
            path,
            session_id: "old-id".to_owned(),
        };
        let result = super::search_project_dialogue_in_files(
            &fixture.workspace(),
            &[candidate],
            "phrase",
            &fixture.0.join("sessions"),
        )
        .unwrap();
        assert!(result.hits.is_empty());
        assert_eq!(result.skipped_sessions, 1);
    }

    #[test]
    fn project_dialogue_reports_long_sessions_as_partial_and_does_not_read_the_middle() {
        let fixture = ProjectDialogueFixture::new();
        let cwd = fixture.0.join("project");
        let large =
            "x".repeat(super::PROJECT_DIALOGUE_PREFIX_BYTES + super::PROJECT_DIALOGUE_TAIL_BYTES);
        let message = |text: &str| serde_json::json!({"type":"message","message":{"role":"assistant","content":text}});
        let path = fixture.write_session(
            "sessions/large.jsonl",
            &cwd,
            &[
                message("visible at start"),
                message(&large),
                message("hidden in middle"),
                message(&large),
                message("visible at end"),
            ],
        );
        let root = fixture.0.join("sessions");
        let result = super::search_project_dialogue_in_files(
            &fixture.workspace(),
            &[project_dialogue_candidate(path.clone())],
            "visible",
            &root,
        )
        .unwrap();
        assert_eq!(
            (
                result.scanned_sessions,
                result.partial_sessions,
                result.skipped_sessions
            ),
            (1, 1, 0)
        );
        assert_eq!(result.hits[0].excerpt, "visible at end");
        let result = super::search_project_dialogue_in_files(
            &fixture.workspace(),
            &[project_dialogue_candidate(path)],
            "hidden in middle",
            &root,
        )
        .unwrap();
        assert!(result.hits.is_empty());
        assert_eq!(result.partial_sessions, 1);
    }

    #[test]
    fn project_dialogue_validates_query_and_request_budget_before_reading() {
        let p = std::env::temp_dir();
        let cwd = p.to_string_lossy();
        assert!(super::search_project_dialogue(&cwd, &[], "x", &p).is_err());
        assert!(super::search_project_dialogue(&cwd, &[], "line\nbreak", &p).is_err());
        assert!(super::search_project_dialogue(&cwd, &[], &"x".repeat(101), &p).is_err());
        assert!(super::search_project_dialogue(
            &cwd,
            &[project_dialogue_candidate("relative.jsonl".to_owned())],
            "query",
            &p
        )
        .is_err());
        assert!(super::search_project_dialogue(
            &cwd,
            &(0..21)
                .map(|_| project_dialogue_candidate(cwd.to_string()))
                .collect::<Vec<_>>(),
            "query",
            &p
        )
        .is_err());
        let result = super::search_project_dialogue(&cwd, &[], "query", &p).unwrap();
        assert_eq!(result.scanned_sessions, 0);
    }

    #[test]
    fn project_dialogue_excerpt_maps_unicode_lowercase_back_to_original_character() {
        let dialogue = format!(
            "{}{} \n  ПрОвЕрКа {}",
            "α".repeat(70),
            "İ".repeat(70),
            "文".repeat(170)
        );
        let excerpt = super::project_dialogue_excerpt(&dialogue, "проверка").unwrap();
        assert!(excerpt.contains("ПрОвЕрКа"));
        assert!(excerpt.starts_with('…') && excerpt.ends_with('…'));
        assert!(excerpt.chars().count() <= super::PROJECT_DIALOGUE_EXCERPT_CHARS + 2);
        assert!(!excerpt.contains('\n'));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn project_dialogue_accepts_a_known_project_alias_with_its_canonical_session_path() {
        let fixture = ProjectDialogueFixture::new();
        let actual = fixture.0.join("project");
        let alias = fixture.0.join("project-alias");
        std::os::unix::fs::symlink(&actual, &alias).unwrap();
        let path = fixture.write_session("sessions/alias.jsonl", &actual, &[
            serde_json::json!({"type":"message","message":{"role":"user","content":"synthetic alias marker"}}),
        ]);
        let result = super::search_project_dialogue_in_files(
            &alias.to_string_lossy(),
            &[project_dialogue_candidate(path)],
            "alias",
            &fixture.0.join("sessions"),
        )
        .unwrap();
        assert_eq!(result.scanned_sessions, 1);
        assert_eq!(result.hits[0].excerpt, "synthetic alias marker");
    }

    #[cfg(unix)]
    #[test]
    fn compared_answer_root_project_can_have_an_empty_canonical_key() {
        let metadata = b"{\"type\":\"session\",\"id\":\"fixture\",\"cwd\":\"/\",\"timestamp\":\"2026-12-01T10:00:00Z\"}";
        assert!(super::verify_saved_answer_header(
            metadata,
            "fixture",
            "",
            "2026-12-01T10:00:00Z",
            Some("/")
        )
        .is_ok());
    }

    fn comparison_fixture(path: &std::path::Path, project: &std::path::Path, id: &str, text: &str) {
        let records = [
            serde_json::json!({"type": "title", "v": 1, "title": "Synthetic", "updatedAt": "", "pad": ""}),
            serde_json::json!({"type": "session", "id": id, "cwd": project, "timestamp": "2026-12-01T10:00:00Z"}),
            serde_json::json!({"type": "message", "message": {"role": "user", "content": "user data"}}),
            serde_json::json!({"type": "message", "message": {"role": "assistant", "stopReason": "stop", "content": [
                {"type": "thinking", "thinking": "reasoning not returned"},
                {"type": "text", "text": text}
            ]}}),
            serde_json::json!({"type": "message", "message": {"role": "assistant", "stopReason": "aborted", "content": "unfinished"}}),
        ];
        let mut body = records
            .iter()
            .map(|record| format!("{record}\n"))
            .collect::<String>();
        body.push_str("{\"type\":");
        std::fs::write(path, body).unwrap();
    }

    #[test]
    fn compared_answer_checks_captured_header_and_returns_only_bounded_dialogue() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp = std::env::temp_dir().join(format!(
            "omp-desktop-compare-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir(&temp).unwrap();
        let root = temp.join("histories");
        let project = temp.join("project");
        let other = temp.join("other");
        for directory in [&root, &project, &other] {
            std::fs::create_dir(directory).unwrap();
        }
        let path = root.join("source.jsonl");
        let path_text = path.to_string_lossy();
        let key = super::path_key(&project.to_string_lossy());
        let prefix = "a".repeat(super::SAVED_ANSWER_PREVIEW_BYTES - 1);
        comparison_fixture(&path, &project, "same", &(prefix.clone() + "😀 tail"));
        let first = super::read_saved_answer_preview(
            &path_text,
            &root,
            "same",
            &key,
            "2026-12-01T10:00:00Z",
        )
        .unwrap();
        assert_eq!(first.body, prefix);
        assert!(first.cropped && first.partial);
        assert!(first.timestamp.is_none());
        assert!(super::read_saved_answer_preview(
            &path_text,
            &root,
            "same",
            &key,
            "2026-12-02T10:00:00Z"
        )
        .is_err());
        comparison_fixture(&path, &other, "same", "different project");
        assert!(super::read_saved_answer_preview(
            &path_text,
            &root,
            "same",
            &key,
            "2026-12-01T10:00:00Z"
        )
        .is_err());
        comparison_fixture(&path, &project, "changed-id", "different session");
        assert!(super::read_saved_answer_preview(
            &path_text,
            &root,
            "same",
            &key,
            "2026-12-01T10:00:00Z"
        )
        .is_err());
        fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn compared_answer_attribution_is_from_exact_saved_dialogue_not_later_records() {
        use serde_json::json;

        let record = |provider: &str, model: &str, reason: &str, text: &str| {
            json!({"type": "message", "message": {
                "role": "assistant", "provider": provider, "model": model,
                "stopReason": reason, "content": [{"type": "text", "text": text}]
            }})
        };
        let preview = |records: &[serde_json::Value]| {
            super::saved_answer_preview_from_regions(super::TranscriptRegions {
                file_size_at_open: 0,
                prefix: records
                    .iter()
                    .map(|value| format!("{value}\n"))
                    .collect::<String>()
                    .into_bytes(),
                tail: Vec::new(),
                truncated: false,
                tail_reaches_end: true,
                tail_record_start: 0,
                whole_file_stamp_stable: false,
            })
        };
        let changed = json!({"type": "model_change", "model": "later-provider/new-model"});
        let interrupted = record("later-provider", "new-model", "aborted", "interrupted");
        for provider in ["first-provider", "second-provider"] {
            let reply = record(provider, "shared-model", "stop", "stored answer");
            let result = preview(&[reply, changed.clone(), interrupted.clone()]);
            let actual = result.author_model.unwrap();
            assert_eq!(result.body, "stored answer");
            assert_eq!(actual.id, "shared-model");
            assert_eq!(actual.provider.as_deref(), Some(provider));
        }

        let old = json!({"type": "message", "model": "outer-model", "provider": "outer-provider",
            "message": {"role": "assistant", "content": "old reply"}});
        let no_model = preview(&[
            record("first-provider", "shared-model", "stop", "earlier reply"),
            old,
            changed.clone(),
        ]);
        assert_eq!(no_model.body, "old reply");
        assert!(no_model.author_model.is_none());

        let bare = preview(&[record("", "recorded-model", "stop", "bare"), changed]);
        let actual = bare.author_model.unwrap();
        assert_eq!(actual.id, "recorded-model");
        assert!(actual.provider.is_none());

        let invalid = preview(&[record(
            "first-provider",
            &"x".repeat(257),
            "stop",
            "visible",
        )]);
        assert_eq!(invalid.body, "visible");
        assert!(invalid.author_model.is_none());
        let blocked = preview(&[record(
            "bad\u{202e}provider",
            "normal-model",
            "stop",
            "visible",
        )]);
        assert!(blocked.author_model.unwrap().provider.is_none());
    }

    #[test]
    fn compared_answer_tokens_come_from_that_answer_not_the_session_or_other_calls() {
        use serde_json::{json, Value};
        let recorded = json!({
            "input": 11123, "cacheRead": 499000, "cacheWrite": 0, "output": 17,
            "totalTokens": 510140, "cost": {"total": 123}, "orchestration": {"input": 500}
        });
        let mut answer = json!({"type": "message", "usage": {"input": 99}, "message": {
            "role": "assistant", "stopReason": "stop", "content": "stored answer",
            "usage": recorded
        }});
        let preview = |records: &[&Value]| {
            super::saved_answer_preview_from_regions(super::TranscriptRegions {
                file_size_at_open: 0,
                prefix: records
                    .iter()
                    .map(|v| format!("{v}\n"))
                    .collect::<String>()
                    .into_bytes(),
                tail: Vec::new(),
                truncated: false,
                tail_reaches_end: true,
                tail_record_start: 0,
                whole_file_stamp_stable: false,
            })
        };
        let aborted = json!({"type": "message", "message": {
            "role": "assistant", "stopReason": "aborted", "content": "not finished",
            "usage": {"input": 7, "cacheRead": 6, "cacheWrite": 5, "output": 4}
        }});
        let auxiliary = json!({"type": "model_usage", "usage": recorded});
        let result = preview(&[&answer, &aborted, &auxiliary]);
        assert_eq!(result.body, "stored answer");
        assert_eq!(
            serde_json::to_value(result.recorded_tokens.unwrap()).unwrap(),
            json!({"input": 11123, "cacheRead": 499000, "cacheWrite": 0, "output": 17})
        );
        let older = answer.clone();
        for unknown in [
            Value::Null,
            json!({"input":0,"cacheRead":0,"cacheWrite":0,"output":0}),
            json!({"input":1,"cacheRead":0,"output":1}),
            json!({"input":"1","cacheRead":0,"cacheWrite":0,"output":1}),
            json!({"input":-1,"cacheRead":0,"cacheWrite":0,"output":1}),
            json!({"input":1,"cacheRead":0,"cacheWrite":0,"output":1.5}),
            json!({"input":9007199254740991_u64,"cacheRead":1,"cacheWrite":0,"output":0}),
            json!({"input":u64::MAX,"cacheRead":1,"cacheWrite":0,"output":0}),
        ] {
            answer["message"]["usage"] = unknown;
            let result = preview(&[&older, &answer, &auxiliary, &aborted]);
            assert_eq!(result.body, "stored answer");
            assert!(result.recorded_tokens.is_none());
        }
    }

    #[test]
    fn recent_saved_answers_reject_redirected_paths_and_equivalent_but_different_cwd() {
        let fixture = ProjectDialogueFixture::new();
        let root = super::normalize_windows_verbatim_path(
            fixture.0.join("sessions").canonicalize().unwrap(),
        );
        let project = fixture.0.join("project");
        let original = root.join("a.jsonl");
        let replacement = root.join("b.jsonl");
        let alias = project.join("");
        let cwd = project.to_str().unwrap();
        let key = super::path_key(cwd);
        assert_ne!(alias.to_str(), Some(cwd));
        assert_eq!(super::path_key(alias.to_str().unwrap()), key);
        let read = |path: &Path| {
            super::read_saved_answer_previews(
                path.to_str().unwrap(),
                &root,
                "same",
                &key,
                "2026-12-01T10:00:00Z",
                cwd,
            )
        };
        comparison_fixture(&original, &project, "same", "original");
        assert_eq!(read(&original).unwrap().answers[0].body, "original");
        comparison_fixture(&replacement, &alias, "same", "another cwd");
        assert!(read(&replacement).is_err());
        comparison_fixture(&replacement, &project, "same", "another file");
        assert!(read(&root.join(".").join("b.jsonl")).is_err());
        #[cfg(unix)]
        {
            fs::remove_file(&original).unwrap();
            std::os::unix::fs::symlink(&replacement, &original).unwrap();
            assert!(read(&original).is_err());
        }
    }

    #[test]
    fn recent_saved_answers_capture_distinct_records_once_with_exact_metadata() {
        use crate::models::SavedAnswerPreviewResponse;
        use serde_json::json;

        let fixture = ProjectDialogueFixture::new();
        let project = fixture.0.join("project");
        let root = fixture.0.join("sessions");
        let path = root.join("comparison.jsonl");
        let key = super::path_key(&project.to_string_lossy());
        let created_at = "2026-12-01T10:00:00Z";
        let row = |body: &str, provider: &str, model: &str, count: u64, duration: u64| {
            json!({"type":"message", "id":"duplicate-source-id", "timestamp":"2026-12-02T10:00:00Z",
                "message":{"role":"assistant", "stopReason":"stop", "provider":provider,
                "model":model, "content":[{"type":"thinking","thinking":"private fixture thinking"},
                    {"type":"text","text":body}], "duration":duration, "ttft":10,
                "usage":{"input":count,"cacheRead":20,"cacheWrite":0,"output":3}}})
        };
        let mut aborted = row("later aborted", "later", "later", 999, 999);
        aborted["message"]["stopReason"] = json!("aborted");
        let mut tool = row(
            "tool text must not be a completed answer",
            "tool",
            "tool",
            999,
            999,
        );
        tool["message"]["content"] = json!([
            {"type":"text","text":"tool text"}, {"type":"toolCall","name":"fixture"}
        ]);
        let records = [
            json!({"type":"session", "id":"same-session", "cwd":project, "timestamp":created_at}),
            row("answer A", "provider-a", "model-a", 101, 1000),
            json!({"type":"model_change", "model":"provider-b/model-b"}),
            row("answer B", "provider-b", "model-b", 202, 2000),
            row("later answer C", "provider-c", "model-c", 303, 3000),
            aborted,
            tool,
            json!({"type":"model_change", "model":"unrelated/later"}),
        ];
        let bytes = records
            .iter()
            .map(|record| format!("{record}\n"))
            .collect::<String>();
        fs::write(&path, &bytes).unwrap();
        let batch = super::read_saved_answer_previews(
            &path.to_string_lossy(),
            &root,
            "same-session",
            &key,
            created_at,
            project.to_str().unwrap(),
        )
        .unwrap();
        assert_eq!(fs::read(&path).unwrap(), bytes.as_bytes());
        assert!(!batch.partial && !batch.older_omitted);
        assert_eq!(batch.answers.len(), 3);
        for (index, (body, provider, model, input, duration)) in [
            ("answer A", "provider-a", "model-a", 101, 1000.0),
            ("answer B", "provider-b", "model-b", 202, 2000.0),
            ("later answer C", "provider-c", "model-c", 303, 3000.0),
        ]
        .iter()
        .enumerate()
        {
            let answer = serde_json::to_value(&batch.answers[index]).unwrap();
            assert_eq!(answer["body"], json!(body));
            let expected_model = json!({"provider":provider,"id":model});
            assert_eq!(answer["authorModel"], expected_model);
            assert_eq!(answer["recordedTokens"]["input"], json!(input));
            assert_eq!(
                answer["recordedTiming"],
                json!({"requestMs":duration,"firstTokenMs":10.0})
            );
        }
        let latest = super::read_saved_answer_preview(
            &path.to_string_lossy(),
            &root,
            "same-session",
            &key,
            created_at,
        )
        .unwrap();
        let latest_wire = serde_json::to_value(&latest).unwrap();
        let batch_latest = serde_json::to_value(&batch.answers[2]).unwrap();
        assert_eq!(latest_wire, batch_latest);
        let default_response = SavedAnswerPreviewResponse::Latest(latest);
        assert_eq!(serde_json::to_value(default_response).unwrap(), latest_wire);
        let recent_wire = serde_json::to_value(SavedAnswerPreviewResponse::Recent(batch)).unwrap();
        assert_eq!(recent_wire["answers"].as_array().unwrap().len(), 3);
        assert_eq!(recent_wire["olderOmitted"], json!(false));
        assert!(super::read_saved_answer_previews(
            &path.to_string_lossy(),
            &root,
            "changed-id",
            &key,
            created_at,
            project.to_str().unwrap(),
        )
        .is_err());
        assert!(super::read_saved_answer_previews(
            &path.to_string_lossy(),
            &root,
            "same-session",
            "wrong-project",
            created_at,
            project.to_str().unwrap(),
        )
        .is_err());
    }

    #[test]
    fn recent_saved_answers_bound_retained_bodies_and_disclose_partial_or_empty() {
        use serde_json::json;

        let fixture = ProjectDialogueFixture::new();
        let project = fixture.0.join("project");
        let root = fixture.0.join("sessions");
        let path = root.join("bounded.jsonl");
        let created_at = "2026-12-01T10:00:00Z";
        let key = super::path_key(&project.to_string_lossy());
        let header = json!({"type":"session","id":"bounded","cwd":project,"timestamp":created_at});
        let read = || {
            super::read_saved_answer_previews(
                &path.to_string_lossy(),
                &root,
                "bounded",
                &key,
                created_at,
                project.to_str().unwrap(),
            )
            .unwrap()
        };
        let mut file = fs::File::create(&path).unwrap();
        writeln!(file, "{header}").unwrap();
        for index in 0..10 {
            let prefix = format!("{index}:");
            let body = prefix.clone()
                + &"x".repeat(super::SAVED_ANSWER_PREVIEW_BYTES - prefix.len() - 1)
                + "😀 end";
            let record = json!({"type":"message","message":{"role":"assistant",
                "stopReason":"stop","content":body}});
            writeln!(file, "{record}").unwrap();
        }
        write!(file, "{{\"type\":").unwrap();
        drop(file);
        let batch = read();
        assert!(batch.partial && batch.older_omitted);
        assert_eq!(batch.answers.len(), 8);
        assert!(batch.answers[0].body.starts_with("2:"));
        assert!(batch.answers[7].body.starts_with("9:"));
        for answer in &batch.answers {
            assert!(answer.cropped && answer.partial);
            assert_eq!(answer.body.len(), super::SAVED_ANSWER_PREVIEW_BYTES - 1);
        }
        let retained_bytes: usize = batch.answers.iter().map(|answer| answer.body.len()).sum();
        assert!(retained_bytes <= 8 * super::SAVED_ANSWER_PREVIEW_BYTES);
        fs::write(
            &path,
            format!(
                "{header}\n{}\n",
                json!({"type":"message","message":{"role":"user","content":"ignored"}})
            ),
        )
        .unwrap();
        let empty = read();
        assert!(!empty.partial && !empty.older_omitted && empty.answers.is_empty());
    }

    #[test]
    fn recent_saved_answers_do_not_claim_omitted_middle_was_read() {
        let row = |body: &str| {
            let record = serde_json::json!({"type":"message","message":{"role":"assistant",
                "stopReason":"stop","content":body}});
            format!("{record}\n").into_bytes()
        };
        let batch = super::saved_answer_previews_from_regions(super::TranscriptRegions {
            file_size_at_open: 24 * 1024 * 1024,
            prefix: row("prefix answer"),
            tail: row("tail answer"),
            tail_record_start: 12 * 1024 * 1024,
            truncated: true,
            tail_reaches_end: true,
            whole_file_stamp_stable: true,
        });
        assert!(batch.partial);
        assert!(!batch.older_omitted);
        assert_eq!(batch.answers.len(), 2);
        assert_eq!(batch.answers[0].body, "prefix answer");
        assert_eq!(batch.answers[1].body, "tail answer");
        assert!(batch.answers.iter().all(|answer| answer.partial));
    }

    #[test]
    fn compared_answer_timing_belongs_to_the_exact_returned_record() {
        use serde_json::{json, Value};

        let fixture = ProjectDialogueFixture::new();
        let project = fixture.0.join("project");
        let root = fixture.0.join("sessions");
        let key = super::path_key(&project.to_string_lossy());
        let created_at = "2026-12-01T10:00:00Z";
        let read = |name: &str, records: &[Value]| {
            let path = root.join(name);
            let mut file = fs::File::create(&path).unwrap();
            writeln!(
                file,
                "{}",
                json!({"type": "session", "id": name, "cwd": project, "timestamp": created_at})
            )
            .unwrap();
            for record in records {
                writeln!(file, "{record}").unwrap();
            }
            drop(file);
            let before = fs::read(&path).unwrap();
            let preview = super::read_saved_answer_preview(
                &path.to_string_lossy(),
                &root,
                name,
                &key,
                created_at,
            )
            .unwrap();
            assert_eq!(fs::read(path).unwrap(), before);
            preview
        };
        let reply = |text: &str, duration: Value, ttft: Value| {
            json!({"type": "message", "duration": 999999, "timestamp": "2026-12-02T10:00:00Z",
                "message": {
                    "role": "assistant", "stopReason": "stop", "content": text,
                    "model": "chosen-model", "provider": "chosen-provider",
                    "duration": duration, "ttft": ttft,
                    "usage": {"input": 11123, "cacheRead": 499000, "cacheWrite": 0, "output": 17}
                }
            })
        };
        let earlier = reply("earlier answer", json!(15000), json!(2000));
        let chosen = reply("selected A", json!(1234.5), json!(250.25));
        let mut aborted = reply("later aborted", json!(88000), json!(77000));
        aborted["message"]["stopReason"] = json!("aborted");
        let tool = json!({"type": "message", "message": {
            "role": "assistant", "stopReason": "toolUse", "duration": 44000, "ttft": 33000,
            "content": [{"type": "toolCall", "name": "fixture"}]
        }});
        let changed = json!({"type": "model_change", "model": "later-provider/later-model"});
        let preview = |name: &str, latest: Value| {
            read(
                name,
                &[
                    earlier.clone(),
                    latest,
                    changed.clone(),
                    aborted.clone(),
                    tool.clone(),
                ],
            )
        };

        let a = preview("a.jsonl", chosen);
        assert_eq!(a.body, "selected A");
        assert!(!a.partial && !a.cropped);
        let wire = serde_json::to_value(a).unwrap();
        assert_eq!(
            wire["recordedTiming"],
            json!({"requestMs": 1234.5, "firstTokenMs": 250.25})
        );
        assert_eq!(
            wire["recordedTokens"],
            json!({"input": 11123, "cacheRead": 499000, "cacheWrite": 0, "output": 17})
        );
        assert_eq!(
            wire["authorModel"],
            json!({"id": "chosen-model", "provider": "chosen-provider"})
        );
        assert_eq!(wire["timestamp"], json!("2026-12-02T10:00:00Z"));

        for invalid in [json!(6000), json!(0), json!(-1), json!("5"), Value::Null] {
            let b = preview("b.jsonl", reply("selected B", json!(5200), invalid));
            assert_eq!(b.body, "selected B");
            assert_eq!(
                serde_json::to_value(b).unwrap()["recordedTiming"],
                json!({"requestMs": 5200.0})
            );
        }
        for invalid in [json!(0), json!(-1), json!("5"), Value::Null, json!(1.0e11)] {
            let c = preview("c.jsonl", reply("selected C", invalid, json!(80)));
            assert_eq!(c.body, "selected C");
            assert!(c.recorded_timing.is_none());
        }
        let mut absent = reply("selected without duration", json!(5200), json!(80));
        absent["message"]
            .as_object_mut()
            .unwrap()
            .remove("duration");
        let c = preview("c.jsonl", absent);
        assert_eq!(c.body, "selected without duration");
        assert!(serde_json::to_value(c).unwrap()["recordedTiming"].is_null());

        // Older/limited records can still produce a comparison answer, but the
        // existing recorded measurement contract requires a known completed stop.
        for reason in ["length", "endTurn"] {
            let mut legacy = reply("selected legacy", json!(5200), json!(80));
            legacy["message"]["stopReason"] = json!(reason);
            let result = preview("legacy.jsonl", legacy);
            assert_eq!(result.body, "selected legacy");
            assert!(result.recorded_timing.is_none());
        }

        // A bounded tail answer with no usable measurement must not borrow a
        // measured prefix answer, even when the displayed history is partial.
        let tail = reply("selected tail", Value::Null, json!(80));
        let partial = super::saved_answer_preview_from_regions(super::TranscriptRegions {
            file_size_at_open: 0,
            prefix: format!("{earlier}\n").into_bytes(),
            tail: format!("{tail}\n").into_bytes(),
            truncated: true,
            tail_reaches_end: true,
            tail_record_start: 100,
            whole_file_stamp_stable: false,
        });
        assert_eq!(partial.body, "selected tail");
        assert!(partial.partial);
        assert!(partial.recorded_timing.is_none());
    }

    #[cfg(unix)]
    #[test]
    fn project_dialogue_does_not_coalesce_literal_backslashes_with_directories() {
        let fixture = ProjectDialogueFixture::new();
        let wrong_project = fixture.0.join(r"parent\child");
        let chosen = fixture.0.join("parent").join("child");
        let path = fixture.write_session("sessions/backslash.jsonl", &wrong_project, &[
            serde_json::json!({"type":"message","message":{"role":"user","content":"synthetic secret marker"}}),
        ]);
        let result = super::search_project_dialogue_in_files(
            &chosen.to_string_lossy(),
            &[project_dialogue_candidate(path)],
            "marker",
            &fixture.0.join("sessions"),
        )
        .unwrap();
        assert!(result.hits.is_empty());
        assert_eq!(result.skipped_sessions, 1);
    }

    #[test]
    fn recognized_model_history_uses_exact_recorded_types_and_structured_fallback() {
        let parse = |value| {
            serde_json::to_value(super::transcript_entry_from_value(&value, 1).unwrap()).unwrap()
        };
        let row = parse(serde_json::json!({
            "type":"model_change", "timestamp":"2026-12-02T09:06:26.041Z",
            "model":"fixture/alternate", "role":"smol", "resolvedModelIsFallback":true,
            "fallback":{"from":"fixture/default","trigger":"request-error","reason":"PRIVATE_FIXTURE"}
        }));
        assert_eq!(
            row["recordedModelEvent"],
            serde_json::json!({
                "type":"model","role":"smol","fallback":"request-error"
            })
        );
        assert!(!row.to_string().contains("PRIVATE_FIXTURE"));
        let row = parse(serde_json::json!({
            "type":"model_change","model":"fixture/default","resolvedModelIsFallback":false
        }));
        assert_eq!(
            row["recordedModelEvent"],
            serde_json::json!({
                "type":"model","role":"default","fallback":null
            })
        );
        for marker in ["fallback", "prewalk", "temporary"] {
            let row = parse(serde_json::json!({
                "type":"model_change","model":"fixture/primary", "role":marker,
                "resolvedModelIsFallback":false
            }));
            assert_eq!(
                row["recordedModelEvent"],
                serde_json::json!({
                    "type":"model","role":null,"fallback":null
                })
            );
        }
        let row = parse(serde_json::json!({
            "type":"thinking_level_change","thinkingLevel":"medium","configured":"auto"
        }));
        assert_eq!(
            row["recordedModelEvent"],
            serde_json::json!({
                "type":"thinking","effective":"medium","configured":"auto"
            })
        );
        let row = parse(serde_json::json!({
            "type":"thinking_level_change","thinkingLevel":"low","configured":null
        }));
        assert_eq!(
            row["recordedModelEvent"]["configured"],
            serde_json::Value::Null
        );
        let row = parse(serde_json::json!({
            "type":"custom","customType":"model_change","data":{"model":"fixture/spoof"}
        }));
        assert!(row.get("recordedModelEvent").is_none());
        let row = parse(serde_json::json!({
            "type":"model_change","model":"fixture/\u{202e}unsafe"
        }));
        assert!(row.get("recordedModelEvent").is_none());
    }

    #[cfg(unix)]
    #[test]
    fn compared_answer_accepts_session_root_alias_without_guessing_identity() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp = std::env::temp_dir().join(format!(
            "omp-desktop-compare-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir(&temp).unwrap();
        let root = temp.join("histories");
        let alias = temp.join("history alias");
        std::fs::create_dir(&root).unwrap();
        std::os::unix::fs::symlink(&root, &alias).unwrap();
        let path = alias.join("source.jsonl");
        comparison_fixture(&path, &temp, "same", "exact dialogue");
        let key = super::path_key(&temp.to_string_lossy());
        let result = super::read_saved_answer_preview(
            &path.to_string_lossy(),
            &alias,
            "same",
            &key,
            "2026-12-01T10:00:00Z",
        )
        .unwrap();
        assert_eq!(result.body, "exact dialogue");
        assert!(!result.cropped && result.partial);
        fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn path_key_normalizes_separators_and_trailing_slash() {
        let key = path_key(r"D:\Projects\OMP\");
        assert!(!key.ends_with('/'));
        assert!(key.contains("/Projects/") || key.contains("/projects/"));
    }

    #[test]
    fn handoff_moves_primary_provider_pin_to_active_session() {
        let previous = r"C:\Sessions\previous.jsonl";
        let active = r"C:\Sessions\active.jsonl";
        let mut pins = BTreeSet::from([previous.to_owned(), active.to_owned()]);

        assert!(transfer_session_primary_provider_pin(
            previous, active, &mut pins
        ));
        assert_eq!(pins, BTreeSet::from([path_key(active)]));
    }

    struct CodexHomeFixture(tempfile::TempDir);

    impl CodexHomeFixture {
        fn new(base: &Path) -> Self {
            fs::create_dir_all(base).unwrap();
            Self(
                tempfile::Builder::new()
                    .prefix("omp-codex-home-")
                    .tempdir_in(base)
                    .unwrap(),
            )
        }

        fn path(&self) -> &Path {
            self.0.path()
        }

        fn write_session(&self, home: &Path, id: &str, title: &str) {
            assert!(home.starts_with(self.path()));
            let sessions = home.join("sessions").join("2026").join("11").join("11");
            fs::create_dir_all(&sessions).unwrap();
            let record = serde_json::json!({
                "type": "session_meta",
                "timestamp": "2026-11-11T09:00:00Z",
                "payload": { "id": id, "cwd": "/synthetic/project" }
            });
            fs::write(sessions.join(format!("{id}.jsonl")), record.to_string()).unwrap();
            let index = serde_json::json!({ "id": id, "thread_name": title });
            fs::write(home.join("session_index.jsonl"), index.to_string()).unwrap();
        }
    }

    #[test]
    fn codex_home_fixtures_own_distinct_directories() {
        let base = tempfile::tempdir().unwrap();
        let first = CodexHomeFixture::new(base.path());
        let second = CodexHomeFixture::new(base.path());
        assert_ne!(first.path(), second.path());
        first.write_session(first.path(), "first-only", "First fixture");
        let root = super::codex_sessions_root_from(Some(first.path().as_os_str()), None).unwrap();

        drop(second);

        let sessions = super::list_codex_sessions_from_root(&root).unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].id, "first-only");
        assert_eq!(sessions[0].title, "First fixture");
    }

    #[test]
    fn codex_home_absent_or_empty_preserves_default_root() {
        let home = Path::new("synthetic-profile");
        for override_value in [None, Some(std::ffi::OsStr::new(""))] {
            assert_eq!(
                super::codex_sessions_root_from(override_value, Some(home)).unwrap(),
                home.join(".codex").join("sessions")
            );
            assert_eq!(
                super::codex_sessions_root_from(override_value, None).unwrap(),
                Path::new(".codex").join("sessions")
            );
        }
    }

    #[test]
    fn codex_home_override_discovers_only_its_sessions_and_indexed_titles() {
        let fixture = CodexHomeFixture::new(&std::env::temp_dir());
        let profile = fixture.path().join("profile");
        let custom = fixture.path().join("custom home 東京");
        fixture.write_session(
            &profile.join(".codex"),
            "default-only",
            "Default profile title",
        );
        fixture.write_session(&custom, "custom-only", "Custom profile title");
        let root =
            super::codex_sessions_root_from(Some(custom.as_os_str()), Some(&profile)).unwrap();
        assert_eq!(root, custom.canonicalize().unwrap().join("sessions"));
        let sessions = super::list_codex_sessions_from_root(&root).unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].id, "custom-only");
        assert_eq!(sessions[0].title, "Custom profile title");
        assert!(Path::new(&sessions[0].file_path).starts_with(&root));
        let names = super::load_codex_thread_names_from_root(&root);
        assert_eq!(
            names.titles.get("custom-only").unwrap(),
            "Custom profile title"
        );
        assert!(!names.titles.contains_key("default-only"));

        let default_root = super::codex_sessions_root_from(None, Some(&profile)).unwrap();
        let defaults = super::list_codex_sessions_from_root(&default_root).unwrap();
        assert_eq!(defaults.len(), 1);
        assert_eq!(defaults[0].id, "default-only");
        assert_eq!(defaults[0].title, "Default profile title");
    }

    #[test]
    fn codex_home_existing_empty_override_does_not_use_default_history() {
        let fixture = CodexHomeFixture::new(&std::env::temp_dir());
        let profile = fixture.path().join("profile");
        fixture.write_session(&profile.join(".codex"), "default-only", "Default title");
        let custom = fixture.path().join("empty");
        fs::create_dir(&custom).unwrap();
        let root =
            super::codex_sessions_root_from(Some(custom.as_os_str()), Some(&profile)).unwrap();
        let sessions = super::list_codex_sessions_from_root(&root).unwrap();
        assert!(sessions.is_empty());
        assert!(!root.exists());
    }

    #[test]
    fn codex_home_invalid_override_is_an_error_not_a_default_profile_scan() {
        let fixture = CodexHomeFixture::new(&std::env::temp_dir());
        let profile = fixture.path().join("profile");
        fixture.write_session(&profile.join(".codex"), "default-only", "Default title");
        let missing = fixture.path().join("missing");
        assert!(
            super::codex_sessions_root_from(Some(missing.as_os_str()), Some(&profile)).is_err()
        );
        assert!(!missing.exists());
        let file = fixture.path().join("not-a-directory");
        fs::write(&file, "synthetic file").unwrap();
        assert!(super::codex_sessions_root_from(Some(file.as_os_str()), Some(&profile)).is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "synthetic file");
    }

    #[test]
    fn codex_home_relative_path_uses_process_directory() {
        let fixture = CodexHomeFixture::new(Path::new("target"));
        let relative = Path::new("target").join(fixture.path().file_name().unwrap());
        assert!(relative.is_relative());
        let root = super::codex_sessions_root_from(Some(relative.as_os_str()), None).unwrap();
        assert_eq!(
            root,
            fixture.path().canonicalize().unwrap().join("sessions")
        );
    }

    #[cfg(unix)]
    #[test]
    fn codex_home_preserves_literal_edge_spaces_and_resolves_symlinks() {
        let fixture = CodexHomeFixture::new(&std::env::temp_dir());
        let custom = fixture.path().join(" custom home ");
        fs::create_dir(&custom).unwrap();
        let expected = custom.canonicalize().unwrap().join("sessions");
        assert_eq!(
            super::codex_sessions_root_from(Some(custom.as_os_str()), None).unwrap(),
            expected
        );
        let link = fixture.path().join("linked-home");
        std::os::unix::fs::symlink(&custom, &link).unwrap();
        assert_eq!(
            super::codex_sessions_root_from(Some(link.as_os_str()), None).unwrap(),
            expected
        );
    }

    #[cfg(unix)]
    #[test]
    fn codex_home_native_non_utf8_path_never_falls_back_to_another_profile() {
        use std::os::unix::ffi::OsStringExt;
        let fixture = CodexHomeFixture::new(&std::env::temp_dir());
        let custom = fixture
            .path()
            .join(std::ffi::OsString::from_vec(b"native-home-\xff".to_vec()));
        fs::create_dir(&custom).unwrap();
        let root = super::codex_sessions_root_from(Some(custom.as_os_str()), None).unwrap();
        assert_eq!(root, custom.canonicalize().unwrap().join("sessions"));
    }

    #[test]
    fn codex_thread_names_cache_invalidates_on_file_update() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "omp-desktop-codex-cache-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("fixture directory should be writable");
        let index_path = directory.join("session_index.jsonl");

        fs::write(
            &index_path,
            b"{\"id\":\"session-1\",\"thread_name\":\"Thread Alpha\"}\n",
        )
        .expect("initial index should be writable");

        let names1 = super::load_codex_thread_names_from_path(&index_path);
        assert_eq!(
            names1.titles.get("session-1").map(String::as_str),
            Some("Thread Alpha")
        );

        let names2 = super::load_codex_thread_names_from_path(&index_path);
        assert_eq!(
            names2.titles.get("session-1").map(String::as_str),
            Some("Thread Alpha")
        );

        thread::sleep(Duration::from_millis(20));
        fs::write(
            &index_path,
            b"{\"id\":\"session-1\",\"thread_name\":\"Thread Beta\"}\n{\"id\":\"session-2\",\"thread_name\":\"Thread Gamma\"}\n",
        )
        .expect("updated index should be writable");

        let names3 = super::load_codex_thread_names_from_path(&index_path);
        assert_eq!(
            names3.titles.get("session-1").map(String::as_str),
            Some("Thread Beta")
        );
        assert_eq!(
            names3.titles.get("session-2").map(String::as_str),
            Some("Thread Gamma")
        );

        fs::remove_file(&index_path).expect("index file should be removable");
        let names4 = super::load_codex_thread_names_from_path(&index_path);
        assert!(names4.titles.is_empty());

        fs::remove_dir_all(directory).expect("fixture directory should be removable");
    }

    fn write_title_index_at(path: &Path, bytes: &[u8], seconds: u64) {
        fs::write(path, bytes).unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_secs(seconds))
            .unwrap();
    }

    #[test]
    fn codex_title_snapshot_shares_map_and_computes_stamp_once() {
        use std::sync::{atomic::Ordering, Arc, Mutex};

        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("session_index.jsonl");
        let other_path = directory.path().join("other_index.jsonl");
        let cache = Mutex::new(None);
        let alpha = b"{\"id\":\"a\",\"thread_name\":\"Alpha\"}\n";
        let bravo = b"{\"id\":\"a\",\"thread_name\":\"Bravo\"}\n";
        let delta = b"{\"id\":\"a\",\"thread_name\":\"Delta\"}\n";
        let longer = b"{\"id\":\"a\",\"thread_name\":\"Longer\"}\n";
        let now = 1_700_000_000;
        write_title_index_at(&path, alpha, now);
        let load = |path: &Path| super::load_codex_thread_names_cached(path, &cache);
        let first = load(&path);
        let warm = load(&path);
        assert!(Arc::ptr_eq(&first, &warm));
        assert_eq!(first.titles["a"], "Alpha");
        assert!(first.stamp.get().is_none());
        assert_eq!(first.stamp_computations.load(Ordering::Relaxed), 0);
        let (left, right) = thread::scope(|scope| {
            let left = scope.spawn(|| first.stamp());
            let right = scope.spawn(|| warm.stamp());
            (left.join().unwrap(), right.join().unwrap())
        });
        assert_eq!(left, super::thread_names_stamp(&first.titles));
        assert_eq!(left, right);
        assert_eq!(load(&path).stamp(), left);
        assert_eq!(first.stamp_computations.load(Ordering::Relaxed), 1);

        // A same-size update with a different mtime gets a new immutable snapshot.
        let before = fs::metadata(&path).unwrap();
        write_title_index_at(&path, bravo, now + 2);
        let after = fs::metadata(&path).unwrap();
        assert_eq!(before.len(), after.len());
        assert_ne!(before.modified().unwrap(), after.modified().unwrap());
        let next = load(&path);
        assert!(!Arc::ptr_eq(&first, &next));
        assert_eq!(next.titles["a"], "Bravo");
        assert!(next.stamp.get().is_none());
        assert_eq!(next.stamp_computations.load(Ordering::Relaxed), 0);
        assert_ne!(next.stamp(), left);
        assert_eq!(first.titles["a"], "Alpha");
        assert_eq!(first.stamp(), left);

        // Metadata-key behavior is unchanged, including an exact stamp reuse.
        write_title_index_at(&path, delta, now + 2);
        let unchanged = fs::metadata(&path).unwrap();
        assert_eq!(after.len(), unchanged.len());
        assert_eq!(after.modified().unwrap(), unchanged.modified().unwrap());
        assert!(Arc::ptr_eq(&next, &load(&path)));

        write_title_index_at(&other_path, delta, now + 2);
        let other = fs::metadata(&other_path).unwrap();
        assert_eq!(after.len(), other.len());
        assert_eq!(after.modified().unwrap(), other.modified().unwrap());
        let different_path = load(&other_path);
        assert!(!Arc::ptr_eq(&next, &different_path));
        assert_eq!(different_path.titles["a"], "Delta");

        write_title_index_at(&other_path, longer, now + 2);
        let changed_length = fs::metadata(&other_path).unwrap();
        assert_ne!(other.len(), changed_length.len());
        assert_eq!(
            other.modified().unwrap(),
            changed_length.modified().unwrap()
        );
        assert_eq!(load(&other_path).titles["a"], "Longer");
        assert_eq!(different_path.titles["a"], "Delta");
    }

    #[test]
    fn codex_title_snapshot_preserves_index_read_error_policy() {
        use std::sync::{Arc, Mutex};

        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("session_index.jsonl");
        let cache = Mutex::new(None);
        let load = || super::load_codex_thread_names_cached(&path, &cache);
        let valid = concat!(
            "{\"id\":\" a \",\"thread_name\":\" first \"}\n",
            "malformed\n",
            "{\"id\":\"a\",\"thread_name\":\" \"}\n",
            "{\"id\":\" \",\"thread_name\":\"ignored\"}\n",
            "{\"id\":7,\"thread_name\":\"ignored\"}\n",
            "{\"id\":\"a\",\"thread_name\":\" Последний 東京 \"}"
        );
        write_title_index_at(&path, valid.as_bytes(), 1_700_000_000);
        let good = load();
        assert_eq!(good.titles.len(), 1);
        assert_eq!(good.titles["a"], "Последний 東京");

        // A non-UTF-8 byte invalidates the entire file, not just that row.
        // On read error the previous cache entry is not overwritten or returned.
        write_title_index_at(
            &path,
            b"{\"id\":\"a\",\"thread_name\":\"valid\"}\n\xff\n",
            1_700_000_002,
        );
        let invalid = load();
        assert!(invalid.titles.is_empty());
        assert!(invalid.stamp.get().is_none());
        assert!(load().titles.is_empty());
        assert!(Arc::ptr_eq(
            &good,
            &cache.lock().unwrap().as_ref().unwrap().snapshot
        ));
        assert_eq!(good.titles["a"], "Последний 東京");

        fs::remove_file(&path).unwrap();
        assert!(load().titles.is_empty());
        assert!(cache.lock().unwrap().is_none());
    }

    #[cfg(unix)]
    #[test]
    fn scan_sessions_matches_transcript_identity_under_a_symlinked_root() {
        let nonce = super::OffsetDateTime::now_utc().unix_timestamp_nanos();
        let root =
            std::env::temp_dir().join(format!("omp-scan-link-{}-{nonce}", std::process::id()));
        let real = root.join("real");
        let alias = root.join("alias");
        fs::create_dir_all(&real).unwrap();
        std::os::unix::fs::symlink(&real, &alias).unwrap();
        fs::write(real.join("test.jsonl"), concat!(
            r#"{"type":"session","version":3,"id":"test","cwd":"/tmp/project","timestamp":"2026-12-01T10:00:00Z"}"#,
            "\n",
            r#"{"type":"message","id":"first","parentId":null,"message":{"role":"user","content":"first"}}"#,
            "\n",
            r#"{"type":"message","id":"old","parentId":"first","message":{"role":"assistant","content":"old"}}"#,
            "\n",
            r#"{"type":"message","id":"current","parentId":"first","message":{"role":"assistant","content":"current"}}"#,
            "\n",
        )).unwrap();
        let scan = super::scan_sessions(&alias).unwrap();
        let session = &scan.sessions[0];
        let transcript =
            super::read_session_transcript_with_limits(&session.file_path, &alias, 4096, 4096)
                .unwrap();
        assert_eq!(
            session.file_path,
            alias.join("test.jsonl").to_string_lossy()
        );
        assert_eq!(session.file_path, transcript.session.file_path);
        assert_eq!(session.id, transcript.session.id);
        let previews = super::read_saved_answer_previews(
            &session.file_path,
            &alias,
            &session.id,
            &super::path_key(&session.cwd),
            &session.created_at,
            &session.cwd,
        )
        .unwrap();
        assert_eq!(previews.answers.last().unwrap().body, "current");
        use crate::models::{SavedBranchIdentity, ScopedTranscriptView};
        let mut expected = SavedBranchIdentity {
            file_path: transcript.session.file_path,
            id: transcript.session.id,
            cwd: transcript.session.cwd,
            created_at: transcript.session.created_at,
        };
        for view in [
            ScopedTranscriptView::SavedBranch,
            ScopedTranscriptView::Ordinary,
        ] {
            let ordinary = view == ScopedTranscriptView::Ordinary;
            let scoped = super::read_scoped_session_transcript(&expected, view, &alias)
                .unwrap()
                .unwrap();
            assert_eq!(scoped.session.file_path, session.file_path);
            assert!(scoped.entries.iter().any(|entry| entry.id == "current"));
            assert_eq!(
                scoped.entries.iter().any(|entry| entry.id == "old"),
                ordinary
            );
        }
        expected.id.push_str("-other");
        assert!(super::read_scoped_session_transcript(
            &expected,
            ScopedTranscriptView::SavedBranch,
            &alias
        )
        .is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn path_key_resolves_symlink_aliases() {
        use std::os::unix::fs::symlink;

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-path-key-{}-{nonce}",
            std::process::id()
        ));
        let project = root.join("project");
        let alias = root.join("project-alias");
        fs::create_dir_all(&project).expect("project fixture should be creatable");
        symlink(&project, &alias).expect("symlink fixture should be creatable");

        assert_eq!(
            path_key(project.to_string_lossy().as_ref()),
            path_key(alias.to_string_lossy().as_ref())
        );

        fs::remove_dir_all(root).expect("fixture should be removable");
    }

    #[cfg(windows)]
    #[test]
    fn path_key_normalizes_case_verbatim_and_unc_forms() {
        assert_eq!(path_key(r"\\?\C:\Work\OMP"), path_key(r"c:\work\omp\"));
        assert_eq!(
            path_key(r"\\?\UNC\Server\Share\Project"),
            path_key(r"\\server\share\project\")
        );
    }

    #[test]
    fn pinned_title_overrides_dynamic_title_by_normalized_path() {
        let mut session = SessionSummary {
            id: "session-1".to_owned(),
            title: "Dynamic activity title".to_owned(),
            pinned_title: None,
            cwd: "D:/Projects/OMP".to_owned(),
            project_key: path_key("D:/Projects/OMP"),
            file_path: r"D:\Sessions\session.jsonl".to_owned(),
            file_size_bytes: None,
            parent_session_path: None,
            created_at: String::new(),
            updated_at: 1,
            model: None,
            thinking_level: None,
            configured_thinking_level: None,
            thinking_reset: false,
            runtime_snapshot_end: None,
            selection_truncated: false,
            historical_retry_effort: false,
            source: "omp".to_owned(),
            primary_provider_pinned: false,
            saved_schedule: None,
            has_messages: true,
        };
        let pins = BTreeMap::from([(
            path_key("D:/Sessions/session.jsonl"),
            "Fixed project name".to_owned(),
        )]);

        apply_session_title_pin(
            &mut session,
            &crate::models::AppSettings {
                session_title_pins: pins,
                ..Default::default()
            },
            None,
        )
        .unwrap();

        assert_eq!(session.title, "Fixed project name");
        assert_eq!(session.pinned_title.as_deref(), Some("Fixed project name"));
    }

    #[test]
    fn session_parser_exposes_handoff_parent_path() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "omp-desktop-session-parent-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("fixture directory should be writable");
        let parent = directory.join("parent.jsonl");
        let child = directory.join("child.jsonl");
        fs::write(
            &parent,
            format!(
                "{}\n",
                serde_json::json!({
                    "type": "session",
                    "id": "parent",
                    "timestamp": "2026-08-17T00:00:00Z",
                    "cwd": directory.to_string_lossy(),
                })
            ),
        )
        .expect("parent session should be writable");
        fs::write(
            &child,
            format!(
                "{}\n",
                serde_json::json!({
                    "type": "session",
                    "id": "child",
                    "timestamp": "2026-08-17T00:01:00Z",
                    "cwd": directory.to_string_lossy(),
                    "parentSession": parent.to_string_lossy(),
                })
            ),
        )
        .expect("child session should be writable");

        let summary = parse_session_with_names(&child, &HashMap::new())
            .expect("child session should parse")
            .expect("child session summary should exist");
        fs::remove_dir_all(&directory).expect("fixture directory should be removable");

        assert_eq!(
            summary.parent_session_path.as_deref(),
            Some(parent.to_string_lossy().as_ref())
        );
    }

    #[test]
    fn handoff_titles_keep_active_name_and_number_archives() {
        let mut pins = BTreeMap::new();
        let (active, archive) =
            handoff_session_titles("Release investigation", pins.values(), "архив").unwrap();
        assert_eq!(active, "Release investigation");
        assert_eq!(archive, "Release investigation · архив");

        pins.insert("first".to_owned(), archive);
        let (active, archive) =
            handoff_session_titles("Release investigation · handoff", pins.values(), "архив")
                .unwrap();
        assert_eq!(active, "Release investigation");
        assert_eq!(archive, "Release investigation · архив 2");

        pins.insert("second".to_owned(), archive);
        let (active, archive) =
            handoff_session_titles("Release investigation · архив 2", pins.values(), "архив")
                .unwrap();
        assert_eq!(active, "Release investigation");
        assert_eq!(archive, "Release investigation · архив 3");
    }

    #[test]
    fn chinese_archive_marker_is_stripped_from_generated_title() {
        let mut pins = BTreeMap::new();
        let (active, archive) =
            handoff_session_titles("Release investigation", pins.values(), "归档").unwrap();
        assert_eq!(active, "Release investigation");
        assert_eq!(archive, "Release investigation · 归档");

        pins.insert("first".to_owned(), archive);
        let (active, archive) =
            handoff_session_titles("Release investigation · 归档", pins.values(), "归档").unwrap();
        assert_eq!(active, "Release investigation");
        assert_eq!(archive, "Release investigation · 归档 2");
    }

    #[test]
    fn handoff_title_pins_archive_previous_and_keep_active_name() {
        let first = "D:/Sessions/first.jsonl";
        let second = "D:/Sessions/second.jsonl";
        let third = "D:/Sessions/third.jsonl";
        let mut settings = AppSettings {
            session_title_pins: BTreeMap::from([(
                r"D:\Sessions\first.jsonl".to_owned(),
                "Release investigation".to_owned(),
            )]),
            ..Default::default()
        };
        let key = |n: usize| ([first, second, third][n], "", "", "");
        apply_handoff_title_pins(
            key(0),
            key(1),
            "Release investigation",
            &mut settings,
            "архив",
            Path::new(""),
        )
        .unwrap();
        assert_eq!(
            settings
                .session_title_pins
                .get(&path_key(first))
                .map(String::as_str),
            Some("Release investigation · архив")
        );
        assert_eq!(
            settings
                .session_title_pins
                .get(&path_key(second))
                .map(String::as_str),
            Some("Release investigation")
        );

        assert_eq!(settings.session_title_pins.len(), 2);
        let active_title = settings
            .session_title_pins
            .get(&path_key(second))
            .cloned()
            .unwrap();
        apply_handoff_title_pins(
            key(1),
            key(2),
            &active_title,
            &mut settings,
            "архив",
            Path::new(""),
        )
        .unwrap();
        assert_eq!(
            settings
                .session_title_pins
                .get(&path_key(first))
                .map(String::as_str),
            Some("Release investigation · архив")
        );
        assert_eq!(
            settings
                .session_title_pins
                .get(&path_key(second))
                .map(String::as_str),
            Some("Release investigation · архив 2")
        );
        assert_eq!(
            settings
                .session_title_pins
                .get(&path_key(third))
                .map(String::as_str),
            Some("Release investigation")
        );
        assert_eq!(settings.session_title_pins.len(), 3);
    }

    #[test]
    fn handoff_archive_title_preserves_suffix_within_limit() {
        let long_title = "Очень длинное название ".repeat(10);
        let (active, archive) =
            handoff_session_titles(&long_title, std::iter::empty(), "архив").unwrap();

        assert!(active.chars().count() <= super::SESSION_TITLE_MAX_CHARS);
        assert!(archive.chars().count() <= super::SESSION_TITLE_MAX_CHARS);
        assert!(archive.ends_with(" · архив"));
    }

    #[test]
    fn nested_directory_read_errors_do_not_abort_scan() {
        let missing = std::env::temp_dir().join(format!(
            "omp-desktop-missing-subdirectory-{}",
            std::process::id()
        ));
        let mut files = Vec::new();
        let mut warnings = Vec::new();
        collect_jsonl_files(&missing, 1, 3, &mut files, &mut warnings)
            .expect("nested failure should not abort the scan");
        assert_eq!(warnings.len(), 1);
        assert_eq!(warnings[0].path, missing.to_string_lossy());
        assert!(collect_jsonl_files(&missing, 0, 3, &mut files, &mut warnings).is_err());
    }

    #[test]
    fn read_only_project_scan_refuses_pending_history_operations_without_writing() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-project-reconnect-scan-{}-{nonce}",
            std::process::id()
        ));
        let bucket = root.join("bucket");
        fs::create_dir_all(&bucket).unwrap();
        let history = bucket.join("project.jsonl");
        let text = b"{\"type\":\"session\",\"id\":\"synthetic\",\"cwd\":\"/tmp/synthetic\"}\n";
        fs::write(&history, text).unwrap();

        let pending_import = bucket.join(".project.import-txn.synthetic");
        fs::write(&pending_import, b"synthetic pending import marker").unwrap();
        assert!(super::scan_sessions_with_mode(&root, false).is_err());
        assert_eq!(
            fs::read(&pending_import).unwrap(),
            b"synthetic pending import marker"
        );
        assert_eq!(fs::read(&history).unwrap(), text);
        fs::remove_file(pending_import).unwrap();

        let pending_delete = bucket.join(".omp-delete-txn-0123456789abcdef0123456789abcdef");
        fs::create_dir(&pending_delete).unwrap();
        let receipt = pending_delete.join("manifest.json");
        fs::write(&receipt, b"synthetic pending delete marker").unwrap();
        assert!(super::scan_sessions_with_mode(&root, false).is_err());
        assert_eq!(
            fs::read(&receipt).unwrap(),
            b"synthetic pending delete marker"
        );
        assert_eq!(fs::read(&history).unwrap(), text);
        fs::remove_dir_all(pending_delete).unwrap();

        let scan = super::scan_sessions_with_mode(&root, false).unwrap();
        assert!(scan.warnings.is_empty());
        assert_eq!(scan.sessions.len(), 1);
        assert_eq!(scan.sessions[0].id, "synthetic");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn scan_sessions_reports_bad_headers_without_hiding_valid_sessions_and_recovers_on_refresh() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-scan-warnings-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("fixture root should be writable");
        let good = root.join("good.jsonl");
        let bad = root.join("bad.jsonl");
        fs::write(
            &good,
            concat!(
                "{\"type\":\"session\",\"id\":\"good\",\"cwd\":\"/tmp/project\"}\n",
                "{\"type\":\"message\",broken}\n"
            ),
        )
        .expect("valid header fixture should be writable");
        let private_record = "private-record-must-not-appear-in-warning";
        fs::write(&bad, private_record).expect("bad fixture should be writable");
        fs::write(root.join("__auxiliary.jsonl"), private_record)
            .expect("auxiliary fixture should be writable");
        let artifacts = root.join("bad");
        fs::create_dir_all(&artifacts).expect("artifacts should be writable");
        fs::write(artifacts.join("TaskWorker.jsonl"), private_record)
            .expect("task fixture should be writable");

        let scan = scan_sessions(&root).expect("individual corruption must not fail the scan");
        assert_eq!(
            scan.sessions
                .iter()
                .map(|session| session.id.as_str())
                .collect::<Vec<_>>(),
            ["good"]
        );
        assert_eq!(scan.warnings.len(), 1);
        assert_eq!(scan.warnings[0].path, bad.to_string_lossy());
        assert!(!scan.warnings[0].message.contains(private_record));

        fs::write(
            &bad,
            "{\"type\":\"session\",\"id\":\"repaired\",\"cwd\":\"/tmp/project\"}\n",
        )
        .expect("repaired fixture should be writable");
        let refreshed = scan_sessions(&root).expect("refresh should reread the repaired file");
        assert!(refreshed.warnings.is_empty());
        assert_eq!(
            refreshed
                .sessions
                .iter()
                .map(|session| session.id.as_str())
                .collect::<BTreeSet<_>>(),
            BTreeSet::from(["good", "repaired"])
        );
        fs::remove_dir_all(root).expect("fixture root should be removable");
    }

    #[cfg(windows)]
    #[test]
    fn scan_sessions_reports_inaccessible_files_and_recovers_after_unlock() {
        use std::os::windows::fs::OpenOptionsExt;

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-scan-locked-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("fixture root should be writable");
        let locked = root.join("locked.jsonl");
        for (path, id) in [
            (root.join("good.jsonl"), "good"),
            (locked.clone(), "locked"),
        ] {
            fs::write(
                path,
                format!("{{\"type\":\"session\",\"id\":\"{id}\",\"cwd\":\"/tmp/project\"}}\n"),
            )
            .expect("fixture should be writable");
        }
        assert_eq!(
            scan_sessions(&root)
                .expect("initial scan should succeed")
                .sessions
                .len(),
            2
        );

        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&locked)
            .expect("fixture should allow an exclusive handle");
        let scan = scan_sessions(&root).expect("individual access failure must not abort the scan");
        assert_eq!(
            scan.sessions
                .iter()
                .map(|session| session.id.as_str())
                .collect::<Vec<_>>(),
            ["good"]
        );
        assert_eq!(scan.warnings.len(), 1);
        assert_eq!(scan.warnings[0].path, locked.to_string_lossy());
        drop(lock);

        let refreshed = scan_sessions(&root).expect("refresh after unlock should succeed");
        assert!(refreshed.warnings.is_empty());
        assert_eq!(refreshed.sessions.len(), 2);
        fs::remove_dir_all(root).expect("fixture root should be removable");
    }

    #[test]
    fn scan_sessions_collapses_nested_task_lineage_into_parent() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-session-lineage-{}-{nonce}",
            std::process::id()
        ));
        let project_dir = root.join("project");
        let parent = project_dir.join("discussion.with-dot.jsonl");
        let artifact_dir = parent.with_extension("");
        let child = artifact_dir.join("TaskWorker.jsonl");
        let legacy_dir = project_dir.join("legacy-layout");
        let legacy = legacy_dir.join("independent.jsonl");
        fs::create_dir_all(&artifact_dir).expect("artifact dir should be writable");
        fs::create_dir_all(&legacy_dir).expect("legacy dir should be writable");

        let session = |id: &str, message: &str| {
            format!(
                "{{\"type\":\"session\",\"id\":\"{id}\",\"timestamp\":\"2026-07-26T00:00:00Z\",\"cwd\":\"/tmp/project\"}}\n{{\"type\":\"message\",\"id\":\"m-{id}\",\"message\":{{\"role\":\"user\",\"content\":[{{\"type\":\"text\",\"text\":\"{message}\"}}]}}}}\n"
            )
        };
        fs::write(&parent, session("parent", "Main discussion"))
            .expect("parent fixture should be writable");
        fs::write(&child, session("child", "Delegated task"))
            .expect("child fixture should be writable");
        fs::write(&legacy, session("legacy", "Independent nested discussion"))
            .expect("legacy fixture should be writable");

        let scan = scan_sessions(&root).expect("sessions should be scannable");
        assert!(scan.warnings.is_empty());
        let sessions = scan.sessions;
        assert_eq!(sessions.len(), 2);
        assert!(sessions.iter().any(|session| session.id == "parent"));
        assert!(sessions.iter().any(|session| session.id == "legacy"));
        assert!(!sessions.iter().any(|session| session.id == "child"));

        fs::remove_dir_all(root).expect("fixture root should be removable");
    }

    #[test]
    fn title_slot_is_fixed_width() {
        let line = serialize_title_slot("Hello", Some("user"), "2026-07-19T00:00:00Z").unwrap();
        assert_eq!(line.len(), 256);
        assert!(line.ends_with('\n'));
    }

    #[test]
    fn atomic_session_write_replaces_or_preserves_destination() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-atomic-session-{}-{nonce}",
            std::process::id()
        ));
        let destination = root.join("session.jsonl");
        fs::create_dir_all(&root).expect("fixture directory should be writable");
        fs::write(&destination, b"old\n").expect("fixture should be writable");

        let failed = atomic_write_file_with(&destination, b"broken\n", |_temporary, _target| {
            Err(io::Error::other("injected replace failure"))
        });
        assert!(failed.is_err());
        assert_eq!(
            fs::read(&destination).expect("old file should remain"),
            b"old\n"
        );
        assert_eq!(
            fs::read_dir(&root)
                .expect("fixture directory should be readable")
                .count(),
            1
        );

        atomic_write_file(&destination, b"new\n").expect("atomic replacement should succeed");
        assert_eq!(
            fs::read(&destination).expect("new file should be readable"),
            b"new\n"
        );
        fs::remove_dir_all(&root).expect("fixture directory should be removable");
    }

    #[cfg(windows)]
    #[test]
    fn private_atomic_write_installs_protected_windows_dacl() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-private-acl-{}-{nonce}",
            std::process::id()
        ));
        let destination = root.join("settings.json");
        fs::create_dir_all(&root).expect("fixture directory should be writable");

        atomic_write_private_file(&destination, b"private")
            .expect("private atomic write should succeed");
        assert_eq!(
            super::windows_private_acl_summary(&root).expect("directory DACL should be readable"),
            (true, 3, true, true, true)
        );
        assert_eq!(
            super::windows_private_acl_summary(&destination).expect("file DACL should be readable"),
            (true, 3, true, true, true)
        );
        fs::remove_dir_all(root).expect("fixture directory should be removable");
    }

    #[cfg(unix)]
    #[test]
    fn private_atomic_write_sets_unix_directory_and_file_modes() {
        use std::os::unix::fs::PermissionsExt;

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-private-mode-{}-{nonce}",
            std::process::id()
        ));
        let destination = root.join("settings.json");
        fs::create_dir_all(&root).expect("fixture directory should be writable");

        atomic_write_private_file(&destination, b"private")
            .expect("private atomic write should succeed");
        assert_eq!(
            fs::metadata(&root)
                .expect("private directory metadata should be readable")
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
        assert_eq!(
            fs::metadata(&destination)
                .expect("private file metadata should be readable")
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
        fs::remove_dir_all(root).expect("fixture directory should be removable");
    }

    #[test]
    fn codex_discovery_reads_only_bounded_prefix() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "omp-desktop-codex-prefix-{}-{nonce}.jsonl",
            std::process::id()
        ));
        let mut contents = String::new();
        for index in 0..(CODEX_DISCOVERY_MAX_LINES + 20) {
            contents.push_str(&format!(
                "{{\"type\":\"session_meta\",\"payload\":{{\"id\":\"session-{index}\"}}}}\n"
            ));
        }
        contents.push_str(&"x".repeat(CODEX_DISCOVERY_MAX_BYTES));
        fs::write(&path, contents).expect("fixture should be writable");

        let prefix = read_codex_discovery_prefix(&path).expect("prefix should be readable");
        fs::remove_file(&path).expect("fixture should be removable");

        assert_eq!(prefix.lines().count(), CODEX_DISCOVERY_MAX_LINES);
        assert!(prefix.len() <= CODEX_DISCOVERY_MAX_BYTES);
    }

    #[test]
    fn encode_absolute_windows_path() {
        let name = encode_session_dir_name(r"D:\Projects\OMP");
        assert!(name.starts_with("--") || name.starts_with('-'));
        assert!(!name.contains('?'));
    }

    #[test]
    fn encode_relative_session_dir_name_home_prefix() {
        // Unix-style relative path
        assert_eq!(
            encode_relative_session_dir_name("-", "Projects/omp"),
            "-Projects-omp"
        );
        // Windows-style relative path
        assert_eq!(
            encode_relative_session_dir_name("-", "Projects\\omp"),
            "-Projects-omp"
        );
        // Relative path that is empty (home itself) → prefix stripped of trailing dash
        assert_eq!(encode_relative_session_dir_name("-", ""), "");
    }

    #[test]
    fn encode_relative_session_dir_name_tmp_prefix() {
        assert_eq!(
            encode_relative_session_dir_name("-tmp", "subdir"),
            "-tmp-subdir"
        );
        // Prefix without trailing dash gets a dash inserted
        assert_eq!(encode_relative_session_dir_name("-tmp", "a/b"), "-tmp-a-b");
    }

    #[test]
    fn encode_absolute_path_uses_double_dash_wrapper() {
        // Exercise the fallback (non-home, non-temp) path deterministically.
        // The function strips leading slashes/backslashes and replaces separators with `-`.
        let name = encode_session_dir_name("/absolute/unix/path");
        assert_eq!(name, "--absolute-unix-path--");
    }

    #[test]
    fn runtime_snapshot_uses_the_last_complete_record_even_with_an_empty_tail() {
        let mut regions = super::TranscriptRegions {
            file_size_at_open: 4 * 1024 * 1024,
            prefix: b"header\nmodel\n".to_vec(),
            tail: Vec::new(),
            tail_record_start: 4 * 1024 * 1024,
            truncated: true,
            tail_reaches_end: true,
            whole_file_stamp_stable: false,
        };
        assert_eq!(super::transcript_snapshot_end(&regions), 13);
        regions.tail.extend_from_slice(b"change\npartial");
        regions.file_size_at_open = regions.tail_record_start + regions.tail.len() as u64;
        assert_eq!(
            super::transcript_snapshot_end(&regions),
            regions.tail_record_start + 7
        );
    }

    #[test]
    fn fallback_effort_gap_keeps_the_restored_model_in_short_history() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("session.jsonl");
        let rows = [
            r#"{"type":"session","id":"s0","version":3,"cwd":"/synthetic","timestamp":"2026-01-01T00:00:00Z"}"#,
            r#"{"type":"model_change","id":"h","parentId":null,"role":"fallback","model":"test/other","resolvedModelIsFallback":true}"#,
            r#"{"type":"thinking_level_change","id":"t","parentId":"h","thinkingLevel":"high","configured":"high"}"#,
            r#"{"type":"model_change","id":"r","parentId":"t","role":"fallback","model":"test/primary","resolvedModelIsFallback":false}"#,
            r#"{"type":"thinking_level_change","id":"m","parentId":"r","thinkingLevel":"medium","configured":"auto"}"#,
        ];
        for (len, level, configured) in [(4, None, None), (5, Some("medium"), Some("auto"))] {
            fs::write(&path, format!("{}\n", rows[..len].join("\n"))).unwrap();
            let summary = super::read_session_summary(&path, &mut path_key)
                .unwrap()
                .unwrap()
                .summary;
            assert_eq!(summary.model.as_deref(), Some("test/primary"));
            assert_eq!(summary.thinking_level.as_deref(), level);
            assert_eq!(summary.configured_thinking_level.as_deref(), configured);
            assert!(!summary.thinking_reset);
            assert_eq!(summary.historical_retry_effort, level.is_none());
        }
    }

    #[test]
    fn fallback_return_restores_short_history_without_promoting_a_retry() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("session.jsonl");
        for (fields, expected) in [
            (
                r#""role":"fallback","resolvedModelIsFallback":false"#,
                "test/new",
            ),
            (r#""role":"fallback""#, "test/old"),
            (r#""resolvedModelIsFallback":true"#, "test/old"),
            (
                r#""resolvedModelIsFallback":false,"fallback":{}"#,
                "test/old",
            ),
        ] {
            fs::write(&path, format!(concat!(
                "{{\"type\":\"session\",\"id\":\"s0\",\"version\":3,\"cwd\":\"/synthetic\",\"timestamp\":\"2026-01-01T00:00:00Z\"}}\n",
                "{{\"type\":\"model_change\",\"id\":\"p\",\"parentId\":null,\"model\":\"test/old\"}}\n",
                "{{\"type\":\"model_change\",\"id\":\"m\",\"parentId\":\"p\",\"model\":\"test/new\",{}}}\n",
                "{{\"type\":\"thinking_level_change\",\"id\":\"t\",\"parentId\":\"m\",\"thinkingLevel\":\"high\"}}\n"
            ), fields)).unwrap();
            let summary = super::read_session_summary(&path, &mut path_key)
                .unwrap()
                .unwrap()
                .summary;
            assert_eq!(summary.model.as_deref(), Some(expected), "{fields}");
            assert_eq!(summary.historical_retry_effort, expected == "test/old");
        }
    }

    #[test]
    fn short_session_keeps_archived_effort_but_marks_only_a_direct_retry_hop() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("session.jsonl");
        let primary = r#"{"type":"model_change","id":"p","parentId":null,"model":"test/primary"}"#;
        let hop = r#"{"type":"model_change","id":"h","parentId":"p","role":"fallback","model":"test/other","resolvedModelIsFallback":true}"#;
        let high = r#"{"type":"thinking_level_change","id":"t","parentId":"h","thinkingLevel":"high","configured":"high"}"#;
        let low = r#"{"type":"thinking_level_change","id":"l","parentId":"t","thinkingLevel":"low","configured":"low"}"#;
        let second = r#"{"type":"model_change","id":"s","parentId":"l","role":"fallback","model":"test/third","resolvedModelIsFallback":true}"#;
        let max = r#"{"type":"thinking_level_change","id":"m","parentId":"s","thinkingLevel":"max","configured":"max"}"#;
        let other_branch = r#"{"type":"thinking_level_change","id":"other","parentId":"p","thinkingLevel":"medium","configured":"medium"}"#;
        let side = r#"{"type":"message","id":"side","parentId":"p","message":{"role":"user","content":"branch"}}"#;
        let side_choice = r#"{"type":"thinking_level_change","id":"choice","parentId":"side","thinkingLevel":"medium","configured":"medium"}"#;
        for (rows, expected, marker) in [
            (vec![primary, hop, high], "high", true),
            (vec![primary, hop, side, high], "high", true),
            (vec![primary, hop, side, side_choice], "medium", false),
            (vec![primary, hop, high, low], "low", false),
            (vec![primary, hop, high, low, second, max], "max", true),
            (vec![primary, hop, other_branch], "medium", false),
            (vec![primary, other_branch], "medium", false),
        ] {
            let bytes = format!(
                "{{\"type\":\"session\",\"id\":\"s0\",\"version\":3,\"cwd\":\"/synthetic\",\"timestamp\":\"2026-01-01T00:00:00Z\"}}\n{}\n",
                rows.join("\n")
            );
            fs::write(&path, &bytes).unwrap();
            let summary = super::read_session_summary(&path, &mut path_key)
                .unwrap()
                .unwrap()
                .summary;
            assert_eq!(summary.configured_thinking_level.as_deref(), Some(expected));
            assert_eq!(summary.historical_retry_effort, marker);
            assert!(!summary.selection_truncated);
            assert_eq!(fs::read(&path).unwrap(), bytes.as_bytes());
        }
    }

    #[test]
    fn session_parser_reads_latest_runtime_state() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "omp-desktop-session-{}-{nonce}.jsonl",
            std::process::id()
        ));
        let mut contents = concat!(
            r#"{"type":"title","v":1,"title":"Resume this work","updatedAt":"2026-07-18T10:00:00Z","pad":""}"#,
            "\n",
            r#"{"type":"session","version":3,"id":"session-id","timestamp":"2026-07-18T10:00:00Z","cwd":"/tmp/project"}"#,
            "\n",
            r#"{"type":"model_change","model":"provider/initial"}"#,
            "\n"
        )
        .to_owned();
        for index in 0..16 {
            contents.push_str(&format!(
                "{{\"type\":\"custom_message\",\"content\":\"filler-{index}\"}}\n"
            ));
        }
        contents.push_str(concat!(
            r#"{"type":"model_change","model":"provider/latest"}"#,
            "\n",
            r#"{"type":"thinking_level_change","thinkingLevel":"xhigh","configured":"auto"}"#,
            "\n",
            r#"{"type":"model_change","model":"provider/fallback","role":"fallback"}"#,
            "\n",
            r#"{"type":"custom","customType":"primary_provider_pin","data":{"pinned":true}}"#,
            "\n"
        ));
        fs::write(&path, contents).expect("fixture should be writable");

        let mut session = parse_session(&path)
            .expect("fixture should be readable")
            .expect("fixture should contain a session header");

        assert_eq!(session.id, "session-id");
        assert_eq!(session.title, "Resume this work");
        assert_eq!(session.cwd, "/tmp/project");
        assert_eq!(session.created_at, "2026-07-18T10:00:00Z");
        assert_eq!(session.model.as_deref(), Some("provider/latest"));
        assert_eq!(session.thinking_level.as_deref(), Some("xhigh"));
        assert_eq!(session.configured_thinking_level.as_deref(), Some("auto"));
        assert!(!session.thinking_reset);
        assert!(!session.primary_provider_pinned);

        let pins = BTreeSet::from([path_key(path.to_string_lossy().as_ref())]);
        apply_session_primary_provider_pin(&mut session, &pins);
        assert!(session.primary_provider_pinned);
        assert!(session.updated_at > 0);
        let mut contents = fs::read_to_string(&path).expect("fixture should be readable");
        contents.push_str(concat!(
            r#"{"type":"thinking_level_change","thinkingLevel":null,"configured":null}"#,
            "\n",
            r#"{"type":"thinking_level_change"}"#,
            "\n"
        ));
        fs::write(&path, contents).expect("fixture should be writable");
        let reset = parse_session(&path)
            .expect("fixture should be readable")
            .expect("fixture should contain a session header");
        assert!(reset.thinking_level.is_none());
        assert!(reset.configured_thinking_level.is_none());
        assert!(reset.thinking_reset);
        assert_eq!(
            reset.runtime_snapshot_end,
            Some(fs::metadata(&path).expect("fixture metadata").len())
        );
        fs::remove_file(&path).expect("fixture should be removable");
    }

    #[test]
    fn compact_dialogue_prefilter_preserves_summary_and_history_errors() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-compact-summary-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir(&root).expect("fixture root");
        let path = root.join("session.jsonl");
        let original = concat!(
            r#"{"type":"session","id":"fixture","cwd":"/private/project"}"#,
            "\n",
            r#"{"type":"message","message":{"role":"assistant","content":"first blank context"}}"#,
            "\n",
            r#"{"type":"message","message":{"role":"user","content":"first saved prompt"}}"#,
            "\n",
            r#"{"type":"custom_message","message":{"role":"user","content":"later prompt"}}"#,
            "\n",
            r#"{"type":"message","message":{"role":"assistant","content":"later words"}}"#,
            "\n",
            r#"{"type":"message","message":{"role":"user","content":"corrupt body""#,
            "\n",
            r#"{"type":"message","type":"title_change","title":"not a title"}"#,
            "\n",
            r#"{"type":"model_\u0063hange","model":"fixture/latest"}"#,
            "\n",
            r#"{"type":"thinking_level_change","thinkingLevel":"high","configured":"auto"}"#,
            "\n",
        );
        let parse = |text| {
            fs::write(&path, text).expect("write fixture");
            let summary = parse_session_with_names(&path, &HashMap::new())
                .expect("read summary")
                .expect("known session");
            assert!(summary.has_messages);
            assert_eq!(summary.title, "first saved prompt");
            assert_eq!(summary.model.as_deref(), Some("fixture/latest"));
            assert_eq!(summary.thinking_level.as_deref(), Some("high"));
            assert_eq!(summary.configured_thinking_level.as_deref(), Some("auto"));
            let mut comparable = serde_json::to_value(summary).unwrap();
            comparable.as_object_mut().unwrap().remove("updatedAt");
            comparable
        };
        let compact = parse(original);
        let full_parse_input = original.replace(r#"{"type":"#, r#"{ "type":"#);
        assert_eq!(parse(&full_parse_input), compact);

        fs::write(&path, original).expect("write compact fixture");
        let history = read_session_transcript(path.to_str().unwrap(), &root).expect("read history");
        assert_eq!(history.malformed_records, 1);
        assert!(history
            .entries
            .iter()
            .any(|entry| entry.text.contains("later words")));
        fs::remove_dir_all(root).expect("cleanup");
    }

    #[test]
    fn session_summary_cache_projects_current_codex_titles_without_region_reads() {
        // Scans evict entries outside their own root. Keep this direct cache series together.
        let _guard = IMPORT_TRANSACTION_LOCK
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let root = tempfile::tempdir().unwrap();
        let mut names = HashMap::from([("other".to_owned(), "Alpha".to_owned())]);
        let mut paths = Vec::new();
        for (index, (parent, header, slot)) in [
            ("codex:linked", " ", ""),
            ("codex:linked", "Local", " "),
            ("codex:linked", "Ignored", "# AGENTS.md instructions"),
            ("codex:linked ", "", ""),
            ("", "", ""),
        ]
        .iter()
        .enumerate()
        {
            let path = root.path().join(format!("{index}.jsonl"));
            let session = serde_json::json!({"type":"session","id":"fixture","cwd":root.path(),"parentSession":parent,"title":header});
            let title = serde_json::json!({"type":"title","title":slot});
            fs::write(&path, format!("{title}\n{session}\n{{\"type\":\"message\",\"message\":{{\"role\":\"user\",\"content\":\"Fallback\"}}}}\n")).unwrap();
            paths.push(path);
        }
        let check = |names: &HashMap<String, String>, linked: &str| {
            let stamp = super::thread_names_stamp(names);
            for (path, expected) in paths
                .iter()
                .zip([linked, "Local", linked, "Fallback", "Fallback"])
            {
                let session = super::parse_session_cached(path, names, stamp)
                    .unwrap()
                    .unwrap();
                assert_eq!(session.title, expected, "{}", path.display());
            }
        };
        let before = super::TEST_TRANSCRIPT_REGION_READS.get();
        check(&names, "Fallback");
        let warm = super::TEST_TRANSCRIPT_REGION_READS.get();
        assert_eq!(warm - before, paths.len());
        names.insert("other".into(), "Beta".into());
        check(&names, "Fallback");
        assert_eq!(
            super::TEST_TRANSCRIPT_REGION_READS.get(),
            warm,
            "unrelated rename"
        );
        names.insert("linked".into(), "One".into());
        check(&names, "One");
        names.insert("linked".into(), "Two".into());
        check(&names, "Two");
        names.remove("linked");
        check(&names, "Fallback");
        assert_eq!(super::TEST_TRANSCRIPT_REGION_READS.get(), warm);
    }

    #[cfg(unix)]
    #[test]
    fn session_summary_cache_refreshes_path_identity_on_index_change() {
        use std::os::unix::fs::symlink;

        let _guard = IMPORT_TRANSACTION_LOCK
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let root = tempfile::tempdir().unwrap();
        let alias = root.path().join("alias");
        let target = root.path().join("project");
        fs::create_dir(&target).unwrap();
        symlink(root.path(), &alias).unwrap();
        let path = root.path().join("session.jsonl");
        let header = serde_json::json!({"type":"session","id":"fixture","cwd":alias});
        fs::write(&path, format!("{header}\n")).unwrap();
        let read = |path: &Path, names: &HashMap<String, String>| {
            super::parse_session_cached(path, names, super::thread_names_stamp(names))
                .unwrap()
                .unwrap()
        };
        let first = read(&path, &HashMap::new());
        assert_eq!(first.project_key, path_key(root.path().to_str().unwrap()));
        let warm = super::TEST_TRANSCRIPT_REGION_READS.get();
        fs::remove_file(alias.as_path()).unwrap();
        symlink(&target, &alias).unwrap();
        let names = HashMap::from([("other".into(), "New".into())]);
        let spelling = root.path().join(".").join("session.jsonl");
        for _ in 0..2 {
            let hit = read(&spelling, &names);
            assert_eq!(hit.project_key, path_key(target.to_str().unwrap()));
            assert_eq!(hit.file_path, spelling.to_str().unwrap());
        }
        assert_eq!(super::TEST_TRANSCRIPT_REGION_READS.get(), warm);
    }

    #[cfg(unix)]
    #[test]
    fn session_summary_cache_refreshes_path_identity_without_index_change() {
        use std::os::unix::fs::symlink;

        let _guard = super::lock_session_cache_for_test();
        let _names = IsolatedCodexThreadNames::new();
        let root = tempfile::tempdir().unwrap();
        let alias = root.path().join("alias");
        let project_a = root.path().join("project-a");
        let project_b = root.path().join("project-b");
        fs::create_dir(&project_a).unwrap();
        fs::create_dir(&project_b).unwrap();
        symlink(&project_a, &alias).unwrap();
        let path = root.path().join("session.jsonl");
        let header = serde_json::json!({
            "type":"session", "version":3, "id":"fixture",
            "timestamp":"2026-11-29T15:00:00.000Z", "cwd":alias
        });
        let original = format!("{header}\n{{\"type\":\"message\",\"message\":{{\"role\":\"user\",\"content\":\"Synthetic\"}}}}\n");
        fs::write(&path, &original).unwrap();
        let stamp = super::session_file_stamp(&path).unwrap();
        let first = parse_session(&path).unwrap().unwrap();
        assert_eq!(first.project_key, path_key(project_a.to_str().unwrap()));
        assert_eq!(first.cwd, alias.to_str().unwrap());
        let warm = super::TEST_TRANSCRIPT_REGION_READS.get();
        fs::remove_file(&alias).unwrap();
        symlink(&project_b, &alias).unwrap();
        assert!(super::session_file_stamp(&path).unwrap() == stamp);
        assert!(super::load_codex_thread_names().titles.is_empty());
        let expected = path_key(project_b.to_str().unwrap());
        assert_eq!(path_key(alias.to_str().unwrap()), expected);
        // An uncached parse has always used the current alias target.
        let fresh = parse_session_with_names(&path, &HashMap::new())
            .unwrap()
            .unwrap();
        assert_eq!(fresh.project_key, expected);
        let fresh_reads = super::TEST_TRANSCRIPT_REGION_READS.get();
        assert_eq!(fresh_reads, warm + 1);
        let cached = parse_session(&path).unwrap().unwrap();
        assert_eq!(
            cached.project_key, expected,
            "warm summary must use current cwd identity"
        );
        assert_eq!(cached.cwd, first.cwd);
        assert_eq!(cached.file_path, first.file_path);
        assert_eq!(cached.title, first.title);
        assert_eq!(super::TEST_TRANSCRIPT_REGION_READS.get(), fresh_reads);
        let settings = AppSettings {
            recent_workspaces: vec![alias.to_str().unwrap().to_owned()],
            ..AppSettings::default()
        };
        let workspaces = build_workspaces(&[cached], &settings);
        assert_eq!(workspaces.len(), 1);
        assert_eq!(workspaces[0].key, expected);
        assert_eq!(workspaces[0].session_count, 1);
        assert_eq!(fs::read(&path).unwrap(), original.as_bytes());
        assert!(super::session_file_stamp(&path).unwrap() == stamp);
    }

    #[cfg(unix)]
    #[test]
    fn session_summary_cache_scan_resolves_each_literal_cwd_once_per_scan() {
        use std::os::unix::fs::symlink;

        let _names = IsolatedCodexThreadNames::new();
        let root = tempfile::tempdir().unwrap();
        let sessions = root.path().join("sessions");
        let alias = root.path().join("alias");
        let project_a = root.path().join("project-a");
        let project_b = root.path().join("project-b");
        for directory in [&sessions, &project_a, &project_b] {
            fs::create_dir(directory).unwrap();
        }
        symlink(&project_a, &alias).unwrap();
        let a = path_key(project_a.to_str().unwrap());
        let b = path_key(project_b.to_str().unwrap());
        for index in 0..320 {
            let cwd = if index == 319 { &project_b } else { &alias };
            let header = serde_json::json!({
                "type":"session", "version":3, "id":format!("fixture-{index}"),
                "timestamp":"2026-11-29T15:00:00.000Z", "cwd":cwd
            });
            fs::write(
                sessions.join(format!("{index}.jsonl")),
                format!("{header}\n"),
            )
            .unwrap();
        }
        let count = || super::TEST_SCAN_PROJECT_KEY_RESOLUTIONS.get();
        let reads = || super::TEST_TRANSCRIPT_REGION_READS.get();
        let before = count();
        let reads_before = reads();
        let first = super::scan_sessions_with_mode(&sessions, false).unwrap();
        assert_eq!(first.sessions.len(), 320);
        assert!(first.warnings.is_empty());
        assert_eq!(
            first
                .sessions
                .iter()
                .filter(|row| row.project_key == a)
                .count(),
            319
        );
        assert_eq!(
            first
                .sessions
                .iter()
                .filter(|row| row.project_key == b)
                .count(),
            1
        );
        assert_eq!(count() - before, 2);
        let first_reads = reads() - reads_before;
        fs::remove_file(&alias).unwrap();
        symlink(&project_b, &alias).unwrap();
        let reads_after_first = reads();
        let second = super::scan_sessions_with_mode(&sessions, false).unwrap();
        assert_eq!(second.sessions.len(), 320);
        assert!(second.warnings.is_empty());
        assert!(second.sessions.iter().all(|row| row.project_key == b));
        assert_eq!(count() - before, 4);
        // Other test threads can evict cache entries between scans. Do not
        // require warm region-read counts here; direct locked cache tests do.
        println!("scan project-key resolutions: 2 + 2 for 320 + 320 rows; region reads: {first_reads} + {}", reads() - reads_after_first);
    }

    #[test]
    fn session_summary_cache_does_not_retain_oversized_codex_keys() {
        let _guard = IMPORT_TRANSACTION_LOCK
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let root = tempfile::tempdir().unwrap();
        let id = "k".repeat(1025);
        let names = HashMap::from([
            (id.clone(), "Exact".into()),
            (id[..1024].to_owned(), "Wrong".into()),
        ]);
        let stamp = super::thread_names_stamp(&names);
        for (title, expected, reads) in [("", "Exact", 2), ("Local", "Local", 1)] {
            let path = root.path().join(format!("{expected}.jsonl"));
            let header = serde_json::json!({"type":"session","id":"fixture","cwd":root.path(),"title":title,"parentSession":format!("codex:{id}")});
            fs::write(&path, format!("{header}\n")).unwrap();
            let before = super::TEST_TRANSCRIPT_REGION_READS.get();
            for _ in 0..2 {
                let summary = super::parse_session_cached(&path, &names, stamp)
                    .unwrap()
                    .unwrap();
                assert_eq!(summary.title, expected);
            }
            assert_eq!(super::TEST_TRANSCRIPT_REGION_READS.get() - before, reads);
        }
    }

    #[test]
    fn session_summary_cache_late_path_refresh_cannot_overwrite_a_replacement() {
        let _guard = IMPORT_TRANSACTION_LOCK
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("session.jsonl");
        let names = HashMap::new();
        let stamp = super::thread_names_stamp(&names);
        let write = |id: &str| {
            let header = serde_json::json!({"type":"session","id":id,"cwd":root.path()});
            fs::write(&path, format!("{header}\n")).unwrap();
            let session = super::parse_session_cached(&path, &names, stamp)
                .unwrap()
                .unwrap();
            assert_eq!(session.id, id);
        };
        write("old");
        let pending = super::session_summary_cache().lock().unwrap()[&path].clone();
        write("replacement");
        // Finish a delayed hit after another caller has replaced the cache entry.
        pending.for_path(&path, stamp.wrapping_add(1), &mut path_key);
        let cache = super::session_summary_cache().lock().unwrap();
        assert_eq!(cache[&path].parsed.summary.id, "replacement");
        assert_eq!(cache[&path].thread_names_stamp, stamp);
    }

    #[cfg(windows)]
    #[test]
    fn session_summary_cache_still_opens_the_file_after_an_index_change() {
        use std::os::windows::fs::OpenOptionsExt;

        let _guard = IMPORT_TRANSACTION_LOCK
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("session.jsonl");
        let header = serde_json::json!({"type":"session","id":"fixture","cwd":root.path()});
        fs::write(&path, format!("{header}\n")).unwrap();
        let read =
            |names| super::parse_session_cached(&path, &names, super::thread_names_stamp(&names));
        read(HashMap::new()).unwrap().unwrap();
        let locked = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap();
        let names = HashMap::from([("other".into(), "New".into())]);
        assert!(read(names.clone()).is_err());
        drop(locked);
        assert_eq!(read(names).unwrap().unwrap().id, "fixture");
    }

    #[test]
    fn session_summary_cache_invalidates_after_file_change() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "omp-desktop-session-cache-{}-{nonce}.jsonl",
            std::process::id()
        ));
        let session_line = r#"{"type":"session","id":"cached-session","timestamp":"2026-07-18T10:00:00Z","cwd":"/tmp/project"}"#;
        fs::write(
            &path,
            format!("{{\"type\":\"title\",\"title\":\"First\"}}\n{session_line}\n"),
        )
        .expect("fixture should be writable");
        let first = parse_session(&path)
            .expect("fixture should be readable")
            .expect("fixture should contain a session header");

        let first_length = fs::metadata(&path).expect("fixture metadata").len();
        fs::write(
            &path,
            format!("{{\"type\":\"title\",\"title\":\"Updated cache title\"}}\n{session_line}\n"),
        )
        .expect("fixture should be rewritable");
        let updated = parse_session(&path)
            .expect("updated fixture should be readable")
            .expect("updated fixture should contain a session header");
        let cached = parse_session(&path)
            .expect("updated fixture should still be readable")
            .expect("updated fixture should be cached");
        let length = fs::metadata(&path).expect("fixture metadata").len();
        fs::remove_file(&path).expect("fixture should be removable");

        assert_eq!(first.title, "First");
        assert_eq!(updated.title, "Updated cache title");
        assert_eq!(first.file_size_bytes, Some(first_length));
        assert_eq!(updated.file_size_bytes, Some(length));
        assert_eq!(cached.file_size_bytes, Some(length));
    }

    #[test]
    fn reader_continued_respects_cli_whitespace() {
        use serde_json::json;

        let mut row = json!({"type":"message","id":"partial","message":{
            "role":"assistant","stopReason":"error","errorMessage":"stream closed",
            "retryRecovery":{"kind":"auto-retry","status":"continued","attempt":1},
            "content":[{"type":"text","text":"\u{0085}"}]
        }});
        let entry = super::transcript_entry_from_value(&row, 0).unwrap();
        assert_eq!(entry.text, "\u{0085}");
        assert_eq!(entry.dialogue_text.as_deref(), Some("\u{0085}"));
        assert_eq!(entry.category, TranscriptEntryCategory::Dialogue);
        assert_eq!(entry.answer_outcome, None);
        assert!(!super::is_completed_assistant_answer(&row));
        for (marker, text) in [
            ("continued", "\u{feff}"),
            ("superseded", "\u{0085}"),
            ("recovered", "\u{0085}"),
        ] {
            row["message"]["retryRecovery"]["status"] = json!(marker);
            row["message"]["content"][0]["text"] = json!(text);
            let entry = super::transcript_entry_from_value(&row, 0).unwrap();
            assert_eq!(entry.answer_outcome, Some(super::SavedAnswerOutcome::Error));
            assert!(!super::is_completed_assistant_answer(&row));
        }
    }

    #[test]
    fn session_answers_filter_completed_assistant_messages_and_keep_warnings() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-session-answers-{}-{nonce}",
            std::process::id()
        ));
        let path = root.join("project").join("session.jsonl");
        fs::create_dir_all(path.parent().expect("fixture parent should exist"))
            .expect("fixture directory should be writable");
        let mut file = fs::File::create(&path).expect("fixture should be writable");
        file.write_all(
            concat!(
                r#"{"type":"session","id":"answers","cwd":"/tmp/project"}"#,
                "\n",
                r#"{"type":"message","id":"continued","message":{"role":"assistant","stopReason":"error","errorMessage":"websocket closed (1006)","retryRecovery":{"kind":"auto-retry","status":"continued","attempt":1},"content":[{"type":"text","text":"First half"}]}}"#,
                "\n",
                r##"{"type":"message","id":"final","message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"# Answer\n\ncode"}]}}"##,
                "\n",
                r#"{"type":"message","id":"tool-stop","message":{"role":"assistant","stopReason":"stop","content":[{"type":"toolCall","name":"read"},{"type":"text","text":"tool turn"}]}}"#,
                "\n",
                r#"{"type":"message","id":"tool-reason","message":{"role":"assistant","stopReason":"toolUse","content":[{"type":"text","text":"tool turn"}]}}"#,
                "\n",
                r#"{"type":"message","id":"error","message":{"role":"assistant","stopReason":"error","content":[{"type":"text","text":"error"}]}}"#,
                "\n",
                r#"{"type":"message","id":"aborted","message":{"role":"assistant","stopReason":"aborted","content":[{"type":"text","text":"aborted"}]}}"#,
                "\n",
                r#"{"type":"message","id":"cancelled","message":{"role":"assistant","stopReason":"cancelled","content":[{"type":"text","text":"cancelled"}]}}"#,
                "\n",
                r#"{"type":"message","id":"length","message":{"role":"assistant","stopReason":"length","content":[{"type":"output_text","text":"length answer"}]}}"#,
                "\n",
                r#"{"type":"message","id":"end-turn","message":{"role":"assistant","stopReason":"endTurn","content":[{"type":"input_text","text":"end turn answer"}]}}"#,
                "\n",
                r#"{"type":"message","id":"legacy","message":{"role":"assistant","content":"legacy answer"}}"#,
                "\n",
                r#"{"type":"message","id":"flat","role":" ASSISTANT ","content":"flat legacy answer"}"#,
                "\n",
                r#"{"type":"message","id":"escaped-role","message":{"role":"ass\u0069stant","content":"escaped role answer"}}"#,
                "\n",
                r#"{"type":"message","id":"nested-tool","role":"assistant","message":{"role":"toolResult","content":"not dialogue","details":{"role":"assistant"}}}"#,
                "\n",
                r#"{"type":"message","id":"non-string-role","message":{"role":{"value":"assistant"},"content":"not dialogue"}}"#,
                "\n",
                r#"{"type":"message","id":"legacy-tool","message":{"role":"assistant","content":[{"type":"tool_use","name":"read"},{"type":"text","text":"legacy tool"}]}}"#,
                "\n",
                r#"{"type":"message","id":"thinking","message":{"role":"assistant","stopReason":"stop","content":[{"type":"thinking","thinking":"private reasoning"}]}}"#,
                "\n",
                r#"{"type":"message","id":"malformed-tool","message":{"role":"toolResult","content":"\uD800"}}"#,
                "\n",
                "{malformed}\n",
                r#"{"type":"message","id":"partial","message":{"role":"assistant","stopReason":"stop","content":"incomplete"}"#,
            )
            .as_bytes(),
        )
        .expect("fixture should be writable");
        drop(file);

        let transcript = read_session_answers(path.to_string_lossy().as_ref(), &root)
            .expect("answers should be readable");
        assert_eq!(transcript.session.id, "answers");
        assert_eq!(
            transcript
                .entries
                .iter()
                .map(|entry| entry.id.as_str())
                .collect::<Vec<_>>(),
            [
                "final",
                "length",
                "end-turn",
                "legacy",
                "flat",
                "escaped-role"
            ]
        );
        assert_eq!(
            transcript.entries[0].dialogue_text.as_deref(),
            Some("# Answer\n\ncode")
        );
        assert_eq!(
            transcript.entries[1].answer_outcome,
            Some(super::SavedAnswerOutcome::Limit)
        );
        assert_eq!(transcript.entries[0].answer_outcome, None);
        let all = read_session_transcript(path.to_string_lossy().as_ref(), &root)
            .expect("full transcript should be readable");
        let outcome = |id| {
            all.entries
                .iter()
                .find(|entry| entry.id == id)
                .and_then(|entry| entry.answer_outcome)
        };
        assert_eq!(
            outcome("aborted"),
            Some(super::SavedAnswerOutcome::Interrupted)
        );
        assert_eq!(
            outcome("cancelled"),
            Some(super::SavedAnswerOutcome::Interrupted)
        );
        assert_eq!(outcome("error"), Some(super::SavedAnswerOutcome::Error));
        let partial_index = all
            .entries
            .iter()
            .position(|row| row.id == "continued")
            .unwrap();
        let partial = &all.entries[partial_index];
        assert_eq!(partial.dialogue_text.as_deref(), Some("First half"));
        assert_eq!(partial.answer_outcome, None);
        assert_eq!(all.entries[partial_index + 1].id, "final");
        assert_eq!(outcome("legacy"), None);
        let unmarked = serde_json::to_value(&transcript.entries[0]).unwrap();
        assert!(unmarked.get("answerOutcome").is_none());
        let marked = serde_json::to_value(&transcript.entries[1]).unwrap();
        assert_eq!(
            marked
                .get("answerOutcome")
                .and_then(serde_json::Value::as_str),
            Some("limit")
        );
        assert_eq!(transcript.malformed_records, 2);
        assert!(transcript.incomplete_last_record);
        assert!(!transcript.truncated);

        fs::remove_dir_all(root).expect("fixture root should be removable");
    }

    #[test]
    fn transcript_omp_labels_resolve_renames_and_clears_only_for_unambiguous_dialogue() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-transcript-bookmarks-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("fixture directory should be writable");
        let path = root.join("session.jsonl");
        let contents = [
            r#"{"type":"session","id":"transcript-1","cwd":"/synthetic/project","timestamp":"2026-11-30T00:00:00.000Z"}"#,
            r#"{"type":"message","message":{"role":"user","content":"legacy"}}"#,
            r#"{"type":"message","id":"request","message":{"role":"user","content":"Request"}}"#,
            r#"{"type":"message","id":"answer","message":{"role":"assistant","content":"Answer"}}"#,
            r#"{"type":"message","id":"cleared","message":{"role":"assistant","content":"Cleared"}}"#,
            r#"{"type":"message","id":"empty","message":{"role":"assistant","content":"Empty"}}"#,
            r#"{"type":"message","id":"ambiguous","message":{"role":"assistant","content":"Ambiguous"}}"#,
            r#"{"type":"hidden","id":"ambiguous"}"#,
            r#"{"type":"model_change","id":"service","model":"test/model"}"#,
            r#"{"type":"label","id":"label-1","targetId":"answer","label":"Original"}"#,
            r#"{"type":"label","id":"label-2","targetId":"request","label":"Plan"}"#,
            r#"{"type":"label","id":"label-3","targetId":"answer","label":"Review result"}"#,
            r#"{"type":"label","id":"label-4","targetId":"cleared","label":"Old"}"#,
            r#"{"type":"label","id":"label-5","targetId":"cleared"}"#,
            r#"{"type":"label","id":"label-6","targetId":"empty","label":"Old"}"#,
            r#"{"type":"label","id":"label-7","targetId":"empty","label":""}"#,
            r#"{"type":"label","id":"label-8","targetId":"ambiguous","label":"Wrong"}"#,
            r#"{"type":"label","id":"label-9","targetId":"service","label":"Not dialogue"}"#,
            r#"{"type":"label","id":"label-10","targetId":"missing","label":"Not available"}"#,
            r#"{"type":"label","id":"label-11","targetId":"transcript-1","label":"Not the legacy message"}"#,
        ]
        .join("
");
        fs::write(&path, &contents).expect("fixture should be writable");
        let path_arg = path.to_string_lossy();

        let transcript = read_session_transcript(&path_arg, &root).expect("full read");
        let bookmarks = transcript.omp_labels.expect("complete bookmark snapshot");
        assert!(!bookmarks.limited);
        assert_eq!(
            bookmarks
                .items
                .iter()
                .map(|item| (item.entry_id.as_str(), item.label.as_str()))
                .collect::<Vec<_>>(),
            [("request", "Plan"), ("answer", "Review result")]
        );
        assert!(transcript
            .entries
            .iter()
            .all(|entry| entry.kind.as_deref() != Some("label")));
        let slot_json = r#"{"type":"title","v":1,"title":"","updatedAt":"","pad":""}"#;
        let slot = serialize_title_slot("", None, "").expect("make physical title slot");
        let physical_contents = format!("{slot}{contents}");
        fs::write(&path, &physical_contents).expect("write official title slot");
        let titled = read_session_transcript(&path_arg, &root).expect("title-slot file readable");
        let titled_labels = titled
            .omp_labels
            .expect("labels after the physical title slot");
        assert_eq!(titled_labels.items.len(), 2);
        assert!(titled
            .entries
            .iter()
            .any(|entry| entry.bookmarkable && entry.id == "answer"));

        for preamble in [
            format!("{slot_json}\n"),
            format!("{slot}\n"),
            format!("{slot}{slot}"),
            slot.replace(r#""v":1"#, r#""v":2"#),
        ] {
            fs::write(&path, format!("{preamble}{contents}")).expect("write rejected preamble");
            let unbound =
                read_session_transcript(&path_arg, &root).expect("history still readable");
            assert!(unbound.omp_labels.is_none());
            assert!(unbound.entries.iter().all(|entry| !entry.bookmarkable));
        }
        fs::write(&path, &contents).expect("restore original fixture");
        assert!(read_session_answers(&path_arg, &root)
            .expect("answers read")
            .omp_labels
            .is_none());
        let truncated =
            read_session_transcript_with_limits(&path_arg, &root, 400, 400).expect("partial read");
        assert!(truncated.truncated);
        assert!(truncated.omp_labels.is_none());

        for suffix in [
            "
{bad record}
",
            "
{incomplete",
        ] {
            fs::write(&path, format!("{contents}{suffix}")).expect("rewrite fixture");
            let incomplete = read_session_transcript(&path_arg, &root).expect("readable history");
            assert!(incomplete.malformed_records > 0 || incomplete.incomplete_last_record);
            assert!(incomplete.omp_labels.is_none());
        }
        fs::remove_dir_all(root).expect("fixture should be removable");
    }

    #[test]
    fn transcript_compaction_exposes_only_bounded_method_and_counter_metadata() {
        use serde_json::json;
        let mut value = json!({
            "type":"compaction", "id":"cmp", "timestamp":"2026-01-01T00:00:00Z",
            "summary":"DO_NOT_EXPOSE_SUMMARY", "shortSummary":"DO_NOT_EXPOSE_SHORT",
            "firstKeptEntryId":"DO_NOT_EXPOSE_KEPT_ID", "details":{"text":"DO_NOT_EXPOSE_DETAILS"},
            "preserveData":{"opaque":"DO_NOT_EXPOSE_REPLAY"}, "warning":"DO_NOT_EXPOSE_WARNING",
            "tokensBefore":510123, "tokensAfter":11000
        });
        let item = super::transcript_entry_from_value(&value, 1).unwrap();
        assert_eq!(item.category, TranscriptEntryCategory::Compaction);
        assert!(item.text.is_empty() && item.dialogue_text.is_none());
        assert_eq!(item.context_tokens_before, Some(510123));
        assert_eq!(item.context_tokens_after, Some(11000));
        assert!(item.compaction_method.is_none());
        for method in ["remote", "snapcompact", "handoff", "shake", "soft"] {
            value["method"] = json!(method);
            let record = super::transcript_entry_from_value(&value, 1).unwrap();
            assert_eq!(
                serde_json::to_value(record).unwrap()["compactionMethod"],
                method
            );
        }
        for invalid_method in [
            json!("DO_NOT_EXPOSE_METHOD"),
            json!({"method":"soft"}),
            json!(null),
        ] {
            value["method"] = invalid_method;
            let record = super::transcript_entry_from_value(&value, 1).unwrap();
            assert!(record.compaction_method.is_none());
            assert!(serde_json::to_value(record)
                .unwrap()
                .get("compactionMethod")
                .is_none());
        }
        assert!(!serde_json::to_string(&item)
            .unwrap()
            .contains("DO_NOT_EXPOSE"));
        assert!(!super::TranscriptEntryFilter::CompletedAnswers.allows(&value));

        value["tokensBefore"] = json!(0);
        value["tokensAfter"] = json!(-1);
        let item = super::transcript_entry_from_value(&value, 2).unwrap();
        assert!(item.context_tokens_before.is_none() && item.context_tokens_after.is_none());
        value["tokensBefore"] = json!(9007199254740992_u64);
        assert!(super::transcript_entry_from_value(&value, 3)
            .unwrap()
            .context_tokens_before
            .is_none());

        value["type"] = json!("branch_summary");
        assert!(super::transcript_entry_from_value(&value, 4).is_none());
        value["type"] = json!("compaction");
        value["firstKeptEntryId"] = json!("");
        let native_full_tail = super::transcript_entry_from_value(&value, 5).unwrap();
        assert_eq!(
            native_full_tail.category,
            TranscriptEntryCategory::Compaction
        );
        value["firstKeptEntryId"] = json!(null);
        assert!(super::transcript_entry_from_value(&value, 6).is_none());
    }

    #[test]
    fn transcript_shake_delta_exposes_only_validated_marker_metadata() {
        use serde_json::json;
        let mut value = json!({
            "type":"custom", "customType":"shake-delta-v1", "id":"delta", "parentId":"ancestor",
            "timestamp":"2027-01-01T00:00:00Z", "content":"DO_NOT_EXPOSE_CONTENT",
            "data":{
                "at":1798761600000_u64,
                "ops":[{"kind":"block","entryId":"DO_NOT_EXPOSE_ENTRY","replacement":"DO_NOT_EXPOSE_EDIT"}],
                "anchor":{"contextSnapshot":{"text":"DO_NOT_EXPOSE_ANCHOR"}},
                "marker":{
                    "method":"shake","trigger":"cold-resume","tokensBefore":128000,
                    "tokensAfter":64000,"tokensFreed":64000,"fallbackFrom":"spotlight",
                    "extra":"DO_NOT_EXPOSE_EXTRA"
                }
            }
        });
        let item = super::transcript_entry_from_value(&value, 4).unwrap();
        assert_eq!(item.id, "compaction-4-delta");
        assert_eq!(item.timestamp, "2027-01-01T00:00:00Z");
        assert_eq!(item.role, "system");
        assert_eq!(item.category, TranscriptEntryCategory::Compaction);
        assert!(item.text.is_empty() && item.dialogue_text.is_none() && !item.bookmarkable);
        assert_eq!(item.context_tokens_before, Some(128000));
        assert_eq!(item.context_tokens_after, Some(64000));
        let serialized = serde_json::to_value(&item).unwrap();
        assert_eq!(serialized["compactionMethod"], "shake");
        let serialized = serialized.to_string();
        assert!(!serialized.contains("DO_NOT_EXPOSE") && !serialized.contains("tokensFreed"));
        assert!(!super::TranscriptEntryFilter::CompletedAnswers.allows(&value));
        assert!(!super::TranscriptEntryFilter::ComparisonAnswers.allows(&value));

        for method in [
            "remote",
            "snapcompact",
            "handoff",
            "shake",
            "soft",
            "spotlight",
            "smolscan",
        ] {
            value["data"]["marker"]["method"] = json!(method);
            let item = super::transcript_entry_from_value(&value, 4).unwrap();
            let serialized = serde_json::to_value(item).unwrap();
            if matches!(method, "spotlight" | "smolscan") {
                assert!(serialized.get("compactionMethod").is_none());
            } else {
                assert_eq!(serialized["compactionMethod"], method);
            }
        }
        for trigger in ["idle-timer", "cold-resume", "model-switch", "shake"] {
            value["data"]["marker"]["trigger"] = json!(trigger);
            assert!(super::transcript_entry_from_value(&value, 4).is_some());
        }

        // A non-idle pass commonly records no after count, even with known savings.
        let marker = value["data"]["marker"].as_object_mut().unwrap();
        marker.remove("tokensAfter");
        marker.remove("fallbackFrom");
        marker.insert("tokensBefore".to_owned(), json!(0));
        let item = super::transcript_entry_from_value(&value, 4).unwrap();
        assert!(item.context_tokens_before.is_none() && item.context_tokens_after.is_none());
        value["data"]["marker"]["tokensBefore"] = json!(9007199254740991_u64);
        value["data"]["marker"]["tokensAfter"] = json!(0);
        let item = super::transcript_entry_from_value(&value, 4).unwrap();
        assert_eq!(item.context_tokens_before, Some(9007199254740991));
        assert!(item.context_tokens_after.is_none());
        value["data"]["marker"]["tokensBefore"] = json!(1.0);
        let item = super::transcript_entry_from_value(&value, 4).unwrap();
        assert_eq!(item.context_tokens_before, Some(1));
    }

    #[test]
    fn transcript_shake_delta_hides_markerless_and_invalid_exact_carriers() {
        use serde_json::json;
        let value = json!({
            "type":"custom", "customType":"shake-delta-v1", "id":"delta",
            "content":"opaque carrier text",
            "data":{
                "ops":[{"kind":"prune","entryId":"ancestor","notice":"opaque prune"}],
                "marker":{"method":"shake","trigger":"shake","tokensBefore":100}
            }
        });
        for data in [
            json!(null),
            json!([]),
            json!("opaque"),
            json!({"ops":[{"kind":"prune"}]}),
        ] {
            let mut candidate = value.clone();
            candidate["data"] = data;
            assert!(super::transcript_entry_from_value(&candidate, 1).is_none());
        }
        for marker in [json!(null), json!([]), json!("opaque"), json!({})] {
            let mut candidate = value.clone();
            candidate["data"]["marker"] = marker;
            assert!(super::transcript_entry_from_value(&candidate, 1).is_none());
        }
        for key in ["method", "trigger", "tokensBefore"] {
            let mut candidate = value.clone();
            candidate["data"]["marker"]
                .as_object_mut()
                .unwrap()
                .remove(key);
            assert!(super::transcript_entry_from_value(&candidate, 1).is_none());
        }
        for (key, invalid) in [
            ("method", json!("future-method")),
            ("trigger", json!("future-trigger")),
            ("fallbackFrom", json!("future-method")),
            ("fallbackFrom", json!(null)),
        ] {
            let mut candidate = value.clone();
            candidate["data"]["marker"][key] = invalid;
            assert!(super::transcript_entry_from_value(&candidate, 1).is_none());
        }
        for key in ["tokensBefore", "tokensAfter", "tokensFreed"] {
            for invalid in [
                json!(-1),
                json!(1.5),
                json!(9007199254740992_u64),
                json!("1"),
                json!(null),
                json!(true),
            ] {
                let mut candidate = value.clone();
                candidate["data"]["marker"][key] = invalid;
                assert!(super::transcript_entry_from_value(&candidate, 1).is_none());
            }
        }
        // Scope is exact: unrelated custom events and custom messages retain their text.
        for (kind, custom_type) in [
            ("custom", "shake-delta-v2"),
            ("custom_message", "shake-delta-v1"),
        ] {
            let mut candidate = value.clone();
            candidate["type"] = json!(kind);
            candidate["customType"] = json!(custom_type);
            let item = super::transcript_entry_from_value(&candidate, 1).unwrap();
            assert_eq!(item.category, TranscriptEntryCategory::Service);
            assert_eq!(item.text, "opaque carrier text");
        }
    }

    #[test]
    fn transcript_shake_delta_reader_keeps_original_dialogue_and_file_order() {
        let _names = IsolatedCodexThreadNames::new();
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-shake-transcript-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("session.jsonl");
        let rows = [
            r#"{"type":"session","version":3,"id":"shake-history","cwd":"/synthetic/project","timestamp":"2027-01-01T00:00:00Z"}"#,
            r#"{"type":"message","id":"user","parentId":null,"message":{"role":"user","content":"Original prompt"}}"#,
            r#"{"type":"custom","id":"first","parentId":"user","customType":"shake-delta-v1","data":{"at":1,"ops":[{"kind":"block","entryId":"user","replacement":"DO_NOT_EXPOSE_FIRST"}],"marker":{"method":"shake","trigger":"shake","tokensBefore":100,"tokensFreed":20}}}"#,
            r#"{"type":"custom","id":"prune","parentId":"first","customType":"shake-delta-v1","data":{"at":2,"ops":[{"kind":"prune","entryId":"user","notice":"DO_NOT_EXPOSE_PRUNE"}]}}"#,
            r#"{"type":"custom","id":"bad","parentId":"prune","customType":"shake-delta-v1","data":{"at":3,"ops":[{"kind":"block","replacement":"DO_NOT_EXPOSE_BAD"}],"marker":{"method":"shake","trigger":"shake","tokensBefore":"incorrect"}}}"#,
            r#"{"type":"compaction","id":"normal","parentId":"bad","summary":"DO_NOT_EXPOSE_SUMMARY","firstKeptEntryId":"user","tokensBefore":100,"tokensAfter":50,"method":"soft"}"#,
            r#"{"type":"custom","id":"other","parentId":"normal","customType":"other-service","data":{"label":"Unrelated service data"}}"#,
            r#"{"type":"custom","id":"last","parentId":"other","customType":"shake-delta-v1","data":{"at":4,"ops":[{"kind":"block","replacement":"DO_NOT_EXPOSE_LAST"}],"anchor":{"entryId":"DO_NOT_EXPOSE_ANCHOR"},"marker":{"method":"spotlight","trigger":"cold-resume","tokensBefore":50,"tokensAfter":30,"tokensFreed":20}}}"#,
            r#"{"type":"message","id":"answer","parentId":"last","message":{"role":"assistant","content":"Original answer","stopReason":"stop"}}"#,
        ];
        let bytes = rows.join("\n") + "\n";
        fs::write(&path, &bytes).unwrap();
        let snapshot = read_session_transcript(path.to_str().unwrap(), &root).unwrap();
        assert!(
            !snapshot.truncated
                && snapshot.malformed_records == 0
                && !snapshot.incomplete_last_record
        );
        assert_eq!(
            snapshot
                .entries
                .iter()
                .map(|entry| entry.id.as_str())
                .collect::<Vec<_>>(),
            [
                "user",
                "compaction-2-first",
                "compaction-5-normal",
                "other",
                "compaction-7-last",
                "answer"
            ]
        );
        assert_eq!(
            snapshot.entries[0].dialogue_text.as_deref(),
            Some("Original prompt")
        );
        assert_eq!(
            snapshot.entries[5].dialogue_text.as_deref(),
            Some("Original answer")
        );
        assert!(snapshot.entries[0].bookmarkable && snapshot.entries[5].bookmarkable);
        let markers: Vec<_> = snapshot
            .entries
            .iter()
            .filter(|entry| entry.category == TranscriptEntryCategory::Compaction)
            .collect();
        assert_eq!(markers.len(), 3);
        assert!(markers.iter().all(|entry| entry.text.is_empty()
            && entry.dialogue_text.is_none()
            && !entry.bookmarkable));
        assert_eq!(markers.last().unwrap().id, "compaction-7-last");
        assert!(snapshot.entries[3].text.contains("Unrelated service data"));
        assert!(!serde_json::to_string(&snapshot)
            .unwrap()
            .contains("DO_NOT_EXPOSE"));
        let answers = read_session_answers(path.to_str().unwrap(), &root).unwrap();
        assert_eq!(answers.entries.len(), 1);
        assert_eq!(answers.entries[0].id, "answer");
        assert_eq!(fs::read(&path).unwrap(), bytes.as_bytes());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn draft_source_requires_a_complete_snapshot_of_the_same_header() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-draft-source-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("source.jsonl");
        let header = r#"{"type":"session","id":"source-id","cwd":"/synthetic/source","timestamp":"2026-11-30T00:00:00Z"}"#;
        let message =
            r#"{"type":"message","id":"a","message":{"role":"user","content":"Synthetic prompt"}}"#;
        let full = format!("{header}\n{message}\n");
        let path_arg = path.to_string_lossy();
        fs::write(&path, &full).unwrap();
        let legacy = read_session_transcript(&path_arg, &root).unwrap();
        assert!(legacy.source_identity_verified);
        let reviewed_summary = legacy.session;
        let slot = serialize_title_slot("Synthetic", Some("user"), "").unwrap();
        fs::write(&path, format!("{slot}{full}")).unwrap();
        assert!(
            read_session_transcript(&path_arg, &root)
                .unwrap()
                .source_identity_verified
        );
        assert!(
            !read_session_answers(&path_arg, &root)
                .unwrap()
                .source_identity_verified
        );
        let partial = read_session_transcript_with_limits(&path_arg, &root, 36, 36).unwrap();
        assert!(partial.truncated && !partial.source_identity_verified);
        for changed in [
            full.replace("source-id", "replacement"),
            full.replace("/synthetic/source", "/synthetic/other"),
            full.replace("00:00:00Z", "00:00:01Z"),
            format!("{slot}\n{full}"),
        ] {
            assert!(!super::transcript_snapshot_header_matches(
                changed.as_bytes(),
                &reviewed_summary
            ));
        }
        // A simulated mixed capture with the old header cannot inherit its source
        // binding after the same opened file is rewritten in place.
        fs::write(&path, &full).unwrap();
        let mut open = fs::File::open(&path).unwrap();
        let stamp = super::open_transcript_stamp(&open).unwrap();
        assert!(super::check_open_transcript_header(
            &mut open,
            &reviewed_summary
        ));
        let mixed = super::TranscriptRegions {
            file_size_at_open: full.len() as u64,
            prefix: full
                .replace("Synthetic prompt", "Changed contents")
                .into_bytes(),
            tail: Vec::new(),
            tail_record_start: 0,
            whole_file_stamp_stable: true,
            truncated: false,
            tail_reaches_end: false,
        };
        assert_eq!(mixed.prefix.len(), full.len());
        fs::write(&path, full.replace("source-id", "other--id")).unwrap();
        assert!(!super::transcript_source_still_matches(
            &mut open,
            stamp,
            &mixed,
            &reviewed_summary
        ));
        drop(open);
        fs::write(&path, format!("{full}{{partial")).unwrap();
        assert!(
            !read_session_transcript(&path_arg, &root)
                .unwrap()
                .source_identity_verified
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn transcript_reader_preserves_visible_custom_message_text_blocks() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-custom-transcript-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("fixture directory should be writable");
        let path = root.join("session.jsonl");
        let contents = concat!(
            r#"{"type":"session","id":"custom-content","timestamp":"2026-11-15T00:00:00Z","cwd":"/synthetic/project"}"#,
            "\n",
            r#"{"type":"custom_message","id":"visible-array","customType":"collab-prompt","display":true,"content":[{"type":"text","text":"First block"},{"type":"image","mimeType":"image/png","data":"SYNTHETIC_IMAGE_BYTES"},{"type":"text","text":"Second block"},{"type":"thinking","thinking":"NOT_CUSTOM_TEXT"},{"type":"unknown","text":"NOT_CUSTOM_TEXT"}],"details":{"private":"NOT_CONTENT"}}"#,
            "\n",
            r#"{"type":"custom_message","id":"legacy-string","display":false,"content":"Existing string"}"#,
            "\n",
            r#"{"type":"custom","id":"legacy-data","display":true,"content":[{"type":"text","text":"DO_NOT_CHANGE_CUSTOM"}],"data":{"label":"legacy data"}}"#,
            "\n",
            r#"{"type":"custom_message","id":"empty-array-data","display":true,"content":[{"type":"text","text":" "}],"data":{"label":"empty fallback"}}"#,
            "\n",
            r#"{"type":"custom_message","id":"image-array-data","display":true,"content":[{"type":"image","data":"SYNTHETIC_IMAGE_BYTES"}],"data":{"label":"image fallback"}}"#,
            "\n",
            r#"{"type":"custom_message","id":"hidden-array","display":false,"content":[{"type":"text","text":"DO_NOT_EXPAND_HIDDEN"}]}"#,
            "\n",
            r#"{"type":"custom_message","id":"unmarked-array","content":[{"type":"text","text":"DO_NOT_EXPAND_UNMARKED"}]}"#,
            "\n",
            r#"{"type":"custom_message","id":"non-text-array","display":true,"content":[{"type":"thinking","thinking":"NOT_CONTENT"},{"type":"toolCall","name":"NOT_CONTENT"},{"type":"unknown","text":"NOT_CONTENT"}]}"#,
            "\n",
            r#"{"type":"custom_message","id":"details-only","display":true,"details":{"text":"NOT_CONTENT"}}"#,
            "\n",
            r#"{"type":"custom_message","id":"empty-string","display":true,"content":"","data":{"label":"DO_NOT_CHANGE_EMPTY_STRING"}}"#,
            "\n"
        );
        fs::write(&path, contents).expect("fixture should be writable");
        let transcript = read_session_transcript(path.to_string_lossy().as_ref(), &root)
            .expect("transcript should be readable");
        assert_eq!(
            transcript
                .entries
                .iter()
                .map(|entry| entry.id.as_str())
                .collect::<Vec<_>>(),
            [
                "visible-array",
                "legacy-string",
                "legacy-data",
                "empty-array-data",
                "image-array-data"
            ]
        );
        assert_eq!(transcript.entries[0].text, "First block\n\nSecond block");
        assert_eq!(transcript.entries[0].kind.as_deref(), Some("collab-prompt"));
        assert_eq!(transcript.entries[1].text, "Existing string");
        for (entry, label) in
            transcript.entries[2..]
                .iter()
                .zip(["legacy data", "empty fallback", "image fallback"])
        {
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(&entry.text).unwrap(),
                serde_json::json!({"label": label})
            );
        }
        assert!(transcript
            .entries
            .iter()
            .all(|entry| entry.category == TranscriptEntryCategory::Service
                && entry.dialogue_text.is_none()));
        assert_eq!(fs::read(&path).unwrap(), contents.as_bytes());
        fs::remove_dir_all(root).expect("fixture root should be removable");
    }

    #[test]
    fn summary_schedule_uses_current_complete_capture_without_prompt_bodies() {
        use serde_json::Value;

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-summary-schedule-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("summary.jsonl");
        let title = r#"{"type":"title","v":1,"title":"Synthetic schedules","updatedAt":"2026-07-22T00:00:00Z","source":"user","pad":""}"#;
        let mut title_value = serde_json::from_str::<Value>(title).unwrap();
        title_value["pad"] = Value::String(" ".repeat(super::TITLE_SLOT_BYTES - title.len() - 1));
        let header = r#"{"type":"session","id":"source","timestamp":"2026-07-22T00:00:00Z","cwd":"/tmp/project"}"#;
        let scheduled = r#"{"type":"custom","customType":"scheduled_prompts","data":{"nextId":3,"prompts":[{"id":1,"createdAt":10,"dueAt":100,"text":"PRIVATE_UNSENT_LATE"},{"id":2,"createdAt":20,"dueAt":90,"text":"PRIVATE_UNSENT_EARLY"}]}}"#;
        let original = format!("{title_value}\n{header}\n{scheduled}\n");
        let names = HashMap::new();
        let read = || {
            super::parse_session_cached(&path, &names, 0)
                .unwrap()
                .unwrap()
        };
        fs::write(&path, original.as_bytes()).unwrap();
        let wire = serde_json::to_value(read()).unwrap();
        assert_eq!(
            wire["savedSchedule"],
            serde_json::json!({"count": 2, "earliestDueAt": 90})
        );
        assert_eq!(wire["hasMessages"], false);
        assert!(!wire.to_string().contains("PRIVATE_UNSENT"));
        for tail in [
            r#"{"type":"custom","customType":"scheduled_prompts","data":{"nextId":3,"prompts":[]}}"#,
            r#"{"type":"custom","customType":"scheduled_prompts","data":{"nextId":3,"prompts":[{"id":1,"dueAt":"bad"}]}}"#,
            r#"{"type":"custom","customType":"scheduled_prompts","#,
            r#"{"type":"message","message":{"role":"user","content":"#,
        ] {
            fs::write(&path, format!("{original}{tail}\n")).unwrap();
            let summary = read();
            assert_eq!(summary.id, "source");
            assert!(summary.saved_schedule.is_none(), "{tail}");
        }
        let dialogue =
            r#"{"type":"message","message":{"role":"user","content":"Synthetic title"}}"#;
        let invalid_compact = r#"{"type":"message","message":{"broken":"#;
        fs::write(
            &path,
            format!("{header}\n{dialogue}\n{scheduled}\n{invalid_compact}\n"),
        )
        .unwrap();
        assert!(read().saved_schedule.is_none());
        let mut bad_utf8 = format!("{header}\n{dialogue}\n{scheduled}\n").into_bytes();
        bad_utf8.extend_from_slice(
            b"{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"\xff\"}}\n",
        );
        fs::write(&path, bad_utf8).unwrap();
        assert!(read().saved_schedule.is_none());
        let prefix_incomplete = format!("{header}\n{scheduled}");
        fs::write(&path, prefix_incomplete).unwrap();
        assert!(read().saved_schedule.is_none());
        let stray = format!("{{\"type\":\"other\"}}\n{header}\n{scheduled}\n");
        fs::write(&path, stray).unwrap();
        assert!(read().saved_schedule.is_none());
        let padding = format!(
            "{{\"type\":\"message\",\"message\":{{\"role\":\"user\",\"content\":\"{}\"}}}}\n",
            "x".repeat(4 * 1024 * 1024)
        );
        fs::write(&path, format!("{original}{padding}")).unwrap();
        assert!(read().saved_schedule.is_none());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn transcript_reports_full_file_size_even_for_a_bounded_preview() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("size.jsonl");
        let text = format!(
            "{}\n{{\"type\":\"message\",\"message\":{{\"role\":\"user\",\"content\":\"{}\"}}}}\n",
            r#"{"type":"session","id":"size","timestamp":"2026-01-02T03:04:05.000Z","cwd":"/fixture/project"}"#,
            "x".repeat(4096),
        );
        fs::write(&path, &text).unwrap();
        let path = path.to_str().unwrap();
        let complete = read_session_transcript(path, dir.path()).unwrap();
        let partial = read_session_transcript_with_limits(path, dir.path(), 512, 512).unwrap();
        assert!(!complete.truncated);
        assert!(partial.truncated);
        assert_eq!(complete.session.file_size_bytes, Some(text.len() as u64));
        assert_eq!(
            partial.session.file_size_bytes,
            complete.session.file_size_bytes
        );
    }

    #[test]
    fn transcript_schedule_keeps_only_the_latest_complete_snapshot_and_never_its_text() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-transcript-schedule-{}-{nonce}",
            std::process::id()
        ));
        let path = root.join("session.jsonl");
        fs::create_dir_all(&root).unwrap();
        let path_str = path.to_str().unwrap();
        let title = r#"{"type":"title","v":1,"title":"Synthetic schedules","updatedAt":"2026-07-22T00:00:00Z","source":"user","pad":""}"#;
        let header = r#"{"type":"session","id":"schedule-test","timestamp":"2026-07-22T00:00:00Z","cwd":"/tmp/project"}"#;
        let prefix = format!("{title:<255}\n{header}\n");
        let first = serde_json::json!({
            "type": "custom", "customType": "scheduled_prompts", "id": "old",
            "data": {"nextId": 2, "prompts": [
                {"id": 1, "dueAt": 1750000000000_u64, "createdAt": 1749999990000_u64,
                 "text": "PRIVATE_UNSENT_CANCELLED"}
            ]}
        });
        let latest = serde_json::json!({
            "type": "custom", "customType": "scheduled_prompts", "id": "other-branch",
            "data": {"nextId": 4, "prompts": [
                {"id": 3, "dueAt": 1770000000000_u64, "createdAt": 1749999990000_u64,
                 "text": "PRIVATE_UNSENT_LATE"},
                {"id": 2, "dueAt": 1760000000000_u64, "createdAt": 1749999990000_u64,
                 "text": "PRIVATE_UNSENT_EARLY"}
            ]}
        });
        let unrelated = r#"{"type":"custom","customType":"unrelated-service","data":{"text":"visible unrelated data"}}"#;
        let sent =
            r#"{"type":"message","message":{"role":"user","content":"The actual user message"}}"#;
        let contents = format!("{prefix}{first}\n{latest}\n{unrelated}\n{sent}\n");
        fs::write(&path, &contents).unwrap();
        let snapshot = read_session_transcript(path_str, &root).unwrap();
        for mismatched in [
            contents.replace("schedule-test", "different-id"),
            contents.replace("/tmp/project", "/tmp/other-project"),
            contents.replace("2026-07-22T00:00:00Z", "2026-07-23T00:00:00Z"),
        ] {
            assert!(!super::schedule_capture_matches_session(
                mismatched.as_bytes(),
                &snapshot.session,
            ));
        }
        assert!(super::schedule_capture_matches_session(
            format!("{header}\n{first}\n").as_bytes(),
            &snapshot.session,
        ));
        let selected_path = super::validated_session_file(path_str, &root).unwrap();
        let other_project_view = super::read_verified_session_transcript(
            selected_path.to_str().unwrap(),
            &root,
            &super::SessionTranscriptIdentity {
                id: snapshot.session.id.clone(),
                cwd: snapshot.session.cwd.clone(),
                created_at: snapshot.session.created_at.clone(),
            },
        )
        .unwrap();
        assert_eq!(other_project_view.session.id, snapshot.session.id);
        assert!(other_project_view.saved_schedule.is_none());
        assert!(other_project_view.session.saved_schedule.is_none());
        assert!(other_project_view.source_identity_verified);
        assert!(other_project_view
            .entries
            .iter()
            .any(|entry| entry.dialogue_text.as_deref() == Some("The actual user message")));
        let wire = serde_json::to_value(snapshot).unwrap();
        assert_eq!(
            wire["savedSchedule"],
            serde_json::json!({
                "count":2, "earliestDueAt":1760000000000_u64
            })
        );
        let wire_text = wire.to_string();
        assert!(!wire_text.contains("PRIVATE_UNSENT"));
        assert!(wire_text.contains("visible unrelated data"));
        assert!(wire_text.contains("The actual user message"));
        assert!(read_session_answers(path_str, &root)
            .unwrap()
            .saved_schedule
            .is_none());
        assert_eq!(fs::read_to_string(&path).unwrap(), contents);
        let clipped = read_session_transcript_with_limits(path_str, &root, 400, 200).unwrap();
        assert!(clipped.truncated);
        assert!(clipped.saved_schedule.is_none());

        for last in [
            r#"{"type":"custom","customType":"scheduled_prompts","data":{"nextId":4,"prompts":[]}}"#,
            r#"{"type":"custom","customType":"scheduled_prompts","data":{"nextId":4,"prompts":[{"id":2,"dueAt":"bad","createdAt":3,"text":"PRIVATE_UNSENT_MALFORMED"}]}}"#,
            r#"{"type":"custom","customType":"scheduled_prompts","#,
            "{bad row}\n",
        ] {
            fs::write(&path, format!("{contents}{last}")).unwrap();
            let wire =
                serde_json::to_value(read_session_transcript(path_str, &root).unwrap()).unwrap();
            assert!(wire.get("savedSchedule").is_none());
            assert!(!wire.to_string().contains("PRIVATE_UNSENT"));
        }
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn transcript_projects_only_visible_inline_bash_output_as_service_text() {
        use serde_json::json;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bash.jsonl");
        let body = "  **literal** &amp; 中文\n[raw output: local://7.log] \x1b[31mWARN\x1b[0m  ";
        let message = json!({"role":"bashExecution","command":"PRIVATE_COMMAND","output":body,
            "exitCode":0,"truncated":false,"cancelled":false,"timestamp":1});
        let row =
            |id: &str, msg: serde_json::Value| json!({"type":"message","id":id,"message":msg});
        let mut rows = vec![
            json!({"type":"session","id":"bash","cwd":"/test","timestamp":"2026-01-01T00:00:00Z"}),
            row("older-inline", message.clone()),
        ];
        for (id, has_spill) in [("truncated", true), ("no-spill", false)] {
            let mut msg = message.clone();
            msg["truncated"] = json!(true);
            msg["excludeFromContext"] = json!(false);
            if has_spill {
                msg["meta"] = json!({"truncation":{"artifactId":"PRIVATE_SPILL"}});
                msg["images"] = json!([{"data":"PRIVATE_IMAGE"}]);
            }
            let mut value = row(id, msg);
            value["excludeFromContext"] = json!(false);
            value["display"] = json!(true);
            rows.push(value);
        }
        for (key, val) in [
            ("excludeFromContext", json!(true)),
            ("excludeFromContext", json!("false")),
            ("excludeFromContext", json!(null)),
            ("display", json!(false)),
            ("truncated", json!(null)),
            ("output", json!({"text":"PRIVATE_OBJECT"})),
            ("output", json!("")),
            ("command", json!(null)),
            ("role", json!("bash")),
        ] {
            let mut msg = message.clone();
            msg[key] = val;
            rows.push(row("ignore", msg));
        }
        for (outer_key, outer_value, nested_excluded) in [
            ("excludeFromContext", json!(true), None),
            ("excludeFromContext", json!("true"), None),
            ("excludeFromContext", json!(null), None),
            ("excludeFromContext", json!(true), Some(false)),
            ("excludeFromContext", json!(false), Some(true)),
            ("display", json!(false), None),
            ("display", json!("true"), None),
            ("display", json!(null), None),
        ] {
            let mut hidden = row("hidden", message.clone());
            hidden[outer_key] = outer_value;
            hidden["message"]["output"] = json!("PRIVATE_EXCLUDED_OUTPUT");
            if let Some(flag) = nested_excluded {
                hidden["message"]["excludeFromContext"] = json!(flag);
            }
            rows.push(hidden);
        }
        let whitespace = " \t\r\n  ";
        let mut blank = message.clone();
        blank["output"] = json!(whitespace);
        rows.push(row("whitespace", blank));
        let mut flat = message;
        flat["type"] = json!("message");
        rows.push(flat);
        fs::write(
            &path,
            rows.iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();
        let transcript = read_session_transcript(path.to_str().unwrap(), dir.path()).unwrap();
        assert_eq!(transcript.entries.len(), 4);
        for (index, entry) in transcript.entries.iter().enumerate() {
            assert_eq!(entry.role, "bashExecution");
            assert_eq!(entry.category, TranscriptEntryCategory::Service);
            assert_eq!(entry.text, if index == 3 { whitespace } else { body });
            assert_eq!(
                entry.kind.as_deref(),
                matches!(index, 1 | 2).then_some("bashOutputTruncated")
            );
            assert!(entry.dialogue_text.is_none() && !entry.bookmarkable && !entry.has_audio);
        }
        assert!(!serde_json::to_string(&transcript)
            .unwrap()
            .contains("PRIVATE_"));
        assert!(
            super::read_session_answers(path.to_str().unwrap(), dir.path())
                .unwrap()
                .entries
                .is_empty()
        );
        for (index, value) in rows.iter().enumerate().skip(1) {
            assert!(super::transcript_page_message(value, index).is_none());
        }
    }

    #[test]
    fn transcript_keeps_declared_audio_separate_from_text() {
        use serde_json::json;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("audio.jsonl");
        let mut rows = vec![
            json!({"type":"session","id":"audio","cwd":"/test","timestamp":"2026-01-01T00:00:00Z"}),
        ];
        let caption = json!({"type":"text","text":"Fixture caption"});
        let blob = format!("blob:sha256:{}", "a".repeat(64));
        for role in ["user", "toolResult"] {
            for data in ["YXVkaW8=", blob.as_str()] {
                let audio = json!({
                    "type":"audio", "mimeType":"audio/wav", "data":data,
                    "sourcePath":"local://PRIVATE_AUDIO_PATH", "text":"PRIVATE_AUDIO_TEXT",
                    "input_text":"PRIVATE_AUDIO_ALIAS", "durationSeconds":3
                });
                for content in [json!([audio]), json!([caption, audio])] {
                    rows.push(json!({"type":"message","message":{"role":role,"content":content}}));
                }
            }
        }
        for block in [
            json!({"type":"audio","mimeType":"audio/wav","text":"PRIVATE_AUDIO_MISSING"}),
            json!({"type":"audio","data":false,"mimeType":"audio/wav"}),
            json!({"type":"audio","data":"","mimeType":"audio/wav"}),
            json!({"type":"audio","data":"abc","mimeType":"image/png"}),
            json!({"type":"audio","data":"abc","mimeType":"audio/"}),
            json!({"type":"audio","data":"abc"}),
            json!({"type":"unknown","data":"PRIVATE_AUDIO_UNKNOWN"}),
            json!({"type":"image","mimeType":"image/png","data":"PRIVATE_IMAGE_DATA"}),
        ] {
            rows.push(json!({"type":"message","message":{"role":"user","content":[block]}}));
        }
        rows.push(json!({"type":"message","message":{"role":"assistant","content":[{"type":"audio","mimeType":"audio/wav","data":"PRIVATE_AUDIO_UNSUPPORTED_ROLE"}]}}));
        rows.push(json!({"type":"message","message":{"role":"user","content":[caption]}}));
        fs::write(
            &path,
            rows.iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();
        let result = read_session_transcript(path.to_str().unwrap(), dir.path()).unwrap();
        assert_eq!(result.entries.len(), 9);
        let wire = serde_json::to_value(&result).unwrap();
        let rendered = wire.to_string();
        for omitted in ["PRIVATE_", "YXVkaW8=", "blob:sha256:", "audio/wav"] {
            assert!(!rendered.contains(omitted), "{omitted} escaped audio block");
        }
        for (index, row) in result.entries[..8].iter().enumerate() {
            let mixed = index % 2 == 1;
            let user = index < 4;
            assert_eq!(wire["entries"][index]["hasAudio"], true);
            assert_eq!(row.text, if mixed { "Fixture caption" } else { "" });
            assert_eq!(
                row.dialogue_text.as_deref(),
                (user && mixed).then_some("Fixture caption")
            );
            assert_eq!(
                row.category == TranscriptEntryCategory::Dialogue,
                user && mixed
            );
        }
        assert!(wire["entries"][8].get("hasAudio").is_none());
        assert_eq!(result.entries[8].text, "Fixture caption");
    }

    #[test]
    fn transcript_reader_returns_complete_messages_and_rejects_external_files() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-transcript-{}-{nonce}",
            std::process::id()
        ));
        let path = root.join("project").join("session.jsonl");
        fs::create_dir_all(path.parent().expect("fixture parent should exist"))
            .expect("fixture directory should be writable");
        let contents = concat!(
            r#"{"type":"title","title":"Full transcript"}"#,
            "\n",
            r#"{"type":"session","id":"session-id","timestamp":"2026-07-22T00:00:00Z","cwd":"/tmp/project"}"#,
            "\n",
            r#"{"type":"message","id":"user-1","timestamp":"2026-07-22T00:00:01Z","message":{"role":"user","content":[{"type":"text","text":"First line\nSecond line"}]}}"#,
            "\n",
            r#"{"type":"message","id":"assistant-1","timestamp":"2026-07-22T00:00:02Z","message":{"role":"assistant","model":"model-a","content":[{"type":"toolCall","name":"read","arguments":{"path":"history.jsonl"}},{"type":"text","text":"Complete answer"}]}}"#,
            "\n",
            r#"{"type":"message","id":"tool-1","timestamp":"2026-07-22T00:00:03Z","message":{"role":"tool","content":[{"type":"output_text","text":"tool output"}]}}"#,
            "\n"
        );
        fs::write(&path, contents).expect("fixture should be writable");

        let transcript = read_session_transcript(path.to_string_lossy().as_ref(), &root)
            .expect("transcript should be readable");
        assert!(!transcript.truncated);
        assert_eq!(transcript.session.id, "session-id");
        assert_eq!(transcript.entries.len(), 3);
        assert_eq!(transcript.entries[0].text, "First line\nSecond line");
        assert_eq!(
            transcript.entries[0].dialogue_text.as_deref(),
            Some("First line\nSecond line")
        );
        assert_eq!(
            transcript.entries[0].category,
            TranscriptEntryCategory::Dialogue
        );
        assert!(transcript.entries[1].text.contains("Инструмент: read"));
        assert!(transcript.entries[1].text.contains("Complete answer"));
        assert_eq!(
            transcript.entries[1].dialogue_text.as_deref(),
            Some("Complete answer")
        );
        assert_eq!(
            transcript.entries[1].category,
            TranscriptEntryCategory::Dialogue
        );
        assert_eq!(transcript.entries[1].model.as_deref(), Some("model-a"));
        assert_eq!(transcript.entries[2].text, "tool output");
        assert_eq!(transcript.entries[2].dialogue_text, None);
        assert_eq!(
            transcript.entries[2].category,
            TranscriptEntryCategory::Service
        );

        let external = root.with_extension("external.jsonl");
        fs::write(&external, contents).expect("external fixture should be writable");
        assert!(read_session_transcript(external.to_string_lossy().as_ref(), &root).is_err());
        fs::remove_file(external).expect("external fixture should be removable");
        fs::remove_dir_all(root).expect("fixture root should be removable");
    }

    #[test]
    fn transcript_bookmarks_only_offer_unique_source_ids_in_a_complete_verified_snapshot() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-transcript-bookmarks-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("fixture.jsonl");
        let header = r#"{"type":"session","id":"bookmark-session","cwd":"/test/fixture","timestamp":"2026-11-29T00:00:00.000Z"}"#;
        let rows = [
            header,
            r#"{"type":"message","message":{"role":"user","content":"legacy row"}}"#,
            r#"{"type":"message","id":"transcript-1","message":{"role":"assistant","content":"display collision"}}"#,
            r#"{"type":"message","id":"dupe","message":{"role":"user","content":"source collision"}}"#,
            r#"{"type":"unknown-synthetic","id":"dupe"}"#,
            r#"{"type":"message","id":"schedule-dupe","message":{"role":"user","content":"duplicate schedule source"}}"#,
            r#"{"type":"custom","id":"schedule-dupe","customType":"scheduled_prompts","data":{"nextId":2,"prompts":[{"id":1,"dueAt":1780000000000,"createdAt":1779999999999,"text":"synthetic private scheduled body"}]}}"#,
            r#"{"type":"message","id":"stable-n4","message":{"role":"assistant","content":"eligible"}}"#,
            r#"{"type":"message","id":43,"message":{"role":"assistant","content":"not a source string"}}"#,
            r#"{"type":"model_change","id":"service","model":"test/test"}"#,
        ];
        let read = || read_session_transcript(path.to_str().unwrap(), &root).unwrap();
        fs::write(&path, rows.join("\n") + "\n").unwrap();
        let snapshot = read();
        let ids = snapshot
            .entries
            .iter()
            .filter(|entry| entry.bookmarkable)
            .map(|entry| entry.id.as_str())
            .collect::<Vec<_>>();
        assert_eq!(ids, ["stable-n4"]);
        assert_eq!(
            snapshot.saved_schedule.as_ref().map(|value| value.count),
            Some(1)
        );
        assert!(!serde_json::to_string(&snapshot)
            .unwrap()
            .contains("synthetic private scheduled body"));
        let partial =
            read_session_transcript_with_limits(path.to_str().unwrap(), &root, 256, 256).unwrap();
        assert!(partial.truncated);
        assert!(partial.entries.iter().all(|entry| !entry.bookmarkable));
        // Reopening a complete file after append retains the source ID.
        let mut append = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(append, "{{\"type\":\"unknown-synthetic\"}}").unwrap();
        assert!(read()
            .entries
            .iter()
            .any(|entry| entry.bookmarkable && entry.id == "stable-n4"));
        writeln!(append, "unreadable-synthetic-row").unwrap();
        assert!(read().entries.iter().all(|entry| !entry.bookmarkable));
        drop(append);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn bounded_page_owns_rows_by_start_and_can_move_past_large_rows() {
        let q = br#"{"type":"message","message":{"role":"user","content":"Boundary question"}}"#;
        let a = br#"{"type":"message","message":{"role":"assistant","content":"Next answer"}}"#;
        let mut bytes = q.to_vec();
        bytes.push(b'\n');
        bytes.extend_from_slice(a);
        let boundary = q.len() - 3;
        let (first, skipped, bad) = super::parse_transcript_page(&bytes, boundary, true, true);
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].text, "Boundary question");
        assert!(!skipped);
        assert_eq!(bad, 0);
        let tail = &bytes[boundary..];
        let (second, skipped, bad) = super::parse_transcript_page(tail, tail.len(), false, true);
        assert_eq!(second.len(), 1);
        assert_eq!(second[0].text, "Next answer");
        assert!(!skipped);
        assert_eq!(bad, 0);

        let limit = super::TRANSCRIPT_PAGE_ROW_BYTES;
        let mut giant = vec![b'x'; limit + 40];
        giant.push(b'\n');
        giant.extend_from_slice(a);
        let (found, skipped, bad) = super::parse_transcript_page(&giant, giant.len(), true, true);
        assert!(skipped);
        assert_eq!(bad, 0);
        assert_eq!(found[0].text, "Next answer");
        let (empty, split, bad) =
            super::parse_transcript_page(&giant[..limit + 1], limit + 1, false, false);
        assert!(empty.is_empty());
        assert!(split);
        assert_eq!(bad, 0);

        let final_boundary = a.len() - 3;
        let (owner, skipped, bad) = super::parse_transcript_page(a, final_boundary, true, true);
        assert_eq!(owner[0].text, "Next answer");
        assert!(!skipped);
        assert_eq!(bad, 0);
        let (last, skipped, bad) =
            super::parse_transcript_page(&a[final_boundary..], 3, false, true);
        assert!(last.is_empty());
        assert!(!skipped);
        assert_eq!(bad, 0);
    }

    #[test]
    fn bounded_page_reaches_missing_middle_and_invalidates_changed_snapshot() {
        use super::{read_transcript_page, TranscriptPageRequest, TRANSCRIPT_PAGE_BYTES};
        use crate::models::{SessionTranscriptIdentity, TranscriptPageCursor};
        use std::io::{Seek, SeekFrom, Write};
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base =
            std::env::temp_dir().join(format!("omp-bounded-page-{}-{unique}", std::process::id()));
        std::fs::create_dir(&base).unwrap();
        let path = base.join("fixture.jsonl");
        let timestamp = "2026-12-01T10:00:00.000Z";
        {
            let mut file = std::fs::File::create(&path).unwrap();
            let header = serde_json::json!({
                "type": "session", "cwd": "/synthetic", "id": "test-key", "timestamp": timestamp
            });
            writeln!(file, "{header}").unwrap();
            file.seek(SeekFrom::Start(4 * TRANSCRIPT_PAGE_BYTES - 1))
                .unwrap();
            writeln!(file).unwrap();
            writeln!(
                file,
                "{}",
                serde_json::json!({"type":"message","id":"middle","message":{
                    "role":"user","content":"Середина"
                }})
            )
            .unwrap();
            file.seek(SeekFrom::Start(17 * TRANSCRIPT_PAGE_BYTES))
                .unwrap();
            writeln!(file).unwrap();
        }
        let path = super::validated_session_file(path.to_str().unwrap(), &base).unwrap();
        let mut request = TranscriptPageRequest {
            path: path.to_str().unwrap().to_owned(),
            expected_identity: SessionTranscriptIdentity {
                id: "test-key".to_owned(),
                cwd: "/synthetic".to_owned(),
                created_at: timestamp.to_owned(),
            },
            overview_updated_at: super::modified_millis(&path),
            continuation: None,
        };
        let page = read_transcript_page(&request, &base).unwrap();
        assert_eq!(page.index, 4);
        assert_eq!(page.total, 18);
        assert_eq!(page.dialogue[0].text, "Середина");
        request.continuation = Some(TranscriptPageCursor {
            index: 5,
            snapshot: page.snapshot,
        });
        assert!(read_transcript_page(&request, &base).is_ok());
        std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(b"\n")
            .unwrap();
        request.overview_updated_at = super::modified_millis(&path);
        assert!(read_transcript_page(&request, &base).is_err());
        request.continuation = None;
        request.expected_identity.id = "new-file".to_owned();
        assert!(read_transcript_page(&request, &base).is_err());
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn bounded_page_wire_contains_neither_private_blocks_nor_session_metadata() {
        let row = serde_json::json!({
            "type": "message",
            "id": "PRIVATE_ID",
            "timestamp": "PRIVATE_TIME",
            "message": {
                "role": " ASSISTANT ", "model": "PRIVATE_MODEL",
                "content": [
                    {"type":"text","text":"visible"},
                    {"type":"thinking","thinking":"PRIVATE_THOUGHT"},
                    {"type":"toolCall","id":"tool","name":"PRIVATE_TOOL","arguments":{"v":"hidden"}}
                ]
            }
        })
        .to_string();
        let (page, skipped, unreadable) =
            super::parse_transcript_page(row.as_bytes(), row.len(), true, true);
        assert!(!skipped);
        assert_eq!(unreadable, 0);
        assert_eq!(
            serde_json::to_value(page).unwrap(),
            serde_json::json!([
                {"role": "assistant", "text": "visible"}
            ])
        );
    }

    #[test]
    fn verified_transcript_reads_the_selected_body_and_rejects_replaced_history() {
        let _names = IsolatedCodexThreadNames::new();
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-verified-transcript-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir(&root).unwrap();
        let path = root.join("session.jsonl");
        let timestamp = "2026-07-22T00:00:00Z";
        let expected = super::SessionTranscriptIdentity {
            id: "original".to_owned(),
            cwd: "/tmp/first-workspace".to_owned(),
            created_at: timestamp.to_owned(),
        };
        let slot = serialize_title_slot("Saved title", Some("user"), timestamp).unwrap();
        let contents = |id: &str, cwd: &str, text: &str| {
            let header = serde_json::json!({
                "type": "session", "id": id, "cwd": cwd, "timestamp": timestamp,
            });
            let body = serde_json::json!({
                "type": "message", "id": "m1", "timestamp": timestamp,
                "message": {"role": "assistant", "content": text},
            });
            format!("{slot}{header}\n{body}\n")
        };
        let original = contents(&expected.id, &expected.cwd, "Saved answer");
        let replacement = contents("replacement", "/tmp/another-workspace", "Unrelated answer");
        fs::write(&path, &original).unwrap();
        let path = super::validated_session_file(path.to_str().unwrap(), &root).unwrap();
        let read =
            || super::read_verified_session_transcript(path.to_str().unwrap(), &root, &expected);
        let saved = read().unwrap();
        assert_eq!(saved.session.title, "Saved title");
        assert!(saved.source_identity_verified);
        assert!(saved.entries[0].bookmarkable);
        let padding = "{\"type\":\"custom\"}\n".repeat(12);
        let second = replacement.replace("\"m1\"", "\"m2\"");
        fs::write(&path, format!("{original}{padding}{second}")).unwrap();
        for mixed in [
            read().unwrap(),
            read_session_transcript(path.to_str().unwrap(), &root).unwrap(),
        ] {
            assert!(!mixed.source_identity_verified);
            assert!(mixed.entries.iter().all(|entry| !entry.bookmarkable));
            assert_eq!(mixed.malformed_records, 1);
        }
        for suffix in ["{broken}\n", "{\"type\":"] {
            fs::write(&path, format!("{original}{suffix}")).unwrap();
            let damaged = read().unwrap();
            assert!(!damaged.source_identity_verified);
            assert!(!damaged.entries[0].bookmarkable);
        }
        fs::write(
            &path,
            format!("{original}{{\"type\":\"custom\",\"id\":\"m1\"}}\n"),
        )
        .unwrap();
        assert!(!read().unwrap().entries[0].bookmarkable);
        assert_eq!(
            saved.entries[0].dialogue_text.as_deref(),
            Some("Saved answer")
        );
        // Discovery previously accepted the original path and metadata, not this new body.
        fs::write(&path, &replacement).unwrap();
        assert!(read().is_err());
        assert!(!super::transcript_header_matches(
            replacement.as_bytes(),
            &expected
        ));
        assert!(super::transcript_header_matches(
            original.as_bytes(),
            &expected
        ));
        let artificial_preamble = format!("{{}}\n{original}");
        assert!(!super::transcript_header_matches(
            artificial_preamble.as_bytes(),
            &expected
        ));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn answer_timing_uses_only_valid_numbers_on_the_same_completed_answer() {
        let row = serde_json::json!({
            "type": "message",
            "duration": 980.0,
            "message": {
                "role": "assistant", "content": [{"type":"text","text":"fixture"}],
                "stopReason": "stop", "duration": 520.25, "ttft": 200.5
            }
        });
        let timing = super::transcript_entry_with_timing(&row, 0, true)
            .unwrap()
            .answer_timing
            .unwrap();
        assert_eq!(timing.request_ms, 520.25);
        assert_eq!(timing.first_token_ms, Some(200.5));
        assert!(super::transcript_entry_with_timing(&row, 0, false)
            .unwrap()
            .answer_timing
            .is_none());

        for invalid in [
            serde_json::json!(0),
            serde_json::json!(-1),
            serde_json::json!("5"),
            serde_json::Value::Null,
            serde_json::json!(1.0e11),
        ] {
            let mut changed = row.clone();
            changed["message"]["duration"] = invalid;
            assert!(super::recorded_answer_timing(&changed).is_none());
        }
        let mut coincident = row.clone();
        coincident["message"]["ttft"] = serde_json::json!(520.25);
        assert_eq!(
            super::recorded_answer_timing(&coincident)
                .unwrap()
                .first_token_ms,
            Some(520.25)
        );
        let mut changed = row.clone();
        changed["message"]["ttft"] = serde_json::json!(980.0);
        let value = serde_json::to_value(super::recorded_answer_timing(&changed).unwrap()).unwrap();
        assert_eq!(value, serde_json::json!({"requestMs": 520.25}));
        for reason in ["aborted", "error", "length", "toolUse"] {
            let mut changed = row.clone();
            changed["message"]["stopReason"] = serde_json::json!(reason);
            assert!(super::recorded_answer_timing(&changed).is_none());
        }
        let mut non_answer = row;
        non_answer["message"]["content"] = serde_json::json!([{"type":"toolCall","name":"read"}]);
        assert!(super::recorded_answer_timing(&non_answer).is_none());
    }

    #[test]
    fn saved_branch_projects_dialogue_only_and_refuses_unproven_session_identity() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-saved-branch-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("session.jsonl");
        let body = concat!(
            r#"{"type":"session","version":3,"id":"session-1","cwd":"/test/project","timestamp":"2026-01-01T00:00:00.000Z"}"#,
            "\n",
            r#"{"type":"message","id":"shared","parentId":null,"message":{"role":"user","content":"shared"}}"#,
            "\n",
            r#"{"type":"message","id":"archived","parentId":"shared","message":{"role":"assistant","content":"discarded"}}"#,
            "\n",
            r#"{"type":"custom","id":"service","parentId":"shared","customType":"fixture","data":{"text":"service data"}}"#,
            "\n",
            r#"{"type":"message","id":"current","parentId":"service","message":{"role":"assistant","content":"current"}}"#,
            "\n",
        );
        fs::write(&path, body).unwrap();
        let normal = read_session_transcript(path.to_str().unwrap(), &root).unwrap();
        assert!(normal.entries.iter().any(|entry| entry.id == "archived"));
        let mut expected = crate::models::SavedBranchIdentity {
            file_path: normal.session.file_path.clone(),
            id: "session-1".to_owned(),
            cwd: "/test/project".to_owned(),
            created_at: "2026-01-01T00:00:00.000Z".to_owned(),
        };

        use crate::models::ScopedTranscriptView;
        let read = |expected: &crate::models::SavedBranchIdentity| {
            super::read_scoped_session_transcript(
                expected,
                ScopedTranscriptView::SavedBranch,
                &root,
            )
        };
        let branch = read(&expected).unwrap().unwrap();
        assert_eq!(
            branch
                .entries
                .iter()
                .map(|entry| entry.id.as_str())
                .collect::<Vec<_>>(),
            ["shared", "current"]
        );
        let answers = read_session_answers(path.to_str().unwrap(), &root).unwrap();
        assert!(answers.entries.iter().any(|entry| entry.id == "archived"));
        assert_eq!(fs::read(&path).unwrap(), body.as_bytes());

        expected.cwd = "/different/project".to_owned();
        assert!(read(&expected).is_err());
        expected.cwd = "/test/project".to_owned();
        assert!(super::read_scoped_session_transcript_with_limits(
            &expected,
            ScopedTranscriptView::SavedBranch,
            &root,
            192,
            192,
        )
        .unwrap()
        .is_none());

        fs::write(&path, format!("{body}{{partial")).unwrap();
        assert!(read(&expected).unwrap().is_none());
        let ordinary =
            super::read_scoped_session_transcript(&expected, ScopedTranscriptView::Ordinary, &root)
                .unwrap()
                .unwrap();
        assert!(ordinary.incomplete_last_record);
        assert!(ordinary.entries.iter().any(|entry| entry.id == "archived"));
        assert!(!crate::saved_branch::matches_snapshot_header(
            body.replace("/test/project", "/replacement/project")
                .as_bytes(),
            &expected,
        ));
        assert!(
            read_session_transcript(path.to_str().unwrap(), &root)
                .unwrap()
                .incomplete_last_record
        );

        fs::write(&path, body.replace("/test/project", "/replacement/project")).unwrap();
        assert!(read(&expected).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn saved_branch_projects_a_rewind_to_the_virtual_root_without_losing_dialogue() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-saved-rewind-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("session.jsonl");
        let old = [
            r#"{"type":"session","version":3,"id":"rewind","cwd":"/test/project","timestamp":"2026-01-01T00:00:00.000Z"}"#,
            r#"{"type":"message","id":"old-q","parentId":null,"message":{"role":"user","content":"old prompt"}}"#,
            r#"{"type":"message","id":"old-a","parentId":"old-q","message":{"role":"assistant","content":"old answer"}}"#,
        ];
        for summary in [false, true] {
            let mut rows = old.to_vec();
            if summary {
                rows.push(r#"{"type":"branch_summary","id":"summary","parentId":null,"fromId":"root","summary":"old branch"}"#);
            }
            rows.push(if summary {
                r#"{"type":"message","id":"new-q","parentId":"summary","message":{"role":"user","content":"new prompt"}}"#
            } else {
                r#"{"type":"message","id":"new-q","parentId":null,"message":{"role":"user","content":"new prompt"}}"#
            });
            rows.push(r#"{"type":"message","id":"new-a","parentId":"new-q","message":{"role":"assistant","content":"new answer"}}"#);
            let body = rows.join("\n") + "\n";
            fs::write(&path, &body).unwrap();

            let normal = read_session_transcript(path.to_str().unwrap(), &root).unwrap();
            let expected = crate::models::SavedBranchIdentity {
                file_path: normal.session.file_path.clone(),
                id: normal.session.id.clone(),
                cwd: normal.session.cwd.clone(),
                created_at: normal.session.created_at.clone(),
            };
            let dialogue_ids = |transcript: &crate::models::SessionTranscript| {
                transcript
                    .entries
                    .iter()
                    .filter(|entry| {
                        entry.category == crate::models::TranscriptEntryCategory::Dialogue
                    })
                    .map(|entry| entry.id.clone())
                    .collect::<Vec<_>>()
            };
            assert_eq!(dialogue_ids(&normal), ["old-q", "old-a", "new-q", "new-a"]);
            let branch = super::read_scoped_session_transcript(
                &expected,
                crate::models::ScopedTranscriptView::SavedBranch,
                &root,
            )
            .unwrap()
            .unwrap();
            assert_eq!(dialogue_ids(&branch), ["new-q", "new-a"]);
            assert_eq!(fs::read(&path).unwrap(), body.as_bytes());
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn transcript_reader_bounds_work_and_marks_the_omitted_middle() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-bounded-transcript-{}-{nonce}",
            std::process::id()
        ));
        let path = root.join("project").join("large.jsonl");
        fs::create_dir_all(path.parent().expect("fixture parent should exist"))
            .expect("fixture directory should be writable");
        let mut file = fs::File::create(&path).expect("fixture should be creatable");
        writeln!(
            file,
            r#"{{"type":"session","id":"bounded-session","cwd":"/tmp/project"}}"#
        )
        .expect("session header should be writable");
        writeln!(
            file,
            r#"{{"type":"message","id":"first","message":{{"role":"user","content":"first"}}}}"#
        )
        .expect("first message should be writable");
        file.write_all(&vec![b'x'; 1_200])
            .expect("omitted middle should be writable");
        file.write_all(b"\n")
            .expect("middle delimiter should be writable");
        file.write_all(&[0xff, 0xfe, b'\n'])
            .expect("invalid UTF-8 fixture should be writable");
        writeln!(
            file,
            r#"{{"type":"message","id":"latest","message":{{"role":"assistant","content":"latest"}}}}"#
        )
        .expect("latest message should be writable");
        drop(file);

        let transcript =
            read_session_transcript_with_limits(path.to_string_lossy().as_ref(), &root, 512, 512)
                .expect("bounded transcript should be readable");
        let ids = transcript
            .entries
            .iter()
            .map(|entry| entry.id.as_str())
            .collect::<Vec<_>>();
        assert!(transcript.truncated);
        assert_eq!(transcript.malformed_records, 1);
        assert!(!transcript.incomplete_last_record);
        assert_eq!(ids, ["first", "latest"]);

        fs::remove_dir_all(root).expect("fixture root should be removable");
    }

    #[test]
    fn transcript_only_annotates_a_complete_recorded_native_abnormal_exit() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock after epoch")
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("omp-recorded-exit-{}-{nonce}", std::process::id()));
        fs::create_dir_all(&root).expect("fixture root");
        let path = root.join("session.jsonl");
        let header = "{\"type\":\"session\",\"version\":3,\"id\":\"fixture\",\"cwd\":\"/tmp/project\",\"timestamp\":\"2026-12-04T06:00:00.000Z\"}\n";
        let exit = r#"{"type":"custom","customType":"session_exit","data":{"reason":"fixture-only-raw-reason","kind":"signal","recordedAt":"2026-12-04T06:05:00.000Z","pendingToolCalls":[{"args":"fixture-only-argument"}]}}"#;
        let path_text = path.to_str().expect("fixture path");
        let tail = format!("{header}{exit}\n");
        fs::write(&path, &tail).expect("fixture");
        let transcript = read_session_transcript(path_text, &root).expect("exit snapshot");
        assert_eq!(
            serde_json::to_value(transcript.recorded_exit).expect("narrow output"),
            serde_json::json!({"kind":"signal","recordedAt":"2026-12-04T06:05:00.000Z"})
        );
        assert!(read_session_answers(path_text, &root)
            .unwrap()
            .recorded_exit
            .is_none());
        assert!(
            read_session_transcript_with_limits(path_text, &root, 50, 90)
                .unwrap()
                .recorded_exit
                .is_none()
        );
        // Native title-slot header is a documented variant.
        let title = serialize_title_slot("Fixture", Some("user"), "2026-12-04T06:00:00Z").unwrap();
        fs::write(&path, format!("{title}{tail}")).expect("title fixture");
        assert!(read_session_transcript(path_text, &root)
            .unwrap()
            .recorded_exit
            .is_some());

        let summary = transcript.session;
        let different_header = tail.replace("\"/tmp/project\"", "\"/tmp/different\"");
        assert!(super::recorded_session_exit(different_header.as_bytes(), &summary).is_none());
        let title_change = title
            .trim_end()
            .replace("\"type\":\"title\"", "\"type\":\"title_change\"");
        for body in [
            format!("\n{tail}"),
            format!("{title}\n{tail}"),
            format!("{title_change}\n{tail}"),
            format!("{header}{exit}"), // an unterminated record may still be appended to
            format!("{tail}{{\"type\":\"custom\",\"customType\":\"session_activation\"}}\n"),
            format!("{tail}{{\"type\":\"message\""),
            format!("{header}{{malformed}}\n{exit}\n"),
            tail.replace("\"signal\"", "\"normal\""),
            tail.replace("\"signal\"", "\"unknown\""),
            tail.replace("2026-12-04T06:05:00.000Z", "fixture-only-date"),
            tail.replace("\"session_exit\"", "\"some_other_event\""),
            tail.replace("\"version\":3", "\"version\":2"),
            tail.replace(
                "\"version\":3",
                "\"version\":3,\"parentSession\":\"codex:fixture\"",
            ),
            header.to_owned(),
        ] {
            fs::write(&path, body).expect("negative fixture");
            assert!(read_session_transcript(path_text, &root)
                .unwrap()
                .recorded_exit
                .is_none());
        }
        fs::remove_dir_all(root).expect("remove fixture");
    }

    #[test]
    fn transcript_distinguishes_malformed_rows_from_an_incomplete_final_record() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-transcript-corruption-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("fixture root should be writable");
        let path = root.join("session.jsonl");
        let mut file = fs::File::create(&path).expect("fixture should be writable");
        file.write_all(concat!(
            "{\"type\":\"session\",\"id\":\"diagnostics\",\"cwd\":\"/tmp/project\"}\n",
            " \t\r\n",
            "{malformed-complete-record}\n",
            "{\"type\":\"unknown-future-event\",\"payload\":{}}\n",
            "{\"type\":\"message\",\"id\":\"first\",\"message\":{\"role\":\"user\",\"content\":\"first\"}}\n"
        ).as_bytes())
        .expect("complete records should be writable");
        file.write_all(&[0xff, b'\n'])
            .expect("invalid UTF-8 record should be writable");
        file.write_all(b"{\"type\":\"message\",\"id\":\"last\",\"message\":{\"role\":\"assistant\",\"content\":\"par")
            .expect("partial final record should be writable");
        drop(file);

        let partial = read_session_transcript(path.to_string_lossy().as_ref(), &root)
            .expect("partial transcript should remain readable");
        assert_eq!(partial.malformed_records, 2);
        assert!(partial.incomplete_last_record);
        assert!(!partial.truncated);
        assert_eq!(
            partial
                .entries
                .iter()
                .map(|entry| entry.id.as_str())
                .collect::<Vec<_>>(),
            ["first"]
        );

        let mut append = fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .expect("fixture should allow append");
        append
            .write_all(b"tial\"}}")
            .expect("final record should be completable without newline");
        drop(append);
        let complete = read_session_transcript(path.to_string_lossy().as_ref(), &root)
            .expect("completed transcript should be readable after refresh");
        assert_eq!(complete.malformed_records, 2);
        assert!(!complete.incomplete_last_record);
        assert_eq!(
            complete
                .entries
                .iter()
                .map(|entry| entry.id.as_str())
                .collect::<Vec<_>>(),
            ["first", "last"]
        );
        assert_eq!(complete.entries[1].text, "partial");
        fs::remove_dir_all(root).expect("fixture root should be removable");
    }

    #[test]
    fn transcript_budget_boundaries_do_not_create_corruption_warnings() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-transcript-boundaries-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("fixture root should be writable");
        let path = root.join("session.jsonl");
        let latest =
            r#"{"type":"message","id":"latest","message":{"role":"assistant","content":"latest"}}"#;
        let contents = format!(
            "{{\"type\":\"session\",\"id\":\"bounded\",\"cwd\":\"/tmp/project\"}}\n{{\"type\":\"message\",\"id\":\"first\",\"message\":{{\"role\":\"user\",\"content\":\"first\"}}}}\n{{\"type\":\"future-event\",\"text\":\"{}\"}}\n{latest}",
            "x".repeat(1_200)
        );
        fs::write(&path, contents).expect("fixture should be writable");

        // One tail begins exactly at a record, the other inside the skipped oversized row.
        for tail_limit in [latest.len(), latest.len() + 32] {
            let transcript = read_session_transcript_with_limits(
                path.to_string_lossy().as_ref(),
                &root,
                256,
                tail_limit,
            )
            .expect("bounded transcript should be readable");
            assert!(transcript.truncated);
            assert_eq!(transcript.malformed_records, 0);
            assert!(!transcript.incomplete_last_record);
            assert_eq!(
                transcript
                    .entries
                    .iter()
                    .map(|entry| entry.id.as_str())
                    .collect::<Vec<_>>(),
                ["first", "latest"]
            );
        }
        fs::remove_dir_all(root).expect("fixture root should be removable");
    }
    #[test]
    fn scan_sessions_retains_every_empty_session() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("omp-desktop-dedupe-{}-{nonce}", std::process::id()));
        let project_dir = root.join("project");
        fs::create_dir_all(&project_dir).expect("project dir should be writable");

        let empty1 = project_dir.join("empty1.jsonl");
        let empty2 = project_dir.join("empty2.jsonl");
        let untitled_msg = project_dir.join("untitled_msg.jsonl");
        let titled = project_dir.join("titled.jsonl");

        let empty_content = concat!(
            r#"{"type":"session","id":"s-empty-1","timestamp":"2026-07-22T00:00:00Z","cwd":"/tmp/project"}"#,
            "\n"
        );
        let empty_content2 = concat!(
            r#"{"type":"session","id":"s-empty-2","timestamp":"2026-07-22T00:00:10Z","cwd":"/tmp/project"}"#,
            "\n"
        );
        let untitled_msg_content = concat!(
            r#"{"type":"session","id":"s-untitled-msg","timestamp":"2026-07-22T00:00:08Z","cwd":"/tmp/project"}"#,
            "\n",
            r#"{"type":"message","id":"m1","message":{"role":"user","content":[{"type":"text","text":"Untitled chat in progress"}]}}"#,
            "\n"
        );
        let titled_content = concat!(
            r#"{"type":"title","title":"Real work session"}"#,
            "\n",
            r#"{"type":"session","id":"s-titled","timestamp":"2026-07-22T00:00:05Z","cwd":"/tmp/project"}"#,
            "\n"
        );

        fs::write(&empty1, empty_content).expect("empty1 fixture should be writable");
        fs::write(&empty2, empty_content2).expect("empty2 fixture should be writable");
        fs::write(&untitled_msg, untitled_msg_content)
            .expect("untitled_msg fixture should be writable");
        fs::write(&titled, titled_content).expect("titled fixture should be writable");

        let sessions = scan_sessions(&root)
            .expect("sessions should be scannable")
            .sessions;
        assert_eq!(sessions.len(), 4);
        assert!(sessions.iter().any(|s| s.title == "Real work session"));
        assert!(sessions
            .iter()
            .any(|s| s.id == "s-untitled-msg" && s.has_messages));
        assert!(sessions.iter().any(|session| {
            session.id == "s-untitled-msg" && session.title == "Untitled chat in progress"
        }));
        assert_eq!(
            sessions
                .iter()
                .filter(|s| !s.has_messages && s.title == "Новая сессия")
                .count(),
            2
        );

        fs::remove_dir_all(root).expect("test root should be removable");
    }
    #[test]
    fn scan_sessions_retains_system_only_and_roleless_custom_sessions() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("omp-desktop-system-{}-{nonce}", std::process::id()));
        let project_dir = root.join("project");
        fs::create_dir_all(&project_dir).expect("project dir should be writable");

        let system_only = project_dir.join("system_only.jsonl");
        let system_content = concat!(
            r#"{"type":"session","id":"s-system-only","timestamp":"2026-07-22T00:00:00Z","cwd":"/tmp/project"}"#,
            "\n",
            r#"{"type":"message","id":"m-sys","message":{"role":"system","content":[{"type":"text","text":"System prompt only"}]}}"#,
            "\n"
        );
        fs::write(&system_only, system_content).expect("system_only fixture should be writable");

        let roleless_custom = project_dir.join("roleless_custom.jsonl");
        let roleless_content = concat!(
            r#"{"type":"session","id":"s-roleless","timestamp":"2026-07-22T00:00:05Z","cwd":"/tmp/project"}"#,
            "\n",
            r#"{"type":"custom_message","id":"cm-1","content":"Internal system hook without role"}"#,
            "\n"
        );
        fs::write(&roleless_custom, roleless_content)
            .expect("roleless_custom fixture should be writable");

        let parsed_sys = parse_session_with_names(&system_only, &HashMap::new())
            .expect("parse should succeed")
            .expect("session summary should be returned");
        assert!(
            !parsed_sys.has_messages,
            "System-only message must not set has_messages to true"
        );

        let parsed_roleless = parse_session_with_names(&roleless_custom, &HashMap::new())
            .expect("parse should succeed")
            .expect("session summary should be returned");
        assert!(
            !parsed_roleless.has_messages,
            "Roleless custom message must not set has_messages to true"
        );

        let sessions = scan_sessions(&root)
            .expect("sessions should be scannable")
            .sessions;
        assert_eq!(
            sessions.len(),
            2,
            "Session inventory must not silently hide empty entries"
        );

        fs::remove_dir_all(root).expect("test root should be removable");
    }

    #[test]
    fn restorable_model_preserves_temporary_but_not_fallback() {
        let models = HashMap::from([
            ("default".to_owned(), "provider/default".to_owned()),
            ("fallback".to_owned(), "provider/fallback".to_owned()),
            ("temporary".to_owned(), "provider/temporary".to_owned()),
        ]);

        assert_eq!(
            restorable_session_model(&models, Some("fallback")).as_deref(),
            Some("provider/default")
        );
        assert_eq!(
            restorable_session_model(&models, Some("temporary")).as_deref(),
            Some("provider/temporary")
        );
    }
    #[test]
    fn delete_session_removes_jsonl_and_artifacts_but_rejects_external_files() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-delete-session-{}-{nonce}",
            std::process::id()
        ));
        let session = root.join("project").join("session.jsonl");
        let artifacts = session.with_extension("");
        fs::create_dir_all(&artifacts).expect("artifact fixture should be creatable");
        fs::write(&session, "{}\n").expect("session fixture should be writable");
        fs::write(artifacts.join("tool.log"), "artifact").expect("artifact should be writable");

        let stage_file = session.with_file_name(".session.jsonl-stage.test.1");
        let stage_artifacts = session.with_file_name(".session.artifacts-stage.test.1");
        let marker = session.with_file_name(".session.import-txn.test.1");
        let backup = session.with_file_name(".session.artifacts-backup.test.1");
        fs::write(&stage_file, b"new session").unwrap();
        fs::create_dir(&stage_artifacts).unwrap();
        let transaction =
            ImportTransaction::new(&session, &stage_file, &stage_artifacts, Some(&backup)).unwrap();
        fs::write(&marker, serde_json::to_vec(&transaction).unwrap()).unwrap();
        let lease = SessionLease::acquire(&session, SessionLeasePurpose::Delete, false).unwrap();
        delete_session(session.to_string_lossy().as_ref(), &root, &lease)
            .expect("deletion should recover its marker without reacquiring its own lease");
        assert!(!marker.exists() && !stage_file.exists() && !stage_artifacts.exists());
        assert!(!session.exists());
        assert!(!artifacts.exists());

        let external = root.with_extension("external.jsonl");
        fs::write(&external, "{}\n").expect("external fixture should be writable");
        assert!(delete_session(external.to_string_lossy().as_ref(), &root, &lease).is_err());
        assert!(external.exists());
        fs::remove_file(external).expect("external fixture should be removable");
        drop(lease);
        fs::remove_dir_all(root).expect("fixture root should be removable");
    }

    #[test]
    fn codex_sessions_keep_only_newest_file_for_each_id() {
        let summary = |id: &str, file_path: &str, updated_at: u64| CodexSessionSummary {
            id: id.to_owned(),
            title: id.to_owned(),
            cwd: "/tmp/project".to_owned(),
            file_path: file_path.to_owned(),
            created_at: String::new(),
            updated_at,
            model: None,
            preview: String::new(),
        };
        let sessions = deduplicate_codex_sessions(vec![
            summary("same", "older.jsonl", 10),
            summary("other", "other.jsonl", 20),
            summary("same", "newer.jsonl", 30),
        ]);

        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0].file_path, "newer.jsonl");
        assert_eq!(sessions[1].file_path, "other.jsonl");
    }

    #[test]
    fn codex_title_prefers_index_and_skips_instruction_turns() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "omp-desktop-codex-session-{}-{nonce}.jsonl",
            std::process::id()
        ));
        let lines = [
            serde_json::json!({
                "timestamp": "2026-07-19T13:51:32.094Z",
                "type": "session_meta",
                "payload": {
                    "session_id": "codex-test-session",
                    "cwd": "/tmp/project",
                    "model_provider": "codex-lb"
                }
            }),
            serde_json::json!({
                "type": "turn_context",
                "payload": { "model": "gpt-5.6-sol" }
            }),
            serde_json::json!({
                "type": "turn_context",
                "payload": { "model": "gpt-5.6-sol" }
            }),
            serde_json::json!({
                "type": "response_item",
                "payload": {
                    "role": "user",
                    "content": [{"input_text": "# AGENTS.md instructions\n<INSTRUCTIONS>"}]
                }
            }),
            serde_json::json!({
                "type": "event_msg",
                "payload": {
                    "type": "user_message",
                    "message": "Настоящая задача пользователя"
                }
            }),
        ];
        let contents = lines
            .iter()
            .map(|line| format!("{line}\n"))
            .collect::<String>();
        fs::write(&path, contents).expect("fixture should be writable");

        let mut thread_names = HashMap::new();
        thread_names.insert("codex-test-session".to_owned(), "Имя из Codex".to_owned());
        let indexed = parse_codex_session_with_names(&path, &thread_names)
            .expect("fixture should be readable")
            .expect("fixture should contain a Codex session");
        let fallback = parse_codex_session_with_names(&path, &HashMap::new())
            .expect("fixture should be readable")
            .expect("fixture should contain a Codex session");
        fs::remove_file(&path).expect("fixture should be removable");

        assert_eq!(indexed.title, "Имя из Codex");
        assert_eq!(indexed.preview, "Настоящая задача пользователя");
        assert_eq!(fallback.title, "Настоящая задача пользователя");
        assert_eq!(indexed.model.as_deref(), Some("codex-lb/gpt-5.6-sol"));
    }
    #[test]
    fn imported_session_keeps_local_title_over_codex_index() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "omp-desktop-imported-session-{}-{nonce}.jsonl",
            std::process::id()
        ));
        let contents = concat!(
            r##"{"type":"title","v":1,"title":"Переименовано вручную","source":"user","updatedAt":"2026-07-20T10:00:00Z","pad":""}"##,
            "\n",
            r##"{"type":"session","version":3,"id":"imported-session","timestamp":"2026-07-20T10:00:00Z","cwd":"/tmp/project","title":"# AGENTS.md instructions","parentSession":"codex:codex-test-session"}"##,
            "\n"
        );
        fs::write(&path, contents).expect("fixture should be writable");

        let mut thread_names = HashMap::new();
        thread_names.insert("codex-test-session".to_owned(), "Имя из Codex".to_owned());
        let renamed = parse_session_with_names(&path, &thread_names)
            .expect("fixture should be readable")
            .expect("fixture should contain a session header");

        let synthetic_path = std::env::temp_dir().join(format!(
            "omp-desktop-imported-synthetic-{}-{nonce}.jsonl",
            std::process::id()
        ));
        let synthetic_contents = concat!(
            r##"{"type":"title","v":1,"title":"# AGENTS.md instructions","updatedAt":"2026-07-20T10:00:00Z","pad":""}"##,
            "\n",
            r##"{"type":"session","version":3,"id":"imported-synthetic","timestamp":"2026-07-20T10:00:00Z","cwd":"/tmp/project","title":"# AGENTS.md instructions","parentSession":"codex:codex-test-session"}"##,
            "\n"
        );
        fs::write(&synthetic_path, synthetic_contents).expect("fixture should be writable");
        let recovered = parse_session_with_names(&synthetic_path, &thread_names)
            .expect("fixture should be readable")
            .expect("fixture should contain a session header");

        fs::remove_file(&path).expect("fixture should be removable");
        fs::remove_file(&synthetic_path).expect("fixture should be removable");

        assert_eq!(renamed.title, "Переименовано вручную");
        assert_eq!(recovered.title, "Имя из Codex");
    }
    #[test]
    fn codex_import_writes_complete_assistant_messages() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-codex-import-{}-{nonce}",
            std::process::id()
        ));
        let project = root.join("project");
        let session_root = root.join("sessions");
        let source = root.join("codex.jsonl");
        fs::create_dir_all(&project).expect("project fixture should be creatable");
        let lines = [
            serde_json::json!({
                "timestamp": "2026-07-20T11:10:00.000Z",
                "type": "session_meta",
                "payload": {
                    "session_id": "codex-import-test",
                    "cwd": "/tmp/source",
                    "model_provider": "codex-lb"
                }
            }),
            serde_json::json!({
                "timestamp": "2026-07-20T11:10:00.100Z",
                "type": "turn_context",
                "payload": { "model": "gpt-5.6-sol" }
            }),
            serde_json::json!({
                "timestamp": "2026-07-20T11:10:01.000Z",
                "type": "response_item",
                "payload": {
                    "type": "message",
                    "role": "assistant",
                    "content": [{"type": "output_text", "text": "Imported answer"}]
                }
            }),
        ];
        let contents = lines
            .iter()
            .map(|line| format!("{line}\n"))
            .collect::<String>();
        fs::write(&source, contents).expect("Codex fixture should be writable");
        let project_path = project
            .to_string_lossy()
            .trim_start_matches(r"\\?\")
            .to_owned();

        let imported = import_session(
            &ImportSessionRequest {
                path: source.to_string_lossy().into_owned(),
                target_cwd: project_path,
                mode: ImportMode::Skip,
            },
            &session_root,
        )
        .expect("Codex fixture should import");
        assert_eq!(imported.status, ImportItemStatus::Imported);
        let imported_path = imported
            .destination_path
            .expect("successful import should have a destination");
        let imported = fs::read_to_string(imported_path).expect("import should be readable");
        let assistant = imported
            .lines()
            .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
            .find(|entry| {
                entry
                    .pointer("/message/role")
                    .and_then(serde_json::Value::as_str)
                    == Some("assistant")
            })
            .expect("import should contain an assistant message");
        fs::remove_dir_all(&root).expect("fixture should be removable");

        assert_eq!(
            assistant
                .pointer("/message/usage/cacheRead")
                .and_then(serde_json::Value::as_u64),
            Some(0)
        );
        assert_eq!(
            assistant
                .pointer("/message/usage/cost/total")
                .and_then(serde_json::Value::as_u64),
            Some(0)
        );
        assert_eq!(
            assistant
                .pointer("/message/provider")
                .and_then(serde_json::Value::as_str),
            Some("codex-lb")
        );
        assert_eq!(
            assistant
                .pointer("/message/model")
                .and_then(serde_json::Value::as_str),
            Some("gpt-5.6-sol")
        );
        assert_eq!(
            assistant
                .pointer("/message/stopReason")
                .and_then(serde_json::Value::as_str),
            Some("stop")
        );
        assert!(assistant
            .pointer("/message/timestamp")
            .and_then(serde_json::Value::as_u64)
            .is_some());
    }
    #[test]
    fn import_test_thread_names_are_nested_and_thread_local() {
        let isolated = IsolatedCodexThreadNames::new();
        super::TEST_CODEX_THREAD_NAMES.with(|names| {
            names
                .borrow_mut()
                .as_mut()
                .unwrap()
                .insert("synthetic-session".to_owned(), "synthetic-title".to_owned());
        });
        {
            let _nested = IsolatedCodexThreadNames::new();
            assert!(super::load_codex_thread_names().titles.is_empty());
        }
        thread::spawn(|| {
            let _other_thread = IsolatedCodexThreadNames::new();
            assert!(super::load_codex_thread_names().titles.is_empty());
        })
        .join()
        .unwrap();
        assert_eq!(
            super::load_codex_thread_names()
                .titles
                .get("synthetic-session"),
            Some(&"synthetic-title".to_owned())
        );
        drop(isolated);
        // Inspect the override itself; do not fall back to the user's real index.
        assert!(super::TEST_CODEX_THREAD_NAMES.with(|names| names.borrow().is_none()));
    }

    #[test]
    fn invalid_codex_json_fails_before_creating_history() {
        let _isolated_names = IsolatedCodexThreadNames::new();
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-codex-json-{}-{nonce}",
            std::process::id()
        ));
        let project = root.join("project");
        let session_root = root.join("sessions");
        let source = root.join("codex.jsonl");
        fs::create_dir_all(&project).unwrap();
        let header = serde_json::json!({
            "type": "session_meta",
            "payload": {"session_id": "codex-json", "cwd": "/synthetic/project"}
        });
        for tail in [
            "{malformed}\n",
            "{\"type\":\"response_item\",\"payload\":",
            "{\"type\":\"future_metadata\",\"payload\":}\n",
        ] {
            let bytes = format!("{header}\n\n{tail}").into_bytes();
            fs::write(&source, &bytes).unwrap();
            for mode in [ImportMode::Skip, ImportMode::Update, ImportMode::Copy] {
                let result = import_sessions(
                    &[ImportSessionRequest {
                        path: source.to_string_lossy().into_owned(),
                        target_cwd: project.to_string_lossy().into_owned(),
                        mode,
                    }],
                    &session_root,
                    &HashSet::new(),
                );
                assert_eq!(result[0].status, ImportItemStatus::Failed);
                assert_eq!(result[0].destination_path, None);
                let message = result[0].message.as_deref().unwrap();
                assert!(message.starts_with("[session_import_invalid_codex_json]"));
                assert!(message.ends_with("строке 3"));
                assert!(!message.contains(tail.trim()));
                assert_eq!(fs::read(&source).unwrap(), bytes);
                assert!(!session_root.exists());
            }
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn invalid_codex_json_update_preserves_history_and_allows_explicit_retry() {
        let _isolated_names = IsolatedCodexThreadNames::new();
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-codex-json-update-{}-{nonce}",
            std::process::id()
        ));
        let project = root.join("project");
        let session_root = root.join("sessions");
        let source = root.join("codex.jsonl");
        fs::create_dir_all(&project).unwrap();
        let header = serde_json::json!({
            "type": "session_meta",
            "payload": {"session_id": "codex-json-update", "cwd": "/synthetic/project"}
        });
        let answer = serde_json::json!({
            "type": "response_item",
            "payload": {
                "type": "message", "role": "assistant",
                "content": [{"type": "output_text", "text": "kept answer"}]
            }
        });
        let valid = format!("{header}\n{answer}\n");
        fs::write(&source, &valid).unwrap();
        let mut request = ImportSessionRequest {
            path: source.to_string_lossy().into_owned(),
            target_cwd: project.to_string_lossy().into_owned(),
            mode: ImportMode::Skip,
        };
        let first = import_session(&request, &session_root).unwrap();
        assert_eq!(first.status, ImportItemStatus::Imported);
        let destination = first.destination_path.unwrap();
        let original = fs::read(&destination).unwrap();
        let sidecar = Path::new(&destination).with_extension("");
        fs::create_dir_all(&sidecar).unwrap();
        fs::write(sidecar.join("kept.txt"), "existing artifact").unwrap();
        let parent = Path::new(&destination).parent().unwrap();
        let original_entries = fs::read_dir(parent)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect::<BTreeSet<_>>();
        for tail in [
            "{malformed-answer}\n",
            "{\"type\":\"response_item\",\"payload\":",
        ] {
            let corrupt = format!("{header}\n{tail}");
            fs::write(&source, &corrupt).unwrap();
            for mode in [ImportMode::Update, ImportMode::Skip, ImportMode::Copy] {
                request.mode = mode;
                let result = import_sessions(&[request.clone()], &session_root, &HashSet::new());
                assert_eq!(result[0].status, ImportItemStatus::Failed);
                assert_eq!(result[0].destination_path, None);
                assert!(result[0]
                    .message
                    .as_deref()
                    .unwrap()
                    .starts_with("[session_import_invalid_codex_json]"));
                assert_eq!(fs::read(&source).unwrap(), corrupt.as_bytes());
                assert_eq!(fs::read(&destination).unwrap(), original);
                assert_eq!(
                    fs::read_to_string(sidecar.join("kept.txt")).unwrap(),
                    "existing artifact"
                );
                let entries = fs::read_dir(parent)
                    .unwrap()
                    .map(|entry| entry.unwrap().file_name())
                    .collect::<BTreeSet<_>>();
                assert_eq!(entries, original_entries);
            }
        }
        fs::write(&source, valid.replace("kept answer", "completed answer")).unwrap();
        request.mode = ImportMode::Update;
        let retried = import_session(&request, &session_root).unwrap();
        assert_eq!(retried.status, ImportItemStatus::Updated);
        assert_eq!(
            retried.destination_path.as_deref(),
            Some(destination.as_str())
        );
        let transcript = read_session_transcript(&destination, &session_root).unwrap();
        assert!(transcript
            .entries
            .iter()
            .any(|entry| entry.text == "completed answer"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn codex_json_validation_preserves_valid_records_and_mixed_batch_results() {
        let _isolated_names = IsolatedCodexThreadNames::new();
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-codex-json-batch-{}-{nonce}",
            std::process::id()
        ));
        let project = root.join("project");
        let session_root = root.join("sessions");
        fs::create_dir_all(&project).unwrap();
        let header = serde_json::json!({
            "type": "session_meta",
            "payload": {"session_id": "codex-json-batch", "cwd": "/synthetic/project"}
        });
        let answer = serde_json::json!({
            "type": "response_item",
            "payload": {
                "type": "message", "role": "assistant",
                "content": [{"type": "output_text", "text": "Кириллица 😀 �"}]
            }
        });
        let unknown = serde_json::json!({"type": "future_metadata", "payload": [1, true, null]});
        let fixtures = [
            ("invalid.jsonl", format!("{header}\n{{malformed}}\n")),
            (
                "valid.jsonl",
                format!("{header}\r\n \t\r\n{unknown}\r\nnull\r\n{answer}"),
            ),
            (
                "omp.jsonl",
                concat!(
                    "{\"type\":\"session\",\"id\":\"omp-json-control\",\"cwd\":\"/synthetic/project\"}\n",
                    "{malformed-omp}\n"
                )
                .to_owned(),
            ),
        ];
        let requests = fixtures
            .iter()
            .map(|(name, text)| {
                let source = root.join(name);
                fs::write(&source, text).unwrap();
                ImportSessionRequest {
                    path: source.to_string_lossy().into_owned(),
                    target_cwd: project.to_string_lossy().into_owned(),
                    mode: ImportMode::Skip,
                }
            })
            .collect::<Vec<_>>();
        let results = import_sessions(&requests, &session_root, &HashSet::new());
        assert_eq!(results.len(), fixtures.len());
        assert_eq!(results[0].status, ImportItemStatus::Failed);
        for index in [1, 2] {
            assert_eq!(results[index].status, ImportItemStatus::Imported);
            assert_eq!(results[index].message, None);
        }
        let codex = read_session_transcript(
            results[1].destination_path.as_deref().unwrap(),
            &session_root,
        )
        .unwrap();
        assert!(codex
            .entries
            .iter()
            .any(|entry| entry.text == "Кириллица 😀 �"));
        assert_eq!(codex.malformed_records, 0);
        let omp_path = results[2].destination_path.as_deref().unwrap();
        assert!(fs::read_to_string(omp_path)
            .unwrap()
            .contains("{malformed-omp}\n"));
        let omp = read_session_transcript(omp_path, &session_root).unwrap();
        assert_eq!(omp.malformed_records, 1);
        for (name, text) in fixtures {
            assert_eq!(fs::read(root.join(name)).unwrap(), text.as_bytes());
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn invalid_utf8_import_fails_before_creating_history() {
        let _isolated_names = IsolatedCodexThreadNames::new();
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-invalid-utf8-import-{}-{nonce}",
            std::process::id()
        ));
        let project = root.join("project");
        let session_root = root.join("sessions");
        let source = root.join("source.jsonl");
        fs::create_dir_all(&project).unwrap();
        let mut bytes = b"{\"type\":\"session\",\"id\":\"utf8-source\",\"cwd\":\"/synthetic/project\"}\n{\"type\":\"message\",\"id\":\"answer\",\"message\":{\"role\":\"assistant\",\"content\":\"before ".to_vec();
        bytes.push(0xff);
        bytes.extend_from_slice(b" after\"}}\n");
        fs::write(&source, &bytes).unwrap();
        // The ordinary reader must still expose corruption in the original.
        let original = read_session_transcript(source.to_str().unwrap(), &root).unwrap();
        assert_eq!(original.malformed_records, 1);
        for mode in [ImportMode::Skip, ImportMode::Update, ImportMode::Copy] {
            let result = import_sessions(
                &[ImportSessionRequest {
                    path: source.to_string_lossy().into_owned(),
                    target_cwd: project.to_string_lossy().into_owned(),
                    mode,
                }],
                &session_root,
                &HashSet::new(),
            );
            assert_eq!(result.len(), 1);
            assert_eq!(result[0].status, ImportItemStatus::Failed);
            assert_eq!(result[0].destination_path, None);
            assert!(result[0]
                .message
                .as_deref()
                .unwrap()
                .starts_with("[session_import_invalid_encoding]"));
            assert_eq!(fs::read(&source).unwrap(), bytes);
            assert!(!session_root.exists());
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn invalid_utf8_update_preserves_existing_history_and_artifacts() {
        let _isolated_names = IsolatedCodexThreadNames::new();
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-utf8-update-{}-{nonce}",
            std::process::id()
        ));
        let project = root.join("project");
        let session_root = root.join("sessions");
        let source = root.join("source.jsonl");
        fs::create_dir_all(&project).unwrap();
        let valid = concat!(
            "{\"type\":\"session\",\"id\":\"utf8-source\",\"cwd\":\"/synthetic/project\"}\n",
            "{\"type\":\"message\",\"id\":\"answer\",\"message\":{\"role\":\"assistant\",\"content\":\"Кириллица 😀 �\"}}\n"
        );
        fs::write(&source, valid).unwrap();
        fs::create_dir_all(source.with_extension("")).unwrap();
        fs::write(source.with_extension("").join("kept.txt"), "original").unwrap();
        let mut request = ImportSessionRequest {
            path: source.to_string_lossy().into_owned(),
            target_cwd: project.to_string_lossy().into_owned(),
            mode: ImportMode::Skip,
        };
        let first = import_session(&request, &session_root).unwrap();
        let destination = first.destination_path.unwrap();
        let original = fs::read(&destination).unwrap();
        let transcript = read_session_transcript(&destination, &session_root).unwrap();
        assert_eq!(transcript.malformed_records, 0);
        assert!(transcript
            .entries
            .iter()
            .any(|entry| entry.text == "Кириллица 😀 �"));
        // Actual U+FFFD is valid Unicode, not a reason to reject a source.
        assert_eq!(
            import_session(&request, &session_root).unwrap().status,
            ImportItemStatus::Skipped
        );
        let mut corrupt = valid.as_bytes().to_vec();
        let index = corrupt
            .windows("Кириллица".len())
            .position(|part| part == "Кириллица".as_bytes())
            .unwrap();
        corrupt[index] = 0xff;
        fs::write(&source, &corrupt).unwrap();
        fs::write(source.with_extension("").join("kept.txt"), "replacement").unwrap();
        let original_entries = fs::read_dir(Path::new(&destination).parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect::<BTreeSet<_>>();
        for mode in [ImportMode::Update, ImportMode::Skip, ImportMode::Copy] {
            request.mode = mode;
            let error = import_session(&request, &session_root).unwrap_err();
            assert!(error.starts_with("[session_import_invalid_encoding]"));
            assert_eq!(fs::read(&source).unwrap(), corrupt);
            assert_eq!(fs::read(&destination).unwrap(), original);
            assert_eq!(
                fs::read_to_string(Path::new(&destination).with_extension("").join("kept.txt"))
                    .unwrap(),
                "original"
            );
            // A rejected import must leave no stage, marker or copy behind.
            let entries = fs::read_dir(Path::new(&destination).parent().unwrap())
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect::<BTreeSet<_>>();
            assert_eq!(entries, original_entries);
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn codex_import_preserves_unicode_and_rejects_corruption_even_in_skip_mode() {
        let _isolated_names = IsolatedCodexThreadNames::new();
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-codex-utf8-{}-{nonce}",
            std::process::id()
        ));
        let project = root.join("project");
        let session_root = root.join("sessions");
        let source = root.join("codex.jsonl");
        fs::create_dir_all(&project).unwrap();
        let valid = [
            serde_json::json!({
                "timestamp": "2026-07-20T11:10:00.000Z",
                "type": "session_meta",
                "payload": {"session_id": "codex-utf8", "cwd": "/synthetic/project"}
            }),
            serde_json::json!({
                "timestamp": "2026-07-20T11:10:01.000Z",
                "type": "response_item",
                "payload": {
                    "type": "message", "role": "assistant",
                    "content": [{"type": "output_text", "text": "Кириллица 😀 � marker"}]
                }
            }),
        ]
        .iter()
        .map(|line| format!("{line}\n"))
        .collect::<String>();
        fs::write(&source, &valid).unwrap();
        let mut request = ImportSessionRequest {
            path: source.to_string_lossy().into_owned(),
            target_cwd: project.to_string_lossy().into_owned(),
            mode: ImportMode::Skip,
        };
        let first = import_session(&request, &session_root).unwrap();
        assert_eq!(first.status, ImportItemStatus::Imported);
        let destination = first.destination_path.unwrap();
        let original = fs::read(&destination).unwrap();
        let transcript = read_session_transcript(&destination, &session_root).unwrap();
        assert_eq!(transcript.malformed_records, 0);
        assert!(transcript
            .entries
            .iter()
            .any(|entry| entry.text == "Кириллица 😀 � marker"));
        assert_eq!(
            import_session(&request, &session_root).unwrap().status,
            ImportItemStatus::Skipped
        );
        let mut corrupt = valid.into_bytes();
        let index = corrupt
            .windows(b"marker".len())
            .position(|part| part == b"marker")
            .unwrap();
        corrupt[index] = 0xff;
        fs::write(&source, &corrupt).unwrap();
        let original_entries = fs::read_dir(Path::new(&destination).parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect::<BTreeSet<_>>();
        for mode in [ImportMode::Skip, ImportMode::Update, ImportMode::Copy] {
            request.mode = mode;
            let result = import_sessions(&[request.clone()], &session_root, &HashSet::new());
            assert_eq!(result[0].status, ImportItemStatus::Failed);
            assert_eq!(result[0].destination_path, None);
            assert!(result[0]
                .message
                .as_deref()
                .unwrap()
                .starts_with("[session_import_invalid_encoding]"));
            assert_eq!(fs::read(&source).unwrap(), corrupt);
            assert_eq!(fs::read(&destination).unwrap(), original);
            let entries = fs::read_dir(Path::new(&destination).parent().unwrap())
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect::<BTreeSet<_>>();
            assert_eq!(entries, original_entries);
        }
        let fresh_root = root.join("fresh-sessions");
        request.mode = ImportMode::Skip;
        assert!(import_session(&request, &fresh_root)
            .unwrap_err()
            .starts_with("[session_import_invalid_encoding]"));
        assert!(!fresh_root.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn mixed_import_batch_keeps_valid_items_after_invalid_and_incomplete_utf8() {
        let _isolated_names = IsolatedCodexThreadNames::new();
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-batch-utf8-{}-{nonce}",
            std::process::id()
        ));
        let project = root.join("project");
        let session_root = root.join("sessions");
        fs::create_dir_all(&project).unwrap();
        let codex = concat!(
            "{\"timestamp\":\"2026-07-20T11:10:00.000Z\",\"type\":\"session_meta\",\"payload\":{\"session_id\":\"batch-codex\",\"cwd\":\"/synthetic/project\"}}\n",
            "{\"timestamp\":\"2026-07-20T11:10:01.000Z\",\"type\":\"response_item\",\"payload\":{\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"output_text\",\"text\":\"valid codex\"}]}}\n"
        );
        let omp = concat!(
            "{\"type\":\"session\",\"id\":\"batch-omp\",\"cwd\":\"/synthetic/project\"}\n",
            "{\"type\":\"message\",\"id\":\"answer\",\"message\":{\"role\":\"assistant\",\"content\":\"valid omp\"}}\n"
        );
        let mut invalid = codex.as_bytes().to_vec();
        invalid.push(0xff);
        let mut incomplete = omp.as_bytes().to_vec();
        incomplete.extend_from_slice(&[0xe2, 0x82]);
        let fixtures = [
            ("invalid-codex.jsonl", invalid),
            ("valid-omp.jsonl", omp.as_bytes().to_vec()),
            ("incomplete-omp.jsonl", incomplete),
            ("valid-codex.jsonl", codex.as_bytes().to_vec()),
        ];
        let requests = fixtures
            .iter()
            .map(|(name, bytes)| {
                let source = root.join(name);
                fs::write(&source, bytes).unwrap();
                ImportSessionRequest {
                    path: source.to_string_lossy().into_owned(),
                    target_cwd: project.to_string_lossy().into_owned(),
                    mode: ImportMode::Skip,
                }
            })
            .collect::<Vec<_>>();
        let result = import_sessions(&requests, &session_root, &HashSet::new());
        assert_eq!(result.len(), 4);
        for (index, ((name, bytes), item)) in fixtures.iter().zip(&result).enumerate() {
            assert_eq!(fs::read(root.join(name)).unwrap(), *bytes);
            assert_eq!(item.source_path, requests[index].path);
            if index == 0 || index == 2 {
                assert_eq!(item.status, ImportItemStatus::Failed);
                assert_eq!(item.destination_path, None);
                assert!(item
                    .message
                    .as_deref()
                    .unwrap()
                    .starts_with("[session_import_invalid_encoding]"));
            } else {
                assert_eq!(item.status, ImportItemStatus::Imported);
                assert_eq!(item.message, None);
                let transcript = read_session_transcript(
                    item.destination_path.as_deref().unwrap(),
                    &session_root,
                )
                .unwrap();
                assert_eq!(transcript.malformed_records, 0);
                let expected = if index == 1 {
                    "valid omp"
                } else {
                    "valid codex"
                };
                assert!(transcript
                    .entries
                    .iter()
                    .any(|entry| entry.text == expected));
            }
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn import_preserves_literal_target_folder_and_neighbor_history() {
        let _isolated_names = IsolatedCodexThreadNames::new();
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-import-literal-target-{}-{nonce}",
            std::process::id()
        ));
        let neighbor = root.join("project");
        let source = root.join("source.jsonl");
        fs::create_dir_all(&neighbor).unwrap();
        let original = concat!(
            r#"{"type":"session","id":"literal-target","cwd":"/synthetic/source"}"#,
            "\n"
        );
        let updated = format!(
            "{original}{}\n",
            r#"{"type":"message","id":"new-message","message":{"role":"user","content":"new source"}}"#
        );
        for (suffix_index, suffix) in ["\u{00a0}", "\u{2003}"].iter().enumerate() {
            let target = root.join(format!("project{suffix}"));
            fs::create_dir_all(&target).unwrap();
            let target_cwd = super::canonical_project_path(target.to_str().unwrap())
                .unwrap()
                .to_string_lossy()
                .into_owned();
            assert_ne!(
                target.canonicalize().unwrap(),
                neighbor.canonicalize().unwrap()
            );
            for (mode_index, mode) in [ImportMode::Skip, ImportMode::Update, ImportMode::Copy]
                .into_iter()
                .enumerate()
            {
                let session_root = root.join(format!("sessions-{suffix_index}-{mode_index}"));
                fs::write(&source, original).unwrap();
                let neighbor_import = import_session(
                    &ImportSessionRequest {
                        path: source.to_string_lossy().into_owned(),
                        target_cwd: neighbor.to_string_lossy().into_owned(),
                        mode: ImportMode::Skip,
                    },
                    &session_root,
                )
                .unwrap();
                let neighbor_path = neighbor_import.destination_path.unwrap();
                let neighbor_bytes = fs::read(&neighbor_path).unwrap();
                fs::write(&source, &updated).unwrap();
                let result = import_session(
                    &ImportSessionRequest {
                        path: source.to_string_lossy().into_owned(),
                        target_cwd: target.to_string_lossy().into_owned(),
                        mode,
                    },
                    &session_root,
                )
                .unwrap();
                let destination = result.destination_path.unwrap();
                assert_eq!(
                    Path::new(&destination).parent().unwrap(),
                    session_root.join(encode_session_dir_name(&target_cwd))
                );
                let body = fs::read_to_string(&destination).unwrap();
                let header = body
                    .lines()
                    .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
                    .find(|value| value["type"] == "session")
                    .unwrap();
                assert_eq!(header["cwd"].as_str(), Some(target_cwd.as_str()));
                assert!(body.contains("new source"));
                assert_eq!(fs::read(&neighbor_path).unwrap(), neighbor_bytes);
                assert_eq!(
                    fs::read_dir(Path::new(&neighbor_path).parent().unwrap())
                        .unwrap()
                        .count(),
                    1
                );
                assert_eq!(fs::read_to_string(&source).unwrap(), updated);
            }
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn import_accepts_literal_target_without_a_trimmed_neighbor() {
        let _isolated_names = IsolatedCodexThreadNames::new();
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-import-literal-only-{}-{nonce}",
            std::process::id()
        ));
        let target = root.join("project\u{00a0}");
        let source = root.join("source.jsonl");
        fs::create_dir_all(&target).unwrap();
        fs::write(
            &source,
            r#"{"type":"session","id":"literal-only","cwd":"/synthetic/source"}"#,
        )
        .unwrap();
        assert!(!root.join("project").exists());
        for (index, mode) in [ImportMode::Skip, ImportMode::Update, ImportMode::Copy]
            .into_iter()
            .enumerate()
        {
            let result = import_session(
                &ImportSessionRequest {
                    path: source.to_string_lossy().into_owned(),
                    target_cwd: target.to_string_lossy().into_owned(),
                    mode,
                },
                &root.join(format!("sessions-{index}")),
            );
            assert!(result.is_ok());
        }
        assert!(!root.join("project").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn import_rejects_missing_literal_target_without_using_a_neighbor() {
        let _isolated_names = IsolatedCodexThreadNames::new();
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-import-missing-literal-{}-{nonce}",
            std::process::id()
        ));
        let neighbor = root.join("project");
        let target = root.join("project\u{00a0}");
        let source = root.join("source.jsonl");
        let session_root = root.join("sessions");
        fs::create_dir_all(&neighbor).unwrap();
        let bytes = r#"{"type":"session","id":"missing-literal","cwd":"/synthetic/source"}"#;
        fs::write(&source, bytes).unwrap();
        assert!(!target.exists());
        for mode in [ImportMode::Skip, ImportMode::Update, ImportMode::Copy] {
            let result = import_sessions(
                &[ImportSessionRequest {
                    path: source.to_string_lossy().into_owned(),
                    target_cwd: target.to_string_lossy().into_owned(),
                    mode,
                }],
                &session_root,
                &HashSet::new(),
            );
            assert_eq!(result[0].status, ImportItemStatus::Failed);
            assert_eq!(result[0].destination_path, None);
            assert!(!session_root.exists());
            assert_eq!(fs::read_to_string(&source).unwrap(), bytes);
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn copy_warning_eligibility_matches_the_windows_utf16_path_boundary() {
        use super::{copy_local_links_may_not_open_on, windows_session_local_uses_temp};
        let short_name = format!("{}.jsonl", "a".repeat(173));
        let long_name = format!("{}.jsonl", "a".repeat(174));
        let wide_name = format!("{}.jsonl", "😀".repeat(87));
        let short = Path::new(&short_name);
        let long = Path::new(&long_name);
        assert!(!windows_session_local_uses_temp(short));
        assert!(windows_session_local_uses_temp(long));
        assert!(windows_session_local_uses_temp(Path::new(&wide_name)));
        for status in [ImportItemStatus::Imported, ImportItemStatus::Copied] {
            assert!(!copy_local_links_may_not_open_on(
                true, status, short, short
            ));
            assert!(copy_local_links_may_not_open_on(true, status, short, long));
            assert!(copy_local_links_may_not_open_on(true, status, long, short));
            assert!(copy_local_links_may_not_open_on(true, status, long, long));
            assert!(!copy_local_links_may_not_open_on(false, status, long, long));
        }
        for status in [
            ImportItemStatus::Updated,
            ImportItemStatus::Skipped,
            ImportItemStatus::Failed,
        ] {
            assert!(!copy_local_links_may_not_open_on(true, status, long, long));
        }
    }

    #[cfg(unix)]
    #[test]
    fn copy_warning_measures_the_resolved_destination_directory() {
        use super::{copy_local_links_may_not_open_on, windows_session_local_uses_temp};
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("omp-link-{nonce}"));
        let long_dir = root.join("x".repeat(180));
        fs::create_dir_all(&long_dir).unwrap();
        let short_alias = root.join("alias");
        std::os::unix::fs::symlink(&long_dir, &short_alias).unwrap();
        let short_destination = short_alias.join("new.jsonl");
        assert!(!windows_session_local_uses_temp(&short_destination));
        assert!(!short_destination.exists());
        assert!(copy_local_links_may_not_open_on(
            true,
            ImportItemStatus::Copied,
            Path::new("source.jsonl"),
            &short_destination,
        ));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn copy_warning_reads_retained_message_text_not_artifact_paths_or_unrelated_metadata() {
        use super::retained_omp_message_mentions_local_link as mentions;
        for text in [
            "[Log](local://42.log)",
            "<local://Report file.md>",
            "See local://out.log",
        ] {
            assert!(mentions(&serde_json::json!({
                "type": "message", "message": {"content": [{"type": "text", "text": text}]}
            })));
        }
        assert!(mentions(&serde_json::json!({
            "type": "custom_message", "display": true, "content": "local://out.log"
        })));
        assert!(mentions(&serde_json::json!({
            "type": "message", "message": {"content": "Résumé [report](LoCaL://out.log)"}
        })));
        for record in [
            serde_json::json!({"type": "message", "message": {"content": "No link, only (local://)."}}),
            serde_json::json!({"type": "message", "message": {"content": "artifact://42"}}),
            serde_json::json!({"type": "message", "message": {"content": "local://"}}),
            serde_json::json!({"type": "session", "cwd": "local://out.log"}),
            serde_json::json!({"type": "custom_message", "display": false, "content": "local://out.log"}),
            serde_json::json!({"type": "message", "message": {"content": [{"type": "image", "text": "local://out.log"}]}}),
        ] {
            assert!(!mentions(&record), "{record}");
        }
    }

    #[test]
    fn omp_import_supports_one_line_sessions_and_explicit_repeat_modes() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-omp-import-{}-{nonce}",
            std::process::id()
        ));
        let project = root.join("project");
        let session_root = root.join("sessions");
        let source = root.join("source.jsonl");
        fs::create_dir_all(&project).expect("project fixture should be creatable");
        let source_artifacts = source.with_extension("");
        fs::create_dir_all(&source_artifacts).expect("source artifacts should be creatable");
        fs::write(source_artifacts.join("kept.log"), "original artifact")
            .expect("source artifact should be writable");
        fs::write(
            &source,
            concat!(
                r#"{"type":"session","id":"source-one","timestamp":"2026-07-20T11:10:00Z","cwd":"/tmp/source","threadId":"source-acp-thread"}"#,
                "\n"
            ),
        )
        .expect("source fixture should be writable");
        let request = ImportSessionRequest {
            path: source.to_string_lossy().into_owned(),
            target_cwd: project.to_string_lossy().into_owned(),
            mode: ImportMode::Skip,
        };

        let check_copy = |result: &crate::models::ImportItemResult| {
            let path = result.destination_path.as_deref().unwrap();
            let committed = result.committed_copy.as_ref().unwrap();
            let raw = fs::read_to_string(path).unwrap();
            let header: serde_json::Value =
                serde_json::from_str(raw.lines().nth(1).unwrap()).unwrap();
            assert_eq!(header["id"], committed.id);
            assert_eq!(header["cwd"], committed.cwd);
            assert!(header.get("threadId").is_none());
            assert_eq!(header["timestamp"], committed.created_at);
            assert_eq!(committed.created_at, "2026-07-20T11:10:00Z");
            assert_ne!(committed.id, "source-one");
            assert_eq!(committed.source_id, "source-one");
            assert_eq!(committed.source_cwd, "/tmp/source");
            assert_eq!(
                header["importSource"]["copyWriteNonce"],
                committed.write_nonce
            );
            assert_eq!(committed.write_nonce.len(), 32);
        };
        let first =
            import_session(&request, &session_root).expect("one-line session should import");
        assert_eq!(first.status, ImportItemStatus::Imported);
        check_copy(&first);
        let first_path = first
            .destination_path
            .as_deref()
            .expect("successful import should have a destination");
        let first_body = fs::read_to_string(first_path).expect("import should be readable");
        assert!(first_body.contains(r#""customType":"omp-desktop-import""#));
        let imported_artifacts = Path::new(first_path).with_extension("");
        assert_eq!(
            fs::read_to_string(imported_artifacts.join("kept.log"))
                .expect("imported artifact should be readable"),
            "original artifact"
        );

        let repeated = import_session(&request, &session_root).expect("repeat should be handled");
        assert_eq!(repeated.status, ImportItemStatus::Skipped);
        assert!(repeated.committed_copy.is_none());
        assert_eq!(repeated.destination_path.as_deref(), Some(first_path));

        let moved_source = root.join("moved-source.jsonl");
        fs::copy(&source, &moved_source).expect("moved source fixture should be writable");
        let moved = import_session(
            &ImportSessionRequest {
                path: moved_source.to_string_lossy().into_owned(),
                ..request.clone()
            },
            &session_root,
        )
        .expect("source lineage should survive a path change");
        assert_eq!(moved.status, ImportItemStatus::Skipped);
        assert_eq!(moved.destination_path.as_deref(), Some(first_path));
        fs::remove_dir_all(&source_artifacts)
            .expect("source artifacts should be removable before update");

        fs::write(
            &source,
            concat!(
                r#"{"type":"session","id":"source-one","timestamp":"2026-07-20T11:10:00Z","cwd":"/tmp/source","threadId":"changed-source-acp-thread"}"#,
                "\n",
                r#"{"type":"message","id":"m1","message":{"role":"user","content":[{"type":"text","text":"updated source"}]}}"#,
                "\n"
            ),
        )
        .expect("updated source should be writable");
        let updated = import_session(
            &ImportSessionRequest {
                mode: ImportMode::Update,
                ..request.clone()
            },
            &session_root,
        )
        .expect("update mode should replace the import");
        assert_eq!(updated.status, ImportItemStatus::Updated);
        assert!(updated.committed_copy.is_none());
        let updated_path = updated
            .destination_path
            .as_deref()
            .expect("updated import should have a destination");
        let updated_body =
            fs::read_to_string(updated_path).expect("updated import should be readable");
        assert!(updated_body.contains("updated source"));
        let updated_header: serde_json::Value =
            serde_json::from_str(updated_body.lines().nth(1).unwrap()).unwrap();
        assert!(updated_header.get("threadId").is_none());
        assert_eq!(
            fs::read_to_string(imported_artifacts.join("kept.log"))
                .expect("update without source artifacts must preserve destination artifacts"),
            "original artifact"
        );

        let copied = import_session(
            &ImportSessionRequest {
                mode: ImportMode::Copy,
                ..request.clone()
            },
            &session_root,
        )
        .expect("copy mode should create another import");
        assert_eq!(copied.status, ImportItemStatus::Copied);
        check_copy(&copied);
        assert_ne!(copied.destination_path.as_deref(), Some(updated_path));

        fs::remove_file(copied.destination_path.as_deref().unwrap()).unwrap();
        let reimport = import_session(
            &ImportSessionRequest {
                mode: ImportMode::Copy,
                ..request
            },
            &session_root,
        )
        .unwrap();
        check_copy(&reimport);
        assert_eq!(reimport.destination_path, copied.destination_path);
        let before = copied.committed_copy.unwrap();
        let after = reimport.committed_copy.unwrap();
        assert_eq!(before.id, after.id);
        assert_eq!(before.created_at, after.created_at);
        assert_ne!(before.write_nonce, after.write_nonce);

        fs::remove_dir_all(root).expect("fixture should be removable");
    }

    #[test]
    fn omp_import_update_preserves_existing_acp_thread_identity_and_artifacts() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("project");
        let session_root = root.path().join("sessions");
        let source = root.path().join("source.jsonl");
        fs::create_dir(&project).unwrap();
        let source_artifacts = source.with_extension("");
        fs::create_dir(&source_artifacts).unwrap();
        fs::write(
            source_artifacts.join("original.log"),
            b"original source attachment",
        )
        .unwrap();
        let source_header = serde_json::json!({
            "type": "session", "id": "source-acp-continuation",
            "timestamp": "2026-12-30T12:00:00.000Z", "cwd": "/synthetic/source",
            "threadId": "source-thread"
        });
        let source_body = format!("{source_header}\n");
        fs::write(&source, &source_body).unwrap();
        let request = ImportSessionRequest {
            path: source.to_string_lossy().into_owned(),
            target_cwd: project.to_string_lossy().into_owned(),
            mode: ImportMode::Update,
        };
        // Update without an existing destination is an independent import too.
        let first = import_session(&request, &session_root).unwrap();
        assert_eq!(first.status, ImportItemStatus::Imported);
        let path = Path::new(first.destination_path.as_ref().unwrap());
        let target_artifacts = path.with_extension("");
        let original = fs::read_to_string(path).unwrap();
        let mut rows = original.splitn(3, '\n');
        let slot = rows.next().unwrap();
        let header: serde_json::Value = serde_json::from_str(rows.next().unwrap()).unwrap();
        let rest = rows.next().unwrap();
        assert!(header.get("threadId").is_none());
        fs::write(source_artifacts.join("new.log"), b"new source attachment").unwrap();

        // Equality to the source cannot distinguish a previously leaked thread
        // from a legitimate destination association. Null is not proof of absence.
        for thread_id in [
            serde_json::json!("independent-thread"),
            serde_json::json!("source-thread"),
            serde_json::Value::Null,
        ] {
            let mut occupied = header.clone();
            occupied["threadId"] = thread_id;
            let occupied_body = format!("{slot}\n{occupied}\n{rest}");
            fs::write(path, &occupied_body).unwrap();
            let skipped = import_session(
                &ImportSessionRequest {
                    mode: ImportMode::Skip,
                    ..request.clone()
                },
                &session_root,
            )
            .unwrap();
            assert_eq!(skipped.status, ImportItemStatus::Skipped);
            let error = import_session(&request, &session_root).unwrap_err();
            assert!(error.starts_with("[session_import_thread_identity]"));
            assert_eq!(fs::read(path).unwrap(), occupied_body.as_bytes());
            assert_eq!(fs::read(&source).unwrap(), source_body.as_bytes());
            assert_eq!(
                fs::read(target_artifacts.join("original.log")).unwrap(),
                b"original source attachment"
            );
            assert!(!target_artifacts.join("new.log").exists());
            assert_eq!(
                fs::read(source_artifacts.join("new.log")).unwrap(),
                b"new source attachment"
            );
            assert!(!fs::read_dir(path.parent().unwrap())
                .unwrap()
                .filter_map(Result::ok)
                .any(|entry| entry
                    .file_name()
                    .to_string_lossy()
                    .contains("artifacts-stage")));
        }

        // Copy remains available and does not use either occupied thread.
        let occupied = fs::read(path).unwrap();
        let copied = import_session(
            &ImportSessionRequest {
                mode: ImportMode::Copy,
                ..request
            },
            &session_root,
        )
        .unwrap();
        assert_eq!(copied.status, ImportItemStatus::Copied);
        let copied_path = Path::new(copied.destination_path.as_ref().unwrap());
        let copied_body = fs::read_to_string(copied_path).unwrap();
        let copied_header: serde_json::Value =
            serde_json::from_str(copied_body.lines().nth(1).unwrap()).unwrap();
        assert!(copied_header.get("threadId").is_none());
        assert_ne!(copied_header["id"], header["id"]);
        assert_eq!(copied_header["timestamp"], header["timestamp"]);
        assert_eq!(copied_header["importSource"]["id"], source_header["id"]);
        assert_eq!(fs::read(path).unwrap(), occupied);
        assert_eq!(fs::read(&source).unwrap(), source_body.as_bytes());
    }

    #[test]
    fn omp_update_rechecks_complete_target_header_after_lease_before_publication() {
        let root = tempfile::tempdir().unwrap();
        let target_cwd = root.path().to_string_lossy().into_owned();
        let source_id = "synthetic-source-id";
        let target = import_destination(
            root.path(),
            &target_cwd,
            "omp",
            source_id,
            ImportMode::Update,
            &HashSet::new(),
            &HashSet::new(),
        )
        .unwrap();
        let destination = target.path;
        let header = serde_json::json!({
            "type": "session", "id": target.session_id, "cwd": target_cwd,
            "importSource": { "type": "omp", "id": source_id }
        });
        let valid = format!("{header}\n");
        fs::write(&destination, &valid).unwrap();
        let selected = import_destination(
            root.path(),
            &target_cwd,
            "omp",
            source_id,
            ImportMode::Update,
            &HashSet::new(),
            &HashSet::new(),
        )
        .unwrap();
        assert_eq!(selected.status, ImportItemStatus::Updated);
        let target_artifacts = destination.with_extension("");
        fs::create_dir(&target_artifacts).unwrap();
        fs::write(target_artifacts.join("kept.log"), b"kept").unwrap();

        let mut distinct_thread = header.clone();
        distinct_thread["threadId"] = serde_json::json!("newly-associated-thread");
        let mut different_identity = header.clone();
        different_identity["cwd"] = serde_json::json!("/different/project");
        let mut different_source = header.clone();
        different_source["importSource"]["id"] = serde_json::json!("different-source");
        let mut large = header.clone();
        large["padding"] = serde_json::json!("x".repeat(64 * 1024));
        let duplicate_id = format!("{{\"id\":\"ambiguous\",{}", &valid[1..]);
        let cases = [
            format!("{distinct_thread}\n"),
            format!("{different_identity}\n"),
            format!("{different_source}\n"),
            format!("{large}\n"),
            valid.trim_end_matches('\n').to_owned(),
            duplicate_id,
            format!("{{\"type\":\"custom\"}}\n{valid}"),
        ];
        for (index, body) in cases.into_iter().enumerate() {
            // Simulate a changed target after selection but before the commit
            // acquires ownership. No writer/rename callback may run.
            fs::write(&destination, &body).unwrap();
            let staging = destination
                .parent()
                .unwrap()
                .join(format!(".fixture.artifacts-stage.{index}"));
            fs::create_dir(&staging).unwrap();
            fs::write(staging.join("new.log"), b"new").unwrap();
            let result = commit_import_with(
                &destination,
                b"new JSONL",
                Some(staging.clone()),
                Some(super::OmpImportTarget::Update {
                    id: &selected.session_id,
                    cwd: &target_cwd,
                    source_id,
                }),
                |_path, _bytes| panic!("unverified target was written"),
                |_from, _to| panic!("unverified target artifacts were moved"),
            );
            assert!(result
                .unwrap_err()
                .starts_with("[session_import_thread_identity]"));
            assert_eq!(fs::read(&destination).unwrap(), body.as_bytes());
            assert_eq!(
                fs::read(target_artifacts.join("kept.log")).unwrap(),
                b"kept"
            );
            assert!(!target_artifacts.join("new.log").exists());
            assert!(!staging.exists());
        }

        // A newly allocated copy must not overwrite a target that appeared.
        let occupied = fs::read(&destination).unwrap();
        let error = commit_import_with(
            &destination,
            b"new JSONL",
            None,
            Some(super::OmpImportTarget::New),
            |_path, _bytes| panic!("racing destination was written"),
            |_from, _to| panic!("racing destination artifacts were moved"),
        )
        .unwrap_err();
        assert!(error.starts_with("[session_import_thread_identity]"));
        assert_eq!(fs::read(&destination).unwrap(), occupied);

        // A selected Update cannot be silently reclassified as a new import
        // when the destination disappeared before ownership was acquired.
        fs::remove_file(&destination).unwrap();
        let error = commit_import_with(
            &destination,
            b"new JSONL",
            None,
            Some(super::OmpImportTarget::Update {
                id: &selected.session_id,
                cwd: &target_cwd,
                source_id,
            }),
            |_path, _bytes| panic!("missing destination was written"),
            |_from, _to| panic!("missing destination artifacts were moved"),
        )
        .unwrap_err();
        assert!(error.starts_with("[session_import_thread_identity]"));
        assert!(!destination.exists());
        assert_eq!(
            fs::read(target_artifacts.join("kept.log")).unwrap(),
            b"kept"
        );
    }

    #[test]
    fn omp_update_requires_the_lease_for_its_exact_destination() {
        let root = tempfile::tempdir().unwrap();
        let destination = root.path().join("current.jsonl");
        let other = root.path().join("other.jsonl");
        let header = serde_json::json!({
            "type": "session", "id": "destination-id", "cwd": "/synthetic/project",
            "importSource": { "type": "omp", "id": "source-id" }
        });
        let body = format!("{header}\n");
        fs::write(&destination, &body).unwrap();
        fs::write(&other, &body).unwrap();
        let target = super::OmpImportTarget::Update {
            id: "destination-id",
            cwd: "/synthetic/project",
            source_id: "source-id",
        };
        let wrong = SessionLease::acquire(&other, SessionLeasePurpose::Import, false).unwrap();
        assert!(super::verify_omp_import_target(&destination, &target, Some(&wrong)).is_err());
        assert_eq!(fs::read(&destination).unwrap(), body.as_bytes());
        drop(wrong);
        let correct =
            SessionLease::acquire(&destination, SessionLeasePurpose::Import, false).unwrap();
        assert!(super::verify_omp_import_target(&destination, &target, Some(&correct)).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn omp_import_identity_probe_rejects_replaced_symlink_before_read() {
        let root = tempfile::tempdir().unwrap();
        let destination = root.path().join("destination.jsonl");
        let unrelated = root.path().join("unrelated.jsonl");
        let record = br#"{"type":"session","importSource":{"type":"omp","id":"source-id"}}"#;
        fs::write(&destination, record).unwrap();
        fs::write(&unrelated, record).unwrap();
        assert!(super::existing_import_matches_source(&destination, "omp", "source-id").unwrap());
        fs::remove_file(&destination).unwrap();
        std::os::unix::fs::symlink(&unrelated, &destination).unwrap();
        assert!(super::existing_import_matches_source(&destination, "omp", "source-id").is_err());
        assert_eq!(fs::read(&unrelated).unwrap(), record);
        assert!(fs::symlink_metadata(&destination)
            .unwrap()
            .file_type()
            .is_symlink());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn omp_import_identity_probe_rejects_replaced_fifo_without_waiting_for_writer() {
        use std::ffi::CString;
        use std::os::unix::{ffi::OsStrExt, fs::OpenOptionsExt};
        use std::sync::mpsc;

        let root = tempfile::tempdir().unwrap();
        let destination = root.path().join("destination.jsonl");
        let record = br#"{"type":"session","importSource":{"type":"omp","id":"source-id"}}"#;
        fs::write(&destination, record).unwrap();
        assert!(super::existing_import_matches_source(&destination, "omp", "source-id").unwrap());
        fs::remove_file(&destination).unwrap();
        let c_path = CString::new(destination.as_os_str().as_bytes()).unwrap();
        // SAFETY: this is a valid NUL-terminated path in our owned test directory.
        assert_eq!(unsafe { libc::mkfifo(c_path.as_ptr(), 0o600) }, 0);

        let (sender, receiver) = mpsc::channel();
        let worker_path = destination.clone();
        let worker = thread::spawn(move || {
            sender
                .send(super::existing_import_matches_source(
                    &worker_path,
                    "omp",
                    "source-id",
                ))
                .unwrap();
        });
        // Watchdog for blocking open/read, not a filesystem speed assertion.
        let result = receiver.recv_timeout(Duration::from_secs(5));
        if result.is_err() {
            // Release a regressed blocking reader by supplying and closing a
            // writer before joining it. Opening only the writer is nonblocking.
            let mut writer = fs::OpenOptions::new()
                .write(true)
                .custom_flags(libc::O_NONBLOCK)
                .open(&destination)
                .unwrap();
            writer.write_all(record).unwrap();
        }
        worker.join().unwrap();
        assert!(result
            .expect("OMP import identity probe waited for a FIFO writer")
            .unwrap_err()
            .contains("обычный JSONL-файл"));
    }

    #[test]
    fn copied_history_keeps_schedule_but_never_returns_an_immediate_open_receipt() {
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("project");
        let source = root.path().join("source.jsonl");
        fs::create_dir(&target).unwrap();
        let schedule = serde_json::json!({
            "type": "custom", "id": "scheduled", "customType": "scheduled_prompts",
            "data": {"prompts": [{"id": 1, "dueAt": 1780000000000_i64, "text": "synthetic note"}]}
        });
        let header = serde_json::json!({ "type":"session", "id":"scheduled-source", "timestamp":"2026-07-20T11:10:00Z", "cwd":"/tmp/source" });
        let source_body = format!("{header}\n{schedule}\n");
        fs::write(&source, &source_body).unwrap();
        let imported = import_session(
            &ImportSessionRequest {
                path: source.to_string_lossy().into_owned(),
                target_cwd: target.to_string_lossy().into_owned(),
                mode: ImportMode::Copy,
            },
            &root.path().join("sessions"),
        )
        .unwrap();
        assert!(matches!(
            imported.status,
            ImportItemStatus::Imported | ImportItemStatus::Copied
        ));
        assert!(imported.committed_copy.is_none());
        let copied = fs::read_to_string(imported.destination_path.unwrap()).unwrap();
        assert!(copied
            .lines()
            .any(|line| serde_json::from_str::<serde_json::Value>(line)
                .ok()
                .as_ref()
                == Some(&schedule)));
        assert_eq!(fs::read_to_string(source).unwrap(), source_body);
    }

    #[test]
    fn update_import_retains_live_history_and_artifacts_then_succeeds_after_close() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-import-ownership-{}-{nonce}",
            std::process::id(),
        ));
        let project = root.join("project");
        let session_root = root.join("sessions");
        fs::create_dir_all(&project).unwrap();
        for with_artifacts in [false, true] {
            let source = root.join(format!("source-{with_artifacts}.jsonl"));
            let header = format!(
                "{{\"type\":\"session\",\"id\":\"source-{with_artifacts}\",\"cwd\":\"/tmp/source\"}}\n",
            );
            fs::write(&source, &header).unwrap();
            if with_artifacts {
                fs::create_dir(source.with_extension("")).unwrap();
                fs::write(
                    source.with_extension("").join("version"),
                    b"original artifact",
                )
                .unwrap();
            }
            let mut request = ImportSessionRequest {
                path: source.to_string_lossy().into_owned(),
                target_cwd: project.to_string_lossy().into_owned(),
                mode: ImportMode::Update,
            };
            let imported = import_session(&request, &session_root).unwrap();
            assert_eq!(imported.status, ImportItemStatus::Imported);
            let destination = imported.destination_path.unwrap();
            let destination = Path::new(&destination);
            fs::OpenOptions::new()
                .append(true)
                .open(destination)
                .unwrap()
                .write_all(b"{\"type\":\"custom\",\"id\":\"unique-live-row\"}\n")
                .unwrap();
            let original = fs::read(destination).unwrap();
            fs::write(
                &source,
                format!("{header}{{\"type\":\"custom\",\"id\":\"replacement-row\"}}\n",),
            )
            .unwrap();
            if with_artifacts {
                fs::write(
                    source.with_extension("").join("version"),
                    b"replacement artifact",
                )
                .unwrap();
            }

            // Same-Desktop pending/breadcrumb paths are excluded even before lease publication.
            let alias = destination
                .parent()
                .unwrap()
                .join(".")
                .join(destination.file_name().unwrap());
            let active = HashSet::from([path_key(&alias.to_string_lossy())]);
            let refused =
                import_sessions(&[request.clone(), request.clone()], &session_root, &active);
            assert!(refused
                .iter()
                .all(|item| item.status == ImportItemStatus::Failed
                    && item
                        .message
                        .as_deref()
                        .unwrap()
                        .contains("[session_lease_active]")));
            assert_eq!(fs::read(destination).unwrap(), original);
            if with_artifacts {
                assert_eq!(
                    fs::read(destination.with_extension("").join("version")).unwrap(),
                    b"original artifact"
                );
            }

            // An independent handle models the OS-lock boundary, without an active-path snapshot.
            let owner =
                SessionLease::acquire(destination, SessionLeasePurpose::Resume, false).unwrap();
            let error = import_session(&request, &session_root).unwrap_err();
            assert!(error.contains("[session_lease_active]"));
            assert_eq!(fs::read(destination).unwrap(), original);
            if with_artifacts {
                assert_eq!(
                    fs::read(destination.with_extension("").join("version")).unwrap(),
                    b"original artifact"
                );
            }
            request.mode = ImportMode::Skip;
            assert_eq!(
                import_session(&request, &session_root).unwrap().status,
                ImportItemStatus::Skipped
            );
            request.mode = ImportMode::Copy;
            let copied = import_session(&request, &session_root).unwrap();
            assert_eq!(copied.status, ImportItemStatus::Copied);
            assert_ne!(
                copied.destination_path.as_deref(),
                Some(destination.to_str().unwrap())
            );
            assert_eq!(fs::read(destination).unwrap(), original);
            drop(owner);

            request.mode = ImportMode::Update;
            assert_eq!(
                import_session(&request, &session_root).unwrap().status,
                ImportItemStatus::Updated
            );
            let updated = fs::read_to_string(destination).unwrap();
            assert!(updated.contains("replacement-row") && !updated.contains("unique-live-row"));
            if with_artifacts {
                assert_eq!(
                    fs::read(destination.with_extension("").join("version")).unwrap(),
                    b"replacement artifact"
                );
            }
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn import_recovery_defers_active_owner_without_mutating_history_artifacts_or_marker() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-active-import-recovery-{}-{nonce}",
            std::process::id(),
        ));
        fs::create_dir_all(&root).unwrap();
        let destination = root.join("session.jsonl");
        let artifacts = destination.with_extension("");
        let stage_file = root.join(".session.jsonl-stage.test.1");
        let stage_artifacts = root.join(".session.artifacts-stage.test.1");
        let backup = root.join(".session.artifacts-backup.test.1");
        let marker = root.join(".session.import-txn.test.1");
        let original = b"{\"type\":\"session\",\"id\":\"original\",\"cwd\":\"/tmp/project\"}\n{\"type\":\"custom\",\"id\":\"unique-live-row\"}\n";
        fs::write(&destination, original).unwrap();
        fs::create_dir(&artifacts).unwrap();
        fs::write(artifacts.join("version"), b"original artifact").unwrap();
        fs::write(&stage_file, b"replacement session").unwrap();
        fs::create_dir(&stage_artifacts).unwrap();
        fs::write(stage_artifacts.join("version"), b"replacement artifact").unwrap();
        let transaction =
            ImportTransaction::new(&destination, &stage_file, &stage_artifacts, Some(&backup))
                .unwrap();
        let intent = serde_json::to_vec(&transaction).unwrap();
        fs::write(&marker, &intent).unwrap();

        let active = HashSet::from([path_key(&destination.to_string_lossy())]);
        let mut warnings = Vec::new();
        let mut blocked = HashSet::new();
        recover_imports_in_directory(&root, &mut warnings, &mut blocked, &active, None);
        assert!(blocked.contains(&destination));
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].message.contains("[session_lease_active]"));
        assert_eq!(fs::read(&destination).unwrap(), original);
        assert_eq!(
            fs::read(artifacts.join("version")).unwrap(),
            b"original artifact"
        );
        assert_eq!(fs::read(&marker).unwrap(), intent);
        assert_eq!(fs::read(&stage_file).unwrap(), b"replacement session");
        assert_eq!(
            fs::read(stage_artifacts.join("version")).unwrap(),
            b"replacement artifact"
        );

        let owner =
            SessionLease::acquire(&destination, SessionLeasePurpose::Resume, false).unwrap();
        let scan = scan_sessions(&root).unwrap();
        assert!(scan.sessions.is_empty());
        assert_eq!(scan.warnings.len(), 1);
        assert!(scan.warnings[0].message.contains("[session_lease_active]"));
        assert_eq!(fs::read(&destination).unwrap(), original);
        assert_eq!(
            fs::read(artifacts.join("version")).unwrap(),
            b"original artifact"
        );
        assert_eq!(fs::read(&marker).unwrap(), intent);
        assert_eq!(fs::read(&stage_file).unwrap(), b"replacement session");
        assert_eq!(
            fs::read(stage_artifacts.join("version")).unwrap(),
            b"replacement artifact"
        );
        assert!(!backup.exists());
        drop(owner);

        let scan = scan_sessions(&root).unwrap();
        assert!(scan.warnings.is_empty());
        assert_eq!(scan.sessions.len(), 1);
        assert_eq!(fs::read(&destination).unwrap(), original);
        assert_eq!(
            fs::read(artifacts.join("version")).unwrap(),
            b"original artifact"
        );
        assert!(
            !marker.exists()
                && !stage_file.exists()
                && !stage_artifacts.exists()
                && !backup.exists()
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn import_destination_rejects_a_mismatched_existing_source_identity() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-import-collision-{}-{nonce}",
            std::process::id()
        ));
        let destination = import_destination(
            &root,
            "/tmp/project",
            "omp",
            "expected-source",
            ImportMode::Update,
            &std::collections::HashSet::new(),
            &std::collections::HashSet::new(),
        )
        .expect("empty destination should be selectable");
        fs::write(
            &destination.path,
            concat!(
                r#"{"type":"session","id":"occupied","cwd":"/tmp/project","importSource":{"type":"omp","id":"different-source"}}"#,
                "\n"
            ),
        )
        .expect("colliding fixture should be writable");

        let error = match import_destination(
            &root,
            "/tmp/project",
            "omp",
            "expected-source",
            ImportMode::Update,
            &std::collections::HashSet::new(),
            &std::collections::HashSet::new(),
        ) {
            Ok(_) => panic!("mismatched source identity must not be overwritten"),
            Err(error) => error,
        };
        assert!(error.contains("Конфликт идентификатора импорта"));
        assert!(fs::read_to_string(&destination.path)
            .expect("colliding fixture should remain readable")
            .contains("different-source"));

        fs::remove_dir_all(root).expect("fixture root should be removable");
    }

    #[test]
    fn artifact_commit_failure_restores_the_previous_session_and_artifacts() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-artifact-rollback-{}-{nonce}",
            std::process::id()
        ));
        let destination = root.join("session.jsonl");
        let target_artifacts = destination.with_extension("");
        let staging = root.join(".session.artifacts-stage.test.1");
        fs::create_dir_all(&target_artifacts).expect("old artifacts should be creatable");
        fs::create_dir_all(&staging).expect("staging should be creatable");
        fs::write(&destination, b"old session").expect("old session should be writable");
        fs::write(target_artifacts.join("old.log"), b"old artifact")
            .expect("old artifact should be writable");
        fs::write(staging.join("new.log"), b"new artifact")
            .expect("new artifact should be writable");

        let mut rename_calls = 0_usize;
        let error = commit_import_with(
            &destination,
            b"new session",
            Some(staging.clone()),
            None,
            atomic_write_file,
            |source, target| {
                rename_calls += 1;
                if rename_calls == 2 {
                    Err("injected artifact commit failure".to_owned())
                } else {
                    fs::rename(source, target).map_err(|error| error.to_string())
                }
            },
        )
        .expect_err("artifact commit failure must fail the import");

        assert!(error.contains("injected artifact commit failure"));
        assert_eq!(
            fs::read(&destination).expect("session should remain readable"),
            b"old session"
        );
        assert_eq!(
            fs::read(target_artifacts.join("old.log"))
                .expect("old artifact should remain readable"),
            b"old artifact"
        );
        assert!(!target_artifacts.join("new.log").exists());
        assert!(!staging.exists());

        fs::remove_dir_all(root).expect("fixture root should be removable");
    }

    #[test]
    fn session_commit_failure_rolls_back_the_artifact_swap() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-session-rollback-{}-{nonce}",
            std::process::id()
        ));
        let destination = root.join("session.jsonl");
        let target_artifacts = destination.with_extension("");
        let staging = root.join(".session.artifacts-stage.test.1");
        fs::create_dir_all(&target_artifacts).expect("old artifacts should be creatable");
        fs::create_dir_all(&staging).expect("staging should be creatable");
        fs::write(&destination, b"old session").expect("old session should be writable");
        fs::write(target_artifacts.join("old.log"), b"old artifact")
            .expect("old artifact should be writable");
        fs::write(staging.join("new.log"), b"new artifact")
            .expect("new artifact should be writable");

        let error = commit_import_with(
            &destination,
            b"new session",
            Some(staging.clone()),
            None,
            |_path, _body| Err("injected session commit failure".to_owned()),
            |source, target| fs::rename(source, target).map_err(|error| error.to_string()),
        )
        .expect_err("session commit failure must fail the import");

        assert!(error.contains("injected session commit failure"));
        assert_eq!(
            fs::read(&destination).expect("session should remain readable"),
            b"old session"
        );
        assert_eq!(
            fs::read(target_artifacts.join("old.log"))
                .expect("old artifact should remain readable"),
            b"old artifact"
        );
        assert!(!target_artifacts.join("new.log").exists());
        assert!(!staging.exists());

        fs::remove_dir_all(root).expect("fixture root should be removable");
    }

    #[test]
    fn cold_scan_recovers_each_interrupted_artifact_import_phase() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-import-recovery-{}-{nonce}",
            std::process::id()
        ));
        let old = b"{\"type\":\"session\",\"id\":\"old\",\"timestamp\":\"2026-07-26T00:00:00Z\",\"cwd\":\"/tmp/project\"}\n";
        let new = b"{\"type\":\"session\",\"id\":\"new\",\"timestamp\":\"2026-07-26T00:00:00Z\",\"cwd\":\"/tmp/project\"}\n";

        for (index, phase) in [
            "prepared",
            "backed-up",
            "swapped",
            "committed",
            "new-import",
        ]
        .into_iter()
        .enumerate()
        {
            let workspace = root.join(format!("project-{index}"));
            fs::create_dir_all(&workspace).expect("workspace should be creatable");
            let destination = workspace.join("session.jsonl");
            let artifacts = destination.with_extension("");
            let staged_artifacts = workspace.join(format!(".session.artifacts-stage.1.{index}"));
            let staged_jsonl = workspace.join(format!(".session.jsonl-stage.1.{index}"));
            let backup = workspace.join(format!(".session.artifacts-backup.1.{index}"));
            let marker = workspace.join(format!(".session.import-txn.1.{index}"));
            if phase != "new-import" {
                fs::write(&destination, old).expect("old JSONL should be writable");
                fs::create_dir(&artifacts).expect("old artifact dir should be creatable");
                fs::write(artifacts.join("version"), b"old")
                    .expect("old artifact should be writable");
            }
            fs::create_dir(&staged_artifacts).expect("staging should be creatable");
            fs::write(staged_artifacts.join("version"), b"new")
                .expect("new artifact should be writable");
            fs::write(&staged_jsonl, new).expect("new JSONL should be staged");
            let transaction = ImportTransaction::new(
                &destination,
                &staged_jsonl,
                &staged_artifacts,
                (phase != "new-import").then_some(backup.as_path()),
            )
            .expect("fixture intent should have sibling paths");
            fs::write(
                &marker,
                serde_json::to_vec(&transaction).expect("intent should serialize"),
            )
            .expect("intent should be writable");
            if matches!(phase, "backed-up" | "swapped" | "committed") {
                fs::rename(&artifacts, &backup).expect("old artifacts should move to backup");
            }
            if matches!(phase, "swapped" | "committed" | "new-import") {
                fs::rename(&staged_artifacts, &artifacts)
                    .expect("new artifacts should move into place");
            }
            if phase == "committed" {
                replace_file_atomically(&staged_jsonl, &destination)
                    .expect("new JSONL should be published");
            }

            let scan = scan_sessions(&root).expect("cold scan should recover interrupted imports");
            assert!(
                scan.warnings.is_empty(),
                "unexpected warnings in {phase}: {:?}",
                scan.warnings
            );
            if phase == "new-import" {
                assert!(!destination.exists());
                assert!(!artifacts.exists());
            } else {
                let expected = if phase == "committed" { new } else { old };
                assert_eq!(
                    fs::read(&destination).expect("JSONL should be restored"),
                    expected
                );
                assert_eq!(
                    fs::read(artifacts.join("version")).expect("matching artifacts should exist"),
                    if phase == "committed" { b"new" } else { b"old" }
                );
                assert!(scan.sessions.iter().any(|session| {
                    session.file_path == destination.to_string_lossy()
                        && session.id == if phase == "committed" { "new" } else { "old" }
                }));
            }
            assert!(!marker.exists() && !staged_jsonl.exists());
            assert!(!staged_artifacts.exists() && !backup.exists());
        }
        fs::remove_dir_all(root).expect("fixture should be removable");
    }

    #[test]
    fn cold_scan_finishes_rolled_back_new_import_without_treating_it_as_committed() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-import-rollback-cleanup-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("fixture root should be creatable");
        let destination = root.join("session.jsonl");
        let stage_file = root.join(".session.jsonl-stage.1.0");
        let stage_artifacts = root.join(".session.artifacts-stage.1.0");
        let marker = root.join(".session.import-txn.1.0");
        fs::create_dir(&stage_artifacts).expect("orphan artifact stage should be creatable");
        let mut transaction =
            ImportTransaction::new(&destination, &stage_file, &stage_artifacts, None)
                .expect("intent should have valid sibling names");
        transaction.phase = ImportPhase::RolledBack;
        fs::write(
            &marker,
            serde_json::to_vec(&transaction).expect("intent should serialize"),
        )
        .expect("intent should be writable");

        let scan = scan_sessions(&root).expect("cold scan should complete cleanup");
        assert!(scan.warnings.is_empty() && scan.sessions.is_empty());
        assert!(!destination.exists() && !stage_artifacts.exists() && !marker.exists());
        fs::remove_dir_all(root).expect("fixture should be removable");
    }

    #[test]
    fn interrupted_fresh_import_never_deletes_an_artifact_directory_created_by_another_writer() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-import-artifact-conflict-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("fixture root should be creatable");
        let destination = root.join("session.jsonl");
        let staged_jsonl = root.join(".session.jsonl-stage.1.0");
        let staged_artifacts = root.join(".session.artifacts-stage.1.0");
        let marker = root.join(".session.import-txn.1.0");
        let external_artifacts = destination.with_extension("");
        fs::create_dir(&staged_artifacts).expect("staging should exist");
        fs::write(&staged_jsonl, b"new session").expect("staged JSONL should exist");
        fs::create_dir(&external_artifacts).expect("external artifacts should exist");
        fs::write(external_artifacts.join("keep"), b"external data")
            .expect("external artifact should be writable");
        let transaction =
            ImportTransaction::new(&destination, &staged_jsonl, &staged_artifacts, None)
                .expect("intent should have sibling names");
        fs::write(
            &marker,
            serde_json::to_vec(&transaction).expect("intent should serialize"),
        )
        .expect("intent should be writable");

        let scan = scan_sessions(&root).expect("recovery should preserve the external artifact");
        assert!(scan.warnings.is_empty() && scan.sessions.is_empty());
        assert_eq!(
            fs::read(external_artifacts.join("keep")).expect("external artifact must remain"),
            b"external data"
        );
        assert!(!staged_jsonl.exists() && !staged_artifacts.exists() && !marker.exists());
        fs::remove_dir_all(root).expect("fixture should be removable");
    }

    #[test]
    fn malformed_import_intent_does_not_delete_sibling_files_or_expose_partial_session() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-import-invalid-intent-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("fixture root should be creatable");
        let sentinel = root.join("keep.txt");
        fs::write(&sentinel, b"safe").expect("sentinel should be writable");
        let destination = root.join("session.jsonl");
        fs::write(&destination, b"{\"type\":\"session\",\"id\":\"old\",\"timestamp\":\"2026-07-26T00:00:00Z\",\"cwd\":\"/tmp/project\"}\n")
            .expect("session should be writable");
        let marker = root.join(".session.import-txn.1.0");
        fs::write(&marker, br#"{"destination":"session.jsonl","session_stage":"../keep.txt","artifact_stage":".session.artifacts-stage.1.0","artifact_backup":null}"#)
            .expect("invalid intent should be writable");

        let scan = scan_sessions(&root).expect("other sessions should remain scannable");
        assert!(scan.sessions.is_empty());
        assert_eq!(scan.warnings.len(), 1);
        assert_eq!(
            fs::read(&sentinel).expect("sibling should survive"),
            b"safe"
        );
        assert!(marker.exists());
        fs::remove_dir_all(root).expect("fixture should be removable");
    }

    #[test]
    fn import_intent_cannot_target_a_parent_session() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-import-path-{}-{nonce}",
            std::process::id()
        ));
        let workspace = root.join("project");
        fs::create_dir_all(&workspace).expect("fixture should be creatable");
        let parent_session = root.join("session.jsonl");
        let old = b"{\"type\":\"session\",\"id\":\"original\",\"timestamp\":\"2026-07-26T00:00:00Z\",\"cwd\":\"/tmp/project\"}\n";
        fs::write(&parent_session, old).expect("parent session should be writable");
        let marker = workspace.join(".session.import-txn.1.0");
        fs::write(&marker, br#"{"destination":"../session.jsonl","session_stage":".session.jsonl-stage.1.0","artifact_stage":".session.artifacts-stage.1.0","artifact_backup":null}"#)
            .expect("forged intent should be writable");

        let scan = scan_sessions(&root).expect("valid session should remain visible");
        assert_eq!(scan.warnings.len(), 1);
        assert!(scan.sessions.iter().any(|session| session.id == "original"));
        assert_eq!(
            fs::read(&parent_session).expect("parent session should survive"),
            old
        );
        assert!(marker.exists());
        fs::remove_dir_all(root).expect("fixture should be removable");
    }

    #[test]
    fn artifact_publication_keeps_the_destination_exclusively_owned_until_commit() {
        use std::sync::mpsc;
        use std::time::Duration;

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-import-delete-race-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("root should be creatable");
        let destination = root.join("session.jsonl");
        let target_artifacts = destination.with_extension("");
        let staging = root.join(".session.artifacts-stage.test.1");
        fs::write(&destination, b"old session").expect("old session should be writable");
        fs::create_dir(&target_artifacts).expect("old artifacts should be creatable");
        fs::write(target_artifacts.join("old"), b"old").expect("old artifact should be writable");
        fs::create_dir(&staging).expect("new artifacts should be staged");
        fs::write(staging.join("new"), b"new").expect("new artifact should be writable");

        let (swapped_tx, swapped_rx) = mpsc::channel();
        let (resume_tx, resume_rx) = mpsc::channel();
        let writer_destination = destination.clone();
        let writer_staging = staging.clone();
        let writer = std::thread::spawn(move || {
            let _guard = IMPORT_TRANSACTION_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            commit_import_with(
                &writer_destination,
                b"new session",
                Some(writer_staging.clone()),
                None,
                atomic_write_file,
                |from, to| {
                    fs::rename(from, to).map_err(|error| error.to_string())?;
                    if from == writer_staging.as_path() {
                        swapped_tx.send(()).map_err(|error| error.to_string())?;
                        resume_rx
                            .recv_timeout(Duration::from_secs(5))
                            .map_err(|error| error.to_string())?;
                    }
                    Ok(())
                },
            )
        });
        swapped_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("writer should reach swapped artifacts before JSONL commit");
        let error = match SessionLease::acquire(&destination, SessionLeasePurpose::Resume, true) {
            Ok(_) => panic!("artifact publication must exclude another owner even with force"),
            Err(error) => error,
        };
        assert!(error.contains("[session_lease_active]"));
        assert_eq!(fs::read(&destination).unwrap(), b"old session");
        assert_eq!(fs::read(target_artifacts.join("new")).unwrap(), b"new");
        resume_tx.send(()).expect("import should resume");
        writer
            .join()
            .expect("writer thread should finish")
            .expect("import should commit and finish inline recovery under its existing lease");
        let owner = SessionLease::acquire(&destination, SessionLeasePurpose::Resume, false)
            .expect("publication must release its lease after completing inline cleanup");
        assert_eq!(fs::read(&destination).unwrap(), b"new session");
        assert_eq!(fs::read(target_artifacts.join("new")).unwrap(), b"new");
        assert!(!target_artifacts.join("old").exists());
        drop(owner);
        fs::remove_dir_all(root).expect("fixture should be removable");
    }

    #[test]
    fn artifact_staging_enforces_the_production_budget_shape() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-artifact-budget-{}-{nonce}",
            std::process::id()
        ));
        let source = root.join("source.jsonl");
        let source_artifacts = source.with_extension("");
        let destination = root.join("destination").join("session.jsonl");
        fs::create_dir_all(&source_artifacts).expect("source artifacts should be creatable");
        fs::create_dir_all(
            destination
                .parent()
                .expect("destination parent should exist"),
        )
        .expect("destination parent should be creatable");
        fs::write(&source, b"{}\n").expect("source should be writable");
        fs::write(source_artifacts.join("large.bin"), vec![0_u8; 65])
            .expect("oversized artifact should be writable");

        let error = stage_import_artifacts_with_limits(
            &source,
            &destination,
            ArtifactLimits {
                max_bytes: 64,
                max_entries: 10,
                max_depth: 4,
            },
        )
        .expect_err("artifact byte budget must be enforced");
        assert!(error.contains("лимита"));

        fs::remove_dir_all(&source_artifacts).expect("byte fixture should be removable");
        fs::create_dir_all(&source_artifacts).expect("entry fixture should be creatable");
        fs::write(source_artifacts.join("one"), b"1").expect("first entry should be writable");
        fs::write(source_artifacts.join("two"), b"2").expect("second entry should be writable");
        let entry_error = stage_import_artifacts_with_limits(
            &source,
            &destination,
            ArtifactLimits {
                max_bytes: 64,
                max_entries: 1,
                max_depth: 4,
            },
        )
        .expect_err("artifact entry budget must be enforced");
        assert!(entry_error.contains("Артефактов импорта больше"));

        fs::remove_dir_all(&source_artifacts).expect("entry fixture should be removable");
        fs::create_dir_all(source_artifacts.join("one").join("two"))
            .expect("depth fixture should be creatable");
        let depth_error = stage_import_artifacts_with_limits(
            &source,
            &destination,
            ArtifactLimits {
                max_bytes: 64,
                max_entries: 10,
                max_depth: 1,
            },
        )
        .expect_err("artifact depth budget must be enforced");
        assert!(depth_error.contains("глубже поддерживаемого лимита"));
        assert!(
            fs::read_dir(
                destination
                    .parent()
                    .expect("destination parent should exist")
            )
            .expect("destination parent should be readable")
            .all(|entry| !entry
                .expect("directory entry should be readable")
                .file_name()
                .to_string_lossy()
                .contains("artifacts-stage")),
            "failed staging must not leave transaction directories"
        );

        fs::remove_dir_all(root).expect("fixture root should be removable");
    }

    #[cfg(unix)]
    #[test]
    fn artifact_staging_rejects_nested_symlinks() {
        use std::os::unix::fs::symlink;

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-artifact-symlink-{}-{nonce}",
            std::process::id()
        ));
        let source = root.join("source.jsonl");
        let source_artifacts = source.with_extension("");
        let outside = root.join("outside.txt");
        let destination = root.join("destination").join("session.jsonl");
        fs::create_dir_all(&source_artifacts).expect("source artifacts should be creatable");
        fs::create_dir_all(
            destination
                .parent()
                .expect("destination parent should exist"),
        )
        .expect("destination parent should be creatable");
        fs::write(&source, b"{}\n").expect("source should be writable");
        fs::write(&outside, b"must not be copied").expect("outside fixture should be writable");
        symlink(&outside, source_artifacts.join("leak.txt"))
            .expect("artifact symlink should be creatable");

        let error = stage_import_artifacts_with_limits(
            &source,
            &destination,
            ArtifactLimits {
                max_bytes: 1_024,
                max_entries: 10,
                max_depth: 4,
            },
        )
        .expect_err("nested symlinks must be rejected");
        assert!(error.contains("ссыл"));

        fs::remove_dir_all(root).expect("fixture root should be removable");
    }

    #[test]
    fn omp_import_reports_artifact_failure_before_committing_session() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-artifact-import-{}-{nonce}",
            std::process::id()
        ));
        let project = root.join("project");
        let session_root = root.join("sessions");
        let source = root.join("source.jsonl");
        fs::create_dir_all(&project).expect("project fixture should be creatable");
        fs::write(
            &source,
            r#"{"type":"session","id":"artifact-source","cwd":"/tmp/source"}"#,
        )
        .expect("source fixture should be writable");
        fs::write(source.with_extension(""), "not a directory")
            .expect("invalid artifact fixture should be writable");

        let error = import_session(
            &ImportSessionRequest {
                path: source.to_string_lossy().into_owned(),
                target_cwd: project.to_string_lossy().into_owned(),
                mode: ImportMode::Skip,
            },
            &session_root,
        )
        .expect_err("invalid artifacts must fail the import");
        assert!(error.contains("Артефакты"));
        let mut imported_files = Vec::new();
        collect_jsonl_files(&session_root, 0, 3, &mut imported_files, &mut Vec::new())
            .expect("empty import destination should remain scannable");
        assert!(imported_files.is_empty());

        fs::remove_dir_all(root).expect("fixture should be removable");
    }

    #[test]
    fn workspace_counts_use_physical_project_identity() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-workspace-key-{}-{nonce}",
            std::process::id()
        ));
        let project = root.join("project");
        fs::create_dir_all(&project).expect("project fixture should be creatable");
        let alias = project.join("..").join("project");
        let project_path = project.to_string_lossy().into_owned();
        let alias_path = alias.to_string_lossy().into_owned();
        assert_eq!(path_key(&project_path), path_key(&alias_path));

        let session = |id: &str, cwd: String, updated_at| SessionSummary {
            id: id.to_owned(),
            title: id.to_owned(),
            pinned_title: None,
            project_key: path_key(&cwd),
            cwd,
            file_path: format!("{id}.jsonl"),
            file_size_bytes: None,
            parent_session_path: None,
            created_at: String::new(),
            updated_at,
            model: None,
            thinking_level: None,
            configured_thinking_level: None,
            thinking_reset: false,
            runtime_snapshot_end: None,
            selection_truncated: false,
            historical_retry_effort: false,
            source: "omp".to_owned(),
            primary_provider_pinned: false,
            saved_schedule: None,
            has_messages: false,
        };
        let key = path_key(&project_path);
        let mut settings = AppSettings {
            recent_workspaces: vec![project_path.clone(), alias_path.clone()],
            favorite_workspaces: vec![project_path, alias_path],
            workspace_names: BTreeMap::from([(key.clone(), "Renamed project".to_owned())]),
            ..AppSettings::default()
        };
        let sessions = [
            session("one", project.to_string_lossy().into_owned(), 1),
            session("two", alias.to_string_lossy().into_owned(), 2),
        ];
        let workspaces = build_workspaces(&sessions, &settings);
        assert_eq!(workspaces.len(), 1);
        assert_eq!(workspaces[0].session_count, 2);
        assert_eq!(workspaces[0].name, "Renamed project");
        assert!(workspaces[0].favorite && workspaces[0].pinned);

        settings.recent_workspaces.clear();
        let favorite_only = build_workspaces(&[], &settings);
        assert_eq!(favorite_only.len(), 1);
        assert_eq!(favorite_only[0].key, key);
        assert_eq!(favorite_only[0].session_count, 0);
        assert!(favorite_only[0].favorite && !favorite_only[0].pinned);
        assert!(!favorite_only[0].favorite_unavailable);

        let missing = root.join("offline");
        settings
            .favorite_workspaces
            .push(missing.to_string_lossy().into_owned());
        let with_offline = build_workspaces(&[], &settings);
        let offline = with_offline
            .iter()
            .find(|workspace| workspace.key == path_key(&missing.to_string_lossy()))
            .expect("an offline favorite is still visible to unstar");
        assert!(offline.favorite && offline.favorite_unavailable);
        settings.favorite_workspaces.pop();

        settings.hidden_workspaces.push(key);
        assert!(build_workspaces(&sessions, &settings).is_empty());

        fs::remove_dir_all(root).expect("fixture should be removable");
    }

    #[test]
    fn five_hundred_megabyte_summary_stays_within_two_second_budget() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-large-summary-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("fixture root should be creatable");
        let project = root.join("project");
        fs::create_dir_all(&project).expect("project should be creatable");
        let path = root.join("large.jsonl");
        let mut file = fs::File::create(&path).expect("large fixture should be creatable");
        writeln!(
            file,
            "{}",
            serde_json::json!({
                "type": "session",
                "id": "large-session",
                "cwd": project.to_string_lossy(),
            })
        )
        .expect("session header should be writable");
        writeln!(
            file,
            "{}",
            serde_json::json!({
                "type": "message",
                "id": "m1",
                "message": { "role": "user", "content": "hello" },
            })
        )
        .expect("message should be writable");
        let logical_size = 500_u64 * 1024 * 1024;
        file.set_len(logical_size)
            .expect("large fixture should be extendable");
        let tail = serde_json::json!({
            "type": "model_change",
            "model": "provider/latest",
            "role": "default",
        })
        .to_string();
        file.seek(SeekFrom::Start(logical_size - tail.len() as u64 - 2))
            .expect("large fixture tail should be seekable");
        write!(file, "\n{tail}\n").expect("tail should be writable");
        drop(file);

        let started = Instant::now();
        let summary = parse_session_with_names(&path, &HashMap::new())
            .expect("large summary should parse")
            .expect("large summary should be recognized");
        let elapsed = started.elapsed();
        assert_eq!(summary.id, "large-session");
        assert_eq!(summary.model.as_deref(), Some("provider/latest"));
        assert!(summary.has_messages);
        assert!(
            elapsed < Duration::from_secs(2),
            "500 MB summary exceeded 2 s budget: {elapsed:?}"
        );

        fs::remove_dir_all(root).expect("fixture should be removable");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn import_source_rejects_fifo_replacement_without_waiting_for_writer() {
        use std::ffi::CString;
        use std::os::unix::{ffi::OsStrExt, fs::OpenOptionsExt};
        use std::sync::mpsc;

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-import-fifo-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir(&root).unwrap();
        let source = root.join("source.jsonl");
        for with_writer in [false, true] {
            fs::write(&source, b"{\"type\":\"session\",\"id\":\"synthetic\"}\n").unwrap();
            let validated = validated_external_import_source(source.to_str().unwrap()).unwrap();
            fs::remove_file(&source).unwrap();
            let c_path = CString::new(source.as_os_str().as_bytes()).unwrap();
            // SAFETY: this is a valid NUL-terminated path in our owned test directory.
            assert_eq!(unsafe { libc::mkfifo(c_path.as_ptr(), 0o600) }, 0);
            let mut peer = with_writer.then(|| {
                let mut file = fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .custom_flags(libc::O_NONBLOCK)
                    .open(&source)
                    .unwrap();
                file.write_all(b"{\"type\":\"session\"}\n").unwrap();
                file
            });
            let (sender, receiver) = mpsc::channel();
            let worker = thread::spawn(move || {
                sender
                    .send(super::read_bounded_import_source(&validated))
                    .unwrap();
            });
            // Watchdog for a blocking open, not a filesystem speed assertion.
            let result = receiver.recv_timeout(Duration::from_secs(5));
            if result.is_err() && peer.is_none() {
                // Linux allows RDWR FIFO open without another peer. Release a
                // regressed blocking reader before joining it and failing.
                peer = Some(
                    fs::OpenOptions::new()
                        .read(true)
                        .write(true)
                        .custom_flags(libc::O_NONBLOCK)
                        .open(&source)
                        .unwrap(),
                );
            }
            worker.join().unwrap();
            drop(peer);
            fs::remove_file(&source).unwrap();
            if result.is_err() {
                fs::remove_dir(&root).unwrap();
            }
            assert!(result
                .expect("import reader waited for a FIFO writer")
                .unwrap_err()
                .contains("обычный JSONL-файл"));
        }
        fs::remove_dir(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn import_source_rejects_symlink_replacement_after_validation() {
        let fixture = CodexHomeFixture::new(&std::env::temp_dir());
        let source = fixture.path().join("source.jsonl");
        let unrelated = fixture.path().join("unrelated.jsonl");
        fs::write(&source, b"original").unwrap();
        fs::write(&unrelated, b"unrelated data").unwrap();
        let validated = validated_external_import_source(source.to_str().unwrap()).unwrap();
        fs::remove_file(&source).unwrap();
        std::os::unix::fs::symlink(&unrelated, &source).unwrap();
        assert!(super::read_bounded_import_source(&validated).is_err());
        assert_eq!(fs::read(&unrelated).unwrap(), b"unrelated data");
        assert!(fs::symlink_metadata(&source)
            .unwrap()
            .file_type()
            .is_symlink());
    }

    #[test]
    fn import_source_reader_preserves_regular_file_guards() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let source = std::env::temp_dir().join(format!(
            "omp-desktop-import-reader-{}-{nonce}.jsonl",
            std::process::id()
        ));
        for bytes in [b"{\"type\":\"session\"}\n".as_slice(), b""] {
            fs::write(&source, bytes).unwrap();
            assert_eq!(super::read_bounded_import_source(&source).unwrap(), bytes);
            assert_eq!(fs::read(&source).unwrap(), bytes);
        }
        fs::write(&source, [0xff]).unwrap();
        assert!(super::read_bounded_import_source(&source)
            .unwrap_err()
            .starts_with("[session_import_invalid_encoding]"));
        assert_eq!(fs::read(&source).unwrap(), [0xff]);
        let file = fs::File::create(&source).unwrap();
        file.set_len(MAX_IMPORT_BYTES + 1).unwrap();
        drop(file);
        assert!(super::read_bounded_import_source(&source)
            .unwrap_err()
            .contains("256 MiB"));
        fs::remove_file(source).unwrap();
    }

    #[test]
    fn import_rejects_files_above_the_explicit_memory_budget() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "omp-desktop-import-cap-{}-{nonce}.jsonl",
            std::process::id()
        ));
        let file = fs::File::create(&path).expect("fixture should be creatable");
        file.set_len(MAX_IMPORT_BYTES + 1)
            .expect("fixture should be extendable");
        drop(file);

        let error = validated_external_import_source(path.to_string_lossy().as_ref())
            .expect_err("oversized import should fail before reading its contents");
        assert!(error.contains("256 MiB"));

        let (bounded, overflow) = read_import_bytes(io::Cursor::new(vec![0_u8; 65]), 64)
            .expect("bounded reader should consume its fixture");
        assert!(overflow);
        assert_eq!(bounded.len(), 64);

        fs::remove_file(path).expect("fixture should be removable");
    }

    #[test]
    #[ignore = "manual 10k-session cold/warm discovery benchmark"]
    fn ten_thousand_session_discovery_meets_cold_and_warm_budgets() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-10k-scan-{}-{nonce}",
            std::process::id()
        ));
        let project = root.join("project");
        let sessions = root.join("sessions");
        fs::create_dir_all(&project).expect("project should be creatable");
        fs::create_dir_all(&sessions).expect("session root should be creatable");
        for index in 0..10_000 {
            let body = serde_json::json!({
                "type": "session",
                "id": format!("session-{index}"),
                "cwd": project.to_string_lossy(),
            });
            fs::write(
                sessions.join(format!("session-{index}.jsonl")),
                format!("{body}\n"),
            )
            .expect("session fixture should be writable");
        }

        let cold_started = Instant::now();
        assert_eq!(
            scan_sessions(&sessions)
                .expect("cold scan should succeed")
                .sessions
                .len(),
            10_000
        );
        let cold = cold_started.elapsed();
        let warm_started = Instant::now();
        assert_eq!(
            scan_sessions(&sessions)
                .expect("warm scan should succeed")
                .sessions
                .len(),
            10_000
        );
        let warm = warm_started.elapsed();
        eprintln!("10k session scan: cold={cold:?}, warm={warm:?}");
        assert!(
            cold < Duration::from_secs(10),
            "cold scan exceeded 10 s: {cold:?}"
        );
        assert!(
            warm < Duration::from_secs(3),
            "warm scan exceeded 3 s: {warm:?}"
        );

        fs::remove_dir_all(root).expect("fixture should be removable");
    }
}

#[cfg(test)]
#[path = "tab_title_tests.rs"]
mod tab_title_tests;

#[cfg(test)]
#[path = "empty_pin_tests.rs"]
mod empty_pin_tests;
