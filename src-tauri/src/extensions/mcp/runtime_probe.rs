//! Desktop-owned stock capability probe. No user configs, provider credentials,
//! model prompt, RPC request, or user-supplied extension. A trusted installed
//! CLI is invoked in a private synthetic home, then the owned child stops
//! before actual session startup. --offline is not an OS firewall.
use super::{scoped_fixture_lock, Context};
use crate::extensions::{
    packages::trusted_file,
    runtime_contract::{Evidence, FileIdentity, ProbeKey, Receipt, RuntimeIdentity},
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    ffi::OsStr,
    fs,
    io::{Read, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

#[cfg(windows)]
use std::ffi::OsString;

const SCHEMA: u32 = 2;
const FILES: [&str; 6] = [
    "agent/mcp.json",
    "agent/.mcp.json",
    "project/.omp/mcp.json",
    "project/.omp/.mcp.json",
    "project/mcp.json",
    "project/.mcp.json",
];
const ORDER: [usize; 6] = [2, 3, 0, 1, 4, 5];
const PREFIX: &str = "omp-desktop-cap-probe";
const SCHEMA_URL: &str = "https://raw.githubusercontent.com/can1357/oh-my-pi/main/packages/coding-agent/src/config/mcp-schema.json";
const FLAVORS: &[&str] = if cfg!(windows) {
    &["ordinary", "verbatim"]
} else {
    &["direct"]
};
fn fail<T>() -> Result<T, String> {
    Err("lockContract".into())
}
fn name(key: &str) -> String {
    format!("{PREFIX}-{key}")
}
fn demo(origin: &str, key: &str, enabled: bool) -> Value {
    json!({"type":"http","url":format!("{origin}{key}"),"enabled":enabled})
}
fn nonce() -> String {
    rand::random::<[u8; 16]>()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn read(path: &Path) -> Result<Value, String> {
    let bytes = super::super::read_limited(path, 64 * 1024)?;
    serde_json::from_slice(&bytes).map_err(|_| "lockContract".into())
}
fn require(ok: bool) -> Result<(), String> {
    if ok {
        Ok(())
    } else {
        fail()
    }
}
fn publish(path: &Path, value: &Value) -> Result<(), String> {
    let tmp = path.with_extension(format!("{}-tmp", nonce()));
    let result = (|| {
        let mut f = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp)
            .map_err(|_| "lockContract")?;
        f.write_all(value.to_string().as_bytes())
            .map_err(|_| "lockContract")?;
        f.sync_all().map_err(|_| "lockContract")?;
        drop(f);
        fs::hard_link(&tmp, path).map_err(|_| "lockContract".into())
    })();
    let _ = fs::remove_file(tmp);
    result
}
fn docs(origin: &str) -> Vec<Value> {
    let mut out: Vec<_> = (0..6)
        .map(|i| {
            json!({"witness":{"source":i,"preserve":true},"mcpServers":{
                (name("order")):demo(origin,&format!("order-{i}"),true),
                (name("fallthrough")):demo(origin,&format!("fallthrough-{i}"),true),
                (name(&format!("only-{i}"))):demo(origin,&format!("only-{i}"),true),
            }})
        })
        .collect();
    out[2]["mcpServers"][name("shadow-disabled")] = demo(origin, "shadow-disabled-project", false);
    out[0]["mcpServers"][name("shadow-disabled")] = demo(origin, "shadow-disabled-user", true);
    out[2]["mcpServers"][name("forced")] = demo(origin, "forced-project", false);
    out[2]["mcpServers"][name("denied")] = demo(origin, "denied-project", true);
    out[0]["enabledServers"] = json!([name("forced"), name("denied")]);
    out[0]["disabledServers"] = json!([name("denied")]);
    for i in 0..6 {
        for j in i + 1..6 {
            let suffix = format!("pair-{i}-{j}");
            out[i]["mcpServers"][name(&suffix)] = demo(origin, &format!("{suffix}-{i}"), true);
            out[j]["mcpServers"][name(&suffix)] = demo(origin, &format!("{suffix}-{j}"), true);
        }
    }
    out
}
fn discovery(include: bool) -> Value {
    let mut out = json!({"order":if include {"order-2"} else {"order-0"},
        "fallthrough":if include {"fallthrough-2"} else {"fallthrough-0"}});
    if include {
        out["forced"] = json!("forced-project");
    } else {
        out["shadow-disabled"] = json!("shadow-disabled-user");
    }
    for i in 0..6 {
        if include || i < 2 {
            out[format!("only-{i}")] = json!(format!("only-{i}"));
        }
        for j in i + 1..6 {
            if let Some(w) = ORDER
                .into_iter()
                .find(|&w| (w == i || w == j) && (include || w < 2))
            {
                out[format!("pair-{i}-{j}")] = json!(format!("pair-{i}-{j}-{w}"));
            }
        }
    }
    out
}

struct Launch {
    launcher: FileIdentity,
    runtime: FileIdentity,
    bundle: Option<FileIdentity>,
    manifest: Option<FileIdentity>,
}
fn executable_magic(path: &Path) -> Result<bool, String> {
    let mut header = [0; 4];
    fs::File::open(path)
        .map_err(|_| "lockContract")?
        .read_exact(&mut header)
        .map_err(|_| "lockContract")?;
    Ok(if cfg!(windows) {
        &header[..2] == b"MZ"
    } else {
        &header == b"\x7fELF"
    })
}
fn bundle_manifest(bundle: &Path) -> Result<PathBuf, String> {
    let dist = bundle.parent().ok_or("lockContract")?;
    require(
        bundle.file_name() == Some(OsStr::new("cli.js"))
            && dist.file_name() == Some(OsStr::new("dist")),
    )?;
    let root = dist.parent().ok_or("lockContract")?;
    let manifest = root.join("package.json");
    let doc = read(&manifest)?;
    require(doc["name"] == "@oh-my-pi/pi-coding-agent" && doc["bin"]["omp"] == "dist/cli.js")?;
    let mut first = Vec::new();
    use std::io::BufRead;
    std::io::BufReader::new(
        fs::File::open(bundle)
            .map_err(|_| "lockContract")?
            .take(128),
    )
    .read_until(b'\n', &mut first)
    .map_err(|_| "lockContract")?;
    require(first == b"#!/usr/bin/env bun\n" || first == b"#!/usr/bin/env bun\r\n")?;
    Ok(manifest)
}
#[cfg(windows)]
fn npm_shim(path: &Path) -> Result<PathBuf, String> {
    let bytes = super::super::read_limited(path, 8 * 1024)?;
    let text = std::str::from_utf8(&bytes).map_err(|_| "lockContract")?;
    let lines: Vec<_> = text
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .collect();
    let target = [
        r"node_modules\@oh-my-pi\pi-coding-agent\dist\cli.js",
        r"..\@oh-my-pi\pi-coding-agent\dist\cli.js",
    ]
    .into_iter()
    .find(|target| {
        let tail = format!(r#""%_prog%"  "%dp0%\{target}" %*"#);
        let tail_one = tail.replace("  ", " ");
        lines
            .last()
            .is_some_and(|l| l.ends_with(&tail) || l.ends_with(&tail_one))
    })
    .ok_or("lockContract")?;
    // Recognize only the standard npm cmd-shim structure with no additional
    // commands/variables. Do not execute batch metacharacters or arbitrary shims.
    let header = [
        "@echo off",
        "goto start",
        ":find_dp0",
        "set dp0=%~dp0",
        "exit /b",
        ":start",
        "setlocal",
        "call :find_dp0",
        r#"if exist "%dp0%\bun.exe" ("#,
        r#"set "_prog=%dp0%\bun.exe""#,
        ") else (",
        r#"set "_prog=bun""#,
    ];
    require(lines.len() >= 14 && lines.len() <= 15)?;
    for (i, want) in header.iter().enumerate() {
        require(lines[i] == *want || (i == 3 && lines[i] == r#"set "dp0=%~dp0""#))?;
    }
    let old = lines.len() == 15 && lines[12] == "set pathext=%pathext:;.js;=;%" && lines[13] == ")";
    let new = lines.len() == 14 && lines[12] == ")";
    require(old || new)?;
    let last = lines.last().ok_or("lockContract")?;
    let prefix = "endlocal & goto #_undefined_# 2>nul || title %comspec% & ";
    let tail = last.strip_prefix(prefix).ok_or("lockContract")?;
    let tail = tail
        .strip_prefix("set pathext=%pathext:;.js;=;% & ")
        .unwrap_or(tail);
    let expected = format!(r#""%_prog%" "%dp0%\{target}" %*"#);
    require(tail.replace("  ", " ") == expected)?;
    path.parent()
        .ok_or("lockContract")?
        .join(target)
        .canonicalize()
        .map_err(|_| "lockContract".into())
}
fn resolve_package(ctx: &Context, from: &Path, name: &str) -> Result<PathBuf, String> {
    for dir in from.ancestors() {
        let candidate = dir.join("node_modules").join(name).join("package.json");
        if candidate.exists() {
            require(trusted_file(ctx, &candidate))?;
            let canonical = candidate.canonicalize().map_err(|_| "lockContract")?;
            require(read(&canonical)?["name"] == name)?;
            return Ok(canonical);
        }
    }
    fail()
}
fn native_wrapper_paths(ctx: &Context, core: &Path) -> Result<Vec<PathBuf>, String> {
    let dir = core.parent().ok_or("lockContract")?.join("native");
    let canonical = dir.canonicalize().map_err(|_| "lockContract")?;
    let mut files = Vec::new();
    for entry in fs::read_dir(&canonical).map_err(|_| "lockContract")? {
        let entry = entry.map_err(|_| "lockContract")?;
        let kind = entry.file_type().map_err(|_| "lockContract")?;
        require(kind.is_file())?;
        let path = entry.path();
        if path
            .extension()
            .and_then(OsStr::to_str)
            .is_some_and(|x| matches!(x, "js" | "mjs" | "cjs" | "json"))
        {
            let original = dir.join(entry.file_name());
            require(trusted_file(ctx, &original))?;
            files.push(path);
        }
    }
    files.sort();
    require(!files.is_empty() && files.len() < 24)?;
    Ok(files)
}
pub(in crate::extensions) fn select_paths(
    ctx: &Context,
    launcher: &Path,
) -> Result<Vec<PathBuf>, String> {
    require(trusted_file(ctx, launcher))?;
    if executable_magic(launcher)? {
        return Ok(vec![launcher.to_path_buf()]);
    }
    #[cfg(windows)]
    let script = if launcher.extension() == Some(OsStr::new("cmd")) {
        npm_shim(launcher)?
    } else {
        launcher.to_path_buf()
    };
    #[cfg(not(windows))]
    let script = launcher.to_path_buf();
    require(trusted_file(ctx, &script))?;
    let manifest = bundle_manifest(&script)?;
    require(trusted_file(ctx, &manifest))?;
    #[cfg(windows)]
    let local = if launcher.extension() == Some(OsStr::new("cmd")) {
        Some(launcher.parent().ok_or("lockContract")?.join("bun.exe"))
    } else {
        None
    };
    #[cfg(not(windows))]
    let local: Option<PathBuf> = None;
    let runtime = if let Some(local) = local.filter(|p| p.exists()) {
        require(trusted_file(ctx, &local))?;
        local.canonicalize().map_err(|_| "lockContract")?
    } else {
        crate::extensions::runtime_contract::resolve_program(ctx, "bun")?
    };
    require(executable_magic(&runtime)?)?;
    let core = resolve_package(
        ctx,
        script.parent().ok_or("lockContract")?,
        "@oh-my-pi/pi-natives",
    )?;
    let platform = if cfg!(windows) { "win32" } else { "linux" };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => return fail(),
    };
    let tag = format!("{platform}-{arch}");
    let leaf_manifest = resolve_package(
        ctx,
        core.parent().ok_or("lockContract")?,
        &format!("@oh-my-pi/pi-natives-{tag}"),
    )?;
    let leaf = leaf_manifest
        .parent()
        .ok_or("lockContract")?
        .join(format!("pi_natives.{tag}.node"))
        .canonicalize()
        .map_err(|_| "lockContract")?;
    require(
        [&core, &leaf_manifest, &leaf]
            .into_iter()
            .all(|p| trusted_file(ctx, p)),
    )?;
    let wrapper = native_wrapper_paths(ctx, &core)?;
    let mut selected = vec![runtime, script, manifest, core, leaf_manifest, leaf];
    selected.extend(wrapper);
    Ok(selected)
}
impl Launch {
    fn resolve(ctx: &Context, key: &ProbeKey) -> Result<Self, String> {
        let launcher = FileIdentity::capture(key.launcher())?;
        let paths = select_paths(ctx, key.launcher())?;
        require(paths == key.execution_paths())?;
        if paths.len() == 1 {
            return Ok(Self {
                runtime: launcher.clone(),
                launcher,
                bundle: None,
                manifest: None,
            });
        }
        require(paths.len() > 6)?;
        Ok(Self {
            launcher,
            runtime: FileIdentity::capture(&paths[0])?,
            bundle: Some(FileIdentity::capture(&paths[1])?),
            manifest: Some(FileIdentity::capture(&paths[2])?),
        })
    }
}

struct OwnedChild {
    child: Child,
    #[cfg(windows)]
    _job: crate::terminal::WindowsJobObject,
    root: PathBuf,
    nonce: String,
    stock_pid: Option<u32>,
    closed: bool,
}
impl OwnedChild {
    fn launch(command: Command, root: &Path, nonce: &str) -> Result<Self, String> {
        let program = command.get_program().to_str().ok_or("lockContract")?;
        let args: Vec<_> = command
            .get_args()
            .map(|a| a.to_str().ok_or("lockContract"))
            .collect::<Result<_, _>>()?;
        let mut env = serde_json::Map::new();
        for (k, v) in command.get_envs() {
            let k = k.to_str().ok_or("lockContract")?;
            let v = v.and_then(OsStr::to_str).ok_or("lockContract")?;
            env.insert(k.into(), json!(v));
        }
        let cwd = command
            .get_current_dir()
            .and_then(Path::to_str)
            .ok_or("lockContract")?;
        publish(
            &root.join("child-launch.json"),
            &json!({"schema":1,"nonce":nonce,"parentPid":std::process::id(),
            "program":program,"args":args,"env":env,"cwd":cwd}),
        )?;
        let exe = std::env::current_exe().map_err(|_| "lockContract")?;
        let mut helper = Command::new(exe);
        helper
            .arg("--omp-desktop-contract-child")
            .arg(root)
            .current_dir(root)
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            helper.process_group(0);
        }
        #[cfg(windows)]
        let job = {
            use std::os::windows::process::CommandExt;
            for k in ["SystemRoot", "WINDIR"] {
                if let Some(v) = std::env::var_os(k) {
                    helper.env(k, v);
                }
            }
            helper.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
            crate::terminal::WindowsJobObject::new().map_err(|_| "lockContract")?
        };
        let child = helper.spawn().map_err(|_| "lockContract")?;
        #[cfg(windows)]
        let mut child = child;
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            // The private helper cannot start stock before the pipe handshake.
            if job.assign(child.as_raw_handle()).is_err() {
                let _ = child.kill();
                let _ = child.wait();
                return fail();
            }
        }
        let mut owned = Self {
            child,
            #[cfg(windows)]
            _job: job,
            root: root.to_path_buf(),
            nonce: nonce.into(),
            stock_pid: None,
            closed: false,
        };
        {
            let mut input = owned.child.stdin.take().ok_or("lockContract")?;
            writeln!(input, "{nonce}").map_err(|_| "lockContract")?;
        }
        let deadline = Instant::now() + Duration::from_secs(10);
        let marker = root.join("child-owned.json");
        loop {
            if !owned.alive() || Instant::now() >= deadline {
                return fail();
            }
            if marker.is_file() {
                let row = read(&marker)?;
                let pid = row["pid"]
                    .as_u64()
                    .and_then(|n| u32::try_from(n).ok())
                    .filter(|&n| n > 0)
                    .ok_or("lockContract")?;
                require(
                    row == json!({"schema":1,"nonce":nonce,"pid":pid,"helperPid":owned.child.id()}),
                )?;
                owned.stock_pid = Some(pid);
                return Ok(owned);
            }
            std::thread::sleep(Duration::from_millis(15));
        }
    }
    fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
    fn pid(&self) -> Result<u32, String> {
        self.stock_pid.ok_or("lockContract".into())
    }
    fn stop(&mut self) -> Result<(), String> {
        if self.closed {
            return fail();
        }
        self.closed = true;
        let marker = self.root.join("child-stop.json");
        let requested = if let Some(pid) = self.stock_pid {
            publish(&marker, &json!({"schema":1,"nonce":self.nonce,"pid":pid})).is_ok()
        } else {
            false
        };
        // Give the isolated subreaper/job helper its bounded cleanup period.
        // On a missing ownership marker, allow its own full safety deadline.
        let deadline = Instant::now() + Duration::from_secs(if requested { 12 } else { 110 });
        let status = loop {
            match self.child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(25))
                }
                _ => {
                    // No positive result on a catastrophic helper failure.
                    // Windows outer job owns the entire helper tree.
                    #[cfg(windows)]
                    self._job.terminate();
                    return fail();
                }
            }
        };
        require(status.success() && requested)?;
        let pid = self.pid()?;
        let receipt = read(&self.root.join("child-cleanup.json"))?;
        require(
            receipt
                == json!({"schema":1,"nonce":self.nonce,"pid":pid,"helperPid":self.child.id(),"cleanup":true}),
        )
    }
}
impl Drop for OwnedChild {
    fn drop(&mut self) {
        if !self.closed {
            let _ = self.stop();
        }
    }
}
struct Exchange {
    root: PathBuf,
    nonce: String,
    seq: u32,
    deadline: Instant,
    owned: OwnedChild,
}
impl Exchange {
    fn await_json(&mut self, path: &Path, limit: Duration) -> Result<Value, String> {
        let end = (Instant::now() + limit).min(self.deadline);
        loop {
            if self.root.join("exchange/failed.json").exists()
                || !self.owned.alive()
                || Instant::now() >= end
            {
                return fail();
            }
            if path.is_file() {
                return read(path);
            }
            std::thread::sleep(Duration::from_millis(15));
        }
    }
    fn send(&mut self, op: &str, fields: Value) -> Result<Value, String> {
        self.seq += 1;
        let mut msg = json!({"schema":SCHEMA,"nonce":self.nonce,"seq":self.seq,"op":op});
        for (k, v) in fields.as_object().ok_or("lockContract")? {
            require(msg.get(k).is_none())?;
            msg[k] = v.clone();
        }
        let req = self
            .root
            .join(format!("exchange/request-{:04}.json", self.seq));
        let reply = self
            .root
            .join(format!("exchange/reply-{:04}.json", self.seq));
        publish(&req, &msg)?;
        let r = self.await_json(&reply, Duration::from_secs(4))?;
        require(
            r["schema"] == SCHEMA
                && r["nonce"] == self.nonce
                && r["seq"] == self.seq
                && r["op"] == op,
        )?;
        Ok(r)
    }
}

#[cfg(target_os = "linux")]
fn loaded(pid: u32, runtime: &Path) -> Result<PathBuf, String> {
    use std::os::unix::fs::MetadataExt;
    let proc = PathBuf::from(format!("/proc/{pid}"));
    let image = proc.join("exe");
    let have = fs::metadata(&image).map_err(|_| "lockContract")?;
    let want = fs::metadata(runtime).map_err(|_| "lockContract")?;
    require(
        image.canonicalize().map_err(|_| "lockContract")? == runtime
            && have.dev() == want.dev()
            && have.ino() == want.ino(),
    )?;
    let maps = fs::read_to_string(proc.join("maps")).map_err(|_| "lockContract")?;
    let mut paths = Vec::new();
    for line in maps.lines() {
        let cols: Vec<_> = line.split_whitespace().collect();
        if cols.len() < 6 || !cols[5].starts_with('/') {
            continue;
        }
        let raw = cols[5..].join(" ");
        if raw.ends_with(" (deleted)") {
            continue;
        }
        let path = PathBuf::from(raw);
        if !native_leaf(&path) {
            continue;
        }
        let path = path.canonicalize().map_err(|_| "lockContract")?;
        let meta = fs::metadata(&path).map_err(|_| "lockContract")?;
        let (major, minor) = cols[3].split_once(':').ok_or("lockContract")?;
        require(
            u64::from_str_radix(major, 16).ok() == Some(libc::major(meta.dev()) as u64)
                && u64::from_str_radix(minor, 16).ok() == Some(libc::minor(meta.dev()) as u64)
                && cols[4].parse::<u64>().ok() == Some(meta.ino()),
        )?;
        paths.push(path);
    }
    unique_native(paths)
}
#[cfg(windows)]
fn loaded(pid: u32, runtime: &Path) -> Result<PathBuf, String> {
    use std::os::windows::{
        ffi::OsStringExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    };
    use windows_sys::Win32::System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Module32FirstW, Module32NextW, MODULEENTRY32W,
            TH32CS_SNAPMODULE, TH32CS_SNAPMODULE32,
        },
        Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION},
    };
    let raw = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if raw.is_null() {
        return fail();
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(raw.cast()) };
    let mut buf = vec![0u16; 32768];
    let mut len = buf.len() as u32;
    require(
        unsafe {
            QueryFullProcessImageNameW(handle.as_raw_handle().cast(), 0, buf.as_mut_ptr(), &mut len)
        } != 0,
    )?;
    let exe = PathBuf::from(OsString::from_wide(&buf[..len as usize]));
    require(exe.canonicalize().map_err(|_| "lockContract")? == runtime)?;
    let raw = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, pid) };
    if raw == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
        return fail();
    }
    let snapshot = unsafe { OwnedHandle::from_raw_handle(raw.cast()) };
    let mut entry = MODULEENTRY32W {
        dwSize: std::mem::size_of::<MODULEENTRY32W>() as u32,
        ..unsafe { std::mem::zeroed() }
    };
    require(unsafe { Module32FirstW(snapshot.as_raw_handle().cast(), &mut entry) } != 0)?;
    let mut paths = Vec::new();
    loop {
        let len = entry
            .szExePath
            .iter()
            .position(|&x| x == 0)
            .ok_or("lockContract")?;
        let p = PathBuf::from(OsString::from_wide(&entry.szExePath[..len]));
        if native_leaf(&p) {
            paths.push(p.canonicalize().map_err(|_| "lockContract")?);
        }
        if unsafe { Module32NextW(snapshot.as_raw_handle().cast(), &mut entry) } == 0 {
            break;
        }
    }
    unique_native(paths)
}
#[cfg(not(any(target_os = "linux", windows)))]
fn loaded(_pid: u32, _runtime: &Path) -> Result<PathBuf, String> {
    fail()
}
fn native_leaf(p: &Path) -> bool {
    p.file_name()
        .and_then(OsStr::to_str)
        .is_some_and(|n| n.starts_with("pi_natives.") && n.ends_with(".node"))
}
fn unique_native(mut paths: Vec<PathBuf>) -> Result<PathBuf, String> {
    paths.sort();
    paths.dedup();
    require(paths.len() == 1)?;
    Ok(paths.remove(0))
}
fn snapshot(root: &Path) -> Result<Vec<Vec<u8>>, String> {
    FILES
        .iter()
        .map(|p| super::super::read_limited(&root.join(p), 64 * 1024))
        .collect()
}
fn normalized(path: &Path) -> Result<Value, String> {
    let mut doc = read(path)?;
    if let Some(schema) = doc.as_object_mut().ok_or("lockContract")?.remove("$schema") {
        require(schema == SCHEMA_URL)?;
    }
    Ok(doc)
}
fn ensure_hashes(q: &mut Exchange, root: &Path, before: &[Vec<u8>]) -> Result<(), String> {
    require(snapshot(root)? == before)?;
    let want: Vec<_> = before.iter().map(|b| super::super::digest(b)).collect();
    require(q.send("fingerprint", json!({}))?["hashes"] == json!(want))
}

fn reported_path(hello: &Value, k: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(hello[k].as_str().ok_or("lockContract")?);
    require(p.is_absolute())?;
    p.canonicalize().map_err(|_| "lockContract".into())
}
fn actual_runtime_identity(
    ctx: &Context,
    key: &ProbeKey,
    launch: Launch,
    hello: &Value,
    loaded_path: &Path,
    synthetic_native: &Path,
) -> Result<RuntimeIdentity, String> {
    let observed = FileIdentity::capture(loaded_path)?;
    let mut bundle = Vec::new();
    let mut native_dir = None;
    if let Some(entry) = launch.bundle {
        require(reported_path(hello, "bundlePath")? == entry.path())?;
        bundle.push(entry);
        bundle.push(launch.manifest.ok_or("lockContract")?);
        let core = reported_path(hello, "nativePackagePath")?;
        require(key.execution_paths().get(3) == Some(&core))?;
        require(
            core.file_name() == Some(OsStr::new("package.json"))
                && read(&core)?["name"] == "@oh-my-pi/pi-natives",
        )?;
        let native_js = core
            .parent()
            .ok_or("lockContract")?
            .join("native")
            .canonicalize()
            .map_err(|_| "lockContract")?;
        native_dir = Some(native_js.clone());
        // Current published bundle's actual native wrapper is external.
        // Capture every JS/JSON in this bounded actual module directory.
        let paths = native_wrapper_paths(ctx, &core)?;
        require(key.execution_paths().get(6..) == Some(paths.as_slice()))?;
        bundle.push(FileIdentity::capture(&core)?);
        for p in paths {
            bundle.push(FileIdentity::capture(&p)?);
        }
        let leaf = reported_path(hello, "nativeLeafPath")?;
        require(key.execution_paths().get(5) == Some(&leaf))?;
        bundle.push(FileIdentity::capture(
            key.execution_paths().get(4).ok_or("lockContract")?,
        )?);
        let installed = FileIdentity::capture(&leaf)?;
        require(installed.digest() == observed.digest() && native_leaf(installed.path()))?;
        bundle.push(installed);
    } else {
        require(
            hello["bundlePath"].is_null()
                && hello["nativePackagePath"].is_null()
                && hello["nativeLeafPath"].is_null(),
        )?;
    }
    // The actual user runtime may use a staged/embedded cache. Verify its
    // real bytes without starting a session or running with the user's home.
    // A same-size altered cache is not proof even if the embedded hash path
    // looks correct. Existing config-path resolution may have materialized it.
    let native = if let Ok(relative) = loaded_path.strip_prefix(synthetic_native) {
        let path = key.native_root().join(relative);
        require(trusted_file(ctx, &path))?;
        let actual = FileIdentity::capture(&path)?;
        require(actual.digest() == observed.digest())?;
        actual
    } else {
        require(
            !bundle.is_empty()
                && bundle
                    .iter()
                    .any(|f| f.path() == observed.path() && f.digest() == observed.digest()),
        )?;
        observed
    };
    RuntimeIdentity::from_observed(
        key,
        launch.launcher,
        launch.runtime,
        bundle,
        native_dir,
        native,
    )
}
fn own_command(
    launch: &Launch,
    root: &Path,
    nonce: &str,
    origin: &str,
) -> Result<(Command, PathBuf), String> {
    let home = root.join("home");
    let natives = home.join("native");
    for p in [
        "home",
        "home/native",
        "home/config",
        "home/cache",
        "home/data",
        "home/state",
        "home/run",
        "home/appdata",
        "home/localdata",
        "temp",
        "neutral",
        "exchange",
        "agent",
        "project/.omp",
    ] {
        fs::create_dir_all(root.join(p)).map_err(|_| "lockContract")?;
    }
    fs::write(root.join("agent/config.yml"), "enabledModels: []\n").map_err(|_| "lockContract")?;
    fs::write(root.join("project/.omp/config.yml"), "enabledModels: []\n")
        .map_err(|_| "lockContract")?;
    fs::write(root.join("marker"), nonce).map_err(|_| "lockContract")?;
    fs::write(
        root.join("stock-extension.mjs"),
        include_bytes!("contract_probe/stock-extension.mjs"),
    )
    .map_err(|_| "lockContract")?;
    fs::write(
        root.join("probe-core.mjs"),
        include_bytes!("contract_probe/probe-core.mjs"),
    )
    .map_err(|_| "lockContract")?;
    let mut command = Command::new(launch.runtime.path());
    if let Some(bundle) = &launch.bundle {
        command.arg("--no-install").arg(bundle.path());
    }
    command
        .env_clear()
        .current_dir(root.join("neutral"))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    for key in ["SystemRoot", "WINDIR", "COMSPEC", "SYSTEMDRIVE", "PATHEXT"] {
        if let Some(v) = std::env::var_os(key) {
            command.env(key, v);
        }
    }
    #[cfg(windows)]
    {
        let system = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .ok_or("lockContract")?
            .join("System32");
        command.env("PATH", system);
        let raw = home.to_str().ok_or("lockContract")?;
        require(raw.as_bytes().get(1) == Some(&b':'))?;
        command
            .env("HOMEDRIVE", &raw[..2])
            .env("HOMEPATH", &raw[2..]);
    }
    #[cfg(not(windows))]
    command.env("PATH", "/usr/bin:/bin");
    for key in ["HOME", "USERPROFILE"] {
        command.env(key, &home);
    }
    for key in ["TEMP", "TMP", "TMPDIR"] {
        command.env(key, root.join("temp"));
    }
    for (key, sub) in [
        ("XDG_CONFIG_HOME", "config"),
        ("XDG_CACHE_HOME", "cache"),
        ("XDG_DATA_HOME", "data"),
        ("XDG_STATE_HOME", "state"),
        ("XDG_RUNTIME_DIR", "run"),
        ("APPDATA", "appdata"),
        ("LOCALAPPDATA", "localdata"),
    ] {
        command.env(key, home.join(sub));
    }
    command
        .env("PI_NATIVES_DIR", &natives)
        .env("PI_CODING_AGENT_DIR", root.join("agent"))
        .env("PI_CONFIG_DIR", ".omp")
        .env("OMP_DESKTOP_CONTRACT_ROOT", root)
        .env("OMP_DESKTOP_CONTRACT_NONCE", nonce)
        .env("OMP_DESKTOP_CONTRACT_ORIGIN", origin)
        .args([
            "--mode",
            "rpc",
            "--offline",
            "--no-session",
            "--no-extensions",
            "--no-skills",
            "--only-mcp",
            &name("order"),
            "--trusted-extension",
        ])
        .arg(root.join("stock-extension.mjs"))
        .arg("--cwd")
        .arg(root.join("project"));
    Ok((command, natives))
}

pub(super) fn verify(ctx: &Context, key: &ProbeKey) -> Result<Receipt, String> {
    let launch = Launch::resolve(ctx, key)?;
    let temp = tempfile::Builder::new()
        .prefix("omp-contract-")
        .tempdir_in(&ctx.data)
        .map_err(|_| "lockContract")?;
    let canonical = temp.path().canonicalize().map_err(|_| "lockContract")?;
    #[cfg(windows)]
    let root = PathBuf::from(
        canonical
            .to_str()
            .ok_or("lockContract")?
            .strip_prefix(r"\\?\")
            .ok_or("lockContract")?,
    );
    #[cfg(not(windows))]
    let root = canonical;
    // Private Desktop-owned directory; no user or project settings copied.
    crate::secrets::set_private_directory_permissions(&root).map_err(|_| "lockContract")?;
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|_| "lockContract")?;
    listener.set_nonblocking(true).map_err(|_| "lockContract")?;
    let origin = format!(
        "http://{}/",
        listener.local_addr().map_err(|_| "lockContract")?
    );
    let nonce = nonce();
    let (command, natives) = own_command(&launch, &root, &nonce, &origin)?;
    for (rel, doc) in FILES.into_iter().zip(docs(&origin)) {
        fs::write(root.join(rel), doc.to_string()).map_err(|_| "lockContract")?;
    }
    let raw_agent = root.join("agent");
    let raw_project = root.join("project");
    let fixture = Context {
        agent: raw_agent.canonicalize().map_err(|_| "lockContract")?,
        agent_raw: raw_agent,
        #[cfg(test)]
        runtime_version: String::new(),
        #[cfg(not(test))]
        runtime_pinned: false,
        #[cfg(not(test))]
        project_dotenv_blocked: false,
        #[cfg(not(test))]
        profile_dotenv_blocked: false,
        project: Some(raw_project.canonicalize().map_err(|_| "lockContract")?),
        project_raw: Some(raw_project),
        data: root.join("data"),
        executable: String::new(),
        env: HashMap::new(),
    };
    let owned = OwnedChild::launch(command, &root, &nonce)?;
    let mut q = Exchange {
        root: root.clone(),
        nonce: nonce.clone(),
        seq: 0,
        deadline: Instant::now() + Duration::from_secs(90),
        owned,
    };
    let pid = q.owned.pid()?;
    let ready = q.await_json(&root.join("exchange/ready.json"), Duration::from_secs(30))?;
    require(ready == json!({"schema":SCHEMA,"nonce":nonce,"pid":pid}))?;
    let hello = q.send("hello", json!({}))?;
    require(
        hello["pid"] == pid
            && hello["files"] == json!(FILES)
            && reported_path(&hello, "executable")? == launch.runtime.path(),
    )?;
    let runtime_path = launch.runtime.path().to_path_buf();
    let live = loaded(pid, &runtime_path)?;
    let observed_native = FileIdentity::capture(&live)?;
    let actual = actual_runtime_identity(
        ctx,
        key,
        launch,
        &hello,
        &live,
        &natives.canonicalize().map_err(|_| "lockContract")?,
    )?;
    let original = snapshot(&root)?;
    ensure_hashes(&mut q, &root, &original)?;
    for include in [true, false] {
        let reply = q.send("discovery", json!({"includeProject":include}))?;
        require(reply["effective"] == discovery(include))?;
        require(snapshot(&root)? == original)?;
    }
    for i in 0..6 {
        for &flavor in FLAVORS {
            require(q.send("hold", json!({"index":i,"flavor":flavor}))?["held"] == true)?;
            let scope = if i < 2 { "user" } else { "project" };
            require(scoped_fixture_lock(&fixture, scope).err().as_deref() == Some("busy"))?;
            // Project writes must also contend with either user source.
            if i < 2 {
                require(scoped_fixture_lock(&fixture, "project").err().as_deref() == Some("busy"))?;
            }
            require(q.send("release", json!({"index":i,"flavor":flavor}))?["released"] == true)?;
        }
    }
    for scope in ["user", "project"] {
        let lease = scoped_fixture_lock(&fixture, scope)?;
        for i in 0..6 {
            for &flavor in FLAVORS {
                let got = q.send("probe", json!({"index":i,"flavor":flavor}))?;
                let busy = scope == "project" || i < 2;
                require(got["held"] == busy && got["acquired"] == !busy)?;
            }
        }
        drop(lease);
        for i in 0..6 {
            for &flavor in FLAVORS {
                let got = q.send("probe", json!({"index":i,"flavor":flavor}))?;
                require(got["held"] == false && got["acquired"] == true)?;
            }
        }
    }
    ensure_hashes(&mut q, &root, &original)?;
    for (op, index) in [
        ("add", 2usize),
        ("update", 2),
        ("remove", 2),
        ("disable", 0),
    ] {
        let before = snapshot(&root)?;
        let mut target = normalized(&root.join(FILES[index]))?;
        let lease = scoped_fixture_lock(&fixture, if index == 0 { "user" } else { "project" })?;
        let fields = json!({"index":index,"flavor":FLAVORS[0],"writer":op});
        require(q.send("writer-start", fields.clone())?["started"] == true)?;
        let held_until = Instant::now()
            + if op == "add" {
                Duration::from_secs(8)
            } else {
                Duration::from_millis(180)
            };
        let busy = loop {
            let row = q.send("writer-poll", json!({}))?;
            require(row["writer"] == op && row["index"] == index && snapshot(&root)? == before)?;
            if row["writerState"] == "busy" {
                break true;
            }
            require(row["writerState"] == "pending")?;
            if Instant::now() >= held_until {
                require(op != "add")?;
                break false;
            }
            std::thread::sleep(Duration::from_millis(90));
        };
        drop(lease);
        if busy {
            require(
                snapshot(&root)? == before && q.send("writer-start", fields)?["started"] == true,
            )?;
        }
        let deadline = Instant::now() + Duration::from_secs(4);
        loop {
            let row = q.send("writer-poll", json!({}))?;
            require(row["writer"] == op && row["index"] == index)?;
            if row["writerState"] == "ok" {
                break;
            }
            require(row["writerState"] == "pending" && Instant::now() < deadline)?;
            std::thread::sleep(Duration::from_millis(25));
        }
        let server = name("writer");
        match op {
            "add" => target["mcpServers"][server.as_str()] = demo(&origin, "writer-add", true),
            "update" => {
                target["mcpServers"][server.as_str()] = demo(&origin, "writer-update", true)
            }
            "remove" => {
                target["mcpServers"]
                    .as_object_mut()
                    .ok_or("lockContract")?
                    .remove(&server)
                    .ok_or("lockContract")?;
            }
            "disable" => {
                let list = target["disabledServers"]
                    .as_array_mut()
                    .ok_or("lockContract")?;
                list.push(json!(server));
                list.sort_by(|a, b| a.as_str().cmp(&b.as_str()));
            }
            _ => return fail(),
        }
        require(normalized(&root.join(FILES[index]))? == target)?;
        let after = snapshot(&root)?;
        require((0..6).all(|i| i == index || before[i] == after[i]))?;
    }
    require(q.send("finish", json!({}))?["finished"] == true && q.owned.alive())?;
    require(
        loaded(pid, &runtime_path)? == live
            && FileIdentity::capture(&live)?.digest() == observed_native.digest(),
    )?;
    q.owned.stop()?;
    // A queued connection indicates unexpected session startup. A successful
    // fixture does not establish a general egress firewall.
    require(
        listener
            .accept()
            .is_err_and(|e| e.kind() == std::io::ErrorKind::WouldBlock),
    )?;
    Receipt::from_owned_probe(
        actual,
        Evidence {
            user_scope: true,
            project_scope: true,
            discovery_user: true,
            discovery_project: true,
            writer: true,
            cleanup: true,
        },
    )
}
