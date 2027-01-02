use crate::{
    diagnostics,
    models::{
        sanitize_error_text, AppSettings, BootstrapPayload, OmpAccountCreditsInfo,
        OmpAccountLimitInfo, OmpAccountRouteInfo, OmpAccountUsageInfo, OmpAgentDefinition,
        OmpAgentDefinitionField, OmpAgentInfo, OmpConfigSaveRequest, OmpConfigSnapshot,
        OmpConfigWarning, OmpCredentialInfo, OmpModelInfo, OmpOperationalChange,
        OmpResumeProfileScope, OmpRoleInfo, OmpUpdateInfo, SettingsPatch,
    },
    omp_command::{resolve_omp_agent_directory, run_omp_command, OmpOperation},
    operational_config::{self, OperationalTransaction},
    provider_config,
    settings::{resolve_omp, SettingsTransaction},
    update,
};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

const KNOWN_ROLES: &[&str] = &[
    "default",
    "smol",
    "slow",
    "plan",
    "vision",
    "commit",
    "tiny",
    "memory",
    "task",
    "advisor",
    "image",
    "web",
    "speech",
    "dictation",
    "judge",
];

const PROVIDER_ENV_KEYS: &[&str] = &[
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_OAUTH_TOKEN",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GROQ_API_KEY",
    "CEREBRAS_API_KEY",
    "XAI_API_KEY",
    "OPENROUTER_API_KEY",
    "MISTRAL_API_KEY",
    "ZAI_API_KEY",
    "MINIMAX_API_KEY",
    "AZURE_OPENAI_API_KEY",
    "CURSOR_ACCESS_TOKEN",
    "OPENCODE_API_KEY",
    "KILO_API_KEY",
    "RDSH_API_KEY",
    "A6API_KEY",
];

const MODEL_CATALOG_STALE_AFTER: Duration = Duration::from_secs(10 * 60);
const MODEL_CATALOG_REFRESH_COOLDOWN: Duration = Duration::from_secs(30);
// Match the per-account freshness window shown in Settings (OMP_CONFIG_STALE_MS).
const USAGE_REPORT_STALE_AFTER: Duration = Duration::from_secs(10 * 60);

struct ModelCatalogAttempt {
    executable: String,
    env: HashMap<String, String>,
    attempted_at: Instant,
    forced_at: Option<Instant>,
    error: Option<String>,
    has_diagnostics: bool,
}

#[derive(Debug)]
struct ModelCatalogOutput {
    value: Value,
    has_diagnostics: bool,
}

#[derive(Debug)]
struct ModelCatalogRefresh {
    value: Option<Value>,
    has_diagnostics: bool,
}

#[derive(Default)]
pub struct ModelCatalogState(Mutex<Option<ModelCatalogAttempt>>);

impl ModelCatalogState {
    pub(crate) fn invalidate(&self) {
        *self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    }

    fn list<F>(
        &self,
        executable: &str,
        env: &HashMap<String, String>,
        fetch: F,
    ) -> Result<ModelCatalogOutput, String>
    where
        F: FnOnce() -> Result<ModelCatalogOutput, String>,
    {
        // Serialize listing with refresh so a late listing cannot overwrite a newer
        // clean refresh. A cache-only listing cannot prove a prior warning resolved.
        let mut state = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut output = fetch()?;
        if let Some(entry) = state
            .as_mut()
            .filter(|entry| entry.executable == executable && entry.env == *env)
        {
            entry.has_diagnostics |= output.has_diagnostics;
            output.has_diagnostics = entry.has_diagnostics;
        }
        Ok(output)
    }

    fn refresh<F>(
        &self,
        executable: &str,
        env: &HashMap<String, String>,
        force: bool,
        now: Instant,
        fetch: F,
    ) -> Result<ModelCatalogRefresh, String>
    where
        F: FnOnce() -> Result<ModelCatalogOutput, String>,
    {
        // Keep the lock through discovery so concurrent snapshot loads share one fetch.
        let mut state = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let previous = state
            .as_ref()
            .filter(|entry| entry.executable == executable && entry.env == *env);
        let should_refresh = previous.is_none_or(|entry| {
            if force {
                entry.forced_at.is_none_or(|forced_at| {
                    now.saturating_duration_since(forced_at) >= MODEL_CATALOG_REFRESH_COOLDOWN
                })
            } else {
                let interval = if entry.error.is_some() {
                    MODEL_CATALOG_REFRESH_COOLDOWN
                } else {
                    MODEL_CATALOG_STALE_AFTER
                };
                now.saturating_duration_since(entry.attempted_at) >= interval
            }
        });
        if !should_refresh {
            return match previous.and_then(|entry| entry.error.as_ref()) {
                Some(error) => Err(error.clone()),
                None => Ok(ModelCatalogRefresh {
                    value: None,
                    has_diagnostics: previous.is_some_and(|entry| entry.has_diagnostics),
                }),
            };
        }
        let forced_at = if force {
            Some(now)
        } else {
            previous.and_then(|entry| entry.forced_at)
        };
        let result = fetch().map_err(|error| sanitize_error_text(&error));
        match state.as_mut() {
            Some(entry) if entry.executable == executable && entry.env == *env => {
                entry.attempted_at = now;
                entry.forced_at = forced_at;
                entry.error = result.as_ref().err().cloned();
                entry.has_diagnostics = result.as_ref().is_ok_and(|output| output.has_diagnostics);
            }
            _ => {
                *state = Some(ModelCatalogAttempt {
                    executable: executable.to_owned(),
                    env: env.clone(),
                    attempted_at: now,
                    forced_at,
                    error: result.as_ref().err().cloned(),
                    has_diagnostics: result.as_ref().is_ok_and(|output| output.has_diagnostics),
                });
            }
        }
        result.map(|output| ModelCatalogRefresh {
            value: Some(output.value),
            has_diagnostics: output.has_diagnostics,
        })
    }
}

#[derive(Default)]
struct ModelCatalogSnapshot {
    models: Vec<OmpModelInfo>,
    forced_refresh_confirmed: bool,
    refresh_error: Option<String>,
    has_diagnostics: bool,
}

pub fn load_config_snapshot(
    app: &AppHandle,
    app_settings: &AppSettings,
) -> Result<OmpConfigSnapshot, String> {
    let generation = crate::model_context::begin_windows_manual_observation(app);
    load_config_snapshot_with_refresh(app, app_settings, false, generation)
}

fn load_config_snapshot_with_refresh(
    app: &AppHandle,
    app_settings: &AppSettings,
    force_catalog: bool,
    generation: Option<u64>,
) -> Result<OmpConfigSnapshot, String> {
    let omp = resolve_omp(app, app_settings);
    if omp.version.is_none() {
        return Err(format!("OMP не найден: {}", omp.executable));
    }

    let raw = run_omp_json(
        &omp.executable,
        &["config", "list", "--json"],
        &app_settings.provider_env,
        OmpOperation::Config,
    )?;
    let disabled_provider_entries = extract_array_entries(&raw, "disabledProviders");
    let disabled_providers = disabled_provider_entries
        .iter()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|provider| !provider.is_empty())
        .map(str::to_owned)
        .collect::<BTreeSet<_>>();
    let catalog = app.state::<ModelCatalogState>();
    let (models_result, usage_result) = std::thread::scope(|scope| {
        let models = scope.spawn(|| {
            load_models(
                &omp.executable,
                &app_settings.provider_env,
                &catalog,
                force_catalog,
            )
        });
        let usage = scope.spawn(|| {
            load_usage(
                &omp.executable,
                &app_settings.provider_env,
                &raw,
                &disabled_providers,
            )
        });
        (models.join(), usage.join())
    });
    let mut warnings = Vec::new();
    let catalog_snapshot: ModelCatalogSnapshot =
        snapshot_value_or_warning(models_result, "models", "omp_models_failed", &mut warnings);
    if catalog_snapshot.has_diagnostics {
        warnings.push(OmpConfigWarning {
            source: "models".to_owned(),
            code: "omp_models_diagnostics".to_owned(),
            message: "OMP сообщил диагностику при чтении каталога моделей. Список может быть неполным; подробности скрыты, поскольку вывод может содержать секреты.".to_owned(),
        });
    }
    if let Some(error) = catalog_snapshot.refresh_error {
        warnings.push(OmpConfigWarning {
            source: "models".to_owned(),
            code: "omp_models_refresh_failed".to_owned(),
            message: format!("Не удалось обновить каталог OMP; показан доступный кэш: {error}"),
        });
    }
    let model_catalog_refreshed = catalog_snapshot.forced_refresh_confirmed;
    let mut models = catalog_snapshot.models;
    let usage = snapshot_value_or_warning(usage_result, "usage", "omp_usage_failed", &mut warnings);
    apply_usage_to_models(&mut models, &usage.providers);
    let roles_map = extract_roles(&raw);
    let fallback_chains = extract_string_lists(&raw, "retry.fallbackChains");
    let mut roles = build_roles(&roles_map, &models);
    for name in configured_role_names(&raw) {
        if !roles.iter().any(|role| role.role == name) {
            roles.push(OmpRoleInfo {
                role: name,
                selector: String::new(),
                model: None,
                available: false,
                status: "unset".to_owned(),
                detail: Some("Role is not assigned".to_owned()),
            });
        }
    }
    warnings.extend(build_model_config_warnings(
        &roles_map,
        &fallback_chains,
        &models,
    ));
    warnings.extend(roles.iter().filter_map(role_warning));
    let agent_directory =
        match resolve_omp_agent_directory(&omp.executable, &app_settings.provider_env) {
            Ok(path) => Some(path),
            Err(message) => {
                warnings.push(OmpConfigWarning {
                    source: "config".to_owned(),
                    code: "omp_agent_directory_failed".to_owned(),
                    message,
                });
                None
            }
        };
    if agent_directory
        .as_deref()
        .is_some_and(|directory| custom_provider_write_scope(app, app_settings, directory).is_err())
    {
        warnings.push(OmpConfigWarning {
            source: "providers".to_owned(),
            code: "omp_custom_provider_profile_read_only".to_owned(),
            message: CUSTOM_PROVIDER_READ_ONLY.to_owned(),
        });
    }
    let credentials = build_credentials(
        agent_directory.as_deref(),
        app_settings,
        &models,
        &usage.providers,
        &disabled_providers,
    );
    let operational_settings =
        operational_config::load_catalog(&omp.executable, &app_settings.provider_env, &raw)?;
    let agent_settings_supported = raw
        .get("task.disabledAgents")
        .and_then(|entry| entry.get("type"))
        .and_then(Value::as_str)
        == Some("array")
        && raw
            .get("task.agentModelOverrides")
            .and_then(|entry| entry.get("type"))
            .and_then(Value::as_str)
            == Some("record");
    let agents = load_agents(
        &omp.executable,
        omp.version.as_deref().unwrap_or_default(),
        app_settings,
        &raw,
        &mut warnings,
        agent_directory.as_deref(),
    );

    crate::model_context::observe_windows_manual_profile(
        app,
        generation,
        app_settings,
        agent_directory.as_deref(),
    );
    let resume_profile_scope = app.path().home_dir().ok().and_then(|home| {
        let config_dir = app_settings
            .provider_env
            .get("PI_CONFIG_DIR")
            .filter(|value| !value.is_empty())
            .cloned()
            .or_else(|| {
                std::env::var("PI_CONFIG_DIR")
                    .ok()
                    .filter(|value| !value.is_empty())
            })
            .unwrap_or_else(|| ".omp".to_owned());
        resume_profile_scope(
            &home,
            Path::new(&config_dir),
            agent_directory.as_deref()?,
            omp.version.as_deref()?,
        )
    });
    Ok(OmpConfigSnapshot {
        resume_profile_scope,
        roles,
        agents,
        agent_settings_supported,
        usage_observed_at: usage.observed_at,
        models,
        model_catalog_refreshed,
        accounts: usage.accounts,
        advisor_enabled: extract_bool(&raw, "advisor.enabled").unwrap_or(false),
        auto_resume: extract_bool(&raw, "autoResume").unwrap_or(false),
        default_thinking_level: extract_string(&raw, "defaultThinkingLevel"),
        model_fallback_enabled: extract_bool(&raw, "retry.modelFallback").unwrap_or(true),
        fallback_chains,
        proxy_providers: app_settings.proxy_providers.iter().cloned().collect(),
        disabled_providers: disabled_providers.into_iter().collect(),
        disabled_provider_entries,
        provider_env_keys: PROVIDER_ENV_KEYS
            .iter()
            .map(|key| (*key).to_owned())
            .collect(),
        credentials,
        warnings,
        operational_settings,
    })
}

pub fn refresh_config_snapshot(
    app: &AppHandle,
    app_settings: &AppSettings,
) -> Result<OmpConfigSnapshot, String> {
    let generation = crate::model_context::begin_windows_manual_observation(app);
    let omp = resolve_omp(app, app_settings);
    if omp.version.is_none() {
        return Err(format!("OMP не найден: {}", omp.executable));
    }
    let usage_error = run_omp_text(
        &omp.executable,
        &["usage", "invalidate"],
        &app_settings.provider_env,
        OmpOperation::Usage,
    )
    .err();
    let mut snapshot = load_config_snapshot_with_refresh(app, app_settings, true, generation)?;
    if let Some(error) = usage_error {
        snapshot.warnings.push(OmpConfigWarning {
            source: "usage".to_owned(),
            code: "omp_usage_refresh_failed".to_owned(),
            message: format!(
                "Не удалось обновить usage OMP: {}",
                sanitize_error_text(&error)
            ),
        });
    }
    Ok(snapshot)
}

fn snapshot_value_or_warning<T: Default>(
    result: std::thread::Result<Result<T, String>>,
    source: &str,
    code: &str,
    warnings: &mut Vec<OmpConfigWarning>,
) -> T {
    match result {
        Ok(Ok(value)) => value,
        Ok(Err(message)) => {
            let message = sanitize_error_text(&message);
            diagnostics::warn(source, &message);
            warnings.push(OmpConfigWarning {
                source: source.to_owned(),
                code: code.to_owned(),
                message,
            });
            T::default()
        }
        Err(_) => {
            diagnostics::warn(source, "фоновая операция завершилась паникой");
            warnings.push(OmpConfigWarning {
                source: source.to_owned(),
                code: format!("{code}_panic"),
                message: format!("OMP {source}: фоновая операция завершилась паникой"),
            });
            T::default()
        }
    }
}

#[derive(Debug, serde::Deserialize)]
struct ModelsYamlFile {
    providers: Option<BTreeMap<String, ModelsYamlProvider>>,
}

#[derive(Debug, serde::Deserialize)]
struct ModelsYamlProvider {
    #[serde(rename = "apiKey")]
    api_key: Option<serde_json::Value>,
    #[serde(rename = "baseUrl")]
    base_url: Option<String>,
    api: Option<String>,
}

const CUSTOM_PROVIDER_READ_ONLY: &str = "В активном профиле OMP можно просматривать пользовательских провайдеров, но добавление и удаление из Desktop недоступно: ключи Desktop пока общие для профилей.";

pub(crate) fn custom_provider_write_scope(
    app: &AppHandle,
    settings: &AppSettings,
    reported: &Path,
) -> Result<(), String> {
    // Preserve the previous default/single-agent-dir editor scope. Reading a
    // runtime-selected profile does not make Desktop's provider keys profile-aware.
    let default = app
        .path()
        .home_dir()
        .map_err(|_| CUSTOM_PROVIDER_READ_ONLY.to_owned())?
        .join(".omp")
        .join("agent");
    let inherited = std::env::var_os("PI_CODING_AGENT_DIR");
    let has_named_profile = ["OMP_PROFILE", "PI_PROFILE"].iter().any(|key| {
        std::env::var_os(key).is_some_and(|value| !value.is_empty() && value != "default")
            || settings.provider_env.iter().any(|(name, value)| {
                name.eq_ignore_ascii_case(key) && !value.is_empty() && value != "default"
            })
    });
    let legacy = inherited.as_ref().map(Path::new).unwrap_or(&default);
    if can_write_custom_provider(legacy, reported, has_named_profile) {
        Ok(())
    } else {
        Err(CUSTOM_PROVIDER_READ_ONLY.to_owned())
    }
}

fn can_write_custom_provider(predicted: &Path, reported: &Path, named_profile: bool) -> bool {
    !named_profile && same_omp_directory(predicted, reported)
}

fn same_omp_directory(left: &Path, right: &Path) -> bool {
    left.is_absolute()
        && right.is_absolute()
        && (left == right
            || matches!(
                (fs::canonicalize(left), fs::canonicalize(right)),
                (Ok(left), Ok(right)) if left == right
            ))
}

fn resume_profile_scope(
    home: &Path,
    config_dir: &Path,
    agent_dir: &Path,
    version: &str,
) -> Option<OmpResumeProfileScope> {
    let release = update::parse_version(version)?;
    if release < semver::Version::new(19, 4, 10)
        || config_dir.components().count() != 1
        || !matches!(
            config_dir.components().next(),
            Some(std::path::Component::Normal(_))
        )
    {
        return None;
    }
    let root = home.join(config_dir);
    let profiles = root.join("profiles");
    let catalog_profile = if agent_dir == root.join("agent") {
        None
    } else {
        let mut relative = agent_dir.strip_prefix(&profiles).ok()?.components();
        let std::path::Component::Normal(profile) = relative.next()? else {
            return None;
        };
        let profile = profile.to_str()?;
        if relative.next()? != std::path::Component::Normal(std::ffi::OsStr::new("agent"))
            || relative.next().is_some()
        {
            return None;
        }
        Some(profile.to_owned())
    };
    Some(OmpResumeProfileScope {
        profiles_root: profiles.to_str()?.to_owned(),
        catalog_profile,
    })
}

fn load_models_yaml(agent_directory: &Path) -> BTreeMap<String, ModelsYamlProvider> {
    let Ok(path) = provider_config::models_path(agent_directory, false) else {
        return BTreeMap::new();
    };
    let Ok(contents) = std::fs::read_to_string(path) else {
        return BTreeMap::new();
    };
    // OMP treats tags on field names as annotations. Match its read-only
    // metadata behavior without changing how Desktop validates YAML edits.
    serde_saphyr::from_str_with_options::<ModelsYamlFile>(
        &contents,
        serde_saphyr::options! { reject_tagged_field_names: false },
    )
    .ok()
    .and_then(|file| file.providers)
    .unwrap_or_default()
}

fn build_credentials(
    agent_directory: Option<&Path>,
    app_settings: &AppSettings,
    models: &[OmpModelInfo],
    usage: &UsageMap,
    disabled_providers: &BTreeSet<String>,
) -> Vec<OmpCredentialInfo> {
    build_credentials_from_sources(
        agent_directory.map(load_models_yaml).unwrap_or_default(),
        &app_settings.provider_env,
        models,
        usage,
        disabled_providers,
        |key| std::env::var_os(key).is_some(),
    )
}

fn build_credentials_from_sources<F>(
    yaml_providers: BTreeMap<String, ModelsYamlProvider>,
    provider_env: &HashMap<String, String>,
    models: &[OmpModelInfo],
    usage: &UsageMap,
    disabled_providers: &BTreeSet<String>,
    environment_has: F,
) -> Vec<OmpCredentialInfo>
where
    F: Fn(&str) -> bool,
{
    let mut model_counts = BTreeMap::<String, usize>::new();
    for model in models {
        *model_counts.entry(model.provider.clone()).or_default() += 1;
    }

    let mut credentials = BTreeMap::<String, OmpCredentialInfo>::new();
    for (provider, config) in yaml_providers {
        let (source, key_name) = match config.api_key.as_ref().and_then(serde_json::Value::as_str) {
            Some(resolver) if resolver.starts_with('!') => ("command".to_owned(), None),
            Some(resolver) if provider_env.contains_key(resolver) => {
                ("desktop".to_owned(), Some(resolver.to_owned()))
            }
            Some(resolver) if environment_has(resolver) => {
                ("environment".to_owned(), Some(resolver.to_owned()))
            }
            Some(_) => ("models".to_owned(), None),
            None => ("omp".to_owned(), None),
        };
        let managed = provider_config::is_desktop_managed_provider(
            &provider,
            config.api_key.as_ref().and_then(Value::as_str),
        );
        let model_count = model_counts.get(&provider).copied().unwrap_or_default();
        credentials.insert(
            provider.clone(),
            credential_info(
                provider.clone(),
                source,
                key_name,
                model_count,
                usage,
                CredentialMetadata {
                    disabled: disabled_providers.contains(&provider),
                    custom: true,
                    base_url: managed
                        .then(|| provider_config::public_base_url(config.base_url.as_deref()))
                        .flatten(),
                    api: managed
                        .then(|| provider_config::public_api(config.api.as_deref()))
                        .flatten(),
                },
            ),
        );
    }

    for provider in model_counts
        .keys()
        .chain(usage.keys())
        .chain(disabled_providers)
    {
        if credentials.contains_key(provider) {
            continue;
        }
        let model_count = model_counts.get(provider).copied().unwrap_or_default();
        credentials.insert(
            provider.clone(),
            credential_info(
                provider.clone(),
                "omp".to_owned(),
                None,
                model_count,
                usage,
                CredentialMetadata {
                    disabled: disabled_providers.contains(provider),
                    custom: false,
                    base_url: None,
                    api: None,
                },
            ),
        );
    }

    credentials.into_values().collect()
}

struct CredentialMetadata {
    disabled: bool,
    custom: bool,
    base_url: Option<String>,
    api: Option<String>,
}

fn credential_info(
    provider: String,
    source: String,
    key_name: Option<String>,
    model_count: usize,
    usage: &UsageMap,
    metadata: CredentialMetadata,
) -> OmpCredentialInfo {
    let CredentialMetadata {
        disabled,
        custom,
        base_url,
        api,
    } = metadata;
    let usage_status = usage.get(&provider).map(|usage| {
        let baseline = summarize_provider_usage(usage);
        if !baseline.available && usage.scoped_chat_status.is_some() {
            // Some requests can use this provider, but its separate feature
            // counter is still exhausted. Do not mark the whole provider OK.
            UsageStatus {
                available: true,
                status: "limited".to_owned(),
                detail: None,
            }
        } else {
            baseline
        }
    });
    let available = !disabled
        && usage_status
            .as_ref()
            .map(|item| item.available)
            .unwrap_or(model_count > 0);
    let status = if disabled {
        "disabled".to_owned()
    } else {
        usage_status
            .as_ref()
            .map(|item| item.status.clone())
            .unwrap_or_else(|| {
                if model_count == 0 {
                    "missing".to_owned()
                } else if matches!(source.as_str(), "command" | "models") {
                    "configured".to_owned()
                } else {
                    "ready".to_owned()
                }
            })
    };
    OmpCredentialInfo {
        provider,
        key_name,
        source,
        status,
        available,
        model_count,
        custom,
        base_url,
        api,
    }
}

fn extract_array_entries(raw: &Value, key: &str) -> Vec<Value> {
    raw.pointer(&format!("/{key}/value"))
        .and_then(Value::as_array)
        .or_else(|| raw.get(key).and_then(Value::as_array))
        .cloned()
        .unwrap_or_default()
}

fn normalize_disabled_providers(providers: Vec<String>) -> Result<Vec<String>, String> {
    let mut normalized = BTreeSet::new();
    for provider in providers {
        let provider = provider_config::normalize_provider_id(&provider)?;
        normalized.insert(provider);
    }
    Ok(normalized.into_iter().collect())
}

fn merge_disabled_provider_entries(entries: &[Value], providers: &[String]) -> Value {
    let mut merged = entries
        .iter()
        .filter(|entry| !entry.is_string())
        .cloned()
        .collect::<Vec<_>>();
    merged.extend(providers.iter().cloned().map(Value::String));
    Value::Array(merged)
}

fn validate_removed_provider_references(
    removed: &BTreeSet<String>,
    roles: &BTreeMap<String, String>,
    chains: &BTreeMap<String, Vec<String>>,
) -> Result<(), String> {
    if removed.is_empty() {
        return Ok(());
    }
    // Guard explicit provider names, not a prediction of which candidate OMP will run.
    // Keep the original spelling of existing provider keys for the actual file mutation.
    let used = |selector: &str| {
        selector
            .trim()
            .split_once('/')
            .is_some_and(|(provider, _)| {
                removed
                    .iter()
                    .any(|name| name.eq_ignore_ascii_case(provider))
            })
    };
    let used_in_list = |value: &str| value.split(',').any(used);
    let role_references = roles
        .iter()
        .filter(|(_, selector)| used_in_list(selector))
        .map(|(role, _)| role.as_str())
        .collect::<Vec<_>>();
    let fallback_references = chains
        .iter()
        // A runtime consumer may read one stored entry as ordered role patterns.
        // Check every explicit reference without parsing or rewriting the chain.
        .filter(|(key, selectors)| used(key) || selectors.iter().any(|entry| used_in_list(entry)))
        .map(|(chain, _)| chain.as_str())
        .collect::<Vec<_>>();
    if role_references.is_empty() && fallback_references.is_empty() {
        return Ok(());
    }
    Err(format!(
        "Сначала уберите удаляемый provider из ролей [{}] и fallback-цепочек [{}]",
        role_references.join(", "),
        fallback_references.join(", ")
    ))
}

pub(crate) struct OmpConfigSaveResult {
    pub snapshot: OmpConfigSnapshot,
    pub bootstrap: BootstrapPayload,
}

fn merge_role_updates(roles: &mut BTreeMap<String, String>, previous: &[OmpRoleInfo]) -> bool {
    let changed = roles.iter().any(|(name, selector)| {
        previous
            .iter()
            .find(|role| &role.role == name)
            .map(|role| role.selector.trim())
            .unwrap_or_default()
            != selector.as_str()
    });
    for role in previous {
        let selector = role.selector.trim();
        if !selector.is_empty() && !roles.contains_key(&role.role) {
            roles.insert(role.role.clone(), selector.to_owned());
        }
    }
    roles.retain(|_, selector| !selector.is_empty());
    changed
}

pub fn save_config(
    app: &AppHandle,
    transaction: &mut SettingsTransaction<'_>,
    request: OmpConfigSaveRequest,
) -> Result<OmpConfigSaveResult, String> {
    transaction.reserve_update_policy(app)?;
    let previous_settings = transaction.previous().clone();
    let mut app_settings = transaction.candidate().clone();
    let omp = resolve_omp(app, &app_settings);
    if omp.version.is_none() {
        return Err(format!("OMP не найден: {}", omp.executable));
    }

    let mut expected_roles = request
        .roles
        .iter()
        .map(|(role, selector)| (role.clone(), selector.trim().to_owned()))
        .collect::<BTreeMap<_, _>>();
    for (role, selector) in expected_roles
        .iter()
        .filter(|(_, selector)| !selector.is_empty())
    {
        validate_role_selector(selector)
            .map_err(|error| format!("Некорректная модель для роли `{role}`: {error}"))?;
    }
    let expected_advisor = request.advisor_enabled;
    let expected_auto_resume = request.auto_resume;
    let expected_thinking = request
        .default_thinking_level
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    let expected_model_fallback = request.model_fallback_enabled;
    let expected_fallback_chains = request
        .fallback_chains
        .map(normalize_fallback_chains)
        .transpose()?;
    let mut expected_proxy_providers = request
        .proxy_providers
        .map(normalize_proxy_providers)
        .transpose()?;
    let mut expected_disabled_providers = request
        .disabled_providers
        .map(normalize_disabled_providers)
        .transpose()?;
    let previous_config = load_config_snapshot(app, &app_settings)?;
    validate_agent_changes(&previous_config, &request.agent_changes)?;
    let role_changes = expected_roles
        .iter()
        .filter(|(name, selector)| {
            previous_config
                .roles
                .iter()
                .find(|role| &role.role == *name)
                .map(|role| role.selector.trim())
                .unwrap_or_default()
                != selector.as_str()
        })
        .map(|(name, selector)| (name.clone(), selector.clone()))
        .collect::<BTreeMap<_, _>>();
    merge_role_updates(&mut expected_roles, &previous_config.roles);
    operational_config::validate_changes(
        &previous_config.operational_settings,
        &request.operational_changes,
    )?;
    let mut config_transaction =
        OperationalTransaction::prepare(&omp.executable, &app_settings.provider_env)?;
    let custom_changes_requested =
        !request.custom_provider_upserts.is_empty() || !request.removed_custom_providers.is_empty();
    let mut provider_file_mutation = if custom_changes_requested {
        custom_provider_write_scope(app, &app_settings, config_transaction.agent_directory())?;
        provider_config::prepare_provider_file_mutation(
            provider_config::models_path(config_transaction.agent_directory(), true)?,
            request.custom_provider_upserts,
            request.removed_custom_providers,
        )?
    } else {
        None
    };

    if let Some(mutation) = provider_file_mutation.as_ref() {
        if let Some(provider) = mutation.added.keys().find(|provider| {
            previous_config
                .models
                .iter()
                .any(|model| model.provider.eq_ignore_ascii_case(provider))
                || previous_config
                    .credentials
                    .iter()
                    .any(|credential| credential.provider.eq_ignore_ascii_case(provider))
        }) {
            return Err(format!(
                "Provider ID `{provider}` уже занят; выберите новый уникальный ID"
            ));
        }
        let chains = expected_fallback_chains
            .as_ref()
            .unwrap_or(&previous_config.fallback_chains);
        validate_removed_provider_references(&mutation.removed, &expected_roles, chains)?;
        if !mutation.removed.is_empty() {
            let providers = expected_proxy_providers
                .get_or_insert_with(|| previous_config.proxy_providers.clone());
            providers.retain(|provider| !mutation.removed.contains(provider));
        }
        if !mutation.added.is_empty() || !mutation.removed.is_empty() {
            let providers = expected_disabled_providers
                .get_or_insert_with(|| previous_config.disabled_providers.clone());
            providers.retain(|provider| {
                !mutation.added.contains_key(provider) && !mutation.removed.contains(provider)
            });
        }
    }

    let proxy_provider_warnings = if let Some(providers) = expected_proxy_providers.as_ref() {
        let warnings = validate_proxy_provider_membership(
            providers,
            &previous_config.proxy_providers,
            &previous_config.models,
        )?;
        app_settings.proxy_providers = providers.iter().cloned().collect();
        warnings
    } else {
        Vec::new()
    };

    let mut requested_provider_env = request.provider_env;
    if let Some(mutation) = provider_file_mutation.as_mut() {
        let requested = requested_provider_env.get_or_insert_with(|| {
            app_settings
                .provider_env_keys
                .iter()
                .cloned()
                .map(|key| (key, String::new()))
                .collect()
        });
        for key in &mutation.removed_secret_keys {
            requested.remove(key);
        }
        requested.extend(std::mem::take(&mut mutation.secret_values));
    }
    let credentials_changed = if let Some(provider_env) = requested_provider_env {
        crate::settings::update_provider_secrets(app, &mut app_settings, provider_env)?;
        true
    } else {
        false
    };

    let disabled_value = expected_disabled_providers.as_ref().map(|providers| {
        merge_disabled_provider_entries(&previous_config.disabled_provider_entries, providers)
    });
    let mut settings_save_attempted = false;
    let mut models_file_applied = false;
    let transaction_result = (|| {
        if credentials_changed {
            // Desktop forwards the entire env map to OMP, not just API keys.
            // A redirected profile invalidates the prepared write and rollback.
            let current = resolve_omp_agent_directory(&omp.executable, &app_settings.provider_env)?;
            if !same_omp_directory(config_transaction.agent_directory(), &current) {
                return Err("Активный профиль OMP изменился при сохранении. Изменения в конфигурацию не записаны.".to_owned());
            }
            if custom_changes_requested {
                custom_provider_write_scope(app, &app_settings, &current)?;
            }
        }
        if !role_changes.is_empty() {
            expected_roles = config_transaction.apply_roles(
                &omp.executable,
                &app_settings.provider_env,
                &role_changes,
                &previous_config.roles,
            )?;
        }
        config_transaction.apply_agents(
            &omp.executable,
            &app_settings.provider_env,
            &request.agent_changes,
        )?;
        let mut write = |key: &str, value: Value, expected_value: Value| {
            config_transaction
                .apply_change(
                    &omp.executable,
                    &app_settings.provider_env,
                    key,
                    &OmpOperationalChange {
                        value,
                        expected_value,
                        reset: false,
                    },
                )
                .map(|_| ())
        };
        if let Some(chains) = expected_fallback_chains.as_ref() {
            let value = Value::Object(
                chains
                    .iter()
                    .map(|(key, selectors)| {
                        (
                            key.clone(),
                            Value::Array(selectors.iter().cloned().map(Value::String).collect()),
                        )
                    })
                    .collect(),
            );
            write(
                "retry.fallbackChains",
                value,
                serde_json::to_value(&previous_config.fallback_chains)
                    .map_err(|error| error.to_string())?,
            )?;
        }
        if let Some(enabled) = expected_model_fallback {
            write(
                "retry.modelFallback",
                Value::Bool(enabled),
                Value::Bool(previous_config.model_fallback_enabled),
            )?;
        }
        if let Some(enabled) = expected_advisor {
            write(
                "advisor.enabled",
                Value::Bool(enabled),
                Value::Bool(previous_config.advisor_enabled),
            )?;
        }
        if let Some(enabled) = expected_auto_resume {
            write(
                "autoResume",
                Value::Bool(enabled),
                Value::Bool(previous_config.auto_resume),
            )?;
        }
        if let Some(level) = expected_thinking.as_ref() {
            write(
                "defaultThinkingLevel",
                Value::String(level.clone()),
                previous_config
                    .default_thinking_level
                    .clone()
                    .map(Value::String)
                    .unwrap_or(Value::Null),
            )?;
        }
        if let Some(value) = disabled_value.as_ref() {
            write(
                "disabledProviders",
                value.clone(),
                Value::Array(previous_config.disabled_provider_entries.clone()),
            )?;
        }
        if let Some(mutation) = provider_file_mutation.as_ref() {
            mutation.apply()?;
            models_file_applied = true;
        }

        if provider_file_mutation.is_some() {
            let catalog = app.state::<ModelCatalogState>();
            catalog.invalidate();
            catalog.refresh(
                &omp.executable,
                &app_settings.provider_env,
                false,
                Instant::now(),
                || run_models_refresh_text(&omp.executable, &app_settings.provider_env),
            )?;
        }
        config_transaction.apply(
            &omp.executable,
            &app_settings.provider_env,
            &request.operational_changes,
        )?;
        let mut snapshot = load_config_snapshot(app, &app_settings)?;
        snapshot.warnings.extend(proxy_provider_warnings);
        config_transaction.verify(&snapshot.operational_settings)?;
        verify_agent_changes(&snapshot, &request.agent_changes)?;
        verify_saved_config(
            &snapshot,
            SavedConfigExpectation {
                roles: &expected_roles,
                advisor: expected_advisor,
                auto_resume: expected_auto_resume,
                thinking: expected_thinking.as_deref(),
                model_fallback: expected_model_fallback,
                fallback_chains: expected_fallback_chains.as_ref(),
                proxy_providers: expected_proxy_providers.as_deref(),
                disabled_providers: expected_disabled_providers.as_deref(),
                provider_mutation: provider_file_mutation.as_ref(),
            },
        )?;
        let bootstrap = crate::sessions::build_bootstrap(app, &app_settings)?;
        settings_save_attempted = true;
        crate::settings::save_settings(app, &app_settings)?;
        Ok(OmpConfigSaveResult {
            snapshot,
            bootstrap,
        })
    })();

    let result = crate::settings::resolve_transaction(transaction_result, || {
        let mut rollback_errors = config_transaction.rollback();
        if models_file_applied {
            app.state::<ModelCatalogState>().invalidate();
            if let Some(mutation) = provider_file_mutation.as_ref() {
                if let Err(rollback_error) = mutation.rollback() {
                    rollback_errors.push(rollback_error);
                }
            }
            if let Err(rollback_error) = app.state::<ModelCatalogState>().refresh(
                &omp.executable,
                &previous_settings.provider_env,
                false,
                Instant::now(),
                || run_models_refresh_text(&omp.executable, &previous_settings.provider_env),
            ) {
                rollback_errors.push(rollback_error);
            }
        }
        if credentials_changed {
            if let Err(rollback_error) =
                crate::settings::restore_provider_secrets(app, &app_settings, &previous_settings)
            {
                rollback_errors.push(rollback_error);
            }
        }
        if settings_save_attempted {
            if let Err(rollback_error) = crate::settings::save_settings(app, &previous_settings) {
                rollback_errors.push(rollback_error);
            }
        }
        rollback_errors
    })?;
    *transaction.candidate_mut() = app_settings;
    Ok(result)
}

struct SavedConfigExpectation<'a> {
    roles: &'a BTreeMap<String, String>,
    advisor: Option<bool>,
    auto_resume: Option<bool>,
    thinking: Option<&'a str>,
    model_fallback: Option<bool>,
    fallback_chains: Option<&'a BTreeMap<String, Vec<String>>>,
    proxy_providers: Option<&'a [String]>,
    disabled_providers: Option<&'a [String]>,
    provider_mutation: Option<&'a provider_config::ProviderFileMutation>,
}

fn verify_saved_config(
    snapshot: &OmpConfigSnapshot,
    expected: SavedConfigExpectation<'_>,
) -> Result<(), String> {
    let actual_roles = snapshot
        .roles
        .iter()
        .filter(|role| !role.selector.trim().is_empty())
        .map(|role| (role.role.clone(), role.selector.trim().to_owned()))
        .collect::<BTreeMap<_, _>>();
    if &actual_roles != expected.roles {
        return Err("OMP не применил сохранённые роли моделей".to_owned());
    }
    if expected
        .advisor
        .is_some_and(|value| snapshot.advisor_enabled != value)
    {
        return Err("OMP не применил настройку советника".to_owned());
    }
    if expected
        .auto_resume
        .is_some_and(|value| snapshot.auto_resume != value)
    {
        return Err("OMP не применил настройку автопродолжения".to_owned());
    }
    if expected
        .thinking
        .is_some_and(|value| snapshot.default_thinking_level.as_deref() != Some(value))
    {
        return Err("OMP не применил уровень рассуждений".to_owned());
    }
    if expected
        .model_fallback
        .is_some_and(|value| snapshot.model_fallback_enabled != value)
    {
        return Err("OMP не применил включение резервных моделей".to_owned());
    }
    if expected
        .fallback_chains
        .is_some_and(|value| &snapshot.fallback_chains != value)
    {
        return Err("OMP не применил цепочки резервных моделей".to_owned());
    }
    if expected
        .proxy_providers
        .is_some_and(|value| snapshot.proxy_providers != value)
    {
        return Err("OMP Desktop не сохранил proxy-режим провайдеров".to_owned());
    }
    if expected
        .disabled_providers
        .is_some_and(|value| snapshot.disabled_providers != value)
    {
        return Err("OMP не применил состояние провайдеров".to_owned());
    }
    if let Some(mutation) = expected.provider_mutation {
        for (provider, (base_url, api)) in &mutation.added {
            let credential = snapshot
                .credentials
                .iter()
                .find(|credential| credential.provider == *provider)
                .ok_or_else(|| format!("OMP не загрузил добавленный provider `{provider}`"))?;
            if !credential.custom
                || credential.base_url.as_deref() != Some(base_url)
                || credential.api.as_deref() != Some(api)
                || credential.source != "desktop"
            {
                return Err(format!("OMP некорректно загрузил provider `{provider}`"));
            }
        }
        if mutation.removed.iter().any(|provider| {
            snapshot
                .credentials
                .iter()
                .any(|credential| credential.custom && credential.provider == *provider)
        }) {
            return Err("OMP не удалил custom provider".to_owned());
        }
    }
    Ok(())
}

pub fn check_update(app: &AppHandle, app_settings: &AppSettings) -> Result<OmpUpdateInfo, String> {
    let omp = resolve_omp(app, app_settings);
    if omp.version.is_none() {
        return Err(format!("OMP не найден: {}", omp.executable));
    }

    let output = run_omp_text(
        &omp.executable,
        &["update", "--check"],
        &app_settings.provider_env,
        OmpOperation::Update,
    )?;
    Ok(update::normalize_update_info(
        &output,
        omp.version.as_deref(),
    ))
}

// Only the model catalog consumes successful stderr diagnostics. Never expose its text:
// extensions can include credentials that are not present in Desktop's environment map.
fn parse_models_output(
    success: bool,
    stdout: &str,
    stderr: &str,
) -> Result<ModelCatalogOutput, String> {
    if !success {
        return Err("[omp_command_failed] OMP не смог прочитать каталог моделей".to_owned());
    }
    let value: Value = serde_json::from_str(stdout)
        .map_err(|_| "[omp_invalid_json] OMP вернул не-JSON каталог моделей".to_owned())?;
    Ok(ModelCatalogOutput {
        value,
        has_diagnostics: !stderr.trim().is_empty(),
    })
}

// Save/rollback historically accept any successful text refresh, including empty
// output. Keep that contract and its arguments; only retain a diagnostic flag.
fn parse_models_refresh_text_output(
    success: bool,
    stderr: &str,
) -> Result<ModelCatalogOutput, String> {
    if !success {
        return Err("[omp_command_failed] OMP не смог обновить каталог моделей".to_owned());
    }
    Ok(ModelCatalogOutput {
        value: Value::Null,
        has_diagnostics: !stderr.trim().is_empty(),
    })
}

fn run_models_refresh_text(
    executable: &str,
    env_map: &HashMap<String, String>,
) -> Result<ModelCatalogOutput, String> {
    let output = run_omp_command(
        executable,
        &["models", "refresh"],
        env_map,
        OmpOperation::Models,
    )
    .map_err(|error| {
        format!(
            "[{}] Не удалось выполнить обновление каталога OMP",
            error.code()
        )
    })?;
    parse_models_refresh_text_output(
        output.status.success(),
        &String::from_utf8_lossy(&output.stderr),
    )
}

fn run_models_json(
    executable: &str,
    args: &[&str],
    env_map: &HashMap<String, String>,
) -> Result<ModelCatalogOutput, String> {
    let output =
        run_omp_command(executable, args, env_map, OmpOperation::Models).map_err(|error| {
            format!(
                "[{}] Не удалось выполнить чтение каталога OMP",
                error.code()
            )
        })?;
    parse_models_output(
        output.status.success(),
        &String::from_utf8_lossy(&output.stdout),
        &String::from_utf8_lossy(&output.stderr),
    )
}

// A new OMP process reads the local model registry. Do not run discovery or use
// Desktop's last snapshot for a write decision.
pub(crate) fn read_local_catalog(
    executable: &str,
    env: &HashMap<String, String>,
) -> Result<Value, String> {
    let output = run_models_json(executable, &["models", "--json", "--kind", "all"], env)?;
    if output.has_diagnostics {
        return Err(
            "OMP вернул предупреждение при чтении каталога. Изменение нельзя проверить.".to_owned(),
        );
    }
    Ok(output.value)
}

fn resolve_model_catalog<F>(
    refreshed: Result<ModelCatalogRefresh, String>,
    fallback: F,
) -> Result<(Value, Option<String>, bool), String>
where
    F: FnOnce() -> Result<ModelCatalogOutput, String>,
{
    match refreshed {
        Ok(ModelCatalogRefresh {
            value: Some(value),
            has_diagnostics,
        }) => Ok((value, None, has_diagnostics)),
        Ok(_) => {
            // The state-aware listing supplies the current flag. Do not OR in an
            // older refresh snapshot after a concurrent clean refresh cleared it.
            let output = fallback()?;
            Ok((output.value, None, output.has_diagnostics))
        }
        Err(error) => {
            let output = fallback()?;
            Ok((output.value, Some(error), output.has_diagnostics))
        }
    }
}

fn confirmed_catalog_refresh(result: &Result<ModelCatalogRefresh, String>) -> bool {
    matches!(
        result,
        Ok(ModelCatalogRefresh {
            value: Some(_),
            has_diagnostics: false,
        })
    )
}

fn load_models(
    executable: &str,
    env_map: &HashMap<String, String>,
    catalog: &ModelCatalogState,
    force: bool,
) -> Result<ModelCatalogSnapshot, String> {
    let refreshed = catalog.refresh(executable, env_map, force, Instant::now(), || {
        run_models_json(
            executable,
            &["models", "refresh", "--json", "--kind", "all"],
            env_map,
        )
    });
    let forced_refresh_confirmed = force && confirmed_catalog_refresh(&refreshed);
    let (value, refresh_error, has_diagnostics) = resolve_model_catalog(refreshed, || {
        catalog.list(executable, env_map, || {
            run_models_json(executable, &["models", "--json", "--kind", "all"], env_map)
        })
    })?;
    let models = value
        .get("models")
        .and_then(Value::as_array)
        .ok_or_else(|| "[omp_invalid_json] OMP не вернул массив models".to_owned())?;

    Ok(ModelCatalogSnapshot {
        models: models.iter().filter_map(parse_model).collect(),
        forced_refresh_confirmed,
        refresh_error,
        has_diagnostics,
    })
}

fn parse_model(model: &Value) -> Option<OmpModelInfo> {
    let provider = model.get("provider")?.as_str()?.to_owned();
    let id = model.get("id")?.as_str()?.to_owned();
    let selector = model
        .get("selector")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| format!("{provider}/{id}"));
    let name = model
        .get("name")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| id.clone());
    let thinking = model
        .get("thinking")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    Some(OmpModelInfo {
        provider,
        id,
        selector,
        name,
        kind: model
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or("chat")
            .to_owned(),
        kind_reported: model.get("kind").and_then(Value::as_str).is_some(),
        available: true,
        status: "ok".to_owned(),
        detail: None,
        thinking,
        context_window: model.get("contextWindow").and_then(Value::as_u64),
        max_tokens: model.get("maxTokens").and_then(Value::as_u64),
        reasoning: model.get("reasoning").and_then(Value::as_bool),
        input: model
            .get("input")
            .and_then(Value::as_array)
            .and_then(|items| {
                items
                    .iter()
                    .map(|item| item.as_str().map(str::to_owned))
                    .collect()
            }),
        cost: model.get("cost").filter(|cost| cost.is_object()).cloned(),
        pricing_status: model
            .get("pricingStatus")
            .and_then(Value::as_str)
            .map(str::to_owned),
    })
}

fn load_usage(
    executable: &str,
    env_map: &HashMap<String, String>,
    config: &Value,
    disabled_providers: &BTreeSet<String>,
) -> Result<UsageSnapshot, String> {
    let value = run_omp_json(
        executable,
        &["usage", "--json"],
        env_map,
        OmpOperation::Usage,
    )?;
    Ok(parse_usage_snapshot_with_reserve(
        &value,
        codex_global_reserve(config),
        disabled_providers,
    ))
}

#[derive(Default)]
struct UsageSnapshot {
    providers: UsageMap,
    accounts: Vec<OmpAccountUsageInfo>,
    observed_at: Option<u64>,
}

type UsageMap = HashMap<String, ProviderUsage>;

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
enum ModelFamily {
    Google,
    Anthropic,
    AnthropicOpus,
    AnthropicSonnet,
    AnthropicFable,
    AnthropicMythos,
    OpenAi,
    OpenAiSpark,
    General,
}

// Existing synthetic fixtures use the stock default (usage-aware fallback off).
// Production always receives the effective, already-read config list above.
#[cfg(test)]
fn parse_usage_snapshot(value: &Value) -> UsageSnapshot {
    parse_usage_snapshot_with_reserve(value, CodexGlobalReserve::Inactive, &BTreeSet::new())
}

#[cfg(test)]
fn parse_usage_snapshot_at(value: &Value, now: Option<u64>) -> UsageSnapshot {
    parse_usage_snapshot_at_with_reserve(value, now, CodexGlobalReserve::Inactive)
}

fn parse_usage_snapshot_with_reserve(
    value: &Value,
    reserve: CodexGlobalReserve,
    disabled_providers: &BTreeSet<String>,
) -> UsageSnapshot {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|duration| u64::try_from(duration.as_millis()).ok());
    parse_usage_snapshot_at_with_policy(value, now, reserve, disabled_providers)
}

#[cfg(test)]
fn parse_usage_snapshot_at_with_reserve(
    value: &Value,
    now: Option<u64>,
    reserve: CodexGlobalReserve,
) -> UsageSnapshot {
    parse_usage_snapshot_at_with_policy(value, now, reserve, &BTreeSet::new())
}

fn parse_usage_snapshot_at_with_policy(
    value: &Value,
    now: Option<u64>,
    reserve: CodexGlobalReserve,
    disabled_providers: &BTreeSet<String>,
) -> UsageSnapshot {
    let authorities = codex_report_authorities(value, now, reserve);
    let mut providers = parse_usage_reports(value, &authorities, None);
    let mut accounts = parse_usage_accounts(value, &authorities, None);
    apply_account_routing_to_usage(&mut providers, &accounts);
    for provider in ["stencil", "zai"] {
        if !disabled_providers.contains(provider) {
            apply_scoped_chat_estimate(
                provider,
                value,
                now,
                reserve,
                &mut providers,
                &mut accounts,
            );
        }
    }
    // A provider summary is also the legacy fallback for unidentified model
    // families. Preserve that estimate rather than accidentally extending
    // ordinary chat authority to an unclassified model. No second CLI read.
    if authorities
        .iter()
        .any(|authority| *authority != CodexChatAuthority::Baseline)
    {
        let filter = Some("openai-codex");
        let mut baseline = parse_usage_reports(value, &[], filter);
        let baseline_accounts = parse_usage_accounts(value, &[], filter);
        apply_account_routing_to_usage(&mut baseline, &baseline_accounts);
        if let (Some(baseline), Some(current)) = (
            baseline.get("openai-codex"),
            providers.get_mut("openai-codex"),
        ) {
            current.unclassified_model_status = Some(
                baseline
                    .families
                    .get(&ModelFamily::General)
                    .cloned()
                    .unwrap_or_else(|| summarize_provider_usage(baseline)),
            );
        }
    }
    UsageSnapshot {
        providers,
        accounts,
        observed_at: value.get("generatedAt").and_then(Value::as_u64),
    }
}

fn parse_account_limits(report: &Value) -> Vec<OmpAccountLimitInfo> {
    report
        .get("limits")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|limit| {
            let id = limit.get("id")?.as_str()?.to_owned();
            let label = limit
                .get("label")
                .and_then(Value::as_str)
                .unwrap_or(&id)
                .to_owned();
            let used_fraction = limit_used_fraction(limit);
            let status = limit
                .get("status")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .unwrap_or_else(|| {
                    if used_fraction.is_some_and(|used| used >= 0.999) {
                        "exhausted".to_owned()
                    } else if used_fraction.is_some_and(|used| used >= 0.8) {
                        "warning".to_owned()
                    } else {
                        "ok".to_owned()
                    }
                });
            Some(OmpAccountLimitInfo {
                id,
                label,
                status,
                used_percent: used_fraction.map(|used| used.clamp(0.0, 1.0) * 100.0),
                window_label: limit
                    .pointer("/window/label")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                resets_at: limit.pointer("/window/resetsAt").and_then(Value::as_u64),
            })
        })
        .collect()
}

fn parse_usage_accounts(
    value: &Value,
    authorities: &[CodexChatAuthority],
    provider_filter: Option<&str>,
) -> Vec<OmpAccountUsageInfo> {
    let mut accounts = Vec::new();
    let mut seen = BTreeSet::new();
    let included_provider = |report: &Value| {
        provider_filter.is_none_or(|provider| {
            report
                .get("provider")
                .and_then(Value::as_str)
                .map(str::trim)
                == Some(provider)
        })
    };

    if let Some(reports) = value.get("reports").and_then(Value::as_array) {
        for (index, report) in reports.iter().enumerate() {
            if !included_provider(report) {
                continue;
            }
            let authority = authorities.get(index).copied().unwrap_or_default();
            if let Some(account) = parse_usage_report_account(report, index, authority) {
                if seen.insert(account.id.clone()) {
                    accounts.push(account);
                }
            }
        }
    }
    if let Some(missing) = value.get("accountsWithoutUsage").and_then(Value::as_array) {
        for (index, account) in missing.iter().enumerate() {
            if !included_provider(account) {
                continue;
            }
            if let Some(account) = parse_unreported_account(account, index) {
                if seen.insert(account.id.clone()) {
                    accounts.push(account);
                }
            }
        }
    }
    if let Some(disabled) = value.get("disabledCredentials").and_then(Value::as_array) {
        for (index, credential) in disabled.iter().enumerate() {
            if !included_provider(credential) {
                continue;
            }
            if let Some(account) = parse_disabled_account(credential, index) {
                if seen.insert(account.id.clone()) {
                    accounts.push(account);
                }
            }
        }
    }

    accounts.sort_by(|left, right| {
        left.provider
            .cmp(&right.provider)
            .then_with(|| left.label.cmp(&right.label))
    });
    accounts
}

// Keep the provider's decimal digits, without an f64 conversion or an
// unbounded string from a CLI response. An unknown balance is not zero.
fn exact_credit_balance(balance: &str) -> Option<String> {
    if balance.is_empty() || balance.len() > 128 {
        return None;
    }
    let digits = balance.strip_prefix('-').unwrap_or(balance);
    let valid_part =
        |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
    let valid = match digits.split_once('.') {
        Some((whole, fraction)) => valid_part(whole) && valid_part(fraction),
        None => valid_part(digits),
    };
    valid.then(|| balance.to_owned())
}

fn is_codex_usage_report(provider: &str, report: &Value) -> bool {
    provider == "openai-codex"
        && report.get("provider").and_then(Value::as_str) == Some("openai-codex")
        && ["credentialType", "type"].into_iter().all(|key| {
            report
                .get(key)
                .is_none_or(|value| value.as_str() == Some("oauth"))
        })
}

fn parse_account_credits(provider: &str, report: &Value) -> Option<OmpAccountCreditsInfo> {
    // OMP 19.8.16 normalizes purchased usage credits for its Codex OAuth
    // reports. Do not interpret another provider's or an API key's balance.
    if !is_codex_usage_report(provider, report) {
        return None;
    }
    let credits = report.get("credits")?.as_object()?;
    let unit = credits.get("unit")?.as_str()?;
    let funding = credits.get("funding")?.as_str()?;
    if unit != "credits" || !matches!(funding, "included" | "credits" | "blocked" | "unknown") {
        return None;
    }
    // Optional booleans are absent when the provider did not decide them;
    // preserve a reported false. Reject malformed known fields, never pass raw.
    let flag = |name: &str| match credits.get(name) {
        Some(value) => value.as_bool().map(Some),
        None => Some(None),
    };
    let balance = match credits.get("balance")? {
        Value::String(balance) => exact_credit_balance(balance),
        Value::Null => None,
        _ => return None,
    };
    Some(OmpAccountCreditsInfo {
        balance,
        unit: unit.to_owned(),
        funding: funding.to_owned(),
        has_credits: flag("hasCredits")?,
        unlimited: flag("unlimited")?,
        overage_limit_reached: flag("overageLimitReached")?,
        spend_cap_reached: flag("spendCapReached")?,
        included_usage_allowed: flag("includedUsageAllowed")?,
        age_unverified: codex_credit_age_unverified(report).then_some(true),
    })
}

fn parse_usage_report_account(
    value: &Value,
    index: usize,
    authority: CodexChatAuthority,
) -> Option<OmpAccountUsageInfo> {
    let provider = value.get("provider")?.as_str()?.trim().to_owned();
    if provider.is_empty() {
        return None;
    }
    let identity = usage_account_identity(value, index);
    let id = usage_account_id(&provider, &identity);
    let limits = parse_account_limits(value);
    let mut credits = parse_account_credits(&provider, value);
    // Keep the balance and reported flags even when the claimed funding source
    // contradicts the meter or another report for the same account.
    if let Some(credits) = credits.as_mut() {
        if matches!(
            authority,
            CodexChatAuthority::Denied | CodexChatAuthority::UnverifiedFunding
        ) && matches!(credits.funding.as_str(), "included" | "credits")
        {
            credits.funding = "unknown".to_owned();
        }
    }
    let routes = routes_from_usage_report(&provider, value, authority);
    let has_limits = !limits.is_empty();
    let routing_eligible = has_limits && routes.iter().any(|route| route.routing_eligible);
    let status = if !has_limits {
        "unknown"
    } else if !routing_eligible {
        if routes.iter().any(|route| route.status == "unavailable") {
            "unavailable"
        } else {
            "exhausted"
        }
    } else if routes
        .iter()
        .any(|route| route.status != "ready" || !route.routing_eligible)
    {
        "limited"
    } else {
        "ready"
    };

    Some(OmpAccountUsageInfo {
        id: id.clone(),
        provider,
        credential_type: usage_credential_type(value),
        label: usage_account_label(value, &id),
        status: status.to_owned(),
        configured: true,
        reporting: has_limits,
        status_reason: (!has_limits).then(|| "usage limits were not reported".to_owned()),
        routing_eligible,
        routing_evidence: if has_limits { "usage" } else { "unknown" }.to_owned(),
        routes,
        limits,
        credits,
        fetched_at: value.get("fetchedAt").and_then(Value::as_u64),
    })
}

fn parse_unreported_account(value: &Value, index: usize) -> Option<OmpAccountUsageInfo> {
    let provider = value.get("provider")?.as_str()?.trim().to_owned();
    if provider.is_empty() {
        return None;
    }
    let identity = usage_account_identity(value, index);
    let id = usage_account_id(&provider, &identity);
    Some(OmpAccountUsageInfo {
        id: id.clone(),
        provider,
        credential_type: usage_credential_type(value),
        label: usage_account_label(value, &id),
        status: "unknown".to_owned(),
        configured: true,
        reporting: false,
        status_reason: Some("usage limits were not reported".to_owned()),
        routing_eligible: false,
        routing_evidence: "unknown".to_owned(),
        routes: Vec::new(),
        limits: Vec::new(),
        credits: None,
        fetched_at: None,
    })
}

fn parse_disabled_account(value: &Value, index: usize) -> Option<OmpAccountUsageInfo> {
    let provider = value.get("provider")?.as_str()?.trim().to_owned();
    if provider.is_empty() || provider.starts_with("mcp_oauth:") {
        return None;
    }
    let identity = usage_account_identity(value, index);
    let id = usage_account_id(&provider, &identity);
    Some(OmpAccountUsageInfo {
        id: id.clone(),
        provider,
        credential_type: usage_credential_type(value),
        label: usage_account_label(value, &id),
        status: "disabled".to_owned(),
        configured: false,
        reporting: false,
        status_reason: Some("credential disabled; sign in again".to_owned()),
        routing_eligible: false,
        routing_evidence: "reported".to_owned(),
        routes: Vec::new(),
        limits: Vec::new(),
        credits: None,
        fetched_at: None,
    })
}

fn routes_from_usage_report(
    provider: &str,
    report: &Value,
    authority: CodexChatAuthority,
) -> Vec<OmpAccountRouteInfo> {
    let mut families = HashMap::<ModelFamily, UsageStatus>::new();
    if let Some(limits) = report.get("limits").and_then(Value::as_array) {
        for limit in limits {
            let family = usage_family(provider, limit);
            let Some(candidate) = routing_usage_status(report, limit, authority) else {
                continue;
            };
            families
                .entry(family)
                .and_modify(|current| {
                    if usage_severity(&candidate) > usage_severity(current) {
                        *current = candidate.clone();
                    }
                })
                .or_insert(candidate);
        }
    }
    if families.is_empty() {
        return Vec::new();
    }

    let mut routes = families
        .into_iter()
        .map(|(family, status)| OmpAccountRouteInfo {
            id: usage_route_id(family).to_owned(),
            label: family.label().to_owned(),
            status: match status.status.as_str() {
                "ok" => "ready".to_owned(),
                "limited" => "limited".to_owned(),
                "unavailable" => "unavailable".to_owned(),
                _ => "exhausted".to_owned(),
            },
            routing_eligible: status.available,
        })
        .collect::<Vec<_>>();
    routes.sort_by(|left, right| left.id.cmp(&right.id));
    routes
}

fn usage_route_id(family: ModelFamily) -> &'static str {
    match family {
        ModelFamily::Google => "counter:google",
        ModelFamily::Anthropic => "counter:anthropic",
        ModelFamily::AnthropicOpus => "counter:anthropic-opus",
        ModelFamily::AnthropicSonnet => "counter:anthropic-sonnet",
        ModelFamily::AnthropicFable => "counter:anthropic-fable",
        ModelFamily::AnthropicMythos => "counter:anthropic-mythos",
        ModelFamily::OpenAi => "counter:openai",
        ModelFamily::OpenAiSpark => "counter:openai-spark",
        ModelFamily::General => "general",
    }
}

fn identity_string<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .or_else(|| value.get("metadata").and_then(|metadata| metadata.get(key)))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|identity| !identity.is_empty())
}

fn usage_account_identity(value: &Value, index: usize) -> String {
    let mut identity = [
        "accountKey",
        "accountId",
        "projectId",
        "email",
        "enterpriseUrl",
    ]
    .into_iter()
    .find_map(|key| identity_string(value, key).map(|value| format!("{key}:{value}")));
    if identity.is_none() {
        if let Some(limits) = value.get("limits").and_then(Value::as_array) {
            'limits: for limit in limits {
                for key in ["accountId", "projectId"] {
                    if let Some(scoped) = limit
                        .get("scope")
                        .and_then(|scope| scope.get(key))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|scoped| !scoped.is_empty())
                    {
                        identity = Some(format!("{key}:{scoped}"));
                        break 'limits;
                    }
                }
            }
        }
    }
    let organization =
        identity_string(value, "orgId").or_else(|| identity_string(value, "orgName"));
    if let Some(organization) = organization {
        let identity = identity.get_or_insert_with(String::new);
        if !identity.is_empty() {
            identity.push('|');
        }
        identity.push_str("org:");
        identity.push_str(organization);
    }
    if let Some(identity) = identity.filter(|identity| !identity.is_empty()) {
        return identity;
    }
    if let Some(id) = value.get("id") {
        if let Some(id) = id.as_str() {
            return format!("id:{id}");
        }
        if let Some(id) = id.as_u64() {
            return format!("id:{id}");
        }
    }
    format!("row:{index}")
}

fn usage_account_id(provider: &str, identity: &str) -> String {
    let mut hash = 0xcbf29ce484222325_u64;
    for byte in provider
        .bytes()
        .chain(std::iter::once(0))
        .chain(identity.bytes())
    {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("usage-{hash:016x}")
}

fn usage_account_label(value: &Value, id: &str) -> String {
    let email = identity_string(value, "email");
    let primary = email
        .or_else(|| identity_string(value, "accountId"))
        .or_else(|| identity_string(value, "projectId"))
        .or_else(|| identity_string(value, "enterpriseUrl"));
    let organization =
        identity_string(value, "orgName").or_else(|| identity_string(value, "orgId"));
    let suffix = id.strip_prefix("usage-").unwrap_or(id);
    let suffix = suffix.get(..8).unwrap_or(suffix);
    let masked = email
        .map(mask_email)
        .or_else(|| primary.map(mask_identifier))
        .or_else(|| {
            value
                .get("provider")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .unwrap_or_else(|| "account".to_owned());
    let mut parts = vec![masked];
    if let Some(organization) = organization.filter(|organization| Some(*organization) != primary) {
        parts.push(mask_identifier(organization));
    }
    parts.push(suffix.to_owned());
    parts.join(" · ")
}

fn mask_email(email: &str) -> String {
    let Some((local, domain)) = email.split_once('@') else {
        return mask_identifier(email);
    };
    let prefix = local.chars().take(3).collect::<String>();
    format!("{prefix}***@{domain}")
}

fn mask_identifier(value: &str) -> String {
    let prefix = value.chars().take(2).collect::<String>();
    format!("{prefix}*")
}

fn usage_credential_type(value: &Value) -> String {
    match value
        .get("credentialType")
        .or_else(|| value.get("type"))
        .and_then(Value::as_str)
    {
        Some("api_key" | "api-key") => "api_key".to_owned(),
        Some("oauth") => "oauth".to_owned(),
        _ => "unknown".to_owned(),
    }
}

fn route_family(provider: &str, route: &OmpAccountRouteInfo) -> Option<ModelFamily> {
    let value = format!("{} {}", route.id, route.label).to_ascii_lowercase();
    if value.contains("model-policy:") {
        return None;
    }
    if provider == "anthropic" {
        if let Some(family) = anthropic_tier_family(&value) {
            return Some(family);
        }
    }
    if value.contains("spark") {
        Some(ModelFamily::OpenAiSpark)
    } else if value.contains("anthropic") || value.contains("claude") {
        Some(ModelFamily::Anthropic)
    } else if value.contains("openai") || value.contains("chat") || value.contains("gpt") {
        Some(ModelFamily::OpenAi)
    } else if value.contains("google") || value.contains("gemini") {
        Some(ModelFamily::Google)
    } else {
        Some(ModelFamily::General)
    }
}

fn usage_status_from_route(route: &OmpAccountRouteInfo) -> UsageStatus {
    let status = match route.status.as_str() {
        "ready" => "ok",
        "limited" => "limited",
        "auth-error" => "auth-error",
        "unavailable" => "unavailable",
        "blocked" | "exhausted" => "exhausted",
        _ if route.routing_eligible => "limited",
        _ => "exhausted",
    };
    UsageStatus {
        available: route.routing_eligible,
        status: status.to_owned(),
        detail: Some(route.label.clone()),
    }
}

fn usage_status_from_account(account: &OmpAccountUsageInfo) -> UsageStatus {
    let status = if account.status == "auth-error" || account.status == "disabled" {
        "auth-error"
    } else if account.routing_eligible {
        "ok"
    } else if account.status == "unavailable" {
        "unavailable"
    } else {
        "exhausted"
    };
    UsageStatus {
        available: account.routing_eligible,
        status: status.to_owned(),
        detail: None,
    }
}

fn account_route_status_for_family(
    routes: &HashMap<ModelFamily, UsageStatus>,
    family: ModelFamily,
) -> Option<UsageStatus> {
    account_status_for_family(routes, family).or_else(|| routes.get(&ModelFamily::General).cloned())
}

fn apply_account_routing_to_usage(usage: &mut UsageMap, accounts: &[OmpAccountUsageInfo]) {
    let mut by_provider = HashMap::<String, Vec<&OmpAccountUsageInfo>>::new();
    for account in accounts {
        if account.routing_evidence == "unknown" {
            continue;
        }
        by_provider
            .entry(account.provider.clone())
            .or_default()
            .push(account);
    }

    for (provider, provider_accounts) in by_provider {
        let account_routes = provider_accounts
            .iter()
            .map(|account| {
                let mut routes = HashMap::<ModelFamily, UsageStatus>::new();
                for route in &account.routes {
                    let Some(family) = route_family(&provider, route) else {
                        continue;
                    };
                    let candidate = usage_status_from_route(route);
                    routes
                        .entry(family)
                        .and_modify(|current| {
                            if usage_severity(&candidate) > usage_severity(current) {
                                *current = candidate.clone();
                            }
                        })
                        .or_insert(candidate);
                }
                if routes.is_empty() {
                    routes.insert(ModelFamily::General, usage_status_from_account(account));
                }
                routes
            })
            .collect::<Vec<_>>();

        let provider_usage = usage.entry(provider).or_default();
        let mut family_keys = provider_usage.families.keys().copied().collect::<Vec<_>>();
        for routes in &account_routes {
            for family in routes.keys().copied() {
                if !family_keys.contains(&family) {
                    family_keys.push(family);
                }
            }
        }
        if family_keys
            .iter()
            .any(|family| *family != ModelFamily::General)
        {
            family_keys.retain(|family| *family != ModelFamily::General);
        }

        for family in family_keys {
            let statuses = account_routes
                .iter()
                .filter_map(|routes| account_route_status_for_family(routes, family))
                .collect::<Vec<_>>();
            if !statuses.is_empty() {
                provider_usage
                    .families
                    .insert(family, aggregate_account_statuses(family, &statuses));
            }
        }
    }
}

// OMP 19.9.0 Stencil windowLimit publishes exactly the shared 5h/7d
// budget plus a separately metered 30d media row. Auth reserve explicitly
// excludes the latter for chat. Keep its raw counter and the old media-model
// estimate; do not generalize this contract to other providers or model kinds.
fn stencil_chat_status(
    report: &Value,
    now: Option<u64>,
    reserve: CodexGlobalReserve,
) -> Option<UsageStatus> {
    if report.get("provider").and_then(Value::as_str) != Some("stencil")
        || !codex_fresh_report(report, now)
        || !codex_report_identity_consistent(report)
        || codex_credit_age_unverified(report)
        || (identity_string(report, "accountId").is_none()
            && identity_string(report, "email").is_none())
        || report
            .get("email")
            .zip(report.pointer("/metadata/email"))
            .is_some_and(|(top, metadata)| top.as_str() != metadata.as_str())
        || report
            .pointer("/metadata/planStatus")
            .is_some_and(|status| status.as_str() != Some("active"))
        || ["allowed", "limitReached"].into_iter().any(|key| {
            report.get(key).is_some()
                || report
                    .get("metadata")
                    .and_then(|metadata| metadata.get(key))
                    .is_some()
        })
    {
        return None;
    }
    let fetched_at = report.get("fetchedAt")?.as_u64()?;
    let now = now?;
    // Header ingestion can merge fresh gauges into older unmatched windows
    // and advance the whole report timestamp. A later ETag revalidation
    // explicitly refreshes that report (Stencil returns it for HTTP 304).
    if report
        .pointer("/metadata/headersUpdatedAt")
        .is_some_and(|updated| {
            updated
                .as_u64()
                .is_none_or(|updated| updated == 0 || updated >= fetched_at)
                || report
                    .pointer("/metadata/etag")
                    .and_then(Value::as_str)
                    .is_none_or(|etag| etag.trim().is_empty())
        })
    {
        return None;
    }
    let limits = report.get("limits")?.as_array()?;
    if limits.len() != 3 {
        return None;
    }
    let mut seen = BTreeSet::new();
    let mut chat_limits = Vec::new();
    let mut media = None;
    let mut media_exhausted = false;
    for limit in limits {
        let id = limit.get("id")?.as_str()?;
        let (window, duration, is_media) = match id {
            "stencil:5h" => ("5h", 5 * 3_600_000_u64, false),
            "stencil:7d" => ("7d", 7 * 86_400_000_u64, false),
            "stencil:30d" => ("30d", 30 * 86_400_000_u64, true),
            _ => return None,
        };
        let scope = limit.get("scope")?.as_object()?;
        let expected_label = if is_media {
            "omp pass media"
        } else {
            "omp pass"
        };
        let scope_matches = if is_media {
            scope.get("tier").and_then(Value::as_str) == Some("media")
                && !scope.contains_key("shared")
        } else {
            scope.get("shared").and_then(Value::as_bool) == Some(true)
                && !scope.contains_key("tier")
        };
        if !seen.insert(id)
            || scope.len() != 3
            || !scope_matches
            || scope.get("provider").and_then(Value::as_str) != Some("stencil")
            || scope.get("windowId").and_then(Value::as_str) != Some(window)
            || limit.pointer("/window/id").and_then(Value::as_str) != Some(window)
            || limit.pointer("/window/durationMs").and_then(Value::as_u64) != Some(duration)
            || limit.pointer("/window/resetsAt").is_some_and(|reset| {
                reset
                    .as_u64()
                    .is_none_or(|reset| reset == 0 || (fetched_at < reset && reset <= now))
            })
            || limit.get("label").and_then(Value::as_str) != Some(expected_label)
            || limit.pointer("/amount/unit").and_then(Value::as_str) != Some("percent")
            || !matches!(
                limit.get("status").and_then(Value::as_str),
                Some("ok" | "warning" | "exhausted")
            )
        {
            return None;
        }
        // windowLimit emits consistent percentages (and may report >100% for
        // a genuinely exhausted budget). Contradictory raw amounts cannot grant
        // a new chat availability estimate.
        let fraction = limit.pointer("/amount/usedFraction")?.as_f64()?;
        let percent = fraction * 100.0;
        let matches_amount = |key: &str, expected: f64| {
            limit
                .get("amount")
                .and_then(|amount| amount.get(key))
                .and_then(Value::as_f64)
                .is_some_and(|value| value.is_finite() && (value - expected).abs() <= 1e-8)
        };
        if !fraction.is_finite()
            || fraction < 0.0
            || !percent.is_finite()
            || !matches_amount("used", percent)
            || !matches_amount("limit", 100.0)
            || !matches_amount("remaining", (100.0 - percent).max(0.0))
            || !matches_amount("remainingFraction", (1.0 - fraction).max(0.0))
        {
            return None;
        }
        if is_media {
            media_exhausted = limit.get("status").and_then(Value::as_str) == Some("exhausted");
            media = Some(usage_status_from_limit(limit));
        } else {
            chat_limits.push(limit);
        }
    }
    let media = media?;
    if chat_limits.len() != 2 {
        return None;
    }
    let chat = chat_limits
        .iter()
        .copied()
        .map(usage_status_from_limit)
        .max_by_key(usage_severity)?;
    // Only remove the excess severity caused by the separate media counter.
    // No new authority from a missing, exhausted or otherwise unknown chat pool.
    if !chat.available || usage_severity(&chat) >= usage_severity(&media) {
        return None;
    }
    // A present account policy describes only the shared windows. Require
    // agreement with their raw remaining percentage before new relief (OMP
    // rounds policy.remainingPct to one decimal place).
    let max_used = chat_limits.iter().try_fold(0.0_f64, |max_used, limit| {
        codex_raw_fraction(limit).map(|used| max_used.max(used))
    })?;
    let remaining = 1.0 - max_used;
    if let Some(policy) = report.get("policy") {
        let margin = reserve_pct(policy.get("reservePct"))?;
        let reported = reserve_pct(policy.get("remainingPct"))?;
        if policy.get("state").and_then(Value::as_str) != Some("eligible")
            || !matches!(
                policy.get("reserveSource").and_then(Value::as_str),
                Some("global" | "override")
            )
            || (reported - remaining * 100.0).abs() > 0.05 + 1e-8
            || remaining <= margin / 100.0 + 1e-9
            || policy.get("scopedExhausted").is_some_and(|scoped| {
                !media_exhausted
                    || !scoped
                        .as_array()
                        .is_some_and(|ids| ids.len() == 1 && ids[0].as_str() == Some("stencil:30d"))
            })
        {
            return None;
        }
    }
    // Use the effective reserve already read for this snapshot, not another
    // query or a new interpretation of the Stencil plan's entitlements.
    let reserve_compatible = match reserve {
        CodexGlobalReserve::Inactive => true,
        _ => codex_reserve_compatible(report, &chat_limits, &[], reserve),
    };
    reserve_compatible.then_some(chat)
}

// OMP 19.9.2 marks only the monthly Zread feature as a separate requests
// budget. Require the exact normalized feature and healthy shared 5h/weekly
// windows; never infer scopes from labels or GLM model names.
fn zai_chat_status(
    report: &Value,
    now: Option<u64>,
    reserve: CodexGlobalReserve,
) -> Option<UsageStatus> {
    const FEATURE: &str = "zai:features:zread:1mo";
    if report.get("provider")?.as_str()? != "zai"
        || !codex_fresh_report(report, now)
        || [
            "headersUpdatedAt",
            "credentialIds",
            "meterStates",
            "credits",
            "limitReached",
            "allowed",
            "disabled",
            "usageAuthRejected",
            "error",
            "planStatus",
        ]
        .iter()
        .any(|key| {
            report.get(*key).is_some() || report.get("metadata").and_then(|m| m.get(*key)).is_some()
        })
        || !["type", "credentialType"].iter().all(|key| {
            report
                .get(*key)
                .is_none_or(|v| matches!(v.as_str(), Some("api_key" | "oauth")))
        })
        || report
            .get("type")
            .zip(report.get("credentialType"))
            .is_some_and(|(a, b)| a != b)
    {
        return None;
    }
    let now = now?;
    let mut ids = BTreeSet::new();
    let mut shared = Vec::new();
    let mut binding_remaining = 1.0_f64;
    for row in report.get("limits")?.as_array()? {
        let id = row.get("id")?.as_str()?;
        let scope = row.get("scope")?.as_object()?;
        let window = scope.get("windowId")?.as_str()?;
        let (wlabel, duration) = match window {
            "5h" => ("5 Hours", 18_000_000_u64),
            "1w" => ("Weekly", 604_800_000),
            "1mo" => ("Monthly", 2_592_000_000),
            _ => return None,
        };
        let feature = id == FEATURE;
        let unit = row.pointer("/amount/unit")?.as_str()?;
        let label = match (id.strip_prefix("zai:")?.rsplit_once(':')?, unit) {
            (("features:zread", "1mo"), "requests") => "ZAI Zread Quota".to_owned(),
            (("tokens", w), "tokens") if w == window => format!("ZAI {wlabel} Token Quota"),
            (("credits", w), "credits" | "percent") if w == window => {
                format!("ZAI {wlabel} Credit Quota")
            }
            (("requests", w), "requests") if w == window => "ZAI Request Quota".to_owned(),
            _ => return None,
        };
        if !ids.insert(id)
            || (feature && window != "1mo")
            || scope.len() != if feature { 4 } else { 3 }
            || scope.get("provider")?.as_str()? != "zai"
            || scope.get("shared")?.as_bool()? == feature
            || (feature && scope.get("tier")?.as_str()? != "zread")
            || row.get("label")?.as_str()? != label
            || row.pointer("/window/id")?.as_str()? != window
            || row.pointer("/window/durationMs")?.as_u64()? != duration
            || row
                .pointer("/window/resetsAt")
                .is_some_and(|v| v.as_u64().is_none_or(|reset| reset <= now))
        {
            return None;
        }
        let fraction = codex_raw_fraction(row)?;
        let remaining = row.pointer("/amount/remainingFraction")?.as_f64()?;
        let expected = if fraction == 1.0 {
            "exhausted"
        } else if fraction >= 0.9 {
            "warning"
        } else {
            "ok"
        };
        if (remaining - (1.0 - fraction)).abs() > 1e-8
            || row.get("status")?.as_str()? != expected
            || (feature && fraction != 1.0)
        {
            return None;
        }
        // Absolute fields are optional (token windows often carry just
        // percentages). If supplied, reject malformed or contradictory data.
        let amount = row.get("amount")?;
        let mut counts = [None; 3];
        for (i, key) in ["used", "limit", "remaining"].into_iter().enumerate() {
            if let Some(value) = amount.get(key) {
                let v = value.as_f64()?;
                if !v.is_finite() || v < 0.0 || unit == "percent" {
                    return None;
                }
                counts[i] = Some(v);
            }
        }
        let [used, limit, left] = counts;
        // The released GLM credit fixture stores raw remaining one credit
        // below limit - used, while its normalized remainingFraction comes
        // from the exact used/limit ratio. Accept that direction and amount
        // only, and use the smaller remaining budget for the reserve decision.
        let mut row_remaining = remaining;
        let mut exact_credit_amount = false;
        if let ("credits", Some(u), Some(n), Some(r)) = (unit, used, limit, left) {
            if n <= 0.0 || u >= n || r <= 0.0 {
                return None;
            }
            // serde_json can decode the shortest JS decimal one ULP away
            // from the computed f64 ratio (e.g. 1438/12000). Permit only
            // that representation difference, never a quota tolerance.
            let exact_fraction = u / n;
            let exact_remaining = 1.0 - exact_fraction;
            if fraction.to_bits().abs_diff(exact_fraction.to_bits()) > 1
                || remaining.to_bits().abs_diff(exact_remaining.to_bits()) > 1
            {
                return None;
            }
            let complement = n - u;
            let one_less = [u, n, r]
                .iter()
                .all(|v| v.fract() == 0.0 && *v <= 9_007_199_254_740_991.0)
                && complement - r == 1.0;
            if r != complement && !one_less {
                return None;
            }
            row_remaining = row_remaining.min(exact_remaining).min(r / n);
            exact_credit_amount = true;
        }
        if left == Some(0.0) && fraction < 1.0
            || used == Some(0.0) && fraction == 1.0
            || left.is_some_and(|left| left > 0.0 && fraction == 1.0)
            || limit.is_some_and(|n| {
                n <= 0.0
                    || used.is_some_and(|u| ((u / n).min(1.0) - fraction).abs() > 1e-8)
                    || (!exact_credit_amount
                        && left.is_some_and(|r| (r / n - remaining).abs() > 1e-8))
            })
        {
            return None;
        }
        if !feature {
            shared.push(row);
            binding_remaining = binding_remaining.min(row_remaining);
        }
    }
    if !ids.contains(FEATURE) {
        return None;
    }
    // Guard against incomplete snapshots. The audited GLM model pool has
    // both the five-hour and weekly binding windows in the same report.
    if !["5h", "1w"].iter().all(|w| {
        shared
            .iter()
            .any(|r| r.pointer("/scope/windowId").and_then(Value::as_str) == Some(*w))
    }) {
        return None;
    }
    let mut chat = shared
        .iter()
        .copied()
        .map(usage_status_from_limit)
        .max_by_key(usage_severity)?;
    // Never use a smaller raw remainder to lift a near-exhausted model
    // estimate. If the one-credit delta crosses the warning threshold, mark
    // the scoped route limited instead of showing an unqualified OK.
    if !chat.available || binding_remaining <= 1.0 - 0.999 {
        return None;
    }
    if binding_remaining <= 1.0 - 0.9 && chat.status == "ok" {
        chat.status = "limited".to_owned();
        chat.detail = None;
    }
    let max_used = shared
        .iter()
        .try_fold(0.0_f64, |m, row| codex_raw_fraction(row).map(|v| m.max(v)))?;
    if let Some(p) = report.get("policy") {
        let remaining = 100.0 * (1.0 - max_used);
        if p.get("state")?.as_str()? != "eligible"
            || !matches!(p.get("reserveSource")?.as_str()?, "global" | "override")
            || binding_remaining * 100.0 <= reserve_pct(p.get("reservePct"))? + 1e-7
            || (reserve_pct(p.get("remainingPct"))? - remaining).abs() > 0.05 + 1e-8
            || !p
                .get("scopedExhausted")?
                .as_array()?
                .iter()
                .map(Value::as_str)
                .eq([Some(FEATURE)])
        {
            return None;
        }
    }
    let reserve_compatible = match reserve {
        CodexGlobalReserve::Inactive => true,
        CodexGlobalReserve::PossibleFailClosed(global) => {
            let margin = match report.get("policy") {
                Some(policy) => reserve_pct(policy.get("reservePct")),
                None => global,
            };
            margin.is_some_and(|margin| binding_remaining > margin / 100.0 + 1e-9)
                && codex_reserve_compatible(report, &shared, &[], reserve)
        }
    };
    reserve_compatible.then_some(chat)
}

// Numeric row IDs are the common namespace for Z.AI API keys even without
// a member/email. A merged, malformed or unattributed peer could be this
// same credential. Withhold the new estimate rather than rekeying any card.
fn zai_identity_verified(row: &Value, source: &str) -> Option<u64> {
    let scalar = match source {
        "reports" => row.pointer("/metadata/credentialId")?,
        "disabledCredentials" => row.get("id")?,
        _ => row
            .get("credentialId")
            .or_else(|| row.pointer("/metadata/credentialId"))?,
    };
    let id = scalar.as_u64()?;
    if id == 0
        || id > 9_007_199_254_740_991
        || row.pointer("/metadata/credentialIds").is_some()
        || [
            row.get("id"),
            row.get("credentialId"),
            row.pointer("/metadata/credentialId"),
        ]
        .into_iter()
        .flatten()
        .any(|v| v.as_u64() != Some(id))
        || ["accountId", "email"].iter().any(|key| {
            let top = row.get(*key);
            let meta = row.get("metadata").and_then(|m| m.get(*key));
            [top, meta]
                .into_iter()
                .flatten()
                .any(|v| v.as_str().is_none_or(|s| s.is_empty() || s.trim() != s))
                || top.zip(meta).is_some_and(|(a, b)| a != b)
        })
    {
        return None;
    }
    Some(id)
}

fn scoped_report_keys(report: &Value, provider: &str) -> BTreeSet<String> {
    if report
        .get("provider")
        .and_then(Value::as_str)
        .map(str::trim)
        != Some(provider)
    {
        return BTreeSet::new();
    }
    let mut keys = BTreeSet::new();
    // Upstream deduplication normalizes both identifiers. Keep the union,
    // including partial negative rows, without merging legacy account cards.
    for (field, prefix) in [("accountId", "account-id"), ("email", "email")] {
        for value in [
            report.get(field),
            report.get("metadata").and_then(|meta| meta.get(field)),
        ]
        .into_iter()
        .flatten()
        {
            if let Some(id) = value.as_str().map(str::trim).filter(|id| !id.is_empty()) {
                keys.insert(format!("{prefix}:{}", id.to_lowercase()));
            }
        }
    }
    for id in [
        report.get("credentialId"),
        report.pointer("/metadata/credentialId"),
    ]
    .into_iter()
    .flatten()
    .chain(
        report
            .pointer("/metadata/credentialIds")
            .and_then(Value::as_array)
            .into_iter()
            .flatten(),
    )
    .filter_map(Value::as_u64)
    {
        keys.insert(format!("credential-id:{id}"));
    }
    // A collision in the existing card key is also ambiguous. Do not treat
    // a synthetic row index as evidence of shared identity.
    let identity = usage_account_identity(report, 0);
    if identity != "row:0" {
        keys.insert(format!("identity:{identity}"));
    }
    keys
}

fn apply_scoped_chat_estimate(
    provider: &str,
    value: &Value,
    now: Option<u64>,
    reserve: CodexGlobalReserve,
    usage: &mut UsageMap,
    accounts: &mut [OmpAccountUsageInfo],
) {
    let Some(provider_usage) = usage.get_mut(provider) else {
        return;
    };
    let Some(reports) = value.get("reports").and_then(Value::as_array) else {
        return;
    };
    let keys = reports
        .iter()
        .map(|r| scoped_report_keys(r, provider))
        .collect::<Vec<_>>();
    let mut counts = HashMap::<String, usize>::new();
    // A duplicated or disabled/unreported identity cannot grant new relief.
    for key in keys.iter().flatten().cloned() {
        *counts.entry(key).or_default() += 1;
    }
    // Anonymous or merged Z.AI rows cannot prove which credential was
    // measured. Keep the existing estimates for this provider in that case.
    let is_zai = provider == "zai";
    // omp usage --json emits both arrays, even when empty. Absence of
    // one is not evidence that no disabled or unreported credentials exist.
    if is_zai
        && (["accountsWithoutUsage", "disabledCredentials"]
            .iter()
            .any(|key| value.get(*key).and_then(Value::as_array).is_none())
            || value
                .get("orgPolicyRejectedAccounts")
                .is_some_and(|v| !v.is_array()))
    {
        return;
    }
    if is_zai
        && reports.iter().any(|row| {
            row.get("provider").and_then(Value::as_str).map(str::trim) == Some(provider)
                && zai_identity_verified(row, "reports").is_none()
        })
    {
        return;
    }
    // The released CLI annotates *every* report for a provider when account
    // policy diagnostics are active. A policy-less candidate in such a
    // snapshot cannot establish its own effective reserve.
    let mut zai_policy_active = is_zai
        && reports.iter().any(|row| {
            row.get("provider").and_then(Value::as_str).map(str::trim) == Some(provider)
                && row.get("policy").is_some()
        });
    for (source, row) in [
        "disabledCredentials",
        "accountsWithoutUsage",
        "orgPolicyRejectedAccounts",
    ]
    .into_iter()
    .filter(|key| is_zai || *key != "orgPolicyRejectedAccounts")
    .flat_map(|key| {
        value
            .get(key)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(move |row| (key, row))
    }) {
        let mut row_keys = scoped_report_keys(row, provider);
        if is_zai && row.get("provider").and_then(Value::as_str).map(str::trim) == Some(provider) {
            let Some(id) = zai_identity_verified(row, source) else {
                return;
            };
            row_keys.insert(format!("credential-id:{id}"));
            zai_policy_active |= row.get("policy").is_some();
        }
        if row.get("provider").and_then(Value::as_str).map(str::trim) == Some(provider)
            && matches!(
                row.get("usageAuthRejected").and_then(Value::as_u64),
                Some(401 | 403)
            )
            && row_keys.iter().all(|key| key.starts_with("identity:"))
        {
            // A rejected stored API key may have no member or credential
            // identity in accountsWithoutUsage. It cannot safely be separated
            // from a cached positive report. Only withhold the new estimate.
            return;
        }
        for key in row_keys {
            *counts.entry(key).or_default() += 1;
        }
    }
    for (index, (report, report_keys)) in reports.iter().zip(&keys).enumerate() {
        if report_keys.is_empty()
            || (zai_policy_active && report.get("policy").is_none())
            || report_keys
                .iter()
                .any(|key| counts.get(key).is_some_and(|count| *count > 1))
        {
            continue;
        }
        let Some(chat) = (if is_zai {
            zai_chat_status(report, now, reserve)
        } else {
            stencil_chat_status(report, now, reserve)
        }) else {
            continue;
        };
        let id = usage_account_id(provider, &usage_account_identity(report, index));
        let Some(account) = accounts.iter_mut().find(|account| {
            account.id == id
                && account.provider == provider
                && account.configured
                && account.routing_evidence == "usage"
        }) else {
            continue;
        };
        if account.routes.len() != 1 || account.routes[0].id != "general" {
            continue;
        }
        // All raw limits remain on the card. Only the shared chat route's
        // estimate changes; the overall card remains limited by other usage.
        account.routes[0] = OmpAccountRouteInfo {
            id: format!("{provider}:chat"),
            label: if is_zai { "ZAI" } else { "omp pass" }.to_owned(),
            status: if chat.status == "ok" {
                "ready"
            } else {
                "limited"
            }
            .to_owned(),
            routing_eligible: true,
        };
        account.status = "limited".to_owned();
        account.routing_eligible = true;
        // Legacy aggregation is already complete and remains authoritative
        // for non-chat models. Select only better independently proven chat
        // health, without counting an unknown or duplicate account as healthy.
        if provider_usage
            .scoped_chat_status
            .as_ref()
            .is_none_or(|current| usage_severity(&chat) < usage_severity(current))
        {
            provider_usage.scoped_chat_status = Some(chat);
        }
    }
}

fn limit_used_fraction(limit: &Value) -> Option<f64> {
    if let Some(used) = limit
        .pointer("/amount/usedFraction")
        .and_then(Value::as_f64)
    {
        return Some(used);
    }
    let amount = limit.get("amount")?;
    let used = amount.get("used").and_then(Value::as_f64);
    let limit_value = amount.get("limit").and_then(Value::as_f64);
    if let (Some(used), Some(limit_value)) = (used, limit_value) {
        if limit_value > 0.0 {
            return Some(used / limit_value);
        }
    }
    amount
        .get("remainingFraction")
        .and_then(Value::as_f64)
        .map(|remaining| 1.0 - remaining)
}
impl ModelFamily {
    fn label(self) -> &'static str {
        match self {
            Self::Google => "Google",
            Self::Anthropic => "Anthropic",
            Self::AnthropicOpus => "Anthropic Opus",
            Self::AnthropicSonnet => "Anthropic Sonnet",
            Self::AnthropicFable => "Anthropic Fable",
            Self::AnthropicMythos => "Anthropic Mythos",
            Self::OpenAi => "OpenAI",
            Self::OpenAiSpark => "OpenAI Spark",
            Self::General => "Provider",
        }
    }

    fn anthropic_base(self) -> Option<Self> {
        matches!(
            self,
            Self::AnthropicOpus
                | Self::AnthropicSonnet
                | Self::AnthropicFable
                | Self::AnthropicMythos
        )
        .then_some(Self::Anthropic)
    }
}

#[derive(Clone, Default)]
struct ProviderUsage {
    families: HashMap<ModelFamily, UsageStatus>,
    unclassified_model_status: Option<UsageStatus>,
    // Only confirmed provider-specific shared windows can improve explicit chat models.
    // Keep the legacy all-window families for every other catalog kind.
    scoped_chat_status: Option<UsageStatus>,
}

#[derive(Clone, Debug)]
struct UsageStatus {
    available: bool,
    status: String,
    detail: Option<String>,
}

fn parse_usage_reports(
    value: &Value,
    authorities: &[CodexChatAuthority],
    provider_filter: Option<&str>,
) -> UsageMap {
    let mut reports_by_provider = HashMap::<String, Vec<HashMap<ModelFamily, UsageStatus>>>::new();
    let reports = value.get("reports").and_then(Value::as_array);

    for (index, report) in reports.into_iter().flatten().enumerate() {
        let authority = authorities.get(index).copied().unwrap_or_default();
        let provider = report
            .get("provider")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim();
        if provider.is_empty() || provider_filter.is_some_and(|filter| filter != provider) {
            continue;
        }

        let mut account = HashMap::<ModelFamily, UsageStatus>::new();
        if let Some(limits) = report.get("limits").and_then(Value::as_array) {
            for limit in limits {
                let family = usage_family(provider, limit);
                let Some(candidate) = routing_usage_status(report, limit, authority) else {
                    continue;
                };
                account
                    .entry(family)
                    .and_modify(|current| {
                        if usage_severity(&candidate) > usage_severity(current) {
                            *current = candidate.clone();
                        }
                    })
                    .or_insert(candidate);
            }
        }
        reports_by_provider
            .entry(provider.to_owned())
            .or_default()
            .push(account);
    }

    reports_by_provider
        .into_iter()
        .map(|(provider, account_reports)| {
            let mut family_keys = Vec::<ModelFamily>::new();
            for account in &account_reports {
                for family in account.keys().copied() {
                    if !family_keys.contains(&family) {
                        family_keys.push(family);
                    }
                }
            }
            let families = family_keys
                .into_iter()
                .filter_map(|family| {
                    let statuses = account_reports
                        .iter()
                        .filter_map(|account| account_status_for_family(account, family))
                        .collect::<Vec<_>>();
                    (!statuses.is_empty())
                        .then(|| (family, aggregate_account_statuses(family, &statuses)))
                })
                .collect();
            (
                provider,
                ProviderUsage {
                    families,
                    unclassified_model_status: None,
                    scoped_chat_status: None,
                },
            )
        })
        .collect()
}

fn account_status_for_family(
    account: &HashMap<ModelFamily, UsageStatus>,
    family: ModelFamily,
) -> Option<UsageStatus> {
    let exact = account.get(&family).cloned();
    let base = family
        .anthropic_base()
        .and_then(|base_family| account.get(&base_family).cloned());
    match (exact, base) {
        (Some(exact), Some(base)) => {
            if usage_severity(&base) > usage_severity(&exact) {
                Some(base)
            } else {
                Some(exact)
            }
        }
        (Some(exact), None) => Some(exact),
        (None, Some(base)) => Some(base),
        (None, None) => None,
    }
}

fn anthropic_tier_family(value: &str) -> Option<ModelFamily> {
    let normalized = value.trim().to_ascii_lowercase();
    if normalized.contains("opus") {
        Some(ModelFamily::AnthropicOpus)
    } else if normalized.contains("sonnet") {
        Some(ModelFamily::AnthropicSonnet)
    } else if normalized.contains("fable") {
        Some(ModelFamily::AnthropicFable)
    } else if normalized.contains("mythos") {
        Some(ModelFamily::AnthropicMythos)
    } else {
        None
    }
}

fn usage_family(provider: &str, limit: &Value) -> ModelFamily {
    if provider == "anthropic" {
        if let Some(tier) = limit.pointer("/scope/tier").and_then(Value::as_str) {
            if let Some(family) = anthropic_tier_family(tier) {
                return family;
            }
        }
    }
    let label = limit
        .get("label")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let id = limit.get("id").and_then(Value::as_str).unwrap_or_default();
    let value = format!("{label} {id}").to_ascii_lowercase();
    if provider == "anthropic" {
        if let Some(family) = anthropic_tier_family(&value) {
            return family;
        }
    }
    if value.contains("spark") {
        ModelFamily::OpenAiSpark
    } else if value.contains("anthropic") || value.contains("claude") || provider == "anthropic" {
        ModelFamily::Anthropic
    } else if value.contains("openai") || value.contains("gpt") || provider == "openai-codex" {
        ModelFamily::OpenAi
    } else if value.contains("google") || value.contains("gemini") || provider.contains("gemini") {
        ModelFamily::Google
    } else {
        ModelFamily::General
    }
}

// The audited ordinary Codex meter has its own identity and scope. No
// additional feature, model, project, organization or other provider can
// acquire the compatibility override just by resembling a chat meter.
fn codex_report_account_id(report: &Value) -> Option<&str> {
    report
        .get("accountId")
        .or_else(|| report.pointer("/metadata/accountId"))
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty() && *id == id.trim())
}

fn codex_report_identity_consistent(report: &Value) -> bool {
    let top = report.get("accountId");
    let metadata = report.pointer("/metadata/accountId");
    if top.is_none() && metadata.is_none() {
        return true;
    }
    let Some(id) = codex_report_account_id(report) else {
        return false;
    };
    [top, metadata]
        .into_iter()
        .flatten()
        .all(|value| value.as_str() == Some(id))
}

fn codex_ordinary_meter<'a>(report: &Value, limit: &'a Value) -> Option<&'a str> {
    if !is_codex_usage_report("openai-codex", report) {
        return None;
    }
    let scope = limit.get("scope")?;
    let window_id = scope.get("windowId")?.as_str()?;
    if window_id.is_empty()
        || window_id != window_id.trim()
        || limit.pointer("/window/id").and_then(Value::as_str) != Some(window_id)
        || scope.get("provider").and_then(Value::as_str) != Some("openai-codex")
        || scope.get("shared").and_then(Value::as_bool) != Some(true)
        || ["modelId", "sharedGroup", "projectId", "orgId"]
            .into_iter()
            .any(|key| scope.get(key).is_some())
        || usage_family("openai-codex", limit) != ModelFamily::OpenAi
    {
        return None;
    }
    if scope.get("accountId").is_some_and(|account| {
        account.as_str().is_none() || account.as_str() != codex_report_account_id(report)
    }) {
        return None;
    }
    let id = limit.get("id")?.as_str()?;
    let unit = limit.pointer("/amount/unit").and_then(Value::as_str)?;
    match id {
        "openai-codex:primary" | "openai-codex:secondary"
            if scope.get("tier").is_none() && unit == "percent" =>
        {
            Some(id)
        }
        "openai-codex:spend-cap"
            if scope.get("tier").and_then(Value::as_str) == Some("credits")
                && unit == "credits"
                && window_id == "spend-cap" =>
        {
            Some(id)
        }
        _ => None,
    }
}

// One authority per input report, reused by both account cards and provider
// routing. A conflicting duplicate must not turn into two available accounts
// or let the first card overwrite a later refusal during aggregation.
#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum CodexChatAuthority {
    #[default]
    Baseline,
    UnverifiedFunding,
    Denied,
    LegacyAllowed,
    IncludedAllowed,
    CreditsAllowed,
}

fn codex_report_keys(report: &Value) -> BTreeSet<String> {
    if report
        .get("provider")
        .and_then(Value::as_str)
        .map(str::trim)
        != Some("openai-codex")
    {
        return BTreeSet::new();
    }
    // Use the existing card identity, plus the explicit account ID when
    // present so an extra accountKey cannot disguise a duplicate seat.
    let mut keys = BTreeSet::from([format!("identity:{}", usage_account_identity(report, 0))]);
    for value in [
        report.get("accountId"),
        report.pointer("/metadata/accountId"),
    ]
    .into_iter()
    .flatten()
    {
        if let Some(id) = value.as_str().map(str::trim).filter(|id| !id.is_empty()) {
            keys.insert(format!("account-id:{id}"));
        }
    }
    keys
}

fn codex_credit_age_unverified(report: &Value) -> bool {
    let Some(marker) = report.pointer("/metadata/credentialIds") else {
        return false;
    };
    // A present merge marker must establish exactly one numeric credential
    // identity to retain ordinary freshness. Malformed or empty markers
    // cannot be silently reduced to an apparently single fresh report.
    let Some(ids) = marker.as_array() else {
        return true;
    };
    let Some(first) = ids.first().and_then(Value::as_u64) else {
        return true;
    };
    report
        .pointer("/metadata/credentialId")
        .is_some_and(|id| id.as_u64() != Some(first))
        || ids.iter().any(|id| id.as_u64() != Some(first))
}

fn codex_report_authorities(
    value: &Value,
    now: Option<u64>,
    reserve: CodexGlobalReserve,
) -> Vec<CodexChatAuthority> {
    let Some(reports) = value.get("reports").and_then(Value::as_array) else {
        return Vec::new();
    };
    let keys = reports.iter().map(codex_report_keys).collect::<Vec<_>>();
    let mut counts = HashMap::<&str, usize>::new();
    for report_keys in &keys {
        for key in report_keys {
            *counts.entry(key.as_str()).or_default() += 1;
        }
    }
    reports
        .iter()
        .zip(&keys)
        .map(|(report, report_keys)| {
            let duplicate = report_keys
                .iter()
                .any(|key| counts.get(key.as_str()).is_some_and(|count| *count > 1));
            // Multiple anonymous reports cannot prove separate seats, but
            // neither can we assert that they are a known duplicate identity.
            // Retain their pre-existing estimate without adding new relief.
            let anonymous = report_keys.len() == 1 && report_keys.contains("identity:row:0");
            let authority = codex_report_authority(report, now, duplicate && !anonymous, reserve);
            if duplicate
                && anonymous
                && matches!(
                    authority,
                    CodexChatAuthority::LegacyAllowed
                        | CodexChatAuthority::IncludedAllowed
                        | CodexChatAuthority::CreditsAllowed
                )
            {
                CodexChatAuthority::UnverifiedFunding
            } else {
                authority
            }
        })
        .collect()
}

fn codex_fresh_report(report: &Value, now: Option<u64>) -> bool {
    now.zip(report.get("fetchedAt").and_then(Value::as_u64))
        .and_then(|(now, fetched)| now.checked_sub(fetched))
        .is_some_and(|age| u128::from(age) <= USAGE_REPORT_STALE_AFTER.as_millis())
}

fn codex_raw_fraction(limit: &Value) -> Option<f64> {
    limit
        .pointer("/amount/usedFraction")
        .and_then(Value::as_f64)
        .filter(|used| used.is_finite() && (0.0..=1.0).contains(used))
}

fn codex_usable_limit(limit: &Value) -> bool {
    codex_raw_fraction(limit).is_some_and(|used| {
        match limit.get("status").and_then(Value::as_str) {
            Some("warning") => true,
            Some("ok") => used < 0.999,
            _ => false,
        }
    })
}

#[derive(Clone, Copy)]
enum CodexGlobalReserve {
    Inactive,
    // If fail-closed may be active, require a known effective margin and
    // raw remaining quota outside it before adding any positive authority.
    PossibleFailClosed(Option<f64>),
}

fn reserve_pct(value: Option<&Value>) -> Option<f64> {
    value
        .and_then(Value::as_f64)
        .filter(|pct| pct.is_finite() && (0.0..=100.0).contains(pct))
}

fn codex_global_reserve(config: &Value) -> CodexGlobalReserve {
    let aware = extract_bool(config, "retry.usageAwareFallback");
    let policy = extract_string(config, "retry.usageReservePolicy");
    if aware == Some(false) || matches!(policy.as_deref(), Some("confirm" | "auto")) {
        return CodexGlobalReserve::Inactive;
    }
    CodexGlobalReserve::PossibleFailClosed(reserve_pct(
        config
            .get("retry.usageReservePct")
            .and_then(|entry| entry.get("value")),
    ))
}

fn codex_reserve_compatible(
    report: &Value,
    plans: &[&Value],
    caps: &[&Value],
    global: CodexGlobalReserve,
) -> bool {
    let policy = report.get("policy");
    // Preserve the existing conservative per-account policy gate when the
    // global fail-closed path is explicitly inactive.
    let CodexGlobalReserve::PossibleFailClosed(global_pct) = global else {
        return policy.is_none_or(|policy| {
            policy.get("state").and_then(Value::as_str) == Some("eligible")
                && reserve_pct(policy.get("reservePct")) == Some(0.0)
        });
    };
    let effective = match policy {
        None => global_pct,
        Some(policy) => {
            if policy.get("state").and_then(Value::as_str) != Some("eligible")
                || reserve_pct(policy.get("remainingPct")).is_none()
            {
                return false;
            }
            let Some(reported) = reserve_pct(policy.get("reservePct")) else {
                return false;
            };
            match policy.get("reserveSource").and_then(Value::as_str) {
                Some("override") => Some(reported),
                Some("global") if global_pct.is_none_or(|global| global == reported) => {
                    Some(reported)
                }
                _ => None,
            }
        }
    };
    let Some(effective) = effective else {
        return false;
    };
    // OMP's ordinary chat health scopes plan windows, or the cap for a
    // credit-billed seat. A cap alongside plan windows does not spend the
    // included allowance. Do not use Spark, a rounded UI percent, or inferred
    // fractions as evidence outside the reserve.
    let scoped = if plans.is_empty() { caps } else { plans };
    if scoped.is_empty() {
        return false;
    }
    let Some(max_used) = scoped.iter().try_fold(0.0_f64, |max_used, limit| {
        codex_raw_fraction(limit).map(|used| max_used.max(used))
    }) else {
        return false;
    };
    // Upstream isWithinUsageReserve uses an inclusive boundary, even at 0%.
    1.0 - max_used > effective / 100.0 + 1e-9
}

// Known refusal is authoritative for the exact ordinary meter even if the
// locally displayed percentage is low. Unknown is never a positive verdict.
fn codex_report_authority(
    report: &Value,
    now: Option<u64>,
    duplicate: bool,
    reserve: CodexGlobalReserve,
) -> CodexChatAuthority {
    use CodexChatAuthority::*;
    if !is_codex_usage_report("openai-codex", report) {
        return Baseline;
    }
    if !codex_report_identity_consistent(report) {
        return Denied;
    }
    let metadata = report.get("metadata").unwrap_or(&Value::Null);
    let chat = metadata
        .pointer("/meterStates/chat")
        .unwrap_or(&Value::Null);
    let denies = |meter: &Value| {
        meter.get("allowed").and_then(Value::as_bool) == Some(false)
            || meter.get("limitReached").and_then(Value::as_bool) == Some(true)
    };
    let allows = |meter: &Value| {
        meter.get("allowed").and_then(Value::as_bool) == Some(true)
            && meter.get("limitReached").and_then(Value::as_bool) == Some(false)
    };
    if duplicate || denies(metadata) || denies(chat) {
        return Denied;
    }
    let mut plans = Vec::new();
    let mut caps = Vec::new();
    let mut malformed_ordinary = false;
    if let Some(limits) = report.get("limits").and_then(Value::as_array) {
        for limit in limits {
            match codex_ordinary_meter(report, limit) {
                Some("openai-codex:primary" | "openai-codex:secondary") => plans.push(limit),
                Some("openai-codex:spend-cap") => caps.push(limit),
                _ if matches!(
                    limit.get("id").and_then(Value::as_str),
                    Some(
                        "openai-codex:primary"
                            | "openai-codex:secondary"
                            | "openai-codex:spend-cap"
                    )
                ) =>
                {
                    malformed_ordinary = true
                }
                _ => {}
            }
        }
    }
    let positive = allows(metadata) && allows(chat);
    let fresh = codex_fresh_report(report, now);
    let all_plan_limits_usable =
        !plans.is_empty() && plans.iter().all(|limit| codex_usable_limit(limit));
    let all_caps_usable = caps.iter().all(|limit| codex_usable_limit(limit));

    let funding = if report.get("credits").is_none() {
        // 19.8.15 had explicit positive meter state and the warning without
        // normalized credits. Do not ignore a cap based on that older wire.
        if malformed_ordinary
            || !positive
            || !all_caps_usable
            || (!plans.is_empty() && !all_plan_limits_usable)
        {
            return Baseline;
        }
        LegacyAllowed
    } else {
        let Some(credits) = parse_account_credits("openai-codex", report) else {
            return Denied;
        };
        match credits.funding.as_str() {
            "blocked" => return Denied,
            "unknown" if plans.is_empty() && !caps.is_empty() => return Denied,
            "unknown" => return Baseline,
            "included" => {
                if credits.included_usage_allowed == Some(false)
                    || (plans.is_empty() && !caps.is_empty())
                {
                    return Denied;
                }
                // The included allowance is independent of the credit cap.
                // Still require the exact valid wire before newly dropping it.
                if malformed_ordinary || credits.included_usage_allowed != Some(true) {
                    return UnverifiedFunding;
                }
                if !positive
                    || !all_plan_limits_usable
                    || caps.iter().any(|limit| codex_raw_fraction(limit).is_none())
                {
                    // Incomplete or contradictory current funding evidence
                    // must not read as confirmed payment. A stale report
                    // remains historical; its old funding is not a new verdict.
                    return if fresh || codex_credit_age_unverified(report) {
                        UnverifiedFunding
                    } else {
                        Baseline
                    };
                }
                IncludedAllowed
            }
            "credits" => {
                // A plan window spends credits only on proven credit overage.
                // A seat with no plan windows has its own explicit cap verdict.
                let can_fund = if plans.is_empty() {
                    !caps.is_empty() && credits.spend_cap_reached == Some(false)
                } else {
                    all_plan_limits_usable
                        && (credits.has_credits == Some(true) || credits.unlimited == Some(true))
                };
                if malformed_ordinary
                    || !positive
                    || !can_fund
                    || !all_caps_usable
                    || credits.overage_limit_reached == Some(true)
                    || credits.spend_cap_reached == Some(true)
                    || (caps
                        .iter()
                        .any(|limit| codex_raw_fraction(limit) == Some(1.0))
                        && credits.spend_cap_reached != Some(false))
                {
                    return Denied;
                }
                CreditsAllowed
            }
            _ => return Baseline,
        }
    };
    if codex_credit_age_unverified(report) {
        UnverifiedFunding
    } else if positive && fresh && codex_reserve_compatible(report, &plans, &caps, reserve) {
        funding
    } else {
        Baseline
    }
}

fn routing_usage_status(
    report: &Value,
    limit: &Value,
    authority: CodexChatAuthority,
) -> Option<UsageStatus> {
    use CodexChatAuthority::*;
    let Some(ordinary_meter) = codex_ordinary_meter(report, limit) else {
        return Some(usage_status_from_limit(limit));
    };
    match authority {
        Denied => {
            // An ordinary refusal does not establish quota exhaustion, even
            // at 99.9/99.95%. Preserve only an explicit exhausted counter or
            // a valid exact raw fraction of 1, not the legacy 0.999 cutoff.
            let exhausted = limit
                .get("status")
                .and_then(Value::as_str)
                .is_some_and(|status| status.eq_ignore_ascii_case("exhausted"))
                || codex_raw_fraction(limit) == Some(1.0);
            return Some(if exhausted {
                usage_status_from_limit(limit)
            } else {
                UsageStatus {
                    available: false,
                    status: "unavailable".to_owned(),
                    detail: None,
                }
            });
        }
        Baseline | UnverifiedFunding => return Some(usage_status_from_limit(limit)),
        IncludedAllowed if ordinary_meter == "openai-codex:spend-cap" => return None,
        LegacyAllowed | IncludedAllowed | CreditsAllowed => {}
    }
    // The audited provider reports warning instead of exhausted at 100% when
    // the meter still serves. A clamped or inferred fraction is not evidence.
    if let Some(used) = codex_raw_fraction(limit) {
        if used >= 0.999 && limit.get("status").and_then(Value::as_str) == Some("warning") {
            let label = limit
                .get("label")
                .and_then(Value::as_str)
                .unwrap_or("Usage");
            return Some(UsageStatus {
                available: true,
                status: "limited".to_owned(),
                detail: Some(format!("{label}: {:.0}%", used * 100.0)),
            });
        }
    }
    Some(usage_status_from_limit(limit))
}

fn usage_status_from_limit(limit: &Value) -> UsageStatus {
    let raw_status = limit.get("status").and_then(Value::as_str).unwrap_or("ok");
    let label = limit
        .get("label")
        .and_then(Value::as_str)
        .unwrap_or("Usage");
    let used = limit_used_fraction(limit).unwrap_or(0.0).clamp(0.0, 1.0);
    if raw_status.eq_ignore_ascii_case("exhausted") || used >= 0.999 {
        UsageStatus {
            available: false,
            status: "exhausted".to_owned(),
            detail: Some(format!("{label}: 100%")),
        }
    } else if !raw_status.eq_ignore_ascii_case("ok") || used >= 0.9 {
        UsageStatus {
            available: true,
            status: "limited".to_owned(),
            detail: Some(format!("{label}: {:.0}%", used * 100.0)),
        }
    } else {
        UsageStatus {
            available: true,
            status: "ok".to_owned(),
            detail: Some(format!("{label}: {:.0}%", used * 100.0)),
        }
    }
}

fn usage_severity(status: &UsageStatus) -> u8 {
    if status.status == "unavailable" {
        // Do not lose a non-quota refusal merely because another window is
        // exhausted; its own raw meter remains visible unchanged.
        3
    } else if !status.available || status.status == "exhausted" {
        2
    } else if status.status != "ok" {
        1
    } else {
        0
    }
}

fn aggregate_account_statuses(family: ModelFamily, statuses: &[UsageStatus]) -> UsageStatus {
    let available = statuses.iter().filter(|status| status.available).count();
    if available == 0 {
        let status = if statuses.iter().any(|status| status.status == "auth-error") {
            "auth-error"
        } else if statuses.iter().any(|status| status.status == "unavailable") {
            "unavailable"
        } else {
            "exhausted"
        };
        return UsageStatus {
            available: false,
            status: status.to_owned(),
            detail: Some(format!("{}: 0/{}", family.label(), statuses.len())),
        };
    }

    let status = if statuses
        .iter()
        .any(|status| status.available && status.status == "ok")
    {
        "ok"
    } else {
        "limited"
    };
    UsageStatus {
        available: true,
        status: status.to_owned(),
        detail: if statuses.len() > 1 {
            Some(format!(
                "{}: {available}/{}",
                family.label(),
                statuses.len()
            ))
        } else {
            statuses
                .iter()
                .find(|status| status.available)
                .and_then(|status| status.detail.clone())
        },
    }
}

fn summarize_provider_usage(usage: &ProviderUsage) -> UsageStatus {
    let total = usage.families.len();
    let available = usage
        .families
        .values()
        .filter(|status| status.available)
        .count();
    if total == 0 {
        return UsageStatus {
            available: true,
            status: "ok".to_owned(),
            detail: None,
        };
    }
    if available == 0 {
        let status = if usage
            .families
            .values()
            .any(|status| status.status == "auth-error")
        {
            "auth-error"
        } else if usage
            .families
            .values()
            .any(|status| status.status == "unavailable")
        {
            "unavailable"
        } else {
            "exhausted"
        };
        return UsageStatus {
            available: false,
            status: status.to_owned(),
            detail: Some(format!("families: 0/{total}")),
        };
    }
    let all_ok = usage
        .families
        .values()
        .all(|status| status.available && status.status == "ok");
    UsageStatus {
        available: true,
        status: if all_ok { "ok" } else { "limited" }.to_owned(),
        detail: (!all_ok).then(|| format!("families: {available}/{total}")),
    }
}

fn model_family(model: &OmpModelInfo) -> ModelFamily {
    let id = model.id.to_ascii_lowercase();
    if id.contains("spark") {
        ModelFamily::OpenAiSpark
    } else if id.contains("fable") {
        ModelFamily::AnthropicFable
    } else if id.contains("mythos") {
        ModelFamily::AnthropicMythos
    } else if id.contains("opus") {
        ModelFamily::AnthropicOpus
    } else if id.contains("sonnet") {
        ModelFamily::AnthropicSonnet
    } else if id.starts_with("claude-") {
        ModelFamily::Anthropic
    } else if id.starts_with("gemini-") || id.starts_with("tab_") {
        ModelFamily::Google
    } else if id.starts_with("gpt-") || id.starts_with("o1-") || id.starts_with("o3-") {
        ModelFamily::OpenAi
    } else {
        ModelFamily::General
    }
}

fn usage_for_model(model: &OmpModelInfo, usage: &UsageMap) -> Option<UsageStatus> {
    let provider = usage.get(&model.provider)?;
    let family = model_family(model);
    if family == ModelFamily::General {
        if let Some(status) = &provider.unclassified_model_status {
            return Some(status.clone());
        }
    }
    let baseline = provider
        .families
        .get(&family)
        .or_else(|| {
            family
                .anthropic_base()
                .and_then(|base_family| provider.families.get(&base_family))
        })
        .or_else(|| provider.families.get(&ModelFamily::General))
        .cloned()
        .or_else(|| (family == ModelFamily::General).then(|| summarize_provider_usage(provider)));
    if matches!(model.provider.as_str(), "stencil" | "zai")
        && model.kind_reported
        && model.kind == "chat"
    {
        if let Some(chat) = provider.scoped_chat_status.as_ref().filter(|chat| {
            baseline
                .as_ref()
                .is_some_and(|baseline| usage_severity(chat) < usage_severity(baseline))
        }) {
            return Some(chat.clone());
        }
    }
    baseline
}

fn apply_usage_to_models(models: &mut [OmpModelInfo], usage: &UsageMap) {
    for model in models {
        let Some(status) = usage_for_model(model, usage) else {
            continue;
        };
        model.available = status.available;
        model.status = status.status;
        model.detail = status.detail;
    }
}

fn validate_agent_changes(
    snapshot: &OmpConfigSnapshot,
    changes: &BTreeMap<String, crate::models::OmpAgentChange>,
) -> Result<(), String> {
    if !changes.is_empty() && !snapshot.agent_settings_supported {
        return Err("Установленный OMP не поддерживает настройки агентов".to_owned());
    }
    for (name, change) in changes {
        let agent = snapshot
            .agents
            .iter()
            .find(|agent| &agent.name == name)
            .ok_or_else(|| {
                format!("Агент `{name}` отсутствует в доступном каталоге; обновите настройки")
            })?;
        if change.enabled.is_some() && change.expected_enabled != Some(agent.enabled) {
            return Err(format!(
                "Состояние агента `{name}` изменено; обновите настройки"
            ));
        }
        if let SettingsPatch::Set(patterns) = &change.model_override {
            if change.expected_model_override != SettingsPatch::Set(agent.model_override.clone()) {
                return Err(format!(
                    "Модели агента `{name}` изменены; обновите настройки"
                ));
            }
            if patterns.as_ref().is_some_and(|patterns| {
                patterns.is_empty()
                    || patterns.iter().any(|pattern| {
                        pattern.trim().is_empty() || pattern.chars().any(char::is_control)
                    })
            }) {
                return Err(format!("Некорректный список моделей агента `{name}`"));
            }
        }
    }
    Ok(())
}

fn verify_agent_changes(
    snapshot: &OmpConfigSnapshot,
    changes: &BTreeMap<String, crate::models::OmpAgentChange>,
) -> Result<(), String> {
    for (name, change) in changes {
        // Clearing the last configured-only entry legitimately removes that agent
        // from this non-exhaustive catalog. Its effective settings are then inherit/on.
        let agent = snapshot.agents.iter().find(|agent| &agent.name == name);
        let enabled = agent.map(|agent| agent.enabled).unwrap_or(true);
        let model_override = agent.and_then(|agent| agent.model_override.as_ref());
        if change.enabled.is_some_and(|expected| enabled != expected)
            || matches!(&change.model_override, SettingsPatch::Set(patterns) if model_override != patterns.as_ref())
        {
            return Err(format!("OMP не применил настройки агента `{name}`"));
        }
    }
    Ok(())
}

fn config_value<'a>(raw: &'a Value, key: &str) -> Option<&'a Value> {
    raw.get(key)
        .and_then(|entry| entry.get("value"))
        .or_else(|| raw.get(key))
}

fn configured_role_names(raw: &Value) -> BTreeSet<String> {
    let mut names = BTreeSet::new();
    if let Some(order) = config_value(raw, "cycleOrder").and_then(Value::as_array) {
        names.extend(order.iter().filter_map(Value::as_str).map(str::to_owned));
    }
    if let Some(tags) = config_value(raw, "modelTags").and_then(Value::as_object) {
        names.extend(tags.keys().cloned());
    }
    names
}

pub(crate) fn model_patterns(value: &Value) -> Option<Vec<String>> {
    if let Some(pattern) = value.as_str() {
        return Some(
            pattern
                .split(',')
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
                .collect(),
        );
    }
    value.as_array().map(|patterns| {
        patterns
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect()
    })
}

// Project only a small declaration allowlist. Do not expose system prompts,
// schema contents, full source paths, or infer runtime defaults/permissions.
fn agent_definition_field(value: Option<&Value>, key: &str) -> OmpAgentDefinitionField {
    let field = |state: &str, text: Option<String>| OmpAgentDefinitionField {
        state: state.to_owned(),
        text,
    };
    let Some(value) = value else {
        return field("absent", None);
    };
    if value.is_null() {
        return field("null", None);
    }
    if key == "output" {
        let (kind, empty) = match value {
            Value::Object(map) => (format!("object ({} fields)", map.len()), map.is_empty()),
            Value::Array(values) => (format!("array ({} items)", values.len()), values.is_empty()),
            Value::String(text) => ("string".to_owned(), text.is_empty()),
            Value::Bool(_) => ("boolean".to_owned(), false),
            Value::Number(_) => ("number".to_owned(), false),
            Value::Null => unreachable!(),
        };
        return field(if empty { "empty" } else { "value" }, Some(kind));
    }
    let supported = match key {
        "tools" | "spawns" => {
            value.is_string()
                || value
                    .as_array()
                    .is_some_and(|items| items.iter().all(Value::is_string))
        }
        "thinkingLevel" => value.is_string(),
        "blocking" | "structured" => value.is_boolean() || value.is_string(),
        _ => false,
    };
    if !supported {
        return field("unsupported", None);
    }
    if value.as_str() == Some("*") {
        return field("wildcard", Some("*".to_owned()));
    }
    if value.as_str() == Some("") || value.as_array().is_some_and(Vec::is_empty) {
        return field("empty", Some(value.to_string()));
    }
    // Serialize individual small values only; never serialize an unbounded array
    // to truncate it afterwards. The existing frontmatter parser is unchanged.
    let (bounded, list_truncated) = if let Some(items) = value.as_array() {
        (
            Value::Array(
                items
                    .iter()
                    .take(16)
                    .map(|item| {
                        Value::String(
                            item.as_str()
                                .unwrap_or_default()
                                .chars()
                                .take(121)
                                .collect(),
                        )
                    })
                    .collect(),
            ),
            items.len() > 16
                || items
                    .iter()
                    .take(16)
                    .any(|item| item.as_str().is_some_and(|text| text.chars().count() > 120)),
        )
    } else if let Some(text) = value.as_str() {
        (
            Value::String(text.chars().take(121).collect()),
            text.chars().count() > 120,
        )
    } else {
        (value.clone(), false)
    };
    let text = bounded.to_string();
    let truncated = list_truncated || text.chars().count() > 512;
    field(
        if truncated { "truncated" } else { "value" },
        Some(text.chars().take(512).collect()),
    )
}

fn agent_definition_metadata(value: &Value, path: &Path) -> OmpAgentDefinition {
    let fields = [
        "tools",
        "spawns",
        "thinkingLevel",
        "output",
        "blocking",
        "structured",
    ]
    .into_iter()
    .map(|key| (key.to_owned(), agent_definition_field(value.get(key), key)))
    .collect();
    OmpAgentDefinition {
        source_file_truncated: path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.chars().count() > 120),
        source_file: path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("")
            .chars()
            .take(120)
            .collect(),
        observed_at: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|time| time.as_millis().min(u64::MAX as u128) as u64)
            .unwrap_or(0),
        context_cwd: None,
        fields,
    }
}

fn read_agent_definition(path: &Path, source: &str) -> Result<OmpAgentInfo, String> {
    let file = fs::File::open(path).map_err(|_| "Не удалось прочитать определение агента")?;
    let mut lines = BufReader::new(file).lines();
    let first = lines
        .next()
        .transpose()
        .map_err(|_| "Не удалось прочитать frontmatter агента")?;
    if first
        .as_deref()
        .map(|line| line.trim_start_matches('\u{feff}').trim())
        != Some("---")
    {
        return Err("Определение агента не содержит YAML frontmatter".to_owned());
    }
    let mut header = String::new();
    let mut closed = false;
    for line in lines {
        let line = line.map_err(|_| "Не удалось прочитать frontmatter агента")?;
        if line.trim() == "---" {
            closed = true;
            break;
        }
        header.push_str(&line);
        header.push('\n');
    }
    if !closed {
        return Err("Не завершён YAML frontmatter агента".to_owned());
    }
    let value: Value =
        serde_saphyr::from_str(&header).map_err(|_| "Некорректный YAML frontmatter агента")?;
    let name = value
        .get("name")
        .and_then(Value::as_str)
        .filter(|name| !name.is_empty())
        .ok_or("В определении агента отсутствует name")?;
    if matches!(name.trim().to_ascii_lowercase().as_str(), "main" | "sub") {
        return Err("Зарезервированное имя агента".to_owned());
    }
    let description = value
        .get("description")
        .and_then(Value::as_str)
        .filter(|description| !description.is_empty())
        .ok_or("В определении агента отсутствует description")?;
    Ok(OmpAgentInfo {
        name: name.to_owned(),
        description: description.to_owned(),
        source: source.to_owned(),
        definition: Some(agent_definition_metadata(&value, path)),
        enabled: true,
        model_override: None,
        default_model_selectors: value
            .get("model")
            .and_then(model_patterns)
            .unwrap_or_default()
            .into_iter()
            .map(|pattern| pattern.trim().to_owned())
            .filter(|pattern| !pattern.is_empty())
            .collect(),
    })
}

fn read_agent_directory(
    directory: &Path,
    source: &str,
    warnings: &mut Vec<OmpConfigWarning>,
) -> Result<Vec<OmpAgentInfo>, String> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err(format!("Не удалось прочитать каталог агентов ({source})")),
    };
    let mut files = entries
        .map(|entry| entry.map(|entry| entry.path()))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "Не удалось перечислить определения агентов")?;
    files.retain(|path| {
        path.extension().is_some_and(|extension| extension == "md") && path.is_file()
    });
    files.sort();
    let mut agents = Vec::new();
    for path in files {
        match read_agent_definition(&path, source) {
            Ok(agent) => agents.push(agent),
            Err(error) => warnings.push(OmpConfigWarning {
                source: "agents".to_owned(),
                code: "agents_definition_failed".to_owned(),
                message: format!("{source}: {error}"),
            }),
        }
    }
    Ok(agents)
}

struct AgentExportDirectory(PathBuf);

impl Drop for AgentExportDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn load_bundled_agent_catalog(
    executable: &str,
    version: &str,
    env: &HashMap<String, String>,
) -> Result<Vec<OmpAgentInfo>, String> {
    static CACHE: LazyLock<Mutex<BTreeMap<String, Vec<OmpAgentInfo>>>> =
        LazyLock::new(|| Mutex::new(BTreeMap::new()));
    let key = format!("{executable}\n{version}");
    let mut cache = CACHE
        .lock()
        .map_err(|_| "Каталог встроенных агентов недоступен")?;
    if let Some(agents) = cache.get(&key) {
        return Ok(agents.clone());
    }
    let path = std::env::temp_dir().join(format!(
        "omp-desktop-agents-{}-{}",
        std::process::id(),
        rand::random::<u64>()
    ));
    fs::create_dir(&path).map_err(|_| "Не удалось создать временный каталог экспорта агентов")?;
    let directory = AgentExportDirectory(path);
    let target = directory
        .0
        .to_str()
        .ok_or("Некорректный путь экспорта агентов")?;
    run_omp_json(
        executable,
        &["agents", "unpack", "--dir", target, "--json"],
        env,
        OmpOperation::Config,
    )?;
    let mut warnings = Vec::new();
    let agents = read_agent_directory(&directory.0, "bundled", &mut warnings)?;
    if !warnings.is_empty() {
        return Err("Не удалось прочитать экспортированные определения агентов OMP".to_owned());
    }
    cache.insert(key, agents.clone());
    Ok(agents)
}

fn load_agents(
    executable: &str,
    version: &str,
    settings: &AppSettings,
    raw: &Value,
    warnings: &mut Vec<OmpConfigWarning>,
    agent_directory: Option<&Path>,
) -> Vec<OmpAgentInfo> {
    // The public CLI exports bundled definitions but does not expose the session's
    // capability-aware discovery. Do not reproduce extension/marketplace precedence.
    let mut directories = Vec::new();
    if let Some(workspace) = settings.last_workspace.as_deref() {
        if let Some(directory) = Path::new(workspace)
            .ancestors()
            .map(|path| path.join(".omp").join("agents"))
            .find(|path| path.is_dir())
        {
            directories.push((directory, "project"));
        }
    }
    if let Some(directory) = agent_directory {
        directories.push((directory.join("agents"), "user"));
    }
    let extensions_disabled = config_value(raw, "disabledProviders")
        .and_then(Value::as_array)
        .is_some_and(|providers| {
            providers
                .iter()
                .any(|provider| provider.as_str() == Some("omp-plugins"))
        });
    if !extensions_disabled {
        if let Some(extensions) = config_value(raw, "extensions").and_then(Value::as_array) {
            for root in extensions
                .iter()
                .filter_map(Value::as_str)
                .map(Path::new)
                .filter(|path| path.is_absolute() && path.is_dir())
            {
                directories.push((root.join("agents"), "extension-configured"));
            }
        }
    }
    let mut agents = BTreeMap::new();
    for (directory, source) in directories {
        match read_agent_directory(&directory, source, warnings) {
            Ok(definitions) => {
                for definition in definitions {
                    agents.entry(definition.name.clone()).or_insert(definition);
                }
            }
            Err(error) => warnings.push(OmpConfigWarning {
                source: "agents".to_owned(),
                code: "agents_definition_failed".to_owned(),
                message: error,
            }),
        }
    }
    match load_bundled_agent_catalog(executable, version, &settings.provider_env) {
        Ok(definitions) => {
            for definition in definitions {
                agents.entry(definition.name.clone()).or_insert(definition);
            }
        }
        Err(error) => warnings.push(OmpConfigWarning {
            source: "agents".to_owned(),
            code: "agents_bundled_failed".to_owned(),
            message: error,
        }),
    }
    let disabled = config_value(raw, "task.disabledAgents").and_then(Value::as_array);
    let overrides = config_value(raw, "task.agentModelOverrides").and_then(Value::as_object);
    let names = disabled
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .chain(
            overrides
                .into_iter()
                .flat_map(|record| record.keys().cloned()),
        )
        .collect::<BTreeSet<_>>();
    for name in names {
        agents.entry(name.clone()).or_insert(OmpAgentInfo {
            name,
            description: "".to_owned(),
            source: "configured".to_owned(),
            definition: None,
            enabled: true,
            model_override: None,
            default_model_selectors: Vec::new(),
        });
    }
    for agent in agents.values_mut() {
        if let Some(definition) = &mut agent.definition {
            // Catalog discovery context, not the cwd or permission set of a
            // running session. Cached bundled observation time stays unchanged.
            definition.context_cwd = settings.last_workspace.clone();
        }
        agent.enabled = !disabled.is_some_and(|names| {
            names
                .iter()
                .any(|name| name.as_str() == Some(agent.name.as_str()))
        });
        agent.model_override = overrides
            .and_then(|record| record.get(&agent.name))
            .and_then(model_patterns);
    }
    agents.into_values().collect()
}

// A role is a configured selector, not evidence of a provider selected by OMP.
// Follow the picker's identity order: literal, then effort suffix; qualified
// selectors before bare IDs. Duplicate matches must not inherit a route status.
enum RoleCatalogMatch<'a> {
    Found(&'a OmpModelInfo),
    Ambiguous,
    Runtime,
    Missing,
}

fn role_catalog_match<'a>(
    role: &str,
    selector: &str,
    models: &'a [OmpModelInfo],
) -> RoleCatalogMatch<'a> {
    // Commas delimit ordered OMP candidates, never a single catalog identity.
    if selector.contains(',') {
        return RoleCatalogMatch::Runtime;
    }
    // Match the catalog this role's picker actually offers (modelsForRole).
    let eligible = models.iter().filter(|model| match role {
        "image" => model.kind == "image",
        "web" => matches!(model.kind.as_str(), "search" | "chat"),
        "speech" => model.kind == "tts",
        "dictation" => model.kind == "stt",
        "judge" => matches!(model.kind.as_str(), "judge" | "tiny" | "chat"),
        "tiny" | "memory" => matches!(model.kind.as_str(), "tiny" | "chat"),
        _ => model.kind == "chat",
    });
    // Strip the optional effort from the original spelling, not from a lowercased
    // model ID. OMP's qualified reference resolver tests exact case before folded.
    let base = &selector[..strip_thinking(&selector.to_ascii_lowercase()).len()];
    for candidate in std::iter::once(selector).chain((base != selector).then_some(base)) {
        let provider_id = candidate.split_once('/');
        let mut exact = eligible.clone().filter(|model| {
            model.selector == candidate
                || provider_id.is_some_and(|(provider, id)| {
                    model.provider.eq_ignore_ascii_case(provider) && model.id == id
                })
        });
        if let Some(model) = exact.next() {
            return if exact.next().is_none() {
                RoleCatalogMatch::Found(model)
            } else {
                RoleCatalogMatch::Ambiguous
            };
        }
        let mut qualified = eligible.clone().filter(|model| {
            model.selector.eq_ignore_ascii_case(candidate)
                || provider_id.is_some_and(|(provider, id)| {
                    model.provider.eq_ignore_ascii_case(provider)
                        && model.id.eq_ignore_ascii_case(id)
                })
        });
        if let Some(model) = qualified.next() {
            return if qualified.next().is_none() {
                RoleCatalogMatch::Found(model)
            } else {
                RoleCatalogMatch::Ambiguous
            };
        }
        let mut bare = eligible
            .clone()
            .filter(|model| model.id.eq_ignore_ascii_case(candidate));
        if let Some(model) = bare.next() {
            return if candidate.contains('/') {
                // A raw slash ID may resolve as written or be locked to its
                // named provider by OMP's bundled catalog. We lack that evidence.
                RoleCatalogMatch::Runtime
            } else if bare.next().is_none() {
                RoleCatalogMatch::Found(model)
            } else {
                RoleCatalogMatch::Ambiguous
            };
        }
    }
    RoleCatalogMatch::Missing
}

fn role_warning(role: &OmpRoleInfo) -> Option<OmpConfigWarning> {
    if role.selector.trim().is_empty()
        || matches!(role.status.as_str(), "ok" | "ambiguous" | "runtime")
    {
        return None;
    }
    Some(OmpConfigWarning {
        source: "model-role".to_owned(),
        code: format!("{}_{}", role.role, role.status),
        message: format!(
            "Роль {}: {}",
            role.role,
            role.detail
                .as_deref()
                .unwrap_or("нет доступного маршрута к выбранной модели")
        ),
    })
}

fn build_roles(roles: &BTreeMap<String, String>, models: &[OmpModelInfo]) -> Vec<OmpRoleInfo> {
    let mut names = KNOWN_ROLES
        .iter()
        .map(|role| (*role).to_owned())
        .collect::<Vec<_>>();
    for role in roles.keys() {
        if !names.iter().any(|existing| existing == role) {
            names.push(role.clone());
        }
    }

    names
        .into_iter()
        .map(|role| {
            let selector = roles.get(&role).cloned().unwrap_or_default();
            if selector.trim().is_empty() {
                return OmpRoleInfo {
                    role,
                    selector,
                    model: None,
                    available: false,
                    status: "unset".to_owned(),
                    detail: Some("Role is not assigned".to_owned()),
                };
            }

            match role_catalog_match(&role, &selector, models) {
                RoleCatalogMatch::Found(model) => OmpRoleInfo {
                    role,
                    selector,
                    model: Some(model.clone()),
                    available: model.available,
                    status: model.status.clone(),
                    detail: model.detail.clone(),
                },
                RoleCatalogMatch::Ambiguous => OmpRoleInfo {
                    role,
                    selector,
                    model: None,
                    available: false,
                    status: "ambiguous".to_owned(),
                    detail: None,
                },
                RoleCatalogMatch::Runtime => OmpRoleInfo {
                    role,
                    selector,
                    model: None,
                    available: false,
                    status: "runtime".to_owned(),
                    detail: None,
                },
                RoleCatalogMatch::Missing => OmpRoleInfo {
                    role,
                    selector: selector.clone(),
                    model: None,
                    available: false,
                    status: "missing".to_owned(),
                    detail: Some(format!("Model not found in catalog: {selector}")),
                },
            }
        })
        .collect()
}

fn extract_roles(raw: &Value) -> BTreeMap<String, String> {
    let mut roles = BTreeMap::new();
    if let Some(map) = raw
        .pointer("/modelRoles/value")
        .and_then(Value::as_object)
        .or_else(|| raw.get("modelRoles").and_then(Value::as_object))
    {
        for (role, value) in map {
            if let Some(selector) = value.as_str() {
                roles.insert(role.clone(), selector.to_owned());
            }
        }
    }
    roles
}

fn extract_string_lists(raw: &Value, key: &str) -> BTreeMap<String, Vec<String>> {
    raw.pointer(&format!("/{key}/value"))
        .and_then(Value::as_object)
        .or_else(|| raw.get(key).and_then(Value::as_object))
        .map(|map| {
            map.iter()
                .filter_map(|(name, value)| {
                    let selectors = value
                        .as_array()?
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .filter(|selector| !selector.is_empty())
                        .map(str::to_owned)
                        .collect::<Vec<_>>();
                    Some((name.clone(), selectors))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn extract_bool(raw: &Value, key: &str) -> Option<bool> {
    raw.pointer(&format!("/{key}/value"))
        .and_then(Value::as_bool)
        .or_else(|| raw.get(key).and_then(Value::as_bool))
}

fn extract_string(raw: &Value, key: &str) -> Option<String> {
    raw.pointer(&format!("/{key}/value"))
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or_else(|| raw.get(key).and_then(Value::as_str).map(str::to_owned))
}

fn normalize_proxy_providers(providers: Vec<String>) -> Result<Vec<String>, String> {
    let mut normalized = BTreeSet::new();
    for provider in providers {
        let provider = provider.trim();
        if !valid_selector_segment(provider) {
            return Err(format!(
                "Некорректный provider id для proxy-режима: `{provider}`"
            ));
        }
        normalized.insert(provider.to_owned());
    }
    Ok(normalized.into_iter().collect())
}

fn selector_identity(selector: &str) -> String {
    strip_thinking(selector.trim()).to_ascii_lowercase()
}

fn selector_thinking_rank(selector: &str) -> u8 {
    match selector.rsplit_once(':').map(|(_, level)| level) {
        Some("off") => 0,
        Some("minimal") => 1,
        Some("low") => 2,
        Some("medium") => 3,
        Some("high") => 4,
        Some("xhigh") => 5,
        Some("max") => 6,
        Some("persistent") => 7,
        _ => 0,
    }
}

fn selector_exists(
    selector: &str,
    roles: &BTreeMap<String, String>,
    models: &[OmpModelInfo],
) -> bool {
    let base = selector_identity(selector);
    if base == "*" {
        return true;
    }
    if let Some(role) = base.strip_prefix('@') {
        return roles.contains_key(role) || KNOWN_ROLES.contains(&role);
    }
    if roles.contains_key(&base) || KNOWN_ROLES.contains(&base.as_str()) {
        return true;
    }
    if let Some(provider) = base.strip_suffix("/*") {
        return models
            .iter()
            .any(|model| model.provider.eq_ignore_ascii_case(provider));
    }
    models.iter().any(|model| {
        model.selector.eq_ignore_ascii_case(&base) || model.id.eq_ignore_ascii_case(&base)
    })
}

fn fallback_target(
    selector: &str,
    roles: &BTreeMap<String, String>,
    chains: &BTreeMap<String, Vec<String>>,
) -> Option<String> {
    let base = selector_identity(selector);
    let direct = base.strip_prefix('@').unwrap_or(&base);
    if chains.contains_key(direct) {
        return Some(direct.to_owned());
    }
    roles.iter().find_map(|(role, primary)| {
        (chains.contains_key(role) && selector_identity(primary) == base).then(|| role.clone())
    })
}

fn fallback_graph_has_cycle<'a>(
    node: &'a str,
    graph: &'a BTreeMap<String, Vec<String>>,
    visiting: &mut BTreeSet<&'a str>,
    visited: &mut BTreeSet<&'a str>,
) -> bool {
    if visited.contains(node) {
        return false;
    }
    visiting.insert(node);
    let mut stack = vec![(node, 0)];
    while let Some((node, next)) = stack.last_mut() {
        let Some(target) = graph.get(*node).and_then(|targets| targets.get(*next)) else {
            let (node, _) = stack.pop().expect("traversal has a current node");
            visiting.remove(node);
            visited.insert(node);
            continue;
        };
        *next += 1;
        let target = target.as_str();
        if visiting.contains(target) {
            return true;
        }
        if !visited.contains(target) {
            visiting.insert(target);
            stack.push((target, 0));
        }
    }
    false
}

fn build_model_config_warnings(
    roles: &BTreeMap<String, String>,
    chains: &BTreeMap<String, Vec<String>>,
    models: &[OmpModelInfo],
) -> Vec<OmpConfigWarning> {
    let mut warnings = Vec::new();
    let mut push = |code: &str, message: String| {
        warnings.push(OmpConfigWarning {
            source: "model-config".to_owned(),
            code: code.to_owned(),
            message,
        });
    };

    if let (Some(default), Some(slow)) = (roles.get("default"), roles.get("slow")) {
        if selector_identity(default) == selector_identity(slow)
            && selector_thinking_rank(default) == selector_thinking_rank(slow)
        {
            push(
                "default_equals_slow",
                "Роли default и slow используют один selector и не различаются по глубине"
                    .to_owned(),
            );
        }
    }
    if let Some(default) = roles.get("default") {
        for role in ["smol", "tiny"] {
            let Some(selector) = roles.get(role) else {
                continue;
            };
            if selector_identity(selector) == selector_identity(default)
                && selector_thinking_rank(selector) >= selector_thinking_rank(default)
            {
                push(
                    "light_role_not_lighter",
                    format!("Роль {role} не легче default: {selector}"),
                );
            }
        }
    }

    let mut graph = BTreeMap::<String, Vec<String>>::new();
    for (key, selectors) in chains {
        let mut seen = BTreeSet::new();
        let primary = roles.get(key).map(|selector| selector_identity(selector));
        let mut targets = Vec::new();
        for selector in selectors {
            let identity = selector_identity(selector);
            if !seen.insert(identity.clone()) {
                push(
                    "fallback_duplicate",
                    format!("Fallback-цепочка {key} повторяет selector {selector}"),
                );
            }
            if primary.as_deref() == Some(identity.as_str()) {
                push(
                    "fallback_repeats_primary",
                    format!("Fallback-цепочка {key} повторяет primary selector {selector}"),
                );
            }
            if !selector_exists(selector, roles, models) {
                push(
                    "fallback_missing_model",
                    format!("Fallback-цепочка {key} ссылается на отсутствующую модель {selector}"),
                );
            }
            if let Some(target) = fallback_target(selector, roles, chains) {
                targets.push(target);
            }
        }
        graph.insert(key.to_ascii_lowercase(), targets);
    }
    let mut visiting = BTreeSet::new();
    let mut visited = BTreeSet::new();
    if graph
        .keys()
        .any(|node| fallback_graph_has_cycle(node, &graph, &mut visiting, &mut visited))
    {
        push(
            "fallback_cycle",
            "Fallback-цепочки образуют цикл между ролями или primary selectors".to_owned(),
        );
    }
    warnings
}

fn validate_proxy_provider_membership(
    providers: &[String],
    previous_providers: &[String],
    models: &[OmpModelInfo],
) -> Result<Vec<OmpConfigWarning>, String> {
    if providers.is_empty() {
        return Ok(Vec::new());
    }
    if models.is_empty() {
        diagnostics::warn(
            "settings.proxy_providers",
            "membership unverified: model catalog unavailable",
        );
        return Ok(vec![OmpConfigWarning {
            source: "settings.proxy_providers".to_owned(),
            code: "proxy_provider_membership_unverified".to_owned(),
            message: "Принадлежность proxy providers не проверена: каталог моделей OMP недоступен"
                .to_owned(),
        }]);
    }

    let known = models
        .iter()
        .map(|model| model.provider.as_str())
        .collect::<BTreeSet<_>>();
    let previous = previous_providers
        .iter()
        .map(String::as_str)
        .collect::<BTreeSet<_>>();
    let mut added_unknown = Vec::new();
    let mut retained_unknown = Vec::new();
    for provider in providers {
        if known.contains(provider.as_str()) {
            continue;
        }
        if previous.contains(provider.as_str()) {
            retained_unknown.push(provider.as_str());
        } else {
            added_unknown.push(provider.as_str());
        }
    }
    if !added_unknown.is_empty() {
        return Err(format!(
            "Новые proxy providers отсутствуют в текущем списке моделей OMP: {}",
            added_unknown.join(", ")
        ));
    }
    if retained_unknown.is_empty() {
        return Ok(Vec::new());
    }

    let message = format!(
        "Сохранённые proxy providers отсутствуют в текущем списке моделей OMP: {}",
        retained_unknown.join(", ")
    );
    diagnostics::warn("settings.proxy_providers", &message);
    Ok(vec![OmpConfigWarning {
        source: "settings.proxy_providers".to_owned(),
        code: "proxy_provider_membership_stale".to_owned(),
        message,
    }])
}

fn normalize_fallback_chains(
    chains: HashMap<String, Vec<String>>,
) -> Result<BTreeMap<String, Vec<String>>, String> {
    let mut normalized = BTreeMap::new();
    for (key, selectors) in chains {
        let key = key.trim().to_owned();
        if key.is_empty() {
            return Err("Ключ резервной цепочки не может быть пустым".to_owned());
        }
        validate_fallback_selector(&key)
            .map_err(|error| format!("Некорректный ключ резервной цепочки `{key}`: {error}"))?;

        // A present [] explicitly disables this chain; omitting the key may inherit fallbacks.
        let mut normalized_selectors = Vec::with_capacity(selectors.len());
        for selector in selectors {
            let selector = selector.trim().to_owned();
            if selector.is_empty() {
                return Err(format!("Резервная цепочка `{key}` содержит пустую модель"));
            }
            validate_fallback_selector(&selector).map_err(|error| {
                format!("Некорректная резервная модель `{selector}` для `{key}`: {error}")
            })?;
            normalized_selectors.push(selector);
        }
        if normalized
            .insert(key.clone(), normalized_selectors)
            .is_some()
        {
            return Err(format!("Ключ резервной цепочки `{key}` указан повторно"));
        }
    }
    Ok(normalized)
}

fn validate_fallback_selector(selector: &str) -> Result<(), String> {
    let base = strip_thinking(selector);
    if let Some(prefix) = base.strip_suffix("/*") {
        if !prefix.is_empty() && prefix.split('/').all(valid_selector_segment) {
            return Ok(());
        }
        return Err("wildcard должен иметь формат provider/* или provider/prefix/*".to_owned());
    }
    validate_role_selector(selector)
}
fn strip_thinking(selector: &str) -> String {
    match selector.rsplit_once(':') {
        Some((
            base,
            "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "persistent" | "auto",
        )) => base.to_owned(),
        _ => selector.to_owned(),
    }
}

fn validate_role_selector(selector: &str) -> Result<(), String> {
    if selector.is_empty() || selector.len() > 512 {
        return Err("selector модели пуст или слишком длинный".to_owned());
    }
    if selector
        .chars()
        .any(|character| character.is_whitespace() || character.is_control())
    {
        return Err("selector модели содержит пробельные или управляющие символы".to_owned());
    }

    let base = strip_thinking(selector);
    if base == "*" {
        return Ok(());
    }
    if let Some(alias) = base.strip_prefix('@') {
        if valid_role_alias(alias) {
            return Ok(());
        }
        return Err("некорректный alias роли модели".to_owned());
    }
    if let Some((provider, model)) = base.split_once('/') {
        if valid_selector_segment(provider)
            && !model.is_empty()
            && model.split('/').all(valid_selector_segment)
        {
            return Ok(());
        }
        return Err("selector модели должен иметь формат provider/model".to_owned());
    }
    if valid_selector_segment(&base) {
        return Ok(());
    }
    Err("некорректный canonical selector модели".to_owned())
}

fn valid_role_alias(value: &str) -> bool {
    !value.is_empty()
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.')
        })
}

pub(crate) fn valid_selector_segment(value: &str) -> bool {
    let Some(first) = value.chars().next() else {
        return false;
    };
    let Some(last) = value.chars().next_back() else {
        return false;
    };
    first.is_ascii_alphanumeric()
        && last.is_ascii_alphanumeric()
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric()
                || matches!(character, '-' | '_' | '.' | '+' | ':' | '@')
        })
}

pub(crate) fn run_omp_json(
    executable: &str,
    args: &[&str],
    env_map: &HashMap<String, String>,
    operation: OmpOperation,
) -> Result<Value, String> {
    let text = run_omp_text(executable, args, env_map, operation)?;
    serde_json::from_str(&text).map_err(|error| {
        sanitize_omp_error(
            &format!(
                "[omp_invalid_json] OMP вернул не-JSON для `{}`: {error}\n{text}",
                args.join(" ")
            ),
            env_map,
        )
    })
}

pub(crate) fn run_omp_text(
    executable: &str,
    args: &[&str],
    env_map: &HashMap<String, String>,
    operation: OmpOperation,
) -> Result<String, String> {
    let output = run_omp_command(executable, args, env_map, operation)
        .map_err(|error| format!("[{}] {error}", error.code()))?;
    interpret_omp_output(
        output.status.success(),
        output.status.code(),
        String::from_utf8_lossy(&output.stdout).into_owned(),
        String::from_utf8_lossy(&output.stderr).into_owned(),
    )
    .map_err(|error| sanitize_omp_error(&error, env_map))
}

fn sanitize_omp_error(error: &str, env: &HashMap<String, String>) -> String {
    let mut secrets: Vec<_> = env.values().filter(|value| !value.is_empty()).collect();
    secrets.sort_unstable_by_key(|value| std::cmp::Reverse(value.len()));
    let mut redacted = error.to_owned();
    for value in secrets {
        if redacted.contains(value.as_str()) {
            redacted = redacted.replace(value.as_str(), "[REDACTED]");
        }
    }
    sanitize_error_text(&redacted)
}

fn interpret_omp_output(
    success: bool,
    exit_code: Option<i32>,
    stdout: String,
    stderr: String,
) -> Result<String, String> {
    if !success {
        let detail = [stderr.trim(), stdout.trim()]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        let code = exit_code
            .map(|value| value.to_string())
            .unwrap_or_else(|| "неизвестный".to_owned());
        return Err(if detail.is_empty() {
            format!("[omp_command_failed] OMP завершил команду с кодом {code}")
        } else {
            format!("[omp_command_failed] OMP завершил команду с кодом {code}: {detail}")
        });
    }
    if !stdout.trim().is_empty() {
        Ok(stdout)
    } else {
        Ok(stderr)
    }
}
#[cfg(test)]
mod tests {

    #[test]
    fn existing_custom_provider_scope_never_grants_a_named_or_redirected_write() {
        let root = std::env::temp_dir();
        let legacy = root.join("original-agent");
        let named = root.join("named-agent");
        assert!(can_write_custom_provider(&legacy, &legacy, false));
        assert!(!can_write_custom_provider(&legacy, &named, false));
        assert!(!can_write_custom_provider(&legacy, &legacy, true));
        assert!(!can_write_custom_provider(&named, &named, true));
        assert!(!same_omp_directory(Path::new("agent"), Path::new("agent")));
    }

    use super::*;

    #[test]
    fn model_catalog_success_keeps_json_and_only_a_diagnostic_flag() {
        for models in [
            serde_json::json!([]),
            serde_json::json!([{"provider": "healthy", "id": "one"}]),
            serde_json::json!([{"provider": "synthetic", "id": "cached"}]),
        ] {
            let value = serde_json::json!({"models": models});
            let stdout = value.to_string();
            for stderr in [
                "",
                " \n",
                "Warning: synthetic discovery failed (cached): secret-from-extension",
            ] {
                let output = parse_models_output(true, &stdout, stderr).unwrap();
                assert_eq!(output.value, value);
                assert_eq!(output.has_diagnostics, !stderr.trim().is_empty());
                let result = resolve_model_catalog(
                    Ok(ModelCatalogRefresh {
                        value: Some(output.value),
                        has_diagnostics: output.has_diagnostics,
                    }),
                    || panic!("successful refresh must not trigger fallback"),
                )
                .unwrap();
                assert_eq!(result.0, value);
                assert_eq!(result.1, None);
                assert_eq!(result.2, !stderr.trim().is_empty());
                assert!(!format!("{result:?}").contains("secret-from-extension"));
            }
        }
    }

    #[test]
    fn model_catalog_errors_do_not_echo_stdout_or_stderr() {
        for (success, stdout) in [
            (false, "secret-in-stdout"),
            (true, "secret-in-invalid-json"),
            (true, ""),
        ] {
            let error = parse_models_output(success, stdout, "secret-from-extension").unwrap_err();
            assert!(!error.contains("secret-"));
            assert!(error.len() < 200);
        }
    }

    #[test]
    fn model_catalog_nonzero_refresh_still_uses_readable_fallback() {
        let error = parse_models_output(false, "", "secret-from-extension").unwrap_err();
        let fallback = serde_json::json!({"models": [{"provider": "healthy", "id": "one"}]});
        let result = resolve_model_catalog(Err(error), || {
            parse_models_output(true, &fallback.to_string(), "second-private-diagnostic")
        })
        .unwrap();
        assert_eq!(result.0, fallback);
        assert!(result.1.is_some());
        assert!(result.2);
        assert!(!format!("{result:?}").contains("secret-from-extension"));
        assert!(!format!("{result:?}").contains("second-private-diagnostic"));
        assert!(resolve_model_catalog(Err("refresh failed".to_owned()), || {
            parse_models_output(false, "", "secret-from-extension")
        })
        .is_err());
    }

    #[test]
    fn only_a_new_clean_discovery_confirms_a_manual_catalog_refresh() {
        let state = ModelCatalogState::default();
        let env = HashMap::new();
        let start = Instant::now();
        let first = state.refresh("omp", &env, true, start, || {
            parse_models_output(true, r#"{"models":[]}"#, "")
        });
        assert!(confirmed_catalog_refresh(&first));

        let cached = state.refresh("omp", &env, true, start + Duration::from_secs(1), || {
            panic!("forced cooldown must not invoke discovery")
        });
        assert!(!confirmed_catalog_refresh(&cached));
        assert!(resolve_model_catalog(cached, || {
            state.list("omp", &env, || {
                parse_models_output(true, r#"{"models":[]}"#, "")
            })
        })
        .is_ok());

        let partial = state.refresh("omp", &env, true, start + Duration::from_secs(31), || {
            parse_models_output(true, r#"{"models":[]}"#, "private-diagnostic")
        });
        assert!(!confirmed_catalog_refresh(&partial));
        assert!(!confirmed_catalog_refresh(&Err(
            "synthetic failure".to_owned()
        )));
    }

    #[test]
    fn model_catalog_diagnostics_survive_cooldown_and_clear_after_clean_refresh() {
        let state = ModelCatalogState::default();
        let env = HashMap::new();
        let start = Instant::now();
        let first = state
            .refresh("omp", &env, false, start, || {
                parse_models_output(true, r#"{"models":[]}"#, "private-diagnostic")
            })
            .unwrap();
        assert!(first.has_diagnostics);
        let retained = state
            .refresh("omp", &env, false, start + Duration::from_secs(1), || {
                panic!("cooldown must not invoke discovery")
            })
            .unwrap();
        assert!(retained.value.is_none());
        assert!(retained.has_diagnostics);
        let listed = resolve_model_catalog(Ok(retained), || {
            state.list("omp", &env, || {
                parse_models_output(true, r#"{"models":[]}"#, "")
            })
        })
        .unwrap();
        assert!(listed.2);
        assert!(listed.1.is_none());
        let recovered = state
            .refresh("omp", &env, true, start + Duration::from_secs(2), || {
                parse_models_output(true, r#"{"models":[]}"#, "")
            })
            .unwrap();
        assert!(!recovered.has_diagnostics);
        let clean = state
            .refresh("omp", &env, false, start + Duration::from_secs(3), || {
                panic!("clean cooldown must not invoke discovery")
            })
            .unwrap();
        assert!(!clean.has_diagnostics);
    }

    #[test]
    fn model_catalog_listing_diagnostics_are_visible_during_clean_cooldown() {
        let result = resolve_model_catalog(
            Ok(ModelCatalogRefresh {
                value: None,
                has_diagnostics: false,
            }),
            || parse_models_output(true, r#"{"models":[]}"#, "private-diagnostic"),
        )
        .unwrap();
        assert!(result.2);
        assert_eq!(result.1, None);
    }

    #[test]
    fn model_catalog_listing_warning_persists_after_failed_or_clean_refresh() {
        for failed in [false, true] {
            let state = ModelCatalogState::default();
            let env = HashMap::new();
            let start = Instant::now();
            let initial = state.refresh("omp", &env, false, start, || {
                parse_models_output(!failed, r#"{"models":[]}"#, "")
            });
            let _ = initial;
            let warned = state
                .list("omp", &env, || {
                    parse_models_output(true, r#"{"models":[]}"#, "private-listing-diagnostic")
                })
                .unwrap();
            assert!(warned.has_diagnostics);
            let next = state
                .list("omp", &env, || {
                    parse_models_output(true, r#"{"models":[]}"#, "")
                })
                .unwrap();
            assert!(next.has_diagnostics);
            assert!(!format!("{next:?}").contains("private-listing-diagnostic"));
            // A real clean refresh, not a cache-only listing, establishes recovery.
            state
                .refresh("omp", &env, true, start + Duration::from_secs(1), || {
                    parse_models_output(true, r#"{"models":[]}"#, "")
                })
                .unwrap();
            let clean = state
                .list("omp", &env, || {
                    parse_models_output(true, r#"{"models":[]}"#, "")
                })
                .unwrap();
            assert!(!clean.has_diagnostics);
        }
    }

    #[test]
    fn model_catalog_save_and_rollback_refreshes_retain_diagnostics() {
        let state = ModelCatalogState::default();
        let env = HashMap::new();
        let start = Instant::now();
        // Both provider Save and rollback invalidate, then use the same text
        // refresh parser. Neither may replace its diagnostic flag with false.
        for step in 0..2 {
            state.invalidate();
            let output = state
                .refresh(
                    "omp",
                    &env,
                    false,
                    start + Duration::from_secs(step),
                    || parse_models_refresh_text_output(true, "private-save-diagnostic"),
                )
                .unwrap();
            assert!(output.has_diagnostics);
            let retained = state
                .refresh(
                    "omp",
                    &env,
                    false,
                    start + Duration::from_secs(step + 1),
                    || panic!("immediate post-save snapshot must use cooldown"),
                )
                .unwrap();
            assert!(retained.has_diagnostics);
            let listed = state
                .list("omp", &env, || {
                    parse_models_output(true, r#"{"models":[]}"#, "")
                })
                .unwrap();
            assert!(listed.has_diagnostics);
        }
    }

    #[test]
    fn model_catalog_listing_diagnostics_do_not_cross_contexts() {
        let state = ModelCatalogState::default();
        let env = HashMap::new();
        state
            .refresh("omp", &env, false, Instant::now(), || {
                parse_models_output(true, r#"{"models":[]}"#, "")
            })
            .unwrap();
        state
            .list("other-omp", &env, || {
                parse_models_output(true, r#"{"models":[]}"#, "private-diagnostic")
            })
            .unwrap();
        assert!(
            !state
                .list("omp", &env, || {
                    parse_models_output(true, r#"{"models":[]}"#, "")
                })
                .unwrap()
                .has_diagnostics
        );
    }

    #[test]
    fn model_catalog_text_refresh_preserves_success_without_requiring_json() {
        // stdout is deliberately not an input to this parser: empty, plain text,
        // and JSON all retain the previous success-by-exit-status contract.
        for stderr in ["", " \n", "private-text-diagnostic"] {
            let output = parse_models_refresh_text_output(true, stderr).unwrap();
            assert_eq!(output.value, Value::Null);
            assert_eq!(output.has_diagnostics, !stderr.trim().is_empty());
            assert!(!format!("{output:?}").contains("private-text-diagnostic"));
        }
        let error = parse_models_refresh_text_output(false, "private-text-diagnostic").unwrap_err();
        assert!(!error.contains("private-text-diagnostic"));
    }

    #[test]
    fn model_catalog_old_refresh_warning_does_not_override_new_clean_state() {
        let state = ModelCatalogState::default();
        let env = HashMap::new();
        let start = Instant::now();
        state
            .refresh("omp", &env, false, start, || {
                parse_models_output(true, r#"{"models":[]}"#, "private-old-diagnostic")
            })
            .unwrap();
        let old = state
            .refresh("omp", &env, false, start + Duration::from_secs(1), || {
                panic!("cooldown must not invoke discovery")
            })
            .unwrap();
        assert!(old.has_diagnostics);
        assert!(old.value.is_none());
        // Another operation completes a clean refresh before the first lists.
        state
            .refresh("omp", &env, true, start + Duration::from_secs(2), || {
                parse_models_output(true, r#"{"models":[]}"#, "")
            })
            .unwrap();
        let current = resolve_model_catalog(Ok(old), || {
            state.list("omp", &env, || {
                parse_models_output(true, r#"{"models":[]}"#, "")
            })
        })
        .unwrap();
        assert!(!current.2);
        assert!(current.1.is_none());
    }

    #[test]
    fn catalog_refresh_respects_success_failure_and_forced_boundaries() {
        let state = ModelCatalogState::default();
        let env = HashMap::new();
        let start = Instant::now();
        let fetch = || {
            Ok(ModelCatalogOutput {
                value: Value::Null,
                has_diagnostics: false,
            })
        };
        assert!(state
            .refresh("omp", &env, false, start, fetch)
            .unwrap()
            .value
            .is_some());
        assert!(state
            .refresh(
                "omp",
                &env,
                false,
                start + MODEL_CATALOG_STALE_AFTER - Duration::from_millis(1),
                fetch
            )
            .unwrap()
            .value
            .is_none());
        assert!(state
            .refresh("omp", &env, false, start + MODEL_CATALOG_STALE_AFTER, fetch)
            .unwrap()
            .value
            .is_some());
        let forced = start + MODEL_CATALOG_STALE_AFTER;
        assert!(state
            .refresh("omp", &env, true, forced, fetch)
            .unwrap()
            .value
            .is_some());
        assert!(state
            .refresh(
                "omp",
                &env,
                true,
                forced + MODEL_CATALOG_REFRESH_COOLDOWN - Duration::from_millis(1),
                fetch
            )
            .unwrap()
            .value
            .is_none());
        let failed = forced + MODEL_CATALOG_REFRESH_COOLDOWN;
        assert_eq!(
            state
                .refresh("omp", &env, true, failed, || Err("offline".to_owned()))
                .unwrap_err(),
            "offline"
        );
        assert_eq!(
            state
                .refresh(
                    "omp",
                    &env,
                    false,
                    failed + MODEL_CATALOG_REFRESH_COOLDOWN - Duration::from_millis(1),
                    fetch
                )
                .unwrap_err(),
            "offline"
        );
        assert!(state
            .refresh(
                "omp",
                &env,
                false,
                failed + MODEL_CATALOG_REFRESH_COOLDOWN,
                fetch
            )
            .unwrap()
            .value
            .is_some());
        assert!(state
            .refresh(
                "omp",
                &env,
                false,
                failed + MODEL_CATALOG_REFRESH_COOLDOWN + Duration::from_secs(1),
                fetch
            )
            .unwrap()
            .value
            .is_none());
    }

    #[test]
    fn catalog_refresh_changes_context_without_reusing_another_catalogs_cooldown() {
        let state = ModelCatalogState::default();
        let start = Instant::now();
        let first = HashMap::from([("API_KEY".to_owned(), "fixture-a".to_owned())]);
        let second = HashMap::from([("API_KEY".to_owned(), "fixture-b".to_owned())]);
        let fetch = || {
            Ok(ModelCatalogOutput {
                value: Value::Null,
                has_diagnostics: false,
            })
        };
        assert!(state
            .refresh("omp-a", &first, true, start, fetch)
            .unwrap()
            .value
            .is_some());
        assert!(state
            .refresh("omp-b", &first, true, start, fetch)
            .unwrap()
            .value
            .is_some());
        assert!(state
            .refresh("omp-b", &second, true, start, fetch)
            .unwrap()
            .value
            .is_some());
        assert!(state
            .refresh("omp-b", &second, true, start, fetch)
            .unwrap()
            .value
            .is_none());
    }

    #[test]
    fn concurrent_catalog_loads_only_fetch_once() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc, Barrier,
        };
        let state = Arc::new(ModelCatalogState::default());
        let ready = Arc::new(Barrier::new(4));
        let fetched = Arc::new(AtomicUsize::new(0));
        std::thread::scope(|scope| {
            for _ in 0..4 {
                let (state, ready, fetched) =
                    (Arc::clone(&state), Arc::clone(&ready), Arc::clone(&fetched));
                scope.spawn(move || {
                    ready.wait();
                    state
                        .refresh("omp", &HashMap::new(), false, Instant::now(), || {
                            fetched.fetch_add(1, Ordering::Relaxed);
                            Ok(ModelCatalogOutput {
                                value: Value::Null,
                                has_diagnostics: false,
                            })
                        })
                        .unwrap();
                });
            }
        });
        assert_eq!(fetched.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn model_passport_accepts_legacy_and_optional_metadata_without_inference() {
        let legacy =
            parse_model(&serde_json::json!({"provider": "synthetic", "id": "old"})).unwrap();
        assert_eq!(legacy.context_window, None);
        assert_eq!(legacy.max_tokens, None);
        assert_eq!(legacy.reasoning, None);
        assert_eq!(legacy.input, None);
        assert_eq!(legacy.cost, None);
        assert_eq!(legacy.pricing_status, None);
        let cost = serde_json::json!({"input": 0, "output": 2.5, "cacheRead": 0.1, "cacheWrite": 0,
            "longContext": {"inputThreshold": 200000, "input": 4, "output": 5, "cacheRead": 0.2, "cacheWrite": 0}});
        let current = parse_model(&serde_json::json!({"provider": "synthetic", "id": "new",
            "contextWindow": 128000, "maxTokens": 8192, "reasoning": false,
            "input": ["text", "image"], "cost": cost, "pricingStatus": "fixed"}))
        .unwrap();
        let wire = serde_json::to_value(current).unwrap();
        assert_eq!(wire["contextWindow"], 128000);
        assert_eq!(wire["maxTokens"], 8192);
        assert_eq!(wire["reasoning"], false);
        assert_eq!(wire["input"], serde_json::json!(["text", "image"]));
        assert_eq!(wire["cost"], cost);
        assert_eq!(wire["pricingStatus"], "fixed");
    }

    #[test]
    fn model_passport_preserves_explicit_status_and_drops_invalid_optional_types() {
        for status in ["fixed", "free", "included", "variable", "unknown", "future"] {
            let model = parse_model(&serde_json::json!({"provider": "synthetic", "id": "x",
                "cost": {"input": 0, "output": 0}, "pricingStatus": status}))
            .unwrap();
            assert_eq!(model.pricing_status.as_deref(), Some(status));
        }
        let model = parse_model(&serde_json::json!({"provider": "synthetic", "id": "x",
            "contextWindow": -1, "maxTokens": "8192", "reasoning": "true",
            "input": ["text", 1], "cost": [], "pricingStatus": false}))
        .unwrap();
        assert_eq!(model.context_window, None);
        assert_eq!(model.max_tokens, None);
        assert_eq!(model.reasoning, None);
        assert_eq!(model.input, None);
        assert_eq!(model.cost, None);
        assert_eq!(model.pricing_status, None);
        assert!(parse_model(&serde_json::json!({"provider": "synthetic"})).is_none());
    }

    fn model(provider: &str, id: &str) -> OmpModelInfo {
        OmpModelInfo {
            provider: provider.to_owned(),
            id: id.to_owned(),
            selector: format!("{provider}/{id}"),
            name: id.to_owned(),
            kind: "chat".to_owned(),
            kind_reported: true,
            available: true,
            status: "ok".to_owned(),
            detail: None,
            thinking: Vec::new(),
            context_window: None,
            max_tokens: None,
            reasoning: None,
            input: None,
            cost: None,
            pricing_status: None,
        }
    }

    #[test]
    fn role_health_does_not_borrow_one_provider_for_a_shared_catalog_id() {
        for id in ["gpt-5.5", "gpt-6.1-sol"] {
            let mut api = model("openai", id);
            api.status = "exhausted".into();
            api.available = false;
            api.detail = Some("API fixture limit".into());
            let codex = model("openai-codex", id);
            for models in [[api.clone(), codex.clone()], [codex.clone(), api.clone()]] {
                for (selector, status, provider) in [
                    (id.to_owned(), "ambiguous", None),
                    (format!("{id}:high"), "ambiguous", None),
                    (api.selector.clone(), "exhausted", Some("openai")),
                    (
                        format!("{}:high", codex.selector),
                        "ok",
                        Some("openai-codex"),
                    ),
                    ("missing".into(), "missing", None),
                ] {
                    let roles = build_roles(
                        &BTreeMap::from([("default".into(), selector.clone())]),
                        &models,
                    );
                    let role = roles.iter().find(|r| r.role == "default").unwrap();
                    assert_eq!(role.selector, selector);
                    assert_eq!(role.status, status);
                    assert_eq!(role.model.as_ref().map(|m| m.provider.as_str()), provider);
                    assert_eq!(role.available, status == "ok");
                    assert_eq!(
                        role_warning(role).map(|w| w.code),
                        match status {
                            "exhausted" | "missing" => Some(format!("default_{status}")),
                            _ => None,
                        }
                    );
                    if status == "ambiguous" {
                        assert!(role.detail.is_none());
                    }
                }
            }
        }
    }

    #[test]
    fn ordered_role_candidates_remain_literal_without_claiming_catalog_health() {
        let local = OmpModelInfo {
            kind: "tiny".into(),
            ..model("local", "lfm2.5-230m")
        };
        let fast = model("p", "fast1");
        // Even a catalog ID with that literal spelling must not swallow a role list.
        let literal = model("p", "fast1,local/lfm2.5-230m");
        for raw in [
            "local/lfm2.5-230m,p/fast1",
            " @smol:high, p/fast1, p/fast1 ",
            "p/fast1,local/lfm2.5-230m",
        ] {
            let configured = BTreeMap::from([("tiny".to_owned(), raw.to_owned())]);
            let catalog = [local.clone(), fast.clone(), literal.clone()];
            for models in [&catalog[..], &catalog[1..2], &[]] {
                let snapshot = build_roles(&configured, models);
                let role = snapshot.iter().find(|r| r.role == "tiny").unwrap();
                assert_eq!(role.selector, raw);
                assert_eq!(role.status, "runtime");
                assert!(role.model.is_none() && !role.available && role.detail.is_none());
                assert!(role_warning(role).is_none());
            }
            assert!(validate_role_selector(raw).is_err()); // Single-selector editor stays strict.
        }
    }

    #[test]
    fn role_health_uses_only_applicable_kinds_and_leaves_missing_evidence_unconfirmed() {
        let chat = model("chat-provider", "shared");
        let mut image = model("media-provider", "shared");
        image.kind = "image".into();
        image.available = false;
        image.status = "auth-error".into();
        let roles = BTreeMap::from([
            ("default".into(), "shared".into()),
            ("image".into(), "shared".into()),
        ]);
        let catalog = [image.clone(), chat.clone()];
        let snapshot = build_roles(&roles, &catalog);
        for (role, expected) in [("default", &chat), ("image", &image)] {
            let item = snapshot.iter().find(|r| r.role == role).unwrap();
            assert_eq!(item.model.as_ref().unwrap().selector, expected.selector);
            assert_eq!(item.status, expected.status);
        }
        let unknown = OmpModelInfo {
            status: "unknown".into(),
            available: false,
            ..model("other-chat", "shared")
        };
        let ambiguous = build_roles(&roles, &[unknown, chat]);
        let item = ambiguous.iter().find(|r| r.role == "default").unwrap();
        assert_eq!(item.status, "ambiguous");
        assert!(item.model.is_none() && item.detail.is_none() && role_warning(item).is_none());
        let empty = build_roles(&roles, &[]);
        let item = empty.iter().find(|r| r.role == "default").unwrap();
        assert_eq!(item.status, "missing");
        assert!(item.model.is_none() && !item.available);
        assert_eq!(item.selector, "shared");
    }

    #[test]
    fn role_health_defers_raw_slash_ids_and_preserves_qualified_exact_case() {
        let custom = model("my-proxy", "anthropic/claude-opus-5");
        let aggregator = model("openrouter", "openai/gpt-oss-120b");
        let suffix = model("my-proxy", "anthropic/claude-opus-5:high");
        let mut upper = model("openai", "ModelA");
        upper.available = false;
        upper.status = "exhausted".into();
        let lower = model("openai", "modela");
        let named = model("anthropic", "claude-opus-5");
        let cases = [
            (
                "anthropic/claude-opus-5",
                vec![custom.clone()],
                "runtime",
                None,
            ),
            (
                "anthropic/claude-opus-5:high",
                vec![custom.clone()],
                "runtime",
                None,
            ),
            (
                "anthropic/claude-opus-5:high",
                vec![suffix, named.clone()],
                "runtime",
                None,
            ),
            (
                "anthropic/claude-opus-5",
                vec![custom.clone(), named.clone()],
                "ok",
                Some(named.selector.as_str()),
            ),
            (
                "my-proxy/anthropic/claude-opus-5",
                vec![custom.clone(), named.clone()],
                "ok",
                Some(custom.selector.as_str()),
            ),
            (
                "openai/gpt-oss-120b",
                vec![aggregator.clone()],
                "runtime",
                None,
            ),
            (
                "openrouter/openai/gpt-oss-120b",
                vec![aggregator.clone()],
                "ok",
                Some(aggregator.selector.as_str()),
            ),
            (
                "openai/ModelA",
                vec![lower.clone(), upper.clone()],
                "exhausted",
                Some(upper.selector.as_str()),
            ),
            (
                "OPENAI/ModelA:HIGH",
                vec![lower.clone(), upper.clone()],
                "exhausted",
                Some(upper.selector.as_str()),
            ),
            (
                "openai/modela",
                vec![upper.clone(), lower.clone()],
                "ok",
                Some(lower.selector.as_str()),
            ),
            (
                "openai/MODELA",
                vec![upper.clone(), lower.clone()],
                "ambiguous",
                None,
            ),
            (
                "ModelA",
                vec![upper.clone(), lower.clone()],
                "ambiguous",
                None,
            ),
            (
                "openai/ModelA",
                vec![upper.clone(), upper.clone(), lower.clone()],
                "ambiguous",
                None,
            ),
            (
                "openai/MODELA",
                vec![upper.clone()],
                "exhausted",
                Some("openai/ModelA"),
            ),
            ("absent/model", vec![custom.clone()], "missing", None),
        ];
        for (selector, mut catalog, status, expected) in cases {
            for _ in 0..2 {
                let snapshot = build_roles(
                    &BTreeMap::from([("default".into(), selector.into())]),
                    &catalog,
                );
                let r = snapshot.iter().find(|r| r.role == "default").unwrap();
                assert_eq!(r.selector, selector);
                assert_eq!(r.status, status, "selector {selector}");
                assert_eq!(r.model.as_ref().map(|m| m.selector.as_str()), expected);
                if matches!(status, "runtime" | "ambiguous") {
                    assert!(r.detail.is_none() && !r.available && role_warning(r).is_none());
                }
                catalog.reverse();
            }
        }
    }

    #[test]
    fn role_health_uses_literal_and_qualified_identity_before_suffixes_and_bare_ids() {
        let shadow = model("custom", "openai/shared");
        let primary = model("openai", "shared");
        let literal = model("other", "shared:high");
        for (selector, models, expected) in [
            (
                "openai/shared",
                vec![shadow.clone(), primary.clone()],
                Some(primary.selector.clone()),
            ),
            (
                "shared:high",
                vec![primary.clone(), literal.clone()],
                Some(literal.selector.clone()),
            ),
            ("openai/shared", vec![shadow], None),
            ("shared", vec![primary.clone()], Some(primary.selector)),
        ] {
            let roles = build_roles(
                &BTreeMap::from([("default".into(), selector.into())]),
                &models,
            );
            let role = roles.iter().find(|r| r.role == "default").unwrap();
            assert_eq!(
                role.model.as_ref().map(|m| m.selector.as_str()),
                expected.as_deref()
            );
        }
    }

    #[test]
    fn definition_catalog_uses_frontmatter_not_body_and_keeps_valid_neighbors() {
        let directory = std::env::temp_dir().join(format!(
            "omp-agent-definition-{}-{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        fs::create_dir(&directory).unwrap();
        fs::write(directory.join("reviewer.md"), "---\nname: reviewer\ndescription: Synthetic reviewer\nmodel: ['@slow', 'synthetic/*:high']\n---\nprivate synthetic prompt body").unwrap();
        fs::write(
            directory.join("invalid.md"),
            "---\nname: invalid\n---\nbody",
        )
        .unwrap();
        let mut warnings = Vec::new();
        let agents = read_agent_directory(&directory, "project", &mut warnings).unwrap();
        assert_eq!(agents.len(), 1);
        assert_eq!(
            agents[0].default_model_selectors,
            vec!["@slow", "synthetic/*:high"]
        );
        assert_eq!(agents[0].source, "project");
        assert_eq!(warnings.len(), 1);
        assert!(!serde_json::to_string(&agents)
            .unwrap()
            .contains("private synthetic"));
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn credentials_use_sources_without_exposing_secret_values() {
        let mut provider_env = HashMap::new();
        provider_env.insert("A6API_KEY".to_owned(), "secret_token_12345".to_owned());
        let yaml = serde_saphyr::from_str::<ModelsYamlFile>(
            r#"
providers:
  a6api:
    apiKey: A6API_KEY
  grok2api:
    apiKey: G2A_API_KEY
  rdsh:
    apiKey: ANTHROPIC_API_KEY
  codex-lb:
    apiKey: "!resolve-codex-token"
"#,
        )
        .expect("credential fixture should parse")
        .providers
        .expect("credential fixture should contain providers");
        let models = vec![
            model("a6api", "primary"),
            model("grok2api", "build"),
            model("rdsh", "advisor"),
            model("codex-lb", "fallback"),
        ];
        let credentials = build_credentials_from_sources(
            yaml,
            &provider_env,
            &models,
            &HashMap::new(),
            &BTreeSet::new(),
            |key| key == "G2A_API_KEY",
        );
        let get = |provider: &str| {
            credentials
                .iter()
                .find(|item| item.provider == provider)
                .expect("provider should be present")
        };

        assert_eq!(get("a6api").source, "desktop");
        assert_eq!(get("a6api").key_name.as_deref(), Some("A6API_KEY"));
        assert_eq!(get("grok2api").source, "environment");
        assert_eq!(get("rdsh").source, "models");
        assert_eq!(get("rdsh").status, "configured");
        assert_eq!(get("codex-lb").source, "command");
        assert!(get("a6api").custom);
        assert_eq!(get("rdsh").key_name, None);
        assert!(!format!("{credentials:?}").contains("secret_token_12345"));
    }

    #[test]
    fn credentials_read_tagged_provider_fields_and_keep_normal_neighbors() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("models.yml");
        let fixture = r#"
providers:
  tagged:
    !acme baseUrl: https://tagged.example.invalid
    api: openai-completions
    apiKey: OMP_DESKTOP_PROVIDER_746167676564_API_KEY
  neighbor:
    baseUrl: https://neighbor.example.invalid
    api: openai-responses
"#;
        fs::write(&path, fixture).unwrap();
        let settings = AppSettings {
            provider_env: HashMap::from([(
                "OMP_DESKTOP_PROVIDER_746167676564_API_KEY".to_owned(),
                "synthetic-provider-value".to_owned(),
            )]),
            ..AppSettings::default()
        };
        let credentials = build_credentials(
            Some(directory.path()),
            &settings,
            &[model("tagged", "primary"), model("neighbor", "secondary")],
            &HashMap::new(),
            &BTreeSet::new(),
        );
        assert_eq!(credentials.len(), 2);
        let tagged = credentials
            .iter()
            .find(|row| row.provider == "tagged")
            .unwrap();
        let neighbor = credentials
            .iter()
            .find(|row| row.provider == "neighbor")
            .unwrap();
        assert!(tagged.custom);
        assert!(neighbor.custom);
        assert_eq!(tagged.source, "desktop");
        assert_eq!(
            tagged.base_url.as_deref(),
            Some("https://tagged.example.invalid")
        );
        assert_eq!(tagged.api.as_deref(), Some("openai-completions"));
        assert_eq!(neighbor.model_count, 1);
        assert_eq!(fs::read_to_string(path).unwrap(), fixture);
    }

    #[test]
    fn credentials_keep_cli_fallback_for_invalid_models_yaml() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("models.yml");
        let duplicate_field = r#"
providers:
  tagged:
    !acme baseUrl: https://tagged.example.invalid
    baseUrl: https://duplicate.example.invalid
"#;
        fs::write(&path, duplicate_field).unwrap();
        let credentials = build_credentials(
            Some(directory.path()),
            &AppSettings::default(),
            &[model("tagged", "primary")],
            &HashMap::new(),
            &BTreeSet::new(),
        );
        assert_eq!(credentials.len(), 1);
        assert_eq!(credentials[0].source, "omp");
        assert!(!credentials[0].custom);
        assert!(credentials[0].base_url.is_none());
        assert_eq!(fs::read_to_string(path).unwrap(), duplicate_field);
    }

    #[test]
    fn disabled_provider_updates_preserve_path_scopes() {
        let scoped = serde_json::json!({
            "path": "~/projects/sensitive",
            "providers": ["anthropic"]
        });
        let providers = normalize_disabled_providers(vec!["Existing-Gateway".to_owned()])
            .expect("existing mixed-case IDs should be accepted");
        let merged = merge_disabled_provider_entries(
            &[Value::String("old-provider".to_owned()), scoped.clone()],
            &providers,
        );
        assert_eq!(
            merged,
            Value::Array(vec![scoped, Value::String("Existing-Gateway".to_owned())])
        );
    }

    #[test]
    fn referenced_custom_provider_cannot_be_deleted() {
        let removed = BTreeSet::from(["Existing-Gateway".to_owned()]);
        let roles = BTreeMap::from([(
            "default".to_owned(),
            "Existing-Gateway/model:high".to_owned(),
        )]);
        let chains = BTreeMap::from([(
            "slow".to_owned(),
            vec!["Existing-Gateway/fallback:high".to_owned()],
        )]);
        assert!(validate_removed_provider_references(&removed, &roles, &BTreeMap::new()).is_err());
        assert!(validate_removed_provider_references(&removed, &BTreeMap::new(), &chains).is_err());
    }

    #[test]
    fn provider_removal_checks_each_ordered_role_candidate_without_rewriting_it() {
        let removed = BTreeSet::from(["Existing-Gateway".to_owned()]);
        for raw in [
            "Existing-Gateway/first,other/second",
            "@smol:low, Existing-Gateway/second:high",
            "other/first, , other/second, EXISTING-GATEWAY/family/Third:low",
            "other/first,existing-gateway/a,Existing-Gateway/a",
        ] {
            let roles = BTreeMap::from([("tiny".to_owned(), raw.to_owned())]);
            let error = validate_removed_provider_references(&removed, &roles, &BTreeMap::new())
                .expect_err("any explicit candidate protects its provider");
            assert!(error.contains("[tiny]"));
            assert_eq!(roles["tiny"], raw);
        }
        let aliases = BTreeMap::from([(
            "Existing-Gateway".to_owned(),
            "@Existing-Gateway:high,*,pi/Existing-Gateway,other/Existing-Gateway/id,Existing-Gateway-2/id".to_owned(),
        )]);
        assert!(validate_removed_provider_references(&removed, &aliases, &BTreeMap::new()).is_ok());
        assert_eq!(removed, BTreeSet::from(["Existing-Gateway".to_owned()]));
    }

    #[test]
    fn provider_removal_checks_fallback_keys_and_entries_not_just_role_names() {
        let removed = BTreeSet::from(["Existing-Gateway".to_owned()]);
        for (key, selectors) in [
            ("existing-gateway/Model:high", vec!["other/backup"]),
            ("Existing-Gateway/*", vec![]),
            ("EXISTING-GATEWAY/family/*", vec!["other/backup"]),
            ("slow", vec!["other/first", "existing-gateway/family/*"]),
            ("web", vec!["other/one, Existing-Gateway/two"]),
        ] {
            let chains = BTreeMap::from([(
                key.to_owned(),
                selectors.iter().map(|s| (*s).to_owned()).collect(),
            )]);
            let error = validate_removed_provider_references(&removed, &BTreeMap::new(), &chains)
                .expect_err("explicit key or entry protects its provider");
            assert!(error.contains(&format!("[{key}]")));
        }
        let unrelated = BTreeMap::from([(
            "Existing-Gateway".into(),
            vec![
                "different/Existing-Gateway/id".into(),
                "Existing-Gateway-2/*".into(),
            ],
        )]);
        assert!(
            validate_removed_provider_references(&removed, &BTreeMap::new(), &unrelated).is_ok()
        );
    }

    #[test]
    fn provider_removal_checks_raw_candidates_in_runtime_owned_fallback_entries() {
        let removed = BTreeSet::from(["Existing-Gateway".to_owned()]);
        for role in ["widget", "tiny", "custom"] {
            let raw = "p/gone, Existing-Gateway/current:high";
            let chains = BTreeMap::from([(role.to_owned(), vec![raw.to_owned()])]);
            let error = validate_removed_provider_references(&removed, &BTreeMap::new(), &chains)
                .expect_err("stored entry includes the deleted provider");
            assert!(error.contains(&format!("[{role}]")));
            assert_eq!(chains[role], [raw]);
            let unrelated = BTreeMap::from([(
                role.to_owned(),
                vec!["p/gone, other/Existing-Gateway/current, @Existing-Gateway".to_owned()],
            )]);
            assert!(
                validate_removed_provider_references(&removed, &BTreeMap::new(), &unrelated)
                    .is_ok()
            );
        }
    }

    #[test]
    fn provider_named_pi_is_not_exempted_by_legacy_role_alias_spelling() {
        let removed = BTreeSet::from(["pi".to_owned()]);
        // The role resolver expands pi/smol, but session retry routing also reads
        // raw role primaries as provider/model selectors. Do not lose that reference.
        for raw in ["pi/smol:high", "pi/unknown-model"] {
            let roles = BTreeMap::from([("default".into(), raw.into())]);
            let chains = BTreeMap::from([("default".into(), vec!["other/backup".into()])]);
            assert!(validate_removed_provider_references(&removed, &roles, &chains).is_err());
        }
        let wildcard = BTreeMap::from([("pi/*".into(), Vec::new())]);
        assert!(
            validate_removed_provider_references(&removed, &BTreeMap::new(), &wildcard).is_err()
        );
        let aliases = BTreeMap::from([("default".into(), "@smol:high,other/pi/model".into())]);
        assert!(validate_removed_provider_references(&removed, &aliases, &BTreeMap::new()).is_ok());
    }

    #[test]
    fn partial_role_updates_preserve_untouched_live_assignments() {
        let live = BTreeMap::from([
            ("default".to_owned(), "catalog/old".to_owned()),
            ("slow".to_owned(), "catalog/externally-updated".to_owned()),
            (
                "custom-role".to_owned(),
                "private-gateway/custom".to_owned(),
            ),
        ]);
        let previous = build_roles(&live, &[]);
        let mut updates = BTreeMap::from([("default".to_owned(), "catalog/new".to_owned())]);
        assert!(merge_role_updates(&mut updates, &previous));
        let mut expected = live;
        expected.insert("default".to_owned(), "catalog/new".to_owned());
        assert_eq!(updates, expected);
        assert!(validate_removed_provider_references(
            &BTreeSet::from(["private-gateway".to_owned()]),
            &updates,
            &BTreeMap::new(),
        )
        .is_err());
    }

    #[test]
    fn unchanged_role_updates_do_not_request_full_replacement() {
        let live = BTreeMap::from([
            ("default".to_owned(), "catalog/main".to_owned()),
            ("slow".to_owned(), "catalog/slow".to_owned()),
        ]);
        let previous = build_roles(&live, &[]);
        let mut unchanged = BTreeMap::from([("default".to_owned(), "catalog/main".to_owned())]);
        assert!(!merge_role_updates(&mut unchanged, &previous));
        assert_eq!(unchanged, live);
        let mut empty = BTreeMap::new();
        assert!(!merge_role_updates(&mut empty, &previous));
        assert_eq!(empty, live);
    }

    #[test]
    fn explicit_role_clear_removes_only_the_selected_assignment() {
        let mut live = BTreeMap::from([
            ("default".to_owned(), "catalog/main".to_owned()),
            ("slow".to_owned(), "catalog/externally-updated".to_owned()),
            ("custom-role".to_owned(), "catalog/custom".to_owned()),
        ]);
        let previous = build_roles(&live, &[]);
        let mut updates = BTreeMap::from([("default".to_owned(), String::new())]);
        assert!(merge_role_updates(&mut updates, &previous));
        live.remove("default");
        assert_eq!(updates, live);

        let previous = build_roles(&live, &[]);
        let mut updates = BTreeMap::from([("default".to_owned(), String::new())]);
        assert!(!merge_role_updates(&mut updates, &previous));
        assert_eq!(updates, live);

        // A stale panel can clear a custom role already removed outside Desktop.
        live.remove("custom-role");
        let previous = build_roles(&live, &[]);
        let mut updates = BTreeMap::from([("custom-role".to_owned(), String::new())]);
        assert!(!merge_role_updates(&mut updates, &previous));
        assert_eq!(updates, live);
    }

    #[test]
    fn nonzero_omp_output_is_always_an_error() {
        let result = interpret_omp_output(
            false,
            Some(2),
            "partial stdout".to_owned(),
            "config rejected".to_owned(),
        );
        let error = result.expect_err("nonzero status must not be accepted");
        assert!(error.contains("config rejected"));
        assert!(error.contains("partial stdout"));
    }

    #[test]
    fn successful_omp_output_prefers_stdout() {
        assert_eq!(
            interpret_omp_output(
                true,
                Some(0),
                "configured\n".to_owned(),
                "warning".to_owned(),
            )
            .expect("successful command should return output"),
            "configured\n"
        );
    }

    #[test]
    fn role_selector_validation_accepts_supported_omp_forms() {
        for selector in [
            "provider/model",
            "provider/model:high",
            "provider/model:persistent",
            "ollama/qwen3:30b",
            "gpt-5.3-codex",
            "@slow:xhigh",
            "*",
        ] {
            assert!(validate_role_selector(selector).is_ok(), "{selector}");
        }
    }

    #[test]
    fn role_selector_validation_rejects_malformed_values() {
        for selector in [
            "provider/",
            "/model",
            "provider//model",
            "provider/model with space",
            "@",
            "provider/model::high",
            "model?query",
        ] {
            assert!(validate_role_selector(selector).is_err(), "{selector}");
        }
    }

    #[test]
    fn explicit_empty_fallback_chains_survive_normalization_and_readback() {
        let normalized = normalize_fallback_chains(HashMap::from([
            ("web".into(), vec![]),
            ("p/*".into(), vec![]),
            ("default".into(), vec!["p/fast".into()]),
        ]))
        .unwrap();
        let value = serde_json::to_value(&normalized).unwrap();
        assert_eq!(
            value,
            serde_json::json!({"web": [], "p/*": [], "default": ["p/fast"]})
        );
        let read = extract_string_lists(
            &serde_json::json!({"retry.fallbackChains": {"value": value}}),
            "retry.fallbackChains",
        );
        assert_eq!(read, normalized);
        assert!(!read.contains_key("tiny"));
        for invalid in [
            HashMap::from([("".into(), vec![])]),
            HashMap::from([("p/".into(), vec![])]),
            HashMap::from([("web".into(), vec![" ".into()])]),
            HashMap::from([("web".into(), vec![]), (" web ".into(), vec![])]),
        ] {
            assert!(normalize_fallback_chains(invalid).is_err());
        }
    }

    #[test]
    fn fallback_config_extracts_wrapped_record() {
        let raw = serde_json::json!({
            "retry.fallbackChains": {
                "value": {
                    "default": ["provider/primary:high", "provider/backup:low"],
                    "provider/*": ["other/*"]
                }
            }
        });
        let chains = extract_string_lists(&raw, "retry.fallbackChains");
        assert_eq!(
            chains.get("default"),
            Some(&vec![
                "provider/primary:high".to_owned(),
                "provider/backup:low".to_owned(),
            ])
        );
        assert_eq!(chains.get("provider/*"), Some(&vec!["other/*".to_owned()]));
    }

    #[test]
    fn proxy_provider_normalization_deduplicates_and_rejects_selectors() {
        assert_eq!(
            normalize_proxy_providers(vec![
                " codex-lb ".to_owned(),
                "gateway".to_owned(),
                "codex-lb".to_owned(),
            ])
            .unwrap(),
            vec!["codex-lb".to_owned(), "gateway".to_owned()]
        );
        assert!(normalize_proxy_providers(vec!["provider/model".to_owned()]).is_err());
    }

    #[test]
    fn proxy_provider_membership_allows_unavailable_catalog_with_warning() {
        let warnings = validate_proxy_provider_membership(&["codex-lb".to_owned()], &[], &[])
            .expect("unavailable catalog must not block settings save");

        assert_eq!(warnings.len(), 1);
        assert_eq!(warnings[0].code, "proxy_provider_membership_unverified");
    }

    #[test]
    fn proxy_provider_membership_warns_for_retained_unknown_provider() {
        let models = vec![model("gateway", "fallback")];
        let warnings = validate_proxy_provider_membership(
            &["retired".to_owned()],
            &["retired".to_owned()],
            &models,
        )
        .expect("a previously saved provider must not block unrelated settings changes");

        assert_eq!(warnings.len(), 1);
        assert_eq!(warnings[0].code, "proxy_provider_membership_stale");
    }

    #[test]
    fn proxy_provider_membership_rejects_new_unknown_provider() {
        let models = vec![model("gateway", "fallback")];
        let error = validate_proxy_provider_membership(&["missing".to_owned()], &[], &models)
            .expect_err("a newly added provider must exist in the current model catalog");

        assert!(error.contains("missing"));
    }

    #[test]
    fn fallback_selector_validation_accepts_roles_models_and_wildcards() {
        for selector in [
            "default",
            "provider/model:high",
            "provider/*",
            "openrouter/google/*",
            "@slow:xhigh",
        ] {
            assert!(validate_fallback_selector(selector).is_ok(), "{selector}");
        }
        for selector in ["provider/", "provider/*/model", "provider/ bad/*"] {
            assert!(validate_fallback_selector(selector).is_err(), "{selector}");
        }
    }

    #[test]
    fn deep_fallback_graph_detects_cycles_without_recursive_stack_growth() {
        let mut graph = (0..12_000)
            .map(|index| (format!("node-{index}"), vec![format!("node-{}", index + 1)]))
            .collect::<BTreeMap<_, _>>();
        graph.insert(
            "shared".to_owned(),
            vec!["node-0".to_owned(), "node-6000".to_owned()],
        );
        let mut visiting = BTreeSet::new();
        let mut visited = BTreeSet::new();
        assert!(!fallback_graph_has_cycle(
            "shared",
            &graph,
            &mut visiting,
            &mut visited
        ));
        drop((visiting, visited));
        graph.insert("node-12000".to_owned(), vec!["node-0".to_owned()]);
        let mut visiting = BTreeSet::new();
        let mut visited = BTreeSet::new();
        assert!(fallback_graph_has_cycle(
            "node-0",
            &graph,
            &mut visiting,
            &mut visited
        ));
    }

    #[test]
    fn model_config_warnings_detect_weight_missing_duplicates_and_cycles() {
        let roles = BTreeMap::from([
            ("default".to_owned(), "codex-lb/gpt-5.6-sol:max".to_owned()),
            ("slow".to_owned(), "codex-lb/gpt-5.6-sol:max".to_owned()),
            ("smol".to_owned(), "codex-lb/gpt-5.6-sol:max".to_owned()),
            (
                "advisor".to_owned(),
                "google-antigravity/gemini-3.8-flash:high".to_owned(),
            ),
        ]);
        let chains = BTreeMap::from([
            ("default".to_owned(), vec!["@advisor".to_owned()]),
            (
                "advisor".to_owned(),
                vec![
                    "google-antigravity/gemini-3.8-flash:high".to_owned(),
                    "retired/model:high".to_owned(),
                    "retired/model:low".to_owned(),
                    "@default".to_owned(),
                ],
            ),
        ]);
        let models = vec![
            model("codex-lb", "gpt-5.6-sol"),
            model("google-antigravity", "gemini-3.8-flash"),
        ];

        let codes = build_model_config_warnings(&roles, &chains, &models)
            .into_iter()
            .map(|warning| warning.code)
            .collect::<BTreeSet<_>>();

        for expected in [
            "default_equals_slow",
            "light_role_not_lighter",
            "fallback_repeats_primary",
            "fallback_missing_model",
            "fallback_duplicate",
            "fallback_cycle",
        ] {
            assert!(codes.contains(expected), "missing warning {expected}");
        }
    }

    #[test]
    fn opaque_and_overlapping_credential_echoes_are_removed_before_warning_transport() {
        let env = HashMap::from([
            ("FIRST".to_owned(), "opaque-xy".to_owned()),
            ("SECOND".to_owned(), "opaque-xy-more".to_owned()),
            ("EMPTY".to_owned(), String::new()),
        ]);
        let error = sanitize_omp_error(
            "catalog unavailable; opaque-xy-more and opaque-xy rejected",
            &env,
        );
        assert!(!error.contains("opaque-xy"));
        assert!(!error.contains("-more"));
        assert!(error.contains("catalog unavailable"));
    }

    #[test]
    fn antigravity_usage_is_applied_per_model_family_across_accounts() {
        let usage = parse_usage_reports(
            &serde_json::json!({
                "reports": [
                    {
                        "provider": "google-antigravity",
                        "limits": [
                            {"id": "anthropic", "label": "Usage (Anthropic)", "amount": {"usedFraction": 1.0}, "status": "exhausted"},
                            {"id": "openai", "label": "Usage (OpenAI)", "amount": {"usedFraction": 1.0}, "status": "exhausted"},
                            {"id": "google", "label": "Usage (Google)", "amount": {"usedFraction": 0.0}, "status": "ok"}
                        ]
                    },
                    {
                        "provider": "google-antigravity",
                        "limits": [
                            {"id": "anthropic", "label": "Usage (Anthropic)", "amount": {"usedFraction": 1.0}, "status": "exhausted"},
                            {"id": "openai", "label": "Usage (OpenAI)", "amount": {"usedFraction": 1.0}, "status": "exhausted"},
                            {"id": "google", "label": "Usage (Google)", "amount": {"usedFraction": 0.23}, "status": "ok"}
                        ]
                    }
                ]
            }),
            &[],
            None,
        );
        let mut models = vec![
            model("google-antigravity", "gemini-3.1-pro"),
            model("google-antigravity", "tab_flash_lite_preview"),
            model("google-antigravity", "claude-sonnet-4-6"),
            model("google-antigravity", "gpt-oss-120b"),
        ];
        apply_usage_to_models(&mut models, &usage);

        assert!(models[0].available);
        assert_eq!(models[0].status, "ok");
        assert!(models[1].available);
        assert!(!models[2].available);
        assert_eq!(models[2].status, "exhausted");
        assert!(!models[3].available);
        assert_eq!(models[3].status, "exhausted");

        let provider = summarize_provider_usage(usage.get("google-antigravity").unwrap());
        assert!(provider.available);
        assert_eq!(provider.status, "limited");
    }

    #[test]
    fn one_available_account_keeps_the_model_family_available() {
        let usage = parse_usage_reports(
            &serde_json::json!({
                "reports": [
                    {"provider": "google-antigravity", "limits": [
                        {"label": "Usage (Google)", "amount": {"usedFraction": 1.0}, "status": "exhausted"}
                    ]},
                    {"provider": "google-antigravity", "limits": [
                        {"label": "Usage (Google)", "amount": {"usedFraction": 0.4}, "status": "ok"}
                    ]}
                ]
            }),
            &[],
            None,
        );
        let mut models = vec![model("google-antigravity", "gemini-3.1-pro")];
        apply_usage_to_models(&mut models, &usage);
        assert!(models[0].available);
        assert_eq!(models[0].status, "ok");
        assert_eq!(models[0].detail.as_deref(), Some("Google: 1/2"));
    }

    #[test]
    fn anthropic_shared_and_tier_limits_stay_correlated_per_account() {
        let usage = parse_usage_reports(
            &serde_json::json!({
                "reports": [
                    {"provider": "anthropic", "limits": [
                        {"id": "anthropic:5h", "label": "Claude 5 Hour", "scope": {"shared": true}, "amount": {"usedFraction": 1.0}, "status": "exhausted"},
                        {"id": "anthropic:7d:fable", "label": "Claude 7 Day (Fable)", "scope": {"tier": "fable"}, "amount": {"usedFraction": 0.2}, "status": "ok"}
                    ]},
                    {"provider": "anthropic", "limits": [
                        {"id": "anthropic:5h", "label": "Claude 5 Hour", "scope": {"shared": true}, "amount": {"usedFraction": 0.2}, "status": "ok"},
                        {"id": "anthropic:7d:fable", "label": "Claude 7 Day (Fable)", "scope": {"tier": "fable"}, "amount": {"usedFraction": 1.0}, "status": "exhausted"}
                    ]}
                ]
            }),
            &[],
            None,
        );
        let mut models = vec![
            model("anthropic", "claude-fable-4-5"),
            model("anthropic", "claude-opus-4-6"),
        ];

        apply_usage_to_models(&mut models, &usage);

        assert!(!models[0].available);
        assert_eq!(models[0].status, "exhausted");
        assert!(models[1].available);
        assert_eq!(models[1].status, "ok");
    }

    const ZAI_NOW: u64 = 1_900_000_000_000;
    fn zai_report(id: u64) -> Value {
        // OMP 19.9.2 zai-usage.test.ts:43–64, with the monthly feature exhausted.
        serde_json::json!({"provider":"zai","fetchedAt":ZAI_NOW - 10_000,"metadata":{"credentialId":id},
        "limits":[
            {"id":"zai:features:zread:1mo","label":"ZAI Zread Quota","scope":{"provider":"zai","windowId":"1mo","shared":false,"tier":"zread"},"window":{"id":"1mo","label":"Monthly","durationMs":2592000000_u64},"amount":{"used":100,"limit":100,"usedFraction":1.0,"remainingFraction":0.0,"unit":"requests"},"status":"exhausted"},
            {"id":"zai:tokens:5h","label":"ZAI 5 Hours Token Quota","scope":{"provider":"zai","windowId":"5h","shared":true},"window":{"id":"5h","label":"5 Hours","durationMs":18000000,"resetsAt":ZAI_NOW+1000},"amount":{"usedFraction":0.82,"remainingFraction":0.18,"unit":"tokens"},"status":"ok"},
            {"id":"zai:tokens:1w","label":"ZAI Weekly Token Quota","scope":{"provider":"zai","windowId":"1w","shared":true},"window":{"id":"1w","label":"Weekly","durationMs":604800000,"resetsAt":ZAI_NOW+2000},"amount":{"usedFraction":0.38,"remainingFraction":0.62,"unit":"tokens"},"status":"ok"}
        ]})
    }

    #[test]
    fn zai_scoped_feature_model_and_credential_estimates() {
        let wire = serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[zai_report(41)]});
        let snapshot = parse_usage_snapshot_at(&wire, Some(ZAI_NOW));
        let mut models = vec![];
        for kind in [Some("chat"), Some("image"), None] {
            let mut item = serde_json::json!({"provider":"zai","id":"glm-fixture"});
            if let Some(kind) = kind {
                item["kind"] = serde_json::json!(kind);
            }
            models.push(parse_model(&item).unwrap());
        }
        apply_usage_to_models(&mut models, &snapshot.providers);
        assert!(models[0].available);
        assert_eq!(models[0].status, "ok");
        assert!(!models[1].available);
        assert!(!models[2].available);
        let creds = build_credentials_from_sources(
            BTreeMap::new(),
            &HashMap::new(),
            &models,
            &snapshot.providers,
            &BTreeSet::new(),
            |_| false,
        );
        assert!(creds[0].available);
        assert_eq!(creds[0].status, "limited");
    }

    #[test]
    fn zai_scoped_feature_card_keeps_raw_exhausted_meter() {
        let snapshot = parse_usage_snapshot_at(
            &serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[zai_report(41)]}),
            Some(ZAI_NOW),
        );
        let c = &snapshot.accounts[0];
        assert!(c.routing_eligible);
        assert_eq!(c.status, "limited");
        assert_eq!(c.routes.len(), 1);
        assert_eq!(c.routes[0].id, "zai:chat");
        assert_eq!(c.routes[0].status, "ready");
        assert_eq!(c.limits.len(), 3);
        assert_eq!(c.limits[0].id, "zai:features:zread:1mo");
        assert_eq!(c.limits[0].used_percent, Some(100.0));
        assert_eq!(c.limits[0].status, "exhausted");
    }

    #[test]
    fn zai_only_changes_independently_identified_rows_with_a_complete_healthy_pool() {
        let good = zai_report(41);
        let mut bad = zai_report(42);
        let token = &mut bad["limits"][1];
        token["status"] = serde_json::json!("exhausted");
        token["amount"]["usedFraction"] = serde_json::json!(1.0);
        token["amount"]["remainingFraction"] = serde_json::json!(0.0);
        let feature = &mut bad["limits"][0];
        feature["status"] = serde_json::json!("ok");
        feature["amount"] =
            serde_json::json!({"unit":"requests","usedFraction":0.2,"remainingFraction":0.8});
        for (a, b, good_index) in [(&good, &bad, 0), (&bad, &good, 1)] {
            let snap = parse_usage_snapshot_at(
                &serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[a,b]}),
                Some(ZAI_NOW),
            );
            let expected = usage_account_id("zai", &usage_account_identity(&good, good_index));
            assert_eq!(snap.accounts.len(), 2);
            for c in snap.accounts {
                assert_eq!(c.routing_eligible, c.id == expected);
                assert_eq!(c.limits.len(), 3);
            }
            assert!(snap.providers["zai"].scoped_chat_status.is_some());
        }
        let no = |wire: Value| {
            let snap = parse_usage_snapshot_at(&wire, Some(ZAI_NOW));
            assert!(
                snap.providers
                    .values()
                    .all(|p| p.scoped_chat_status.is_none()),
                "{wire}"
            );
            assert!(
                snap.accounts
                    .iter()
                    .all(|a| a.routes.iter().all(|r| r.id != "zai:chat")),
                "{wire}"
            );
        };
        for peer_id in [
            serde_json::json!(41),
            serde_json::json!("41"),
            Value::Null,
            serde_json::json!(-1),
            serde_json::json!(0),
        ] {
            let mut peer = bad.clone();
            peer["metadata"]["credentialId"] = peer_id;
            no(
                serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[good,peer]}),
            );
        }
        for (key, row) in [
            (
                "disabledCredentials",
                serde_json::json!({"provider":"zai","id":41}),
            ),
            (
                "disabledCredentials",
                serde_json::json!({"provider":"zai","id":42,"credentialId":41}),
            ),
            (
                "accountsWithoutUsage",
                serde_json::json!({"provider":"zai","credentialId":41}),
            ),
            (
                "accountsWithoutUsage",
                serde_json::json!({"provider":"zai","type":"api_key","usageAuthRejected":403}),
            ),
            (
                "orgPolicyRejectedAccounts",
                serde_json::json!({"provider":"zai","credentialId":41}),
            ),
        ] {
            let mut wire = serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[good]});
            wire[key] = serde_json::json!([row]);
            no(wire);
        }
        let mut alias_a = good.clone();
        alias_a["metadata"]["email"] = serde_json::json!("A@example.test");
        let mut alias_b = bad.clone();
        alias_b["metadata"]["email"] = serde_json::json!("a@example.test");
        no(
            serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[alias_a,alias_b]}),
        );
        for (path, value) in [
            ("/provider", serde_json::json!("zhipu")),
            ("/fetchedAt", serde_json::json!(ZAI_NOW + 1)),
            ("/fetchedAt", serde_json::json!(ZAI_NOW - 700_000)),
            ("/limits/0/scope/tier", serde_json::json!("general")),
            ("/limits/0/scope/shared", serde_json::json!(true)),
            ("/limits/1/scope/shared", Value::Null),
            ("/limits/0/id", serde_json::json!("zai:features:future:1mo")),
            ("/limits/1/scope/provider", serde_json::json!("other")),
            ("/limits/1/window/id", serde_json::json!("1w")),
            ("/limits/1/window/resetsAt", serde_json::json!(ZAI_NOW)),
            ("/limits/2/status", serde_json::json!("exhausted")),
            ("/limits/1/amount/unit", serde_json::json!("other")),
            ("/limits/0/amount/remainingFraction", serde_json::json!(1.0)),
            ("/limits/1/amount/usedFraction", Value::Null),
            ("/limits/0/amount/used", serde_json::json!(0)),
        ] {
            let mut r = good.clone();
            *r.pointer_mut(path).unwrap() = value;
            no(
                serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[r]}),
            );
        }
        for m in [
            serde_json::json!({"credentialId":41,"credentialIds":[41,42]}),
            serde_json::json!({"credentialId":41,"credentialIds":[]}),
            serde_json::json!({"credentialId":41,"headersUpdatedAt":ZAI_NOW}),
            serde_json::json!({"credentialId":41,"allowed":false}),
        ] {
            let mut r = good.clone();
            r["metadata"] = m;
            no(
                serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[r]}),
            );
        }
        for idx in [vec![0], vec![0, 1], vec![1, 2], vec![0, 1, 1, 2]] {
            let mut r = good.clone();
            r["limits"] = serde_json::json!(idx
                .iter()
                .map(|&i: &usize| &good["limits"][i])
                .collect::<Vec<_>>());
            no(
                serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[r]}),
            );
        }
        let mut conflict = good.clone();
        conflict["credentialId"] = serde_json::json!(42);
        no(
            serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[conflict]}),
        );
        let snap = parse_usage_snapshot_at_with_policy(
            &serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[good]}),
            Some(ZAI_NOW),
            CodexGlobalReserve::Inactive,
            &BTreeSet::from(["zai".to_owned()]),
        );
        assert!(snap.providers["zai"].scoped_chat_status.is_none());
    }

    #[test]
    fn zai_absent_policy_is_not_evidence_against_global_reserve() {
        let r = zai_report(41);
        let has = |r: &Value, reserve| {
            parse_usage_snapshot_at_with_reserve(
                &serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[r]}),
                Some(ZAI_NOW),
                reserve,
            )
            .providers["zai"]
                .scoped_chat_status
                .is_some()
        };
        assert!(!has(&r, CodexGlobalReserve::PossibleFailClosed(None)));
        assert!(!has(&r, CodexGlobalReserve::PossibleFailClosed(Some(18.0))));
        assert!(has(&r, CodexGlobalReserve::PossibleFailClosed(Some(5.0))));
        let mut r = r;
        r["policy"] = serde_json::json!({"priority":0,"state":"eligible","reservePct":5,"reserveSource":"global","remainingPct":18,"scopedExhausted":["zai:features:zread:1mo"]});
        assert!(has(&r, CodexGlobalReserve::PossibleFailClosed(Some(5.0))));
        assert!(!has(&r, CodexGlobalReserve::PossibleFailClosed(Some(10.0))));
        for (key, v) in [
            ("scopedExhausted", serde_json::json!(["zai:tokens:5h"])),
            ("reservePct", serde_json::json!(18)),
            ("remainingPct", serde_json::json!(19)),
            ("state", serde_json::json!("inside-reserve")),
        ] {
            let mut peer = r.clone();
            peer["policy"][key] = v;
            assert!(!has(&peer, CodexGlobalReserve::Inactive));
        }
    }

    // Exact normalized absolute counters from OMP 19.9.2 zai-usage.test.ts:
    // the provider's raw remaining is one credit less than limit - used.
    // Read the numbers as JSON, as Desktop does with actual CLI output.
    fn zai_credit_report() -> Value {
        let mut r = zai_report(41);
        r["metadata"]["planType"] = serde_json::json!("pro");
        for (i, suffix, label, amount) in [
            (
                1,
                "5h",
                "5 Hours",
                r#"{"used":1438,"limit":12000,"remaining":10561,"usedFraction":0.11983333333333333,"remainingFraction":0.8801666666666667,"unit":"credits"}"#,
            ),
            (
                2,
                "1w",
                "Weekly",
                r#"{"used":2254,"limit":60000,"remaining":57745,"usedFraction":0.037566666666666665,"remainingFraction":0.9624333333333334,"unit":"credits"}"#,
            ),
        ] {
            let row = &mut r["limits"][i];
            row["id"] = serde_json::json!(format!("zai:credits:{suffix}"));
            row["label"] = serde_json::json!(format!("ZAI {label} Credit Quota"));
            row["window"].as_object_mut().unwrap().remove("resetsAt");
            row["amount"] = serde_json::from_str(amount).unwrap();
        }
        r
    }

    #[test]
    fn zai_captured_credit_counters_preserve_chat_with_exhausted_feature() {
        let r = zai_credit_report();
        let wire =
            serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[r]});
        let snapshot = parse_usage_snapshot_at(&wire, Some(ZAI_NOW));
        let c = &snapshot.accounts[0];
        assert!(c.routing_eligible);
        assert_eq!(c.status, "limited");
        assert_eq!(c.limits[0].status, "exhausted");
        assert_eq!(c.limits[0].used_percent, Some(100.0));
        assert_eq!(c.routes[0].id, "zai:chat");
        assert_eq!(c.routes[0].status, "ready");
        let mut chat =
            parse_model(&serde_json::json!({"provider":"zai","id":"fixture","kind":"chat"}))
                .unwrap();
        apply_usage_to_models(std::slice::from_mut(&mut chat), &snapshot.providers);
        assert!(chat.available);
    }

    #[test]
    fn zai_captured_credit_counters_do_not_use_discrepancy_to_extend_reserve_or_lift_denial() {
        let r = zai_credit_report();
        let has = |r: &Value, reserve| {
            parse_usage_snapshot_at_with_reserve(
                &serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[r]}),
                Some(ZAI_NOW),
                reserve,
            )
            .providers["zai"]
                .scoped_chat_status
                .is_some()
        };
        let raw_pct = 100.0 * 10561.0 / 12000.0;
        let normalized_pct = 100.0 * (1.0 - 1438.0 / 12000.0);
        let margin = (raw_pct + normalized_pct) / 2.0;
        assert!(has(
            &r,
            CodexGlobalReserve::PossibleFailClosed(Some(raw_pct - 0.01))
        ));
        assert!(!has(
            &r,
            CodexGlobalReserve::PossibleFailClosed(Some(raw_pct))
        ));
        assert!(!has(
            &r,
            CodexGlobalReserve::PossibleFailClosed(Some(margin))
        ));
        let mut policy = r.clone();
        policy["policy"] = serde_json::json!({"state":"eligible","reservePct":margin,"reserveSource":"override","remainingPct":88.0,"scopedExhausted":["zai:features:zread:1mo"]});
        assert!(!has(&policy, CodexGlobalReserve::Inactive));
        for left in [10560, 10563, 0] {
            let mut r = r.clone();
            r["limits"][1]["amount"]["remaining"] = serde_json::json!(left);
            assert!(!has(&r, CodexGlobalReserve::Inactive), "remaining={left}");
        }
        // A genuine ratio contradiction cannot hide behind decoder
        // rounding (or the generic absolute-counter tolerance).
        let mut off_ratio = r.clone();
        let used = f64::from_bits((1438.0_f64 / 12000.0).to_bits() + 2);
        off_ratio["limits"][1]["amount"]["usedFraction"] = serde_json::json!(used);
        off_ratio["limits"][1]["amount"]["remainingFraction"] = serde_json::json!(1.0 - used);
        assert!(!has(&off_ratio, CodexGlobalReserve::Inactive));
        for left in [8_000_000_000_001_u64, 7_999_999_999_998] {
            let mut large = r.clone();
            large["limits"][1]["amount"] = serde_json::json!({"unit":"credits","used":1_000_000_000_000_u64,"limit":9_000_000_000_000_u64,"remaining":left,"usedFraction":1.0/9.0,"remainingFraction":1.0-1.0/9.0});
            assert!(!has(&large, CodexGlobalReserve::Inactive));
        }
        let mut r = r;
        r["limits"][1]["amount"]["unit"] = serde_json::json!("tokens");
        r["limits"][1]["id"] = serde_json::json!("zai:tokens:5h");
        r["limits"][1]["label"] = serde_json::json!("ZAI 5 Hours Token Quota");
        assert!(!has(&r, CodexGlobalReserve::Inactive));
    }

    #[test]
    fn zai_r2_requires_explicit_cli_tombstone_and_unreported_collections() {
        let wire = serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[zai_report(41)]});
        let has = |v: &Value| {
            parse_usage_snapshot_at(v, Some(ZAI_NOW)).providers["zai"]
                .scoped_chat_status
                .is_some()
        };
        assert!(has(&wire));
        for key in ["accountsWithoutUsage", "disabledCredentials"] {
            let mut absent = wire.clone();
            absent.as_object_mut().unwrap().remove(key);
            assert!(!has(&absent), "{key}");
            for bad in [Value::Null, serde_json::json!({})] {
                let mut malformed = wire.clone();
                malformed[key] = bad;
                assert!(!has(&malformed), "{key}");
            }
        }
        let mut unrelated = wire;
        unrelated["disabledCredentials"] = serde_json::json!([{"provider":"another","id":41}]);
        assert!(has(&unrelated));
    }

    #[test]
    fn zai_r2_policyless_candidate_must_not_omit_active_same_provider_diagnostics() {
        let good = zai_report(41);
        let mut bad = zai_report(42);
        let policy = serde_json::json!({"state":"inside-reserve","reservePct":20,"reserveSource":"override","remainingPct":18,"scopedExhausted":["zai:features:zread:1mo"]});
        let has = |r: &Value| {
            parse_usage_snapshot_at(r, Some(ZAI_NOW)).providers["zai"]
                .scoped_chat_status
                .is_some()
        };
        for present in [policy.clone(), Value::Null] {
            bad["policy"] = present;
            let wire = serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[good,bad]});
            assert!(!has(&wire));
        }
        bad["provider"] = serde_json::json!("another");
        let wire = serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[good,bad]});
        assert!(has(&wire));
        let mut good = good;
        good["policy"] = serde_json::json!({"state":"eligible","reservePct":0,"reserveSource":"override","remainingPct":18,"scopedExhausted":["zai:features:zread:1mo"]});
        bad["provider"] = serde_json::json!("zai");
        bad["policy"] = policy;
        let wire = serde_json::json!({"accountsWithoutUsage":[],"disabledCredentials":[],"reports":[good,bad]});
        assert!(has(&wire)); // independently verified candidate
    }

    const STENCIL_REPORT_NOW: u64 = 1_900_000_000_000;

    // OMP 19.9.0 stencil.ts::windowLimit and stencil-usage.test.ts:93-115.
    fn stencil_window(window: &str, used: f64, status: &str) -> Value {
        let (label, duration_ms) = match window {
            "5h" => ("5 Hour", 5 * 3_600_000_u64),
            "7d" => ("Weekly", 7 * 86_400_000_u64),
            "30d" => ("30 Day", 30 * 86_400_000_u64),
            _ => panic!("unknown fixture window"),
        };
        let media = window == "30d";
        let mut scope = serde_json::json!({"provider": "stencil", "windowId": window});
        if media {
            scope["tier"] = serde_json::json!("media");
        } else {
            scope["shared"] = serde_json::json!(true);
        }
        serde_json::json!({
            "id": format!("stencil:{window}"),
            "label": if media { "omp pass media" } else { "omp pass" },
            "scope": scope,
            "window": {"id": window, "label": label, "durationMs": duration_ms,
                "resetsAt": 1_902_000_000_000_u64},
            "amount": {"used": used * 100.0, "limit": 100,
                "remaining": (100.0 - used * 100.0).max(0.0),
                "usedFraction": used, "remainingFraction": (1.0 - used).max(0.0), "unit": "percent"},
            "status": status,
        })
    }

    fn stencil_report(account: &str, chat_exhausted: bool, media_exhausted: bool) -> Value {
        serde_json::json!({
            "provider": "stencil", "fetchedAt": STENCIL_REPORT_NOW - 10_000,
            "metadata": {"accountId": account, "workspaceId": account, "planStatus": "active"},
            "limits": [
                stencil_window("5h", if chat_exhausted { 1.0 } else { 0.1 },
                    if chat_exhausted { "exhausted" } else { "ok" }),
                stencil_window("7d", 0.2, "ok"),
                stencil_window("30d", if media_exhausted { 1.0 } else { 0.2 },
                    if media_exhausted { "exhausted" } else { "ok" })
            ]
        })
    }

    #[test]
    fn stencil_separate_media_budget_does_not_block_explicit_chat_or_promote_media() {
        let report = stencil_report("synthetic-stencil-a", false, true);
        let wire = serde_json::json!({"reports": [report]});
        let snapshot = parse_usage_snapshot_at(&wire, Some(STENCIL_REPORT_NOW));
        let account = &snapshot.accounts[0];
        assert!(account.routing_eligible);
        assert_eq!(account.status, "limited");
        assert_eq!(account.routes.len(), 1);
        assert_eq!(account.routes[0].id, "stencil:chat");
        assert_eq!(account.routes[0].status, "ready");
        assert_eq!(account.limits.len(), 3);
        assert_eq!(account.limits[2].id, "stencil:30d");
        assert_eq!(account.limits[2].status, "exhausted");
        assert_eq!(account.limits[2].used_percent, Some(100.0));
        assert_eq!(account.limits[2].resets_at, Some(1_902_000_000_000));

        let mut kinds = [
            "chat", "image", "video", "audio", "tts", "3d", "stt", "judge", "future",
        ]
        .into_iter()
        .map(|kind| {
            parse_model(&serde_json::json!({
                "provider": "stencil", "id": format!("fixture-{kind}"), "kind": kind
            }))
            .unwrap()
        })
        .collect::<Vec<_>>();
        kinds.push(
            parse_model(&serde_json::json!({"provider": "stencil", "id": "missing-kind"})).unwrap(),
        );
        apply_usage_to_models(&mut kinds, &snapshot.providers);
        assert!(kinds[0].available);
        assert_eq!(kinds[0].status, "ok");
        for model in &kinds[1..] {
            assert!(!model.available, "must not promote {}", model.kind);
            assert_eq!(model.status, "exhausted");
        }
        assert_eq!(kinds.last().unwrap().kind, "chat"); // legacy default, not new authority
        assert!(serde_json::to_value(&kinds[0])
            .unwrap()
            .get("kindReported")
            .is_none());

        let credentials = build_credentials_from_sources(
            BTreeMap::new(),
            &HashMap::new(),
            &kinds,
            &snapshot.providers,
            &BTreeSet::new(),
            |_| false,
        );
        assert_eq!(credentials.len(), 1);
        assert!(credentials[0].available);
        assert_eq!(credentials[0].status, "limited"); // overall health, separate media exhausted
    }

    #[test]
    fn stencil_shared_chat_exhaustion_and_older_reports_keep_baseline() {
        let mut old = stencil_report("older", false, false);
        let _ = old["limits"].as_array_mut().unwrap().pop();
        let reverse = stencil_report("reverse", true, false);
        for (report, available) in [(old, true), (reverse, false)] {
            let wire = serde_json::json!({"reports": [report]});
            let snapshot = parse_usage_snapshot_at(&wire, Some(STENCIL_REPORT_NOW));
            let mut chat = model("stencil", "generic-chat");
            apply_usage_to_models(std::slice::from_mut(&mut chat), &snapshot.providers);
            assert_eq!(chat.available, available);
            assert_eq!(snapshot.accounts[0].routing_eligible, available);
            assert_eq!(snapshot.accounts[0].routes[0].id, "general");
        }
    }

    #[test]
    fn stencil_mixed_accounts_are_independent_and_other_provider_unchanged() {
        let a = stencil_report("account-a", false, true);
        let b = stencil_report("account-b", true, false);
        let mut foreign = a.clone();
        foreign["provider"] = serde_json::json!("sub2api");
        let wire = serde_json::json!({"reports": [a, b, foreign]});
        let snapshot = parse_usage_snapshot_at(&wire, Some(STENCIL_REPORT_NOW));
        let routable = snapshot
            .accounts
            .iter()
            .filter(|account| account.routing_eligible)
            .collect::<Vec<_>>();
        assert_eq!(routable.len(), 1);
        assert_eq!(routable[0].provider, "stencil");
        assert_eq!(routable[0].routes[0].id, "stencil:chat");
        let mut chat = model("stencil", "gpt-fixture");
        let mut image = model("stencil", "gpt-fixture-image");
        image.kind = "image".to_owned();
        let other = model("sub2api", "gpt-fixture");
        let mut models = [chat.clone(), image, other];
        apply_usage_to_models(&mut models, &snapshot.providers);
        assert!(models[0].available);
        assert!(!models[1].available);
        assert!(!models[2].available);
        // Both directions use the same account identity, not a combination of
        // chat windows from different accounts.
        let mut opposite = stencil_report("account-a", true, false);
        opposite["accountKey"] = serde_json::json!("different-key");
        let wire = serde_json::json!({
            "reports": [stencil_report("account-a", false, true), opposite]
        });
        let duplicate = parse_usage_snapshot_at(&wire, Some(STENCIL_REPORT_NOW));
        apply_usage_to_models(std::slice::from_mut(&mut chat), &duplicate.providers);
        assert!(!chat.available);
        let wire = serde_json::json!({
            "reports": [stencil_report("account-a", false, true)],
            "disabledCredentials": [{"provider": "stencil", "accountId": "account-a"}]
        });
        let disabled = parse_usage_snapshot_at(&wire, Some(STENCIL_REPORT_NOW));
        apply_usage_to_models(std::slice::from_mut(&mut chat), &disabled.providers);
        assert!(!chat.available);
    }

    #[test]
    fn stencil_new_chat_relief_requires_exact_current_noncontradictory_report() {
        let valid = stencil_report("synthetic", false, true);
        let mut malformed = Vec::new();
        for (pointer, value) in [
            ("/limits/2/scope/provider", serde_json::json!("other")),
            ("/limits/2/scope/tier", serde_json::json!("other")),
            ("/limits/2/scope/windowId", serde_json::json!("7d")),
            ("/limits/2/window/id", serde_json::json!("7d")),
            ("/limits/2/id", serde_json::json!("stencil:other")),
            ("/limits/2/amount/unit", serde_json::json!("credits")),
            ("/limits/0/amount/used", serde_json::json!(100.0)),
            ("/limits/0/scope/shared", serde_json::json!(false)),
            ("/limits/0/status", serde_json::json!("future")),
            ("/metadata/planStatus", serde_json::json!("inactive")),
            ("/metadata/accountId", Value::Null),
            (
                "/fetchedAt",
                serde_json::json!(STENCIL_REPORT_NOW - 700_000),
            ),
            ("/fetchedAt", serde_json::json!(STENCIL_REPORT_NOW + 1)),
        ] {
            let mut row = valid.clone();
            *row.pointer_mut(pointer).unwrap() = value;
            malformed.push(row);
        }
        let mut missing = valid.clone();
        missing["limits"].as_array_mut().unwrap().remove(0);
        malformed.push(missing);
        let mut only_media = valid.clone();
        let _ = only_media["limits"].as_array_mut().unwrap().drain(..2);
        malformed.push(only_media);
        let mut duplicate_window = valid.clone();
        duplicate_window["limits"][1] = valid["limits"][0].clone();
        malformed.push(duplicate_window);
        let mut shared_media = valid.clone();
        shared_media["limits"][2]["scope"]["shared"] = serde_json::json!(true);
        malformed.push(shared_media);
        let mut merged = valid.clone();
        merged["metadata"]["credentialIds"] = serde_json::json!([1, 2]);
        malformed.push(merged);
        let mut conflicting = valid.clone();
        conflicting["accountId"] = serde_json::json!("other-account");
        malformed.push(conflicting);
        let mut inconsistent_policy = valid.clone();
        inconsistent_policy["policy"] = serde_json::json!({
            "state": "eligible", "reservePct": 0, "reserveSource": "override", "remainingPct": 0
        });
        malformed.push(inconsistent_policy);
        let mut refused = valid.clone();
        refused["policy"] = serde_json::json!({
            "state": "inside-reserve", "reservePct": 90,
            "reserveSource": "override", "remainingPct": 80
        });
        malformed.push(refused);
        for row in malformed {
            let wire = serde_json::json!({"reports": [row]});
            let snapshot = parse_usage_snapshot_at(&wire, Some(STENCIL_REPORT_NOW));
            let mut chat = model("stencil", "fixture-chat");
            apply_usage_to_models(std::slice::from_mut(&mut chat), &snapshot.providers);
            assert!(!chat.available, "must not promote {wire}");
            assert!(
                !snapshot.accounts[0].routing_eligible,
                "must not promote {wire}"
            );
        }
        let wire = serde_json::json!({"reports": [valid]});
        for (reserve, available) in [(Some(10.0), true), (Some(90.0), false), (None, false)] {
            let snapshot = parse_usage_snapshot_at_with_reserve(
                &wire,
                Some(STENCIL_REPORT_NOW),
                CodexGlobalReserve::PossibleFailClosed(reserve),
            );
            let mut chat = model("stencil", "fixture-chat");
            apply_usage_to_models(std::slice::from_mut(&mut chat), &snapshot.providers);
            assert_eq!(chat.available, available);
        }
    }

    #[test]
    fn stencil_relief_respects_normalized_and_partial_negative_identities() {
        let mut a = stencil_report("Account-A", false, true);
        a["metadata"]["email"] = serde_json::json!("Member@Example.test");
        a["metadata"]["credentialId"] = serde_json::json!(41);
        let mut b = stencil_report("Account-B", false, true);
        b["email"] = serde_json::json!("other@example.test");
        b["metadata"]["credentialId"] = serde_json::json!(42);
        let rejected_rows = [
            serde_json::json!({
                "provider": "stencil", "email": " member@example.test ", "usageAuthRejected": 401
            }),
            serde_json::json!({
                "provider": "stencil", "accountId": "account-a", "usageAuthRejected": 403
            }),
            serde_json::json!({
                "provider": "stencil", "credentialId": 41, "usageAuthRejected": 403
            }),
            serde_json::json!({
                "provider": "stencil", "metadata": {"email": "member@example.test"},
                "usageAuthRejected": 401
            }),
        ];
        for rejected in rejected_rows {
            let wire = serde_json::json!({
                "reports": [a.clone(), b.clone()], "accountsWithoutUsage": [rejected]
            });
            let snapshot = parse_usage_snapshot_at(&wire, Some(STENCIL_REPORT_NOW));
            let a_id = usage_account_id("stencil", &usage_account_identity(&a, 0));
            let b_id = usage_account_id("stencil", &usage_account_identity(&b, 1));
            let a_card = snapshot.accounts.iter().find(|row| row.id == a_id).unwrap();
            let b_card = snapshot.accounts.iter().find(|row| row.id == b_id).unwrap();
            assert!(!a_card.routing_eligible, "{wire}");
            assert_eq!(a_card.routes[0].id, "general");
            assert!(b_card.routing_eligible, "{wire}");
            assert_eq!(b_card.routes[0].id, "stencil:chat");
            assert_eq!(a_card.limits[2].status, "exhausted");
        }
        let mut duplicate = stencil_report("account-a", true, false);
        duplicate["accountKey"] = serde_json::json!("alternate-card");
        let wire = serde_json::json!({"reports": [a.clone(), duplicate]});
        let snapshot = parse_usage_snapshot_at(&wire, Some(STENCIL_REPORT_NOW));
        assert!(snapshot.providers["stencil"].scoped_chat_status.is_none());

        // These are defensive contradictory snapshots, not evidence that
        // stock OMP retains the same credential's last-good cache after 403.
        // An unresolved same-provider rejected API-key row cannot establish
        // that it belongs to a separate account.
        for (provider, rejected, allowed) in [
            ("stencil", Some(403), false),
            ("stencil", Some(401), false),
            ("stencil", None, true),
            ("sub2api", Some(403), true),
        ] {
            let mut row = serde_json::json!({"provider": provider, "type": "api_key"});
            if let Some(rejected) = rejected {
                row["usageAuthRejected"] = serde_json::json!(rejected);
            }
            let wire = serde_json::json!({
                "reports": [a.clone()], "accountsWithoutUsage": [row]
            });
            let snapshot = parse_usage_snapshot_at(&wire, Some(STENCIL_REPORT_NOW));
            assert_eq!(
                snapshot.providers["stencil"].scoped_chat_status.is_some(),
                allowed,
                "{wire}"
            );
        }
    }

    #[test]
    fn stencil_relief_requires_current_windows_and_consistent_scoped_policy() {
        let valid = stencil_report("fixture", false, true);
        let mut with_policy = valid.clone();
        with_policy["policy"] = serde_json::json!({
            "state": "eligible", "reservePct": 0, "reserveSource": "override",
            "remainingPct": 80, "scopedExhausted": ["stencil:30d"]
        });
        let mut cases = vec![(valid.clone(), true), (with_policy.clone(), true)];
        for scoped in [
            serde_json::json!(["stencil:5h"]),
            serde_json::json!(["stencil:7d", "stencil:30d"]),
            serde_json::json!(["stencil:30d", "stencil:30d"]),
            serde_json::json!(["foreign"]),
            serde_json::json!("stencil:30d"),
            serde_json::json!([]),
            Value::Null,
        ] {
            let mut row = with_policy.clone();
            row["policy"]["scopedExhausted"] = scoped;
            cases.push((row, false));
        }
        let mut warning_media = with_policy.clone();
        warning_media["limits"][2] = stencil_window("30d", 0.9, "warning");
        let warning_wire = serde_json::json!({"reports": [warning_media]});
        let warning = parse_usage_snapshot_at(&warning_wire, Some(STENCIL_REPORT_NOW));
        assert!(warning.providers["stencil"].scoped_chat_status.is_none());
        assert_eq!(warning.accounts[0].routes[0].id, "general");
        assert!(warning.accounts[0].routing_eligible); // preserve already-available baseline

        for (reset, allowed) in [
            (serde_json::json!(STENCIL_REPORT_NOW + 1), true),
            (serde_json::json!(STENCIL_REPORT_NOW - 10_000), true),
            (serde_json::json!(STENCIL_REPORT_NOW), false),
            (serde_json::json!(STENCIL_REPORT_NOW - 1), false),
            (serde_json::json!(0), false),
            (serde_json::json!("1900000000000"), false),
            (Value::Null, false),
        ] {
            let mut row = valid.clone();
            row["limits"][1]["window"]["resetsAt"] = reset;
            cases.push((row, allowed));
        }
        let mut reset_media = valid.clone();
        reset_media["limits"][2]["window"]["resetsAt"] = serde_json::json!(STENCIL_REPORT_NOW);
        cases.push((reset_media, false));
        let mut no_reset = valid.clone();
        let _ = no_reset["limits"][0]["window"]
            .as_object_mut()
            .unwrap()
            .remove("resetsAt");
        cases.push((no_reset, true));
        for (updated, etag, allowed) in [
            (
                serde_json::json!(STENCIL_REPORT_NOW - 10_001),
                Some("fixture-etag"),
                true,
            ),
            (
                serde_json::json!(STENCIL_REPORT_NOW - 10_000),
                Some("fixture-etag"),
                false,
            ),
            (
                serde_json::json!(STENCIL_REPORT_NOW - 9_999),
                Some("fixture-etag"),
                false,
            ),
            (serde_json::json!(STENCIL_REPORT_NOW - 10_001), None, false),
            (
                serde_json::json!(STENCIL_REPORT_NOW - 10_001),
                Some(""),
                false,
            ),
            (serde_json::json!(0), Some("fixture-etag"), false),
            (Value::Null, Some("fixture-etag"), false),
        ] {
            let mut row = valid.clone();
            row["metadata"]["headersUpdatedAt"] = updated;
            if let Some(etag) = etag {
                row["metadata"]["etag"] = serde_json::json!(etag);
            }
            cases.push((row, allowed));
        }
        for (report, allowed) in cases {
            let wire = serde_json::json!({"reports": [report]});
            let snapshot = parse_usage_snapshot_at(&wire, Some(STENCIL_REPORT_NOW));
            assert_eq!(snapshot.accounts[0].routing_eligible, allowed, "{wire}");
            assert_eq!(
                snapshot.providers["stencil"].scoped_chat_status.is_some(),
                allowed,
                "{wire}"
            );
            assert_eq!(snapshot.accounts[0].limits.len(), 3); // raw meters preserved
        }
        let wire = serde_json::json!({"reports": [valid]});
        let disabled = parse_usage_snapshot_at_with_policy(
            &wire,
            Some(STENCIL_REPORT_NOW),
            CodexGlobalReserve::Inactive,
            &BTreeSet::from(["stencil".to_owned()]),
        );
        assert!(!disabled.accounts[0].routing_eligible);
        assert!(disabled.providers["stencil"].scoped_chat_status.is_none());
        assert_eq!(disabled.accounts[0].limits.len(), 3);
    }

    // Mirrors the identity-free, normalized 19.8.15/16 Codex wire contract.
    // No provider calls, fixtures with account credentials, or raw payloads.
    const CREDIT_REPORT_NOW: u64 = 1_800_000_700_000;

    fn codex_credit_report() -> Value {
        serde_json::json!({
            "provider": "openai-codex",
            "fetchedAt": CREDIT_REPORT_NOW - 60_000,
            "metadata": {
                "email": "synthetic@example.test",
                "allowed": true, "limitReached": false,
                "meterStates": {
                    "chat": {"allowed": true, "limitReached": false},
                    "spark": {"allowed": false, "limitReached": true}
                }
            },
            "limits": [
                {
                    "id": "openai-codex:primary", "label": "5h",
                    "scope": {"provider": "openai-codex", "shared": true, "windowId": "5h"},
                    "window": {"id": "5h", "label": "5 hours"},
                    "amount": {"unit": "percent", "usedFraction": 1.0}, "status": "warning"
                },
                {
                    "id": "openai-codex:spark:primary", "label": "Spark",
                    "scope": {"provider": "openai-codex", "shared": true, "windowId": "5h", "tier": "spark", "modelId": "fixture/spark"},
                    "window": {"id": "5h", "label": "5 hours"},
                    "amount": {"unit": "percent", "usedFraction": 1.0}, "status": "exhausted"
                }
            ]
        })
    }

    fn funded_credit_block() -> Value {
        serde_json::json!({
            "balance": "62170.7214510000", "unit": "credits", "hasCredits": true,
            "unlimited": false, "overageLimitReached": false, "spendCapReached": false,
            "includedUsageAllowed": false, "funding": "credits"
        })
    }

    fn credit_spend_cap(status: &str) -> Value {
        serde_json::json!({
            "id": "openai-codex:spend-cap", "label": "Spend cap",
            "scope": {"provider": "openai-codex", "shared": true, "tier": "credits", "windowId": "spend-cap"},
            "window": {"id": "spend-cap", "label": "Spend cap"},
            "amount": {"unit": "credits", "usedFraction": 1.0}, "status": status
        })
    }

    fn assert_codex_credit_route(report: &Value, chat: bool) -> OmpAccountUsageInfo {
        assert_codex_credit_route_at(report, Some(CREDIT_REPORT_NOW), chat)
    }

    fn assert_codex_credit_route_at(
        report: &Value,
        now: Option<u64>,
        chat: bool,
    ) -> OmpAccountUsageInfo {
        assert_codex_credit_route_status(report, now, if chat { "limited" } else { "exhausted" })
    }

    fn assert_codex_credit_route_status(
        report: &Value,
        now: Option<u64>,
        expected_status: &str,
    ) -> OmpAccountUsageInfo {
        let chat = matches!(expected_status, "ok" | "limited");
        let wire = serde_json::json!({"generatedAt": CREDIT_REPORT_NOW, "reports": [report]});
        let snapshot = parse_usage_snapshot_at(&wire, now);
        let account = &snapshot.accounts[0];
        let route = account
            .routes
            .iter()
            .find(|route| route.id == "counter:openai")
            .unwrap();
        assert_eq!(route.routing_eligible, chat, "{report}");
        assert_eq!(
            route.status,
            if expected_status == "ok" {
                "ready"
            } else {
                expected_status
            },
            "{report}"
        );
        assert_eq!(
            snapshot.providers["openai-codex"].families[&ModelFamily::OpenAi].available,
            chat,
            "{report}"
        );
        let mut models = vec![
            model("openai-codex", "gpt-fixture"),
            model("openai-codex", "gpt-fixture-spark"),
        ];
        apply_usage_to_models(&mut models, &snapshot.providers);
        assert_eq!(models[0].available, chat, "{report}");
        assert_eq!(models[0].status, expected_status);
        assert_eq!(
            snapshot.providers["openai-codex"].families[&ModelFamily::OpenAi].status,
            expected_status
        );
        assert!(!models[1].available, "{report}");
        assert_eq!(snapshot.observed_at, Some(CREDIT_REPORT_NOW));
        assert_eq!(
            account.fetched_at,
            report.get("fetchedAt").and_then(Value::as_u64)
        );
        (*account).clone()
    }

    #[test]
    fn codex_credit_warning_preserves_only_the_ordinary_meter_on_old_and_new_reports() {
        let mut report = codex_credit_report();
        // 19.8.15 already reports the explicit allowed meter and warning at
        // exhaustion; there is no normalized credit balance on that wire.
        let old = assert_codex_credit_route(&report, true);
        assert!(old.credits.is_none());
        assert!(serde_json::to_value(old).unwrap().get("credits").is_none());
        report["credits"] = funded_credit_block();
        report["credits"]["unrecognizedPrivate"] = serde_json::json!("SYNTHETIC_IGNORED_FIELD");
        report["raw"] = serde_json::json!({"ignored": "SYNTHETIC_RAW"});
        let account = assert_codex_credit_route(&report, true);
        let serialized = serde_json::to_value(account).unwrap();
        assert_eq!(serialized["credits"], funded_credit_block());
        assert_eq!(serialized["limits"][0]["usedPercent"], 100.0);
        assert_eq!(serialized["limits"][0]["status"], "warning");
        assert!(!serialized.to_string().contains("SYNTHETIC_"));
        // A separate Spark warning is not overage permission for Spark.
        report["limits"][1]["status"] = serde_json::json!("warning");
        assert_codex_credit_route(&report, true);
        // A contradictory display label cannot promote an actual Spark route.
        report["limits"][0]["label"] = serde_json::json!("Spark");
        let authority = codex_report_authority(
            &report,
            Some(CREDIT_REPORT_NOW),
            false,
            CodexGlobalReserve::Inactive,
        );
        let routes = routes_from_usage_report("openai-codex", &report, authority);
        assert!(routes.iter().all(|route| !route.routing_eligible));
        assert_eq!(
            routing_usage_status(&report, &report["limits"][0], authority)
                .unwrap()
                .status,
            "exhausted"
        );
    }

    #[test]
    fn codex_spend_cap_is_display_only_beside_confirmed_plan_windows() {
        let mut report = codex_credit_report();
        report["credits"] = serde_json::json!({
            "unit": "credits", "balance": "0", "funding": "included",
            "includedUsageAllowed": true, "spendCapReached": true
        });
        report["limits"]
            .as_array_mut()
            .unwrap()
            .push(credit_spend_cap("exhausted"));
        let account = assert_codex_credit_route(&report, true);
        assert!(account
            .limits
            .iter()
            .any(|limit| limit.id == "openai-codex:spend-cap" && limit.status == "exhausted"));

        // An ordinary included allowance at 4% remains ready even when the
        // separately displayed credit cap is exhausted.
        report["limits"][0]["amount"]["usedFraction"] = serde_json::json!(0.04);
        report["limits"][0]["status"] = serde_json::json!("ok");
        let snapshot = parse_usage_snapshot_at(
            &serde_json::json!({"reports": [report.clone()]}),
            Some(CREDIT_REPORT_NOW),
        );
        let route = snapshot.accounts[0]
            .routes
            .iter()
            .find(|route| route.id == "counter:openai")
            .unwrap();
        assert!(route.routing_eligible);
        assert_eq!(route.status, "ready");

        // A credit-billed seat has no ordinary plan windows. Its spend cap
        // remains a real meter, and an exhausted cap cannot be bypassed.
        report["credits"] = serde_json::json!({
            "unit": "credits", "balance": null, "funding": "credits", "hasCredits": false, "spendCapReached": false
        });
        report["limits"][0] = credit_spend_cap("warning");
        report["limits"].as_array_mut().unwrap().pop();
        assert_codex_credit_route(&report, true);
        report["credits"]["funding"] = serde_json::json!("included");
        assert_codex_credit_route(&report, false);
        report["credits"]["spendCapReached"] = serde_json::json!(true);
        report["credits"]["funding"] = serde_json::json!("blocked");
        report["limits"][0]["status"] = serde_json::json!("exhausted");
        assert_codex_credit_route(&report, false);
    }

    #[test]
    fn codex_credit_balance_never_promotes_unknown_refused_reserved_or_unrelated_quota() {
        for case in [
            "missing-verdict",
            "missing-chat",
            "top-refusal",
            "chat-refusal",
            "limit-reached",
            "blocked",
            "unknown",
            "spend-cap",
            "overage-cap",
            "malformed-unit",
            "malformed-flag",
            "unsupported-meter",
            "wrong-scope",
            "wrong-account",
            "api-key",
            "conflicting-credential",
            "padded-provider",
            "included-denied",
            "reserve",
            "unknown-reserve",
            "exhausted-status",
            "wrong-unit",
            "wrong-window",
            "missing-window",
            "project-scope",
            "org-scope",
            "conflicting-account-id",
            "fraction-outside-range",
        ] {
            let mut report = codex_credit_report();
            report["credits"] = funded_credit_block();
            match case {
                "missing-verdict" => {
                    report["metadata"]
                        .as_object_mut()
                        .unwrap()
                        .remove("allowed");
                }
                "missing-chat" => {
                    report["metadata"]
                        .as_object_mut()
                        .unwrap()
                        .remove("meterStates");
                }
                "top-refusal" => report["metadata"]["allowed"] = serde_json::json!(false),
                "chat-refusal" => {
                    report["metadata"]["meterStates"]["chat"]["allowed"] = serde_json::json!(false)
                }
                "limit-reached" => report["metadata"]["limitReached"] = serde_json::json!(true),
                "blocked" | "unknown" => report["credits"]["funding"] = serde_json::json!(case),
                "spend-cap" => report["credits"]["spendCapReached"] = serde_json::json!(true),
                "overage-cap" => report["credits"]["overageLimitReached"] = serde_json::json!(true),
                "malformed-unit" => report["credits"]["unit"] = serde_json::json!("usd"),
                "malformed-flag" => report["credits"]["hasCredits"] = serde_json::json!("true"),
                "unsupported-meter" => {
                    report["limits"][0]["id"] = serde_json::json!("openai-codex:other:primary")
                }
                "wrong-scope" => {
                    report["limits"][0]["scope"]["modelId"] = serde_json::json!("another/model")
                }
                "wrong-account" => {
                    report["metadata"]["accountId"] = serde_json::json!("synthetic-owner");
                    report["limits"][0]["scope"]["accountId"] =
                        serde_json::json!("synthetic-other");
                }
                "api-key" => report["credentialType"] = serde_json::json!("api_key"),
                "conflicting-credential" => {
                    report["credentialType"] = serde_json::json!("oauth");
                    report["type"] = serde_json::json!("api_key");
                }
                "padded-provider" => report["provider"] = serde_json::json!("openai-codex "),
                "included-denied" => {
                    report["credits"]["funding"] = serde_json::json!("included");
                    report["credits"]["includedUsageAllowed"] = serde_json::json!(false);
                }
                "reserve" => {
                    report["policy"] =
                        serde_json::json!({"state": "inside-reserve", "reservePct": 10})
                }
                "unknown-reserve" => report["policy"] = serde_json::json!({"state": "unknown"}),
                "exhausted-status" => {
                    report["limits"][0]["status"] = serde_json::json!("exhausted")
                }
                "wrong-unit" => {
                    report["limits"][0]["amount"]["unit"] = serde_json::json!("credits")
                }
                "wrong-window" => {
                    report["limits"][0]["scope"]["windowId"] = serde_json::json!("wrong")
                }
                "missing-window" => {
                    report["limits"][0]["scope"]
                        .as_object_mut()
                        .unwrap()
                        .remove("windowId");
                }
                "project-scope" => {
                    report["limits"][0]["scope"]["projectId"] =
                        serde_json::json!("synthetic-project")
                }
                "org-scope" => {
                    report["limits"][0]["scope"]["orgId"] = serde_json::json!("synthetic-org")
                }
                "conflicting-account-id" => {
                    report["accountId"] = serde_json::json!("synthetic-owner");
                    report["metadata"]["accountId"] = serde_json::json!("synthetic-other");
                }
                "fraction-outside-range" => {
                    report["limits"][0]["amount"]["usedFraction"] = serde_json::json!(2.0)
                }
                _ => unreachable!(),
            }
            if case == "fraction-outside-range" {
                assert_codex_credit_route_status(&report, Some(CREDIT_REPORT_NOW), "unavailable");
            } else {
                assert_codex_credit_route(&report, false);
            }
        }
        let mut report = codex_credit_report();
        report["credits"] = funded_credit_block();
        report["provider"] = serde_json::json!("sub2api");
        let snapshot = parse_usage_snapshot(&serde_json::json!({"reports": [report]}));
        assert!(snapshot.accounts[0].credits.is_none());
        let mut models = vec![model("sub2api", "gpt-fixture")];
        apply_usage_to_models(&mut models, &snapshot.providers);
        assert!(!models[0].available);
    }

    #[test]
    fn credit_balance_is_exact_bounded_optional_and_never_aggregated() {
        let mut report = codex_credit_report();
        report["credits"] = serde_json::json!({
            "unit": "credits", "balance": "0", "funding": "included", "hasCredits": false,
            "includedUsageAllowed": true
        });
        let authority = codex_report_authority(
            &report,
            Some(CREDIT_REPORT_NOW),
            false,
            CodexGlobalReserve::Inactive,
        );
        let account = parse_usage_report_account(&report, 0, authority).unwrap();
        assert_eq!(
            serde_json::to_value(account).unwrap()["credits"],
            report["credits"]
        );
        for (balance, expected) in [
            ("-0.00001".to_owned(), Some("-0.00001".to_owned())),
            ("9".repeat(128), Some("9".repeat(128))),
            ("9".repeat(129), None),
            ("1e999".to_owned(), None),
            ("1.2.3".to_owned(), None),
            ("NaN".to_owned(), None),
            ("<synthetic>".to_owned(), None),
        ] {
            report["credits"]["balance"] = serde_json::json!(balance);
            assert_eq!(
                parse_account_credits("openai-codex", &report)
                    .unwrap()
                    .balance,
                expected
            );
        }
        report["credits"]["balance"] = serde_json::json!(123);
        assert!(parse_account_credits("openai-codex", &report).is_none());
        report["credits"].as_object_mut().unwrap().remove("balance");
        assert!(parse_account_credits("openai-codex", &report).is_none());
        report["credits"]["balance"] = Value::Null;
        report["credits"]["unlimited"] = serde_json::json!(true);
        let unknown = parse_account_credits("openai-codex", &report).unwrap();
        assert_eq!(unknown.balance, None);
        assert_eq!(unknown.unlimited, Some(true));

        let mut funded = codex_credit_report();
        funded["credits"] = funded_credit_block();
        let mut blocked = codex_credit_report();
        blocked["metadata"]["email"] = serde_json::json!("other@example.test");
        blocked["credits"] =
            serde_json::json!({"unit": "credits", "balance": "0", "funding": "blocked"});
        blocked["metadata"]["allowed"] = serde_json::json!(false);
        blocked["limits"][0]["status"] = serde_json::json!("exhausted");
        let accounts = parse_usage_snapshot_at(
            &serde_json::json!({
                "reports": [funded, blocked],
                "accountsWithoutUsage": [{"provider": "openai-codex", "email": "missing@example.test", "credits": funded_credit_block()}],
                "disabledCredentials": [{"provider": "openai-codex", "email": "disabled@example.test", "credits": funded_credit_block()}]
            }),
            Some(CREDIT_REPORT_NOW),
        );
        let balances: BTreeSet<_> = accounts
            .accounts
            .iter()
            .filter_map(|account| {
                account
                    .credits
                    .as_ref()
                    .and_then(|credits| credits.balance.clone())
            })
            .collect();
        assert_eq!(
            balances,
            BTreeSet::from(["62170.7214510000".to_owned(), "0".to_owned()])
        );
        assert_eq!(
            accounts
                .accounts
                .iter()
                .filter(|account| account.credits.is_some())
                .count(),
            2
        );
        assert_eq!(
            accounts
                .accounts
                .iter()
                .filter(|account| account.routing_eligible)
                .count(),
            1
        );
    }

    #[test]
    fn codex_plan_overage_requires_reported_credits_or_unlimited_not_the_balance() {
        let mut report = codex_credit_report();
        report["credits"] = funded_credit_block();
        report["credits"]["balance"] = serde_json::json!("0");
        report["credits"]["hasCredits"] = serde_json::json!(false);
        let account = assert_codex_credit_route(&report, false);
        let credits = account.credits.unwrap();
        assert_eq!(credits.funding, "unknown");
        assert_eq!(credits.balance.as_deref(), Some("0"));
        assert_eq!(credits.has_credits, Some(false));

        report["credits"]["balance"] = serde_json::json!("62170.7214510000");
        report["credits"]
            .as_object_mut()
            .unwrap()
            .remove("hasCredits");
        report["credits"]
            .as_object_mut()
            .unwrap()
            .remove("unlimited");
        assert_codex_credit_route(&report, false);
        report["credits"]["hasCredits"] = serde_json::json!(false);
        report["credits"]["unlimited"] = serde_json::json!(true);
        report["credits"]["balance"] = serde_json::json!("0.00123000");
        let account = assert_codex_credit_route(&report, true);
        let credits = account.credits.unwrap();
        assert_eq!(credits.funding, "credits");
        assert_eq!(credits.balance.as_deref(), Some("0.00123000"));
        assert_eq!(credits.unlimited, Some(true));
    }

    #[test]
    fn codex_credit_funded_plan_and_seat_do_not_ignore_their_spend_cap() {
        let mut report = codex_credit_report();
        report["credits"] = funded_credit_block();
        report["limits"]
            .as_array_mut()
            .unwrap()
            .push(credit_spend_cap("exhausted"));
        for status in ["exhausted", "unknown", "blocked"] {
            report["limits"][2]["status"] = serde_json::json!(status);
            let account = assert_codex_credit_route(&report, false);
            assert_eq!(account.credits.unwrap().funding, "unknown");
        }
        report["limits"][2]["status"] = serde_json::json!("warning");
        assert_codex_credit_route(&report, true);
        report["credits"]
            .as_object_mut()
            .unwrap()
            .remove("spendCapReached");
        assert_codex_credit_route(&report, false);
        report["limits"][2]["amount"]["usedFraction"] = serde_json::json!(0.4);
        report["limits"][2]["status"] = serde_json::json!("ok");
        assert_codex_credit_route(&report, true);
        report["credits"]["spendCapReached"] = serde_json::json!(true);
        assert_codex_credit_route_status(&report, Some(CREDIT_REPORT_NOW), "unavailable");

        // Older reports do not identify included vs paid funding.
        report.as_object_mut().unwrap().remove("credits");
        report["limits"][2] = credit_spend_cap("exhausted");
        assert_codex_credit_route(&report, false);

        // A no-plan seat is distinct from plan overage and may report
        // hasCredits=false, as the .16 provider's explicit cap decides.
        report["limits"][0] = credit_spend_cap("warning");
        report["limits"].as_array_mut().unwrap().pop();
        report["metadata"]["accountId"] = serde_json::json!("synthetic-seat");
        report["limits"][0]["scope"]["accountId"] = serde_json::json!("synthetic-seat");
        // On .15's cap-only wire the positive chat verdict itself mirrors
        // the explicit unreached cap flag; there is no normalized credit block.
        assert_codex_credit_route(&report, true);
        report["credits"] = serde_json::json!({
            "unit": "credits", "balance": null, "hasCredits": false,
            "funding": "credits", "spendCapReached": false
        });
        assert_codex_credit_route(&report, true);
        report["credits"]
            .as_object_mut()
            .unwrap()
            .remove("spendCapReached");
        assert_codex_credit_route(&report, false);
        report["limits"][0]["amount"]["usedFraction"] = serde_json::json!(0.4);
        report["limits"][0]["status"] = serde_json::json!("ok");
        assert_codex_credit_route_status(&report, Some(CREDIT_REPORT_NOW), "unavailable");
        report["credits"]["spendCapReached"] = serde_json::json!(false);
        report["limits"][0]["status"] = serde_json::json!("unknown");
        assert_codex_credit_route_status(&report, Some(CREDIT_REPORT_NOW), "unavailable");
        report["limits"][0]["status"] = serde_json::json!("ok");
        let snapshot = parse_usage_snapshot_at(
            &serde_json::json!({"reports": [report]}),
            Some(CREDIT_REPORT_NOW),
        );
        assert!(snapshot.accounts[0].routing_eligible);
        assert_eq!(
            snapshot.providers["openai-codex"].families[&ModelFamily::OpenAi].status,
            "ok"
        );
    }

    #[test]
    fn codex_warning_relief_requires_fresh_per_account_report_not_envelope_time() {
        for normalized in [false, true] {
            let mut report = codex_credit_report();
            if normalized {
                report["credits"] = funded_credit_block();
            }
            report["fetchedAt"] = serde_json::json!(CREDIT_REPORT_NOW - 600_000);
            assert_codex_credit_route(&report, true);
            for fetched in [
                serde_json::json!(CREDIT_REPORT_NOW - 600_001),
                serde_json::json!(CREDIT_REPORT_NOW - 700_000),
                serde_json::json!(CREDIT_REPORT_NOW + 1),
                serde_json::json!(u64::MAX),
                serde_json::json!(-1),
                serde_json::json!("invalid"),
                Value::Null,
            ] {
                report["fetchedAt"] = fetched;
                let account = assert_codex_credit_route(&report, false);
                if normalized {
                    // The balance and funding are still historical reported data.
                    assert_eq!(
                        account.credits.unwrap().balance.as_deref(),
                        Some("62170.7214510000")
                    );
                }
            }
            report.as_object_mut().unwrap().remove("fetchedAt");
            assert_codex_credit_route(&report, false);
            report["fetchedAt"] = serde_json::json!(CREDIT_REPORT_NOW);
            assert_codex_credit_route_at(&report, None, false);
            // Losing the envelope timestamp is not a new account fetch.
            report.as_object_mut().unwrap().remove("fetchedAt");
            let snapshot = parse_usage_snapshot_at(
                &serde_json::json!({"reports": [report]}),
                Some(CREDIT_REPORT_NOW),
            );
            assert_eq!(snapshot.observed_at, None);
            assert!(!snapshot.accounts[0].routing_eligible);
        }
    }

    #[test]
    fn codex_explicit_refusal_blocks_only_the_exact_ordinary_meter_at_low_usage() {
        // Mirrors upstream .16 non-plan refusal at 12%, including a funded
        // balance and independent usable Spark meter.
        let mut report = codex_credit_report();
        report["metadata"]["allowed"] = serde_json::json!(false);
        report["metadata"]["meterStates"]["chat"]["allowed"] = serde_json::json!(false);
        report["limits"][0]["amount"]["usedFraction"] = serde_json::json!(0.12);
        report["limits"][0]["status"] = serde_json::json!("ok");
        report["limits"][1]["amount"]["usedFraction"] = serde_json::json!(0.1);
        report["limits"][1]["status"] = serde_json::json!("ok");
        report["metadata"]["meterStates"]["spark"] =
            serde_json::json!({"allowed": true, "limitReached": false});
        report["credits"] = funded_credit_block();
        report["credits"]["funding"] = serde_json::json!("blocked");
        let snapshot = parse_usage_snapshot_at(
            &serde_json::json!({"reports": [report.clone()]}),
            Some(CREDIT_REPORT_NOW),
        );
        let account = &snapshot.accounts[0];
        assert_eq!(account.credits.as_ref().unwrap().funding, "blocked");
        assert_eq!(account.limits[0].used_percent, Some(12.0));
        assert!(account
            .routes
            .iter()
            .any(|route| route.id == "counter:openai"
                && !route.routing_eligible
                && route.status == "unavailable"));
        assert_eq!(account.status, "limited");
        assert!(account
            .routes
            .iter()
            .any(|route| route.id == "counter:openai-spark" && route.routing_eligible));
        let mut models = vec![
            model("openai-codex", "gpt-fixture"),
            model("openai-codex", "gpt-fixture-spark"),
            model("openai-codex", "unclassified-fixture"),
        ];
        apply_usage_to_models(&mut models, &snapshot.providers);
        assert!(!models[0].available);
        assert_eq!(models[0].status, "unavailable");
        assert!(models[1].available);
        // Keep the legacy unclassified provider fallback, not the chat verdict.
        assert!(models[2].available);

        // Without an independently usable route the account/credential
        // summary must also stay unavailable, not falsely exhausted.
        report["limits"].as_array_mut().unwrap().pop();
        let snapshot = parse_usage_snapshot_at(
            &serde_json::json!({"reports": [report]}),
            Some(CREDIT_REPORT_NOW),
        );
        assert_eq!(snapshot.accounts[0].status, "unavailable");
        assert_eq!(snapshot.accounts[0].limits[0].used_percent, Some(12.0));
        assert_eq!(snapshot.accounts[0].limits[0].status, "ok");
        let provider = summarize_provider_usage(&snapshot.providers["openai-codex"]);
        assert!(!provider.available);
        assert_eq!(provider.status, "unavailable");
    }

    #[test]
    fn codex_refusal_near_the_limit_does_not_claim_quota_exhaustion() {
        let mut report = codex_credit_report();
        report["metadata"]["allowed"] = serde_json::json!(false);
        report["metadata"]["meterStates"]["chat"]["allowed"] = serde_json::json!(false);
        report["credits"] = funded_credit_block();
        report["credits"]["funding"] = serde_json::json!("blocked");

        // Exact normalized fractions emitted by upstream .16's parser
        // for denied requests at 99.9% and 99.95%, limitReached=false.
        for fraction in [0.9990000000000001, 0.9995] {
            report["limits"][0]["amount"]["usedFraction"] = serde_json::json!(fraction);
            report["limits"][0]["status"] = serde_json::json!("warning");
            let account =
                assert_codex_credit_route_status(&report, Some(CREDIT_REPORT_NOW), "unavailable");
            assert_eq!(account.status, "unavailable");
            assert_eq!(account.limits[0].status, "warning");
            assert_eq!(account.limits[0].used_percent, Some(fraction * 100.0));
        }

        // Preserve actual exhaustion, not a threshold approximation.
        report["limits"][0]["amount"]["usedFraction"] = serde_json::json!(1.0);
        let account = assert_codex_credit_route(&report, false);
        assert_eq!(account.status, "exhausted");
        assert_eq!(account.limits[0].used_percent, Some(100.0));
        report["limits"][0]["amount"]["usedFraction"] = serde_json::json!(0.9995);
        report["limits"][0]["status"] = serde_json::json!("exhausted");
        let account = assert_codex_credit_route(&report, false);
        assert_eq!(account.status, "exhausted");
        assert_eq!(account.limits[0].status, "exhausted");
        assert_eq!(account.limits[0].used_percent, Some(0.9995 * 100.0));
    }

    #[test]
    fn codex_incomplete_included_funding_is_unverified_but_stale_report_is_historical() {
        // .16 emits included funding/allowed=true even when limit_reached is
        // omitted. At 100% the normalized window is exhausted without the
        // strict positive chat verdict.
        let mut report = codex_credit_report();
        report["metadata"]
            .as_object_mut()
            .unwrap()
            .remove("limitReached");
        report["metadata"]["meterStates"]["chat"]
            .as_object_mut()
            .unwrap()
            .remove("limitReached");
        report["limits"][0]["status"] = serde_json::json!("exhausted");
        report["credits"] = serde_json::json!({
            "unit": "credits", "balance": "12", "funding": "included",
            "includedUsageAllowed": true, "hasCredits": true
        });
        let account = assert_codex_credit_route(&report, false);
        let credits = account.credits.unwrap();
        assert_eq!(credits.funding, "unknown");
        assert_eq!(credits.balance.as_deref(), Some("12"));
        assert_eq!(credits.included_usage_allowed, Some(true));

        report["fetchedAt"] = serde_json::json!(CREDIT_REPORT_NOW - 600_001);
        let account = assert_codex_credit_route(&report, false);
        assert_eq!(account.credits.unwrap().funding, "included");
        assert_eq!(account.fetched_at, Some(CREDIT_REPORT_NOW - 600_001));

        report["fetchedAt"] = serde_json::json!(CREDIT_REPORT_NOW);
        report["metadata"]["limitReached"] = serde_json::json!(false);
        report["metadata"]["meterStates"]["chat"]["limitReached"] = serde_json::json!(false);
        report["limits"][0]["status"] = serde_json::json!("warning");
        assert_eq!(
            assert_codex_credit_route(&report, true)
                .credits
                .unwrap()
                .funding,
            "included"
        );
        // Positive metadata with an explicitly exhausted current plan window
        // is contradictory too, so no confirmed funding or route.
        report["limits"][0]["status"] = serde_json::json!("exhausted");
        assert_eq!(
            assert_codex_credit_route(&report, false)
                .credits
                .unwrap()
                .funding,
            "unknown"
        );
    }

    #[test]
    fn codex_merged_credential_report_does_not_make_old_credit_authority_fresh() {
        let mut older = codex_credit_report();
        older["credits"] = funded_credit_block();
        older["metadata"]["credentialId"] = serde_json::json!(41);
        older["fetchedAt"] = serde_json::json!(CREDIT_REPORT_NOW - 700_000);
        let mut newer = codex_credit_report();
        newer["metadata"]["credentialId"] = serde_json::json!(42);
        newer["fetchedAt"] = serde_json::json!(CREDIT_REPORT_NOW - 10_000);
        newer["limits"].as_array_mut().unwrap().pop();
        assert!(
            older["limits"].as_array().unwrap().len() > newer["limits"].as_array().unwrap().len()
        );
        assert_codex_credit_route(&older, false);

        // Exact dedupeUsageReports shape: the richer old report is base, the
        // newer duplicate contributes max fetchedAt and the other numeric ID.
        let mut merged = older;
        merged["fetchedAt"] = newer["fetchedAt"].clone();
        merged["metadata"]["credentialIds"] = serde_json::json!([41, 42]);
        let account = assert_codex_credit_route(&merged, false);
        let serialized = serde_json::to_value(&account).unwrap();
        assert_eq!(account.fetched_at, Some(CREDIT_REPORT_NOW - 10_000));
        assert_eq!(serialized["credits"]["balance"], "62170.7214510000");
        assert_eq!(serialized["credits"]["funding"], "unknown");
        assert_eq!(serialized["credits"]["ageUnverified"], true);
        assert!(!serialized.to_string().contains("credentialId"));

        let mut legacy = merged.clone();
        legacy.as_object_mut().unwrap().remove("credits");
        assert_codex_credit_route(&legacy, false);
        // A malformed explicit marker cannot establish a single identity
        // either. Keep the exact balance without trusting a newer timestamp.
        for marker in [
            serde_json::json!([41, "42"]),
            serde_json::json!([41, null]),
            serde_json::json!([41, 42.5]),
            serde_json::json!([-1]),
            serde_json::json!([]),
            Value::Null,
            serde_json::json!("41"),
            serde_json::json!(41),
            serde_json::json!({"id": 41}),
        ] {
            merged["metadata"]["credentialIds"] = marker;
            let account = assert_codex_credit_route(&merged, false);
            let serialized = serde_json::to_value(&account).unwrap();
            assert_eq!(account.fetched_at, Some(CREDIT_REPORT_NOW - 10_000));
            assert_eq!(serialized["credits"]["balance"], "62170.7214510000");
            assert_eq!(serialized["credits"]["funding"], "unknown");
            assert_eq!(serialized["credits"]["ageUnverified"], true);
            assert!(!serialized.to_string().contains("credentialId"));
            let mut legacy = merged.clone();
            legacy.as_object_mut().unwrap().remove("credits");
            assert_codex_credit_route(&legacy, false);
        }

        // A sole numeric array ID must also agree with the singular row ID,
        // if the latter is present. A malformed singular ID cannot match it.
        merged["metadata"]["credentialIds"] = serde_json::json!([41]);
        for singular in [serde_json::json!(42), serde_json::json!("41"), Value::Null] {
            merged["metadata"]["credentialId"] = singular;
            let account = assert_codex_credit_route(&merged, false);
            let credits = account.credits.unwrap();
            assert_eq!(credits.funding, "unknown");
            assert_eq!(credits.age_unverified, Some(true));
            assert_eq!(credits.balance.as_deref(), Some("62170.7214510000"));
        }
        merged["metadata"]["credentialId"] = serde_json::json!(41);

        // Repeated identical numeric IDs still establish one identity.
        for ids in [serde_json::json!([41, 41]), serde_json::json!([41])] {
            merged["metadata"]["credentialIds"] = ids;
            let account = assert_codex_credit_route(&merged, true);
            assert_eq!(account.credits.as_ref().unwrap().age_unverified, None);
            assert!(serde_json::to_value(account).unwrap()["credits"]
                .get("ageUnverified")
                .is_none());
        }
        merged["metadata"]
            .as_object_mut()
            .unwrap()
            .remove("credentialId");
        let account = assert_codex_credit_route(&merged, true);
        assert_eq!(account.credits.as_ref().unwrap().age_unverified, None);
        merged["metadata"]
            .as_object_mut()
            .unwrap()
            .remove("credentialIds");
        let account = assert_codex_credit_route(&merged, true);
        assert_eq!(account.credits.as_ref().unwrap().age_unverified, None);
        assert!(serde_json::to_value(account).unwrap()["credits"]
            .get("ageUnverified")
            .is_none());
    }

    fn effective_reserve_config(aware: bool, policy: &str, pct: Value) -> Value {
        serde_json::json!({
            "retry.usageAwareFallback": {"type": "boolean", "value": aware},
            "retry.usageReservePolicy": {"type": "enum", "value": policy},
            "retry.usageReservePct": {"type": "number", "value": pct}
        })
    }

    fn assert_codex_reserve_route(report: &Value, config: &Value, allowed: bool) {
        let snapshot = parse_usage_snapshot_at_with_reserve(
            &serde_json::json!({"reports": [report]}),
            Some(CREDIT_REPORT_NOW),
            codex_global_reserve(config),
        );
        let account = &snapshot.accounts[0];
        let ordinary = account
            .routes
            .iter()
            .find(|route| route.id == "counter:openai")
            .unwrap();
        assert_eq!(ordinary.routing_eligible, allowed, "{config}, {report}");
        assert_eq!(
            snapshot.providers["openai-codex"].families[&ModelFamily::OpenAi].available,
            allowed
        );
        let mut models = vec![
            model("openai-codex", "gpt-fixture"),
            model("openai-codex", "gpt-fixture-spark"),
            model("openai-codex", "unclassified-fixture"),
        ];
        apply_usage_to_models(&mut models, &snapshot.providers);
        assert_eq!(models[0].available, allowed);
        assert!(!models[1].available);
        // All these new-relief fixtures have ordinary and Spark quotas at
        // baseline exhaustion; the General model never gets the new relief.
        assert!(!models[2].available);
    }

    #[test]
    fn codex_new_relief_obeys_effective_fail_closed_reserve_even_at_zero() {
        let mut report = codex_credit_report();
        report["credits"] = funded_credit_block();
        // These are effective values from config list --json, not a second
        // usage request and not guessed defaults from missing entries.
        for config in [
            effective_reserve_config(false, "confirm", serde_json::json!(10)),
            effective_reserve_config(false, "fail-closed", Value::Null),
            effective_reserve_config(true, "confirm", serde_json::json!(10)),
            effective_reserve_config(true, "auto", serde_json::json!(10)),
        ] {
            assert_codex_reserve_route(&report, &config, true);
        }
        let active_ten = effective_reserve_config(true, "fail-closed", serde_json::json!(10));
        let active_zero = effective_reserve_config(true, "fail-closed", serde_json::json!(0));
        // OMP's reserve comparison is inclusive: 0 remaining is inside a
        // zero reserve, even though its backend still reports warning.
        assert_codex_reserve_route(&report, &active_ten, false);
        assert_codex_reserve_route(&report, &active_zero, false);
        for invalid in [
            Value::Null,
            serde_json::json!("0"),
            serde_json::json!(-1),
            serde_json::json!(101),
        ] {
            let config = effective_reserve_config(true, "fail-closed", invalid);
            assert_codex_reserve_route(&report, &config, false);
        }
        assert_codex_reserve_route(&report, &serde_json::json!({}), false);

        // 99.95% is exhausted by the legacy Desktop 0.999 threshold but is
        // genuinely outside a zero or sufficiently small positive reserve.
        report["limits"][0]["amount"]["usedFraction"] = serde_json::json!(0.9995);
        assert_codex_reserve_route(&report, &active_zero, true);
        assert_codex_reserve_route(&report, &active_ten, false);
        for (pct, allowed) in [
            (0.01, true),
            (0.05, false),
            (0.04999995, false),
            (0.0499998, true),
        ] {
            let config = effective_reserve_config(true, "fail-closed", serde_json::json!(pct));
            assert_codex_reserve_route(&report, &config, allowed);
        }

        // An authoritative account override can be compatible despite a
        // global 10% margin; the exact scope still decides the true boundary.
        report["policy"] = serde_json::json!({
            "state": "eligible", "reservePct": 0, "reserveSource": "override", "remainingPct": 0.0
        });
        assert_codex_reserve_route(&report, &active_ten, true);
        assert_codex_reserve_route(&report, &serde_json::json!({}), true);
        report["policy"]["reserveSource"] = serde_json::json!("global");
        assert_codex_reserve_route(&report, &active_ten, false);
        assert_codex_reserve_route(&report, &active_zero, true);
        report["policy"]
            .as_object_mut()
            .unwrap()
            .remove("reserveSource");
        assert_codex_reserve_route(&report, &active_ten, false);
        report["policy"]["reserveSource"] = serde_json::json!("override");
        report["policy"]["state"] = serde_json::json!("unknown");
        assert_codex_reserve_route(&report, &active_ten, false);
        report["policy"]["state"] = serde_json::json!("eligible");
        report["limits"][0]["amount"]["usedFraction"] = serde_json::json!(1.0);
        assert_codex_reserve_route(&report, &active_ten, false);

        // .15 is also the new positive compatibility path, not an exemption.
        report.as_object_mut().unwrap().remove("credits");
        report.as_object_mut().unwrap().remove("policy");
        assert_codex_reserve_route(&report, &active_ten, false);
        assert_codex_reserve_route(
            &report,
            &effective_reserve_config(false, "confirm", serde_json::json!(10)),
            true,
        );
    }

    #[test]
    fn codex_global_reserve_checks_each_account_and_ordinary_scope_only() {
        let config = effective_reserve_config(true, "fail-closed", serde_json::json!(10));
        let mut a = codex_credit_report();
        a["credits"] = funded_credit_block();
        a["limits"][0]["amount"]["usedFraction"] = serde_json::json!(0.9995);
        let mut b = a.clone();
        b["metadata"]["email"] = serde_json::json!("independent@example.test");
        b["policy"] = serde_json::json!({
            "state": "eligible", "reservePct": 0, "reserveSource": "override", "remainingPct": 0.0
        });
        let mut other = a.clone();
        other["provider"] = serde_json::json!("sub2api");
        let snapshot = parse_usage_snapshot_at_with_reserve(
            &serde_json::json!({"reports": [a.clone(), b, other]}),
            Some(CREDIT_REPORT_NOW),
            codex_global_reserve(&config),
        );
        assert_eq!(
            snapshot
                .accounts
                .iter()
                .filter(|account| account.routing_eligible)
                .count(),
            1
        );
        assert!(snapshot.providers["openai-codex"].families[&ModelFamily::OpenAi].available);
        assert!(!snapshot.providers["openai-codex"].families[&ModelFamily::OpenAiSpark].available);
        assert!(!snapshot.providers["sub2api"].families[&ModelFamily::OpenAi].available);

        // An exhausted display-only cap beside a healthy included allowance
        // is not the ordinary plan reserve, even in active fail-closed mode.
        a["credits"]["funding"] = serde_json::json!("included");
        a["credits"]["includedUsageAllowed"] = serde_json::json!(true);
        a["credits"]["spendCapReached"] = serde_json::json!(true);
        a["limits"][0]["amount"]["usedFraction"] = serde_json::json!(0.04);
        a["limits"][0]["status"] = serde_json::json!("ok");
        a["limits"]
            .as_array_mut()
            .unwrap()
            .push(credit_spend_cap("exhausted"));
        let snapshot = parse_usage_snapshot_at_with_reserve(
            &serde_json::json!({"reports": [a.clone()]}),
            Some(CREDIT_REPORT_NOW),
            codex_global_reserve(&config),
        );
        assert!(snapshot.accounts[0].routing_eligible);
        assert_eq!(
            snapshot.providers["openai-codex"].families[&ModelFamily::OpenAi].status,
            "ok"
        );

        // With no plan, the spend cap is itself the ordinary reserve.
        a["limits"][0] = credit_spend_cap("warning");
        a["limits"].as_array_mut().unwrap().pop();
        a["credits"] = serde_json::json!({
            "unit": "credits", "balance": null, "funding": "credits",
            "hasCredits": false, "spendCapReached": false
        });
        assert_codex_reserve_route(&a, &config, false);
        let zero = effective_reserve_config(true, "fail-closed", serde_json::json!(0));
        assert_codex_reserve_route(&a, &zero, false);
        a["limits"][0]["amount"]["usedFraction"] = serde_json::json!(0.9995);
        assert_codex_reserve_route(&a, &zero, true);
    }

    #[test]
    fn anonymous_codex_reports_retain_baseline_without_claiming_distinct_funded_seats() {
        let mut report = codex_credit_report();
        report["metadata"].as_object_mut().unwrap().remove("email");
        report["credits"] = funded_credit_block();
        let mut wire = serde_json::json!({"reports": [report.clone(), report]});
        let snapshot = parse_usage_snapshot_at(&wire, Some(CREDIT_REPORT_NOW));
        assert_eq!(snapshot.accounts.len(), 2);
        assert!(snapshot
            .accounts
            .iter()
            .all(|account| !account.routing_eligible));
        for report in wire["reports"].as_array_mut().unwrap() {
            report["limits"][0]["amount"]["usedFraction"] = serde_json::json!(0.12);
            report["limits"][0]["status"] = serde_json::json!("ok");
        }
        let snapshot = parse_usage_snapshot_at(&wire, Some(CREDIT_REPORT_NOW));
        assert!(snapshot
            .accounts
            .iter()
            .all(|account| account.routing_eligible));
    }

    #[test]
    fn codex_duplicate_identity_cannot_promote_a_conflicting_account_or_unknown_model() {
        let mut funded = codex_credit_report();
        funded["metadata"]["accountId"] = serde_json::json!("same-account");
        funded["credits"] = funded_credit_block();
        let mut refused = funded.clone();
        refused["metadata"]["allowed"] = serde_json::json!(false);
        refused["metadata"]["meterStates"]["chat"]["allowed"] = serde_json::json!(false);
        refused["credits"]["funding"] = serde_json::json!("blocked");
        refused["limits"][0]["status"] = serde_json::json!("exhausted");

        for reports in [
            vec![funded.clone(), refused.clone()],
            vec![refused.clone(), funded.clone()],
        ] {
            let snapshot = parse_usage_snapshot_at(
                &serde_json::json!({"reports": reports}),
                Some(CREDIT_REPORT_NOW),
            );
            assert_eq!(snapshot.accounts.len(), 1);
            assert!(!snapshot.accounts[0].routing_eligible);
            assert!(!snapshot.providers["openai-codex"].families[&ModelFamily::OpenAi].available);
        }

        let mut conflicting = refused.clone();
        conflicting["accountId"] = serde_json::json!("same-account");
        conflicting["metadata"]["accountId"] = serde_json::json!("different-account");
        conflicting["limits"][0]["amount"]["usedFraction"] = serde_json::json!(0.12);
        conflicting["limits"][0]["status"] = serde_json::json!("ok");
        for reports in [
            vec![funded.clone(), conflicting.clone()],
            vec![conflicting, funded.clone()],
        ] {
            let snapshot = parse_usage_snapshot_at(
                &serde_json::json!({"reports": reports}),
                Some(CREDIT_REPORT_NOW),
            );
            assert_eq!(snapshot.accounts.len(), 1);
            assert!(!snapshot.accounts[0].routing_eligible);
            assert!(!snapshot.providers["openai-codex"].families[&ModelFamily::OpenAi].available);
        }

        // Even a conflicting second identity key cannot disguise the same seat.
        refused["accountKey"] = serde_json::json!("other-key");
        let mut independent = funded.clone();
        independent["metadata"]["accountId"] = serde_json::json!("independent-account");
        independent["metadata"]["email"] = serde_json::json!("independent@example.test");
        let mut other = funded.clone();
        other["provider"] = serde_json::json!("sub2api");
        let wire = serde_json::json!({"reports": [funded, refused, independent, other]});
        let snapshot = parse_usage_snapshot_at(&wire, Some(CREDIT_REPORT_NOW));
        assert_eq!(
            snapshot
                .accounts
                .iter()
                .filter(|account| account.routing_eligible)
                .count(),
            1
        );
        let mut models = vec![
            model("openai-codex", "gpt-fixture"),
            model("openai-codex", "gpt-fixture-spark"),
            model("openai-codex", "unclassified-fixture"),
            model("sub2api", "gpt-fixture"),
        ];
        apply_usage_to_models(&mut models, &snapshot.providers);
        assert!(models[0].available);
        assert!(!models[1].available);
        assert!(!models[2].available);
        assert!(!models[3].available);
        let mut baseline = parse_usage_reports(&wire, &[], None);
        let baseline_accounts = parse_usage_accounts(&wire, &[], None);
        apply_account_routing_to_usage(&mut baseline, &baseline_accounts);
        let baseline_status = usage_for_model(&models[2], &baseline).unwrap();
        assert_eq!(models[2].available, baseline_status.available);
        assert_eq!(models[2].status, baseline_status.status);
    }

    #[test]
    fn account_snapshot_keeps_chat_and_spark_health_separate() {
        let snapshot = parse_usage_snapshot(&serde_json::json!({
            "generatedAt": 1_900_000_000_000_u64,
            "reports": [{
                "provider": "openai-codex",
                "fetchedAt": 1_899_999_900_000_u64,
                "metadata": {"email": "account@example.test"},
                "limits": [
                    {
                        "id": "openai-codex:chat:5h",
                        "label": "ChatGPT",
                        "status": "exhausted",
                        "amount": {"usedFraction": 1.0}
                    },
                    {
                        "id": "openai-codex:spark:5h",
                        "label": "Spark",
                        "status": "ok",
                        "amount": {"usedFraction": 0.42},
                        "window": {"label": "5h", "resetsAt": 2_000_000_000_000_u64}
                    }
                ]
            }]
        }));

        assert_eq!(snapshot.accounts.len(), 1);
        assert_eq!(snapshot.observed_at, Some(1_900_000_000_000));
        let account = &snapshot.accounts[0];
        assert!(account.id.starts_with("usage-"));
        assert!(account.label.starts_with("acc***@example.test · "));
        assert_eq!(account.status, "limited");
        assert_eq!(account.routing_evidence, "usage");
        assert_eq!(account.credential_type, "unknown");
        assert_eq!(account.fetched_at, Some(1_899_999_900_000));
        assert_eq!(account.limits.len(), 2);
        assert_eq!(account.limits[1].used_percent, Some(42.0));
        assert_eq!(account.limits[1].resets_at, Some(2_000_000_000_000));
        assert_eq!(account.routes.len(), 2);
        assert!(!account.routes[0].routing_eligible);
        assert!(account.routes[1].routing_eligible);

        let mut models = vec![
            model("openai-codex", "gpt-5.3-codex"),
            model("openai-codex", "gpt-5.3-codex-spark"),
        ];
        apply_usage_to_models(&mut models, &snapshot.providers);
        assert!(!models[0].available);
        assert_eq!(models[0].status, "exhausted");
        assert!(models[1].available);
        assert_eq!(models[1].status, "ok");
    }

    #[test]
    fn usage_contract_synthesizes_safe_account_cards() {
        let value = serde_json::json!({
            "generatedAt": 1_900_000_000_000_u64,
            "reports": [{
                "provider": "google-antigravity",
                "fetchedAt": 1_899_999_900_000_u64,
                "metadata": {
                    "email": "worker@example.test",
                    "projectId": "alpha-project"
                },
                "limits": [
                    {
                        "id": "google-antigravity:google:default:weekly",
                        "label": "Usage (Google)",
                        "status": "exhausted",
                        "amount": {"usedFraction": 1.0},
                        "window": {"label": "Weekly", "resetsAt": 2_000_000_000_000_u64}
                    },
                    {
                        "id": "google-antigravity:google:default:daily",
                        "label": "Usage (Google)",
                        "status": "ok",
                        "amount": {"usedFraction": 0.0},
                        "window": {"label": "Daily"}
                    },
                    {
                        "id": "google-antigravity:openai:default:weekly",
                        "label": "Usage (OpenAI)",
                        "status": "warning",
                        "amount": {"usedFraction": 0.96},
                        "window": {"label": "Weekly"}
                    },
                    {
                        "id": "google-antigravity:anthropic:default:daily",
                        "label": "Usage (Anthropic)",
                        "status": "ok",
                        "amount": {"usedFraction": 0.2},
                        "window": {"label": "Daily"}
                    }
                ]
            }],
            "accountsWithoutUsage": [{
                "provider": "anthropic",
                "type": "oauth",
                "email": "idle@example.test"
            }],
            "disabledCredentials": [
                {
                    "id": 4,
                    "provider": "google-gemini-cli",
                    "type": "oauth",
                    "email": "gone@example.test",
                    "cause": "oauth refresh failed: secret upstream response",
                    "disabledAtMs": 1_899_000_000_000_u64
                },
                {
                    "id": 9,
                    "provider": "mcp_oauth:profile:default:https://example.test/mcp",
                    "type": "oauth",
                    "cause": "revoked"
                }
            ]
        });

        let snapshot = parse_usage_snapshot(&value);
        assert_eq!(snapshot.observed_at, Some(1_900_000_000_000));
        assert_eq!(snapshot.accounts.len(), 3);

        let active = snapshot
            .accounts
            .iter()
            .find(|account| account.provider == "google-antigravity")
            .expect("active account");
        assert!(active.label.starts_with("wor***@example.test · "));
        assert_eq!(active.routing_evidence, "usage");
        assert_eq!(active.status, "limited");
        assert!(active.routing_eligible);
        assert_eq!(active.limits.len(), 4);
        let google = active
            .routes
            .iter()
            .find(|route| route.id == "counter:google")
            .expect("Google route");
        assert_eq!(google.status, "exhausted");
        assert!(!google.routing_eligible);
        let openai = active
            .routes
            .iter()
            .find(|route| route.id == "counter:openai")
            .expect("OpenAI route");
        assert_eq!(openai.status, "limited");
        assert!(openai.routing_eligible);

        let unreported = snapshot
            .accounts
            .iter()
            .find(|account| account.provider == "anthropic")
            .expect("unreported account");
        assert_eq!(unreported.routing_evidence, "unknown");
        assert!(!unreported.routing_eligible);
        assert!(!unreported.reporting);

        let disabled = snapshot
            .accounts
            .iter()
            .find(|account| account.provider == "google-gemini-cli")
            .expect("disabled account");
        assert_eq!(disabled.status, "disabled");
        assert_eq!(disabled.routing_evidence, "reported");
        assert!(!disabled.configured);

        let serialized = serde_json::to_string(&snapshot.accounts).expect("serialize accounts");
        for secret in [
            "worker@example.test",
            "idle@example.test",
            "gone@example.test",
            "alpha-project",
            "secret upstream response",
        ] {
            assert!(
                !serialized.contains(secret),
                "sensitive value leaked into account snapshot"
            );
        }

        let repeated = parse_usage_snapshot(&value);
        assert_eq!(snapshot.accounts[0].id, repeated.accounts[0].id);
    }

    #[test]
    fn usage_identity_keeps_projects_and_organizations_distinct() {
        let limit = serde_json::json!({
            "id": "google-antigravity:google:default:daily",
            "label": "Usage (Google)",
            "status": "ok",
            "amount": {"usedFraction": 0.1}
        });
        let snapshot = parse_usage_snapshot(&serde_json::json!({
            "reports": [
                {
                    "provider": "google-antigravity",
                    "metadata": {"email": "same@example.test", "projectId": "project-a", "orgId": "org-a"},
                    "limits": [limit.clone()]
                },
                {
                    "provider": "google-antigravity",
                    "metadata": {"email": "same@example.test", "projectId": "project-b", "orgId": "org-a"},
                    "limits": [limit.clone()]
                },
                {
                    "provider": "google-antigravity",
                    "metadata": {"email": "same@example.test", "projectId": "project-a", "orgId": "org-b"},
                    "limits": [limit]
                }
            ]
        }));

        assert_eq!(snapshot.accounts.len(), 3);
        let ids = snapshot
            .accounts
            .iter()
            .map(|account| account.id.as_str())
            .collect::<std::collections::BTreeSet<_>>();
        assert_eq!(ids.len(), 3);
        let serialized = serde_json::to_string(&snapshot.accounts).expect("serialize accounts");
        for identity in [
            "same@example.test",
            "project-a",
            "project-b",
            "org-a",
            "org-b",
        ] {
            assert!(
                !serialized.contains(identity),
                "raw identity leaked into account snapshot"
            );
        }
    }
    #[test]
    fn agent_definition_passport_distinguishes_raw_declarations() {
        let value = serde_json::json!({"tools":[], "spawns":"*", "thinkingLevel":"", "output":null, "blocking":false});
        let passport = agent_definition_metadata(&value, Path::new("/synthetic/private/agent.md"));
        assert_eq!(passport.source_file, "agent.md");
        assert!(!passport.source_file_truncated);
        let long_name = "x".repeat(121);
        let clipped = agent_definition_metadata(&value, Path::new(&long_name));
        assert!(clipped.source_file_truncated);
        assert_eq!(clipped.source_file.chars().count(), 120);
        assert!(passport.observed_at > 0);
        assert!(passport.context_cwd.is_none());
        for (key, state) in [
            ("tools", "empty"),
            ("spawns", "wildcard"),
            ("thinkingLevel", "empty"),
            ("output", "null"),
            ("blocking", "value"),
            ("structured", "absent"),
        ] {
            assert_eq!(passport.fields[key].state, state);
        }
        assert_eq!(passport.fields["blocking"].text.as_deref(), Some("false"));
        let no_inference = agent_definition_metadata(
            &serde_json::json!({"tools":["task"]}),
            Path::new("agent.md"),
        );
        assert_eq!(no_inference.fields["spawns"].state, "absent");
    }

    #[test]
    fn agent_definition_passport_bounds_text_and_hides_output_contents() {
        let value = serde_json::json!({"tools":["x".repeat(5000)], "spawns":42, "output":{"private_schema_key":"SYNTHETIC_SECRET"}, "systemPrompt":"SYNTHETIC_PROMPT"});
        let passport = agent_definition_metadata(&value, Path::new("agent.md"));
        assert_eq!(passport.fields["tools"].state, "truncated");
        assert!(
            passport.fields["tools"]
                .text
                .as_ref()
                .unwrap()
                .chars()
                .count()
                <= 512
        );
        assert_eq!(passport.fields["spawns"].state, "unsupported");
        assert_eq!(
            passport.fields["output"].text.as_deref(),
            Some("object (1 fields)")
        );
        let json = serde_json::to_string(&passport).unwrap();
        for secret in ["private_schema_key", "SYNTHETIC_SECRET", "SYNTHETIC_PROMPT"] {
            assert!(!json.contains(secret));
        }
        assert_eq!(
            agent_definition_field(Some(&serde_json::json!({})), "output").state,
            "empty"
        );
        assert_eq!(
            agent_definition_field(Some(&serde_json::json!("")), "output").state,
            "empty"
        );
    }

    #[test]
    fn agent_definition_passport_reads_distinct_same_name_sources() {
        let directory = std::env::temp_dir().join(format!(
            "omp-passport-test-{}-{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        fs::create_dir(&directory).unwrap();
        let cleanup = AgentExportDirectory(directory);
        let a = cleanup.0.join("a.md");
        let b = cleanup.0.join("b.md");
        fs::write(&a, "---\nname: sample\ndescription: A\ntools: []\nspawns: '*'\nblocking: false\n---\nSYNTHETIC_PRIVATE_PROMPT_A\n").unwrap();
        fs::write(&b, "---\nname: sample\ndescription: B\ntools: [read]\nspawns: []\noutput: {private_schema: SYNTHETIC_SECRET}\nstructured: true\n---\nSYNTHETIC_PRIVATE_PROMPT_B\n").unwrap();
        let first = read_agent_definition(&a, "project").unwrap();
        let second = read_agent_definition(&b, "user").unwrap();
        assert_eq!(first.name, second.name);
        assert_eq!(first.source, "project");
        assert_eq!(second.source, "user");
        let first = first.definition.unwrap();
        let second = second.definition.unwrap();
        assert_eq!(first.source_file, "a.md");
        assert_eq!(second.source_file, "b.md");
        assert_eq!(first.fields["tools"].state, "empty");
        assert_eq!(second.fields["spawns"].state, "empty");
        assert_eq!(second.fields["structured"].text.as_deref(), Some("true"));
        let json = serde_json::to_string(&second).unwrap();
        assert!(!json.contains("SYNTHETIC_SECRET"));
        assert!(!json.contains("SYNTHETIC_PRIVATE_PROMPT"));
        assert!(!json.contains(&cleanup.0.to_string_lossy().to_string()));
    }
}
