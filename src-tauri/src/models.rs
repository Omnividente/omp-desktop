use crate::diagnostics;
use serde::{Deserialize, Deserializer, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fmt,
};
const MAX_APP_ERROR_DETAILS_CHARS: usize = 8 * 1024;

pub(crate) fn sanitize_error_text(value: &str) -> String {
    // Never redact a partial token: a secret marker may end just past the display limit.
    let (source, clipped) = match value.char_indices().nth(MAX_APP_ERROR_DETAILS_CHARS) {
        Some((limit, next)) => {
            let prefix = &value[..limit];
            let end = if prefix.chars().next_back().is_some_and(char::is_whitespace)
                || next.is_whitespace()
            {
                limit
            } else {
                prefix
                    .char_indices()
                    .rev()
                    .find(|(_, character)| character.is_whitespace())
                    .map_or(0, |(index, character)| index + character.len_utf8())
            };
            (&value[..end], true)
        }
        None => (value, false),
    };
    let redacted = diagnostics::redact_text(source);
    let mut characters = redacted.chars();
    let mut bounded = characters
        .by_ref()
        .take(MAX_APP_ERROR_DETAILS_CHARS)
        .collect::<String>();
    if clipped || characters.next().is_some() {
        bounded.push('…');
    }
    bounded
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettingsFailureWire {
    settings_path: String,
    backup_path: Option<String>,
    failure_stage: String,
    reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: String,
    pub message: String,
    pub details: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settings_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failure_stage: Option<String>,
}

impl AppError {
    pub fn from_internal(default_code: &str, message: &str, error: String) -> Self {
        let (code, parsed_details) = parse_internal_error_code(default_code, &error);
        if code == "settings_unavailable" {
            if let Ok(failure) = serde_json::from_str::<SettingsFailureWire>(&parsed_details) {
                return Self {
                    code,
                    message: message.to_owned(),
                    details: Some(sanitize_error_text(&failure.reason)),
                    settings_path: Some(failure.settings_path),
                    backup_path: failure.backup_path,
                    failure_stage: Some(failure.failure_stage),
                };
            }
            if default_code != "settings_unavailable" {
                return Self {
                    code: default_code.to_owned(),
                    message: message.to_owned(),
                    details: Some(sanitize_error_text(&error)),
                    settings_path: None,
                    backup_path: None,
                    failure_stage: None,
                };
            }
        }
        Self {
            code,
            message: message.to_owned(),
            details: Some(sanitize_error_text(&parsed_details)),
            settings_path: None,
            backup_path: None,
            failure_stage: None,
        }
    }

    pub fn join(operation: &str, error: impl std::fmt::Display) -> Self {
        Self {
            code: "backend_join_failed".to_owned(),
            message: format!("Не удалось дождаться {operation}"),
            details: Some(sanitize_error_text(&error.to_string())),
            settings_path: None,
            backup_path: None,
            failure_stage: None,
        }
    }
}

fn parse_internal_error_code(default_code: &str, error: &str) -> (String, String) {
    let Some(rest) = error.strip_prefix('[') else {
        return (default_code.to_owned(), error.to_owned());
    };
    let Some((code, details)) = rest.split_once("] ") else {
        return (default_code.to_owned(), error.to_owned());
    };
    if !matches!(
        code,
        "settings_unavailable"
            | "session_active_delete"
            | "session_lease_active"
            | "session_lease_stale"
            | "session_lease_failed"
            | "omp_timeout"
            | "omp_output_limit"
            | "omp_spawn_failed"
            | "omp_io_failed"
            | "omp_invalid_json"
            | "omp_command_failed"
            | "terminal_restart_stopped"
            | "reopen_session_unavailable"
            | "workspace_reconnect_destination_presets"
            | "workspace_preset_copy_project_changed"
            | "workspace_preset_copy_stale"
            | "workspace_preset_copy_duplicate"
            | "workspace_preset_copy_full"
            | "project_dialogue_match_stale"
    ) {
        return (default_code.to_owned(), error.to_owned());
    }
    (code.to_owned(), details.to_owned())
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsWarning {
    pub code: String,
    pub message: String,
    pub details: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RailMode {
    #[default]
    Expanded,
    Collapsed,
    AutoHide,
}

/// Desktop chrome preference; independent of terminal and OMP TUI colors.
#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DesktopTheme {
    #[default]
    Dark,
    Light,
    System,
}

fn deserialize_stored_desktop_theme<'de, D>(deserializer: D) -> Result<DesktopTheme, D::Error>
where
    D: Deserializer<'de>,
{
    // Recover this preference alone, without discarding unrelated stored settings.
    // SettingsUpdate deliberately uses the strict enum deserializer instead.
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceLaunchPreset {
    pub name: String,
    pub model: crate::terminal::StartupModelSelection,
}

pub const MAX_WORKSPACE_LAUNCH_PRESETS: usize = 8;

impl WorkspaceLaunchPreset {
    pub(crate) fn normalize(&mut self) -> Result<(), String> {
        self.name = self.name.trim().to_owned();
        if self.name.is_empty()
            || self.name.chars().count() > 48
            || self.name.chars().any(char::is_control)
        {
            return Err("Введите название пресета длиной от 1 до 48 символов".to_owned());
        }
        self.model.validate()
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq, Default)]
#[serde(transparent)]
pub struct WorkspaceLaunchPresetList(pub Vec<WorkspaceLaunchPreset>);

impl<'de> Deserialize<'de> for WorkspaceLaunchPresetList {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Stored {
            List(Vec<WorkspaceLaunchPreset>),
            Single(WorkspaceLaunchPreset),
        }

        Ok(Self(match Stored::deserialize(deserializer)? {
            Stored::List(items) => items,
            Stored::Single(item) => vec![item],
        }))
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceLaunchPresetUpdate {
    pub workspace_path: String,
    pub workspace_key: String,
    pub previous: Option<WorkspaceLaunchPreset>,
    pub preset: Option<WorkspaceLaunchPreset>,
}

pub(crate) fn sanitize_workspace_groups(
    values: BTreeMap<String, String>,
) -> BTreeMap<String, String> {
    values
        .into_iter()
        .filter_map(
            |(key, group)| match crate::normalize_workspace_group(Some(&group)) {
                Ok(Some(group)) if !key.trim().is_empty() => Some((key, group)),
                _ => None,
            },
        )
        .take(crate::MAX_WORKSPACE_GROUP_ASSIGNMENTS)
        .collect()
}

fn deserialize_stored_workspace_groups<'de, D>(
    deserializer: D,
) -> Result<BTreeMap<String, String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = serde_json::Value::deserialize(deserializer)?;
    let Some(entries) = value.as_object() else {
        return Ok(BTreeMap::new());
    };
    Ok(sanitize_workspace_groups(
        entries
            .iter()
            .filter_map(|(key, value)| Some((key.clone(), value.as_str()?.to_owned())))
            .collect(),
    ))
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceLaunchPresetCopy {
    pub source_path: String,
    pub source_key: String,
    pub destination_path: String,
    pub destination_key: String,
    pub preset: WorkspaceLaunchPreset,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default)]
    pub omp_executable: Option<String>,
    #[serde(default)]
    pub session_root: Option<String>,
    #[serde(default)]
    pub recent_workspaces: Vec<String>,
    #[serde(default)]
    pub favorite_workspaces: Vec<String>,
    #[serde(default)]
    pub last_workspace: Option<String>,
    #[serde(default)]
    pub workspace_names: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub workspace_launch_presets: BTreeMap<String, WorkspaceLaunchPresetList>,
    #[serde(default, deserialize_with = "deserialize_stored_workspace_groups")]
    pub workspace_groups: BTreeMap<String, String>,
    #[serde(default)]
    pub hidden_workspaces: Vec<String>,
    #[serde(default)]
    pub session_title_pins: BTreeMap<String, String>,
    #[serde(
        default,
        skip_serializing_if = "crate::tab_title_pins::TabTitlePins::is_empty"
    )]
    pub session_tab_title_pins: crate::tab_title_pins::TabTitlePins,
    #[serde(default)]
    pub primary_provider_pins: BTreeSet<String>,
    #[serde(default)]
    pub proxy_providers: BTreeSet<String>,
    #[serde(default)]
    pub rail_mode: RailMode,
    #[serde(default, deserialize_with = "deserialize_stored_desktop_theme")]
    pub desktop_theme: DesktopTheme,
    #[serde(default)]
    pub desktop_update_prereleases: bool,
    #[serde(default)]
    pub completed_answers_expand_fill: bool,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default = "default_app_font_family")]
    pub app_font_family: String,
    #[serde(default = "default_app_font_size")]
    pub app_font_size: u16,
    #[serde(default = "default_terminal_font_family")]
    pub terminal_font_family: String,
    #[serde(default = "default_terminal_font_size")]
    pub terminal_font_size: u16,
    /// Secret values exist only in backend memory and are never serialized to disk or IPC.
    #[serde(default, skip_serializing)]
    pub provider_env: HashMap<String, String>,
    #[serde(default)]
    pub provider_env_keys: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secret_storage_warning: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings_warning: Option<SettingsWarning>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            omp_executable: None,
            session_root: None,
            recent_workspaces: Vec::new(),
            favorite_workspaces: Vec::new(),
            last_workspace: None,
            workspace_names: BTreeMap::new(),
            workspace_launch_presets: BTreeMap::new(),
            workspace_groups: BTreeMap::new(),
            hidden_workspaces: Vec::new(),
            session_title_pins: BTreeMap::new(),
            session_tab_title_pins: Default::default(),
            primary_provider_pins: BTreeSet::new(),
            proxy_providers: BTreeSet::new(),
            rail_mode: RailMode::default(),
            desktop_theme: DesktopTheme::default(),
            desktop_update_prereleases: false,
            completed_answers_expand_fill: false,
            language: default_language(),
            app_font_family: default_app_font_family(),
            app_font_size: default_app_font_size(),
            provider_env: HashMap::new(),
            provider_env_keys: Vec::new(),
            terminal_font_family: default_terminal_font_family(),
            terminal_font_size: default_terminal_font_size(),
            secret_storage_warning: None,
            settings_warning: None,
        }
    }
}

impl fmt::Debug for AppSettings {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("AppSettings")
            .field("omp_executable", &self.omp_executable)
            .field("session_root", &self.session_root)
            .field("recent_workspaces", &self.recent_workspaces)
            .field("last_workspace", &self.last_workspace)
            .field("workspace_name_count", &self.workspace_names.len())
            .field(
                "workspace_launch_preset_count",
                &self.workspace_launch_presets.len(),
            )
            .field("workspace_group_count", &self.workspace_groups.len())
            .field("favorite_workspace_count", &self.favorite_workspaces.len())
            .field("hidden_workspace_count", &self.hidden_workspaces.len())
            .field("session_title_pin_count", &self.session_title_pins.len())
            .field(
                "primary_provider_pin_count",
                &self.primary_provider_pins.len(),
            )
            .field("proxy_provider_count", &self.proxy_providers.len())
            .field("rail_mode", &self.rail_mode)
            .field("desktop_theme", &self.desktop_theme)
            .field(
                "desktop_update_prereleases",
                &self.desktop_update_prereleases,
            )
            .field(
                "completed_answers_expand_fill",
                &self.completed_answers_expand_fill,
            )
            .field("language", &self.language)
            .field("app_font_family", &self.app_font_family)
            .field("app_font_size", &self.app_font_size)
            .field("provider_env_keys", &self.provider_env_keys)
            .field("terminal_font_family", &self.terminal_font_family)
            .field("terminal_font_size", &self.terminal_font_size)
            .field("provider_env_value_count", &self.provider_env.len())
            .field("secret_storage_warning", &self.secret_storage_warning)
            .field("settings_warning", &self.settings_warning)
            .finish()
    }
}

fn default_language() -> String {
    "ru".to_owned()
}

pub const DEFAULT_APP_FONT_FAMILY: &str =
    "Inter, \"Segoe UI Variable\", \"Segoe UI\", system-ui, -apple-system, sans-serif";
pub const DEFAULT_APP_FONT_SIZE: u16 = 16;

pub const DEFAULT_TERMINAL_FONT_FAMILY: &str =
    "\"Cascadia Code\", \"Cascadia Mono\", \"JetBrains Mono\", \"Fira Code\", Consolas, monospace";
pub const DEFAULT_TERMINAL_FONT_SIZE: u16 = 14;

fn default_app_font_family() -> String {
    DEFAULT_APP_FONT_FAMILY.to_owned()
}

fn default_app_font_size() -> u16 {
    DEFAULT_APP_FONT_SIZE
}

fn default_terminal_font_family() -> String {
    DEFAULT_TERMINAL_FONT_FAMILY.to_owned()
}

fn default_terminal_font_size() -> u16 {
    DEFAULT_TERMINAL_FONT_SIZE
}

#[derive(Clone, Default, PartialEq, Eq)]
pub enum SettingsPatch<T> {
    #[default]
    Missing,
    Set(Option<T>),
}

impl<'de, T> Deserialize<'de> for SettingsPatch<T>
where
    T: Deserialize<'de>,
{
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        Option::<T>::deserialize(deserializer).map(Self::Set)
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsUpdate {
    #[serde(default)]
    pub omp_executable: SettingsPatch<String>,
    #[serde(default)]
    pub session_root: SettingsPatch<String>,
    #[serde(default)]
    pub language: SettingsPatch<String>,
    #[serde(default)]
    pub app_font_family: SettingsPatch<String>,
    #[serde(default)]
    pub app_font_size: SettingsPatch<u16>,
    #[serde(default)]
    pub terminal_font_family: SettingsPatch<String>,
    #[serde(default)]
    pub terminal_font_size: SettingsPatch<u16>,
    #[serde(default)]
    pub rail_mode: SettingsPatch<RailMode>,
    #[serde(default)]
    pub workspace_launch_preset: SettingsPatch<WorkspaceLaunchPresetUpdate>,
    /// Missing and null leave the preference unchanged, like rail_mode.
    #[serde(default)]
    pub desktop_theme: SettingsPatch<DesktopTheme>,
    /// Missing and null leave the committed update channel unchanged.
    #[serde(default)]
    pub desktop_update_prereleases: SettingsPatch<bool>,
    #[serde(default)]
    pub completed_answers_expand_fill: SettingsPatch<bool>,
    #[serde(default)]
    pub provider_env: SettingsPatch<HashMap<String, String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OmpProbeSource {
    Configured,
    Environment,
    #[cfg(any(windows, test))]
    LocalInstall,
    #[cfg(any(not(windows), test))]
    UserLocalBin,
    #[cfg(any(not(windows), test))]
    UserNpmBin,
    #[cfg(any(not(windows), test))]
    SystemLocalBin,
    SearchPath,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OmpProbeFailureReason {
    PathUnavailable,
    LaunchFailed,
    Timeout,
    OutputLimit,
    IoFailed,
    UnsuccessfulExit,
    EmptyVersion,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmpProbeFailure {
    pub source: OmpProbeSource,
    pub reason: OmpProbeFailureReason,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub platform: String,
    pub arch: String,
    pub omp_available: bool,
    pub omp_executable: String,
    pub omp_version: Option<String>,
    pub omp_probe_failures: Vec<OmpProbeFailure>,
    pub session_root: String,
    pub language: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ResourceSeverity {
    Ok,
    Warning,
    Critical,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceMemorySnapshot {
    pub available_bytes: u64,
    pub total_bytes: u64,
    pub used_swap_bytes: u64,
    pub total_swap_bytes: u64,
    pub available_severity: ResourceSeverity,
    pub swap_severity: ResourceSeverity,
    pub severity: ResourceSeverity,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceVolumeSnapshot {
    pub mount_path: String,
    pub available_bytes: u64,
    pub total_bytes: u64,
    pub purposes: Vec<String>,
    pub severity: ResourceSeverity,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceUnavailableVolume {
    pub path: String,
    pub purpose: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceProcessSnapshot {
    pub terminal_id: Option<String>,
    pub process_id: u32,
    pub resident_bytes: u64,
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceHealthSnapshot {
    pub sampled_at: u64,
    pub severity: ResourceSeverity,
    pub memory: ResourceMemorySnapshot,
    pub volumes: Vec<ResourceVolumeSnapshot>,
    pub unavailable_volumes: Vec<ResourceUnavailableVolume>,
    pub processes: Vec<ResourceProcessSnapshot>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    pub title: String,
    pub pinned_title: Option<String>,
    pub cwd: String,
    pub project_key: String,
    pub file_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_size_bytes: Option<u64>,
    pub parent_session_path: Option<String>,
    pub created_at: String,
    pub updated_at: u64,
    pub model: Option<String>,
    pub thinking_level: Option<String>,
    pub configured_thinking_level: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub thinking_reset: bool,
    #[serde(skip)]
    pub runtime_snapshot_end: Option<u64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub selection_truncated: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub historical_retry_effort: bool,
    pub source: String,
    pub has_messages: bool,
    pub primary_provider_pinned: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub saved_schedule: Option<SavedScheduleSummary>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTranscriptIdentity {
    pub id: String,
    pub cwd: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSummary {
    pub key: String,
    pub path: String,
    pub name: String,
    pub session_count: usize,
    pub last_active: u64,
    pub pinned: bool,
    pub favorite: bool,
    pub favorite_unavailable: bool,
    pub directory_missing: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionScanWarning {
    pub path: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupWorkspaceWarning {
    pub requested_path: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapPayload {
    pub settings: AppSettings,
    pub runtime: RuntimeInfo,
    pub workspaces: Vec<WorkspaceSummary>,
    pub sessions: Vec<SessionSummary>,
    pub session_warnings: Vec<SessionScanWarning>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub startup_workspace_warning: Option<StartupWorkspaceWarning>,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ImportMode {
    Skip,
    Update,
    Copy,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSessionRequest {
    pub path: String,
    pub target_cwd: String,
    pub mode: ImportMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ImportItemStatus {
    Imported,
    Updated,
    Copied,
    Skipped,
    Failed,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommittedSessionCopy {
    pub id: String,
    pub cwd: String,
    pub created_at: String,
    pub source_id: String,
    pub source_cwd: String,
    pub write_nonce: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportItemResult {
    pub source_path: String,
    pub destination_path: Option<String>,
    pub status: ImportItemStatus,
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub committed_copy: Option<CommittedSessionCopy>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportBatchPayload {
    pub bootstrap: Option<BootstrapPayload>,
    pub items: Vec<ImportItemResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refresh_error: Option<ImportRefreshError>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportRefreshError {
    pub code: String,
    pub message: String,
    pub details: Option<String>,
}

impl ImportBatchPayload {
    // Import results describe completed per-file operations. A later view refresh
    // must not turn those known outcomes into an ambiguous command rejection.
    pub(crate) fn from_refresh(
        items: Vec<ImportItemResult>,
        refresh: Result<BootstrapPayload, String>,
    ) -> Self {
        match refresh {
            Ok(bootstrap) => Self {
                bootstrap: Some(bootstrap),
                items,
                refresh_error: None,
            },
            Err(error) => Self {
                bootstrap: None,
                items,
                refresh_error: Some(ImportRefreshError {
                    code: "session_import_refresh_failed".to_owned(),
                    message: "Результаты импорта получены, но не удалось обновить список сессий"
                        .to_owned(),
                    details: Some(sanitize_error_text(&error)),
                }),
            },
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmpModelInfo {
    pub provider: String,
    pub id: String,
    pub selector: String,
    pub name: String,
    pub kind: String,
    // Keep the legacy kind default on the wire, but do not grant new chat
    // authority when the runtime omitted or malformed the catalog kind.
    #[serde(skip)]
    pub(crate) kind_reported: bool,
    pub available: bool,
    pub status: String,
    pub detail: Option<String>,
    pub thinking: Vec<String>,
    pub context_window: Option<u64>,
    pub max_tokens: Option<u64>,
    pub reasoning: Option<bool>,
    pub input: Option<Vec<String>>,
    pub cost: Option<serde_json::Value>,
    pub pricing_status: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmpRoleInfo {
    pub role: String,
    pub selector: String,
    pub model: Option<OmpModelInfo>,
    pub available: bool,
    pub status: String,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmpAgentInfo {
    pub name: String,
    pub description: String,
    pub source: String,
    pub enabled: bool,
    pub model_override: Option<Vec<String>>,
    pub default_model_selectors: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub definition: Option<OmpAgentDefinition>,
}

/// Read-only declarations observed by Desktop, never effective session authority.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmpAgentDefinition {
    pub source_file: String,
    pub source_file_truncated: bool,
    pub observed_at: u64,
    pub context_cwd: Option<String>,
    pub fields: BTreeMap<String, OmpAgentDefinitionField>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OmpAgentDefinitionField {
    pub state: String,
    pub text: Option<String>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OmpAgentChange {
    pub enabled: Option<bool>,
    pub expected_enabled: Option<bool>,
    #[serde(default)]
    pub model_override: SettingsPatch<Vec<String>>,
    #[serde(default)]
    pub expected_model_override: SettingsPatch<Vec<String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmpCredentialInfo {
    pub provider: String,
    pub key_name: Option<String>,
    pub source: String,
    pub status: String,
    pub available: bool,
    pub model_count: usize,
    pub custom: bool,
    pub base_url: Option<String>,
    pub api: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmpConfigWarning {
    pub source: String,
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmpAccountLimitInfo {
    pub id: String,
    pub label: String,
    pub status: String,
    pub used_percent: Option<f64>,
    pub window_label: Option<String>,
    pub resets_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmpAccountRouteInfo {
    pub id: String,
    pub label: String,
    pub status: String,
    pub routing_eligible: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmpAccountCreditsInfo {
    pub balance: Option<String>,
    pub unit: String,
    pub funding: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_credits: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unlimited: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub overage_limit_reached: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spend_cap_reached: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub included_usage_allowed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub age_unverified: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmpAccountUsageInfo {
    pub id: String,
    pub provider: String,
    pub credential_type: String,
    pub label: String,
    pub status: String,
    pub configured: bool,
    pub reporting: bool,
    pub status_reason: Option<String>,
    pub routing_eligible: bool,
    pub routing_evidence: String,
    pub routes: Vec<OmpAccountRouteInfo>,
    pub limits: Vec<OmpAccountLimitInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credits: Option<OmpAccountCreditsInfo>,
    pub fetched_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmpOperationalSetting {
    pub key: String,
    pub category: String,
    pub r#type: String,
    pub description: String,
    pub value: serde_json::Value,
    pub choices: Vec<String>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OmpOperationalChange {
    pub expected_value: serde_json::Value,
    pub value: serde_json::Value,
    pub reset: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmpResumeProfileScope {
    pub profiles_root: String,
    pub catalog_profile: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmpConfigSnapshot {
    pub resume_profile_scope: Option<OmpResumeProfileScope>,
    pub roles: Vec<OmpRoleInfo>,
    pub agents: Vec<OmpAgentInfo>,
    pub agent_settings_supported: bool,
    pub models: Vec<OmpModelInfo>,
    pub model_catalog_refreshed: bool,
    pub accounts: Vec<OmpAccountUsageInfo>,
    pub usage_observed_at: Option<u64>,
    pub advisor_enabled: bool,
    pub auto_resume: bool,
    pub default_thinking_level: Option<String>,
    pub model_fallback_enabled: bool,
    pub fallback_chains: BTreeMap<String, Vec<String>>,
    pub proxy_providers: Vec<String>,
    pub disabled_providers: Vec<String>,
    #[serde(skip_serializing)]
    pub disabled_provider_entries: Vec<serde_json::Value>,
    pub provider_env_keys: Vec<String>,
    pub credentials: Vec<OmpCredentialInfo>,
    pub warnings: Vec<OmpConfigWarning>,
    pub operational_settings: Vec<OmpOperationalSetting>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OmpCustomProviderRequest {
    pub provider: String,
    pub base_url: String,
    pub api: String,
    pub api_key: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OmpConfigSaveRequest {
    pub roles: HashMap<String, String>,
    pub advisor_enabled: Option<bool>,
    pub auto_resume: Option<bool>,
    pub default_thinking_level: Option<String>,
    pub model_fallback_enabled: Option<bool>,
    pub fallback_chains: Option<HashMap<String, Vec<String>>>,
    pub proxy_providers: Option<Vec<String>>,
    pub disabled_providers: Option<Vec<String>>,
    #[serde(default)]
    pub custom_provider_upserts: Vec<OmpCustomProviderRequest>,
    #[serde(default)]
    pub removed_custom_providers: Vec<String>,
    pub provider_env: Option<HashMap<String, String>>,
    #[serde(default)]
    pub operational_changes: BTreeMap<String, OmpOperationalChange>,
    #[serde(default)]
    pub agent_changes: BTreeMap<String, OmpAgentChange>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsSaveRequest {
    pub update: SettingsUpdate,
    pub omp_config: Option<OmpConfigSaveRequest>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsSavePayload {
    pub bootstrap: BootstrapPayload,
    pub omp_config: Option<OmpConfigSnapshot>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmpUpdateInfo {
    pub has_update: bool,
    pub confirmed_current: bool,
    pub current_version: Option<String>,
    pub latest_version: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexSessionSummary {
    pub id: String,
    pub title: String,
    pub cwd: String,
    pub file_path: String,
    pub created_at: String,
    pub updated_at: u64,
    pub model: Option<String>,
    pub preview: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TranscriptEntryCategory {
    Dialogue,
    Service,
    Compaction,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TranscriptCompactionMethod {
    Remote,
    Snapcompact,
    Handoff,
    Shake,
    Soft,
    Spotlight,
    Smolscan,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum TranscriptIdleTrigger {
    ColdResume,
    IdleTimer,
    ModelSwitch,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptIdleCompaction {
    pub trigger: TranscriptIdleTrigger,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_from: Option<TranscriptCompactionMethod>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SavedAnswerOutcome {
    Interrupted,
    Error,
    Limit,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptAnswerTiming {
    pub request_ms: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_token_ms: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RecordedModelFallback {
    RequestError,
    AgentLoop,
    UsagePreflight,
    MissingCredential,
    Unspecified,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RecordedModelEvent {
    Model {
        role: Option<String>,
        fallback: Option<RecordedModelFallback>,
    },
    Thinking {
        effective: Option<String>,
        configured: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptEntry {
    pub id: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bookmarkable: bool,
    pub timestamp: String,
    pub role: String,
    pub text: String,
    pub dialogue_text: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub has_audio: bool,
    pub category: TranscriptEntryCategory,
    pub kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answer_outcome: Option<SavedAnswerOutcome>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_tokens_before: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_tokens_after: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub compaction_method: Option<TranscriptCompactionMethod>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub idle_compaction: Option<TranscriptIdleCompaction>,
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recorded_model_event: Option<RecordedModelEvent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answer_timing: Option<TranscriptAnswerTiming>,
}

/// Numeric metadata only; an unsent scheduled prompt is not transcript content.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedScheduleSummary {
    pub count: usize,
    pub earliest_due_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptOmpLabel {
    pub entry_id: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptOmpLabels {
    pub items: Vec<TranscriptOmpLabel>,
    pub limited: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RecordedSessionExitKind {
    Signal,
    Fatal,
    ProcessExit,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedSessionExit {
    pub kind: RecordedSessionExitKind,
    pub recorded_at: String,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ScopedTranscriptView {
    SavedBranch,
    Ordinary,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedBranchIdentity {
    pub file_path: String,
    pub id: String,
    pub cwd: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTranscript {
    pub session: SessionSummary,
    pub entries: Vec<TranscriptEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub omp_labels: Option<TranscriptOmpLabels>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub source_identity_verified: bool,
    pub updated_at: u64,
    pub truncated: bool,
    pub malformed_records: usize,
    pub incomplete_last_record: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recorded_exit: Option<RecordedSessionExit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub saved_schedule: Option<SavedScheduleSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matched_entry_index: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptPageRequest {
    pub path: String,
    pub expected_identity: SessionTranscriptIdentity,
    pub overview_updated_at: u64,
    pub continuation: Option<TranscriptPageCursor>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptPageCursor {
    pub index: u64,
    pub snapshot: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectDialogueCandidate {
    pub path: String,
    pub session_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectDialogueReadScope {
    pub workspace_path: String,
    pub session_id: String,
    pub cwd: String,
    pub created_at: String,
}

// Relative to the file, not the bounded read window. String avoids JSON's
// numeric precision loss on large byte offsets. Never interpreted as a path.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectDialogueAnchor {
    pub byte_offset: String,
    pub row_sha256: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptPage {
    pub index: u64,
    pub total: u64,
    pub snapshot: String,
    pub dialogue: Vec<TranscriptPageMessage>,
    pub skipped_long_record: bool,
    pub unreadable_records: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TranscriptPageRole {
    User,
    Assistant,
}

#[derive(Debug, Serialize)]
pub struct TranscriptPageMessage {
    pub role: TranscriptPageRole,
    pub text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDialogueHit {
    pub path: String,
    pub role: String,
    pub excerpt: String,
    pub anchor: ProjectDialogueAnchor,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDialogueSearch {
    pub hits: Vec<ProjectDialogueHit>,
    pub scanned_sessions: usize,
    pub partial_sessions: usize,
    pub skipped_sessions: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAnswerPreview {
    pub body: String,
    pub timestamp: Option<String>,
    pub author_model: Option<SavedAnswerModel>,
    pub recorded_tokens: Option<SavedAnswerTokens>,
    pub recorded_timing: Option<TranscriptAnswerTiming>,
    pub partial: bool,
    pub cropped: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAnswerPreviewBatch {
    pub answers: Vec<SavedAnswerPreview>,
    pub partial: bool,
    pub older_omitted: bool,
}

// The original command's default wire is unchanged. Only the explicit recent
// answers request returns a batch of captured previews.
#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum SavedAnswerPreviewResponse {
    Latest(SavedAnswerPreview),
    Recent(SavedAnswerPreviewBatch),
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAnswerModel {
    pub id: String,
    pub provider: Option<String>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAnswerTokens {
    pub input: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub output: u64,
}

#[cfg(test)]
mod tests {
    use super::{
        AppError, AppSettings, DesktopTheme, RailMode, SettingsPatch, SettingsUpdate,
        DEFAULT_APP_FONT_FAMILY, MAX_APP_ERROR_DETAILS_CHARS,
    };

    #[test]
    fn startup_workspace_warning_has_explicit_camel_case_wire_fields() {
        let warning = super::StartupWorkspaceWarning {
            requested_path: "/fixture/missing-project".to_owned(),
            message: "Unavailable".to_owned(),
        };
        assert_eq!(
            serde_json::to_value(warning).unwrap(),
            serde_json::json!({
                "requestedPath": "/fixture/missing-project",
                "message": "Unavailable",
            })
        );
    }

    #[test]
    fn startup_workspace_warning_is_absent_from_ordinary_bootstrap_payloads() {
        let mut bootstrap = super::BootstrapPayload {
            settings: AppSettings::default(),
            runtime: super::RuntimeInfo {
                platform: "linux".to_owned(),
                arch: "x86_64".to_owned(),
                omp_available: false,
                omp_executable: "omp".to_owned(),
                omp_version: None,
                omp_probe_failures: Vec::new(),
                session_root: "/fixture/sessions".to_owned(),
                language: "en".to_owned(),
            },
            workspaces: Vec::new(),
            sessions: Vec::new(),
            session_warnings: Vec::new(),
            startup_workspace_warning: None,
        };
        assert!(serde_json::to_value(&bootstrap)
            .unwrap()
            .get("startupWorkspaceWarning")
            .is_none());
        bootstrap.startup_workspace_warning = Some(super::StartupWorkspaceWarning {
            requested_path: "/fixture/missing-project".to_owned(),
            message: "Unavailable".to_owned(),
        });
        let value = serde_json::to_value(&bootstrap).unwrap();
        assert_eq!(
            value["startupWorkspaceWarning"]["requestedPath"],
            "/fixture/missing-project"
        );
        assert!(value["settings"].get("startupWorkspaceWarning").is_none());
    }

    #[test]
    fn app_settings_never_serialize_provider_secret_values() {
        let mut settings = AppSettings::default();
        settings.provider_env.insert(
            "OPENAI_API_KEY".to_owned(),
            "secret-value-that-must-not-leave-rust".to_owned(),
        );
        settings.provider_env_keys = vec!["OPENAI_API_KEY".to_owned()];

        let serialized = serde_json::to_string(&settings).expect("settings should serialize");
        let debug = format!("{settings:?}");
        assert!(!serialized.contains("secret-value-that-must-not-leave-rust"));
        assert!(!serialized.contains("providerEnv\""));
        assert!(serialized.contains("providerEnvKeys"));
        assert!(!debug.contains("secret-value-that-must-not-leave-rust"));
    }

    #[test]
    fn legacy_provider_env_is_read_but_removed_on_reserialize() {
        let settings: AppSettings = serde_json::from_value(serde_json::json!({
            "providerEnv": {"A6API_KEY": "legacy-secret"}
        }))
        .expect("legacy settings should deserialize");
        assert_eq!(
            settings.provider_env.get("A6API_KEY").map(String::as_str),
            Some("legacy-secret")
        );
        assert_eq!(settings.app_font_family, DEFAULT_APP_FONT_FAMILY);
        assert_eq!(settings.rail_mode, RailMode::Expanded);

        let serialized = serde_json::to_string(&settings).expect("settings should serialize");
        assert!(!serialized.contains("legacy-secret"));
        assert!(!serialized.contains("providerEnv\""));
    }

    #[test]
    fn session_title_pins_survive_settings_round_trip() {
        let mut settings = AppSettings::default();
        settings.session_title_pins.insert(
            "c:/sessions/session.jsonl".to_owned(),
            "Fixed project name".to_owned(),
        );

        let serialized = serde_json::to_string(&settings).expect("settings should serialize");
        let restored: AppSettings =
            serde_json::from_str(&serialized).expect("settings should deserialize");

        assert_eq!(restored.session_title_pins, settings.session_title_pins);
    }
    #[test]
    fn primary_provider_pins_survive_settings_round_trip() {
        let mut settings = AppSettings::default();
        settings
            .primary_provider_pins
            .insert("c:/sessions/session.jsonl".to_owned());

        let serialized = serde_json::to_string(&settings).expect("settings should serialize");
        let restored: AppSettings =
            serde_json::from_str(&serialized).expect("settings should deserialize");

        assert_eq!(
            restored.primary_provider_pins,
            settings.primary_provider_pins
        );
    }

    #[test]
    fn proxy_providers_survive_settings_round_trip() {
        let mut settings = AppSettings::default();
        settings.proxy_providers.insert("codex-lb".to_owned());

        let serialized = serde_json::to_string(&settings).expect("settings should serialize");
        let restored: AppSettings =
            serde_json::from_str(&serialized).expect("settings should deserialize");

        assert_eq!(restored.proxy_providers, settings.proxy_providers);
    }

    #[test]
    fn rail_mode_survives_settings_round_trip() {
        let settings = AppSettings {
            rail_mode: RailMode::AutoHide,
            ..AppSettings::default()
        };

        let serialized = serde_json::to_string(&settings).expect("settings should serialize");
        let restored: AppSettings =
            serde_json::from_str(&serialized).expect("settings should deserialize");

        assert_eq!(restored.rail_mode, RailMode::AutoHide);
    }

    #[test]
    fn desktop_theme_legacy_and_invalid_storage_preserve_other_settings() {
        let legacy: AppSettings =
            serde_json::from_str(r#"{"language":"en","appFontSize":24}"#).unwrap();
        assert_eq!(legacy.desktop_theme, DesktopTheme::Dark);
        for invalid in [
            serde_json::json!("sepia"),
            serde_json::json!(null),
            serde_json::json!(7),
            serde_json::json!(true),
            serde_json::json!([]),
            serde_json::json!({}),
        ] {
            let settings: AppSettings = serde_json::from_value(serde_json::json!({
                "desktopTheme": invalid, "language": "en", "appFontSize": 24,
                "lastWorkspace": "/synthetic/work", "workspaceNames": {"synthetic": "Kept"}
            }))
            .unwrap();
            assert_eq!(settings.desktop_theme, DesktopTheme::Dark);
            assert_eq!(settings.language, "en");
            assert_eq!(settings.app_font_size, 24);
            assert_eq!(settings.last_workspace.as_deref(), Some("/synthetic/work"));
            assert_eq!(
                settings
                    .workspace_names
                    .get("synthetic")
                    .map(String::as_str),
                Some("Kept")
            );
        }
    }

    #[test]
    fn desktop_theme_round_trip_and_strict_patch_validation() {
        for (wire, theme) in [
            ("dark", DesktopTheme::Dark),
            ("light", DesktopTheme::Light),
            ("system", DesktopTheme::System),
        ] {
            let settings: AppSettings =
                serde_json::from_value(serde_json::json!({"desktopTheme": wire})).unwrap();
            assert_eq!(settings.desktop_theme, theme);
            assert_eq!(
                serde_json::to_value(&settings).unwrap()["desktopTheme"],
                wire
            );
            let patch: SettingsUpdate =
                serde_json::from_value(serde_json::json!({"desktopTheme": wire})).unwrap();
            assert!(
                matches!(patch.desktop_theme, SettingsPatch::Set(Some(value)) if value == theme)
            );
        }
        for invalid in [
            serde_json::json!("sepia"),
            serde_json::json!("Dark"),
            serde_json::json!(7),
            serde_json::json!(true),
            serde_json::json!([]),
            serde_json::json!({}),
        ] {
            assert!(serde_json::from_value::<SettingsUpdate>(
                serde_json::json!({"desktopTheme": invalid})
            )
            .is_err());
        }
        let absent: SettingsUpdate = serde_json::from_str("{}").unwrap();
        assert!(matches!(absent.desktop_theme, SettingsPatch::Missing));
        let null: SettingsUpdate = serde_json::from_str(r#"{"desktopTheme":null}"#).unwrap();
        assert!(matches!(null.desktop_theme, SettingsPatch::Set(None)));
    }

    #[test]
    fn desktop_update_channel_is_boolean_and_null_patch_is_unchanged() {
        let mut settings: AppSettings = serde_json::from_str("{}").unwrap();
        assert!(!settings.desktop_update_prereleases);
        for input in [
            serde_json::json!({}),
            serde_json::json!({"desktopUpdatePrereleases": null}),
        ] {
            settings.desktop_update_prereleases = true;
            let update: SettingsUpdate = serde_json::from_value(input).unwrap();
            crate::apply_settings_update(&mut settings, &update);
            assert!(settings.desktop_update_prereleases);
        }
        for expected in [false, true, false] {
            let update: SettingsUpdate =
                serde_json::from_value(serde_json::json!({"desktopUpdatePrereleases": expected}))
                    .unwrap();
            crate::apply_settings_update(&mut settings, &update);
            settings = serde_json::from_value(serde_json::to_value(&settings).unwrap()).unwrap();
            assert_eq!(settings.desktop_update_prereleases, expected);
        }
        for invalid in [
            serde_json::json!("true"),
            serde_json::json!(1),
            serde_json::json!([]),
        ] {
            assert!(serde_json::from_value::<SettingsUpdate>(
                serde_json::json!({"desktopUpdatePrereleases": invalid})
            )
            .is_err());
        }
    }

    #[test]
    fn settings_update_distinguishes_missing_and_null_fields() {
        let missing: SettingsUpdate = serde_json::from_value(serde_json::json!({})).unwrap();
        assert!(matches!(missing.omp_executable, SettingsPatch::Missing));
        assert!(matches!(missing.session_root, SettingsPatch::Missing));
        assert!(matches!(missing.app_font_family, SettingsPatch::Missing));
        assert!(matches!(missing.rail_mode, SettingsPatch::Missing));

        let patch: SettingsUpdate = serde_json::from_value(serde_json::json!({
            "ompExecutable": null,
            "sessionRoot": "D:/sessions",
            "language": "en",
            "appFontFamily": "\"Segoe UI Variable\", sans-serif",
            "railMode": "collapsed"
        }))
        .unwrap();
        assert!(matches!(patch.omp_executable, SettingsPatch::Set(None)));
        assert!(
            matches!(patch.session_root, SettingsPatch::Set(Some(value)) if value == "D:/sessions")
        );
        assert!(matches!(patch.language, SettingsPatch::Set(Some(value)) if value == "en"));
        assert!(
            matches!(patch.app_font_family, SettingsPatch::Set(Some(value)) if value == "\"Segoe UI Variable\", sans-serif")
        );
        assert!(matches!(
            patch.rail_mode,
            SettingsPatch::Set(Some(RailMode::Collapsed))
        ));
    }

    #[test]
    fn settings_unavailable_error_serializes_recovery_metadata_only() {
        let error = AppError::from_internal(
            "bootstrap_failed",
            "Не удалось загрузить данные OMP",
            concat!(
                "[settings_unavailable] ",
                r#"{"settingsPath":"C:\\Users\\Test\\settings.json","backupPath":"C:\\Users\\Test\\settings.backup.json","failureStage":"defaults_write","reason":"permission denied"}"#
            )
            .to_owned(),
        );
        let serialized = serde_json::to_value(error).expect("AppError should serialize");

        assert_eq!(serialized["code"], "settings_unavailable");
        assert_eq!(serialized["failureStage"], "defaults_write");
        assert_eq!(serialized["details"], "permission denied");
        assert_eq!(serialized["settingsPath"], r#"C:\Users\Test\settings.json"#);
        assert_eq!(
            serialized["backupPath"],
            r#"C:\Users\Test\settings.backup.json"#
        );
        assert!(serialized.get("reason").is_none());
    }

    #[test]
    fn malformed_settings_metadata_does_not_spoof_structured_fields() {
        let error = AppError::from_internal(
            "bootstrap_failed",
            "Не удалось загрузить данные OMP",
            "[settings_unavailable] not-json".to_owned(),
        );
        let serialized = serde_json::to_value(error).expect("AppError should serialize");

        assert_eq!(serialized["code"], "bootstrap_failed");
        assert_eq!(serialized["details"], "[settings_unavailable] not-json");
        assert!(serialized.get("settingsPath").is_none());
        assert!(serialized.get("backupPath").is_none());
        assert!(serialized.get("failureStage").is_none());
    }

    #[test]
    fn app_error_rejects_unknown_codes_and_redacts_bounded_details() {
        let spoofed = AppError::from_internal(
            "bootstrap_failed",
            "Не удалось загрузить данные OMP",
            "[attacker_code] upstream sk-private-value".to_owned(),
        );
        assert_eq!(spoofed.code, "bootstrap_failed");
        assert_eq!(
            spoofed.details.as_deref(),
            Some("[attacker_code] upstream [REDACTED]")
        );

        let oversized = AppError::from_internal(
            "bootstrap_failed",
            "Не удалось загрузить данные OMP",
            "x".repeat(MAX_APP_ERROR_DETAILS_CHARS + 100),
        );
        let details = oversized.details.expect("bounded details should exist");
        assert!(details.chars().count() <= MAX_APP_ERROR_DETAILS_CHARS + 1);
        assert!(details.ends_with('…'));
    }

    #[test]
    fn app_error_drops_incomplete_sensitive_tokens_at_unicode_boundary() {
        let prefix = "Ready 🚀\npassword=earlier-private\n";
        for (fragment, remainder) in [
            ("sk-", "private-value"),
            ("sk-🚀", "private-value"),
            ("api_key=par", "tial-secret"),
            ("api_key", "=secret-value"),
        ] {
            let ending = format!(" safe {fragment}");
            let padding = "x".repeat(
                MAX_APP_ERROR_DETAILS_CHARS - prefix.chars().count() - ending.chars().count(),
            );
            let input = format!("{prefix}{padding}{ending}{remainder}\naccess_token=next-secret");
            let details = AppError::from_internal("failed", "Failure", input)
                .details
                .expect("bounded details should exist");

            assert!(details.starts_with("Ready 🚀\n[REDACTED SENSITIVE LINE]\n"));
            assert!(details.ends_with(" safe …"));
            assert!(!details.contains(fragment));
            assert!(!details.contains("earlier-private"));
            assert!(!details.contains(remainder));
            assert!(details.chars().count() <= MAX_APP_ERROR_DETAILS_CHARS + 1);
        }
    }
}
#[cfg(test)]
mod import_batch_tests {
    use super::*;

    fn items() -> Vec<ImportItemResult> {
        vec![
            ImportItemResult {
                source_path: "synthetic-success".into(),
                destination_path: Some("synthetic-destination".into()),
                status: ImportItemStatus::Imported,
                message: None,
                committed_copy: None,
            },
            ImportItemResult {
                source_path: "synthetic-failure".into(),
                destination_path: None,
                status: ImportItemStatus::Failed,
                message: Some("synthetic per-file reason".into()),
                committed_copy: None,
            },
        ]
    }

    #[test]
    fn refresh_failure_preserves_known_import_results_in_serialized_response() {
        let result =
            ImportBatchPayload::from_refresh(items(), Err("synthetic scan failure".into()));
        let value = serde_json::to_value(result).unwrap();
        assert!(value["bootstrap"].is_null());
        assert_eq!(value["items"][0]["status"], "imported");
        assert_eq!(
            value["items"][0]["destinationPath"],
            "synthetic-destination"
        );
        assert_eq!(value["items"][1]["status"], "failed");
        assert_eq!(value["items"][1]["message"], "synthetic per-file reason");
        assert_eq!(
            value["refreshError"]["code"],
            "session_import_refresh_failed"
        );
        assert_eq!(value["refreshError"]["details"], "synthetic scan failure");
    }

    #[test]
    fn successful_refresh_retains_existing_serialized_response_shape() {
        let bootstrap = BootstrapPayload {
            settings: AppSettings::default(),
            runtime: RuntimeInfo {
                platform: "synthetic".into(),
                arch: "synthetic".into(),
                omp_available: false,
                omp_executable: "not-run".into(),
                omp_version: None,
                omp_probe_failures: vec![],
                session_root: "synthetic-root".into(),
                language: "en".into(),
            },
            workspaces: vec![],
            sessions: vec![],
            session_warnings: vec![],
            startup_workspace_warning: None,
        };
        let expected = serde_json::json!({"bootstrap": bootstrap, "items": items()});
        let actual =
            serde_json::to_value(ImportBatchPayload::from_refresh(items(), Ok(bootstrap))).unwrap();
        assert_eq!(actual, expected);
        assert!(actual.get("refreshError").is_none());
    }
    #[test]
    fn refresh_failure_details_use_existing_sanitization() {
        let result = ImportBatchPayload::from_refresh(
            vec![],
            Err("safe context\naccess_token=synthetic-secret".into()),
        );
        let details = result.refresh_error.unwrap().details.unwrap();
        assert!(details.contains("safe context"));
        assert!(details.contains("[REDACTED SENSITIVE LINE]"));
        assert!(!details.contains("synthetic-secret"));
    }
}
