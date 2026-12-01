use crate::{
    model_context_patch::{self, Edit},
    models::{AppError, AppSettings},
    omp_bridge::{self, ModelCatalogState},
    omp_command::resolve_omp_agent_directory,
    provider_config::{models_path, read_optional},
    run_blocking,
    sessions::replace_existing_file_preserving_access,
    settings::{
        resolve_omp, with_committed_settings_read, with_settings_transaction, SettingsState,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

const STALE: &str = "Настройки изменились. Подготовьте изменение заново.";
const UNSUPPORTED: &str = "Desktop не может безопасно изменить окно этой модели. Нужна одна явно заданная текстовая модель без обнаружения и ручных переопределений.";
const UNKNOWN: &str = "Результат не подтверждён. Файл изменён или недоступен; Desktop не стал его перезаписывать. Проверьте активный файл моделей.";
const PREVIEW_LIFETIME: Duration = Duration::from_secs(180);
const MANUAL_PROFILE_LIFETIME: Duration = Duration::from_secs(600);
const MANUAL_PROFILE_UNAVAILABLE: &str = "Путь к файлу моделей не подтверждён для Windows. Перечитайте настройки OMP и подготовьте план заново.";

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ContextRequest {
    provider: String,
    model_id: String,
    window: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ContextPreview {
    #[serde(skip_serializing_if = "Option::is_none")]
    ticket: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    manual: Option<ManualContextPlan>,
    selector: String,
    current_window: u64,
    next_window: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ManualContextPlan {
    path: String,
    #[serde(flatten)]
    insertion: model_context_patch::ManualInsertion,
}

#[derive(PartialEq, Eq)]
struct FileScope {
    executable: String,
    directory: PathBuf,
    path: PathBuf,
}

#[derive(PartialEq, Eq)]
struct Guard {
    scope: FileScope,
    original_sha: [u8; 32],
    updated_sha: [u8; 32],
    before: u64,
    after: u64,
}

struct Pending {
    id: u64,
    expires: Instant,
    request: ContextRequest,
    guard: Guard,
}

#[derive(Default)]
struct PreviewSlot {
    id: u64,
    pending: Option<Pending>,
}

#[derive(Default)]
pub(crate) struct ContextPlans {
    automatic: Mutex<PreviewSlot>,
    observed_profile: Mutex<ManualProfileState>,
}

#[derive(Default)]
struct ManualProfileState {
    generation: u64,
    observation: Option<ManualProfileObservation>,
}

impl ManualProfileState {
    fn begin(&mut self) -> u64 {
        self.generation = self.generation.wrapping_add(1);
        self.observation = None;
        self.generation
    }

    fn finish(&mut self, generation: u64, observation: Option<ManualProfileObservation>) {
        if self.generation == generation {
            self.observation = observation;
        }
    }
}

struct ManualProfileObservation {
    reported: PathBuf,
    canonical: PathBuf,
    context: [u8; 32],
    expires: Instant,
}

fn profile_context(settings: &AppSettings) -> Result<[u8; 32], serde_json::Error> {
    let env = settings.provider_env.iter().collect::<BTreeMap<_, _>>();
    let state = serde_json::to_vec(&(&settings.omp_executable, env))?;
    Ok(Sha256::digest(state).into())
}

pub(crate) fn begin_windows_manual_observation(app: &AppHandle) -> Option<u64> {
    if !cfg!(target_os = "windows") {
        return None;
    }
    let plans = app.try_state::<ContextPlans>()?;
    let mut profile = plans
        .observed_profile
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    Some(profile.begin())
}

pub(crate) fn observe_windows_manual_profile(
    app: &AppHandle,
    generation: Option<u64>,
    settings: &AppSettings,
    reported: Option<&Path>,
) {
    let Some(generation) = generation else {
        return;
    };
    let Some(plans) = app.try_state::<ContextPlans>() else {
        return;
    };
    let picked = reported.and_then(|reported| {
        omp_bridge::custom_provider_write_scope(app, settings, reported).ok()?;
        Some(ManualProfileObservation {
            reported: reported.to_owned(),
            canonical: fs::canonicalize(reported).ok()?,
            context: profile_context(settings).ok()?,
            expires: Instant::now() + MANUAL_PROFILE_LIFETIME,
        })
    });
    let mut profile = plans
        .observed_profile
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    profile.finish(generation, picked);
}

fn manual_scope(app: &AppHandle, settings: &AppSettings) -> Result<(FileScope, u64), String> {
    let plans = app.state::<ContextPlans>();
    let observed = plans
        .observed_profile
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    let bound = observed
        .observation
        .as_ref()
        .filter(|bound| {
            bound.expires > Instant::now() && profile_context(settings).ok() == Some(bound.context)
        })
        .ok_or(MANUAL_PROFILE_UNAVAILABLE)?;
    omp_bridge::custom_provider_write_scope(app, settings, &bound.reported)
        .map_err(|_| MANUAL_PROFILE_UNAVAILABLE)?;
    let directory = fs::canonicalize(&bound.reported).map_err(|_| MANUAL_PROFILE_UNAVAILABLE)?;
    if directory != bound.canonical {
        return Err(MANUAL_PROFILE_UNAVAILABLE.to_owned());
    }
    let path = models_path(&directory, true)?;
    Ok((
        FileScope {
            executable: String::new(),
            directory,
            path,
        },
        observed.generation,
    ))
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CatalogRow {
    provider: String,
    id: String,
    selector: String,
    kind: String,
    context_window: Option<u64>,
    max_tokens: Option<u64>,
}

struct Prepared {
    guard: Guard,
    original: Vec<u8>,
    updated: Vec<u8>,
    expected_rows: Vec<CatalogRow>,
}

fn selector(request: &ContextRequest) -> String {
    format!("{}/{}", request.provider, request.model_id)
}

fn scope(app: &AppHandle, settings: &AppSettings) -> Result<FileScope, String> {
    let omp = resolve_omp(app, settings);
    if omp.version.is_none() {
        return Err("OMP не найден".to_owned());
    }
    let reported = resolve_omp_agent_directory(&omp.executable, &settings.provider_env)?;
    omp_bridge::custom_provider_write_scope(app, settings, &reported)
        .map_err(|_| "Редактор окна контекста пока недоступен для именованного или перенаправленного профиля OMP.".to_owned())?;
    let directory = fs::canonicalize(reported)
        .map_err(|_| "Не удалось открыть активный каталог OMP".to_owned())?;
    let path = models_path(&directory, true)?;
    Ok(FileScope {
        executable: omp.executable,
        directory,
        path,
    })
}

fn current_bytes(scope: &FileScope) -> Result<Vec<u8>, String> {
    if models_path(&scope.directory, true)? != scope.path
        || !fs::symlink_metadata(&scope.path).is_ok_and(|metadata| metadata.is_file())
    {
        return Err(STALE.to_owned());
    }
    read_optional(&scope.path)?.ok_or_else(|| STALE.to_owned())
}

fn catalog_rows(value: Value) -> Result<Vec<CatalogRow>, String> {
    let mut rows: Vec<CatalogRow> = value
        .get("models")
        .and_then(Value::as_array)
        .ok_or(UNSUPPORTED)?
        .iter()
        .map(serde::Deserialize::deserialize)
        .collect::<Result<_, _>>()
        .map_err(|_| UNSUPPORTED)?;
    rows.sort_unstable();
    Ok(rows)
}

fn read_rows(file: &FileScope, settings: &AppSettings) -> Result<Vec<CatalogRow>, String> {
    catalog_rows(omp_bridge::read_local_catalog(
        &file.executable,
        &settings.provider_env,
    )?)
}

fn exact_row<'a>(
    rows: &'a mut [CatalogRow],
    request: &ContextRequest,
) -> Option<&'a mut CatalogRow> {
    let expected = selector(request);
    let mut matches = rows.iter_mut().filter(|row| {
        (row.provider == request.provider && row.id == request.model_id) || row.selector == expected
    });
    let selected = matches.next()?;
    if matches.next().is_some()
        || selected.provider != request.provider
        || selected.id != request.model_id
        || selected.selector != expected
        || selected.kind != "chat"
    {
        return None;
    }
    Some(selected)
}

fn valid_selector(request: &ContextRequest) -> bool {
    !request.provider.is_empty()
        && request.provider.len() <= 128
        && !request.provider.chars().any(char::is_control)
        && !request.model_id.is_empty()
        && request.model_id.len() <= 256
        && !request.model_id.chars().any(char::is_control)
}

fn prepare_manual(
    app: &AppHandle,
    settings: &AppSettings,
    request: &ContextRequest,
) -> Result<ContextPreview, String> {
    if !valid_selector(request) {
        return Err(UNSUPPORTED.to_owned());
    }
    let requested = request.window.ok_or(UNSUPPORTED)?;
    let (file, generation) = manual_scope(app, settings)?;
    let original = current_bytes(&file)?;
    let parsed = std::str::from_utf8(&original).map_err(|_| UNSUPPORTED)?;
    let change = model_context_patch::plan(
        parsed,
        &request.provider,
        &request.model_id,
        Edit::DeclaredLower { requested },
    )
    .ok_or(UNSUPPORTED)?;
    let (latest, latest_generation) = manual_scope(app, settings)?;
    if latest != file || generation != latest_generation || current_bytes(&file)? != original {
        return Err(STALE.to_owned());
    }
    let path = file.path.to_str().ok_or(UNSUPPORTED)?.to_owned();
    let insertion = change.manual_insertion.ok_or(UNSUPPORTED)?;
    Ok(ContextPreview {
        ticket: None,
        manual: Some(ManualContextPlan { path, insertion }),
        selector: selector(request),
        current_window: change.declared_window,
        next_window: change.expected_window,
    })
}

fn prepare(
    app: &AppHandle,
    settings: &AppSettings,
    request: &ContextRequest,
) -> Result<Prepared, String> {
    if !valid_selector(request) {
        return Err(UNSUPPORTED.to_owned());
    }
    let file = scope(app, settings)?;
    let original = current_bytes(&file)?;
    let mut expected_rows = read_rows(&file, settings)?;
    let selected = exact_row(&mut expected_rows, request).ok_or(UNSUPPORTED)?;
    let before = selected.context_window.ok_or(UNSUPPORTED)?;
    let edit = match request.window {
        Some(requested) => Edit::Lower {
            observed: before,
            requested,
        },
        None => Edit::Restore { observed: before },
    };
    let parsed = std::str::from_utf8(&original).map_err(|_| UNSUPPORTED)?;
    let change = model_context_patch::plan(parsed, &request.provider, &request.model_id, edit)
        .ok_or(UNSUPPORTED)?;
    if selected.max_tokens != Some(change.output_tokens)
        || scope(app, settings)? != file
        || current_bytes(&file)? != original
    {
        return Err(STALE.to_owned());
    }
    selected.context_window = Some(change.expected_window);
    expected_rows.sort_unstable();
    let updated = change.contents.into_bytes();
    Ok(Prepared {
        guard: Guard {
            scope: file,
            original_sha: Sha256::digest(&original).into(),
            updated_sha: Sha256::digest(&updated).into(),
            before,
            after: change.expected_window,
        },
        original,
        updated,
        expected_rows,
    })
}

fn confirm_write(
    app: &AppHandle,
    settings: &AppSettings,
    prepared: &Prepared,
) -> Result<(), String> {
    let file = &prepared.guard.scope;
    let read = || {
        if scope(app, settings)? != *file {
            return Err(STALE.to_owned());
        }
        current_bytes(file)
    };
    replace_verified(
        &prepared.original,
        &prepared.updated,
        read,
        |bytes| {
            let result = replace_existing_file_preserving_access(&file.path, bytes);
            app.state::<ModelCatalogState>().invalidate();
            result
        },
        || read_rows(file, settings).is_ok_and(|rows| rows == prepared.expected_rows),
    )
}

fn replace_verified(
    original: &[u8],
    updated: &[u8],
    read: impl Fn() -> Result<Vec<u8>, String>,
    write: impl Fn(&[u8]) -> Result<(), String>,
    verify: impl FnOnce() -> bool,
) -> Result<(), String> {
    if read()? != original {
        return Err(STALE.to_owned());
    }
    // The comparison is immediately before the atomic replacement. Independently
    // racing writers that don't use Desktop's transaction cannot be locked here.
    let write_ok = write(updated).is_ok();
    let still_ours = || read().is_ok_and(|bytes| bytes == updated);
    if write_ok && still_ours() && verify() && still_ours() {
        return Ok(());
    }
    let original_is_present = || read().is_ok_and(|bytes| bytes == original);
    if !write_ok && original_is_present() {
        return Err("Файл моделей не записан. Исходные данные остались на месте.".to_owned());
    }
    if !still_ours() || write(original).is_err() || !original_is_present() {
        return Err(UNKNOWN.to_owned());
    }
    Err("OMP не подтвердил изменение окна. Desktop восстановил исходный файл.".to_owned())
}

#[tauri::command]
pub(crate) async fn preview_model_context(
    request: ContextRequest,
    app: AppHandle,
) -> Result<ContextPreview, AppError> {
    if !cfg!(target_os = "windows") {
        crate::model_file_access::require_supported().map_err(|error| {
            AppError::from_internal(
                "model_context_unsupported_platform",
                "Редактор окна недоступен",
                error,
            )
        })?;
    }
    run_blocking(
        "проверки окна контекста OMP",
        "model_context_preview_failed",
        "Изменение окна не подготовлено",
        move || {
            let state = app.state::<SettingsState>();
            if cfg!(target_os = "windows") {
                return with_committed_settings_read(&state, |settings| {
                    prepare_manual(&app, settings, &request)
                });
            }
            with_settings_transaction(&app, &state, |transaction| {
                let plans = app.state::<ContextPlans>();
                let mut slot = plans.automatic.lock().unwrap_or_else(|p| p.into_inner());
                slot.pending = None;
                let prepared = prepare(&app, transaction.candidate(), &request)?;
                slot.id = slot.id.checked_add(1).ok_or(STALE)?;
                let preview = ContextPreview {
                    ticket: Some(slot.id.to_string()),
                    manual: None,
                    selector: selector(&request),
                    current_window: prepared.guard.before,
                    next_window: prepared.guard.after,
                };
                slot.pending = Some(Pending {
                    id: slot.id,
                    expires: Instant::now() + PREVIEW_LIFETIME,
                    request,
                    guard: prepared.guard,
                });
                Ok(preview)
            })
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn apply_model_context(ticket: String, app: AppHandle) -> Result<u64, AppError> {
    crate::model_file_access::require_supported().map_err(|error| {
        AppError::from_internal(
            "model_context_unsupported_platform",
            "Редактор окна недоступен",
            error,
        )
    })?;
    run_blocking(
        "сохранения окна контекста OMP",
        "model_context_apply_failed",
        "Не удалось подтвердить сохранение окна",
        move || {
            let state = app.state::<SettingsState>();
            with_settings_transaction(&app, &state, |transaction| {
                let plans = app.state::<ContextPlans>();
                let pending =
                    {
                        let mut slot = plans.automatic.lock().unwrap_or_else(|p| p.into_inner());
                        let id = ticket.parse::<u64>().map_err(|_| STALE)?;
                        if !slot.pending.as_ref().is_some_and(|pending| {
                            id == pending.id && Instant::now() < pending.expires
                        }) {
                            return Err(STALE.to_owned());
                        }
                        slot.pending.take().ok_or(STALE)?
                    };
                let settings = transaction.candidate();
                let prepared = prepare(&app, settings, &pending.request)?;
                if prepared.guard != pending.guard {
                    return Err(STALE.to_owned());
                }
                confirm_write(&app, settings, &prepared)?;
                Ok(prepared.guard.after)
            })
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn manual_observation_is_invalidated_by_a_later_attempt_even_if_it_fails() {
        let mut state = ManualProfileState::default();
        let sample = || ManualProfileObservation {
            reported: PathBuf::from("fixture"),
            canonical: PathBuf::from("fixture"),
            context: [0; 32],
            expires: Instant::now() + MANUAL_PROFILE_LIFETIME,
        };
        let first = state.begin();
        state.finish(first, Some(sample()));
        assert!(state.observation.is_some());
        let next = state.begin();
        assert!(state.observation.is_none());
        state.finish(first, Some(sample()));
        assert!(state.observation.is_none());
        state.finish(next, Some(sample()));
        assert!(state.observation.is_some());
    }

    #[test]
    fn manual_cold_settings_read_refuses_without_initializing() {
        let state = SettingsState::new_uninitialized();
        assert!(with_committed_settings_read::<()>(&state, |_| {
            panic!("there must be no snapshot to use");
        })
        .is_err());
    }

    #[test]
    fn rolls_back_only_its_own_unverified_bytes() {
        use std::cell::{Cell, RefCell};
        let current = RefCell::new(b"original".to_vec());
        let writes = Cell::new(0);
        let read = || Ok(current.borrow().clone());
        let write = |bytes: &[u8]| {
            writes.set(writes.get() + 1);
            *current.borrow_mut() = bytes.to_vec();
            Ok(())
        };
        let error = replace_verified(b"original", b"updated", read, write, || false).unwrap_err();
        assert!(error.contains("восстановил"));
        assert_eq!(&*current.borrow(), b"original");
        assert_eq!(writes.get(), 2);

        let error = replace_verified(b"original", b"updated", read, write, || {
            *current.borrow_mut() = b"other writer".to_vec();
            true
        })
        .unwrap_err();
        assert_eq!(error, UNKNOWN);
        assert_eq!(&*current.borrow(), b"other writer");
        assert_eq!(writes.get(), 3);
        let error =
            replace_verified(b"original", b"updated", read, write, || unreachable!()).unwrap_err();
        assert_eq!(error, STALE);
        assert_eq!(writes.get(), 3);
    }

    #[test]
    fn reported_failure_after_replacement_checks_actual_bytes_and_recovers() {
        use std::cell::{Cell, RefCell};
        let current = RefCell::new(b"original".to_vec());
        let writes = Cell::new(0);
        let error = replace_verified(
            b"original",
            b"updated",
            || Ok(current.borrow().clone()),
            |bytes| {
                *current.borrow_mut() = bytes.to_vec();
                writes.set(writes.get() + 1);
                if writes.get() == 1 {
                    Err("sync failure".into())
                } else {
                    Ok(())
                }
            },
            || unreachable!(),
        )
        .unwrap_err();
        assert!(error.contains("восстановил"));
        assert_eq!(&*current.borrow(), b"original");
        assert_eq!(writes.get(), 2);
    }

    #[test]
    fn only_the_unique_exact_chat_selector_can_be_changed() {
        let request = ContextRequest {
            provider: "fixture".into(),
            model_id: "org/chat".into(),
            window: Some(500_000),
        };
        let model = json!({"provider": "fixture", "id": "org/chat", "selector":"fixture/org/chat",
            "kind":"chat", "contextWindow": 600000, "maxTokens": 16000});
        let mut rows = catalog_rows(json!({"models":[model.clone()]})).unwrap();
        assert_eq!(
            exact_row(&mut rows, &request).unwrap().context_window,
            Some(600_000)
        );
        let mut non_chat = model.clone();
        non_chat["kind"] = json!("image");
        let mut dupe = catalog_rows(json!({"models":[model.clone(), non_chat.clone()]})).unwrap();
        assert!(exact_row(&mut dupe, &request).is_none());
        let mut only_non_chat = catalog_rows(json!({"models":[non_chat]})).unwrap();
        assert!(exact_row(&mut only_non_chat, &request).is_none());
        let mut alias = model.clone();
        alias["id"] = json!("unexpected");
        let mut conflicting = catalog_rows(json!({"models":[model, alias]})).unwrap();
        assert!(exact_row(&mut conflicting, &request).is_none());
    }
}
