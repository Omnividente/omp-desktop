// AppError intentionally carries bounded recovery metadata in the serialized IPC contract.
#![allow(clippy::result_large_err)]

mod content_links;
#[cfg(any(windows, target_os = "linux"))]
pub mod contract_child;
mod desktop_updater;
mod diagnostics;
mod dialogue_export;
mod extensions;
mod model_context;
mod model_context_patch;
mod model_file_access;
mod models;
mod omp_bridge;
mod omp_command;
mod operational_config;
mod project_instructions;
mod project_prompts;
mod project_worktrees;
mod provider_config;
mod provider_yaml_splice;
mod resource_health;
mod runtime_approval;
mod saved_branch;
mod saved_session_artifacts;
mod secrets;
mod session_delegated_history;
mod session_deletion;
mod session_file_changes;
mod session_inline_edits;
mod session_lease;
mod session_pins;
mod session_side_questions;
mod sessions;
mod settings;
mod startup_workspace;
mod tab_title_pins;
mod terminal;
mod update;
#[cfg(feature = "updater-e2e")]
mod updater_e2e;
mod window_close;
#[cfg(windows)]
pub mod windows_terminal_input;
use models::{
    AppError, AppSettings, BootstrapPayload, CodexSessionSummary, ImportBatchPayload,
    ImportSessionRequest, OmpConfigSnapshot, OmpUpdateInfo, ProjectDialogueCandidate,
    ProjectDialogueSearch, ResourceHealthSnapshot, RuntimeInfo, SavedAnswerPreviewResponse,
    SavedBranchIdentity, ScopedTranscriptView, SessionTranscript, SessionTranscriptIdentity,
    SettingsPatch, SettingsSavePayload, SettingsSaveRequest, SettingsUpdate,
    StartupWorkspaceWarning, TranscriptPage, TranscriptPageRequest, WorkspaceLaunchPresetCopy,
    WorkspaceLaunchPresetUpdate, MAX_WORKSPACE_LAUNCH_PRESETS,
};
use sessions::{build_bootstrap, path_key};
use settings::{
    normalize_app_font_family, normalize_app_font_size, normalize_optional,
    normalize_optional_path, normalize_terminal_font_family, normalize_terminal_font_size,
    save_settings, settings_snapshot, start_with_defaults_prepared, update_provider_secrets,
    with_settings_transaction, SettingsState, SettingsTransaction,
};
use startup_workspace::{Resolution, StartupWorkspaceIntent};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;
use terminal::TerminalState;

const SINGLE_INSTANCE_EVENT: &str = "single-instance";

struct StartupWorkspace(Mutex<StartupWorkspaceIntent>);

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
enum StartupWorkspaceAction {
    Retry,
    Continue,
}

fn startup_workspace(args: &[String]) -> Option<String> {
    for (index, arg) in args.iter().enumerate().skip(1) {
        if arg == "--" {
            break;
        }
        if matches!(arg.as_str(), "--project" | "-p" | "--workspace" | "-w") {
            if let Some(value) = args.get(index + 1) {
                if !value.trim().is_empty() && !value.starts_with('-') {
                    return Some(value.to_owned());
                }
            }
        } else if let Some((flag, value)) = arg.split_once('=') {
            if matches!(flag, "--project" | "-p" | "--workspace" | "-w") && !value.trim().is_empty()
            {
                return Some(value.to_owned());
            }
        }
    }
    for (index, arg) in args.iter().enumerate().skip(1) {
        if arg == "--" {
            return args
                .get(index + 1)
                .filter(|value| !value.trim().is_empty())
                .cloned();
        }
        if arg.trim().is_empty()
            || arg.starts_with('-')
            || matches!(arg.to_ascii_lowercase().as_str(), "run" | "dev" | "open")
        {
            continue;
        }
        return Some(arg.to_owned());
    }
    None
}

fn resolve_launch_workspace(path: &str, cwd: &str) -> Result<PathBuf, String> {
    let path = Path::new(path);
    if path.is_absolute() {
        return std::path::absolute(path)
            .map_err(|error| format!("Не удалось определить путь проекта: {error}"));
    }
    let cwd = Path::new(cwd);
    if !cwd.is_absolute() {
        return Err("Не удалось определить рабочий каталог повторного запуска".to_owned());
    }

    #[cfg(windows)]
    let relative = {
        use std::path::{Component, Prefix};
        let mut components = path.components();
        match components.next() {
            Some(Component::Prefix(prefix)) => match prefix.kind() {
                Prefix::Disk(drive) => {
                    let caller_drive = match cwd.components().next() {
                        Some(Component::Prefix(caller)) => match caller.kind() {
                            Prefix::Disk(drive) | Prefix::VerbatimDisk(drive) => Some(drive),
                            _ => None,
                        },
                        _ => None,
                    };
                    if !caller_drive.is_some_and(|caller| caller.eq_ignore_ascii_case(&drive)) {
                        return Err(format!(
                            "Неоднозначный путь проекта относительно диска {}:. Укажите абсолютный путь",
                            drive as char
                        ));
                    }
                    components.as_path()
                }
                _ => return Err("Неоднозначный путь проекта. Укажите абсолютный путь".to_owned()),
            },
            _ => path,
        }
    };
    #[cfg(not(windows))]
    let relative = path;

    std::path::absolute(cwd.join(relative))
        .map_err(|error| format!("Не удалось определить путь проекта: {error}"))
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SingleInstanceEvent {
    workspace: Option<String>,
    error: Option<String>,
}

fn focus_main_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        diagnostics::warn(
            "single_instance.focus",
            "main webview window is unavailable",
        );
        return;
    };
    if let Err(error) = window.show() {
        diagnostics::warn("single_instance.show", &error.to_string());
    }
    if let Err(error) = window.unminimize() {
        diagnostics::warn("single_instance.unminimize", &error.to_string());
    }
    if let Err(error) = window.set_focus() {
        diagnostics::warn("single_instance.focus", &error.to_string());
    }
}

fn handle_second_instance(app: &AppHandle, args: Vec<String>, cwd: String) {
    let (workspace, error) = match startup_workspace(&args) {
        Some(path) => match resolve_launch_workspace(&path, &cwd) {
            Ok(path) => (Some(path.to_string_lossy().into_owned()), None),
            Err(error) => (None, Some(error)),
        },
        None => (None, None),
    };
    focus_main_window(app);
    if let Err(error) = app.emit(
        SINGLE_INSTANCE_EVENT,
        SingleInstanceEvent { workspace, error },
    ) {
        diagnostics::warn("single_instance.emit", &error.to_string());
    }
}

#[cfg(test)]
mod single_instance_tests {
    use super::{
        add_workspace_to_settings, normalize_workspace_group, normalize_workspace_name,
        remove_workspace_from_settings, rename_workspace_in_settings, resolve_launch_workspace,
        select_startup_workspace_in_settings, set_workspace_favorite_in_settings,
        set_workspace_group_in_settings, startup_workspace, workspace_path_key, AppSettings,
        MAX_FAVORITE_WORKSPACES, MAX_WORKSPACE_GROUP_ASSIGNMENTS,
    };
    use crate::{sessions::path_key, startup_workspace::StartupWorkspaceIntent};
    use std::{
        fs,
        path::PathBuf,
        sync::atomic::{AtomicU64, Ordering},
        time::{SystemTime, UNIX_EPOCH},
    };

    #[test]
    fn explicit_startup_project_takes_precedence_over_positional_arguments() {
        let args = [
            "omp-desktop",
            "open",
            "older-project",
            "--project",
            "chosen-project",
        ]
        .map(str::to_owned);
        assert_eq!(startup_workspace(&args).as_deref(), Some("chosen-project"));
    }

    #[test]
    fn startup_project_treats_post_delimiter_flags_as_literal_paths() {
        let cases = [
            (
                vec!["omp-desktop", "--", "--project=repo"],
                "--project=repo",
            ),
            (
                vec!["omp-desktop", "--", "wanted", "--project=other"],
                "wanted",
            ),
            (
                vec![
                    "omp-desktop",
                    "--project",
                    "preferred",
                    "--",
                    "--project=other",
                ],
                "preferred",
            ),
        ];
        for (args, expected) in cases {
            let args = args.into_iter().map(str::to_owned).collect::<Vec<_>>();
            assert_eq!(startup_workspace(&args).as_deref(), Some(expected));
        }
    }

    #[test]
    fn startup_project_does_not_consume_another_flag_as_its_path() {
        let args = ["omp-desktop", "--project", "--verbose"].map(str::to_owned);
        assert_eq!(startup_workspace(&args), None);
    }

    #[test]
    fn startup_workspace_accepts_flag_aliases_and_positional_paths() {
        let cases: &[(&[&str], Option<&str>)] = &[
            (
                &["omp-desktop", "--project=./Мой проект"],
                Some("./Мой проект"),
            ),
            (&["omp-desktop", "-p", "./repo"], Some("./repo")),
            (&["omp-desktop", "--workspace", "./repo"], Some("./repo")),
            (&["omp-desktop", "-w=./repo"], Some("./repo")),
            (&["omp-desktop", "open", "./repo"], Some("./repo")),
            (&["omp-desktop", "--verbose", "--", "-repo"], Some("-repo")),
            (&["omp-desktop", "--verbose"], None),
            (&["omp-desktop"], None),
            (&[], None),
        ];
        for (args, expected) in cases {
            let args = args.iter().map(|arg| (*arg).to_owned()).collect::<Vec<_>>();
            assert_eq!(startup_workspace(&args).as_deref(), *expected);
        }
    }

    #[cfg(windows)]
    #[test]
    fn repeat_launch_paths_are_resolved_without_the_primary_process_cwd() {
        for (path, cwd, expected) in [
            (r".\repo", r"D:\Caller", r"D:\Caller\repo"),
            (r"..\repo", r"D:\Caller", r"D:\repo"),
            (r".\Мой проект", r"D:\Caller", r"D:\Caller\Мой проект"),
            (
                r"C:\Проекты\Мой проект",
                r"D:\Caller",
                r"C:\Проекты\Мой проект",
            ),
            (
                "C:/Проекты/Мой проект",
                r"D:\Caller",
                r"C:\Проекты\Мой проект",
            ),
            (
                r"\\server\share\Мой проект",
                r"D:\Caller",
                r"\\server\share\Мой проект",
            ),
            (r"\repo", r"D:\Caller", r"D:\repo"),
            ("/repo", r"D:\Caller", r"D:\repo"),
            (r"D:repo", r"D:\Caller", r"D:\Caller\repo"),
            (r"d:repo", r"D:\Caller", r"D:\Caller\repo"),
            (r"\repo", r"\\server\share\Caller", r"\\server\share\repo"),
        ] {
            assert_eq!(
                resolve_launch_workspace(path, cwd).unwrap(),
                PathBuf::from(expected)
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn another_drive_relative_path_is_rejected_without_caller_drive_context() {
        assert!(resolve_launch_workspace(r"C:repo", r"D:\Caller").is_err());
        assert!(resolve_launch_workspace(r"D:repo", r"\\server\share\Caller").is_err());
    }

    #[cfg(not(windows))]
    #[test]
    fn repeat_launch_relative_path_uses_the_caller_directory() {
        assert_eq!(
            resolve_launch_workspace("./Мой проект", "/audit/caller").unwrap(),
            PathBuf::from("/audit/caller/Мой проект")
        );
        assert_eq!(
            resolve_launch_workspace("/audit/project", "/other").unwrap(),
            PathBuf::from("/audit/project")
        );
    }

    #[test]
    fn relative_launch_path_does_not_fall_back_when_caller_directory_is_missing() {
        assert!(resolve_launch_workspace("repo", "relative/caller").is_err());
    }

    #[test]
    fn startup_paths_preserve_whitespace_in_every_argument_form() {
        for path in [
            " project",
            "project ",
            "\tproject\t",
            "project\u{a0}",
            " open ",
        ] {
            for flag in ["--project", "-p", "--workspace", "-w"] {
                let args = ["omp-desktop", flag, path].map(str::to_owned);
                assert_eq!(startup_workspace(&args).as_deref(), Some(path));
                let args = vec!["omp-desktop".to_owned(), format!("{flag}={path}")];
                assert_eq!(startup_workspace(&args).as_deref(), Some(path));
            }
            for args in [
                vec!["omp-desktop", path],
                vec!["omp-desktop", "open", path],
                vec!["omp-desktop", "--", path],
            ] {
                let args = args.into_iter().map(str::to_owned).collect::<Vec<_>>();
                assert_eq!(startup_workspace(&args).as_deref(), Some(path));
            }
        }
    }

    #[test]
    fn blank_paths_are_not_startup_or_workspace_targets() {
        for path in ["", " ", "\t", " \t\r\n", "\u{a0}"] {
            for args in [
                vec!["omp-desktop".to_owned(), path.to_owned()],
                vec!["omp-desktop".to_owned(), "--".to_owned(), path.to_owned()],
                vec!["omp-desktop".to_owned(), "-p".to_owned(), path.to_owned()],
                vec!["omp-desktop".to_owned(), format!("--project={path}")],
            ] {
                assert_eq!(startup_workspace(&args), None);
            }
            assert!(workspace_path_key(path).is_err());
            let mut settings = AppSettings::default();
            assert!(add_workspace_to_settings(&mut settings, path).is_err());
            assert!(settings.recent_workspaces.is_empty());
        }
        assert_eq!(normalize_workspace_name(" \tПроект\n ").unwrap(), "Проект");
        assert!(normalize_workspace_name(" \t\n ").is_err());
    }

    static NEXT_WORKSPACE_FIXTURE: AtomicU64 = AtomicU64::new(0);

    struct WorkspaceFixture(PathBuf);

    impl WorkspaceFixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "omp-workspace-identity-{}-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                NEXT_WORKSPACE_FIXTURE.fetch_add(1, Ordering::Relaxed),
            ));
            fs::create_dir(&root).unwrap();
            // On Windows this supplies a verbatim path. Ordinary Win32 paths may
            // normalize trailing ASCII spaces before they reach the filesystem.
            Self(fs::canonicalize(root).unwrap())
        }

        fn path(&self, name: &str) -> String {
            self.0.join(name).to_str().unwrap().to_owned()
        }
    }

    impl Drop for WorkspaceFixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn project_launch_presets_keep_legacy_model_and_reject_stale_changes() {
        let fixture = WorkspaceFixture::new();
        let alpha = fixture.path("alpha");
        let bravo = fixture.path("bravo");
        fs::create_dir(&alpha).unwrap();
        fs::create_dir(&bravo).unwrap();
        let alpha_key = workspace_path_key(&alpha).unwrap();
        let bravo_key = workspace_path_key(&bravo).unwrap();
        let preset = |name: &str, selector: &str| serde_json::json!({"name": name, "model": {"selector": selector, "thinkingLevel": "auto"}});
        let original = preset("Legacy", "fixture/original");
        let old_json = serde_json::json!({"workspaceLaunchPresets": {
            (&alpha_key): &original
        }});
        let mut settings: AppSettings = serde_json::from_value(old_json).unwrap();
        let update =
            |path: &str, key: &str, previous: serde_json::Value, preset: serde_json::Value| {
                serde_json::from_value(serde_json::json!({
                    "workspacePath": path,
                    "workspaceKey": key,
                    "previous": previous,
                    "preset": preset
                }))
                .unwrap()
            };
        let none = serde_json::Value::Null;
        let new = preset("Review", "fixture/review");
        let renamed = preset("Code review", "fixture/review");
        super::apply_workspace_launch_preset(
            &mut settings,
            update(&alpha, &alpha_key, none.clone(), new.clone()),
        )
        .unwrap();
        super::apply_workspace_launch_preset(
            &mut settings,
            update(&bravo, &bravo_key, none.clone(), new.clone()),
        )
        .unwrap();
        let bytes = serde_json::to_vec(&settings).unwrap();
        let mut restored: AppSettings = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(restored.workspace_launch_presets[&alpha_key].0.len(), 2);
        for rejected in [
            update(
                &alpha,
                &alpha_key,
                none.clone(),
                preset(" Review ", "fixture/other"),
            ),
            update(
                &alpha,
                &alpha_key,
                none.clone(),
                preset("Unsafe", "fixture/*"),
            ),
            update(&alpha, &alpha_key, new.clone(), original.clone()),
            update(&alpha, &alpha_key, none.clone(), none.clone()),
            update(&bravo, &alpha_key, new.clone(), none.clone()),
        ] {
            assert!(super::apply_workspace_launch_preset(&mut restored, rejected).is_err());
            assert_eq!(serde_json::to_vec(&restored).unwrap(), bytes);
        }
        super::apply_workspace_launch_preset(
            &mut restored,
            update(&alpha, &alpha_key, new.clone(), renamed.clone()),
        )
        .unwrap();
        assert!(super::apply_workspace_launch_preset(
            &mut restored,
            update(&alpha, &alpha_key, new, none.clone()),
        )
        .is_err());
        assert_eq!(
            restored.workspace_launch_presets[&alpha_key].0[0].name,
            "Legacy"
        );
        assert_eq!(
            restored.workspace_launch_presets[&alpha_key].0[1].name,
            "Code review"
        );
        super::apply_workspace_launch_preset(
            &mut restored,
            update(&alpha, &alpha_key, renamed, none.clone()),
        )
        .unwrap();
        assert_eq!(restored.workspace_launch_presets[&alpha_key].0.len(), 1);
        assert_eq!(
            restored.workspace_launch_presets[&bravo_key].0[0].name,
            "Review"
        );
        for slot in 1..crate::models::MAX_WORKSPACE_LAUNCH_PRESETS {
            super::apply_workspace_launch_preset(
                &mut restored,
                update(
                    &alpha,
                    &alpha_key,
                    none.clone(),
                    preset(&format!("Slot {slot}"), "fixture/example"),
                ),
            )
            .unwrap();
        }
        assert!(super::apply_workspace_launch_preset(
            &mut restored,
            update(
                &alpha,
                &alpha_key,
                none,
                preset("Over limit", "fixture/example")
            ),
        )
        .is_err());
        remove_workspace_from_settings(&mut restored, bravo_key.clone());
        assert!(!restored.workspace_launch_presets.contains_key(&bravo_key));
        assert!(super::apply_workspace_launch_preset(
            &mut restored,
            update(
                &bravo,
                &bravo_key,
                serde_json::Value::Null,
                preset("Hidden", "fixture/example")
            ),
        )
        .is_err());
        assert!(!restored.workspace_launch_presets.contains_key(&bravo_key));

        assert_eq!(
            restored.workspace_launch_presets[&alpha_key].0.len(),
            crate::models::MAX_WORKSPACE_LAUNCH_PRESETS
        );
    }

    #[test]
    fn workspace_group_validation_rejects_bad_names_without_truncating() {
        assert_eq!(
            normalize_workspace_group(Some("  Рабочие  "))
                .unwrap()
                .as_deref(),
            Some("Рабочие")
        );
        assert_eq!(normalize_workspace_group(None).unwrap(), None);
        assert_eq!(normalize_workspace_group(Some("  ")).unwrap(), None);
        assert!(normalize_workspace_group(Some("Studio\nTest")).is_err());
        assert!(normalize_workspace_group(Some(&"🗂".repeat(40))).is_ok());
        assert!(normalize_workspace_group(Some(&"🗂".repeat(41))).is_err());
    }

    #[test]
    fn workspace_group_only_mutates_the_exact_added_project_path() {
        let fixture = WorkspaceFixture::new();
        let first = fixture.path("work");
        let second = fixture.path("other-work");
        let second_key = path_key(&second);
        let mut settings = AppSettings {
            recent_workspaces: vec![first.clone(), second.clone()],
            last_workspace: Some(first.clone()),
            ..AppSettings::default()
        };
        set_workspace_group_in_settings(&mut settings, &first, Some("One".into())).unwrap();
        set_workspace_group_in_settings(&mut settings, &second, Some("Two".into())).unwrap();

        let persisted = serde_json::to_string(&settings).unwrap();
        let mut settings: AppSettings = serde_json::from_str(&persisted).unwrap();
        assert_eq!(settings.workspace_groups[&first], "One");
        assert_eq!(settings.workspace_groups[&second], "Two");
        assert_eq!(settings.recent_workspaces, [first.clone(), second.clone()]);
        assert_eq!(settings.last_workspace.as_deref(), Some(first.as_str()));

        remove_workspace_from_settings(&mut settings, second_key.clone());
        assert!(
            set_workspace_group_in_settings(&mut settings, &second, Some("Back".into())).is_err()
        );
        assert!(!settings.workspace_groups.contains_key(&second));
        set_workspace_group_in_settings(&mut settings, &first, None).unwrap();
        assert!(settings.workspace_groups.is_empty());
    }

    #[test]
    fn stored_workspace_groups_ignore_invalid_entries_without_affecting_other_settings() {
        let value = serde_json::json!({
            "language": "en",
            "workspaceGroups": {"a": " Kept ", "b": false, "c": "line\nfeed", " ": "No"}
        });
        let settings: AppSettings = serde_json::from_value(value).unwrap();
        assert_eq!(settings.language, "en");
        assert_eq!(settings.workspace_groups.len(), 1);
        assert_eq!(settings.workspace_groups["a"], "Kept");

        let legacy: AppSettings = serde_json::from_str(r#"{"language":"zh"}"#).unwrap();
        assert_eq!(legacy.language, "zh");
        assert!(legacy.workspace_groups.is_empty());
    }

    #[test]
    fn workspace_group_cap_still_allows_replacement_and_removal() {
        let mut settings = AppSettings {
            recent_workspaces: (0..MAX_WORKSPACE_GROUP_ASSIGNMENTS)
                .map(|index| format!("key-{index}"))
                .chain(std::iter::once("extra".to_owned()))
                .collect(),
            ..AppSettings::default()
        };
        for index in 0..MAX_WORKSPACE_GROUP_ASSIGNMENTS {
            set_workspace_group_in_settings(
                &mut settings,
                &format!("key-{index}"),
                Some("One".into()),
            )
            .unwrap();
        }
        assert!(
            set_workspace_group_in_settings(&mut settings, "extra", Some("Two".into())).is_err()
        );
        set_workspace_group_in_settings(&mut settings, "key-0", Some("Two".into())).unwrap();
        set_workspace_group_in_settings(&mut settings, "key-0", None).unwrap();
        set_workspace_group_in_settings(&mut settings, "extra", Some("Three".into())).unwrap();
        assert_eq!(
            settings.workspace_groups.len(),
            MAX_WORKSPACE_GROUP_ASSIGNMENTS
        );
    }

    #[test]
    fn copies_presets_only_from_exact_source_to_added_destination_without_overwriting() {
        let fixture = WorkspaceFixture::new();
        let source = fixture.path("source");
        let target = fixture.path("target");
        let not_added = fixture.path("not added");
        for project in [&source, &target, &not_added] {
            fs::create_dir(project).unwrap();
        }
        let source_key = workspace_path_key(&source).unwrap();
        let target_key = workspace_path_key(&target).unwrap();
        let not_added_key = workspace_path_key(&not_added).unwrap();
        let preset: crate::models::WorkspaceLaunchPreset = serde_json::from_value(
            serde_json::json!({"name":"Review","model":{"selector":"fixture/review","thinkingLevel":"auto"}}),
        )
        .unwrap();
        let valid = super::WorkspaceLaunchPresetCopy {
            source_path: source.clone(),
            source_key: source_key.clone(),
            destination_path: target.clone(),
            destination_key: target_key.clone(),
            preset: preset.clone(),
        };
        let mut settings = AppSettings {
            recent_workspaces: vec![source.clone(), target.clone()],
            last_workspace: Some(source.clone()),
            ..AppSettings::default()
        };
        settings.workspace_launch_presets.insert(
            source_key.clone(),
            crate::models::WorkspaceLaunchPresetList(vec![preset.clone()]),
        );
        let before = settings.clone();
        let expect_refusal = |mut snapshot: AppSettings, request| {
            let bytes = serde_json::to_value(&snapshot).unwrap();
            assert!(
                super::copy_workspace_launch_preset_in_settings(&mut snapshot, &request).is_err()
            );
            assert_eq!(serde_json::to_value(&snapshot).unwrap(), bytes);
        };
        expect_refusal(
            before.clone(),
            super::WorkspaceLaunchPresetCopy {
                destination_path: source.clone(),
                destination_key: source_key.clone(),
                ..valid.clone()
            },
        );
        expect_refusal(
            before.clone(),
            super::WorkspaceLaunchPresetCopy {
                destination_path: not_added,
                destination_key: not_added_key,
                ..valid.clone()
            },
        );
        expect_refusal(
            before.clone(),
            super::WorkspaceLaunchPresetCopy {
                destination_key: source_key.clone(),
                ..valid.clone()
            },
        );
        let mut duplicate_registration = before.clone();
        duplicate_registration
            .recent_workspaces
            .push(target.clone());
        expect_refusal(duplicate_registration, valid.clone());
        #[cfg(unix)]
        {
            let alias = fixture.path("alias");
            std::os::unix::fs::symlink(&target, &alias).unwrap();
            let mut attempted_alias = before.clone();
            attempted_alias.recent_workspaces.push(alias.clone());
            expect_refusal(
                attempted_alias,
                super::WorkspaceLaunchPresetCopy {
                    destination_key: crate::sessions::lexical_path_key(&alias),
                    destination_path: alias,
                    ..valid.clone()
                },
            );
            let literal_backslash = fixture.path(r"path\with-backslash");
            fs::create_dir(&literal_backslash).unwrap();
            let mut unrepresentable = before.clone();
            unrepresentable
                .recent_workspaces
                .push(literal_backslash.clone());
            expect_refusal(
                unrepresentable,
                super::WorkspaceLaunchPresetCopy {
                    destination_key: crate::sessions::lexical_path_key(&literal_backslash),
                    destination_path: literal_backslash,
                    ..valid.clone()
                },
            );
        }
        let mut stale = before.clone();
        stale
            .workspace_launch_presets
            .get_mut(&source_key)
            .unwrap()
            .0[0]
            .model
            .thinking_level = None;
        expect_refusal(stale, valid.clone());
        let mut ambiguous = before.clone();
        ambiguous
            .workspace_launch_presets
            .get_mut(&source_key)
            .unwrap()
            .0
            .push(preset.clone());
        expect_refusal(ambiguous, valid.clone());
        let mut hidden = before.clone();
        hidden.hidden_workspaces.push(target_key.clone());
        expect_refusal(hidden, valid.clone());
        let mut full = before.clone();
        let slots = (0..crate::models::MAX_WORKSPACE_LAUNCH_PRESETS)
            .map(|i| {
                let mut slot = preset.clone();
                slot.name = format!("Slot {i}");
                slot
            })
            .collect();
        full.workspace_launch_presets.insert(
            target_key.clone(),
            crate::models::WorkspaceLaunchPresetList(slots),
        );
        expect_refusal(full, valid.clone());

        super::copy_workspace_launch_preset_in_settings(&mut settings, &valid).unwrap();
        assert_eq!(
            settings.workspace_launch_presets[&target_key].0,
            vec![preset]
        );
        settings.workspace_launch_presets.remove(&target_key);
        assert_eq!(
            serde_json::to_value(&settings).unwrap(),
            serde_json::to_value(&before).unwrap()
        );
        super::copy_workspace_launch_preset_in_settings(&mut settings, &valid).unwrap();
        expect_refusal(settings, valid.clone());
        fs::remove_dir(&target).unwrap();
        expect_refusal(before, valid);
    }

    #[test]
    fn workspace_favorites_do_not_change_recency_and_remove_does_not_revive_them() {
        let fixture = WorkspaceFixture::new();
        let project = fixture.path("project");
        fs::create_dir(&project).unwrap();
        let alias = PathBuf::from(&project)
            .join(".")
            .to_str()
            .unwrap()
            .to_owned();
        let mut settings = AppSettings {
            last_workspace: Some("old-selection".to_owned()),
            recent_workspaces: vec!["old-recent".to_owned()],
            ..AppSettings::default()
        };

        set_workspace_favorite_in_settings(&mut settings, &project, true).unwrap();
        set_workspace_favorite_in_settings(&mut settings, &alias, true).unwrap();
        assert_eq!(
            settings.favorite_workspaces.as_slice(),
            std::slice::from_ref(&project)
        );
        assert_eq!(settings.recent_workspaces, ["old-recent"]);
        assert_eq!(settings.last_workspace.as_deref(), Some("old-selection"));

        let key = workspace_path_key(&project).unwrap();
        remove_workspace_from_settings(&mut settings, key);
        assert!(settings.favorite_workspaces.is_empty());
        assert!(set_workspace_favorite_in_settings(&mut settings, &project, true).is_err());
        add_workspace_to_settings(&mut settings, &project).unwrap();
        assert!(settings.favorite_workspaces.is_empty());
    }

    #[test]
    fn workspace_favorite_capacity_is_explicit_and_does_not_evict() {
        let fixture = WorkspaceFixture::new();
        let mut settings = AppSettings::default();
        for i in 0..MAX_FAVORITE_WORKSPACES {
            let path = fixture.path(&format!("favorite-{i}"));
            fs::create_dir(&path).unwrap();
            set_workspace_favorite_in_settings(&mut settings, &path, true).unwrap();
        }
        let first = settings.favorite_workspaces[0].clone();
        let extra = fixture.path("extra");
        fs::create_dir(&extra).unwrap();
        assert!(set_workspace_favorite_in_settings(&mut settings, &extra, true).is_err());
        set_workspace_favorite_in_settings(&mut settings, &first, true).unwrap();
        assert_eq!(settings.favorite_workspaces[0], first);
        fs::remove_dir(&first).unwrap();
        set_workspace_favorite_in_settings(&mut settings, &first, false).unwrap();
        set_workspace_favorite_in_settings(&mut settings, &extra, true).unwrap();
        assert_eq!(settings.favorite_workspaces.last(), Some(&extra));
    }

    fn assert_whitespace_workspace_is_distinct(name: &str) {
        let fixture = WorkspaceFixture::new();
        let neighbor = fixture.path("project");
        let selected = fixture.path(name);
        fs::create_dir(&neighbor).unwrap();
        fs::create_dir(&selected).unwrap();
        fs::write(PathBuf::from(&neighbor).join("identity"), "neighbor").unwrap();
        fs::write(PathBuf::from(&selected).join("identity"), "selected").unwrap();
        let neighbor_key = workspace_path_key(&neighbor).unwrap();
        let selected_key = workspace_path_key(&selected).unwrap();
        assert_ne!(neighbor_key, selected_key);

        let mut settings = AppSettings {
            recent_workspaces: vec![neighbor.clone(), selected.clone()],
            hidden_workspaces: vec![neighbor.clone(), selected.clone()],
            last_workspace: Some(neighbor.clone()),
            ..AppSettings::default()
        };
        settings
            .workspace_names
            .insert(neighbor_key.clone(), "Neighbor".to_owned());
        settings
            .workspace_names
            .insert(selected_key.clone(), "Old".to_owned());
        add_workspace_to_settings(&mut settings, &selected).unwrap();
        assert_eq!(
            settings.recent_workspaces,
            [selected.clone(), neighbor.clone()]
        );
        assert_eq!(&settings.hidden_workspaces, std::slice::from_ref(&neighbor));
        assert_eq!(settings.last_workspace.as_deref(), Some(neighbor.as_str()));

        rename_workspace_in_settings(
            &mut settings,
            workspace_path_key(&selected).unwrap(),
            normalize_workspace_name(" \tChosen\n ").unwrap(),
        );
        assert_eq!(settings.workspace_names[&selected_key], "Chosen");
        assert_eq!(settings.workspace_names[&neighbor_key], "Neighbor");
        assert_eq!(settings.last_workspace.as_deref(), Some(neighbor.as_str()));

        let mut selected_last = settings.clone();
        selected_last.last_workspace = Some(selected.clone());
        remove_workspace_from_settings(&mut selected_last, selected_key.clone());
        assert_eq!(selected_last.last_workspace, None);
        remove_workspace_from_settings(&mut settings, workspace_path_key(&selected).unwrap());
        assert_eq!(&settings.recent_workspaces, std::slice::from_ref(&neighbor));
        assert!(!settings.workspace_names.contains_key(&selected_key));
        assert_eq!(settings.workspace_names[&neighbor_key], "Neighbor");
        assert_eq!(settings.last_workspace.as_deref(), Some(neighbor.as_str()));
        assert_eq!(settings.hidden_workspaces, [neighbor.clone(), selected_key]);

        let args = ["omp-desktop", "--project", selected.as_str()].map(str::to_owned);
        let requested = startup_workspace(&args).unwrap();
        assert_eq!(requested, selected);
        let resolved = resolve_launch_workspace(&requested, fixture.0.to_str().unwrap()).unwrap();
        assert_eq!(resolved, PathBuf::from(&selected));
        let mut intent = StartupWorkspaceIntent::new(Some(requested));
        let (_, warning) = intent
            .load(
                |path| select_startup_workspace_in_settings(&mut settings, path),
                || panic!("an available exact startup path must not load the prior workspace"),
            )
            .unwrap();
        assert!(warning.is_none());
        assert!(!intent.is_pending());
        assert_eq!(settings.last_workspace.as_deref(), Some(selected.as_str()));
        assert_eq!(
            settings.recent_workspaces,
            [selected.clone(), neighbor.clone()]
        );
        assert_eq!(
            fs::read_to_string(PathBuf::from(neighbor).join("identity")).unwrap(),
            "neighbor"
        );
        assert_eq!(
            fs::read_to_string(PathBuf::from(selected).join("identity")).unwrap(),
            "selected"
        );
    }

    #[test]
    fn whitespace_named_workspace_actions_preserve_the_neighbor() {
        // NBSP is also legal in ordinary Windows filenames; ASCII trailing
        // spaces below are exercised only through the fixture's verbatim path.
        for name in ["project ", "project\u{a0}"] {
            assert_whitespace_workspace_is_distinct(name);
        }
        #[cfg(unix)]
        assert_whitespace_workspace_is_distinct("project\t");
    }

    #[test]
    fn missing_exact_startup_path_never_selects_the_trimmed_neighbor() {
        let fixture = WorkspaceFixture::new();
        let neighbor = fixture.path("project");
        fs::create_dir(&neighbor).unwrap();
        let mut settings = AppSettings {
            recent_workspaces: vec![neighbor.clone()],
            last_workspace: Some(neighbor.clone()),
            ..AppSettings::default()
        };
        // A legal NBSP suffix avoids ordinary Windows trailing-space aliases.
        let missing = fixture.path("project\u{a0}");
        assert!(add_workspace_to_settings(&mut settings, &missing).is_err());
        let mut intent = StartupWorkspaceIntent::new(Some(missing.clone()));
        let (_, warning) = intent
            .load(
                |path| select_startup_workspace_in_settings(&mut settings, path),
                || Ok(()),
            )
            .unwrap();
        assert_eq!(warning.unwrap().requested_path, missing);
        assert!(intent.is_pending());
        assert_eq!(settings.last_workspace.as_deref(), Some(neighbor.as_str()));
        assert_eq!(settings.recent_workspaces, [neighbor]);
    }

    #[test]
    fn reconnects_only_the_missing_recent_path_and_its_custom_name() {
        let fixture = WorkspaceFixture::new();
        let old = fixture.path("old ");
        let new = fixture.path(" new");
        let neighbor = fixture.path("old");
        fs::create_dir(&new).unwrap();
        fs::create_dir(&neighbor).unwrap();
        let mut settings = AppSettings {
            recent_workspaces: vec![neighbor.clone(), old.clone()],
            workspace_names: [
                (path_key(&old), "Remembered label".into()),
                (path_key(&neighbor), "Neighbor".into()),
            ]
            .into(),
            last_workspace: Some(old.clone()),
            ..AppSettings::default()
        };

        super::reconnect_workspace_in_settings(&mut settings, &old, &new).unwrap();
        assert_eq!(settings.recent_workspaces, [neighbor.clone(), new.clone()]);
        assert_eq!(settings.last_workspace.as_deref(), Some(new.as_str()));
        assert_eq!(
            settings.workspace_names[&path_key(&new)],
            "Remembered label"
        );
        assert_eq!(settings.workspace_names[&path_key(&neighbor)], "Neighbor");
        assert!(!settings.workspace_names.contains_key(&path_key(&old)));
        assert!(settings.hidden_workspaces.is_empty());
        assert!(super::sessions::workspace_directory_missing(
            std::path::Path::new(&old)
        ));
        assert!(std::path::Path::new(&new).is_dir());
    }

    #[test]
    fn reconnect_preserves_path_preferences_and_refuses_independent_destination_preferences() {
        let fixture = WorkspaceFixture::new();
        let old = fixture.path("old_project");
        let new = fixture.path("new_project");
        fs::create_dir(&new).unwrap();
        let old_key = path_key(&old);
        let new_key = path_key(&new);
        let preset =
            crate::models::WorkspaceLaunchPresetList(vec![crate::models::WorkspaceLaunchPreset {
                name: "Example".into(),
                model: crate::terminal::StartupModelSelection {
                    selector: "local/example".into(),
                    thinking_level: None,
                },
            }]);
        let source = AppSettings {
            recent_workspaces: vec![old.clone()],
            favorite_workspaces: vec![old.clone()],
            workspace_groups: [(old_key.clone(), "A".into())].into(),
            workspace_launch_presets: [(old_key.clone(), preset.clone())].into(),
            ..AppSettings::default()
        };
        let mut preset_destination = source.clone();
        preset_destination
            .workspace_launch_presets
            .insert(new_key.clone(), preset);
        let before = serde_json::to_vec(&preset_destination).unwrap();
        let result = super::reconnect_workspace_in_settings(&mut preset_destination, &old, &new);
        let error = super::AppError::from_internal(
            "workspace_reconnect_failed",
            "Could not change the project folder",
            result.unwrap_err(),
        );
        assert_eq!(error.code, "workspace_reconnect_destination_presets");
        assert_eq!(serde_json::to_vec(&preset_destination).unwrap(), before);
        for mut destination in [
            AppSettings {
                favorite_workspaces: vec![new.clone()],
                ..source.clone()
            },
            AppSettings {
                workspace_groups: [(new_key.clone(), "B".into())].into(),
                ..source.clone()
            },
        ] {
            let before = serde_json::to_vec(&destination).unwrap();
            assert!(super::reconnect_workspace_in_settings(&mut destination, &old, &new).is_err());
            assert_eq!(serde_json::to_vec(&destination).unwrap(), before);
        }

        let mut settings = source;
        super::reconnect_workspace_in_settings(&mut settings, &old, &new).unwrap();
        assert_eq!(settings.recent_workspaces, [new]);
        assert_eq!(settings.favorite_workspaces, [old]);
        assert_eq!(
            settings.workspace_groups.get(&old_key).map(String::as_str),
            Some("A")
        );
        assert!(settings.workspace_launch_presets.contains_key(&old_key));
        assert!(!settings.workspace_launch_presets.contains_key(&new_key));
    }

    #[test]
    fn refuses_reconnect_if_source_or_destination_no_longer_matches() {
        let fixture = WorkspaceFixture::new();
        let old = fixture.path("missing");
        let new = fixture.path("destination");
        let other = fixture.path("other");
        fs::create_dir(&new).unwrap();
        fs::create_dir(&other).unwrap();
        let clean = AppSettings {
            recent_workspaces: vec![old.clone()],
            workspace_names: [(path_key(&old), "Old".into())].into(),
            last_workspace: Some(other.clone()),
            ..AppSettings::default()
        };
        for mut settings in [
            AppSettings {
                recent_workspaces: vec![],
                ..clean.clone()
            },
            AppSettings {
                recent_workspaces: vec![old.clone(), old.clone()],
                ..clean.clone()
            },
            AppSettings {
                recent_workspaces: vec![old.clone(), new.clone()],
                ..clean.clone()
            },
            AppSettings {
                hidden_workspaces: vec![old.clone()],
                ..clean.clone()
            },
            AppSettings {
                hidden_workspaces: vec![new.clone()],
                ..clean.clone()
            },
            AppSettings {
                workspace_names: [(path_key(&new), "Separate".into())].into(),
                ..clean.clone()
            },
        ] {
            let recent = settings.recent_workspaces.clone();
            let names = settings.workspace_names.clone();
            let hidden = settings.hidden_workspaces.clone();
            assert!(super::reconnect_workspace_in_settings(&mut settings, &old, &new).is_err());
            assert_eq!(settings.recent_workspaces, recent);
            assert_eq!(settings.workspace_names, names);
            assert_eq!(settings.hidden_workspaces, hidden);
            assert_eq!(settings.last_workspace.as_deref(), Some(other.as_str()));
        }

        let mut settings = clean.clone();
        assert!(super::reconnect_workspace_in_settings(&mut settings, &old, "relative").is_err());
        assert!(super::reconnect_workspace_in_settings(&mut settings, &old, &old).is_err());
        fs::write(&old, "not a directory").unwrap();
        assert!(super::reconnect_workspace_in_settings(&mut settings, &old, &new).is_err());
        fs::remove_file(&old).unwrap();
        fs::create_dir(&old).unwrap();
        assert!(super::reconnect_workspace_in_settings(&mut settings, &old, &new).is_err());
        assert_eq!(settings.recent_workspaces, [old]);
        assert_eq!(settings.workspace_names, clean.workspace_names);
        assert_eq!(settings.last_workspace.as_deref(), Some(other.as_str()));
    }

    #[cfg(unix)]
    #[test]
    fn refuses_aliases_instead_of_binding_an_unconfirmed_physical_destination() {
        let fixture = WorkspaceFixture::new();
        let old = fixture.path("old");
        let target = fixture.path("target");
        let alias = fixture.path("alias");
        fs::create_dir(&target).unwrap();
        fs::create_dir(std::path::Path::new(&target).join("nested")).unwrap();
        std::os::unix::fs::symlink(&target, &alias).unwrap();
        let mut settings = AppSettings {
            recent_workspaces: vec![old.clone()],
            ..AppSettings::default()
        };
        for candidate in [&alias, &format!("{alias}/nested")] {
            assert!(
                super::reconnect_workspace_in_settings(&mut settings, &old, candidate).is_err()
            );
            assert_eq!(settings.recent_workspaces, std::slice::from_ref(&old));
        }
        let broken = fixture.path("broken");
        std::os::unix::fs::symlink(&old, &broken).unwrap();
        assert!(!super::sessions::workspace_directory_missing(
            std::path::Path::new(&broken)
        ));
    }

    #[cfg(unix)]
    #[test]
    fn refuses_reconnect_of_a_literal_backslash_path() {
        let fixture = WorkspaceFixture::new();
        let old = fixture.path("old\\folder");
        let target = fixture.path("target");
        let literal = fixture.path("different\\target");
        fs::create_dir(&target).unwrap();
        fs::create_dir(&literal).unwrap();
        let ordinary = fixture.path("old");
        let mut settings = AppSettings {
            recent_workspaces: vec![old.clone(), ordinary.clone()],
            ..AppSettings::default()
        };
        let original = settings.recent_workspaces.clone();
        assert!(super::reconnect_workspace_in_settings(&mut settings, &old, &target).is_err());
        assert!(
            super::reconnect_workspace_in_settings(&mut settings, &ordinary, &literal).is_err()
        );
        assert_eq!(settings.recent_workspaces, original);
    }

    #[test]
    fn distinguishes_discovered_history_from_another_literal_project() {
        let fixture = WorkspaceFixture::new();
        let old = fixture.path("Old");
        let target = fixture.path("Target");
        let other = fixture.path("Different");
        fs::create_dir(&target).unwrap();
        fs::create_dir(&other).unwrap();
        let previous = std::path::Path::new(&old);
        let canonical = std::path::Path::new(&target).canonicalize().unwrap();
        assert!(super::observed_workspace_matches(previous, previous, true));
        assert!(super::observed_workspace_matches(
            std::path::Path::new(&target),
            &canonical,
            false
        ));
        assert!(!super::observed_workspace_matches(
            std::path::Path::new(&other),
            &canonical,
            false
        ));
        assert!(!super::observed_workspace_matches(
            std::path::Path::new(&old),
            std::path::Path::new(&fixture.path("old")),
            true
        ));
        #[cfg(unix)]
        {
            let alias = fixture.path("alias");
            std::os::unix::fs::symlink(&other, &alias).unwrap();
            assert!(!super::observed_workspace_matches(
                std::path::Path::new(&alias),
                &canonical,
                false
            ));
        }
    }

    #[test]
    fn adding_ordinary_workspace_retains_existing_alias_and_recent_limit_rules() {
        let fixture = WorkspaceFixture::new();
        let workspace = fixture.path("project");
        fs::create_dir(&workspace).unwrap();
        let alias = PathBuf::from(&workspace)
            .join(".")
            .to_str()
            .unwrap()
            .to_owned();
        let mut settings = AppSettings {
            recent_workspaces: std::iter::once(alias.clone())
                .chain((0..30).map(|index| fixture.path(&format!("other-{index}"))))
                .collect(),
            hidden_workspaces: vec![alias],
            ..AppSettings::default()
        };
        add_workspace_to_settings(&mut settings, &workspace).unwrap();
        assert_eq!(settings.recent_workspaces.len(), 24);
        assert_eq!(settings.recent_workspaces[0], workspace);
        assert_eq!(settings.recent_workspaces[1], fixture.path("other-0"));
        assert_eq!(settings.recent_workspaces[23], fixture.path("other-22"));
        let key = path_key(&workspace);
        assert_eq!(
            settings
                .recent_workspaces
                .iter()
                .filter(|path| path_key(path) == key)
                .count(),
            1
        );
        assert!(settings.hidden_workspaces.is_empty());
    }
}

pub(crate) async fn run_blocking<T, F>(
    operation: &'static str,
    error_code: &'static str,
    error_message: &'static str,
    task: F,
) -> Result<T, AppError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(task).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => {
            diagnostics::warn(operation, &error);
            Err(AppError::from_internal(error_code, error_message, error))
        }
        Err(error) => {
            diagnostics::warn(operation, &error.to_string());
            Err(AppError::join(operation, error))
        }
    }
}

#[tauri::command]
async fn bootstrap(app: AppHandle) -> Result<BootstrapPayload, AppError> {
    run_blocking(
        "загрузки данных",
        "bootstrap_failed",
        "Не удалось загрузить данные OMP",
        move || load_workspace_bootstrap(&app),
    )
    .await
}

#[tauri::command]
async fn recheck_omp_runtime(app: AppHandle) -> Result<RuntimeInfo, AppError> {
    run_blocking(
        "проверки OMP",
        "omp_runtime_recheck_failed",
        "Не удалось проверить OMP",
        move || {
            let settings = app.state::<SettingsState>();
            let snapshot = settings_snapshot(&app, &settings)?;
            settings::recheck_omp_runtime(&app, &snapshot)
        },
    )
    .await
}

fn load_workspace_bootstrap(app: &AppHandle) -> Result<BootstrapPayload, String> {
    let startup = app.state::<StartupWorkspace>();
    let mut requested = startup
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let (bootstrap, warning) = requested.load(
        |path| apply_startup_workspace(app, path),
        || load_prior_workspace_bootstrap(app),
    )?;
    Ok(with_startup_workspace_warning(bootstrap, warning))
}

fn apply_startup_workspace(app: &AppHandle, path: &str) -> Result<BootstrapPayload, String> {
    let settings = app.state::<SettingsState>();
    with_settings_transaction(app, &settings, |transaction| {
        let snapshot = transaction.candidate_mut();
        select_startup_workspace_in_settings(snapshot, path)?;
        commit_workspace_settings(app, transaction)
    })
}

fn load_prior_workspace_bootstrap(app: &AppHandle) -> Result<BootstrapPayload, String> {
    let settings = app.state::<SettingsState>();
    let snapshot = settings_snapshot(app, &settings)?;
    build_bootstrap(app, &snapshot)
}

fn with_startup_workspace_warning(
    mut bootstrap: BootstrapPayload,
    warning: Option<startup_workspace::Warning>,
) -> BootstrapPayload {
    bootstrap.startup_workspace_warning = warning.map(|warning| StartupWorkspaceWarning {
        requested_path: warning.requested_path,
        message: models::sanitize_error_text(&warning.message),
    });
    bootstrap
}

#[tauri::command]
async fn resolve_startup_workspace(
    requested_path: String,
    action: StartupWorkspaceAction,
    app: AppHandle,
) -> Result<BootstrapPayload, AppError> {
    run_blocking(
        "восстановления проекта запуска",
        "startup_workspace_resolution_failed",
        "Не удалось обработать проект запуска",
        move || {
            let startup = app.state::<StartupWorkspace>();
            let mut requested = startup
                .0
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let resolution = match action {
                StartupWorkspaceAction::Retry => Resolution::Retry,
                StartupWorkspaceAction::Continue => Resolution::Continue,
            };
            let (bootstrap, warning) = requested.resolve(
                &requested_path,
                resolution,
                |path| apply_startup_workspace(&app, path),
                || load_prior_workspace_bootstrap(&app),
            )?;
            Ok(with_startup_workspace_warning(bootstrap, warning))
        },
    )
    .await
}

#[tauri::command]
async fn open_settings_folder(app: AppHandle) -> Result<(), AppError> {
    run_blocking(
        "открытия папки настроек",
        "settings_folder_open_failed",
        "Не удалось открыть папку настроек",
        move || {
            // Recovery must work without loading settings or accepting an arbitrary IPC path.
            let directory = app
                .path()
                .app_config_dir()
                .map_err(|error| format!("Не удалось определить папку настроек: {error}"))?;
            let existing = directory
                .ancestors()
                .find(|path| path.is_dir())
                .ok_or_else(|| "Не найден существующий каталог настроек".to_owned())?;
            app.opener()
                .open_path(existing.to_string_lossy(), None::<&str>)
                .map_err(|error| format!("Файловый менеджер не смог открыть папку: {error}"))
        },
    )
    .await
}

#[tauri::command]
async fn add_workspace(path: String, app: AppHandle) -> Result<BootstrapPayload, AppError> {
    run_blocking(
        "добавления проекта",
        "workspace_add_failed",
        "Не удалось добавить проект",
        move || {
            // Only a successful forwarded launch or folder pick supersedes the initial argument.
            let startup = app.state::<StartupWorkspace>();
            let mut requested = startup
                .0
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            requested.supersede(|| {
                let state = app.state::<SettingsState>();
                with_settings_transaction(&app, &state, |transaction| {
                    add_workspace_to_settings(transaction.candidate_mut(), &path)?;
                    commit_workspace_settings(&app, transaction)
                })
            })
        },
    )
    .await
}

// Paths are identities, unlike display names. Trimming is only a blank-input check.
fn workspace_path_key(path: &str) -> Result<String, String> {
    if path.trim().is_empty() {
        return Err("Путь проекта не может быть пустым".to_owned());
    }
    Ok(path_key(path))
}

pub(crate) const MAX_RECENT_WORKSPACES: usize = 24;

fn add_workspace_to_settings(snapshot: &mut AppSettings, path: &str) -> Result<(), String> {
    let workspace = Path::new(path);
    if path.trim().is_empty() || !workspace.is_dir() {
        return Err(format!("Папка проекта не найдена: {}", workspace.display()));
    }
    let workspace = workspace.to_string_lossy().into_owned();
    let key = path_key(&workspace);
    snapshot
        .recent_workspaces
        .retain(|existing| path_key(existing) != key);
    snapshot
        .hidden_workspaces
        .retain(|hidden| path_key(hidden) != key);
    snapshot.recent_workspaces.insert(0, workspace);
    snapshot.recent_workspaces.truncate(MAX_RECENT_WORKSPACES);
    Ok(())
}

fn select_startup_workspace_in_settings(
    snapshot: &mut AppSettings,
    path: &str,
) -> Result<(), String> {
    add_workspace_to_settings(snapshot, path)?;
    snapshot.last_workspace = Some(path.to_owned());
    Ok(())
}

fn registered_instruction_root(
    settings: &AppSettings,
    path: &str,
    key: &str,
) -> Result<PathBuf, String> {
    let candidate = Path::new(path);
    if !candidate.is_absolute()
        || !settings.recent_workspaces.iter().any(|entry| entry == path)
        || settings
            .hidden_workspaces
            .iter()
            .any(|entry| path_key(entry) == key)
        || path_key(path) != key
    {
        return Err("Папка не добавлена в список проектов".to_owned());
    }
    candidate
        .canonicalize()
        .map_err(|_| "Папка проекта недоступна".to_owned())
}

#[tauri::command]
async fn read_project_instructions(
    path: String,
    workspace_key: String,
    app: AppHandle,
) -> Result<Vec<project_instructions::ProjectInstructionFile>, AppError> {
    run_blocking(
        "просмотра инструкций проекта",
        "project_instructions_unavailable",
        "Не удалось открыть инструкции проекта",
        move || {
            let state = app.state::<SettingsState>();
            let snapshot = || {
                state
                    .committed_snapshot()
                    .ok_or_else(|| "Настройки не инициализированы".to_owned())
            };
            let root = registered_instruction_root(&snapshot()?, &path, &workspace_key)?;
            let preview = project_instructions::read_project_instructions(&root)
                .map_err(|_| "Папка проекта недоступна".to_owned())?;
            if registered_instruction_root(&snapshot()?, &path, &workspace_key)? != root {
                return Err("Папка проекта изменилась".to_owned());
            }
            Ok(preview)
        },
    )
    .await
}

#[tauri::command]
async fn read_project_launch_declaration(
    path: String,
    workspace_key: String,
    app: AppHandle,
) -> Result<Option<project_instructions::ProjectLaunchDeclaration>, AppError> {
    run_blocking(
        "просмотра параметров запуска проекта",
        "project_launch_declaration_unavailable",
        "Не удалось проверить параметры запуска проекта",
        move || {
            let state = app.state::<SettingsState>();
            let registered = || {
                let snapshot = state
                    .committed_snapshot()
                    .ok_or_else(|| "Настройки не инициализированы".to_owned())?;
                registered_instruction_root(&snapshot, &path, &workspace_key)
            };
            let root = registered()?;
            // Open the registered spelling, not just its canonical target: a linked root
            // or ancestor must not turn a project preview into a read elsewhere.
            let fields = project_instructions::read_project_launch_declaration(Path::new(&path))
                .map_err(|_| "Не удалось проверить файл проекта".to_owned())?;
            if registered()? != root {
                return Err("Папка проекта изменилась".to_owned());
            }
            Ok(fields)
        },
    )
    .await
}

#[tauri::command]
async fn save_workspace_selection(path: Option<String>, app: AppHandle) -> Result<(), AppError> {
    run_blocking(
        "сохранения выбранного проекта",
        "workspace_selection_save_failed",
        "Не удалось запомнить выбранный проект",
        move || {
            // A queued frontend fallback selection is not acknowledgement of a launch failure.
            // Keep the same startup -> settings lock order as bootstrap and folder selection.
            let startup = app.state::<StartupWorkspace>();
            let requested = startup
                .0
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if requested.is_pending() {
                return Ok(());
            }
            let state = app.state::<SettingsState>();
            with_settings_transaction(&app, &state, |transaction| {
                let snapshot = transaction.candidate_mut();
                if let Some(path) = &path {
                    let key = path_key(path);
                    // Removal may have committed while this UI selection was in flight.
                    if !PathBuf::from(path).is_dir()
                        || snapshot
                            .hidden_workspaces
                            .iter()
                            .any(|hidden| path_key(hidden) == key)
                    {
                        return Ok(());
                    }
                }
                if snapshot.last_workspace == path {
                    return Ok(());
                }
                snapshot.last_workspace = path;
                save_settings(&app, snapshot)
            })
        },
    )
    .await
}

fn commit_workspace_settings(
    app: &AppHandle,
    transaction: &mut SettingsTransaction<'_>,
) -> Result<BootstrapPayload, String> {
    let snapshot = transaction.candidate().clone();
    let bootstrap = build_bootstrap(app, &snapshot)?;
    save_settings(app, &snapshot)?;
    Ok(bootstrap)
}

fn normalize_workspace_name(name: &str) -> Result<String, String> {
    let cleaned = name
        .chars()
        .filter(|character| !character.is_control())
        .collect::<String>()
        .trim()
        .to_owned();
    if cleaned.is_empty() {
        return Err("Название проекта не может быть пустым".to_owned());
    }
    if cleaned.chars().count() > 120 {
        return Err("Название проекта не может быть длиннее 120 символов".to_owned());
    }
    Ok(cleaned)
}

#[tauri::command]
async fn rename_workspace(
    path: String,
    name: String,
    app: AppHandle,
) -> Result<BootstrapPayload, AppError> {
    run_blocking(
        "переименования проекта",
        "workspace_rename_failed",
        "Не удалось переименовать проект",
        move || {
            let key = workspace_path_key(&path)?;
            let name = normalize_workspace_name(&name)?;
            let state = app.state::<SettingsState>();
            with_settings_transaction(&app, &state, |transaction| {
                rename_workspace_in_settings(transaction.candidate_mut(), key, name);
                commit_workspace_settings(&app, transaction)
            })
        },
    )
    .await
}

const MAX_WORKSPACE_GROUP_ASSIGNMENTS: usize = 256;

fn normalize_workspace_group(group: Option<&str>) -> Result<Option<String>, String> {
    let Some(group) = group else {
        return Ok(None);
    };
    let group = group.trim();
    if group.is_empty() {
        return Ok(None);
    }
    if group.chars().count() > 40
        || group
            .chars()
            .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
    {
        return Err(
            "Название группы должно содержать не более 40 символов без переносов".to_owned(),
        );
    }
    Ok(Some(group.to_owned()))
}

fn set_workspace_group_in_settings(
    settings: &mut AppSettings,
    path: &str,
    group: Option<String>,
) -> Result<(), String> {
    let key = path_key(path);
    if !settings.recent_workspaces.iter().any(|entry| entry == path)
        || settings
            .hidden_workspaces
            .iter()
            .any(|hidden| path_key(hidden) == key)
    {
        return Err("Проект больше не находится в списке добавленных".to_owned());
    }
    if let Some(group) = group {
        if settings.workspace_groups.len() >= MAX_WORKSPACE_GROUP_ASSIGNMENTS
            && !settings.workspace_groups.contains_key(path)
        {
            return Err("Достигнут предел проектов с группами".to_owned());
        }
        settings.workspace_groups.insert(path.to_owned(), group);
    } else {
        settings.workspace_groups.remove(path);
    }
    Ok(())
}

#[tauri::command]
async fn set_workspace_group(
    path: String,
    expected_key: String,
    group: Option<String>,
    app: AppHandle,
) -> Result<Option<String>, AppError> {
    run_blocking(
        "смены группы проекта",
        "workspace_group_failed",
        "Не удалось изменить группу проекта",
        move || {
            let group = normalize_workspace_group(group.as_deref())?;
            let state = app.state::<SettingsState>();
            with_settings_transaction(&app, &state, |transaction| {
                let canonical = crate::sessions::canonical_project_path(&path)?;
                if path_key(&canonical.to_string_lossy()) != expected_key {
                    return Err("Папка проекта изменилась".to_owned());
                }
                let candidate = transaction.candidate_mut();
                set_workspace_group_in_settings(candidate, &path, group.clone())?;
                if crate::sessions::canonical_project_path(&path)? != canonical {
                    return Err("Папка проекта изменилась".to_owned());
                }
                save_settings(&app, candidate)?;
                Ok(group)
            })
        },
    )
    .await
}

#[tauri::command]
async fn reconnect_workspace(
    previous: String,
    destination: String,
    app: AppHandle,
) -> Result<BootstrapPayload, AppError> {
    run_blocking(
        "перепривязки проекта",
        "workspace_reconnect_failed",
        "Не удалось изменить папку проекта",
        move || {
            let startup = app.state::<StartupWorkspace>();
            let requested = startup
                .0
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if requested.is_pending() {
                return Err("Сначала завершите восстановление проекта запуска".to_owned());
            }
            let state = app.state::<SettingsState>();
            with_settings_transaction(&app, &state, |transaction| {
                let snapshot = transaction.candidate_mut();
                let target = reconnect_workspace_in_settings(snapshot, &previous, &destination)?;
                let next = sessions::build_reconnect_bootstrap(&app, snapshot)?;
                if !next.session_warnings.is_empty() {
                    return Err(
                        "Проверены не все файлы истории. Сначала обновите список сессий".to_owned(),
                    );
                }
                let old_key = sessions::workspace_lexical_path_key(Path::new(&previous));
                let new_key = sessions::workspace_lexical_path_key(&target);
                if next.sessions.iter().any(|session| {
                    let cwd = Path::new(&session.cwd);
                    (session.project_key == old_key
                        && !observed_workspace_matches(cwd, Path::new(&previous), true))
                        || (session.project_key == new_key
                            && !observed_workspace_matches(cwd, &target, false))
                }) {
                    return Err("Пути записанной истории проекта неоднозначны".to_owned());
                }
                if !sessions::workspace_directory_missing(Path::new(&previous))
                    || reconnect_destination(&destination).ok().as_ref() != Some(&target)
                {
                    return Err("Состояние папок изменилось. Обновите список проектов".to_owned());
                }
                save_settings(&app, snapshot)?;
                Ok(next)
            })
        },
    )
    .await
}

fn same_literal_workspace(left: &Path, right: &Path) -> bool {
    sessions::normalize_windows_verbatim_path(left.to_path_buf())
        == sessions::normalize_windows_verbatim_path(right.to_path_buf())
}

fn observed_workspace_matches(cwd: &Path, expected: &Path, allow_missing: bool) -> bool {
    if !cwd.is_absolute() {
        return false;
    }
    match cwd.canonicalize() {
        Ok(actual) => same_literal_workspace(&actual, expected),
        Err(error) if allow_missing && error.kind() == std::io::ErrorKind::NotFound => {
            sessions::workspace_directory_missing(cwd) && same_literal_workspace(cwd, expected)
        }
        Err(_) => false,
    }
}

fn reconnect_destination(destination: &str) -> Result<PathBuf, String> {
    let path = Path::new(destination);
    if !path.is_absolute() {
        return Err("Выберите существующую папку проекта".to_owned());
    }
    let canonical = path
        .canonicalize()
        .map_err(|_| "Не удалось открыть выбранную папку".to_owned())?;
    if canonical.to_str().is_none()
        || !same_literal_workspace(path, &canonical)
        || !canonical.is_dir()
    {
        return Err("Выберите саму папку проекта, а не ссылку или путь через ссылку".to_owned());
    }
    Ok(canonical)
}

fn reconnect_workspace_in_settings(
    snapshot: &mut AppSettings,
    previous: &str,
    destination: &str,
) -> Result<PathBuf, String> {
    if sessions::reconnect_path_has_legacy_collision(previous)
        || sessions::reconnect_path_has_legacy_collision(destination)
    {
        return Err("Выбранный путь неоднозначен для списка проектов".to_owned());
    }
    if !sessions::workspace_directory_missing(Path::new(previous)) {
        return Err("Старая папка доступна или не удалось проверить её отсутствие".to_owned());
    }
    let old_key = path_key(previous);
    let mut matching = snapshot
        .recent_workspaces
        .iter()
        .enumerate()
        .filter(|(_, path)| path_key(path) == old_key);
    let (index, _) = matching
        .next()
        .filter(|(_, path)| path.as_str() == previous)
        .ok_or_else(|| "Старая запись больше не совпадает со списком проектов".to_owned())?;
    if matching.next().is_some()
        || snapshot
            .hidden_workspaces
            .iter()
            .any(|path| path_key(path) == old_key)
    {
        return Err("Старая запись неоднозначна или скрыта".to_owned());
    }
    let target = reconnect_destination(destination)?;
    // Bind the name to the same observation that was checked against the confirmed path.
    let target_key = sessions::workspace_lexical_path_key(&target);
    if snapshot
        .workspace_launch_presets
        .get(&target_key)
        .is_some_and(|presets| !presets.0.is_empty())
    {
        return Err(
            "[workspace_reconnect_destination_presets] Destination already has launch presets"
                .to_owned(),
        );
    }
    if target_key == old_key
        || snapshot.workspace_names.contains_key(&target_key)
        || snapshot.workspace_groups.contains_key(&target_key)
        || snapshot
            .favorite_workspaces
            .iter()
            .any(|path| path_key(path) == target_key)
        || snapshot
            .recent_workspaces
            .iter()
            .chain(&snapshot.hidden_workspaces)
            .any(|path| path_key(path) == target_key)
    {
        return Err("Для новой папки уже есть отдельная запись в настройках проектов".to_owned());
    }

    snapshot.recent_workspaces[index] = destination.to_owned();
    if let Some(name) = snapshot.workspace_names.remove(&old_key) {
        snapshot.workspace_names.insert(target_key, name);
    }
    if snapshot
        .last_workspace
        .as_ref()
        .is_some_and(|path| same_literal_workspace(Path::new(path), Path::new(previous)))
    {
        snapshot.last_workspace = Some(destination.to_owned());
    }
    Ok(target)
}

#[tauri::command]
async fn remove_workspace(path: String, app: AppHandle) -> Result<BootstrapPayload, AppError> {
    run_blocking(
        "удаления проекта из списка",
        "workspace_remove_failed",
        "Не удалось удалить проект из списка",
        move || {
            let key = workspace_path_key(&path)?;
            let state = app.state::<SettingsState>();
            with_settings_transaction(&app, &state, |transaction| {
                remove_workspace_from_settings(transaction.candidate_mut(), key);
                commit_workspace_settings(&app, transaction)
            })
        },
    )
    .await
}

const MAX_FAVORITE_WORKSPACES: usize = 24;

#[tauri::command]
async fn set_workspace_favorite(
    path: String,
    favorite: bool,
    app: AppHandle,
) -> Result<BootstrapPayload, AppError> {
    run_blocking(
        "сохранения избранного проекта",
        "workspace_favorite_failed",
        "Не удалось изменить избранное",
        move || {
            let state = app.state::<SettingsState>();
            with_settings_transaction(&app, &state, |transaction| {
                set_workspace_favorite_in_settings(transaction.candidate_mut(), &path, favorite)?;
                commit_workspace_settings(&app, transaction)
            })
        },
    )
    .await
}

fn set_workspace_favorite_in_settings(
    snapshot: &mut AppSettings,
    path: &str,
    favorite: bool,
) -> Result<(), String> {
    let key = workspace_path_key(path)?;
    if !favorite {
        snapshot
            .favorite_workspaces
            .retain(|existing| path_key(existing) != key);
        return Ok(());
    }
    if !Path::new(path).is_dir()
        || snapshot
            .hidden_workspaces
            .iter()
            .any(|existing| path_key(existing) == key)
    {
        return Err("Проект недоступен или удалён из списка".to_owned());
    }
    if snapshot
        .favorite_workspaces
        .iter()
        .any(|existing| path_key(existing) == key)
    {
        return Ok(());
    }
    if snapshot.favorite_workspaces.len() >= MAX_FAVORITE_WORKSPACES {
        return Err("В избранное можно добавить не больше 24 проектов".to_owned());
    }
    snapshot.favorite_workspaces.push(path.to_owned());
    Ok(())
}

fn rename_workspace_in_settings(snapshot: &mut AppSettings, key: String, name: String) {
    snapshot.workspace_names.insert(key, name);
}

fn remove_workspace_from_settings(snapshot: &mut AppSettings, key: String) {
    let groups = &mut snapshot.workspace_groups;
    snapshot.recent_workspaces.retain(|existing| {
        if path_key(existing) != key {
            return true;
        }
        groups.remove(existing);
        false
    });
    snapshot.workspace_names.remove(&key);
    snapshot.workspace_launch_presets.remove(&key);
    snapshot
        .favorite_workspaces
        .retain(|existing| path_key(existing) != key);
    if snapshot
        .last_workspace
        .as_ref()
        .is_some_and(|path| path_key(path) == key)
    {
        snapshot.last_workspace = None;
    }
    snapshot
        .hidden_workspaces
        .retain(|hidden| path_key(hidden) != key);
    snapshot.hidden_workspaces.push(key);
}

fn apply_workspace_launch_preset(
    snapshot: &mut AppSettings,
    update: WorkspaceLaunchPresetUpdate,
) -> Result<(), String> {
    let key = workspace_path_key(&update.workspace_path)?;
    if key != update.workspace_key {
        return Err("Папка проекта изменилась".to_owned());
    }
    if snapshot
        .hidden_workspaces
        .iter()
        .any(|hidden| hidden == &key || path_key(hidden) == key)
    {
        return Err("Проект скрыт. Откройте его заново, чтобы изменить пресеты".to_owned());
    }
    let mut list = snapshot
        .workspace_launch_presets
        .get(&key)
        .cloned()
        .unwrap_or_default();
    let position = update
        .previous
        .as_ref()
        .map(|previous| {
            let mut matching = list
                .0
                .iter()
                .enumerate()
                .filter(|(_, item)| *item == previous);
            let first = matching.next().map(|(index, _)| index);
            match (first, matching.next()) {
                (Some(index), None) => Ok(index),
                _ => Err("Пресет изменился. Откройте настройки пресетов заново".to_owned()),
            }
        })
        .transpose()?;

    if let Some(mut preset) = update.preset {
        let project = sessions::canonical_project_path(&update.workspace_path)?;
        if path_key(&project.to_string_lossy()) != key {
            return Err("Папка проекта изменилась".to_owned());
        }
        preset.normalize()?;
        if list
            .0
            .iter()
            .enumerate()
            .any(|(index, item)| Some(index) != position && item.name == preset.name)
        {
            return Err("Пресет с таким названием уже есть".to_owned());
        }
        if let Some(index) = position {
            list.0[index] = preset;
        } else {
            if list.0.len() >= MAX_WORKSPACE_LAUNCH_PRESETS {
                return Err("В проекте можно сохранить не больше 8 пресетов".to_owned());
            }
            list.0.push(preset);
        }
    } else if let Some(index) = position {
        list.0.remove(index);
    } else {
        return Err("Выберите пресет, который нужно удалить".to_owned());
    }
    if list.0.is_empty() {
        snapshot.workspace_launch_presets.remove(&key);
    } else {
        snapshot.workspace_launch_presets.insert(key, list);
    }
    Ok(())
}

const PRESET_COPY_PROJECT_CHANGED: &str =
    "[workspace_preset_copy_project_changed] Выберите другой добавленный проект";

fn preset_copy_recorded_key(path: &str) -> Result<String, String> {
    let path = sessions::normalize_windows_verbatim_path(PathBuf::from(path));
    let path_text = path
        .to_str()
        .ok_or_else(|| PRESET_COPY_PROJECT_CHANGED.to_owned())?;
    if !path.is_absolute() || (cfg!(unix) && path_text.contains('\\')) {
        return Err(PRESET_COPY_PROJECT_CHANGED.to_owned());
    }
    Ok(sessions::lexical_path_key(path_text))
}

fn strict_preset_copy_project(path: &str, expected_key: &str) -> Result<(), String> {
    let requested = sessions::normalize_windows_verbatim_path(PathBuf::from(path));
    let canonical = sessions::canonical_project_path(path)
        .map_err(|_| PRESET_COPY_PROJECT_CHANGED.to_owned())?;
    if canonical != requested || preset_copy_recorded_key(path)? != expected_key {
        return Err(PRESET_COPY_PROJECT_CHANGED.to_owned());
    }
    Ok(())
}

fn unique_added_preset_copy_project(settings: &AppSettings, path: &str, key: &str) -> bool {
    let mut matching = settings
        .recent_workspaces
        .iter()
        .filter(|recorded| preset_copy_recorded_key(recorded).as_deref() == Ok(key));
    matching.next().is_some_and(|recorded| recorded == path)
        && matching.next().is_none()
        && !settings
            .hidden_workspaces
            .iter()
            .any(|hidden| preset_copy_recorded_key(hidden).as_deref() == Ok(key) || hidden == key)
}

fn copy_workspace_launch_preset_in_settings(
    settings: &mut AppSettings,
    request: &WorkspaceLaunchPresetCopy,
) -> Result<models::WorkspaceLaunchPreset, String> {
    let source_key = &request.source_key;
    let destination_key = &request.destination_key;
    if source_key == destination_key
        || !unique_added_preset_copy_project(settings, &request.source_path, source_key)
        || !unique_added_preset_copy_project(settings, &request.destination_path, destination_key)
    {
        return Err(PRESET_COPY_PROJECT_CHANGED.to_owned());
    }
    let mut matching = settings
        .workspace_launch_presets
        .get(source_key)
        .into_iter()
        .flat_map(|list| &list.0)
        .filter(|item| item.name == request.preset.name);
    if matching.next() != Some(&request.preset) || matching.next().is_some() {
        return Err("[workspace_preset_copy_stale] Исходный пресет изменился".to_owned());
    }
    let mut copied = request.preset.clone();
    copied.normalize().map_err(|_| {
        "[workspace_preset_copy_stale] Исходный пресет больше не подходит".to_owned()
    })?;
    if let Some(list) = settings.workspace_launch_presets.get(destination_key) {
        if list.0.iter().any(|item| item.name == copied.name) {
            return Err(
                "[workspace_preset_copy_duplicate] Пресет с таким названием уже есть".to_owned(),
            );
        }
        if list.0.len() >= MAX_WORKSPACE_LAUNCH_PRESETS {
            return Err("[workspace_preset_copy_full] В проекте уже восемь пресетов".to_owned());
        }
    }
    strict_preset_copy_project(&request.source_path, source_key)?;
    strict_preset_copy_project(&request.destination_path, destination_key)?;
    // A copy is only an insertion. Reuse normal validation and the destination's
    // canonical path, unique name and count checks; never overwrite a preset.
    apply_workspace_launch_preset(
        settings,
        WorkspaceLaunchPresetUpdate {
            workspace_path: request.destination_path.clone(),
            workspace_key: destination_key.clone(),
            previous: None,
            preset: Some(copied.clone()),
        },
    )
    .map_err(|_| PRESET_COPY_PROJECT_CHANGED.to_owned())?;
    Ok(copied)
}

#[tauri::command]
async fn copy_workspace_launch_preset(
    request: WorkspaceLaunchPresetCopy,
    app: AppHandle,
) -> Result<models::WorkspaceLaunchPreset, AppError> {
    run_blocking(
        "копирования пресета запуска",
        "workspace_preset_copy_failed",
        "Не удалось скопировать пресет запуска",
        move || {
            let state = app.state::<SettingsState>();
            with_settings_transaction(&app, &state, |transaction| {
                let candidate = transaction.candidate_mut();
                let copied = copy_workspace_launch_preset_in_settings(candidate, &request)?;
                strict_preset_copy_project(&request.source_path, &request.source_key)?;
                strict_preset_copy_project(&request.destination_path, &request.destination_key)?;
                // Do not bootstrap or scan session history for a settings-only copy.
                save_settings(&app, candidate)?;
                Ok(copied)
            })
        },
    )
    .await
}

fn apply_settings_update(snapshot: &mut AppSettings, update: &SettingsUpdate) {
    if let SettingsPatch::Set(value) = &update.omp_executable {
        snapshot.omp_executable = normalize_optional_path(value.clone());
    }
    if let SettingsPatch::Set(value) = &update.session_root {
        snapshot.session_root = normalize_optional_path(value.clone());
    }
    if let SettingsPatch::Set(Some(language)) = &update.language {
        if let Some(language) = normalize_optional(Some(language.clone())) {
            snapshot.language = language;
        }
    }
    if let SettingsPatch::Set(value) = &update.app_font_family {
        snapshot.app_font_family = normalize_app_font_family(value.clone());
    }
    if let SettingsPatch::Set(value) = &update.app_font_size {
        snapshot.app_font_size = normalize_app_font_size(*value);
    }
    if let SettingsPatch::Set(value) = &update.terminal_font_family {
        snapshot.terminal_font_family = normalize_terminal_font_family(value.clone());
    }
    if let SettingsPatch::Set(value) = &update.terminal_font_size {
        snapshot.terminal_font_size = normalize_terminal_font_size(*value);
    }
    if let SettingsPatch::Set(Some(desktop_theme)) = update.desktop_theme {
        snapshot.desktop_theme = desktop_theme;
    }
    if let SettingsPatch::Set(Some(include_prereleases)) = update.desktop_update_prereleases {
        snapshot.desktop_update_prereleases = include_prereleases;
    }
    if let SettingsPatch::Set(Some(expand_fill)) = update.completed_answers_expand_fill {
        snapshot.completed_answers_expand_fill = expand_fill;
    }
    if let SettingsPatch::Set(Some(rail_mode)) = update.rail_mode {
        snapshot.rail_mode = rail_mode;
    }
}

#[tauri::command]
async fn save_settings_bundle(
    request: SettingsSaveRequest,
    app: AppHandle,
) -> Result<SettingsSavePayload, AppError> {
    run_blocking(
        "сохранения настроек",
        "settings_save_failed",
        "Не удалось сохранить настройки",
        move || {
            let state = app.state::<SettingsState>();
            with_settings_transaction(&app, &state, |transaction| {
                let previous = transaction.previous().clone();
                apply_settings_update(transaction.candidate_mut(), &request.update);
                if let SettingsPatch::Set(Some(update)) = request.update.workspace_launch_preset {
                    apply_workspace_launch_preset(transaction.candidate_mut(), update)?;
                }
                transaction.reserve_update_policy(&app)?;
                let provider_env = match &request.update.provider_env {
                    SettingsPatch::Set(Some(values)) => Some(values.clone()),
                    SettingsPatch::Missing | SettingsPatch::Set(None) => None,
                };

                if let Some(mut config) = request.omp_config {
                    if config.provider_env.is_none() {
                        config.provider_env = provider_env;
                    }
                    let result = omp_bridge::save_config(&app, transaction, config)?;
                    return Ok(SettingsSavePayload {
                        bootstrap: result.bootstrap,
                        omp_config: Some(result.snapshot),
                    });
                }

                let credentials_changed = if let Some(values) = provider_env {
                    update_provider_secrets(&app, transaction.candidate_mut(), values)?;
                    true
                } else {
                    false
                };
                let next = transaction.candidate().clone();
                let mut settings_save_attempted = false;
                let persistence = (|| {
                    let omp_config = if credentials_changed {
                        Some(omp_bridge::load_config_snapshot(&app, &next)?)
                    } else {
                        None
                    };
                    let bootstrap = build_bootstrap(&app, &next)?;
                    settings_save_attempted = true;
                    save_settings(&app, &next)?;
                    Ok((bootstrap, omp_config))
                })();
                let (bootstrap, omp_config) = settings::resolve_transaction(persistence, || {
                    let mut rollback_errors = Vec::new();
                    if credentials_changed {
                        if let Err(rollback_error) =
                            settings::restore_provider_secrets(&app, &next, &previous)
                        {
                            rollback_errors.push(rollback_error);
                        }
                    }
                    if settings_save_attempted {
                        if let Err(rollback_error) = save_settings(&app, &previous) {
                            rollback_errors.push(rollback_error);
                        }
                    }
                    rollback_errors
                })?;
                Ok(SettingsSavePayload {
                    bootstrap,
                    omp_config,
                })
            })
        },
    )
    .await
}

#[tauri::command]
async fn sample_resource_health(
    workspace_path: Option<String>,
    app: AppHandle,
) -> Result<ResourceHealthSnapshot, AppError> {
    run_blocking(
        "проверки системных ресурсов",
        "resource_health_failed",
        "Не удалось проверить системные ресурсы",
        move || {
            let settings = app.state::<SettingsState>();
            let snapshot = settings_snapshot(&app, &settings)?;
            let session_root = settings::session_root(&app, &snapshot)?;
            let terminal_processes = app.state::<TerminalState>().resource_processes();
            resource_health::sample_resource_health(
                resource_health::default_resource_paths(&session_root, workspace_path.as_deref()),
                terminal_processes,
            )
        },
    )
    .await
}

#[tauri::command]
async fn sample_terminal_working_set(
    terminal_id: String,
    process_id: u32,
    app: AppHandle,
) -> Result<terminal::TerminalWorkingSet, AppError> {
    run_blocking(
        "проверки памяти процессов терминала",
        "terminal_working_set_unavailable",
        "Не удалось проверить память процессов терминала",
        move || {
            app.state::<TerminalState>()
                .resource_working_set(terminal_id, process_id)
        },
    )
    .await
}

#[tauri::command]
async fn start_with_defaults(app: AppHandle) -> Result<BootstrapPayload, AppError> {
    run_blocking(
        "применения настроек по умолчанию",
        "settings_unavailable",
        "Не удалось применить настройки по умолчанию",
        move || {
            let state = app.state::<SettingsState>();
            let (_, bootstrap) = start_with_defaults_prepared(&app, &state, |defaults| {
                build_bootstrap(&app, defaults)
            })?;
            let startup_pending = app
                .state::<StartupWorkspace>()
                .0
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .is_pending();
            if startup_pending {
                load_workspace_bootstrap(&app)
            } else {
                Ok(bootstrap)
            }
        },
    )
    .await
}

#[tauri::command]
async fn set_session_title_pin(
    path: String,
    title: Option<String>,
    expected_identity: Option<SessionTranscriptIdentity>,
    app: AppHandle,
) -> Result<BootstrapPayload, AppError> {
    run_blocking(
        "фиксации названия сессии",
        "session_title_pin_failed",
        "Не удалось зафиксировать название сессии",
        move || {
            let state = app.state::<SettingsState>();
            with_settings_transaction(&app, &state, |transaction| {
                let root = settings::session_root(&app, transaction.candidate())?;
                let validated = sessions::validated_session_file(&path, &root)?;
                let normalized_title = title
                    .as_deref()
                    .map(sessions::normalize_pinned_title)
                    .transpose()?;
                let snapshot = transaction.candidate_mut();
                sessions::stage_title_pin(
                    snapshot,
                    &path,
                    &validated,
                    &root,
                    expected_identity.as_ref(),
                    normalized_title.clone(),
                )?;
                let next = snapshot.clone();
                let bootstrap = build_bootstrap(&app, &next)?;
                if let Some(expected) = &expected_identity {
                    let row = sessions::verify_tab_title_target(
                        &path,
                        &validated,
                        &root,
                        expected,
                        &bootstrap.sessions,
                    )?;
                    if row.pinned_title != normalized_title {
                        return Err("Не удалось подтвердить название файла истории вкладки".into());
                    }
                }
                save_settings(&app, &next)?;
                Ok(bootstrap)
            })
        },
    )
    .await
}

#[tauri::command]
async fn delete_session(
    path: String,
    force_session_lease: bool,
    app: AppHandle,
) -> Result<BootstrapPayload, AppError> {
    run_blocking(
        "удаления сессии",
        "session_delete_failed",
        "Не удалось удалить сессию",
        move || {
            let settings = app.state::<SettingsState>();
            with_settings_transaction(&app, &settings, |transaction| {
                let previous = transaction.previous().clone();
                let root = settings::session_root(&app, transaction.candidate())?;
                let terminals = app.state::<TerminalState>();
                let deletion = terminals.prepare_inactive_session_deletion(
                    &path,
                    &root,
                    force_session_lease,
                )?;
                let session_key = deletion.key().to_owned();

                let snapshot = transaction.candidate_mut();
                let title_pin_removed = sessions::remove_session_title_pin(
                    &session_key,
                    &mut snapshot.session_title_pins,
                );
                let provider_pin_removed = sessions::remove_session_primary_provider_pin(
                    &session_key,
                    &mut snapshot.primary_provider_pins,
                );
                let scoped_removed = sessions::remove_deleted_title_overlays(
                    snapshot,
                    &path,
                    deletion.canonical_path(),
                    &root,
                );
                let settings_changed = title_pin_removed || provider_pin_removed || scoped_removed;
                let next = snapshot.clone();
                let mut bootstrap =
                    sessions::build_bootstrap_excluding(&app, &next, Some(&session_key))?;

                // Persist pin cleanup only after the deletion's commit record. A restart
                // before commit restores the history with its original settings intact.
                let mut settings_cleaned = !settings_changed;
                let warning = session_deletion::settle(deletion.commit(), || {
                    if settings_changed {
                        save_settings(&app, &next)?;
                    }
                    settings_cleaned = true;
                    Ok(())
                })?;
                if !settings_cleaned {
                    // A write error may follow publication. Retaining stale pins is
                    // harmless; never claim that deleted history was rolled back.
                    *transaction.candidate_mut() = previous.clone();
                    bootstrap.settings = previous;
                }
                if let Some(message) = warning {
                    bootstrap.session_warnings.push(models::SessionScanWarning {
                        path: session_key,
                        message,
                    });
                }
                Ok(bootstrap)
            })
        },
    )
    .await
}

#[tauri::command]
async fn import_sessions(
    requests: Vec<ImportSessionRequest>,
    app: AppHandle,
) -> Result<ImportBatchPayload, AppError> {
    run_blocking(
        "импорта сессий",
        "session_import_failed",
        "Не удалось импортировать сессии",
        move || {
            let settings = app.state::<SettingsState>();
            let snapshot = settings_snapshot(&app, &settings)?;
            let root = settings::session_root(&app, &snapshot)?;
            let terminals = app.state::<TerminalState>();
            let items = terminals.import_sessions(&requests, &root);
            let refresh = build_bootstrap(&app, &snapshot);
            if let Err(error) = &refresh {
                diagnostics::warn("обновления списка после импорта", error);
            }
            Ok(ImportBatchPayload::from_refresh(items, refresh))
        },
    )
    .await
}

#[tauri::command]
async fn list_codex_sessions() -> Result<Vec<CodexSessionSummary>, AppError> {
    run_blocking(
        "загрузки сессий Codex",
        "codex_sessions_load_failed",
        "Не удалось загрузить сессии Codex",
        sessions::list_codex_sessions,
    )
    .await
}

fn check_dialogue_workspace_visible(settings: &AppSettings, path: &str) -> Result<(), String> {
    if path.len() > 16_384 || !Path::new(path).is_absolute() {
        return Err("Некорректная область поиска по проекту".to_owned());
    }
    let key = path_key(path);
    if settings
        .hidden_workspaces
        .iter()
        .any(|hidden| path_key(hidden) == key)
    {
        return Err("Выбранный проект больше не виден".to_owned());
    }
    Ok(())
}

#[tauri::command]
async fn read_session_transcript(
    path: String,
    expected_identity: Option<SessionTranscriptIdentity>,
    dialogue_anchor: Option<models::ProjectDialogueAnchor>,
    project_dialogue_scope: Option<models::ProjectDialogueReadScope>,
    app: AppHandle,
) -> Result<SessionTranscript, AppError> {
    run_blocking(
        "чтения транскрипта",
        "transcript_read_failed",
        "Не удалось прочитать транскрипт",
        move || {
            let settings = app.state::<SettingsState>();
            let snapshot = settings_snapshot(&app, &settings)?;
            let root = settings::session_root(&app, &snapshot)?;
            if expected_identity.is_some()
                && (project_dialogue_scope.is_some() || dialogue_anchor.is_some())
            {
                return Err("Не удалось подтвердить выбранную сессию".to_owned());
            }
            let mut transcript = if let Some(scope) = &project_dialogue_scope {
                check_dialogue_workspace_visible(&snapshot, &scope.workspace_path)?;
                let transcript = sessions::read_scoped_project_dialogue(
                    &path,
                    &root,
                    scope,
                    dialogue_anchor.as_ref(),
                )?;
                check_dialogue_workspace_visible(
                    &settings_snapshot(&app, &settings)?,
                    &scope.workspace_path,
                )?;
                transcript
            } else if let Some(expected) = &expected_identity {
                let key = path_key(&expected.cwd);
                if snapshot
                    .hidden_workspaces
                    .iter()
                    .any(|hidden| path_key(hidden) == key)
                {
                    return Err("Не удалось подтвердить выбранную сессию".to_owned());
                }
                sessions::read_verified_session_transcript(&path, &root, expected)?
            } else if let Some(anchor) = dialogue_anchor.as_ref() {
                sessions::read_session_transcript_at_match(&path, &root, anchor)?
            } else {
                sessions::read_session_transcript(&path, &root)?
            };
            sessions::apply_session_title_pin(&mut transcript.session, &snapshot, Some(&root))?;
            sessions::apply_session_primary_provider_pin(
                &mut transcript.session,
                &snapshot.primary_provider_pins,
            );
            Ok(transcript)
        },
    )
    .await
}

#[tauri::command]
async fn read_transcript_page(
    request: TranscriptPageRequest,
    app: AppHandle,
) -> Result<TranscriptPage, AppError> {
    run_blocking(
        "чтения части истории",
        "transcript_page_read_failed",
        "Не удалось прочитать часть истории",
        move || {
            let settings = app.state::<SettingsState>();
            let snapshot = settings_snapshot(&app, &settings)?;
            let key = path_key(&request.expected_identity.cwd);
            if snapshot
                .hidden_workspaces
                .iter()
                .any(|hidden| path_key(hidden) == key)
            {
                return Err("Не удалось подтвердить выбранную сессию".to_owned());
            }
            let root = settings::session_root(&app, &snapshot)?;
            sessions::read_transcript_page(&request, &root)
        },
    )
    .await
}

#[tauri::command]
async fn search_project_dialogue(
    workspace_path: String,
    candidates: Vec<ProjectDialogueCandidate>,
    query: String,
    app: AppHandle,
) -> Result<ProjectDialogueSearch, AppError> {
    run_blocking(
        "поиска по истории проекта",
        "project_dialogue_search_failed",
        "Не удалось выполнить поиск по истории проекта",
        move || {
            let settings = app.state::<SettingsState>();
            let snapshot = settings_snapshot(&app, &settings)?;
            check_dialogue_workspace_visible(&snapshot, &workspace_path)?;
            let root = settings::session_root(&app, &snapshot)?;
            let result =
                sessions::search_project_dialogue(&workspace_path, &candidates, &query, &root)?;
            check_dialogue_workspace_visible(
                &settings_snapshot(&app, &settings)?,
                &workspace_path,
            )?;
            Ok(result)
        },
    )
    .await
}

#[tauri::command]
async fn read_recorded_file_changes(
    request: saved_session_artifacts::SavedArtifactSessionRequest,
    app: AppHandle,
) -> Result<Option<session_file_changes::RecordedFileChanges>, AppError> {
    run_blocking(
        "чтения журнала изменений файлов",
        "session_file_changes_read_failed",
        "Журнал изменений файлов недоступен",
        move || {
            let settings = app.state::<SettingsState>();
            let Some(snapshot) = settings.committed_snapshot() else {
                return Ok(None);
            };
            if check_dialogue_workspace_visible(&snapshot, &request.cwd).is_err() {
                return Ok(None);
            }
            let root = settings::session_root(&app, &snapshot)?;
            let result = sessions::with_session_import_guard(|| {
                session_file_changes::read(&root, &request).ok()
            });
            check_dialogue_workspace_visible(&settings_snapshot(&app, &settings)?, &request.cwd)?;
            Ok(result)
        },
    )
    .await
}

#[tauri::command]
async fn read_recorded_file_edits(
    request: saved_session_artifacts::SavedArtifactSessionRequest,
    literal_path: String,
    expected_revision: String,
    app: AppHandle,
) -> Result<Option<session_inline_edits::RecordedEdits>, AppError> {
    run_blocking(
        "чтения записанных правок",
        "session_file_edits_read_failed",
        "Записанные правки недоступны",
        move || {
            let settings = app.state::<SettingsState>();
            let Some(snapshot) = settings.committed_snapshot() else {
                return Ok(None);
            };
            if check_dialogue_workspace_visible(&snapshot, &request.cwd).is_err() {
                return Ok(None);
            }
            let root = settings::session_root(&app, &snapshot)?;
            let result = sessions::with_session_import_guard(|| {
                session_file_changes::read_edits(&root, &request, &literal_path, &expected_revision)
                    .ok()
            });
            check_dialogue_workspace_visible(&settings_snapshot(&app, &settings)?, &request.cwd)?;
            Ok(result)
        },
    )
    .await
}

#[tauri::command]
async fn list_saved_delegated_agents(
    request: saved_session_artifacts::SavedArtifactSessionRequest,
    app: AppHandle,
) -> Result<Option<session_delegated_history::SavedDelegatedAgents>, AppError> {
    run_blocking(
        "чтения сохранённых субагентов",
        "session_delegated_agents_read_failed",
        "Сохранённая работа субагентов недоступна",
        move || {
            let settings = app.state::<SettingsState>();
            let Some(snapshot) = settings.committed_snapshot() else {
                return Ok(None);
            };
            if check_dialogue_workspace_visible(&snapshot, &request.cwd).is_err() {
                return Ok(None);
            }
            let root = settings::session_root(&app, &snapshot)?;
            let result = sessions::with_session_import_guard(|| {
                session_delegated_history::list(&root, &request, |cwd| {
                    check_dialogue_workspace_visible(&snapshot, cwd).is_ok()
                })
                .ok()
            });
            let Some(latest) = settings.committed_snapshot() else {
                return Ok(None);
            };
            if settings::session_root(&app, &latest)?.as_os_str() != root.as_os_str()
                || check_dialogue_workspace_visible(&latest, &request.cwd).is_err()
                || result.as_ref().is_some_and(|result| {
                    result
                        .child_workspaces()
                        .any(|cwd| check_dialogue_workspace_visible(&latest, cwd).is_err())
                })
            {
                return Ok(None);
            }
            Ok(result)
        },
    )
    .await
}

#[tauri::command]
async fn read_saved_delegated_dialogue(
    request: saved_session_artifacts::SavedArtifactSessionRequest,
    agent_id: String,
    expected_session_id: String,
    expected_revision: String,
    app: AppHandle,
) -> Result<Option<session_delegated_history::SavedDelegatedDialogue>, AppError> {
    run_blocking(
        "чтения сохранённого диалога субагента",
        "session_delegated_dialogue_read_failed",
        "Сохранённый диалог субагента недоступен",
        move || {
            let settings = app.state::<SettingsState>();
            let Some(snapshot) = settings.committed_snapshot() else {
                return Ok(None);
            };
            if check_dialogue_workspace_visible(&snapshot, &request.cwd).is_err() {
                return Ok(None);
            }
            let root = settings::session_root(&app, &snapshot)?;
            let result = sessions::with_session_import_guard(|| {
                session_delegated_history::read(
                    &root,
                    &request,
                    &agent_id,
                    &expected_session_id,
                    &expected_revision,
                    |cwd| check_dialogue_workspace_visible(&snapshot, cwd).is_ok(),
                )
                .ok()
            });
            let Some(latest) = settings.committed_snapshot() else {
                return Ok(None);
            };
            if settings::session_root(&app, &latest)?.as_os_str() != root.as_os_str()
                || check_dialogue_workspace_visible(&latest, &request.cwd).is_err()
                || result.as_ref().is_some_and(|result| {
                    check_dialogue_workspace_visible(&latest, result.child_workspace()).is_err()
                })
            {
                return Ok(None);
            }
            Ok(result)
        },
    )
    .await
}

#[tauri::command]
async fn read_saved_side_questions(
    request: saved_session_artifacts::SavedArtifactSessionRequest,
    app: AppHandle,
) -> Result<Option<session_side_questions::SavedSideQuestions>, AppError> {
    run_blocking(
        "чтения дополнительных вопросов",
        "session_side_questions_read_failed",
        "Сохранённые дополнительные вопросы недоступны",
        move || {
            let settings = app.state::<SettingsState>();
            let Some(snapshot) = settings.committed_snapshot() else {
                return Ok(None);
            };
            if check_dialogue_workspace_visible(&snapshot, &request.cwd).is_err() {
                return Ok(None);
            }
            let root = settings::session_root(&app, &snapshot)?;
            let result = sessions::with_session_import_guard(|| {
                session_side_questions::read(&root, &request).ok()
            });
            check_dialogue_workspace_visible(&settings_snapshot(&app, &settings)?, &request.cwd)?;
            Ok(result)
        },
    )
    .await
}

#[tauri::command]
async fn read_scoped_session_transcript(
    expected: SavedBranchIdentity,
    view: ScopedTranscriptView,
    app: AppHandle,
) -> Result<Option<SessionTranscript>, AppError> {
    run_blocking(
        "чтения сохранённой ветки",
        "scoped_transcript_read_failed",
        "Не удалось подтвердить транскрипт выбранной сессии",
        move || {
            let settings = app.state::<SettingsState>();
            let snapshot = settings
                .committed_snapshot()
                .ok_or_else(|| "Настройки не инициализированы".to_owned())?;
            check_dialogue_workspace_visible(&snapshot, &expected.cwd)?;
            let root = settings::session_root(&app, &snapshot)?;
            let mut result = sessions::read_scoped_session_transcript(&expected, view, &root)?;
            if let Some(transcript) = result.as_mut() {
                sessions::apply_session_title_pin(&mut transcript.session, &snapshot, Some(&root))?;
                sessions::apply_session_primary_provider_pin(
                    &mut transcript.session,
                    &snapshot.primary_provider_pins,
                );
            }
            check_dialogue_workspace_visible(&settings_snapshot(&app, &settings)?, &expected.cwd)?;
            Ok(result)
        },
    )
    .await
}

#[tauri::command]
async fn read_session_answers(path: String, app: AppHandle) -> Result<SessionTranscript, AppError> {
    run_blocking(
        "чтения завершённых ответов",
        "session_answers_read_failed",
        "Не удалось прочитать завершённые ответы",
        move || {
            let settings = app.state::<SettingsState>();
            let snapshot = settings_snapshot(&app, &settings)?;
            let root = settings::session_root(&app, &snapshot)?;
            let mut transcript = sessions::read_session_answers(&path, &root)?;
            sessions::apply_session_title_pin(&mut transcript.session, &snapshot, Some(&root))?;
            sessions::apply_session_primary_provider_pin(
                &mut transcript.session,
                &snapshot.primary_provider_pins,
            );
            Ok(transcript)
        },
    )
    .await
}

#[tauri::command]
async fn read_saved_answer_preview(
    path: String,
    expected_id: String,
    expected_project_key: String,
    expected_created_at: String,
    recent_answers: Option<bool>,
    expected_cwd: Option<String>,
    app: AppHandle,
) -> Result<SavedAnswerPreviewResponse, AppError> {
    run_blocking(
        "сравнения сохранённых ответов",
        "session_answers_read_failed",
        "Не удалось прочитать сохранённый ответ",
        move || {
            let settings = app.state::<SettingsState>();
            let snapshot = settings_snapshot(&app, &settings)?;
            let root = settings::session_root(&app, &snapshot)?;
            if recent_answers.unwrap_or(false) {
                sessions::read_saved_answer_previews(
                    &path,
                    &root,
                    &expected_id,
                    &expected_project_key,
                    &expected_created_at,
                    expected_cwd
                        .as_deref()
                        .ok_or_else(|| "Не удалось подтвердить выбранную сессию".to_owned())?,
                )
                .map(SavedAnswerPreviewResponse::Recent)
            } else {
                sessions::read_saved_answer_preview(
                    &path,
                    &root,
                    &expected_id,
                    &expected_project_key,
                    &expected_created_at,
                )
                .map(SavedAnswerPreviewResponse::Latest)
            }
        },
    )
    .await
}

#[tauri::command]
async fn load_omp_config(app: AppHandle) -> Result<OmpConfigSnapshot, AppError> {
    run_blocking(
        "загрузки настроек OMP",
        "omp_config_load_failed",
        "Не удалось загрузить настройки OMP",
        move || {
            let settings = app.state::<SettingsState>();
            let snapshot = settings_snapshot(&app, &settings)?;
            omp_bridge::load_config_snapshot(&app, &snapshot)
        },
    )
    .await
}

#[tauri::command]
async fn refresh_omp_config(app: AppHandle) -> Result<OmpConfigSnapshot, AppError> {
    run_blocking(
        "принудительного обновления статуса OMP",
        "omp_config_refresh_failed",
        "Не удалось обновить статус OMP",
        move || {
            let settings = app.state::<SettingsState>();
            let snapshot = settings_snapshot(&app, &settings)?;
            omp_bridge::refresh_config_snapshot(&app, &snapshot)
        },
    )
    .await
}

#[tauri::command]
async fn check_omp_update(app: AppHandle) -> Result<OmpUpdateInfo, AppError> {
    run_blocking(
        "проверки обновлений OMP",
        "omp_update_check_failed",
        "Не удалось проверить обновление OMP",
        move || {
            let settings = app.state::<SettingsState>();
            let snapshot = settings_snapshot(&app, &settings)?;
            omp_bridge::check_update(&app, &snapshot)
        },
    )
    .await
}

#[cfg(target_os = "linux")]
fn configure_linux_ca_bundle() {
    if std::env::var_os("SSL_CERT_FILE")
        .filter(|value| !value.is_empty())
        .is_some()
    {
        return;
    }

    // rustls-native-certs does not discover ALT's /etc/pki bundle. Set the
    // standard override before the updater creates its first HTTP client.
    for candidate in [
        "/etc/ssl/certs/ca-certificates.crt",
        "/etc/pki/tls/certs/ca-bundle.crt",
        "/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem",
        "/etc/ssl/cert.pem",
    ] {
        if std::path::Path::new(candidate).is_file() {
            std::env::set_var("SSL_CERT_FILE", candidate);
            break;
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn configure_linux_ca_bundle() {}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    configure_linux_ca_bundle();
    let context = tauri::generate_context!();
    #[cfg(feature = "updater-e2e")]
    if let Err(error) = updater_e2e::prepare_production_launch(context.config()) {
        eprintln!("Production updater probe launch refused: {error}");
        std::process::exit(2);
    }
    #[cfg(all(windows, feature = "updater-e2e"))]
    if let Err(error) = updater_e2e::prepare_windows_channels_launch(&context.config().identifier) {
        eprintln!("Updater E2E launch context failed: {error}");
        std::process::exit(2);
    }
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(handle_second_instance));
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            match diagnostics::init(app.handle()) {
                Ok(log_guard) => {
                    app.manage(log_guard);
                }
                Err(error) => eprintln!("OMP Desktop logging unavailable: {error}"),
            }
            app.manage(SettingsState::new_uninitialized());
            app.manage(desktop_updater::DesktopUpdaterState::default());
            app.manage(omp_bridge::ModelCatalogState::default());
            app.manage(model_context::ContextPlans::default());
            app.manage(StartupWorkspace(Mutex::new(StartupWorkspaceIntent::new(
                startup_workspace(&std::env::args().collect::<Vec<_>>()),
            ))));
            app.manage(TerminalState::default());
            #[cfg(feature = "updater-e2e")]
            updater_e2e::start(app.handle().clone());
            Ok(())
        })
        .on_window_event(window_close::handle_window_event)
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            recheck_omp_runtime,
            resolve_startup_workspace,
            open_settings_folder,
            add_workspace,
            rename_workspace,
            set_workspace_group,
            remove_workspace,
            set_workspace_favorite,
            reconnect_workspace,
            save_workspace_selection,
            save_settings_bundle,
            copy_workspace_launch_preset,
            set_session_title_pin,
            delete_session,
            import_sessions,
            list_codex_sessions,
            read_session_transcript,
            dialogue_export::save_loaded_dialogue,
            dialogue_export::save_terminal_scroll_trace,
            read_recorded_file_changes,
            read_recorded_file_edits,
            list_saved_delegated_agents,
            read_saved_delegated_dialogue,
            read_saved_side_questions,
            read_scoped_session_transcript,
            read_session_answers,
            read_project_instructions,
            read_project_launch_declaration,
            read_transcript_page,
            search_project_dialogue,
            read_saved_answer_preview,
            content_links::open_content_link,
            session_pins::pick_native_session_pins,
            project_prompts::list_project_prompts,
            project_worktrees::list_project_worktrees,
            project_worktrees::read_project_git_checkout,
            project_worktrees::confirm_project_worktree_path,
            project_worktrees::add_project_worktree,
            project_worktrees::read_project_worktree_registration,
            project_prompts::read_project_prompt,
            load_omp_config,
            extensions::extension_request,
            refresh_omp_config,
            model_context::preview_model_context,
            model_context::apply_model_context,
            check_omp_update,
            sample_resource_health,
            sample_terminal_working_set,
            desktop_updater::desktop_update_status,
            desktop_updater::desktop_update_check,
            desktop_updater::desktop_update_install,
            desktop_updater::desktop_update_reconcile_settings,
            terminal::start_terminal,
            terminal::capture_saved_work_tab_stamps,
            terminal::switch_terminal,
            terminal::get_session_effort_state,
            terminal::set_session_effort,
            terminal::set_session_model,
            terminal::send_switch_input_recovery,
            terminal::discard_switch_input_recovery,
            terminal::set_terminal_primary_provider_pin,
            terminal::attach_terminal,
            terminal::save_terminal_capture,
            terminal::detach_terminal,
            terminal::write_terminal,
            terminal::write_terminal_binary,
            terminal::resize_terminal,
            start_with_defaults,
            terminal::close_terminal,
            terminal::close_saved_terminal,
        ])
        .build(context)
        .expect("error while building OMP Desktop");

    app.run(|app_handle, event| {
        if matches!(event, tauri::RunEvent::ExitRequested { .. }) {
            app_handle.state::<TerminalState>().shutdown_all();
        }
    });
}
