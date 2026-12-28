// Appended only to the exact product archive's extensions/mod.rs; never shipped.
// Non-test build exercises real Rust admission, stock probe, leases and MCP adapter.
pub(crate) fn dot_runtime_content_witness(root: &Path, stock: &Path) -> serde_json::Value {
    use runtime_contract::{Admission, ProbeKey};
    use serde_json::{json, Value};
    use std::{io::Write, net::TcpListener, sync::mpsc as channel, time::Instant};

    assert!(!cfg!(test), "non-test witness required");
    assert!(matches!(std::env::consts::ARCH, "x86_64"));
    let root_actual = root.canonicalize().expect("fixture root");
    let stock_actual = stock.canonicalize().expect("stock path");
    assert!(root.is_absolute() && stock.is_absolute() && !stock_actual.starts_with(&root_actual));
    let nonce = std::env::var("OMP_DOT_CONTENT_NONCE").expect("owned fixture nonce");
    assert!(nonce.len() == 32 && nonce.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_eq!(
        root.file_name().unwrap().to_str().unwrap(),
        format!("omp-content-{nonce}")
    );
    let env: HashMap<String, String> = std::env::vars().collect();
    let agent = root.join("agent");
    let project = root.join("project");
    let data = root.join("data");
    let natives = PathBuf::from(env.get("PI_NATIVES_DIR").unwrap());
    assert_eq!(
        natives.canonicalize().unwrap(),
        root.join("home/pi_natives_dir").canonicalize().unwrap()
    );
    assert_eq!(
        env.get("PI_CODING_AGENT_DIR").map(Path::new),
        Some(agent.as_path())
    );
    for name in ["HOME", "USERPROFILE"] {
        assert_eq!(Path::new(env.get(name).unwrap()), root.join("home"));
    }
    for path in [&agent, &project, &data, &natives, &root.join("neutral")] {
        assert!(path.canonicalize().unwrap().starts_with(&root_actual));
        assert!(fs::symlink_metadata(path).unwrap().is_dir());
    }
    for path in [
        "agent/mcp.json",
        "agent/.mcp.json",
        "project/.omp/mcp.json",
        "project/.omp/.mcp.json",
        "project/mcp.json",
        "project/.mcp.json",
    ] {
        let p = root.join(path);
        assert!(p.canonicalize().unwrap().starts_with(&root_actual));
        assert_eq!(read_limited(&p, 64).unwrap(), b"{\"mcpServers\":{}}");
    }
    assert!(fs::read_dir(&data).unwrap().next().is_none());
    let stock_text = stock.to_str().expect("stock unicode");
    let resolved = crate::omp_command::resolve_extension_omp_agent_directory(
        stock_text,
        &env,
        &root.join("neutral"),
    )
    .expect("stock config path");
    assert_eq!(
        resolved.canonicalize().unwrap(),
        agent.canonicalize().unwrap()
    );
    let mut ctx = Context {
        agent: resolved.canonicalize().unwrap(),
        agent_raw: resolved,
        runtime_pinned: true, // explicitly pinned below to the official asset, not a proof bypass
        project_dotenv_blocked: false,
        profile_dotenv_blocked: false,
        project: Some(project.canonicalize().unwrap()),
        project_raw: Some(project.clone()),
        data: data.clone(),
        executable: stock_text.to_owned(),
        env,
    };
    assert_eq!(
        runtime_contract::resolve_program(&ctx, stock_text).unwrap(),
        stock_actual
    );
    ctx.profile_dotenv_blocked = mcp::profile_dotenv_ambiguous(&ctx);
    ctx.project_dotenv_blocked = mcp::project_dotenv_ambiguous(&ctx);
    assert!(!ctx.profile_dotenv_blocked && !ctx.project_dotenv_blocked);
    let key = ProbeKey::resolve(&ctx).expect("exact runtime key");
    assert_eq!(key.execution_paths(), &[stock_actual]);
    assert_eq!(
        key.native_root().canonicalize().unwrap(),
        natives.canonicalize().unwrap()
    );

    fn ready(ctx: &Context, key: &ProbeKey) -> (u64, u128) {
        let start = Instant::now();
        let owned = ctx.clone();
        let (tx, rx) = channel::channel();
        let generation = runtime_contract::start(
            key.clone(),
            move |key| mcp::dot_runtime_content_verify(&owned, key),
            move |ticket| {
                let _ = tx.send(ticket);
            },
        )
        .expect("probe started");
        let ticket = rx
            .recv_timeout(Duration::from_secs(125))
            .expect("live probe settlement");
        assert_ne!(ticket, generation, "must have settled new ticket");
        assert_eq!(
            runtime_contract::current(ctx, "user", false),
            Admission::Available
        );
        mcp::ensure_write_contract(ctx, "user").expect("live strict user authority");
        (ticket, start.elapsed().as_millis())
    }
    fn files(root: &Path, depth: usize, out: &mut Vec<PathBuf>) {
        assert!(depth <= 8 && out.len() <= 128);
        for entry in fs::read_dir(root).expect("fixture enumerate") {
            let entry = entry.unwrap();
            let kind = entry.file_type().unwrap();
            assert!(!kind.is_symlink() && (kind.is_dir() || kind.is_file()));
            assert_eq!(validate_path(&entry.path(), kind.is_dir()), Ok(true));
            let canonical = entry.path().canonicalize().unwrap();
            assert!(canonical.starts_with(root.canonicalize().unwrap()));
            if kind.is_dir() {
                files(&entry.path(), depth + 1, out);
            } else {
                out.push(entry.path());
                assert!(out.len() <= 128);
            }
        }
    }
    fn inventory(roots: &[&Path]) -> std::collections::BTreeMap<PathBuf, String> {
        let mut paths = Vec::new();
        for r in roots {
            files(r, 0, &mut paths);
        }
        paths
            .into_iter()
            .map(|p| {
                let b = read_limited(&p, 16 * 1024 * 1024).expect("bounded fixture profile bytes");
                (p, digest(&b))
            })
            .collect()
    }
    fn native(natives: &Path) -> PathBuf {
        let mut all = Vec::new();
        files(natives, 0, &mut all);
        let mut leaves: Vec<_> = all
            .into_iter()
            .filter(|p| {
                p.file_name()
                    .and_then(OsStr::to_str)
                    .is_some_and(|n| n.starts_with("pi_natives.") && n.ends_with(".node"))
            })
            .collect();
        assert_eq!(leaves.len(), 1, "unique genuine cache leaf");
        let path = leaves.pop().unwrap();
        assert!(path
            .canonicalize()
            .unwrap()
            .starts_with(natives.canonicalize().unwrap()));
        owned_native_id(&fs::File::open(&path).unwrap()).expect("single-link owned fixture leaf");
        path
    }
    fn owned_native_id(file: &fs::File) -> std::io::Result<String> {
        let metadata = file.metadata()?;
        let reject = || std::io::Error::other("fixture native identity or link count");
        if !metadata.is_file() {
            return Err(reject());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if metadata.nlink() != 1 {
                return Err(reject());
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::{fs::MetadataExt, io::AsRawHandle};
            use windows_sys::Win32::Storage::FileSystem::{
                GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
            };
            let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
            if metadata.file_attributes() & 0x400 != 0
                || unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) }
                    == 0
                || unsafe { info.assume_init() }.nNumberOfLinks != 1
            {
                return Err(reject());
            }
        }
        crate::terminal::saved_work_file_stamp(file, &metadata).ok_or_else(reject)
    }
    struct Restore {
        path: PathBuf,
        original: Vec<u8>,
        identity: String,
        file: fs::File,
        restored: bool,
    }
    impl Restore {
        fn open(path: PathBuf) -> std::io::Result<Self> {
            if validate_path(&path, false) != Ok(true) {
                return Err(std::io::Error::other("fixture native path"));
            }
            let mut options = fs::OpenOptions::new();
            options.read(true).write(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.custom_flags(libc::O_NOFOLLOW);
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
                options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
            }
            let mut file = options.open(&path)?;
            let identity = owned_native_id(&file)?;
            let len = file.metadata()?.len();
            const MAX: u64 = 512 * 1024 * 1024;
            if len <= 4096 || len > MAX {
                return Err(std::io::Error::other("fixture native size bound"));
            }
            let mut original = Vec::new();
            (&mut file).take(MAX + 1).read_to_end(&mut original)?;
            Self::check(&path, &file, &identity, len)?;
            if original.len() as u64 != len {
                return Err(std::io::Error::other("fixture native read drift"));
            }
            Ok(Self {
                path,
                original,
                identity,
                file,
                restored: true,
            })
        }
        fn check(path: &Path, file: &fs::File, identity: &str, len: u64) -> std::io::Result<()> {
            if validate_path(path, false) != Ok(true)
                || owned_native_id(file)? != identity
                || file.metadata()?.len() != len
                || owned_native_id(&fs::File::open(path)?)? != identity
            {
                return Err(std::io::Error::other(
                    "fixture native path, link or size drift",
                ));
            }
            Ok(())
        }
        fn write_checked(
            path: &Path,
            file: &mut fs::File,
            identity: &str,
            bytes: &[u8],
        ) -> std::io::Result<()> {
            use std::io::{Seek, SeekFrom};
            Self::check(path, file, identity, bytes.len() as u64)?;
            file.seek(SeekFrom::Start(0))?;
            file.write_all(bytes)?;
            file.sync_all()?;
            Self::check(path, file, identity, bytes.len() as u64)
        }
        fn edit(&mut self, bytes: &[u8]) -> std::io::Result<()> {
            self.restored = false;
            Self::write_checked(&self.path, &mut self.file, &self.identity, bytes)
        }
        fn restore(&mut self) -> std::io::Result<()> {
            Self::write_checked(&self.path, &mut self.file, &self.identity, &self.original)?;
            self.restored = true;
            Ok(())
        }
    }
    impl Drop for Restore {
        fn drop(&mut self) {
            if !self.restored {
                let _ = self.restore();
            }
        }
    }

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let endpoint = format!("http://{}/mcp", listener.local_addr().unwrap());
    let request = |name: &str| Request {
        op: "install".into(),
        kind: "mcp".into(),
        name: name.into(),
        scope: "user".into(),
        source: "manual".into(),
        value: json!({"type":"http","url":endpoint,"enabled":false}).to_string(),
        ..Request::default()
    };
    let roots = [agent.as_path(), project.as_path(), data.as_path()];
    let user_config = agent.join("mcp.json");
    let baseline = inventory(&roots);
    let (ticket1, probe1_ms) = ready(&ctx, &key);
    assert_eq!(inventory(&roots), baseline, "probe may not touch profile");
    let control = request("content-control");
    let row = perform(&ctx, &control, None).expect("positive real mutation");
    assert_eq!(
        (row.name.as_str(), row.scope.as_str()),
        ("content-control", "user")
    );
    let first_bytes = fs::read(&user_config).unwrap();
    let first: Value = serde_json::from_slice(&first_bytes).unwrap();
    assert_eq!(
        first,
        json!({"mcpServers":{"content-control":{"type":"http","url":endpoint,"enabled":false}}})
    );
    // Every preexisting file except the exact selected config stays byte
    // identical. The only possible new files are Linux's two empty leases.
    let mut expected = baseline;
    expected.insert(user_config.clone(), digest(&first_bytes));
    #[cfg(target_os = "linux")]
    for name in ["mcp.json.lock", ".mcp.json.lock"] {
        expected
            .entry(agent.join(name))
            .or_insert_with(|| digest(b""));
    }
    let before = inventory(&roots);
    assert_eq!(
        before, expected,
        "positive operation changed unexpected fixture files"
    );
    // Initial real probe verified the sole actual native leaf against the one
    // loaded by official OMP in its own synthetic process and stopped it.
    let leaf = native(&natives);
    // Same checked read/write handle throughout tampering and restoration.
    // The real stock child has exited; the handle closes before the next probe.
    let mut restore = Restore::open(leaf.clone()).expect("owned native handle");
    let original_sha = digest(&restore.original);
    let native_stamp = |p: &Path| {
        let f = fs::File::open(p).unwrap();
        let m = f.metadata().unwrap();
        json!({"fileIdentity":crate::terminal::saved_work_file_stamp(&f,&m),
               "modifiedNs":m.modified().unwrap().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos().to_string(),
               "bytes": m.len(), "readOnly": m.permissions().readonly()})
    };
    let original_stamp = native_stamp(&leaf);
    let native_len = restore.original.len();
    let mut edited = restore.original.clone();
    let index = edited.len() - 1;
    edited[index] ^= 1;
    let edited_sha = digest(&edited);
    assert_ne!(edited_sha, original_sha);
    restore.edit(&edited).expect("fixture leaf edit");
    drop(edited);
    assert_eq!(digest(&fs::read(&leaf).unwrap()), edited_sha);
    assert_eq!(fs::metadata(&leaf).unwrap().len(), native_len as u64);

    let edited_stamp = native_stamp(&leaf);
    assert_eq!(edited_stamp["fileIdentity"], original_stamp["fileIdentity"]);
    assert_eq!(edited_stamp["readOnly"], original_stamp["readOnly"]);
    let retry = request("content-retry");
    // No calls to config-path, probe, stock child, or runtime launch while
    // the leaf differs. This is the actual strict admission function.
    let strict_start = Instant::now();
    let denied = mcp::ensure_write_contract(&ctx, "user").unwrap_err();
    let strict_ms = strict_start.elapsed().as_millis();
    assert_eq!(denied, "lockContract");
    assert_eq!(
        runtime_contract::current(&ctx, "user", false),
        Admission::Unconfirmed
    );
    let refused = perform(&ctx, &retry, None).err().expect("refused mutation");
    assert_eq!(refused, "lockContract");
    assert_eq!(
        inventory(&roots),
        before,
        "refused operation must not touch profile/data"
    );
    assert_eq!(digest(&fs::read(&leaf).unwrap()), edited_sha);

    restore.restore().expect("fixture leaf restore");
    drop(restore);
    assert_eq!(digest(&fs::read(&leaf).unwrap()), original_sha);
    assert_eq!(fs::metadata(&leaf).unwrap().len(), native_len as u64);
    let restored_stamp = native_stamp(&leaf);
    assert_eq!(
        restored_stamp["fileIdentity"],
        original_stamp["fileIdentity"]
    );
    assert_eq!(restored_stamp["readOnly"], original_stamp["readOnly"]);
    assert_eq!(
        runtime_contract::current(&ctx, "user", false),
        Admission::Unconfirmed,
        "restoring bytes alone cannot restore authority"
    );
    let (ticket2, probe2_ms) = ready(&ctx, &key);
    assert!(ticket2 > ticket1);
    assert_eq!(
        inventory(&roots),
        before,
        "second probe must not replay the denied write"
    );
    let row = perform(&ctx, &retry, None).expect("explicit retry after live reprobe");
    assert_eq!(
        (row.name.as_str(), row.scope.as_str()),
        ("content-retry", "user")
    );
    let final_doc: Value = serde_json::from_slice(&fs::read(&user_config).unwrap()).unwrap();
    assert_eq!(
        final_doc,
        json!({"mcpServers":{
            "content-control":{"type":"http","url":endpoint,"enabled":false},
            "content-retry":{"type":"http","url":endpoint,"enabled":false}
        }})
    );
    let mut after = inventory(&roots);
    assert_eq!(
        after.remove(&user_config),
        Some(digest(&fs::read(&user_config).unwrap()))
    );
    let mut others = before;
    others.remove(&user_config);
    assert_eq!(after, others, "only exact selected config may change");
    assert!(
        listener
            .accept()
            .is_err_and(|e| e.kind() == std::io::ErrorKind::WouldBlock),
        "unexpected synthetic MCP contact"
    );
    assert_eq!(digest(&fs::read(&leaf).unwrap()), original_sha);

    json!({"status":"PASS","nonce":nonce,"nonTestNativeAdapter":true,"entryPoint":"non-UI production perform","scope":"user","actualStockProbes":2,
        "ticketBefore":ticket1,"ticketAfter":ticket2,"probeTimesMs":[probe1_ms,probe2_ms],
        "strictDenied":denied,"strictCheckMs":strict_ms,"actualMutationDenied":refused,
        "noProfileOrDataChangesWhileDenied":true,"noAutomaticReplay":true,
        "selectedUserConfigOnly":true,"explicitRetry":true,"sentinelContacts":0,
        "nativeBytes":native_len,"nativeOriginalSha256":original_sha,"nativeEditedSha256":edited_sha,
        "nativeRestoredSha256":original_sha,"nativeBeforeStamp":original_stamp,
        "nativeEditedStamp":edited_stamp,"nativeRestoredStamp":restored_stamp})
}
