use super::*;
use std::time::Instant;

struct Fixture(PathBuf);

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn fixture(count: usize) -> (Fixture, Vec<SessionSummary>) {
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let root = env::temp_dir().join(format!("omp-empty-pins-{}-{nonce}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let guard = Fixture(root.clone());
    let mut sessions = Vec::new();
    for index in 0..count {
        let path = root.join(".").join(format!("session-{index}.jsonl"));
        let header = serde_json::json!({"type":"session", "id":index.to_string(), "cwd":root});
        fs::write(&path, format!("{header}\n")).unwrap();
        sessions.push(
            parse_session_with_names(&path, &HashMap::new())
                .unwrap()
                .unwrap(),
        );
    }
    (guard, sessions)
}

fn apply_pins(session: &mut SessionSummary, settings: &AppSettings) {
    apply_session_title_pin(session, settings, None).unwrap();
    apply_session_primary_provider_pin(session, &settings.primary_provider_pins);
}

// Baseline helpers at main dba7f41, retained only for differential measurement.
fn baseline_pins(session: &mut SessionSummary, settings: &AppSettings) {
    session.pinned_title = settings
        .session_title_pins
        .get(&path_key(&session.file_path))
        .or_else(|| {
            settings
                .session_title_pins
                .get(&lexical_path_key(&session.file_path))
        })
        .cloned();
    if let Some(title) = session.pinned_title.as_ref() {
        session.title.clone_from(title);
    }
    session.primary_provider_pinned = settings
        .primary_provider_pins
        .contains(&path_key(&session.file_path))
        || settings
            .primary_provider_pins
            .contains(&lexical_path_key(&session.file_path));
}

#[test]
fn empty_pins_clear_stale_flags_without_changing_other_fields() {
    let (_guard, mut sessions) = fixture(1);
    let mut session = sessions.pop().unwrap();
    session.title = "Previously displayed title".to_owned();
    let expected = serde_json::to_value(&session).unwrap();
    for remove in [false, true] {
        if remove {
            fs::remove_file(&session.file_path).unwrap();
        }
        session.pinned_title = Some("stale".to_owned());
        session.primary_provider_pinned = true;
        apply_pins(&mut session, &AppSettings::default());
        assert_eq!(serde_json::to_value(&session).unwrap(), expected);
    }
}

#[test]
fn empty_collection_does_not_skip_the_other_pin_lookup() {
    let (_guard, sessions) = fixture(1);
    let source = &sessions[0];
    let canonical = path_key(&source.file_path);
    let lexical = lexical_path_key(&source.file_path);
    assert_ne!(canonical, lexical);
    for title_pinned in [false, true] {
        let mut settings = AppSettings::default();
        if title_pinned {
            settings
                .session_title_pins
                .insert(canonical.clone(), "Pinned".to_owned());
        } else {
            settings.primary_provider_pins.insert(canonical.clone());
        }
        let mut current = source.clone();
        current.pinned_title = Some("stale".to_owned());
        current.primary_provider_pinned = true;
        let mut baseline = current.clone();
        baseline_pins(&mut baseline, &settings);
        apply_pins(&mut current, &settings);
        assert_eq!(
            current.pinned_title.as_deref(),
            title_pinned.then_some("Pinned")
        );
        assert_eq!(current.primary_provider_pinned, !title_pinned);
        assert_eq!(
            serde_json::to_value(current).unwrap(),
            serde_json::to_value(baseline).unwrap()
        );
    }
}

#[test]
fn nonempty_pins_still_resolve_again_after_file_removal() {
    let (_guard, mut sessions) = fixture(1);
    let mut session = sessions.pop().unwrap();
    let canonical = path_key(&session.file_path);
    let lexical = lexical_path_key(&session.file_path);
    assert_ne!(canonical, lexical);
    let titles = BTreeMap::from([(canonical.clone(), "Pinned".to_owned())]);
    let providers = BTreeSet::from([canonical]);
    apply_session_title_pin(
        &mut session,
        &AppSettings {
            session_title_pins: titles,
            ..Default::default()
        },
        None,
    )
    .unwrap();
    fs::remove_file(&session.file_path).unwrap();
    apply_session_primary_provider_pin(&mut session, &providers);
    assert_eq!(session.pinned_title.as_deref(), Some("Pinned"));
    assert!(!session.primary_provider_pinned);
    let providers = BTreeSet::from([lexical]);
    apply_session_primary_provider_pin(&mut session, &providers);
    assert!(session.primary_provider_pinned);
}

fn timed(
    source: &[SessionSummary],
    settings: &AppSettings,
    apply: fn(&mut SessionSummary, &AppSettings),
) -> (u128, Vec<SessionSummary>) {
    let mut result = source.to_vec();
    let started = Instant::now();
    for session in &mut result {
        apply(session, settings);
    }
    (started.elapsed().as_nanos(), result)
}

#[test]
#[ignore = "synthetic release measurement of empty pin collections"]
fn empty_pin_benchmark() {
    for count in [100, 1_000, 10_000] {
        let (_guard, source) = fixture(count);
        let before: Vec<_> = source
            .iter()
            .map(|s| fs::read(&s.file_path).unwrap())
            .collect();
        let settings = AppSettings::default();
        for repetition in 0..6 {
            let ((baseline_ns, baseline), (current_ns, current)) = if repetition % 2 == 0 {
                (
                    timed(&source, &settings, baseline_pins),
                    timed(&source, &settings, apply_pins),
                )
            } else {
                let current = timed(&source, &settings, apply_pins);
                let baseline = timed(&source, &settings, baseline_pins);
                (baseline, current)
            };
            assert_eq!(
                serde_json::to_value(&current).unwrap(),
                serde_json::to_value(&baseline).unwrap()
            );
            for (session, bytes) in source.iter().zip(&before) {
                assert_eq!(&fs::read(&session.file_path).unwrap(), bytes);
            }
            eprintln!(
                "EMPTY_PINS_BENCH {}",
                serde_json::json!({
                    "os":env::consts::OS, "sessions":count, "repetition":repetition,
                    "baseline_first":repetition % 2 == 0, "baseline_ns":baseline_ns,
                    "current_ns":current_ns, "debug_assertions":cfg!(debug_assertions)
                })
            );
        }
    }
}

#[test]
fn bootstrap_resolves_title_and_provider_separately_after_delete() {
    let (_guard, mut sessions) = fixture(1);
    let canonical = path_key(&sessions[0].file_path);
    let lexical = lexical_path_key(&sessions[0].file_path);
    assert_ne!(canonical, lexical);
    let mut settings = AppSettings::default();
    settings
        .session_title_pins
        .insert(canonical.clone(), "Pinned".into());
    settings.primary_provider_pins.insert(canonical);
    let mut key = bootstrap_pin_key();
    let mut calls = 0;
    apply_bootstrap_pins(&mut sessions, &settings, Path::new(""), |path| {
        calls += 1;
        let result = key(path);
        if calls == 1 {
            fs::remove_file(path).unwrap();
        }
        result
    });
    assert_eq!(calls, 2);
    assert_eq!(sessions[0].pinned_title.as_deref(), Some("Pinned"));
    assert!(!sessions[0].primary_provider_pinned);
    settings.primary_provider_pins.insert(lexical);
    apply_bootstrap_pins(&mut sessions, &settings, Path::new(""), bootstrap_pin_key());
    assert!(sessions[0].primary_provider_pinned);
    assert_eq!(sessions[0].pinned_title, None);
}

#[cfg(all(target_os = "linux", target_env = "gnu"))]
mod linux_bootstrap {
    use super::*;
    use std::{cell::Cell, os::unix::fs::symlink};

    #[test]
    fn only_explicit_unfiltered_threads_can_try_openat2() {
        assert!(seccomp_disabled(
            "Name:\tworker\nSeccomp:\t0\nSeccomp_filters:\t0\n"
        ));
        for status in [
            "",
            "Seccomp_filters:\t0",
            "Seccomp:\t1",
            "Seccomp:\t2",
            "Seccomp:\t0\nSeccomp:\t2",
            "Seccomp:\t?",
        ] {
            assert!(!seccomp_disabled(status));
        }
    }

    #[test]
    fn no_status_read_or_probe_for_empty_pins_or_nonordinary_paths() {
        let (_guard, mut sessions) = fixture(1);
        sessions[0].file_path = path_key(&sessions[0].file_path);
        sessions[0].pinned_title = Some("stale".into());
        sessions[0].primary_provider_pinned = true;
        let mut key = linux_pin_key(
            || panic!("unexpected status read"),
            |_| panic!("unexpected probe"),
        );
        apply_bootstrap_pins(
            &mut sessions,
            &AppSettings::default(),
            Path::new(""),
            &mut key,
        );
        assert!(sessions[0].pinned_title.is_none());
        assert!(!sessions[0].primary_provider_pinned);
        for path in [
            "",
            "/",
            "a/b",
            "/a/",
            "//a",
            "/a//b",
            "/a/.",
            "/a/../b",
            "/./b",
            "/a/..",
            "/a\0b",
            "/a\\b",
            "/a\u{fffd}b",
        ] {
            assert_eq!(key(path), path_key(path));
        }
    }

    #[test]
    fn ordinary_paths_get_a_fresh_probe_for_each_nonempty_collection() {
        let (_guard, mut sessions) = fixture(1);
        let path = path_key(&sessions[0].file_path);
        sessions[0].file_path = path.clone();
        let mut settings = AppSettings::default();
        settings.primary_provider_pins.insert(path.clone());
        settings
            .session_title_pins
            .insert(path.clone(), "Pinned".into());
        let checks = Cell::new(0);
        let probes = Cell::new(0);
        let mut key = linux_pin_key(
            || {
                checks.set(checks.get() + 1);
                true
            },
            |p| {
                assert_eq!(p, path);
                probes.set(probes.get() + 1);
                true
            },
        );
        apply_bootstrap_pins(&mut sessions, &settings, Path::new(""), &mut key);
        assert_eq!((checks.get(), probes.get()), (1, 2));
        assert_eq!(sessions[0].title, "Pinned");
        assert!(sessions[0].primary_provider_pinned);
        settings.session_title_pins.clear();
        apply_bootstrap_pins(&mut sessions, &settings, Path::new(""), &mut key);
        assert_eq!((checks.get(), probes.get()), (1, 3));
        assert_eq!(sessions[0].pinned_title, None);
        assert!(sessions[0].primary_provider_pinned);
    }

    #[test]
    fn replaced_parent_canonical_title_and_lexical_provider_still_win() {
        let (guard, mut sessions) = fixture(1);
        let old = PathBuf::from(path_key(&sessions[0].file_path));
        let root = guard.0.canonicalize().unwrap();
        let parent = root.join("active");
        let target = root.join("target");
        fs::create_dir(&parent).unwrap();
        fs::create_dir(&target).unwrap();
        let file = parent.join("session.jsonl");
        let other = target.join("session.jsonl");
        fs::rename(old, &file).unwrap();
        fs::copy(&file, &other).unwrap();
        let lexical = file.to_str().unwrap().to_owned();
        let canonical = path_key(other.to_str().unwrap());
        sessions[0].file_path = lexical.clone();
        let mut settings = AppSettings::default();
        settings
            .session_title_pins
            .insert(lexical.clone(), "Original".into());
        settings
            .session_title_pins
            .insert(canonical.clone(), "Target".into());
        settings.primary_provider_pins.insert(canonical.clone());
        let mut key = bootstrap_pin_key();
        let mut first = true;
        apply_bootstrap_pins(&mut sessions, &settings, Path::new(""), |path| {
            let result = key(path);
            if first {
                first = false;
                fs::rename(&parent, root.join("previous")).unwrap();
                symlink(&target, &parent).unwrap();
            }
            result
        });
        assert_eq!(sessions[0].title, "Original");
        assert!(sessions[0].primary_provider_pinned);

        settings.primary_provider_pins = BTreeSet::from([lexical.clone()]);
        apply_bootstrap_pins(&mut sessions, &settings, Path::new(""), bootstrap_pin_key());
        assert_eq!(sessions[0].title, "Target");
        assert!(sessions[0].primary_provider_pinned);

        // A disabled or unsupported syscall still has to resolve the symlink each time.
        for allowed in [false, true] {
            let attempts = Cell::new(0);
            let mut fallback = linux_pin_key(
                || allowed,
                |_| {
                    attempts.set(attempts.get() + 1);
                    false
                },
            );
            assert_eq!(fallback(&lexical), canonical);
            assert_eq!(fallback(&lexical), canonical);
            assert_eq!(attempts.get(), usize::from(allowed));
        }
        fs::rename(target, root.join("unreachable")).unwrap();
        apply_bootstrap_pins(&mut sessions, &settings, Path::new(""), bootstrap_pin_key());
        assert_eq!(sessions[0].title, "Original");
        assert!(sessions[0].primary_provider_pinned);
    }
}
