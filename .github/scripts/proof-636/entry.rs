// Compiled ONLY as a test-only tail after the byte-exact candidate mcp.rs.
#[cfg(test)]
#[test]
#[ignore = "requires stock OMP 19.8.14 lock on this OS, driven by driver.mjs"]
fn native_636_cross_process_contract() {
    fn var(k: &str) -> String { std::env::var(k).unwrap() }
    let root = PathBuf::from(var("W636_ROOT"));
    assert_eq!(fs::read_to_string(root.join("w636.marker")).unwrap(), var("W636_NONCE"));
    assert!(root.file_name().unwrap().to_string_lossy().starts_with("omp-lock636-"));
    let raw_agent = root.join("agent");
    let raw_project = root.join("project");
    let ctx = Context {
        agent: fs::canonicalize(&raw_agent).unwrap(),
        agent_raw: raw_agent,
        runtime_version: "19.8.14".into(),
        project: Some(fs::canonicalize(&raw_project).unwrap()),
        project_raw: Some(raw_project),
        data: root.join("data"),
        executable: String::new(),
        env: Default::default(),
    };
    let mode = var("W636_MODE");
    if matches!(mode.as_str(), "hold-project" | "hold-user") {
        let scope = mode.strip_prefix("hold-").unwrap();
        let lease = config_lock(&ctx, scope).unwrap();
        let mut child = Command::new(var("W636_BUN"))
            .arg("--no-install").arg(var("W636_DRIVER")).arg("probe").arg(scope)
            .current_dir(&root)
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        let limit = Instant::now() + Duration::from_secs(22);
        while child.try_wait().unwrap().is_none() {
            if Instant::now() >= limit {
                let _ = child.kill();
                let _ = child.wait();
                panic!("stock probe exceeded its deadline");
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let out = child.wait_with_output().unwrap();
        assert!(out.status.success(), "stock probe: {}", String::from_utf8_lossy(&out.stderr));
        let v: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(v["receipt"], json!("stock-probe-complete"));
        let stock_pid = v["pid"].as_u64().unwrap();
        assert!(stock_pid > 0 && stock_pid != u64::from(std::process::id()));
        assert_eq!(v["scope"], json!(scope));
        assert_eq!(v["natives"], json!("19.8.14"));
        assert_eq!(v["n"], json!(if cfg!(windows) {12} else {6}));
        drop(lease);
        println!("W636-PROBE {v}");
    } else {
        let item = list(&ctx, "project").unwrap().into_iter().find(|i| i.name == "demo").unwrap();
        let op = if mode == "shadow" { "remove" } else { "disable" };
        let request = Request { op:op.into(), name:item.name.clone(), scope:"project".into(),
            revision:item.revision.clone(), ..Default::default() };
        match mode.as_str() {
            "busy" => assert_eq!(act(&ctx,&request,Some(&item)).err().as_deref(),Some("busy")),
            "shadow" => {
                assert_eq!(item.issue,"shadowedRemoval");
                assert!(!item.actions.iter().any(|a| a == "remove"));
                assert_eq!(act(&ctx,&request,Some(&item)).err().as_deref(),Some("conflict"));
            },
            "ok" => { assert!(item.enabled); assert!(!act(&ctx,&request,Some(&item)).unwrap().enabled); },
            _ => panic!("unexpected witness mode"),
        }
    }
    println!("W636-RUST {} {mode} {}", var("W636_NONCE"), std::process::id());
}
