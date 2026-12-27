// PROOF ONLY: append to the exact unchanged candidate mcp.rs in an isolated source.
// The current base still has a numeric gate. This test fixture exercises its actual
// Rust lock implementation, NOT a claim about the child stock version. A product
// migration will replace the fixture version with an explicit synthetic proof token.
#[cfg(test)]
#[test]
#[ignore = "isolated installed-stock runtime-contract witness"]
fn native_636_runtime_contract_probe() {
    fn var(k: &str) -> String {
        std::env::var(k).unwrap()
    }
    let root = PathBuf::from(var("W636_ROOT"));
    let nonce = var("W636_NONCE");
    assert!(root.file_name().unwrap().to_string_lossy().starts_with("omp-contract-"));
    assert!(nonce.len() == 32 && nonce.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_eq!(fs::read_to_string(root.join("marker")).unwrap(), nonce);
    let seq: u64 = var("W636_SEQUENCE").parse().unwrap();
    let raw_agent = root.join("agent");
    let raw_project = root.join("project");
    let ctx = Context {
        agent: fs::canonicalize(&raw_agent).unwrap(),
        agent_raw: raw_agent,
        runtime_version: "19.8.15".into(), // PRE-MIGRATION TEST ADAPTER ONLY
        project: Some(fs::canonicalize(&raw_project).unwrap()),
        project_raw: Some(raw_project),
        data: root.join("data"),
        executable: String::new(),
        env: Default::default(),
    };
    let publish = |stem: &str, body: Value| {
        let path = root.join(format!("{stem}-{seq}.json"));
        let temp = root.join(format!(".{stem}-{seq}-{}.tmp", std::process::id()));
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .unwrap();
        use std::io::Write;
        file.write_all(body.to_string().as_bytes()).unwrap();
        file.sync_all().unwrap();
        drop(file);
        fs::hard_link(&temp, &path).unwrap();
        fs::remove_file(temp).unwrap();
    };
    let mode = var("W636_MODE");
    if mode == "try-project" {
        assert_eq!(config_lock(&ctx, "project").err().as_deref(), Some("busy"));
    } else if let Some(scope) = mode.strip_prefix("hold-") {
        assert!(matches!(scope, "user" | "project"));
        let lease = config_lock(&ctx, scope).unwrap();
        publish(
            "desktop-held",
            json!({"nonce":nonce,"sequence":seq,"pid":std::process::id(),"held":true}),
        );
        let marker = root.join(format!("desktop-release-{seq}.json"));
        let end = std::time::Instant::now() + std::time::Duration::from_secs(16);
        loop {
            if let Ok(bytes) = fs::read(&marker) {
                let v: Value = serde_json::from_slice(&bytes).unwrap();
                assert_eq!(v, json!({"nonce":nonce,"sequence":seq}));
                break;
            }
            assert!(std::time::Instant::now() < end, "isolated release handshake missing");
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
        drop(lease);
    } else if mode == "commit-project" {
        let row = list(&ctx, "project")
            .unwrap()
            .into_iter()
            .find(|row| row.name == "omp-desktop-cap-probe-order")
            .unwrap();
        assert!(row.enabled);
        let r = Request {
            op: "disable".into(),
            scope: "project".into(),
            name: row.name.clone(),
            revision: row.revision.clone(),
            ..Default::default()
        };
        assert!(!act(&ctx, &r, Some(&row)).unwrap().enabled);
    } else {
        panic!("unexpected isolated proof mode");
    }
    publish(
        "desktop-result",
        json!({"nonce":nonce,"sequence":seq,"pid":std::process::id(),"pass":true}),
    );
}
