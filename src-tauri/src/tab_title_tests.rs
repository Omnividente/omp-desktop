use super::*;

struct Histories(PathBuf);

impl Histories {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = env::temp_dir().join(format!("omp-tab-titles-{}-{nonce}", std::process::id()));
        fs::create_dir(&root).unwrap();
        Self(normalize_windows_verbatim_path(
            root.canonicalize().unwrap(),
        ))
    }

    fn history(&self, name: &str, timestamp: &str) -> SessionSummary {
        let path = self.0.join(name);
        let cwd = self.0.to_str().unwrap();
        let header =
            serde_json::json!({"type":"session","id":"same","cwd":cwd,"timestamp":timestamp});
        fs::write(&path, format!("{header}\n")).unwrap();
        SessionSummary {
            file_path: path.to_str().unwrap().into(),
            id: "same".into(),
            cwd: cwd.into(),
            created_at: timestamp.into(),
            title: "Dynamic".into(),
            project_key: path_key(cwd),
            file_size_bytes: None,
            pinned_title: None,
            parent_session_path: None,
            updated_at: 1,
            model: None,
            thinking_level: None,
            configured_thinking_level: None,
            thinking_reset: false,
            runtime_snapshot_end: None,
            selection_truncated: false,
            historical_retry_effort: false,
            source: "omp".into(),
            primary_provider_pinned: false,
            saved_schedule: None,
            has_messages: false,
        }
    }

    fn set(
        &self,
        settings: &mut AppSettings,
        row: &SessionSummary,
        title: Option<&str>,
        tab: bool,
    ) {
        let identity = identity(row);
        let path = Path::new(&row.file_path);
        stage_title_pin(
            settings,
            &row.file_path,
            path,
            &self.0,
            tab.then_some(&identity),
            title.map(str::to_owned),
        )
        .unwrap();
        if tab {
            verify_tab_title_target(
                &row.file_path,
                path,
                &self.0,
                &identity,
                std::slice::from_ref(row),
            )
            .unwrap();
        }
    }

    fn projected(&self, settings: &AppSettings, row: &SessionSummary) -> Option<String> {
        let mut rows = vec![row.clone()];
        let warnings = apply_bootstrap_pins(&mut rows, settings, &self.0, path_key);
        let Some(row) = rows.pop() else {
            assert_eq!(warnings.len(), 1);
            return None;
        };
        assert!(warnings.is_empty());
        if let Some(title) = row.pinned_title.as_ref() {
            assert_eq!(title, &row.title);
        } else {
            assert_eq!(row.title, "Dynamic");
        }
        row.pinned_title
    }
}

impl Drop for Histories {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn identity(row: &SessionSummary) -> SessionTranscriptIdentity {
    SessionTranscriptIdentity {
        id: row.id.clone(),
        cwd: row.cwd.clone(),
        created_at: row.created_at.clone(),
    }
}

#[test]
fn same_stamp_replacement_before_or_after_settings_save_never_inherits_a_tab_title() {
    for before_save in [true, false] {
        let files = Histories::new();
        let a = files.history("history.jsonl", "time-A");
        let b = files.history("other.jsonl", "time-A");
        let mut settings: AppSettings =
            serde_json::from_str(r#"{"language":"zh","primaryProviderPins":["keep"]}"#).unwrap();
        assert!(serde_json::to_value(&settings)
            .unwrap()
            .get("sessionTabTitlePins")
            .is_none());
        let target = Path::new(&a.file_path);
        let old = fs::metadata(target).unwrap();
        files.set(&mut settings, &a, Some("A only"), true);
        let replace = || {
            // Different file at the same path; keep length and timestamp to exercise stale cached A.
            fs::rename(target, files.0.join("old")).unwrap();
            let c = files.history("history.jsonl", "time-C");
            fs::File::options()
                .write(true)
                .open(target)
                .unwrap()
                .set_modified(old.modified().unwrap())
                .unwrap();
            let new = fs::metadata(target).unwrap();
            assert_eq!(
                (old.len(), old.modified().unwrap()),
                (new.len(), new.modified().unwrap())
            );
            c
        };
        let mut c = before_save.then(&replace);
        let bytes = serde_json::to_vec(&settings).unwrap();
        let disk = files.0.join("settings.json");
        fs::write(&disk, bytes).unwrap();
        let settings: AppSettings = serde_json::from_slice(&fs::read(disk).unwrap()).unwrap();
        let c = c.take().unwrap_or_else(replace);
        assert_eq!(settings.language, "zh");
        assert!(settings.primary_provider_pins.contains("keep"));
        assert!(settings.session_title_pins.is_empty());
        let mut mixed = vec![a.clone(), b.clone(), c.clone()];
        let warnings = apply_bootstrap_pins(&mut mixed, &settings, &files.0, path_key);
        assert_eq!(warnings.len(), 1);
        assert!(!mixed.iter().any(|row| title_key(row) == title_key(&a)));
        assert!(mixed.iter().any(|row| title_key(row) == title_key(&c)));
        assert!(
            verify_tab_title_target(&a.file_path, target, &files.0, &identity(&a), &mixed).is_err()
        );
        for row in [&b, &c, &a] {
            assert_eq!(files.projected(&settings, row), None);
        }
        assert!(verify_tab_title_target(
            &a.file_path,
            target,
            &files.0,
            &identity(&a),
            std::slice::from_ref(&a)
        )
        .is_err());

        let a = files.history("history.jsonl", "time-A");
        fs::OpenOptions::new()
            .append(true)
            .open(target)
            .unwrap()
            .write_all(b"{\"type\":\"message\"}\n")
            .unwrap();
        assert_eq!(files.projected(&settings, &a).as_deref(), Some("A only"));
    }
}

#[test]
fn tab_unpin_masks_only_its_history_and_row_actions_supersede_only_the_visible_override() {
    let files = Histories::new();
    let a = files.history("same.jsonl", "A");
    let other = files.history("other.jsonl", "A");
    let mut settings = AppSettings::default();
    files.set(&mut settings, &a, Some("legacy"), false);
    files.set(&mut settings, &other, Some("other only"), true);
    files.set(&mut settings, &a, Some("scoped A"), true);
    files.set(&mut settings, &a, None, true);
    assert_eq!(files.projected(&settings, &a), None);
    let c = files.history("same.jsonl", "C");
    assert_eq!(files.projected(&settings, &c).as_deref(), Some("legacy"));
    files.set(&mut settings, &c, Some("scoped C"), true);
    let mut alias = c.clone();
    alias.file_path = files
        .0
        .join(".")
        .join("same.jsonl")
        .to_str()
        .unwrap()
        .into();
    assert_eq!(
        files.projected(&settings, &alias).as_deref(),
        Some("legacy")
    );
    let a = files.history("same.jsonl", "A");
    files.set(&mut settings, &a, Some("edited from row"), false);
    assert_eq!(
        files.projected(&settings, &a).as_deref(),
        Some("edited from row")
    );
    let c = files.history("same.jsonl", "C");
    assert_eq!(files.projected(&settings, &c).as_deref(), Some("scoped C"));
    files.set(&mut settings, &c, None, false);
    assert_eq!(files.projected(&settings, &c), None);
    assert!(settings.session_title_pins.is_empty());
    assert_eq!(
        files.projected(&settings, &other).as_deref(),
        Some("other only")
    );
    files.set(&mut settings, &c, Some("C"), true);
    assert!(settings.session_tab_title_pins.remove_path(&c.file_path));
    assert!(!settings.session_tab_title_pins.remove_path(&c.file_path));
    assert_eq!(files.projected(&settings, &c), None);
    assert_eq!(
        files.projected(&settings, &other).as_deref(),
        Some("other only")
    );
}

#[test]
fn handoff_from_scoped_pin_does_not_promote_it_to_either_path_wide_pin() {
    let files = Histories::new();
    let a = files.history("previous.jsonl", "A");
    let active = files.history("active.jsonl", "B");
    let mut settings = AppSettings::default();
    files.set(&mut settings, &a, Some("old previous legacy"), false);
    files.set(&mut settings, &active, Some("old active legacy"), false);
    let before = settings.session_title_pins.clone();
    files.set(&mut settings, &a, Some("scoped"), true);
    apply_handoff_title_pins(
        title_key(&a),
        title_key(&active),
        "scoped",
        &mut settings,
        "archive",
        &files.0,
    )
    .unwrap();
    assert_eq!(
        files.projected(&settings, &a).as_deref(),
        Some("scoped · archive")
    );
    assert_eq!(
        files.projected(&settings, &active).as_deref(),
        Some("scoped")
    );
    assert_eq!(before, settings.session_title_pins);
    let replacement = files.history("active.jsonl", "C");
    assert_eq!(
        files.projected(&settings, &replacement).as_deref(),
        Some("old active legacy")
    );
    let before = serde_json::to_value(&settings).unwrap();
    assert!(apply_handoff_title_pins(
        title_key(&a),
        title_key(&active),
        "scoped",
        &mut settings,
        "archive",
        &files.0
    )
    .is_err());
    assert_eq!(before, serde_json::to_value(&settings).unwrap());
}

#[test]
fn scoped_projection_refuses_alias_duplicate_missing_header_and_long_prelude() {
    let files = Histories::new();
    let a = files.history("history.jsonl", "A");
    let other = files.history("other.jsonl", "A");
    let expected = identity(&a);
    let path = Path::new(&a.file_path);
    let check = |rows: &[SessionSummary]| {
        verify_tab_title_target(&a.file_path, path, &files.0, &expected, rows).is_ok()
    };
    assert!(check(&[other, a.clone()]));
    assert!(!check(&[a.clone(), a.clone()]));
    assert!(!check(&[]));
    let mut settings = AppSettings::default();
    files.set(&mut settings, &a, Some("A"), true);
    let bytes = fs::read(path).unwrap();
    let mut slot = serde_json::json!({"type":"title","v":1,"updatedAt":"","title":"","pad":""});
    slot["pad"] = serde_json::json!(" ".repeat(255 - slot.to_string().len()));
    fs::write(path, [format!("{slot}\n").as_bytes(), &bytes].concat()).unwrap();
    assert_eq!(files.projected(&settings, &a).as_deref(), Some("A"));
    fs::write(path, [&vec![b' '; 16_384][..], &bytes].concat()).unwrap();
    assert_eq!(files.projected(&settings, &a), None);
    fs::remove_file(path).unwrap();
    assert_eq!(files.projected(&settings, &a), None);
}

#[cfg(unix)]
#[test]
fn configured_root_alias_handoff_uses_catalog_keys_not_path_wide_names() {
    let files = Histories::new();
    let real_a = files.history("previous.jsonl", "A");
    let real_b = files.history("active.jsonl", "B");
    let alias = files.0.join("configured");
    std::os::unix::fs::symlink(&files.0, &alias).unwrap();
    let mut a = real_a.clone();
    a.file_path = alias.join("previous.jsonl").to_str().unwrap().into();
    let mut b = real_b.clone();
    b.file_path = alias.join("active.jsonl").to_str().unwrap().into();
    let alias_proof = discovered_title_alias(&real_a, &real_a.file_path, &alias).unwrap();
    assert_eq!(alias_proof.0, a.file_path);
    assert_eq!(alias_proof.1.created_at, a.created_at);
    assert!(discovered_title_alias(&real_a, &real_b.file_path, &alias).is_none());
    assert!(discovered_title_alias(&real_a, &real_a.file_path, &files.0).is_none());
    let mut stale = real_a.clone();
    stale.created_at.push('!');
    assert!(discovered_title_alias(&stale, &real_a.file_path, &alias).is_none());
    let expected = identity(&a);
    let mut settings = AppSettings::default();
    stage_title_pin(
        &mut settings,
        &a.file_path,
        Path::new(&real_a.file_path),
        &alias,
        Some(&expected),
        Some("Pinned from tab".into()),
    )
    .unwrap();
    verify_tab_title_target(
        &a.file_path,
        Path::new(&real_a.file_path),
        &alias,
        &expected,
        std::slice::from_ref(&a),
    )
    .unwrap();
    let mut previous = real_a.clone();
    let key_a = apply_runtime_title_pin(&mut previous, &settings, &alias).unwrap();
    let key_b = runtime_title_catalog_path(&real_b, &settings, &alias);
    assert_eq!(
        (key_a.as_str(), key_b.as_str()),
        (a.file_path.as_str(), b.file_path.as_str())
    );
    assert_eq!(previous.file_path, real_a.file_path);
    assert_eq!(previous.title, "Pinned from tab");
    apply_handoff_title_pins(
        (&key_a, &a.id, &a.cwd, &a.created_at),
        (&key_b, &b.id, &b.cwd, &b.created_at),
        &previous.title,
        &mut settings,
        "archive",
        &alias,
    )
    .unwrap();
    let mut catalog = vec![a, b];
    assert!(apply_bootstrap_pins(&mut catalog, &settings, &alias, path_key).is_empty());
    assert_eq!(catalog[0].title, "Pinned from tab · archive");
    assert_eq!(catalog[1].title, "Pinned from tab");
    assert!(settings.session_title_pins.is_empty());
    let mut alias_inner = real_b.clone();
    let alternate = files.0.join("different.jsonl");
    std::os::unix::fs::symlink(&real_b.file_path, &alternate).unwrap();
    alias_inner.file_path = alternate.to_str().unwrap().into();
    apply_runtime_title_pin(&mut alias_inner, &settings, &alias).unwrap();
    assert_eq!(alias_inner.pinned_title, None);
}

#[cfg(unix)]
#[test]
fn raw_catalog_row_edit_supersedes_verified_configured_root_title_only() {
    let files = Histories::new();
    let raw = files.history("active.jsonl", "A");
    let other = files.history("other.jsonl", "A");
    let alias = files.0.join("configured");
    std::os::unix::fs::symlink(&files.0, &alias).unwrap();
    let mut row = raw.clone();
    row.file_path = alias.join("active.jsonl").to_str().unwrap().into();
    let validated = Path::new(&raw.file_path);
    let same_identity = identity(&row);
    let mut settings = AppSettings::default();

    let mutate = |settings: &mut AppSettings,
                  path: &str,
                  title: Option<&str>,
                  expected: Option<&SessionTranscriptIdentity>| {
        stage_title_pin(
            settings,
            path,
            validated,
            &alias,
            expected,
            title.map(str::to_owned),
        )
    };
    let assert_catalog = |settings: &AppSettings, expected: Option<&str>| {
        let mut catalog = vec![row.clone()];
        assert!(apply_bootstrap_pins(&mut catalog, settings, &alias, path_key).is_empty());
        assert_eq!(catalog[0].pinned_title.as_deref(), expected);
        let mut live = raw.clone();
        apply_runtime_title_pin(&mut live, settings, &alias).unwrap();
        assert_eq!(live.pinned_title.as_deref(), expected);
        assert_eq!(live.file_path, raw.file_path);
    };
    // Two different histories share the configured spelling at different times,
    // and a second file shares the same id/cwd/createdAt. Keep both controls.
    let other_key = (
        other.file_path.as_str(),
        other.id.as_str(),
        other.cwd.as_str(),
        other.created_at.as_str(),
    );
    let old_key = (
        row.file_path.as_str(),
        row.id.as_str(),
        row.cwd.as_str(),
        "older",
    );
    settings
        .session_tab_title_pins
        .set(other_key, Some("Other".into()), false)
        .unwrap();
    settings
        .session_tab_title_pins
        .set(old_key, Some("Older".into()), false)
        .unwrap();

    mutate(&mut settings, &raw.file_path, Some("Legacy"), None).unwrap();
    mutate(
        &mut settings,
        &row.file_path,
        Some("Scoped A"),
        Some(&same_identity),
    )
    .unwrap();
    assert_catalog(&settings, Some("Scoped A"));
    mutate(&mut settings, &raw.file_path, Some("Row rename"), None).unwrap();
    assert_catalog(&settings, Some("Row rename"));
    assert!(settings
        .session_tab_title_pins
        .get(title_key(&row))
        .is_none());

    mutate(
        &mut settings,
        &row.file_path,
        Some("Scoped again"),
        Some(&same_identity),
    )
    .unwrap();
    mutate(&mut settings, &raw.file_path, None, None).unwrap();
    assert_catalog(&settings, None);
    assert!(settings
        .session_tab_title_pins
        .get(title_key(&row))
        .is_none());
    assert!(settings.session_title_pins.is_empty());

    mutate(&mut settings, &raw.file_path, Some("Legacy again"), None).unwrap();
    mutate(&mut settings, &row.file_path, None, Some(&same_identity)).unwrap();
    assert_catalog(&settings, None);
    mutate(&mut settings, &raw.file_path, Some("Unmask by row"), None).unwrap();
    assert_catalog(&settings, Some("Unmask by row"));

    mutate(
        &mut settings,
        &row.file_path,
        Some("Still scoped"),
        Some(&same_identity),
    )
    .unwrap();
    let alternate = files.0.join("outside-spelling.jsonl");
    std::os::unix::fs::symlink(&raw.file_path, &alternate).unwrap();
    // Legacy operation is path-wide as before, but an arbitrary spelling may
    // not opportunistically clear the scoped record.
    mutate(&mut settings, alternate.to_str().unwrap(), None, None).unwrap();
    assert_catalog(&settings, Some("Still scoped"));

    let before = serde_json::to_value(&settings).unwrap();
    fs::write(validated, b"malformed").unwrap();
    assert!(mutate(&mut settings, &raw.file_path, None, None).is_err());
    assert_eq!(before, serde_json::to_value(&settings).unwrap());
    assert_eq!(
        settings
            .session_tab_title_pins
            .get(other_key)
            .and_then(|title| title.as_deref()),
        Some("Other")
    );
    assert_eq!(
        settings
            .session_tab_title_pins
            .get(old_key)
            .and_then(|title| title.as_deref()),
        Some("Older")
    );
}

#[cfg(unix)]
#[test]
fn raw_delete_cleanup_reaches_the_configured_catalog_spelling_only() {
    let files = Histories::new();
    let raw = files.history("active.jsonl", "A");
    let other = files.history("other.jsonl", "A");
    let alias = files.0.join("configured");
    std::os::unix::fs::symlink(&files.0, &alias).unwrap();
    let literal = alias.join("active.jsonl").to_str().unwrap().to_owned();
    let alternate = files.0.join("arbitrary.jsonl");
    std::os::unix::fs::symlink(&raw.file_path, &alternate).unwrap();
    let mut previous = AppSettings::default();
    let deleted = (
        literal.as_str(),
        raw.id.as_str(),
        raw.cwd.as_str(),
        raw.created_at.as_str(),
    );
    let other_key = (
        other.file_path.as_str(),
        other.id.as_str(),
        other.cwd.as_str(),
        other.created_at.as_str(),
    );
    let alternate_key = (
        alternate.to_str().unwrap(),
        raw.id.as_str(),
        raw.cwd.as_str(),
        raw.created_at.as_str(),
    );
    for (key, title) in [
        (deleted, "Deleted"),
        (other_key, "Other"),
        (alternate_key, "Arbitrary"),
    ] {
        previous
            .session_tab_title_pins
            .set(key, Some(title.into()), false)
            .unwrap();
    }
    // Before the fix a raw caller left an alias-owned pin behind.
    let mut baseline = previous.clone();
    assert!(!baseline.session_tab_title_pins.remove_path(&raw.file_path));
    assert!(baseline.session_tab_title_pins.get(deleted).is_some());
    // The existing command stages cleanup in a private settings candidate and
    // saves it only after committing deletion (§ delete_session).
    let mut next = previous.clone();
    assert!(remove_deleted_title_overlays(
        &mut next,
        &raw.file_path,
        Path::new(&raw.file_path),
        &alias
    ));
    assert!(previous.session_tab_title_pins.get(deleted).is_some());
    assert!(next.session_tab_title_pins.get(deleted).is_none());
    assert!(next.session_tab_title_pins.get(other_key).is_some());
    assert!(next.session_tab_title_pins.get(alternate_key).is_some());
    assert!(!remove_deleted_title_overlays(
        &mut next,
        &raw.file_path,
        Path::new(&raw.file_path),
        &alias
    ));
}
