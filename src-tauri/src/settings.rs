use crate::{
    diagnostics,
    models::{
        AppSettings, OmpProbeFailure, OmpProbeFailureReason, OmpProbeSource, RuntimeInfo,
        SettingsWarning, DEFAULT_APP_FONT_FAMILY, DEFAULT_APP_FONT_SIZE,
        DEFAULT_TERMINAL_FONT_FAMILY, DEFAULT_TERMINAL_FONT_SIZE,
    },
    omp_bridge::valid_selector_segment,
    omp_command::{run_omp_command, OmpCommandError, OmpOperation},
    secrets,
    sessions::{atomic_write_file, atomic_write_private_file, path_key},
};
use serde::de::DeserializeOwned;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    env,
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex, MutexGuard},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};

#[derive(Clone)]
struct CommittedSettings {
    settings: AppSettings,
    initialized: bool,
}

pub struct SettingsState {
    committed: Mutex<CommittedSettings>,
    settings_mutation: Mutex<()>,
    #[cfg(feature = "updater-e2e")]
    e2e_write_fault: std::sync::atomic::AtomicU8,
}

pub struct SettingsTransaction<'a> {
    state: &'a SettingsState,
    _mutation_guard: MutexGuard<'a, ()>,
    previous: AppSettings,
    candidate: AppSettings,
    update_policy_reserved: bool,
}

impl SettingsState {
    pub fn new_uninitialized() -> Self {
        Self {
            committed: Mutex::new(CommittedSettings {
                settings: AppSettings::default(),
                initialized: false,
            }),
            settings_mutation: Mutex::new(()),
            #[cfg(feature = "updater-e2e")]
            e2e_write_fault: std::sync::atomic::AtomicU8::new(0),
        }
    }

    fn lock_committed(&self) -> MutexGuard<'_, CommittedSettings> {
        self.committed
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn lock_mutation(&self) -> MutexGuard<'_, ()> {
        self.settings_mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn is_initialized(&self) -> bool {
        self.lock_committed().initialized
    }

    pub(crate) fn committed_language(&self) -> String {
        self.lock_committed().settings.language.clone()
    }

    pub(crate) fn committed_snapshot(&self) -> Option<AppSettings> {
        let committed = self.lock_committed();
        committed.initialized.then(|| committed.settings.clone())
    }

    fn publish(&self, settings: AppSettings) {
        let mut committed = self.lock_committed();
        committed.settings = settings;
        committed.initialized = true;
    }

    fn begin_transaction(&self) -> Option<SettingsTransaction<'_>> {
        let mutation_guard = self.lock_mutation();
        let previous = self.committed_snapshot()?;
        Some(SettingsTransaction {
            state: self,
            _mutation_guard: mutation_guard,
            candidate: previous.clone(),
            previous,
            update_policy_reserved: false,
        })
    }
}

impl SettingsTransaction<'_> {
    pub fn previous(&self) -> &AppSettings {
        &self.previous
    }

    pub fn candidate(&self) -> &AppSettings {
        &self.candidate
    }

    pub fn candidate_mut(&mut self) -> &mut AppSettings {
        &mut self.candidate
    }

    /// Reserve before bundled OMP work too: it can persist Desktop settings early.
    pub fn reserve_update_policy(&mut self, app: &AppHandle) -> Result<(), String> {
        if !self.update_policy_reserved {
            self.update_policy_reserved = crate::desktop_updater::reserve_policy(
                app,
                self.candidate.desktop_update_prereleases,
                false,
            )?;
        }
        Ok(())
    }

    fn commit(self) {
        let candidate = self.candidate;
        self.state.publish(candidate);
    }
}

fn ensure_initialized_with<F>(state: &SettingsState, initialize: F) -> Result<(), String>
where
    F: FnOnce() -> Result<AppSettings, String>,
{
    if state.is_initialized() {
        return Ok(());
    }
    let _mutation_guard = state.lock_mutation();
    if state.is_initialized() {
        return Ok(());
    }
    let settings = initialize()?;
    state.publish(settings);
    Ok(())
}

pub fn ensure_initialized(app: &AppHandle, state: &SettingsState) -> Result<(), String> {
    ensure_initialized_with(state, || {
        crate::desktop_updater::reserve_policy(app, false, true)?;
        let result = load_settings(app);
        crate::desktop_updater::publish_policy(
            app,
            result
                .as_ref()
                .ok()
                .map(|settings| settings.desktop_update_prereleases),
        );
        result
    })
}

pub fn settings_snapshot(app: &AppHandle, state: &SettingsState) -> Result<AppSettings, String> {
    if let Some(settings) = state.committed_snapshot() {
        return Ok(settings);
    }
    ensure_initialized(app, state)?;
    state.committed_snapshot().ok_or_else(|| {
        settings_state_unavailable(app, "initialize", "Настройки не были опубликованы")
    })
}

/// Read an already loaded configuration without migrations, recovery, or publication.
pub(crate) fn with_committed_settings_read<T>(
    state: &SettingsState,
    operation: impl FnOnce(&AppSettings) -> Result<T, String>,
) -> Result<T, String> {
    let _guard = state.lock_mutation();
    let snapshot = state
        .committed_snapshot()
        .ok_or_else(|| "Настройки Desktop ещё не загружены.".to_owned())?;
    operation(&snapshot)
}

pub fn with_settings_transaction<T, F>(
    app: &AppHandle,
    state: &SettingsState,
    operation: F,
) -> Result<T, String>
where
    F: FnOnce(&mut SettingsTransaction<'_>) -> Result<T, String>,
{
    ensure_initialized(app, state)?;
    let mut transaction = state.begin_transaction().ok_or_else(|| {
        settings_state_unavailable(app, "transaction", "Настройки не инициализированы")
    })?;
    let result = operation(&mut transaction);
    match result {
        Ok(value) => {
            if transaction.update_policy_reserved {
                crate::desktop_updater::publish_policy(
                    app,
                    Some(transaction.candidate.desktop_update_prereleases),
                );
            }
            transaction.commit();
            Ok(value)
        }
        Err(error) => {
            if transaction.update_policy_reserved {
                // An error may follow an atomic rename or a failed rollback. Never infer unchanged.
                crate::desktop_updater::publish_policy(app, None);
            }
            Err(error)
        }
    }
}

/// Read-only reconciliation: no recovery, migrations, secret loading, retry-save or reset.
pub(crate) fn reconcile_desktop_update_policy(
    app: &AppHandle,
) -> Result<crate::desktop_updater::DesktopUpdateStatus, String> {
    let state = app.state::<SettingsState>();
    let _mutation_guard = state.lock_mutation();
    let result = (|| {
        let path = app
            .path()
            .app_config_dir()
            .map_err(|_| "Не удалось определить папку сохранённых настроек".to_owned())?
            .join("settings.json");
        read_persisted_update_channel(&path)
    })();
    match result {
        Ok(channel) => {
            // Only this field is reconciled; unsaved/stale provider values are never republished.
            let mut committed = state.lock_committed();
            if committed.initialized {
                committed.settings.desktop_update_prereleases = channel;
            }
            drop(committed);
            crate::desktop_updater::publish_policy(app, Some(channel));
            Ok(crate::desktop_updater::status(app))
        }
        Err(error) => {
            crate::desktop_updater::publish_policy(app, None);
            Err(error)
        }
    }
}

pub(crate) fn read_persisted_update_channel(path: &Path) -> Result<bool, String> {
    let bytes =
        fs::read(path).map_err(|_| "Не удалось прочитать сохранённые настройки".to_owned())?;
    let persisted: AppSettings = serde_json::from_slice(&bytes).map_err(|_| {
        "Сохранённый канал Desktop не подтверждён: settings.json повреждён".to_owned()
    })?;
    Ok(persisted.desktop_update_prereleases)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OmpResolution {
    pub executable: String,
    pub version: Option<String>,
    pub probe_failures: Vec<OmpProbeFailure>,
}

const OMP_RESOLUTION_TTL: Duration = Duration::from_secs(30);
const MAX_OMP_PROBE_FAILURES: usize = 5;

#[derive(Clone, Default, PartialEq, Eq)]
struct OmpResolutionKey {
    configured: Option<String>,
    environment: Option<OsString>,
    path: Option<OsString>,
    local_app_data: Option<OsString>,
    home: Option<PathBuf>,
}

// A freshness hint, not a trust decision. Only the extension resolver may pin
// a launcher; a file stamp never grants permission to run it.
#[derive(PartialEq, Eq)]
struct LauncherStamp {
    launcher: LauncherFileStamp,
    #[cfg(windows)]
    npm_targets: [Option<LauncherFileStamp>; 2],
}

#[derive(PartialEq, Eq)]
struct LauncherFileStamp {
    identity: Option<String>,
    modified: SystemTime,
    length: u64,
}

fn launcher_file_stamp(path: &Path) -> Option<LauncherFileStamp> {
    if !path.is_file() {
        return None;
    }
    let file = fs::File::open(path).ok()?;
    let metadata = file.metadata().ok()?;
    Some(LauncherFileStamp {
        identity: crate::terminal::saved_work_file_stamp(&file, &metadata),
        modified: metadata.modified().ok()?,
        length: metadata.len(),
    })
}

fn launcher_stamp(executable: &str) -> Option<LauncherStamp> {
    let path = Path::new(executable);
    if !path.is_absolute() {
        return None;
    }
    let launcher = launcher_file_stamp(path)?;
    // npm may replace only the bundle. Observe both supported cmd-shim
    // layouts without interpreting batch text or running a derived path.
    #[cfg(windows)]
    let npm_targets = if path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd"))
    {
        let dir = path.parent()?;
        let target = r"@oh-my-pi\pi-coding-agent\dist\cli.js";
        [
            launcher_file_stamp(&dir.join("node_modules").join(target)),
            dir.parent()
                .and_then(|p| launcher_file_stamp(&p.join(target))),
        ]
    } else {
        [None, None]
    };
    Some(LauncherStamp {
        launcher,
        #[cfg(windows)]
        npm_targets,
    })
}

struct PinnedVersion {
    path: String,
    stamp: LauncherStamp,
    version: String,
}

struct CachedOmpResolution {
    key: OmpResolutionKey,
    value: OmpResolution,
    stamp: Option<LauncherStamp>,
    search_path_pin: Option<PinnedVersion>,
    expires_at: Instant,
}

#[derive(Default)]
struct OmpResolutionCache {
    entry: Option<CachedOmpResolution>,
    revision: u64,
}

impl OmpResolutionCache {
    fn get(&self, key: &OmpResolutionKey, now: Instant) -> Option<OmpResolution> {
        self.entry
            .as_ref()
            .filter(|entry| entry.key == *key && entry.expires_at > now)
            .map(|entry| entry.value.clone())
    }

    fn store(
        &mut self,
        key: OmpResolutionKey,
        value: OmpResolution,
        stamp: Option<LauncherStamp>,
        now: Instant,
    ) {
        self.revision += 1;
        self.entry = Some(CachedOmpResolution {
            key,
            value,
            stamp,
            search_path_pin: None,
            expires_at: now + OMP_RESOLUTION_TTL,
        });
    }
}

static OMP_RESOLUTION_CACHE: LazyLock<Mutex<OmpResolutionCache>> =
    LazyLock::new(|| Mutex::new(OmpResolutionCache::default()));

const MAX_SETTINGS_FAILURE_REASON_CHARS: usize = 512;

fn bounded_settings_reason(reason: &str) -> String {
    let lower_reason = reason.to_ascii_lowercase();
    let redacted = if [
        "authorization:",
        "authorization=",
        "bearer ",
        "api_key=",
        "apikey=",
        "access_token=",
        "refresh_token=",
        "password=",
        "secret=",
    ]
    .iter()
    .any(|marker| lower_reason.contains(marker))
    {
        "[REDACTED SENSITIVE SETTINGS ERROR]"
    } else {
        reason
    };
    let mut bounded = redacted
        .chars()
        .filter(|character| !character.is_control() || *character == '\n')
        .take(MAX_SETTINGS_FAILURE_REASON_CHARS)
        .collect::<String>();
    if redacted.chars().count() > MAX_SETTINGS_FAILURE_REASON_CHARS {
        bounded.push('…');
    }
    bounded
}

fn settings_path_hint(app: &AppHandle) -> PathBuf {
    app.path()
        .app_config_dir()
        .map(|directory| directory.join("settings.json"))
        .unwrap_or_else(|_| PathBuf::from("settings.json"))
}

fn settings_unavailable_error(
    path: &Path,
    backup_path: Option<&Path>,
    stage: &str,
    reason: &str,
) -> String {
    let payload = serde_json::json!({
        "settingsPath": path.to_string_lossy(),
        "backupPath": backup_path.map(|backup| backup.to_string_lossy().into_owned()),
        "failureStage": stage,
        "reason": bounded_settings_reason(reason),
    });
    format!("[settings_unavailable] {payload}")
}

fn settings_state_unavailable(app: &AppHandle, stage: &str, reason: &str) -> String {
    settings_unavailable_error(&settings_path_hint(app), None, stage, reason)
}

fn settings_stage_error(
    path: &Path,
    backup_path: Option<&Path>,
    stage: &str,
    error: String,
) -> String {
    if error.starts_with("[settings_unavailable] ") {
        error
    } else {
        settings_unavailable_error(path, backup_path, stage, &error)
    }
}

fn unique_settings_backup(path: &Path, label: &str) -> Result<PathBuf, String> {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    for _ in 0..16 {
        let backup = path.with_file_name(format!(
            "{label}-{timestamp}-{}.json",
            rand::random::<u64>()
        ));
        if !backup.exists() {
            return Ok(backup);
        }
    }
    Err("Не удалось подобрать уникальный путь резервной копии настроек".to_owned())
}

fn normalize_persisted_proxy_providers(settings: &mut AppSettings) -> bool {
    let source = std::mem::take(&mut settings.proxy_providers);
    let source_len = source.len();
    let mut normalized = BTreeSet::new();
    let mut changed = false;
    for candidate in source {
        let provider = candidate.trim();
        if provider != candidate || !valid_selector_segment(provider) {
            changed = true;
        }
        if valid_selector_segment(provider) && !normalized.insert(provider.to_owned()) {
            changed = true;
        }
    }
    if normalized.len() != source_len {
        changed = true;
    }
    settings.proxy_providers = normalized;
    changed
}

fn normalize_session_pin_keys(settings: &mut AppSettings) -> bool {
    let source_titles = std::mem::take(&mut settings.session_title_pins);
    let source_title_len = source_titles.len();
    let mut alias_titles = BTreeMap::new();
    let mut canonical_titles = BTreeMap::new();
    let mut changed = false;
    for (candidate, title) in source_titles {
        let key = path_key(&candidate);
        if candidate == key {
            canonical_titles.insert(key, title);
        } else {
            changed = true;
            alias_titles.entry(key).or_insert(title);
        }
    }
    alias_titles.extend(canonical_titles);
    if alias_titles.len() != source_title_len {
        changed = true;
    }
    settings.session_title_pins = alias_titles;

    let source_primary = std::mem::take(&mut settings.primary_provider_pins);
    let source_primary_len = source_primary.len();
    let mut primary = BTreeSet::new();
    for candidate in source_primary {
        let key = path_key(&candidate);
        if candidate != key {
            changed = true;
        }
        if !primary.insert(key) {
            changed = true;
        }
    }
    if primary.len() != source_primary_len {
        changed = true;
    }
    settings.primary_provider_pins = primary;
    changed
}

pub fn load_settings(app: &AppHandle) -> Result<AppSettings, String> {
    let path = settings_path(app).map_err(|error| {
        settings_unavailable_error(Path::new("settings.json"), None, "path", &error)
    })?;
    let mut recovered_backup = None;
    let mut settings = if path.exists() {
        secrets::set_private_permissions(&path)
            .map_err(|error| settings_stage_error(&path, None, "secure_read", error))?;
        let contents = fs::read_to_string(&path)
            .map_err(|error| settings_unavailable_error(&path, None, "read", &error.to_string()))?;
        match serde_json::from_str(&contents) {
            Ok(settings) => settings,
            Err(error) => {
                let (settings, backup) = recover_invalid_settings(&path, &error.to_string())?;
                recovered_backup = Some(backup);
                settings
            }
        }
    } else {
        AppSettings::default()
    };

    let pins_normalized = normalize_session_pin_keys(&mut settings);
    let proxy_providers_normalized = normalize_persisted_proxy_providers(&mut settings);
    if proxy_providers_normalized {
        diagnostics::warn(
            "settings.proxy_providers",
            "invalid or duplicate persisted provider ids were removed",
        );
    }
    let legacy_values = std::mem::take(&mut settings.provider_env);
    let loaded = secrets::load_provider_secrets(app, &settings.provider_env_keys, legacy_values)
        .map_err(|error| {
            settings_stage_error(&path, recovered_backup.as_deref(), "secrets", error)
        })?;
    settings.provider_env = loaded.values;
    settings.provider_env_keys = loaded.keys;
    settings.secret_storage_warning = loaded.warning;
    if loaded.migrated
        || recovered_backup.is_some()
        || pins_normalized
        || proxy_providers_normalized
    {
        save_settings(app, &settings).map_err(|error| {
            settings_stage_error(&path, recovered_backup.as_deref(), "migration_save", error)
        })?;
    }
    Ok(settings)
}

pub fn save_settings(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    crate::desktop_updater::authorize_settings_write(app, settings.desktop_update_prereleases)?;
    let path = settings_path(app)?;
    #[cfg(feature = "updater-e2e")]
    let fault = app
        .state::<SettingsState>()
        .e2e_write_fault
        .fetch_update(
            std::sync::atomic::Ordering::SeqCst,
            std::sync::atomic::Ordering::SeqCst,
            |value| value.checked_sub(1),
        )
        .unwrap_or(0);
    #[cfg(feature = "updater-e2e")]
    if fault == 1 {
        return Err("Isolated E2E: rollback write refused before persistence".to_owned());
    }
    save_settings_to_path(&path, settings)?;
    #[cfg(feature = "updater-e2e")]
    if fault == 2 {
        return Err("Isolated E2E: settings write committed before injected error".to_owned());
    }
    Ok(())
}

/// Only the explicitly isolated test app may arm this one-shot, per-app two-write fault.
#[cfg(feature = "updater-e2e")]
pub(crate) fn e2e_fail_next_channel_save(app: &AppHandle) -> Result<(), String> {
    if !crate::desktop_updater::e2e_fixture_enabled()? {
        return Err("Updater E2E fixture is not enabled".to_owned());
    }
    let marker = std::env::var_os("OMP_DESKTOP_UPDATER_E2E_MARKER")
        .map(PathBuf::from)
        .ok_or("Missing isolated E2E marker")?;
    let root = marker
        .parent()
        .ok_or("Missing isolated E2E root")?
        .canonicalize()
        .map_err(|_| "Cannot resolve isolated E2E root".to_owned())?;
    let config = app
        .path()
        .app_config_dir()
        .map_err(|_| "Missing E2E settings directory")?
        .canonicalize()
        .map_err(|_| "E2E settings must be initialized before arming fault".to_owned())?;
    if !config.starts_with(&root) || config == root {
        return Err(
            "E2E fault requires a synthetic settings directory below marker parent".to_owned(),
        );
    }
    app.state::<SettingsState>()
        .e2e_write_fault
        .store(2, std::sync::atomic::Ordering::SeqCst);
    Ok(())
}

fn persisted_settings_bytes(settings: &AppSettings) -> Result<Vec<u8>, String> {
    let mut persisted = settings.clone();
    persisted.provider_env_keys.sort();
    persisted.provider_env_keys.dedup();
    persisted.settings_warning = None;
    serde_json::to_vec_pretty(&persisted)
        .map_err(|error| format!("Не удалось сериализовать настройки: {error}"))
}

fn save_settings_to_path(path: &Path, settings: &AppSettings) -> Result<(), String> {
    let contents = persisted_settings_bytes(settings)?;
    atomic_write_private_file(path, &contents)
}

fn recover_invalid_settings(
    path: &Path,
    parse_error: &str,
) -> Result<(AppSettings, PathBuf), String> {
    recover_invalid_settings_with(path, parse_error, atomic_write_private_file)
}

const MAX_DAMAGED_SETTINGS_RECOVERY_BYTES: usize = 1024 * 1024;
const MAX_RECOVERED_SETTINGS_ITEMS: usize = 4096;

fn json_string_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut index = start.checked_add(1)?;
    while index < bytes.len() {
        match bytes[index] {
            b'\\' => index = index.checked_add(2)?,
            b'"' => return Some(index + 1),
            _ => index += 1,
        }
    }
    None
}

fn recover_top_level_json_field<T: DeserializeOwned>(text: &str, key: &str) -> Option<T> {
    let bytes = text.as_bytes();
    let mut index = 0;
    let mut depth = 0_u32;
    while index < bytes.len() {
        match bytes[index] {
            b'{' | b'[' => {
                depth = depth.saturating_add(1);
                index += 1;
            }
            b'}' | b']' => {
                depth = depth.saturating_sub(1);
                index += 1;
            }
            b'"' => {
                let end = json_string_end(bytes, index)?;
                if depth == 1
                    && serde_json::from_slice::<String>(&bytes[index..end])
                        .ok()
                        .as_deref()
                        == Some(key)
                {
                    let mut value_start = end;
                    while bytes.get(value_start).is_some_and(u8::is_ascii_whitespace) {
                        value_start += 1;
                    }
                    if bytes.get(value_start) != Some(&b':') {
                        index = end;
                        continue;
                    }
                    value_start += 1;
                    while bytes.get(value_start).is_some_and(u8::is_ascii_whitespace) {
                        value_start += 1;
                    }
                    let mut values = serde_json::Deserializer::from_slice(&bytes[value_start..])
                        .into_iter::<T>();
                    return values.next()?.ok();
                }
                index = end;
            }
            _ => index += 1,
        }
    }
    None
}

fn recover_settings_fields(original: &[u8]) -> AppSettings {
    let bounded = &original[..original.len().min(MAX_DAMAGED_SETTINGS_RECOVERY_BYTES)];
    let text = String::from_utf8_lossy(bounded);
    let mut recovered = AppSettings::default();

    if let Some(value) = recover_top_level_json_field::<String>(&text, "language") {
        recovered.language = value;
    }
    if let Some(mut keys) = recover_top_level_json_field::<Vec<String>>(&text, "providerEnvKeys") {
        keys.truncate(MAX_RECOVERED_SETTINGS_ITEMS);
        recovered.provider_env_keys = keys;
    }
    if let Some(value) = recover_top_level_json_field::<Option<String>>(&text, "ompExecutable") {
        recovered.omp_executable = value;
    }
    if let Some(value) = recover_top_level_json_field::<Option<String>>(&text, "sessionRoot") {
        recovered.session_root = value;
    }
    if let Some(value) = recover_top_level_json_field::<Option<String>>(&text, "lastWorkspace") {
        recovered.last_workspace = value;
    }
    if let Some(mut values) = recover_top_level_json_field::<Vec<String>>(&text, "recentWorkspaces")
    {
        values.truncate(24);
        recovered.recent_workspaces = values;
    }
    if let Some(mut values) =
        recover_top_level_json_field::<Vec<String>>(&text, "favoriteWorkspaces")
    {
        values.truncate(crate::MAX_FAVORITE_WORKSPACES);
        recovered.favorite_workspaces = values;
    }
    if let Some(values) =
        recover_top_level_json_field::<BTreeMap<String, String>>(&text, "workspaceNames")
    {
        recovered.workspace_names = values
            .into_iter()
            .take(MAX_RECOVERED_SETTINGS_ITEMS)
            .collect();
    }
    if let Some(values) = recover_top_level_json_field::<BTreeMap<String, serde_json::Value>>(
        &text,
        "workspaceLaunchPresets",
    ) {
        recovered.workspace_launch_presets = values
            .into_iter()
            .filter_map(|(path, raw)| {
                if path.trim().is_empty() {
                    return None;
                }
                let items = match raw {
                    serde_json::Value::Array(items) => items,
                    other => vec![other],
                };
                let valid: Vec<_> = items
                    .into_iter()
                    .filter_map(|value| {
                        serde_json::from_value::<crate::models::WorkspaceLaunchPreset>(value).ok()
                    })
                    .filter_map(|mut preset| preset.normalize().is_ok().then_some(preset))
                    .collect();
                let mut counts = HashMap::new();
                for preset in &valid {
                    *counts.entry(preset.name.clone()).or_insert(0_u32) += 1;
                }
                // Restoring old settings must never pick a winner among ambiguous named models.
                let presets: Vec<_> = valid
                    .into_iter()
                    .filter(|preset| counts.get(&preset.name) == Some(&1))
                    .take(crate::models::MAX_WORKSPACE_LAUNCH_PRESETS)
                    .collect();
                (!presets.is_empty())
                    .then_some((path, crate::models::WorkspaceLaunchPresetList(presets)))
            })
            .take(MAX_RECOVERED_SETTINGS_ITEMS)
            .collect();
    }
    if let Some(values) =
        recover_top_level_json_field::<BTreeMap<String, String>>(&text, "workspaceGroups")
    {
        recovered.workspace_groups = crate::models::sanitize_workspace_groups(values);
    }
    if let Some(mut values) = recover_top_level_json_field::<Vec<String>>(&text, "hiddenWorkspaces")
    {
        values.truncate(MAX_RECOVERED_SETTINGS_ITEMS);
        recovered.hidden_workspaces = values;
    }
    if let Some(values) =
        recover_top_level_json_field::<BTreeMap<String, String>>(&text, "sessionTitlePins")
    {
        recovered.session_title_pins = values
            .into_iter()
            .take(MAX_RECOVERED_SETTINGS_ITEMS)
            .collect();
    }
    if let Some(pins) = recover_top_level_json_field(&text, "sessionTabTitlePins") {
        recovered.session_tab_title_pins = pins;
    }
    if let Some(values) =
        recover_top_level_json_field::<BTreeSet<String>>(&text, "primaryProviderPins")
    {
        recovered.primary_provider_pins = values
            .into_iter()
            .take(MAX_RECOVERED_SETTINGS_ITEMS)
            .collect();
    }
    normalize_session_pin_keys(&mut recovered);
    recovered
}

fn recover_invalid_settings_with<F>(
    path: &Path,
    parse_error: &str,
    backup_write: F,
) -> Result<(AppSettings, PathBuf), String>
where
    F: FnOnce(&Path, &[u8]) -> Result<(), String>,
{
    secrets::set_private_permissions(path)
        .map_err(|error| settings_stage_error(path, None, "secure_invalid", error))?;
    let original = fs::read(path)
        .map_err(|error| settings_stage_error(path, None, "backup_read", error.to_string()))?;
    let backup = unique_settings_backup(path, "settings.invalid")
        .map_err(|error| settings_stage_error(path, None, "backup_path", error))?;
    if let Err(error) = backup_write(&backup, &original) {
        let existing_backup = backup.is_file().then_some(backup.as_path());
        return Err(settings_stage_error(
            path,
            existing_backup,
            "backup_write",
            error,
        ));
    }
    let parse_reason = bounded_settings_reason(parse_error);
    diagnostics::warn("settings.parse", &parse_reason);
    diagnostics::info(
        "settings.recovery",
        &format!("invalid settings copied to {}", backup.display()),
    );
    let mut settings = recover_settings_fields(&original);
    settings.settings_warning = Some(SettingsWarning {
        code: "settings_recovered".to_owned(),
        message: "Повреждённый settings.json сохранён; безопасные поля восстановлены частично. Проверьте credentials и пути."
            .to_owned(),
        details: Some(backup.to_string_lossy().into_owned()),
    });
    Ok((settings, backup))
}

pub fn start_with_defaults_prepared<T, F>(
    app: &AppHandle,
    state: &SettingsState,
    prepare: F,
) -> Result<(AppSettings, T), String>
where
    F: FnOnce(&AppSettings) -> Result<T, String>,
{
    let _mutation_guard = state.lock_mutation();
    // Reset can write defaults even when bootstrap preparation subsequently fails.
    // Reserve before backups/preparation, and publish the outcome before releasing this lock.
    crate::desktop_updater::reserve_policy(app, false, true)?;
    let result = (|| {
        let path = settings_path(app).map_err(|error| {
            settings_unavailable_error(Path::new("settings.json"), None, "path", &error)
        })?;
        let mut write = atomic_write_private_file;
        let defaults = prepare_defaults_at_with(&path, &mut write)?;
        let prepared = prepare(&defaults)?;
        persist_defaults_at_with(&path, &defaults, &mut write)?;
        state.publish(defaults.clone());
        Ok((defaults, prepared))
    })();
    crate::desktop_updater::publish_policy(app, result.as_ref().ok().map(|_| false));
    result
}

fn prepare_defaults_at_with<F>(path: &Path, mut write: F) -> Result<AppSettings, String>
where
    F: FnMut(&Path, &[u8]) -> Result<(), String>,
{
    let backup = if path.exists() {
        secrets::set_private_permissions(path)
            .map_err(|error| settings_stage_error(path, None, "backup_secure", error))?;
        let original = fs::read(path).map_err(|error| {
            settings_unavailable_error(path, None, "backup_read", &error.to_string())
        })?;
        let backup = unique_settings_backup(path, "settings.backup")
            .map_err(|error| settings_stage_error(path, None, "backup_path", error))?;
        if let Err(error) = write(&backup, &original) {
            let existing_backup = backup.is_file().then_some(backup.as_path());
            return Err(settings_stage_error(
                path,
                existing_backup,
                "backup_write",
                error,
            ));
        }
        Some(backup)
    } else {
        None
    };

    let mut defaults = AppSettings::default();
    if let Some(backup) = backup.as_ref() {
        defaults.settings_warning = Some(SettingsWarning {
            code: "settings_defaults_started".to_owned(),
            message: "Исходные настройки сохранены; применены настройки по умолчанию".to_owned(),
            details: Some(backup.to_string_lossy().into_owned()),
        });
    }
    Ok(defaults)
}

fn persist_defaults_at_with<F>(
    path: &Path,
    defaults: &AppSettings,
    mut write: F,
) -> Result<(), String>
where
    F: FnMut(&Path, &[u8]) -> Result<(), String>,
{
    let backup = defaults
        .settings_warning
        .as_ref()
        .and_then(|warning| warning.details.as_deref())
        .map(PathBuf::from);
    let contents = persisted_settings_bytes(defaults).map_err(|error| {
        settings_stage_error(path, backup.as_deref(), "defaults_serialize", error)
    })?;
    write(path, &contents)
        .map_err(|error| settings_stage_error(path, backup.as_deref(), "defaults_write", error))
}

#[cfg(test)]
fn start_with_defaults_at_with<F>(path: &Path, mut write: F) -> Result<AppSettings, String>
where
    F: FnMut(&Path, &[u8]) -> Result<(), String>,
{
    let defaults = prepare_defaults_at_with(path, &mut write)?;
    persist_defaults_at_with(path, &defaults, &mut write)?;
    Ok(defaults)
}

pub fn update_provider_secrets(
    app: &AppHandle,
    settings: &mut AppSettings,
    requested: std::collections::HashMap<String, String>,
) -> Result<(), String> {
    let loaded = secrets::update_provider_secrets(
        app,
        &settings.provider_env,
        &settings.provider_env_keys,
        requested,
    )?;
    settings.provider_env = loaded.values;
    settings.provider_env_keys = loaded.keys;
    settings.secret_storage_warning = loaded.warning;
    Ok(())
}

pub fn restore_provider_secrets(
    app: &AppHandle,
    current: &AppSettings,
    previous: &AppSettings,
) -> Result<(), String> {
    secrets::replace_provider_secrets(
        app,
        &current.provider_env_keys,
        &previous.provider_env,
        &previous.provider_env_keys,
    )?;
    Ok(())
}

pub fn session_root(app: &AppHandle, settings: &AppSettings) -> Result<PathBuf, String> {
    if let Some(path) = configured_path(settings.session_root.as_deref()) {
        return Ok(PathBuf::from(path));
    }

    if let Some(path) = env::var_os("PI_CODING_AGENT_DIR") {
        return Ok(PathBuf::from(path).join("sessions"));
    }

    app.path()
        .home_dir()
        .map(|home| home.join(".omp").join("agent").join("sessions"))
        .map_err(|error| format!("Не удалось определить домашнюю папку: {error}"))
}

const PRIMARY_PROVIDER_PIN_OVERLAY_FILE: &str = "primary-provider-pin.yml";
const PRIMARY_PROVIDER_PIN_OVERLAY: &str = "retry:\n  enabled: true\n  maxRetries: 2147483647\n  maxDelayMs: 0\n  modelFallback: false\n  usageAwareFallback: false\nproviders:\n  anthropic:\n    serverSideFallback: false\n";

pub fn ensure_primary_provider_pin_overlay(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("Не удалось определить папку overlay: {error}"))?;
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Не удалось создать {}: {error}", directory.display()))?;
    let path = directory.join(PRIMARY_PROVIDER_PIN_OVERLAY_FILE);
    if fs::read(&path).ok().as_deref() != Some(PRIMARY_PROVIDER_PIN_OVERLAY.as_bytes()) {
        atomic_write_file(&path, PRIMARY_PROVIDER_PIN_OVERLAY.as_bytes())?;
    }
    Ok(path)
}

const PROXY_PROVIDER_OVERLAY_FILE: &str = "proxy-providers.yml";

fn proxy_provider_overlay(providers: &BTreeSet<String>) -> Result<Option<Vec<u8>>, String> {
    if providers.is_empty() {
        return Ok(None);
    }
    let fallback_chains = providers
        .iter()
        .map(|provider| (format!("{provider}/*"), vec![format!("{provider}/*")]))
        .collect::<BTreeMap<_, _>>();
    let mut contents = serde_json::to_vec_pretty(&serde_json::json!({
        "retry": { "fallbackChains": fallback_chains },
    }))
    .map_err(|error| format!("Не удалось сериализовать proxy overlay: {error}"))?;
    contents.push(b'\n');
    Ok(Some(contents))
}

pub fn ensure_proxy_provider_overlay(
    app: &AppHandle,
    providers: &BTreeSet<String>,
) -> Result<Option<PathBuf>, String> {
    let Some(contents) = proxy_provider_overlay(providers)? else {
        return Ok(None);
    };
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("Не удалось определить папку overlay: {error}"))?;
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Не удалось создать {}: {error}", directory.display()))?;
    let path = directory.join(PROXY_PROVIDER_OVERLAY_FILE);
    if fs::read(&path).ok().as_deref() != Some(contents.as_slice()) {
        atomic_write_file(&path, &contents)?;
    }
    Ok(Some(path))
}

#[cfg(test)]
fn proxy_provider_overlay_for_test(providers: &BTreeSet<String>) -> Vec<u8> {
    proxy_provider_overlay(providers)
        .expect("proxy overlay should serialize")
        .expect("proxy overlay should exist")
}

#[cfg(test)]
fn primary_provider_pin_overlay() -> &'static str {
    PRIMARY_PROVIDER_PIN_OVERLAY
}

pub fn resolve_omp(app: &AppHandle, settings: &AppSettings) -> OmpResolution {
    resolve_omp_with_policy(app, settings, ResolutionCachePolicy::UseCached)
}

#[derive(Clone, Copy)]
enum ResolutionCachePolicy {
    UseCached,
    Refresh,
}

fn resolve_omp_with_policy(
    app: &AppHandle,
    settings: &AppSettings,
    policy: ResolutionCachePolicy,
) -> OmpResolution {
    let key = OmpResolutionKey {
        configured: configured_path(settings.omp_executable.as_deref()).map(str::to_owned),
        environment: env::var_os("OMP_EXECUTABLE"),
        path: env::var_os("PATH"),
        local_app_data: env::var_os("LOCALAPPDATA"),
        home: app.path().home_dir().ok(),
    };
    resolve_omp_cached(&OMP_RESOLUTION_CACHE, key, policy, || {
        resolve_omp_uncached(app, settings)
    })
}

fn resolve_omp_cached<F>(
    cache: &Mutex<OmpResolutionCache>,
    key: OmpResolutionKey,
    policy: ResolutionCachePolicy,
    resolve: F,
) -> OmpResolution
where
    F: FnOnce() -> OmpResolution,
{
    let revision = {
        let cache = cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if matches!(policy, ResolutionCachePolicy::UseCached) {
            if let Some(resolution) = cache.get(&key, Instant::now()) {
                return resolution;
            }
        }
        cache.revision
    };

    let resolution = resolve();
    let stamp = resolution
        .version
        .as_ref()
        .and_then(|_| launcher_stamp(&resolution.executable));
    let now = Instant::now();
    let mut cache = cache
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if cache.revision != revision {
        if let Some(cached) = cache.get(&key, now) {
            if cached.version.is_some() || resolution.version.is_none() {
                return cached;
            }
        }
    }
    cache.store(key, resolution.clone(), stamp, now);
    resolution
}

// Never send launcher diagnostics through the extension inventory response.
fn is_runtime_version(line: &str) -> bool {
    let version = line.strip_prefix("omp/").unwrap_or(line);
    semver::Version::parse(version.strip_prefix('v').unwrap_or(version)).is_ok()
}

fn pinned_runtime_version(
    cache: &Mutex<OmpResolutionCache>,
    runtime: &OmpResolution,
    pinned: &str,
    probe: impl FnOnce() -> Option<String>,
) -> Option<String> {
    let version = runtime.version.as_ref()?;
    let stamp = launcher_stamp(pinned)?;
    // A name was probed on Desktop's PATH, but pinned on the extension
    // profile's PATH. Only an absolute selection can refresh both views.
    let absolute = Path::new(&runtime.executable).is_absolute();
    let revision = {
        let cache = cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let entry = cache.entry.as_ref().filter(|e| e.value == *runtime)?;
        if absolute {
            if entry.stamp.as_ref() == Some(&stamp) {
                return is_runtime_version(version).then(|| version.clone());
            }
        } else if let Some(hit) = &entry.search_path_pin {
            if hit.path == pinned && hit.stamp == stamp {
                return Some(hit.version.clone());
            }
        }
        cache.revision
    };
    // Do not hold the shared cache lock across IPC or file I/O. A concurrent
    // recheck or a second replacement invalidates this observation.
    let fresh = probe().filter(|value| is_runtime_version(value))?;
    if launcher_stamp(pinned).as_ref() != Some(&stamp) {
        return None;
    }
    let mut cache = cache
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if cache.revision != revision {
        return None;
    }
    let entry = cache.entry.as_mut()?;
    if absolute {
        entry.value.version = Some(fresh.clone());
        entry.stamp = Some(stamp);
        cache.revision += 1;
    } else {
        entry.search_path_pin = Some(PinnedVersion {
            path: pinned.to_owned(),
            stamp,
            version: fresh.clone(),
        });
    }
    Some(fresh)
}

fn resolve_configured_omp<F>(settings: &AppSettings, probe: F) -> Option<OmpResolution>
where
    F: FnOnce(&str) -> Result<String, OmpProbeFailureReason>,
{
    let configured = configured_path(settings.omp_executable.as_deref())?;
    let (version, probe_failures) = match probe(configured) {
        Ok(version) => (Some(version), Vec::new()),
        Err(reason) => (
            None,
            vec![OmpProbeFailure {
                source: OmpProbeSource::Configured,
                reason,
            }],
        ),
    };
    Some(OmpResolution {
        executable: configured.to_owned(),
        version,
        probe_failures,
    })
}

fn resolve_omp_uncached(_app: &AppHandle, settings: &AppSettings) -> OmpResolution {
    if let Some(resolution) = resolve_configured_omp(settings, probe_omp) {
        return resolution;
    }

    resolve_omp_candidates(omp_candidates(_app), probe_omp)
}

// Shared ordering; only the Extensions request can fall back to the real
// config-path capability when the informational version probe is absent.
fn omp_candidates(_app: &AppHandle) -> Vec<(String, OmpProbeSource)> {
    let mut candidates = Vec::new();
    if let Some(from_env) = env::var_os("OMP_EXECUTABLE") {
        candidates.push((
            from_env.to_string_lossy().into_owned(),
            OmpProbeSource::Environment,
        ));
    }

    #[cfg(windows)]
    if let Some(local_app_data) = env::var_os("LOCALAPPDATA") {
        candidates.push((
            PathBuf::from(local_app_data)
                .join("omp")
                .join("omp.exe")
                .to_string_lossy()
                .into_owned(),
            OmpProbeSource::LocalInstall,
        ));
    }

    #[cfg(not(windows))]
    if let Ok(home) = _app.path().home_dir() {
        candidates.push((
            home.join(".local")
                .join("bin")
                .join("omp")
                .to_string_lossy()
                .into_owned(),
            OmpProbeSource::UserLocalBin,
        ));
        candidates.push((
            home.join(".npm-global")
                .join("bin")
                .join("omp")
                .to_string_lossy()
                .into_owned(),
            OmpProbeSource::UserNpmBin,
        ));
    }

    #[cfg(not(windows))]
    candidates.push((
        "/usr/local/bin/omp".to_owned(),
        OmpProbeSource::SystemLocalBin,
    ));
    candidates.push(("omp".to_owned(), OmpProbeSource::SearchPath));

    candidates
}

pub(crate) fn resolve_extension_runtime(
    app: &AppHandle,
    settings: &AppSettings,
    env: &std::collections::HashMap<String, String>,
    list: bool,
    pin: impl Fn(&str) -> Result<String, String>,
) -> Result<(String, String, PathBuf, bool), String> {
    let runtime = resolve_omp(app, settings);
    let known =
        configured_path(settings.omp_executable.as_deref()).is_some() || runtime.version.is_some();
    // A real config-path command is needed to locate the active profile,
    // but no launch-cwd dotenv may silently select a different native root.
    // Reuse one fresh private neutral directory across ordered candidates.
    let neutral = tempfile::Builder::new()
        .prefix("omp-extension-config-")
        .tempdir()
        .map_err(|_| "unavailable")?;
    crate::secrets::set_private_directory_permissions(neutral.path()).map_err(|_| "unavailable")?;
    let resolve = |candidate: &str| {
        crate::omp_command::resolve_extension_omp_agent_directory(candidate, env, neutral.path())
    };
    match pin(&runtime.executable) {
        Ok(pinned) => {
            if let Ok(agent) = resolve(&pinned) {
                let version = if list {
                    pinned_runtime_version(&OMP_RESOLUTION_CACHE, &runtime, &pinned, || {
                        let output =
                            crate::omp_command::probe_extension_version(&pinned, neutral.path())
                                .ok()?;
                        parse_probe_output(output).ok()
                    })
                } else {
                    None
                };
                return Ok((pinned, version.unwrap_or_default(), agent, true));
            }
        }
        Err(_) if known => {
            // Preserve the pre-existing independent read-only path for a
            // configured/selected runtime if project/path safety cannot pin
            // it (e.g. unavailable selected project). Never grant a new proof
            // or write authority from this unpinned resolution.
            if let Ok(agent) = resolve(&runtime.executable) {
                return Ok((runtime.executable, String::new(), agent, false));
            }
        }
        Err(_) => (),
    }
    if known {
        return Err("unavailable".into());
    }
    // No version output is not a capability failure. Same established ordered
    // candidates, but only a trusted absolute pin may be invoked here.
    let mut seen = HashSet::new();
    let identity = |s: &str| {
        if cfg!(windows) {
            s.to_lowercase()
        } else {
            s.to_owned()
        }
    };
    seen.insert(identity(&runtime.executable));
    for (candidate, _) in omp_candidates(app) {
        if seen.insert(identity(&candidate)) {
            if let Ok(pinned) = pin(&candidate) {
                if let Ok(agent) = resolve(&pinned) {
                    return Ok((pinned, String::new(), agent, true));
                }
            }
        }
    }
    Err("unavailable".into())
}

fn resolve_omp_candidates<F>(
    candidates: Vec<(String, OmpProbeSource)>,
    mut probe: F,
) -> OmpResolution
where
    F: FnMut(&str) -> Result<String, OmpProbeFailureReason>,
{
    let fallback = candidates
        .first()
        .map(|(executable, _)| executable.clone())
        .unwrap_or_else(|| "omp".to_owned());
    let mut seen = HashSet::new();
    let mut probe_failures = Vec::new();

    for (candidate, source) in candidates {
        let key = if cfg!(windows) {
            candidate.to_lowercase()
        } else {
            candidate.clone()
        };
        if !seen.insert(key) {
            continue;
        }

        match probe(&candidate) {
            Ok(version) => {
                return OmpResolution {
                    executable: candidate,
                    version: Some(version),
                    probe_failures: Vec::new(),
                };
            }
            Err(reason) if probe_failures.len() < MAX_OMP_PROBE_FAILURES => {
                probe_failures.push(OmpProbeFailure { source, reason });
            }
            Err(_) => {}
        }
    }

    OmpResolution {
        executable: fallback,
        version: None,
        probe_failures,
    }
}

pub fn runtime_info(app: &AppHandle, settings: &AppSettings) -> Result<RuntimeInfo, String> {
    runtime_info_with_policy(app, settings, ResolutionCachePolicy::UseCached)
}

pub fn recheck_omp_runtime(app: &AppHandle, settings: &AppSettings) -> Result<RuntimeInfo, String> {
    runtime_info_with_policy(app, settings, ResolutionCachePolicy::Refresh)
}

fn runtime_info_with_policy(
    app: &AppHandle,
    settings: &AppSettings,
    policy: ResolutionCachePolicy,
) -> Result<RuntimeInfo, String> {
    let root = session_root(app, settings)?;
    let omp = resolve_omp_with_policy(app, settings, policy);

    Ok(RuntimeInfo {
        platform: env::consts::OS.to_owned(),
        arch: env::consts::ARCH.to_owned(),
        omp_available: omp.version.is_some(),
        omp_executable: omp.executable,
        omp_version: omp.version,
        omp_probe_failures: omp.probe_failures,
        session_root: root.to_string_lossy().into_owned(),
        language: settings.language.clone(),
    })
}

// A nonblank configured path is a literal filesystem value, not display text.
fn configured_path(value: Option<&str>) -> Option<&str> {
    value.filter(|value| !value.trim().is_empty())
}

pub fn normalize_optional_path(value: Option<String>) -> Option<String> {
    value.filter(|value| configured_path(Some(value.as_str())).is_some())
}

pub fn normalize_optional(value: Option<String>) -> Option<String> {
    value.and_then(|value| {
        let trimmed = value.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_owned())
    })
}

fn normalize_font_family(value: Option<String>, default: &str) -> String {
    value
        .map(|value| {
            value
                .trim()
                .chars()
                .filter(|character| !character.is_control())
                .collect::<String>()
        })
        .filter(|value| !value.is_empty() && value.len() <= 256)
        .unwrap_or_else(|| default.to_owned())
}

pub fn normalize_app_font_family(value: Option<String>) -> String {
    normalize_font_family(value, DEFAULT_APP_FONT_FAMILY)
}

pub fn normalize_app_font_size(value: Option<u16>) -> u16 {
    value.unwrap_or(DEFAULT_APP_FONT_SIZE).clamp(16, 32)
}

pub fn normalize_terminal_font_family(value: Option<String>) -> String {
    normalize_font_family(value, DEFAULT_TERMINAL_FONT_FAMILY)
}

pub fn normalize_terminal_font_size(value: Option<u16>) -> u16 {
    value.unwrap_or(DEFAULT_TERMINAL_FONT_SIZE).clamp(8, 32)
}

pub fn resolve_transaction<T, F>(result: Result<T, String>, rollback: F) -> Result<T, String>
where
    F: FnOnce() -> Vec<String>,
{
    match result {
        Ok(value) => Ok(value),
        Err(error) => {
            let rollback_errors = rollback();
            if rollback_errors.is_empty() {
                Err(error)
            } else {
                Err(format!(
                    "{error}; откат не завершён: {}",
                    rollback_errors.join("; ")
                ))
            }
        }
    }
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("Не удалось определить папку настроек: {error}"))?;
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Не удалось создать {}: {error}", directory.display()))?;
    secrets::set_private_directory_permissions(&directory)?;
    Ok(directory.join("settings.json"))
}

fn probe_omp(executable: &str) -> Result<String, OmpProbeFailureReason> {
    if looks_like_path(executable) && !Path::new(executable).is_file() {
        return Err(OmpProbeFailureReason::PathUnavailable);
    }

    let output = run_omp_command(
        executable,
        &["--version"],
        &HashMap::new(),
        OmpOperation::Probe,
    )
    .map_err(|error| match error {
        OmpCommandError::Spawn { .. } => OmpProbeFailureReason::LaunchFailed,
        OmpCommandError::Timeout { .. } => OmpProbeFailureReason::Timeout,
        OmpCommandError::OutputLimit { .. } => OmpProbeFailureReason::OutputLimit,
        OmpCommandError::Pipe { .. }
        | OmpCommandError::ReaderSpawn { .. }
        | OmpCommandError::Wait { .. }
        | OmpCommandError::Reader { .. } => OmpProbeFailureReason::IoFailed,
    })?;
    parse_probe_output(output)
}

fn parse_probe_output(
    output: crate::omp_command::OmpCommandOutput,
) -> Result<String, OmpProbeFailureReason> {
    if !output.status.success() {
        return Err(OmpProbeFailureReason::UnsuccessfulExit);
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    stdout
        .lines()
        .chain(stderr.lines())
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(str::to_owned)
        .ok_or(OmpProbeFailureReason::EmptyVersion)
}

fn looks_like_path(value: &str) -> bool {
    value.contains('/') || value.contains('\\')
}

#[cfg(test)]
mod tests {
    use super::{
        bounded_settings_reason, ensure_initialized_with, normalize_persisted_proxy_providers,
        normalize_session_pin_keys, primary_provider_pin_overlay, proxy_provider_overlay_for_test,
        recover_invalid_settings_with, resolve_omp_cached, resolve_omp_candidates,
        resolve_transaction, save_settings_to_path, start_with_defaults_at_with, AppSettings,
        OmpProbeFailure, OmpProbeFailureReason, OmpProbeSource, OmpResolution, OmpResolutionCache,
        OmpResolutionKey, SettingsState, MAX_SETTINGS_FAILURE_REASON_CHARS,
    };
    use std::{
        cell::Cell,
        collections::{BTreeMap, BTreeSet},
        fs,
        path::PathBuf,
        sync::{mpsc, Arc},
        thread,
        time::{Duration, Instant, SystemTime, UNIX_EPOCH},
    };

    #[test]
    fn damaged_settings_recover_tab_overlay_without_canonicalizing_its_keys() {
        let raw = br#"{"language":"zh","sessionTabTitlePins":[{"path":"literal/../P","id":" I ","cwd":"C","createdAt":"t","title":null}],"sessionTitlePins":{"legacy":"keep"},"broken":"#;
        let settings = super::recover_settings_fields(raw);
        assert_eq!(settings.language, "zh");
        assert_eq!(
            settings
                .session_tab_title_pins
                .get(("literal/../P", " I ", "C", "t")),
            Some(&None)
        );
        assert_eq!(
            settings
                .session_title_pins
                .get("legacy")
                .map(String::as_str),
            Some("keep")
        );
        let bytes = super::persisted_settings_bytes(&settings).unwrap();
        let reopened: crate::models::AppSettings = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            reopened
                .session_tab_title_pins
                .get(("literal/../P", " I ", "C", "t")),
            Some(&None)
        );
    }

    #[test]
    fn project_launch_presets_recovery_keeps_valid_entries_from_other_projects() {
        let input = br#"{"language":"ru",
          "workspaceLaunchPresets":{
            "/legacy":{"name":"Old","model":{"selector":"fixture/old","thinkingLevel":null}},
            "/new":[
              {"name":"broken"},
              {"name":"Good","model":{"selector":"fixture/good","thinkingLevel":null}},
              {"name":"Review","model":{"selector":"fixture/first","thinkingLevel":null}},
              {"name":" Review ","model":{"selector":"other/second","thinkingLevel":null}}
            ],
            "/bad":true
          }, "broken": "#;
        let recovered = super::recover_settings_fields(input);
        assert_eq!(recovered.language, "ru");
        assert_eq!(recovered.workspace_launch_presets.len(), 2);
        assert_eq!(
            recovered.workspace_launch_presets["/legacy"].0[0].name,
            "Old"
        );
        assert_eq!(recovered.workspace_launch_presets["/new"].0.len(), 1);
        assert_eq!(recovered.workspace_launch_presets["/new"].0[0].name, "Good");
    }

    fn resolution(executable: &str) -> OmpResolution {
        OmpResolution {
            executable: executable.to_owned(),
            version: Some("omp/17.1.3".to_owned()),
            probe_failures: Vec::new(),
        }
    }

    fn settings_fixture(label: &str) -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        std::env::temp_dir().join(format!(
            "omp-desktop-settings-{label}-{}-{nonce}-{}",
            std::process::id(),
            rand::random::<u64>()
        ))
    }

    #[test]
    fn configured_paths_survive_updates_and_serialization_literally() {
        let mut settings = AppSettings::default();
        for literal in [
            "/synthetic/with space ",
            " relative/path ",
            "/synthetic/unicode\u{00a0}",
            r"C:\synthetic\ordinary path",
        ] {
            let update = serde_json::from_value(serde_json::json!({
                "ompExecutable": literal,
                "sessionRoot": literal,
                "language": " en "
            }))
            .expect("literal path patch should deserialize");
            crate::apply_settings_update(&mut settings, &update);
            settings = serde_json::from_slice(
                &serde_json::to_vec(&settings).expect("settings should serialize"),
            )
            .expect("settings should deserialize");
            assert_eq!(settings.omp_executable.as_deref(), Some(literal));
            assert_eq!(settings.session_root.as_deref(), Some(literal));
            assert_eq!(settings.language, "en");
            assert_eq!(
                super::configured_path(settings.session_root.as_deref()).map(PathBuf::from),
                Some(PathBuf::from(literal))
            );

            let unrelated = serde_json::from_value(serde_json::json!({"language": "ru"}))
                .expect("unrelated patch should deserialize");
            crate::apply_settings_update(&mut settings, &unrelated);
            assert_eq!(settings.omp_executable.as_deref(), Some(literal));
            assert_eq!(settings.session_root.as_deref(), Some(literal));
        }
    }

    #[test]
    fn completed_answers_expand_fill_defaults_off_and_survives_partial_saves() {
        let mut settings = AppSettings::default();
        assert!(!settings.completed_answers_expand_fill);

        let update = serde_json::from_value(serde_json::json!({
            "completedAnswersExpandFill": true
        }))
        .expect("expand-fill patch should deserialize");
        crate::apply_settings_update(&mut settings, &update);
        assert!(settings.completed_answers_expand_fill);

        let unrelated = serde_json::from_value(serde_json::json!({"language": "ru"}))
            .expect("unrelated patch should deserialize");
        crate::apply_settings_update(&mut settings, &unrelated);
        assert!(settings.completed_answers_expand_fill);

        let persisted: AppSettings = serde_json::from_slice(
            &serde_json::to_vec(&settings).expect("settings should serialize"),
        )
        .expect("settings should deserialize");
        assert!(persisted.completed_answers_expand_fill);
    }

    #[test]
    fn configured_paths_keep_blank_and_null_reset_semantics() {
        for empty in [
            serde_json::Value::Null,
            serde_json::json!(""),
            serde_json::json!(" \t\n\u{00a0}"),
        ] {
            let mut settings = AppSettings {
                omp_executable: Some("/synthetic/omp ".to_owned()),
                session_root: Some("/synthetic/history ".to_owned()),
                ..AppSettings::default()
            };
            let update = serde_json::from_value(serde_json::json!({
                "ompExecutable": empty,
                "sessionRoot": empty
            }))
            .expect("reset patch should deserialize");
            crate::apply_settings_update(&mut settings, &update);
            assert_eq!(settings.omp_executable, None);
            assert_eq!(settings.session_root, None);
        }
        for value in [None, Some(""), Some(" \t\n\u{00a0}")] {
            assert_eq!(super::configured_path(value), None);
        }
    }

    #[test]
    fn configured_probe_receives_literal_path_and_preserves_failure() {
        for literal in ["/synthetic/omp ", " relative/omp", "/synthetic/omp\u{00a0}"] {
            let settings = AppSettings {
                omp_executable: Some(literal.to_owned()),
                ..AppSettings::default()
            };
            let found = super::resolve_configured_omp(&settings, |candidate| {
                assert_eq!(candidate, literal);
                Ok("omp/synthetic".to_owned())
            })
            .expect("configured path should be probed");
            assert_eq!(found.executable, literal);
            assert_eq!(found.version.as_deref(), Some("omp/synthetic"));
            assert!(found.probe_failures.is_empty());

            let unavailable = super::resolve_configured_omp(&settings, |candidate| {
                assert_eq!(candidate, literal);
                Err(OmpProbeFailureReason::PathUnavailable)
            })
            .expect("configured failure must not fall back to another executable");
            assert_eq!(unavailable.executable, literal);
            assert_eq!(unavailable.version, None);
            assert_eq!(
                unavailable.probe_failures,
                vec![OmpProbeFailure {
                    source: OmpProbeSource::Configured,
                    reason: OmpProbeFailureReason::PathUnavailable,
                }]
            );
        }
        for value in [None, Some(""), Some(" \t\n\u{00a0}")] {
            let settings = AppSettings {
                omp_executable: value.map(str::to_owned),
                ..AppSettings::default()
            };
            assert!(super::resolve_configured_omp(&settings, |_| {
                panic!("blank configured paths must use existing discovery")
            })
            .is_none());
        }
    }

    #[test]
    fn configured_resolution_cache_distinguishes_literal_path_variants() {
        let cache = std::sync::Mutex::new(OmpResolutionCache::default());
        let calls = Cell::new(0);
        for literal in [
            "/synthetic/omp",
            "/synthetic/omp ",
            "/synthetic/omp\u{00a0}",
        ] {
            let key = OmpResolutionKey {
                configured: super::configured_path(Some(literal)).map(str::to_owned),
                ..OmpResolutionKey::default()
            };
            let found = resolve_omp_cached(
                &cache,
                key.clone(),
                super::ResolutionCachePolicy::UseCached,
                || {
                    calls.set(calls.get() + 1);
                    resolution(literal)
                },
            );
            assert_eq!(found.executable, literal);
            let cached =
                resolve_omp_cached(&cache, key, super::ResolutionCachePolicy::UseCached, || {
                    panic!("an identical literal path should reuse its cached result")
                });
            assert_eq!(cached, found);
        }
        assert_eq!(calls.get(), 3);
    }

    #[test]
    fn app_font_size_survives_partial_saves_and_restart() {
        let root = settings_fixture("app-font-size");
        let path = root.join("settings.json");
        fs::create_dir_all(&root).expect("font settings directory should be writable");
        let mut settings: AppSettings = serde_json::from_str(r#"{"terminalFontSize":18}"#)
            .expect("settings without appFontSize should remain compatible");
        assert_eq!(settings.app_font_size, 16);

        for (patch, expected_size) in [
            (serde_json::json!({"appFontSize": 24}), 24),
            (serde_json::json!({"language": "en"}), 24),
            (serde_json::json!({}), 24),
            (serde_json::json!({"appFontSize": null}), 16),
            (serde_json::json!({"appFontSize": 8}), 16),
            (serde_json::json!({"appFontSize": 40}), 32),
        ] {
            let update = serde_json::from_value(patch).expect("settings patch should deserialize");
            crate::apply_settings_update(&mut settings, &update);
            save_settings_to_path(&path, &settings).expect("font settings should persist");
            settings = serde_json::from_slice(
                &fs::read(&path).expect("persisted font settings should be readable"),
            )
            .expect("font settings should reload after restart");
            assert_eq!(settings.app_font_size, expected_size);
            assert_eq!(settings.terminal_font_size, 18);
        }
        assert_eq!(settings.language, "en");
        fs::remove_dir_all(root).expect("font settings fixture should be removable");
    }

    #[test]
    fn desktop_theme_survives_partial_saves_and_restart() {
        use crate::models::DesktopTheme;
        let root = settings_fixture("desktop-theme");
        let path = root.join("settings.json");
        fs::create_dir_all(&root).expect("theme settings fixture should be writable");
        let mut settings: AppSettings =
            serde_json::from_str(r#"{"language":"en","terminalFontSize":18}"#).unwrap();
        assert_eq!(settings.desktop_theme, DesktopTheme::Dark);
        for (patch, expected) in [
            (
                serde_json::json!({"desktopTheme": "light"}),
                DesktopTheme::Light,
            ),
            (serde_json::json!({"appFontSize": 24}), DesktopTheme::Light),
            (serde_json::json!({}), DesktopTheme::Light),
            (
                serde_json::json!({"desktopTheme": null}),
                DesktopTheme::Light,
            ),
            (
                serde_json::json!({"desktopTheme": "system"}),
                DesktopTheme::System,
            ),
            (
                serde_json::json!({"desktopTheme": "dark"}),
                DesktopTheme::Dark,
            ),
        ] {
            let update = serde_json::from_value(patch).unwrap();
            crate::apply_settings_update(&mut settings, &update);
            save_settings_to_path(&path, &settings).unwrap();
            settings = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            assert_eq!(settings.desktop_theme, expected);
            assert_eq!(settings.terminal_font_size, 18);
            assert_eq!(settings.language, "en");
        }
        assert_eq!(settings.app_font_size, 24);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn settings_failure_reason_is_bounded_and_redacted() {
        let sensitive = "permission denied: API_KEY=super-secret-value";
        let redacted = bounded_settings_reason(sensitive);
        assert_eq!(redacted, "[REDACTED SENSITIVE SETTINGS ERROR]");
        assert!(!redacted.contains("super-secret-value"));

        let oversized = "x".repeat(MAX_SETTINGS_FAILURE_REASON_CHARS + 100);
        let bounded = bounded_settings_reason(&oversized);
        assert_eq!(
            bounded.chars().count(),
            MAX_SETTINGS_FAILURE_REASON_CHARS + 1
        );
        assert!(bounded.ends_with('…'));
    }

    #[test]
    fn primary_provider_overlay_waits_without_model_fallback() {
        let overlay = serde_saphyr::from_str::<serde_json::Value>(primary_provider_pin_overlay())
            .expect("pin overlay should be valid YAML");

        assert_eq!(
            overlay
                .pointer("/retry/enabled")
                .and_then(serde_json::Value::as_bool),
            Some(true)
        );
        assert_eq!(
            overlay
                .pointer("/retry/maxRetries")
                .and_then(serde_json::Value::as_u64),
            Some(2_147_483_647)
        );
        assert_eq!(
            overlay
                .pointer("/retry/maxDelayMs")
                .and_then(serde_json::Value::as_u64),
            Some(0)
        );
        assert_eq!(
            overlay
                .pointer("/retry/modelFallback")
                .and_then(serde_json::Value::as_bool),
            Some(false)
        );
        assert_eq!(
            overlay
                .pointer("/retry/usageAwareFallback")
                .and_then(serde_json::Value::as_bool),
            Some(false)
        );
        assert_eq!(
            overlay
                .pointer("/providers/anthropic/serverSideFallback")
                .and_then(serde_json::Value::as_bool),
            Some(false)
        );
    }

    #[test]
    fn proxy_provider_overlay_keeps_fallback_inside_proxy() {
        let providers = BTreeSet::from(["codex-lb".to_owned(), "gateway".to_owned()]);
        let contents = proxy_provider_overlay_for_test(&providers);
        let overlay = serde_saphyr::from_str::<serde_json::Value>(
            std::str::from_utf8(&contents).expect("proxy overlay should be UTF-8"),
        )
        .expect("proxy overlay should be valid YAML");

        assert_eq!(
            overlay
                .pointer("/retry/fallbackChains/codex-lb~1*")
                .and_then(|value| value.get(0))
                .and_then(serde_json::Value::as_str),
            Some("codex-lb/*")
        );
        assert_eq!(
            overlay
                .pointer("/retry/fallbackChains/gateway~1*")
                .and_then(|value| value.get(0))
                .and_then(serde_json::Value::as_str),
            Some("gateway/*")
        );
    }

    #[test]
    fn proxy_and_primary_pin_overlays_preserve_explicit_websocket_policy() {
        fn merge(target: &mut serde_json::Value, overlay: serde_json::Value) {
            match (target, overlay) {
                (serde_json::Value::Object(target), serde_json::Value::Object(overlay)) => {
                    for (key, value) in overlay {
                        merge(target.entry(key).or_insert(serde_json::Value::Null), value);
                    }
                }
                (target, overlay) => *target = overlay,
            }
        }

        let providers = BTreeSet::from(["codex-lb".to_owned()]);
        let proxy = serde_saphyr::from_str::<serde_json::Value>(
            std::str::from_utf8(&proxy_provider_overlay_for_test(&providers))
                .expect("proxy overlay should be UTF-8"),
        )
        .expect("proxy overlay should be valid YAML");
        let pin = serde_saphyr::from_str::<serde_json::Value>(primary_provider_pin_overlay())
            .expect("pin overlay should be valid YAML");
        let mut combined = serde_json::json!({
            "providers": { "openaiWebsockets": "on" },
        });
        merge(&mut combined, proxy);
        merge(&mut combined, pin);

        assert_eq!(
            combined
                .pointer("/retry/fallbackChains/codex-lb~1*")
                .and_then(|value| value.get(0))
                .and_then(serde_json::Value::as_str),
            Some("codex-lb/*")
        );
        assert_eq!(
            combined
                .pointer("/providers/openaiWebsockets")
                .and_then(serde_json::Value::as_str),
            Some("on")
        );
        assert_eq!(
            combined
                .pointer("/retry/modelFallback")
                .and_then(serde_json::Value::as_bool),
            Some(false)
        );
        assert_eq!(
            combined
                .pointer("/providers/anthropic/serverSideFallback")
                .and_then(serde_json::Value::as_bool),
            Some(false)
        );
    }

    #[test]
    fn persisted_proxy_provider_ids_are_trimmed_and_invalid_values_removed() {
        let mut settings = AppSettings {
            proxy_providers: BTreeSet::from([
                " codex-lb ".to_owned(),
                "codex-lb".to_owned(),
                "provider/model".to_owned(),
                "".to_owned(),
            ]),
            ..AppSettings::default()
        };

        assert!(normalize_persisted_proxy_providers(&mut settings));
        assert_eq!(
            settings.proxy_providers,
            BTreeSet::from(["codex-lb".to_owned()])
        );
        assert!(!normalize_persisted_proxy_providers(&mut settings));
    }
    #[test]
    fn pin_key_normalization_collapses_aliases_and_prefers_canonical_title() {
        let alias = r"C:\Sessions\A.JSONL".to_owned();
        let canonical = crate::sessions::path_key(&alias);
        let mut settings = AppSettings::default();
        settings
            .session_title_pins
            .insert(alias.clone(), "alias title".to_owned());
        settings
            .session_title_pins
            .insert(canonical.clone(), "canonical title".to_owned());
        settings.primary_provider_pins.insert(alias);
        settings.primary_provider_pins.insert(canonical.clone());

        assert!(normalize_session_pin_keys(&mut settings));
        assert_eq!(
            settings.session_title_pins,
            BTreeMap::from([(canonical.clone(), "canonical title".to_owned())])
        );
        assert_eq!(settings.primary_provider_pins, BTreeSet::from([canonical]));
    }

    #[test]
    fn successful_fallback_clears_failures_and_probes_beyond_the_report_limit() {
        let candidates = (0..8)
            .map(|index| (format!("candidate-{index}"), OmpProbeSource::SearchPath))
            .collect();
        let mut attempted = Vec::new();
        let resolution = resolve_omp_candidates(candidates, |candidate| {
            attempted.push(candidate.to_owned());
            if candidate == "candidate-7" {
                Ok("omp/18.14.1".to_owned())
            } else {
                Err(OmpProbeFailureReason::LaunchFailed)
            }
        });

        assert_eq!(
            attempted,
            (0..8)
                .map(|index| format!("candidate-{index}"))
                .collect::<Vec<_>>()
        );
        assert_eq!(resolution.executable, "candidate-7");
        assert_eq!(resolution.version.as_deref(), Some("omp/18.14.1"));
        assert!(resolution.probe_failures.is_empty());
    }

    #[test]
    fn unavailable_resolution_deduplicates_candidates_and_bounds_only_the_report() {
        let candidates = vec![
            ("first".to_owned(), OmpProbeSource::Environment),
            ("first".to_owned(), OmpProbeSource::LocalInstall),
            ("second".to_owned(), OmpProbeSource::UserLocalBin),
            ("third".to_owned(), OmpProbeSource::UserNpmBin),
            ("fourth".to_owned(), OmpProbeSource::SystemLocalBin),
            ("fifth".to_owned(), OmpProbeSource::LocalInstall),
            ("sixth".to_owned(), OmpProbeSource::SearchPath),
        ];
        let mut attempted = Vec::new();
        let resolution = resolve_omp_candidates(candidates, |candidate| {
            attempted.push(candidate.to_owned());
            Err(OmpProbeFailureReason::EmptyVersion)
        });

        assert_eq!(
            attempted,
            ["first", "second", "third", "fourth", "fifth", "sixth"]
        );
        assert_eq!(resolution.executable, "first");
        assert_eq!(resolution.version, None);
        assert_eq!(
            resolution.probe_failures,
            vec![
                OmpProbeFailure {
                    source: OmpProbeSource::Environment,
                    reason: OmpProbeFailureReason::EmptyVersion
                },
                OmpProbeFailure {
                    source: OmpProbeSource::UserLocalBin,
                    reason: OmpProbeFailureReason::EmptyVersion
                },
                OmpProbeFailure {
                    source: OmpProbeSource::UserNpmBin,
                    reason: OmpProbeFailureReason::EmptyVersion
                },
                OmpProbeFailure {
                    source: OmpProbeSource::SystemLocalBin,
                    reason: OmpProbeFailureReason::EmptyVersion
                },
                OmpProbeFailure {
                    source: OmpProbeSource::LocalInstall,
                    reason: OmpProbeFailureReason::EmptyVersion
                },
            ]
        );
    }

    #[test]
    fn resolution_cache_reuses_matching_key_until_ttl() {
        let now = Instant::now();
        let key = OmpResolutionKey {
            configured: Some("omp-a".to_owned()),
            ..OmpResolutionKey::default()
        };
        let value = resolution("omp-a");
        let mut cache = OmpResolutionCache::default();
        cache.store(key.clone(), value.clone(), None, now);

        assert_eq!(cache.get(&key, now), Some(value));
        assert!(cache.get(&key, now + super::OMP_RESOLUTION_TTL).is_none());
    }

    #[test]
    fn resolution_cache_invalidates_when_executable_changes() {
        let now = Instant::now();
        let first = OmpResolutionKey {
            configured: Some("omp-a".to_owned()),
            ..OmpResolutionKey::default()
        };
        let second = OmpResolutionKey {
            configured: Some("omp-b".to_owned()),
            ..OmpResolutionKey::default()
        };
        let mut cache = OmpResolutionCache::default();
        cache.store(first, resolution("omp-a"), None, now);

        assert!(cache.get(&second, now).is_none());
    }

    #[test]
    fn manual_runtime_recheck_replaces_a_cached_miss() {
        use super::ResolutionCachePolicy::{Refresh, UseCached};
        let cache = std::sync::Mutex::new(OmpResolutionCache::default());
        let key = OmpResolutionKey::default();
        let mut missing = resolution("omp");
        missing.version = None;
        assert_eq!(
            resolve_omp_cached(&cache, key.clone(), UseCached, || missing.clone()),
            missing
        );
        assert_eq!(
            resolve_omp_cached(&cache, key.clone(), UseCached, || panic!("automatic hit")),
            missing
        );
        assert_eq!(
            resolve_omp_cached(&cache, key.clone(), Refresh, || resolution("omp")),
            resolution("omp")
        );
        let mut updated = resolution("omp");
        updated.version = Some("19.8.15".into());
        assert_eq!(
            resolve_omp_cached(&cache, key.clone(), Refresh, || updated.clone()),
            updated
        );
        assert_eq!(
            resolve_omp_cached(&cache, key, UseCached, || panic!("positive hit")),
            updated
        );
    }

    #[test]
    fn extension_list_refreshes_only_a_replaced_pinned_launcher() {
        use super::{pinned_runtime_version, ResolutionCachePolicy::UseCached};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("omp");
        let pinned = path.to_str().unwrap();
        fs::write(&path, "original").unwrap();
        let cache = std::sync::Mutex::new(OmpResolutionCache::default());
        let key = OmpResolutionKey::default();
        let old = resolve_omp_cached(&cache, key.clone(), UseCached, || OmpResolution {
            version: Some("19.8.14".into()),
            ..resolution(pinned)
        });
        let no_probe = || panic!("unchanged launcher");
        assert_eq!(
            pinned_runtime_version(&cache, &old, pinned, no_probe),
            old.version
        );
        fs::rename(&path, dir.path().join("previous")).unwrap();
        fs::write(&path, "replacement").unwrap();
        assert_eq!(pinned_runtime_version(&cache, &old, pinned, || None), None);
        assert_eq!(
            pinned_runtime_version(&cache, &old, pinned, || Some("warning: 19.8.15".into())),
            None
        );
        let fresh = pinned_runtime_version(&cache, &old, pinned, || Some("19.8.15".into()));
        assert_eq!(fresh.as_deref(), Some("19.8.15"));
        let current = resolve_omp_cached(&cache, key, UseCached, || panic!("lost cache"));
        assert_eq!(current.version, fresh);
        assert_eq!(
            pinned_runtime_version(&cache, &current, pinned, no_probe),
            fresh
        );
    }

    #[test]
    fn extension_list_keeps_search_path_versions_separate() {
        use super::{pinned_runtime_version, ResolutionCachePolicy::UseCached};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("omp");
        let pinned = path.to_str().unwrap();
        fs::write(&path, "profile runtime").unwrap();
        let cache = std::sync::Mutex::new(OmpResolutionCache::default());
        let key = OmpResolutionKey::default();
        let global = resolve_omp_cached(&cache, key.clone(), UseCached, || OmpResolution {
            version: Some("19.8.14".into()),
            ..resolution("omp")
        });
        let local = pinned_runtime_version(&cache, &global, pinned, || Some("19.8.15".into()));
        assert_eq!(local.as_deref(), Some("19.8.15"));
        assert_eq!(
            resolve_omp_cached(&cache, key, UseCached, || panic!("lost cache")),
            global
        );
        assert_eq!(
            pinned_runtime_version(&cache, &global, pinned, || panic!("unchanged pin")),
            local
        );
        let other = dir.path().join("other");
        fs::write(&other, "different runtime").unwrap();
        assert_eq!(
            pinned_runtime_version(&cache, &global, other.to_str().unwrap(), || None),
            None
        );
    }

    #[cfg(windows)]
    #[test]
    fn extension_list_refreshes_replaced_npm_bundle_behind_unchanged_cmd() {
        use super::{pinned_runtime_version, ResolutionCachePolicy::UseCached};
        let dir = tempfile::tempdir().unwrap();
        for bin in [dir.path().to_owned(), dir.path().join("node_modules/.bin")] {
            let cli = dir
                .path()
                .join("node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js");
            fs::create_dir_all(cli.parent().unwrap()).unwrap();
            fs::create_dir_all(&bin).unwrap();
            let shim = bin.join("omp.CMD");
            let pinned = shim.to_str().unwrap();
            fs::write(&shim, "unchanged npm shim").unwrap();
            fs::write(&cli, "19.8.14").unwrap();
            let cache = std::sync::Mutex::new(OmpResolutionCache::default());
            let key = OmpResolutionKey::default();
            let old = resolve_omp_cached(&cache, key.clone(), UseCached, || OmpResolution {
                version: Some("19.8.14".into()),
                ..resolution(pinned)
            });
            fs::rename(&cli, bin.join("previous.js")).unwrap();
            fs::write(&cli, "19.8.15").unwrap();
            let fresh = pinned_runtime_version(&cache, &old, pinned, || Some("19.8.15".into()));
            assert_eq!(fresh.as_deref(), Some("19.8.15"));
            let current = resolve_omp_cached(&cache, key, UseCached, || panic!("lost cache"));
            assert_eq!(current.version, fresh);
            assert_eq!(
                pinned_runtime_version(&cache, &current, pinned, || panic!("unchanged bundle")),
                fresh
            );
        }
    }

    #[test]
    fn failed_manual_runtime_recheck_cannot_overwrite_a_concurrent_success() {
        use super::ResolutionCachePolicy::{Refresh, UseCached};
        let cache = std::sync::Mutex::new(OmpResolutionCache::default());
        let key = OmpResolutionKey::default();
        let mut missing = resolution("omp");
        missing.version = None;
        resolve_omp_cached(&cache, key.clone(), UseCached, || missing.clone());
        let result = resolve_omp_cached(&cache, key.clone(), Refresh, || {
            let found = resolve_omp_cached(&cache, key.clone(), Refresh, || resolution("omp"));
            assert_eq!(found, resolution("omp"));
            missing
        });
        assert_eq!(result, resolution("omp"));
        assert_eq!(
            resolve_omp_cached(&cache, key, UseCached, || panic!("positive preserved")),
            result
        );
    }

    #[test]
    fn resolution_cache_releases_lock_before_uncached_work() {
        let cache = std::sync::Mutex::new(OmpResolutionCache::default());
        let value = resolve_omp_cached(
            &cache,
            OmpResolutionKey {
                configured: Some("omp-slow".to_owned()),
                ..OmpResolutionKey::default()
            },
            super::ResolutionCachePolicy::UseCached,
            || {
                assert!(
                    cache.try_lock().is_ok(),
                    "uncached work ran while the global resolver lock was held"
                );
                resolution("omp-slow")
            },
        );

        assert_eq!(value.executable, "omp-slow");
    }

    #[test]
    fn failed_persistence_restores_credentials_and_settings() {
        let credentials = Cell::new("new credential");
        let settings = Cell::new("new settings");

        let result = resolve_transaction::<(), _>(Err("disk write failed".to_owned()), || {
            credentials.set("old credential");
            settings.set("old settings");
            Vec::new()
        });

        assert_eq!(result, Err("disk write failed".to_owned()));
        assert_eq!(credentials.get(), "old credential");
        assert_eq!(settings.get(), "old settings");
    }

    #[test]
    fn rollback_failure_is_reported_with_primary_error() {
        let result = resolve_transaction::<(), _>(Err("disk write failed".to_owned()), || {
            vec!["credential rollback failed".to_owned()]
        });

        assert_eq!(
            result,
            Err("disk write failed; откат не завершён: credential rollback failed".to_owned())
        );
    }

    #[test]
    fn initialization_is_single_flight() {
        let state = Arc::new(SettingsState::new_uninitialized());
        let (first_entered_tx, first_entered_rx) = mpsc::sync_channel(0);
        let (release_first_tx, release_first_rx) = mpsc::sync_channel(0);

        let first_state = Arc::clone(&state);
        let first = thread::spawn(move || {
            ensure_initialized_with(&first_state, || {
                first_entered_tx
                    .send(())
                    .expect("test should observe first initializer");
                release_first_rx
                    .recv()
                    .expect("test should release first initializer");
                Ok(AppSettings {
                    language: "first".to_owned(),
                    ..AppSettings::default()
                })
            })
        });
        first_entered_rx
            .recv()
            .expect("first initializer should start");

        let (second_started_tx, second_started_rx) = mpsc::sync_channel(0);
        let second_state = Arc::clone(&state);
        let second = thread::spawn(move || {
            second_started_tx
                .send(())
                .expect("test should observe second initializer");
            ensure_initialized_with(&second_state, || {
                panic!("second initializer must not run");
            })
        });
        second_started_rx
            .recv()
            .expect("second initializer should attempt initialization");
        release_first_tx
            .send(())
            .expect("first initializer should still be waiting");

        first
            .join()
            .expect("first initializer thread should finish")
            .expect("first initialization should succeed");
        second
            .join()
            .expect("second initializer thread should finish")
            .expect("second initialization should reuse committed state");
        assert_eq!(
            state
                .committed_snapshot()
                .expect("settings should be initialized")
                .language,
            "first"
        );
    }

    #[test]
    fn failed_initialization_remains_retryable() {
        let state = SettingsState::new_uninitialized();
        assert_eq!(
            ensure_initialized_with(&state, || Err("read failed".to_owned())),
            Err("read failed".to_owned())
        );
        assert!(state.committed_snapshot().is_none());

        let recovered = AppSettings {
            language: "recovered".to_owned(),
            ..AppSettings::default()
        };
        ensure_initialized_with(&state, || Ok(recovered))
            .expect("a later initialization attempt should succeed");
        assert_eq!(
            state
                .committed_snapshot()
                .expect("successful retry should publish settings")
                .language,
            "recovered"
        );
    }

    #[test]
    fn disjoint_transactions_do_not_lose_updates() {
        let state = Arc::new(SettingsState::new_uninitialized());
        state.publish(AppSettings::default());
        let (first_ready_tx, first_ready_rx) = mpsc::sync_channel(0);
        let (release_first_tx, release_first_rx) = mpsc::sync_channel(0);

        let first_state = Arc::clone(&state);
        let first = thread::spawn(move || {
            let mut transaction = first_state
                .begin_transaction()
                .expect("initialized state should start a transaction");
            transaction
                .candidate_mut()
                .workspace_names
                .insert("workspace".to_owned(), "Visible name".to_owned());
            first_ready_tx
                .send(())
                .expect("test should observe first writer");
            release_first_rx
                .recv()
                .expect("test should release first writer");
            transaction.commit();
        });
        first_ready_rx
            .recv()
            .expect("first writer should hold gate");

        let (second_started_tx, second_started_rx) = mpsc::sync_channel(0);
        let second_state = Arc::clone(&state);
        let second = thread::spawn(move || {
            second_started_tx
                .send(())
                .expect("test should observe second writer");
            let mut transaction = second_state
                .begin_transaction()
                .expect("initialized state should start a transaction");
            transaction
                .candidate_mut()
                .hidden_workspaces
                .push("hidden".to_owned());
            transaction.commit();
        });
        second_started_rx
            .recv()
            .expect("second writer should start");
        release_first_tx
            .send(())
            .expect("first writer should still be waiting");
        first.join().expect("first writer should finish");
        second.join().expect("second writer should finish");

        let committed = state
            .committed_snapshot()
            .expect("transactions should preserve initialized state");
        assert_eq!(
            committed
                .workspace_names
                .get("workspace")
                .map(String::as_str),
            Some("Visible name")
        );
        assert_eq!(committed.hidden_workspaces, ["hidden"]);
    }

    #[test]
    fn conflicting_transactions_are_serializable() {
        let state = Arc::new(SettingsState::new_uninitialized());
        state.publish(AppSettings::default());
        let (first_ready_tx, first_ready_rx) = mpsc::sync_channel(0);
        let (release_first_tx, release_first_rx) = mpsc::sync_channel(0);

        let first_state = Arc::clone(&state);
        let first = thread::spawn(move || {
            let mut transaction = first_state
                .begin_transaction()
                .expect("initialized state should start a transaction");
            transaction.candidate_mut().language = "first".to_owned();
            first_ready_tx
                .send(())
                .expect("test should observe first writer");
            release_first_rx
                .recv()
                .expect("test should release first writer");
            transaction.commit();
        });
        first_ready_rx
            .recv()
            .expect("first writer should hold gate");

        let (second_started_tx, second_started_rx) = mpsc::sync_channel(0);
        let second_state = Arc::clone(&state);
        let second = thread::spawn(move || {
            second_started_tx
                .send(())
                .expect("test should observe second writer");
            let mut transaction = second_state
                .begin_transaction()
                .expect("initialized state should start a transaction");
            assert_eq!(transaction.previous().language, "first");
            transaction.candidate_mut().language = "second".to_owned();
            transaction.commit();
        });
        second_started_rx
            .recv()
            .expect("second writer should start");
        release_first_tx
            .send(())
            .expect("first writer should still be waiting");
        first.join().expect("first writer should finish");
        second.join().expect("second writer should finish");
        assert_eq!(
            state
                .committed_snapshot()
                .expect("transactions should preserve initialized state")
                .language,
            "second"
        );
    }

    #[test]
    fn initialized_reader_does_not_wait_for_writer_gate() {
        let state = Arc::new(SettingsState::new_uninitialized());
        let previous = AppSettings {
            language: "previous".to_owned(),
            ..AppSettings::default()
        };
        state.publish(previous);
        let (writer_ready_tx, writer_ready_rx) = mpsc::sync_channel(0);
        let (release_writer_tx, release_writer_rx) = mpsc::sync_channel(0);

        let writer_state = Arc::clone(&state);
        let writer = thread::spawn(move || {
            let mut transaction = writer_state
                .begin_transaction()
                .expect("initialized state should start a transaction");
            transaction.candidate_mut().language = "next".to_owned();
            writer_ready_tx
                .send(())
                .expect("test should observe stalled writer");
            release_writer_rx
                .recv()
                .expect("test should release stalled writer");
            transaction.commit();
        });
        writer_ready_rx
            .recv()
            .expect("writer should hold mutation gate");

        let (reader_tx, reader_rx) = mpsc::sync_channel(0);
        let reader_state = Arc::clone(&state);
        let reader = thread::spawn(move || {
            reader_tx
                .send(reader_state.committed_snapshot())
                .expect("test should receive reader snapshot");
        });
        let snapshot = match reader_rx.recv_timeout(Duration::from_millis(250)) {
            Ok(snapshot) => snapshot.expect("initialized reader should return settings"),
            Err(error) => {
                release_writer_tx
                    .send(())
                    .expect("writer should still be waiting");
                writer.join().expect("writer should finish after release");
                reader.join().expect("reader should finish after release");
                panic!("reader waited for settings mutation gate: {error}");
            }
        };
        assert_eq!(snapshot.language, "previous");
        release_writer_tx
            .send(())
            .expect("writer should still be waiting");
        writer.join().expect("writer should finish");
        reader.join().expect("reader should finish");
        assert_eq!(
            state
                .committed_snapshot()
                .expect("writer should publish candidate")
                .language,
            "next"
        );
    }

    #[test]
    fn failed_transaction_never_publishes_candidate() {
        let state = Arc::new(SettingsState::new_uninitialized());
        let previous = AppSettings {
            language: "previous".to_owned(),
            ..AppSettings::default()
        };
        state.publish(previous);
        let (candidate_ready_tx, candidate_ready_rx) = mpsc::sync_channel(0);
        let (release_failure_tx, release_failure_rx) = mpsc::sync_channel(0);

        let writer_state = Arc::clone(&state);
        let writer = thread::spawn(move || {
            let mut transaction = writer_state
                .begin_transaction()
                .expect("initialized state should start a transaction");
            transaction.candidate_mut().language = "uncommitted".to_owned();
            candidate_ready_tx
                .send(())
                .expect("test should observe private candidate");
            release_failure_rx
                .recv()
                .expect("test should release failed writer");
            drop(transaction);
        });
        candidate_ready_rx
            .recv()
            .expect("writer should hold an uncommitted candidate");
        assert_eq!(
            state
                .committed_snapshot()
                .expect("reader should keep seeing committed settings")
                .language,
            "previous"
        );
        release_failure_tx
            .send(())
            .expect("writer should still be waiting");
        writer.join().expect("failed writer should finish");
        assert_eq!(
            state
                .committed_snapshot()
                .expect("failed candidate must not uninitialize state")
                .language,
            "previous"
        );
    }

    #[test]
    fn invalid_recovery_preserves_source_until_restored_snapshot_is_durable() {
        let root = settings_fixture("invalid-recovery");
        let path = root.join("settings.json");
        let original = br#"{"language":"ru","providerEnvKeys":["OPENAI_API_KEY"]"#;
        fs::create_dir_all(&root).expect("fixture directory should be writable");
        fs::write(&path, original).expect("invalid settings fixture should be writable");

        let (defaults, backup) = recover_invalid_settings_with(
            &path,
            "injected parse failure",
            crate::sessions::atomic_write_private_file,
        )
        .expect("recovery backup should be durable");
        assert_eq!(
            fs::read(&path).expect("source should remain readable"),
            original
        );
        assert_eq!(
            fs::read(&backup).expect("backup should remain readable"),
            original
        );

        save_settings_to_path(&path, &defaults).expect("restored defaults should be durable");
        let persisted = fs::read_to_string(&path).expect("restored settings should be readable");
        serde_json::from_str::<AppSettings>(&persisted)
            .expect("restored settings should be valid JSON");
        assert_eq!(
            fs::read(&backup).expect("recovery backup should remain byte-identical"),
            original
        );
        fs::remove_dir_all(root).expect("fixture directory should be removable");
    }

    #[test]
    fn malformed_settings_recover_safe_fields_without_secret_values() {
        let root = settings_fixture("partial-recovery");
        let path = root.join("settings.json");
        fs::create_dir_all(&root).expect("partial recovery directory should be writable");
        let original = br#"{
          "ompExecutable": "omp-custom",
          "sessionRoot": "C:/private/sessions",
          "recentWorkspaces": ["C:/work/project"],
          "favoriteWorkspaces": ["C:/work/favorite"],
          "workspaceNames": {"C:/work/project": "Project"},
          "workspaceGroups": {"C:/work/project": "  Group  ", "C:/bad": "x\ny"},
          "hiddenWorkspaces": ["C:/work/hidden"],
          "sessionTitlePins": {"C:/private/sessions/a.jsonl": "Pinned"},
          "primaryProviderPins": ["C:/private/sessions/a.jsonl"],
          "brokenField": not-json,
          "language": "en",
          "providerEnvKeys": ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"],
          "providerEnv": {"OPENAI_API_KEY": "must-never-be-recovered"}
        "#;
        fs::write(&path, original).expect("partial settings fixture should be writable");

        let (recovered, backup) = recover_invalid_settings_with(
            &path,
            "partial parse failure",
            crate::sessions::atomic_write_private_file,
        )
        .expect("partial recovery should preserve the source");

        assert_eq!(recovered.language, "en");

        assert_eq!(recovered.omp_executable.as_deref(), Some("omp-custom"));
        assert_eq!(
            recovered.session_root.as_deref(),
            Some("C:/private/sessions")
        );
        assert_eq!(recovered.recent_workspaces, ["C:/work/project"]);
        assert_eq!(recovered.favorite_workspaces, ["C:/work/favorite"]);
        assert_eq!(
            recovered.workspace_names.get("C:/work/project"),
            Some(&"Project".to_owned())
        );
        assert_eq!(recovered.workspace_groups.len(), 1);
        assert_eq!(recovered.workspace_groups["C:/work/project"], "Group");
        assert_eq!(recovered.hidden_workspaces, ["C:/work/hidden"]);
        let session_key = crate::sessions::path_key("C:/private/sessions/a.jsonl");
        assert_eq!(
            recovered.session_title_pins.get(&session_key),
            Some(&"Pinned".to_owned())
        );
        assert!(recovered.primary_provider_pins.contains(&session_key));
        assert_eq!(
            recovered.provider_env_keys,
            ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"]
        );
        assert!(recovered.provider_env.is_empty());
        assert_eq!(
            recovered
                .settings_warning
                .as_ref()
                .map(|warning| warning.code.as_str()),
            Some("settings_recovered")
        );
        assert_eq!(
            fs::read(&backup).expect("backup should be readable"),
            original
        );
        fs::remove_dir_all(root).expect("partial recovery fixture should be removable");
    }

    #[test]
    fn failed_recovery_backup_never_replaces_invalid_source() {
        let root = settings_fixture("failed-recovery-backup");
        let path = root.join("settings.json");
        let original = b"{ invalid settings";
        fs::create_dir_all(&root).expect("fixture directory should be writable");
        fs::write(&path, original).expect("invalid settings fixture should be writable");

        let result = recover_invalid_settings_with(&path, "parse failed", |_backup, _contents| {
            Err("injected backup failure".to_owned())
        });
        assert!(result.is_err());
        assert_eq!(
            fs::read(&path).expect("source should remain readable"),
            original
        );
        assert_eq!(
            fs::read_dir(&root)
                .expect("fixture directory should be readable")
                .count(),
            1
        );
        fs::remove_dir_all(root).expect("fixture directory should be removable");
    }

    #[test]
    fn explicit_defaults_preserve_byte_identical_backup() {
        let root = settings_fixture("explicit-defaults");
        let path = root.join("settings.json");
        let original = b"source settings bytes\r\nwith non-json data\0";
        fs::create_dir_all(&root).expect("fixture directory should be writable");
        fs::write(&path, original).expect("source settings fixture should be writable");

        let defaults =
            start_with_defaults_at_with(&path, crate::sessions::atomic_write_private_file)
                .expect("explicit defaults should succeed after backup");
        let backup = PathBuf::from(
            defaults
                .settings_warning
                .as_ref()
                .and_then(|warning| warning.details.as_ref())
                .expect("successful recovery should report its backup"),
        );
        assert_eq!(
            fs::read(&backup).expect("backup should remain readable"),
            original
        );
        let persisted = fs::read_to_string(&path).expect("defaults should be readable");
        let persisted = serde_json::from_str::<AppSettings>(&persisted)
            .expect("defaults should be valid settings JSON");
        assert!(persisted.settings_warning.is_none());
        fs::remove_dir_all(root).expect("fixture directory should be removable");
    }

    #[test]
    fn defaults_error_after_publication_preserves_backup_and_readable_settings() {
        let root = settings_fixture("defaults-post-publication");
        let path = root.join("settings.json");
        let original = b"original invalid settings\r\n\0";
        fs::create_dir_all(&root).expect("fixture directory should be writable");
        fs::write(&path, original).expect("source fixture should be writable");
        let mut writes = 0;

        let error = start_with_defaults_at_with(&path, |destination, contents| {
            writes += 1;
            crate::sessions::atomic_write_private_file(destination, contents)?;
            if destination == path {
                // Model the error outcome after replacement, not a real OS sync failure.
                Err("injected directory sync failure after replacement".to_owned())
            } else {
                Ok(())
            }
        })
        .map(|_| ())
        .expect_err("publication followed by an error must not report success");
        assert_eq!(writes, 2);
        let details: serde_json::Value = serde_json::from_str(
            error
                .strip_prefix("[settings_unavailable] ")
                .expect("failure should retain structured diagnostics"),
        )
        .expect("diagnostics should be valid JSON");
        assert_eq!(details["failureStage"], "defaults_write");
        assert_eq!(details["settingsPath"], path.to_string_lossy().as_ref());
        assert_eq!(
            details["reason"],
            "injected directory sync failure after replacement"
        );
        let backup = PathBuf::from(
            details["backupPath"]
                .as_str()
                .expect("failure should identify the completed backup"),
        );
        assert_ne!(backup, path);
        assert_eq!(backup.parent(), Some(root.as_path()));
        assert_eq!(
            fs::read(&backup).expect("backup should be readable"),
            original
        );

        // Reopen the actual destination; an error does not imply unchanged bytes.
        let persisted = fs::read(&path).expect("published settings should be readable");
        assert_ne!(persisted, original);
        let settings: AppSettings =
            serde_json::from_slice(&persisted).expect("published settings should be valid");
        assert!(settings.settings_warning.is_none());
        assert_eq!(
            persisted,
            super::persisted_settings_bytes(&AppSettings::default())
                .expect("expected defaults should serialize")
        );
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        fs::remove_dir_all(root).expect("fixture directory should be removable");
    }

    #[test]
    fn failed_defaults_write_keeps_source_and_completed_backup() {
        let root = settings_fixture("failed-defaults-write");
        let path = root.join("settings.json");
        let original = b"original settings bytes";
        fs::create_dir_all(&root).expect("fixture directory should be writable");
        fs::write(&path, original).expect("source settings fixture should be writable");
        let mut writes = 0;

        let result = start_with_defaults_at_with(&path, |destination, contents| {
            writes += 1;
            if writes == 1 {
                crate::sessions::atomic_write_private_file(destination, contents)
            } else {
                Err("injected defaults write failure".to_owned())
            }
        });
        assert!(result.is_err());
        assert_eq!(
            fs::read(&path).expect("source should remain readable"),
            original
        );
        let backups = fs::read_dir(&root)
            .expect("fixture directory should be readable")
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|candidate| {
                candidate
                    .file_name()
                    .is_some_and(|name| name.to_string_lossy().starts_with("settings.backup-"))
            })
            .collect::<Vec<_>>();
        assert_eq!(backups.len(), 1);
        assert_eq!(
            fs::read(&backups[0]).expect("completed backup should remain readable"),
            original
        );
        fs::remove_dir_all(root).expect("fixture directory should be removable");
    }
}
