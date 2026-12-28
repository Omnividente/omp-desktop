//! Private, short-lived OMP capability-probe supervisor. This entry point
//! runs before Tauri and owns only the synthetic stock process tree. It is
//! not a general launcher, service, network sandbox or terminal manager.
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    ffi::OsStr,
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const FLAG: &str = "--omp-desktop-contract-child";
const SCHEMA: u32 = 1;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(3);
const ACTIVE_TIMEOUT: Duration = Duration::from_secs(95);
const CLEANUP_TIMEOUT: Duration = Duration::from_secs(8);
const POLL: Duration = Duration::from_millis(15);
const LAUNCH_FILE: &str = "child-launch.json";
const OWNED_FILE: &str = "child-owned.json";
const STOP_FILE: &str = "child-stop.json";
const CLEANUP_FILE: &str = "child-cleanup.json";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Launch {
    schema: u32,
    nonce: String,
    parent_pid: u32,
    program: String,
    args: Vec<String>,
    env: BTreeMap<String, String>,
    cwd: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Stop {
    schema: u32,
    nonce: String,
    pid: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OwnedReceipt<'a> {
    schema: u32,
    nonce: &'a str,
    pid: u32,
    helper_pid: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CleanupReceipt<'a> {
    schema: u32,
    nonce: &'a str,
    pid: u32,
    helper_pid: u32,
    cleanup: bool,
}

fn reject() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidInput,
        "invalid private contract child request",
    )
}

fn require(condition: bool) -> io::Result<()> {
    if condition {
        Ok(())
    } else {
        Err(reject())
    }
}

fn nonce_valid(nonce: &str) -> bool {
    nonce.len() == 32
        && nonce
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn clean_text(value: &str) -> bool {
    !value.is_empty() && !value.chars().any(char::is_control)
}

fn canonical_local(path: &Path) -> io::Result<PathBuf> {
    require(path.is_absolute())?;
    let canonical = path.canonicalize()?;
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        require(matches!(
            canonical.components().next(),
            Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::VerbatimDisk(_))
        ))?;
        Ok(crate::sessions::normalize_windows_verbatim_path(canonical))
    }
    #[cfg(not(windows))]
    Ok(canonical)
}

fn ordinary_path(path: &Path) -> PathBuf {
    crate::sessions::normalize_windows_verbatim_path(path.to_owned())
}

fn plain_metadata(path: &Path, directory: bool) -> io::Result<fs::Metadata> {
    let meta = fs::symlink_metadata(path)?;
    require(if directory {
        meta.is_dir()
    } else {
        meta.is_file()
    })?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Never follow a user-controlled junction/reparse point.
        require(meta.file_attributes() & 0x400 == 0)?;
    }
    require(canonical_local(path)? == ordinary_path(path))?;
    Ok(meta)
}

fn private_root(root: &Path) -> io::Result<()> {
    let name = root
        .file_name()
        .and_then(OsStr::to_str)
        .ok_or_else(reject)?;
    let suffix = name.strip_prefix("omp-contract-").ok_or_else(reject)?;
    require(
        suffix.len() >= 6
            && suffix.len() <= 64
            && suffix
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_')),
    )?;
    let meta = plain_metadata(root, true)?;
    require(canonical_local(root)? == root)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // Parent creates and hardens a new, owner-only temporary root.
        require(meta.mode() & 0o077 == 0 && meta.uid() == unsafe { libc::geteuid() })?;
    }
    #[cfg(not(unix))]
    let _ = meta;
    Ok(())
}

fn read_small(path: &Path, max: usize) -> io::Result<Vec<u8>> {
    let meta = plain_metadata(path, false)?;
    require(meta.len() <= max as u64)?;
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(max as u64 + 1)
        .read_to_end(&mut bytes)?;
    require(bytes.len() <= max)?;
    plain_metadata(path, false)?;
    Ok(bytes)
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> io::Result<T> {
    serde_json::from_slice(&read_small(path, 64 * 1024)?).map_err(|_| reject())
}

fn absent(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(false),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(true),
        Err(error) => Err(error),
    }
}

fn publish(root: &Path, name: &str, value: &impl Serialize) -> io::Result<()> {
    let output = root.join(name);
    let temp = root.join(format!(".child-{:032x}.tmp", rand::random::<u128>()));
    let result = (|| {
        let mut options = fs::OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp)?;
        file.write_all(&serde_json::to_vec(value).map_err(|_| reject())?)?;
        file.sync_all()?;
        drop(file);
        // No replace, no partial receipt, no stale positive proof.
        fs::hard_link(&temp, &output)
    })();
    let _ = fs::remove_file(temp);
    result
}

fn read_handshake(nonce: &str) -> io::Result<()> {
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    let reader = std::thread::Builder::new()
        .name("contract-child-handshake".into())
        .spawn(move || {
            let mut bytes = Vec::new();
            let result = io::stdin().lock().take(34).read_to_end(&mut bytes);
            let _ = send.send(result.map(|_| bytes));
        })?;
    let bytes = receive
        .recv_timeout(HANDSHAKE_TIMEOUT)
        .map_err(|_| reject())??;
    reader.join().map_err(|_| reject())?;
    require(bytes == format!("{nonce}\n").as_bytes())
}

fn path_text(path: &Path) -> io::Result<String> {
    path.to_str()
        .filter(|value| clean_text(value))
        .map(str::to_owned)
        .ok_or_else(reject)
}

fn validate_origin(origin: &str) -> bool {
    origin
        .strip_prefix("http://127.0.0.1:")
        .and_then(|tail| tail.strip_suffix('/'))
        .filter(|port| !port.is_empty() && port.bytes().all(|byte| byte.is_ascii_digit()))
        .and_then(|port| port.parse::<u16>().ok())
        .is_some_and(|port| port != 0)
}

fn validate_environment(root: &Path, launch: &Launch) -> io::Result<()> {
    let home = root.join("home");
    let mut expected = BTreeMap::new();
    for key in ["HOME", "USERPROFILE"] {
        expected.insert(key.to_owned(), path_text(&home)?);
    }
    for key in ["TEMP", "TMP", "TMPDIR"] {
        expected.insert(key.to_owned(), path_text(&root.join("temp"))?);
    }
    for (key, sub) in [
        ("XDG_CONFIG_HOME", "config"),
        ("XDG_CACHE_HOME", "cache"),
        ("XDG_DATA_HOME", "data"),
        ("XDG_STATE_HOME", "state"),
        ("XDG_RUNTIME_DIR", "run"),
        ("APPDATA", "appdata"),
        ("LOCALAPPDATA", "localdata"),
        ("PI_NATIVES_DIR", "native"),
    ] {
        expected.insert(key.to_owned(), path_text(&home.join(sub))?);
    }
    expected.insert(
        "PI_CODING_AGENT_DIR".into(),
        path_text(&root.join("agent"))?,
    );
    expected.insert("PI_CONFIG_DIR".into(), ".omp".into());
    expected.insert("OMP_DESKTOP_CONTRACT_ROOT".into(), path_text(root)?);
    expected.insert("OMP_DESKTOP_CONTRACT_NONCE".into(), launch.nonce.clone());
    let origin = launch
        .env
        .get("OMP_DESKTOP_CONTRACT_ORIGIN")
        .ok_or_else(reject)?;
    require(validate_origin(origin))?;
    expected.insert("OMP_DESKTOP_CONTRACT_ORIGIN".into(), origin.clone());
    #[cfg(target_os = "linux")]
    expected.insert("PATH".into(), "/usr/bin:/bin".into());
    #[cfg(windows)]
    {
        let system = launch.env.get("SystemRoot").ok_or_else(reject)?;
        require(clean_text(system))?;
        let system_path = Path::new(system);
        let canonical_system = canonical_local(system_path)?;
        require(canonical_system.is_dir())?;
        expected.insert("SystemRoot".into(), system.clone());
        expected.insert("PATH".into(), path_text(&system_path.join("System32"))?);
        let home = path_text(&home)?;
        require(home.as_bytes().get(1) == Some(&b':') && home.as_bytes()[0].is_ascii_alphabetic())?;
        expected.insert("HOMEDRIVE".into(), home[..2].to_owned());
        expected.insert("HOMEPATH".into(), home[2..].to_owned());
        for key in ["WINDIR", "COMSPEC", "SYSTEMDRIVE", "PATHEXT"] {
            if let Some(value) = launch.env.get(key) {
                require(clean_text(value))?;
                match key {
                    "WINDIR" => require(canonical_local(Path::new(value))? == canonical_system)?,
                    "COMSPEC" => require(
                        canonical_local(Path::new(value))?
                            == canonical_local(&system_path.join("System32/cmd.exe"))?,
                    )?,
                    "SYSTEMDRIVE" => {
                        let drive = canonical_system.to_str().ok_or_else(reject)?;
                        require(
                            drive
                                .get(..2)
                                .is_some_and(|disk| disk.eq_ignore_ascii_case(value)),
                        )?;
                    }
                    "PATHEXT" => require(value.split(';').all(|extension| {
                        extension.is_empty()
                            || extension.strip_prefix('.').is_some_and(|rest| {
                                !rest.is_empty()
                                    && rest.len() <= 16
                                    && rest.bytes().all(|byte| byte.is_ascii_alphanumeric())
                            })
                    }))?,
                    _ => return Err(reject()),
                }
                expected.insert(key.to_owned(), value.clone());
            }
        }
    }
    require(launch.env == expected)
}

fn validate_installed_program(root: &Path, launch: &Launch) -> io::Result<usize> {
    require(clean_text(&launch.program))?;
    let program = Path::new(&launch.program);
    let meta = plain_metadata(program, false)?;
    require(!canonical_local(program)?.starts_with(root))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        require(meta.permissions().mode() & 0o111 != 0)?;
    }
    #[cfg(not(unix))]
    let _ = meta;
    let mut header = [0; 4];
    fs::File::open(program)?.read_exact(&mut header)?;
    #[cfg(target_os = "linux")]
    require(header == *b"\x7fELF")?;
    #[cfg(windows)]
    require(header.starts_with(b"MZ"))?;
    let offset = if launch.args.first().is_some_and(|arg| arg == "--no-install") {
        let script = Path::new(launch.args.get(1).ok_or_else(reject)?);
        plain_metadata(script, false)?;
        require(
            !canonical_local(script)?.starts_with(root)
                && script.file_name() == Some(OsStr::new("cli.js"))
                && script.parent().and_then(Path::file_name) == Some(OsStr::new("dist")),
        )?;
        let manifest = script
            .parent()
            .and_then(Path::parent)
            .ok_or_else(reject)?
            .join("package.json");
        let value: serde_json::Value = read_json(&manifest)?;
        require(
            value["name"] == "@oh-my-pi/pi-coding-agent" && value["bin"]["omp"] == "dist/cli.js",
        )?;
        2
    } else {
        0
    };
    Ok(offset)
}

fn validate_launch(root: &Path, launch: &Launch) -> io::Result<()> {
    require(
        launch.schema == SCHEMA
            && nonce_valid(&launch.nonce)
            && read_small(&root.join("marker"), 32)? == launch.nonce.as_bytes()
            && launch.parent_pid > 1
            && launch.parent_pid != std::process::id()
            && launch.args.iter().all(|arg| clean_text(arg))
            && launch.cwd == path_text(&root.join("neutral"))?,
    )?;
    validate_environment(root, launch)?;
    let offset = validate_installed_program(root, launch)?;
    let extension = path_text(&root.join("stock-extension.mjs"))?;
    let project = path_text(&root.join("project"))?;
    let expected = [
        "--mode",
        "rpc",
        "--offline",
        "--no-session",
        "--no-extensions",
        "--no-skills",
        "--only-mcp",
        "omp-desktop-cap-probe-order",
        "--trusted-extension",
        &extension,
        "--cwd",
        &project,
    ];
    require(
        launch.args.len() == offset + expected.len()
            && launch.args[offset..]
                .iter()
                .map(String::as_str)
                .eq(expected),
    )?;
    for relative in [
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
        "project",
        "project/.omp",
    ] {
        plain_metadata(&root.join(relative), true)?;
    }
    for relative in [
        "stock-extension.mjs",
        "probe-core.mjs",
        "agent/config.yml",
        "agent/mcp.json",
        "agent/.mcp.json",
        "project/.omp/config.yml",
        "project/.omp/mcp.json",
        "project/.omp/.mcp.json",
        "project/mcp.json",
        "project/.mcp.json",
    ] {
        let meta = plain_metadata(&root.join(relative), false)?;
        require(meta.len() <= 1024 * 1024)?;
    }
    require(fs::read_dir(root.join("exchange"))?.next().is_none())?;
    for filename in [OWNED_FILE, STOP_FILE, CLEANUP_FILE] {
        require(absent(&root.join(filename))?)?;
    }
    Ok(())
}

fn explicit_stop(root: &Path, nonce: &str, pid: u32) -> io::Result<bool> {
    let path = root.join(STOP_FILE);
    if absent(&path)? {
        return Ok(false);
    }
    let stop: Stop = read_json(&path)?;
    require(stop.schema == SCHEMA && stop.nonce == nonce && stop.pid == pid)?;
    Ok(true)
}

// No positive receipt for early exit, invalid stop, missing parent or timeout.
fn wait_for_stop(
    root: &Path,
    nonce: &str,
    pid: u32,
    deadline: Instant,
    mut parent_alive: impl FnMut() -> bool,
    mut stock_alive: impl FnMut() -> bool,
) -> io::Result<()> {
    loop {
        require(Instant::now() < deadline && parent_alive() && stock_alive())?;
        if explicit_stop(root, nonce, pid)? {
            require(parent_alive() && stock_alive())?;
            return Ok(());
        }
        std::thread::sleep(POLL);
    }
}

#[cfg(any(windows, target_os = "linux"))]
fn run(root: &Path) -> io::Result<()> {
    private_root(root)?;
    let launch: Launch = read_json(&root.join(LAUNCH_FILE))?;
    let parent = platform::Parent::open(launch.parent_pid)?;
    require(nonce_valid(&launch.nonce))?;
    read_handshake(&launch.nonce)?;
    require(parent.alive())?;
    validate_launch(root, &launch)?;
    #[cfg(windows)]
    crate::secrets::set_private_directory_permissions(root).map_err(|_| reject())?;
    platform::prepare()?;
    require(parent.alive())?;
    let mut stock = platform::Stock::spawn(&launch)?;
    let pid = stock.pid();
    let deadline = Instant::now() + ACTIVE_TIMEOUT;
    let observed = (|| {
        require(pid != 0 && parent.alive() && stock.alive())?;
        publish(
            root,
            OWNED_FILE,
            &OwnedReceipt {
                schema: SCHEMA,
                nonce: &launch.nonce,
                pid,
                helper_pid: std::process::id(),
            },
        )?;
        wait_for_stop(
            root,
            &launch.nonce,
            pid,
            deadline,
            || parent.alive(),
            || stock.alive(),
        )
    })();
    // Always clean our actual descendants, even on invalid/early stop,
    // agent crash, lost parent, or a failed receipt publication.
    let cleaned = stock.cleanup();
    observed?;
    cleaned?;
    require(parent.alive())?;
    publish(
        root,
        CLEANUP_FILE,
        &CleanupReceipt {
            schema: SCHEMA,
            nonce: &launch.nonce,
            pid,
            helper_pid: std::process::id(),
            cleanup: true,
        },
    )
}

// Must be called before any Tauri setup/single-instance handling. A malformed
// private invocation exits nonzero rather than launching a desktop window.
pub fn run_private_cli() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    if args.next()? != OsStr::new(FLAG) {
        return None;
    }
    let result = (|| {
        let root = PathBuf::from(args.next().ok_or_else(reject)?);
        require(args.next().is_none())?;
        #[cfg(any(windows, target_os = "linux"))]
        return run(&root);
        #[cfg(not(any(windows, target_os = "linux")))]
        {
            let _ = root;
            Err(reject())
        }
    })();
    Some(if result.is_ok() { 0 } else { 1 })
}

#[cfg(target_os = "linux")]
mod platform {
    use super::*;
    use std::{
        collections::BTreeSet,
        os::unix::{fs::MetadataExt, process::CommandExt},
        process::{Child, Command, Stdio},
    };

    pub(super) struct Parent {
        pid: u32,
    }

    impl Parent {
        pub(super) fn open(pid: u32) -> io::Result<Self> {
            require(unsafe { libc::getppid() } == pid as libc::pid_t && pid > 1)?;
            let image = PathBuf::from(format!("/proc/{pid}/exe"));
            let own = Path::new("/proc/self/exe");
            let parent_meta = fs::metadata(&image)?;
            let own_meta = fs::metadata(own)?;
            require(
                image.canonicalize()? == own.canonicalize()?
                    && parent_meta.dev() == own_meta.dev()
                    && parent_meta.ino() == own_meta.ino(),
            )?;
            let parent = Self { pid };
            require(parent.alive())?;
            Ok(parent)
        }

        pub(super) fn alive(&self) -> bool {
            // The actual parent relation changes on parent death; it
            // cannot be regained merely by reusing the numeric PID.
            (unsafe { libc::getppid() }) == self.pid as libc::pid_t
        }
    }

    // Only this dedicated helper is a subreaper. Never set process-wide
    // subreaper state in the main Desktop or signal any unrelated group.
    pub(super) fn prepare() -> io::Result<()> {
        let mut action: libc::sigaction = unsafe { std::mem::zeroed() };
        action.sa_sigaction = libc::SIG_DFL;
        // A caller may have inherited SIG_IGN/SA_NOCLDWAIT. Explicitly
        // disable auto-reaping: direct children retain their PID until
        // this sole reaper consumes their wait status.
        if unsafe {
            libc::sigemptyset(&mut action.sa_mask) != 0
                || libc::sigaction(libc::SIGCHLD, &action, std::ptr::null_mut()) != 0
                || libc::prctl(
                    libc::PR_SET_CHILD_SUBREAPER,
                    1 as libc::c_ulong,
                    0 as libc::c_ulong,
                    0 as libc::c_ulong,
                    0 as libc::c_ulong,
                ) != 0
        } {
            return Err(io::Error::last_os_error());
        }
        let mut observed: libc::c_int = 0;
        if unsafe {
            libc::prctl(
                libc::PR_GET_CHILD_SUBREAPER,
                &mut observed as *mut libc::c_int,
                0 as libc::c_ulong,
                0 as libc::c_ulong,
                0 as libc::c_ulong,
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
        require(observed == 1 && direct_children()?.is_empty() && !reap_exited()?)
    }

    // Wait only on this helper's children. ECHILD, rather than a process
    // group's root exit or a sampled process list, is the success witness.
    // Once every descendant chain has been reparented to this subreaper
    // and reaped, no live owned chain can remain.
    fn reap_exited() -> io::Result<bool> {
        loop {
            let got = unsafe { libc::waitpid(-1, std::ptr::null_mut(), libc::WNOHANG) };
            if got > 0 {
                continue;
            }
            if got == 0 {
                return Ok(true);
            }
            let error = io::Error::last_os_error();
            match error.raw_os_error() {
                Some(libc::EINTR) => continue,
                Some(libc::ECHILD) => return Ok(false),
                _ => return Err(error),
            }
        }
    }

    fn direct_children() -> io::Result<BTreeSet<libc::pid_t>> {
        let mut ids = BTreeSet::new();
        let mut observed = false;
        let mut unavailable = false;
        // children is thread-specific in procfs and optional at kernel
        // build time. Prefer the helper's own task files when available.
        for task in fs::read_dir("/proc/self/task")? {
            let path = task?.path().join("children");
            let file = match fs::File::open(path) {
                Ok(file) => {
                    observed = true;
                    file
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    unavailable = true;
                    continue;
                }
                Err(error) => return Err(error),
            };
            let mut list = Vec::new();
            file.take(256 * 1024 + 1).read_to_end(&mut list)?;
            require(list.len() <= 256 * 1024)?;
            let text = std::str::from_utf8(&list).map_err(|_| reject())?;
            for word in text.split_ascii_whitespace() {
                let pid: libc::pid_t = word.parse().map_err(|_| reject())?;
                require(pid > 1 && pid as u32 != std::process::id())?;
                ids.insert(pid);
            }
        }
        if !observed || unavailable {
            // Kernels without CONFIG_CHECKPOINT_RESTORE omit children.
            // Do not mistake absence for an empty child set.
            ids.extend(metadata_children()?);
        }
        Ok(ids)
    }

    fn metadata_children() -> io::Result<BTreeSet<libc::pid_t>> {
        let mut ids = BTreeSet::new();
        // Metadata-only fallback: numeric proc entries, one PPID field.
        // No names, command lines or user profile inspection determine
        // membership. Never signal without the direct-child recheck.
        for (index, entry) in fs::read_dir("/proc")?.enumerate() {
            require(index < 131_072)?;
            let Ok(entry) = entry else { continue };
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let Ok(pid) = name.parse::<libc::pid_t>() else {
                continue;
            };
            if pid > 1 && pid as u32 != std::process::id() && still_child(pid).unwrap_or(false) {
                ids.insert(pid);
            }
        }
        Ok(ids)
    }

    #[cfg(test)]
    pub(super) fn fallback_children_for_test() -> io::Result<BTreeSet<libc::pid_t>> {
        metadata_children()
    }

    fn still_child(pid: libc::pid_t) -> io::Result<bool> {
        let stat = fs::read(format!("/proc/{pid}/stat"))?;
        // comm can contain spaces, ')' and non-UTF8. Only parse the
        // numeric PPID after the last ')', not the process name.
        let end = stat
            .iter()
            .rposition(|byte| *byte == b')')
            .ok_or_else(reject)?;
        let text = std::str::from_utf8(&stat[end + 1..]).map_err(|_| reject())?;
        let ppid: u32 = text
            .split_ascii_whitespace()
            .nth(1)
            .ok_or_else(reject)?
            .parse()
            .map_err(|_| reject())?;
        Ok(ppid == std::process::id())
    }

    fn drain_owned(deadline: Instant) -> io::Result<()> {
        loop {
            if !reap_exited()? {
                return Ok(());
            }
            // The live direct-child snapshot is only a way to send
            // SIGKILL; no reaping occurs between enumeration and kill.
            // A PID belonging to one of our direct children therefore
            // cannot be reused in this interval. A detached grandchild
            // is adopted when its parent exits, and gets the same sweep.
            if let Ok(ids) = direct_children() {
                for pid in ids {
                    if Instant::now() >= deadline {
                        return Err(io::Error::new(
                            io::ErrorKind::TimedOut,
                            "owned child cleanup",
                        ));
                    }
                    if still_child(pid).unwrap_or(false) {
                        // Retrying on the next sweep covers exit races,
                        // interrupted procfs reads, or a concurrent fork.
                        unsafe {
                            libc::kill(pid, libc::SIGKILL);
                        }
                    }
                }
            }
            if Instant::now() >= deadline {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "owned child cleanup",
                ));
            }
            std::thread::sleep(POLL);
        }
    }

    pub(super) struct Stock {
        child: Child,
        attempted: bool,
    }

    impl Stock {
        pub(super) fn spawn(launch: &Launch) -> io::Result<Self> {
            let mut command = Command::new(&launch.program);
            command
                .args(&launch.args)
                .env_clear()
                .envs(&launch.env)
                .current_dir(&launch.cwd)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .process_group(0);
            let owner = unsafe { libc::getpid() };
            // Root-process mitigation if this helper is externally killed.
            // The subreaper sweep, not PDEATHSIG, handles all descendants.
            unsafe {
                command.pre_exec(move || {
                    if libc::prctl(
                        libc::PR_SET_PDEATHSIG,
                        libc::SIGKILL as libc::c_ulong,
                        0 as libc::c_ulong,
                        0 as libc::c_ulong,
                        0 as libc::c_ulong,
                    ) != 0
                    {
                        return Err(io::Error::last_os_error());
                    }
                    if libc::getppid() != owner {
                        return Err(io::Error::from_raw_os_error(libc::ECHILD));
                    }
                    Ok(())
                });
            }
            match command.spawn() {
                Ok(child) => Ok(Self {
                    child,
                    attempted: false,
                }),
                Err(error) => {
                    let _ = drain_owned(Instant::now() + CLEANUP_TIMEOUT);
                    Err(error)
                }
            }
        }

        pub(super) fn pid(&self) -> u32 {
            self.child.id()
        }

        pub(super) fn alive(&mut self) -> bool {
            !self.attempted && matches!(self.child.try_wait(), Ok(None))
        }

        pub(super) fn cleanup(&mut self) -> io::Result<()> {
            require(!self.attempted)?;
            self.attempted = true;
            // Do not call Child::wait after waitpid(-1) has reaped it.
            drain_owned(Instant::now() + CLEANUP_TIMEOUT)
        }
    }

    impl Drop for Stock {
        fn drop(&mut self) {
            if !self.attempted {
                let _ = self.cleanup();
            }
        }
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::{
        ffi::OsString,
        mem::size_of,
        os::windows::{
            ffi::OsStringExt,
            io::{AsRawHandle, FromRawHandle, OwnedHandle},
        },
        ptr,
    };
    use windows_sys::Win32::{
        Foundation::{
            FILETIME, GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
            WAIT_TIMEOUT,
        },
        Security::SECURITY_ATTRIBUTES,
        Storage::FileSystem::{
            CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
        },
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
                TH32CS_SNAPPROCESS,
            },
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, IsProcessInJob,
                JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation,
                QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
                JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            },
            Threading::{
                CreateProcessW, DeleteProcThreadAttributeList, GetCurrentProcess, GetProcessTimes,
                InitializeProcThreadAttributeList, OpenProcess, QueryFullProcessImageNameW,
                ResumeThread, TerminateProcess, UpdateProcThreadAttribute, WaitForSingleObject,
                CREATE_NO_WINDOW, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT,
                EXTENDED_STARTUPINFO_PRESENT, LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION,
                PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST, STARTF_USESTDHANDLES, STARTUPINFOEXW,
            },
        },
    };

    fn raw(handle: &OwnedHandle) -> HANDLE {
        handle.as_raw_handle().cast()
    }

    fn owned(handle: HANDLE) -> io::Result<OwnedHandle> {
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { OwnedHandle::from_raw_handle(handle.cast()) })
    }

    fn parent_pid(pid: u32) -> io::Result<u32> {
        let snapshot = owned(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) })?;
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        if unsafe { Process32FirstW(raw(&snapshot), &mut entry) } == 0 {
            return Err(io::Error::last_os_error());
        }
        loop {
            if entry.th32ProcessID == pid {
                return Ok(entry.th32ParentProcessID);
            }
            if unsafe { Process32NextW(raw(&snapshot), &mut entry) } == 0 {
                return Err(io::Error::last_os_error());
            }
        }
    }

    fn created(handle: HANDLE) -> io::Result<u64> {
        let mut creation = FILETIME::default();
        let mut exit = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        if unsafe { GetProcessTimes(handle, &mut creation, &mut exit, &mut kernel, &mut user) } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok((u64::from(creation.dwHighDateTime) << 32) | u64::from(creation.dwLowDateTime))
    }

    fn image(handle: HANDLE) -> io::Result<PathBuf> {
        let mut data = vec![0u16; 32768];
        let mut len = data.len() as u32;
        if unsafe { QueryFullProcessImageNameW(handle, 0, data.as_mut_ptr(), &mut len) } == 0
            || len == 0
            || len as usize > data.len()
        {
            return Err(io::Error::last_os_error());
        }
        data.truncate(len as usize);
        Ok(PathBuf::from(OsString::from_wide(&data)))
    }

    pub(super) struct Parent {
        handle: OwnedHandle,
    }

    impl Parent {
        pub(super) fn open(pid: u32) -> io::Result<Self> {
            require(pid > 1 && parent_pid(std::process::id())? == pid)?;
            let handle = owned(unsafe {
                OpenProcess(
                    PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                    0,
                    pid,
                )
            })?;
            // A ToolHelp PID is not an identity. Hold the live process
            // handle, require the same Desktop image and older creation
            // time, and recheck the actual parent relationship.
            require(
                created(raw(&handle))? < created(unsafe { GetCurrentProcess() })?
                    && canonical_local(&image(raw(&handle))?)?
                        == canonical_local(&std::env::current_exe()?)?
                    && parent_pid(std::process::id())? == pid,
            )?;
            let parent = Self { handle };
            require(parent.alive())?;
            Ok(parent)
        }

        pub(super) fn alive(&self) -> bool {
            (unsafe { WaitForSingleObject(raw(&self.handle), 0) }) == WAIT_TIMEOUT
        }
    }

    pub(super) fn prepare() -> io::Result<()> {
        // The parent assigned this helper to its outer kill-on-close Job
        // before writing the stdin handshake. Never launch outside a Job.
        let mut contained = 0;
        if unsafe { IsProcessInJob(GetCurrentProcess(), ptr::null_mut(), &mut contained) } == 0 {
            return Err(io::Error::last_os_error());
        }
        require(contained != 0)
    }

    struct Job {
        handle: OwnedHandle,
    }

    impl Job {
        fn new() -> io::Result<Self> {
            let handle = owned(unsafe { CreateJobObjectW(ptr::null(), ptr::null()) })?;
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            // No breakaway or silent-breakaway permission. Closing this
            // helper-owned handle is a backstop, not cleanup evidence.
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if unsafe {
                SetInformationJobObject(
                    raw(&handle),
                    JobObjectExtendedLimitInformation,
                    (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(Self { handle })
        }

        fn active(&self) -> io::Result<u32> {
            let mut accounting = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
            if unsafe {
                QueryInformationJobObject(
                    raw(&self.handle),
                    JobObjectBasicAccountingInformation,
                    (&mut accounting as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                    size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                    ptr::null_mut(),
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(accounting.ActiveProcesses)
        }
    }

    struct Attributes {
        storage: Vec<usize>,
    }

    impl Attributes {
        fn with_handles(handles: &[HANDLE]) -> io::Result<Self> {
            let mut bytes = 0;
            // Windows documents the first call as a required-size probe.
            let initial =
                unsafe { InitializeProcThreadAttributeList(ptr::null_mut(), 1, 0, &mut bytes) };
            require(initial == 0 && bytes > 0 && bytes <= 1024 * 1024)?;
            let mut storage = vec![0usize; bytes.div_ceil(size_of::<usize>())];
            let list = storage.as_mut_ptr().cast();
            if unsafe { InitializeProcThreadAttributeList(list, 1, 0, &mut bytes) } == 0 {
                return Err(io::Error::last_os_error());
            }
            let mut attributes = Self { storage };
            // The HANDLE_LIST points to the still-live array and NUL
            // handle until CreateProcessW returns.
            if unsafe {
                UpdateProcThreadAttribute(
                    attributes.list(),
                    0,
                    PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                    handles.as_ptr().cast(),
                    std::mem::size_of_val(handles),
                    ptr::null_mut(),
                    ptr::null(),
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(attributes)
        }

        fn list(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
            self.storage.as_mut_ptr().cast()
        }
    }

    impl Drop for Attributes {
        fn drop(&mut self) {
            unsafe {
                DeleteProcThreadAttributeList(self.list());
            }
        }
    }

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain([0]).collect()
    }

    // Always use an explicit application name and quote every argument
    // for the Windows argv decoder. No shell, command concatenation,
    // percent expansion or executable-search ambiguity.
    fn quote(out: &mut String, argument: &str) {
        out.push('"');
        let mut slashes = 0;
        for ch in argument.chars() {
            if ch == '\\' {
                slashes += 1;
            } else {
                if ch == '"' {
                    out.extend(std::iter::repeat_n('\\', slashes * 2 + 1));
                } else {
                    out.extend(std::iter::repeat_n('\\', slashes));
                }
                slashes = 0;
                out.push(ch);
            }
        }
        out.extend(std::iter::repeat_n('\\', slashes * 2));
        out.push('"');
    }

    fn command_line(launch: &Launch) -> io::Result<Vec<u16>> {
        let mut line = String::new();
        quote(&mut line, &launch.program);
        for argument in &launch.args {
            line.push(' ');
            quote(&mut line, argument);
        }
        let line = wide(&line);
        require(line.len() <= 32767 && !line[..line.len() - 1].contains(&0))?;
        Ok(line)
    }

    fn environment(env: &BTreeMap<String, String>) -> io::Result<Vec<u16>> {
        let mut pairs: Vec<_> = env.iter().collect();
        pairs.sort_by_key(|(key, _)| key.to_ascii_uppercase());
        let mut result = Vec::new();
        let mut previous = None;
        for (key, value) in pairs {
            let folded = key.to_ascii_uppercase();
            require(
                previous.as_ref() != Some(&folded)
                    && clean_text(key)
                    && !key.contains('=')
                    && !value.contains('\0'),
            )?;
            previous = Some(folded);
            result.extend(format!("{key}={value}").encode_utf16());
            result.push(0);
        }
        if result.is_empty() {
            result.push(0);
        }
        result.push(0);
        require(result.len() <= 32767)?;
        Ok(result)
    }

    fn inheritable_null() -> io::Result<OwnedHandle> {
        let security = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: ptr::null_mut(),
            bInheritHandle: 1,
        };
        owned(unsafe {
            CreateFileW(
                wide("NUL").as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                &security,
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                ptr::null_mut(),
            )
        })
    }

    // Own the suspended process from the first successful CreateProcessW.
    // On any assignment/resume failure, kill it before releasing ownership.
    struct Paused {
        process: Option<OwnedHandle>,
        thread: OwnedHandle,
        pid: u32,
    }

    fn terminate_suspended(process: &OwnedHandle) {
        unsafe {
            TerminateProcess(raw(process), 1);
            WaitForSingleObject(raw(process), CLEANUP_TIMEOUT.as_millis() as u32);
        }
    }

    impl Paused {
        fn create(launch: &Launch) -> io::Result<Self> {
            let null = inheritable_null()?;
            let handles = [raw(&null)];
            let mut attributes = Attributes::with_handles(&handles)?;
            let mut startup = STARTUPINFOEXW::default();
            startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
            startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            startup.StartupInfo.hStdInput = raw(&null);
            startup.StartupInfo.hStdOutput = raw(&null);
            startup.StartupInfo.hStdError = raw(&null);
            startup.lpAttributeList = attributes.list();
            let mut process = PROCESS_INFORMATION::default();
            let app = wide(&launch.program);
            let mut line = command_line(launch)?;
            let cwd = wide(&launch.cwd);
            let env = environment(&launch.env)?;
            // Restrict inheritance to the one NUL handle. In particular
            // the parent's handshake pipe and either Job are not inherited.
            if unsafe {
                CreateProcessW(
                    app.as_ptr(),
                    line.as_mut_ptr(),
                    ptr::null(),
                    ptr::null(),
                    1,
                    CREATE_SUSPENDED
                        | CREATE_NO_WINDOW
                        | CREATE_UNICODE_ENVIRONMENT
                        | EXTENDED_STARTUPINFO_PRESENT,
                    env.as_ptr().cast(),
                    cwd.as_ptr(),
                    &startup.StartupInfo,
                    &mut process,
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            let process_handle = owned(process.hProcess);
            let thread_handle = owned(process.hThread);
            match (process_handle, thread_handle) {
                (Ok(process_handle), Ok(thread)) => {
                    let paused = Self {
                        process: Some(process_handle),
                        thread,
                        pid: process.dwProcessId,
                    };
                    require(paused.pid != 0)?;
                    Ok(paused)
                }
                (Ok(process_handle), Err(error)) => {
                    terminate_suspended(&process_handle);
                    Err(error)
                }
                (Err(error), _) => Err(error),
            }
        }

        fn start(mut self, job: Job) -> io::Result<Stock> {
            let process = self.process.as_ref().ok_or_else(reject)?;
            // The child has not executed a single user-mode instruction.
            // No CREATE_BREAKAWAY_FROM_JOB: nested Jobs must succeed or
            // the suspended process is terminated and no receipt published.
            if unsafe { AssignProcessToJobObject(raw(&job.handle), raw(process)) } == 0 {
                return Err(io::Error::last_os_error());
            }
            let previous = unsafe { ResumeThread(raw(&self.thread)) };
            require(previous == 1)?;
            let process = self.process.take().ok_or_else(reject)?;
            Ok(Stock {
                process,
                job,
                pid: self.pid,
                attempted: false,
            })
        }
    }

    impl Drop for Paused {
        fn drop(&mut self) {
            if let Some(process) = &self.process {
                terminate_suspended(process);
            }
        }
    }

    pub(super) struct Stock {
        process: OwnedHandle,
        job: Job,
        pid: u32,
        attempted: bool,
    }

    impl Stock {
        pub(super) fn spawn(launch: &Launch) -> io::Result<Self> {
            let job = Job::new()?;
            Paused::create(launch)?.start(job)
        }

        pub(super) fn pid(&self) -> u32 {
            self.pid
        }

        pub(super) fn alive(&mut self) -> bool {
            !self.attempted
                && (unsafe { WaitForSingleObject(raw(&self.process), 0) }) == WAIT_TIMEOUT
        }

        pub(super) fn cleanup(&mut self) -> io::Result<()> {
            require(!self.attempted)?;
            self.attempted = true;
            let deadline = Instant::now() + CLEANUP_TIMEOUT;
            if unsafe { TerminateJobObject(raw(&self.job.handle), 1) } == 0
                && self.job.active()? != 0
            {
                return Err(io::Error::last_os_error());
            }
            loop {
                // Root exit is not cleanup: detached descendants stay
                // inside this exact non-breakaway Job. Verify both count
                // zero and the original root handle signalled.
                let state = unsafe { WaitForSingleObject(raw(&self.process), 0) };
                if self.job.active()? == 0 && state == WAIT_OBJECT_0 {
                    return Ok(());
                }
                require(state == WAIT_OBJECT_0 || state == WAIT_TIMEOUT)?;
                if Instant::now() >= deadline {
                    return Err(io::Error::new(io::ErrorKind::TimedOut, "owned Job cleanup"));
                }
                std::thread::sleep(POLL);
            }
        }

        #[cfg(test)]
        pub(super) fn active(&self) -> io::Result<u32> {
            self.job.active()
        }
    }

    impl Drop for Stock {
        fn drop(&mut self) {
            if !self.attempted {
                let _ = self.cleanup();
            }
            // Job handle close is the final backstop on failure.
        }
    }
    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn windows_argv_and_environment_are_exact_and_bounded() {
            for (argument, expected) in [
                ("plain", r#""plain""#),
                ("a b", r#""a b""#),
                (r"a\b\", r#""a\b\\""#),
                (r#"a"b"#, r#""a\"b""#),
                ("", r#""""#),
            ] {
                let mut out = String::new();
                quote(&mut out, argument);
                assert_eq!(out, expected);
            }
            let env = BTreeMap::from([("z".into(), "2".into()), ("a".into(), "1".into())]);
            assert_eq!(
                environment(&env).unwrap(),
                "a=1\0z=2\0\0".encode_utf16().collect::<Vec<_>>()
            );
            let duplicates = BTreeMap::from([("A".into(), "1".into()), ("a".into(), "2".into())]);
            assert!(environment(&duplicates).is_err());
        }

        #[test]
        fn suspended_root_cannot_run_before_job_assignment() {
            let dir = tempfile::Builder::new()
                .prefix("omp-contract-")
                .tempdir()
                .unwrap();
            let root = canonical_local(dir.path()).unwrap();
            let launch = super::super::tests::fixture_launch(&root, "wait");
            let paused = Paused::create(&launch).unwrap();
            // The unassigned child remains suspended even when the
            // fixture's first action is an immediate file publication.
            std::thread::sleep(Duration::from_millis(100));
            assert!(!root.join("ready").exists());
            drop(paused);
            assert!(!root.join("ready").exists());

            let mut stock = Paused::create(&launch)
                .unwrap()
                .start(Job::new().unwrap())
                .unwrap();
            let end = Instant::now() + Duration::from_secs(5);
            while !root.join("ready").is_file() {
                assert!(Instant::now() < end);
                std::thread::sleep(POLL);
            }
            assert!(stock.active().unwrap() > 0);
            stock.cleanup().unwrap();
            assert_eq!(stock.active().unwrap(), 0);
        }
    }
}

#[cfg(all(test, any(windows, target_os = "linux")))]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    const TEST_MODE: &str = "OMP_DESKTOP_OWNED_CHILD_TEST_MODE";
    const TEST_ROOT: &str = "OMP_DESKTOP_OWNED_CHILD_TEST_ROOT";
    const TEST_PARENT: &str = "OMP_DESKTOP_OWNED_CHILD_TEST_PARENT";
    const ROOT_TEST: &str = "contract_child::tests::owned_fixture_process";
    const SUPERVISOR_TEST: &str = "contract_child::tests::owned_fixture_supervisor";

    fn fixture_nonce() -> String {
        format!("{:032x}", rand::random::<u128>())
    }

    fn test_directory() -> tempfile::TempDir {
        tempfile::Builder::new()
            .prefix("omp-contract-")
            .tempdir()
            .unwrap()
    }

    fn wait_until(test: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut test = test;
        while !test() {
            assert!(Instant::now() < deadline, "synthetic fixture timeout");
            std::thread::sleep(POLL);
        }
    }

    fn fixture_program() -> String {
        path_text(&std::env::current_exe().unwrap().canonicalize().unwrap()).unwrap()
    }

    pub(super) fn fixture_launch(root: &Path, mode: &str) -> Launch {
        #[allow(unused_mut)]
        let mut env = BTreeMap::from([
            (TEST_MODE.to_owned(), mode.to_owned()),
            (TEST_ROOT.to_owned(), path_text(root).unwrap()),
        ]);
        #[cfg(windows)]
        if let Ok(system_root) = std::env::var("SystemRoot") {
            env.insert("SystemRoot".into(), system_root);
        }
        Launch {
            schema: SCHEMA,
            nonce: fixture_nonce(),
            parent_pid: std::process::id(),
            program: fixture_program(),
            args: ["--ignored", "--exact", ROOT_TEST, "--nocapture"]
                .into_iter()
                .map(str::to_owned)
                .collect(),
            env,
            cwd: path_text(root).unwrap(),
        }
    }

    // Test-only process modes. These do not pass through the production
    // request validator and no test command or env key is accepted by the
    // real helper protocol.
    #[test]
    #[ignore]
    #[allow(clippy::zombie_processes)] // The detached test child is reaped by the supervisor.
    fn owned_fixture_process() {
        let Ok(mode) = std::env::var(TEST_MODE) else {
            return;
        };
        let root = PathBuf::from(std::env::var_os(TEST_ROOT).unwrap());
        match mode.as_str() {
            "exit" => {}
            "wait" => {
                publish(&root, "ready", &std::process::id()).unwrap();
                // The supervisor must terminate this process. A finite
                // backstop prevents test-only leaks on unexpected failure.
                std::thread::sleep(Duration::from_secs(30));
            }
            "detach" => {
                let launch = fixture_launch(&root, "wait");
                let mut command = Command::new(&launch.program);
                command
                    .args(&launch.args)
                    .env_clear()
                    .envs(&launch.env)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null());
                #[cfg(unix)]
                unsafe {
                    use std::os::unix::process::CommandExt;
                    command.pre_exec(|| {
                        if libc::setsid() < 0 {
                            Err(io::Error::last_os_error())
                        } else {
                            Ok(())
                        }
                    });
                }
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    use windows_sys::Win32::System::Threading::{
                        CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW,
                    };
                    command.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
                }
                let detached = command.spawn().unwrap();
                wait_until(|| root.join("ready").is_file());
                assert_eq!(
                    fs::read_to_string(root.join("ready")).unwrap(),
                    detached.id().to_string()
                );
                // Exit the root without reaping the running detached child.
                // The Linux subreaper / Windows Job must retain ownership.
                drop(detached);
            }
            _ => panic!("unexpected synthetic fixture mode"),
        }
    }

    #[test]
    #[ignore]
    fn owned_fixture_supervisor() {
        let Ok(mode) = std::env::var(TEST_MODE) else {
            return;
        };
        let root = PathBuf::from(std::env::var_os(TEST_ROOT).unwrap());
        let pid = std::env::var(TEST_PARENT).unwrap().parse::<u32>().unwrap();
        let parent = platform::Parent::open(pid).unwrap();
        assert!(parent.alive());
        assert!(platform::Parent::open(std::process::id()).is_err());
        #[cfg(target_os = "linux")]
        platform::prepare().unwrap();
        // Windows fixture supervisors test the inner Job directly, even
        // when cargo itself was not assigned to a Job by a parent.
        let launch = fixture_launch(&root, &mode);
        let mut stock = platform::Stock::spawn(&launch).unwrap();
        if mode == "detach" {
            wait_until(|| root.join("ready").is_file());
            wait_until(|| !stock.alive());
            let detached = fs::read_to_string(root.join("ready"))
                .unwrap()
                .parse::<u32>()
                .unwrap();
            assert_ne!(detached, stock.pid());
            #[cfg(target_os = "linux")]
            assert!(platform::fallback_children_for_test()
                .unwrap()
                .contains(&(detached as libc::pid_t)));
            #[cfg(windows)]
            assert!(stock.active().unwrap() > 0);
        } else {
            wait_until(|| !stock.alive());
        }
        stock.cleanup().unwrap();
        #[cfg(windows)]
        assert_eq!(stock.active().unwrap(), 0);
        #[cfg(target_os = "linux")]
        {
            // The test supervisor is the dedicated subreaper and has no
            // other children. ECHILD is the actual kernel reap witness.
            assert_eq!(
                unsafe { libc::waitpid(-1, std::ptr::null_mut(), libc::WNOHANG) },
                -1
            );
            assert_eq!(
                io::Error::last_os_error().raw_os_error(),
                Some(libc::ECHILD)
            );
        }
    }

    #[test]
    fn owned_tree_drains_after_root_exit_even_when_child_detached() {
        for mode in ["exit", "detach"] {
            let dir = test_directory();
            let root = canonical_local(dir.path()).unwrap();
            // The test-only subprocess applies subreaper state in its own
            // process, never in the concurrent Rust test runner.
            let result = Command::new(fixture_program())
                .args(["--ignored", "--exact", SUPERVISOR_TEST, "--nocapture"])
                .env(TEST_MODE, mode)
                .env(TEST_ROOT, &root)
                .env(TEST_PARENT, std::process::id().to_string())
                .output()
                .unwrap();
            assert!(
                result.status.success(),
                "synthetic supervisor: {} {}",
                String::from_utf8_lossy(&result.stdout),
                String::from_utf8_lossy(&result.stderr)
            );
        }
    }

    #[test]
    fn timeout_parent_loss_root_exit_and_invalid_stop_never_succeed() {
        let dir = test_directory();
        // Match the actual parent launch contract, not the raw temp alias.
        let root = canonical_local(dir.path()).unwrap();
        let nonce = fixture_nonce();
        let nonce = nonce.as_str();
        let pid = 123;
        let deadline = || Instant::now() + Duration::from_secs(1);
        assert!(wait_for_stop(&root, nonce, pid, Instant::now(), || true, || true).is_err());
        assert!(wait_for_stop(&root, nonce, pid, deadline(), || false, || true).is_err());
        assert!(wait_for_stop(&root, nonce, pid, deadline(), || true, || false).is_err());
        let stop = root.join(STOP_FILE);
        fs::write(
            &stop,
            serde_json::json!({"schema":1,"nonce":nonce,"pid":pid+1}).to_string(),
        )
        .unwrap();
        assert!(wait_for_stop(&root, nonce, pid, deadline(), || true, || true).is_err());
        fs::remove_file(&stop).unwrap();
        publish(
            &root,
            STOP_FILE,
            &serde_json::json!({"schema":1,"nonce":nonce,"pid":pid}),
        )
        .unwrap();
        assert!(explicit_stop(&root, nonce, pid).unwrap());
        let mut alive_calls = 0;
        assert!(wait_for_stop(
            &root,
            nonce,
            pid,
            deadline(),
            || true,
            || {
                alive_calls += 1;
                alive_calls == 1
            },
        )
        .is_err());
        assert_eq!(alive_calls, 2);
        alive_calls = 0;
        wait_for_stop(
            &root,
            nonce,
            pid,
            deadline(),
            || true,
            || {
                alive_calls += 1;
                true
            },
        )
        .unwrap();
        assert_eq!(alive_calls, 2);
    }

    fn synthetic_request(root: &Path) -> Launch {
        let home = root.join("home");
        let project = root.join("project");
        let agent = root.join("agent");
        for relative in [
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
            fs::create_dir_all(root.join(relative)).unwrap();
        }
        for relative in [
            "stock-extension.mjs",
            "probe-core.mjs",
            "agent/config.yml",
            "agent/mcp.json",
            "agent/.mcp.json",
            "project/.omp/config.yml",
            "project/.omp/mcp.json",
            "project/.omp/.mcp.json",
            "project/mcp.json",
            "project/.mcp.json",
        ] {
            fs::write(root.join(relative), b"synthetic").unwrap();
        }
        let nonce = fixture_nonce();
        fs::write(root.join("marker"), &nonce).unwrap();
        let mut env = BTreeMap::new();
        for key in ["HOME", "USERPROFILE"] {
            env.insert(key.into(), path_text(&home).unwrap());
        }
        for key in ["TEMP", "TMP", "TMPDIR"] {
            env.insert(key.into(), path_text(&root.join("temp")).unwrap());
        }
        for (key, sub) in [
            ("XDG_CONFIG_HOME", "config"),
            ("XDG_CACHE_HOME", "cache"),
            ("XDG_DATA_HOME", "data"),
            ("XDG_STATE_HOME", "state"),
            ("XDG_RUNTIME_DIR", "run"),
            ("APPDATA", "appdata"),
            ("LOCALAPPDATA", "localdata"),
            ("PI_NATIVES_DIR", "native"),
        ] {
            env.insert(key.into(), path_text(&home.join(sub)).unwrap());
        }
        env.insert("PI_CODING_AGENT_DIR".into(), path_text(&agent).unwrap());
        env.insert("PI_CONFIG_DIR".into(), ".omp".into());
        env.insert("OMP_DESKTOP_CONTRACT_ROOT".into(), path_text(root).unwrap());
        env.insert("OMP_DESKTOP_CONTRACT_NONCE".into(), nonce.clone());
        env.insert(
            "OMP_DESKTOP_CONTRACT_ORIGIN".into(),
            "http://127.0.0.1:12345/".into(),
        );
        #[cfg(target_os = "linux")]
        env.insert("PATH".into(), "/usr/bin:/bin".into());
        #[cfg(windows)]
        {
            let system = std::env::var("SystemRoot").unwrap();
            env.insert(
                "PATH".into(),
                path_text(&Path::new(&system).join("System32")).unwrap(),
            );
            env.insert("SystemRoot".into(), system);
            let home = path_text(&home).unwrap();
            env.insert("HOMEDRIVE".into(), home[..2].to_owned());
            env.insert("HOMEPATH".into(), home[2..].to_owned());
        }
        let extension = path_text(&root.join("stock-extension.mjs")).unwrap();
        let project = path_text(&project).unwrap();
        Launch {
            schema: SCHEMA,
            nonce,
            parent_pid: std::process::id().saturating_add(1),
            program: fixture_program(),
            args: [
                "--mode",
                "rpc",
                "--offline",
                "--no-session",
                "--no-extensions",
                "--no-skills",
                "--only-mcp",
                "omp-desktop-cap-probe-order",
                "--trusted-extension",
                &extension,
                "--cwd",
                &project,
            ]
            .into_iter()
            .map(str::to_owned)
            .collect(),
            env,
            cwd: path_text(&root.join("neutral")).unwrap(),
        }
    }

    #[test]
    fn fixture_request_allows_only_fixed_private_paths_environment_and_args() {
        let dir = test_directory();
        let root = canonical_local(dir.path()).unwrap();
        let mut request = synthetic_request(&root);
        assert!(validate_launch(&root, &request).is_ok());
        request.env.insert("API_KEY".into(), "synthetic".into());
        assert!(validate_launch(&root, &request).is_err());
        request.env.remove("API_KEY");
        request.args.push("--help".into());
        assert!(validate_launch(&root, &request).is_err());
        request.args.pop();
        let original = request.cwd.clone();
        request.cwd = path_text(&root).unwrap();
        assert!(validate_launch(&root, &request).is_err());
        request.cwd = original;
        fs::write(root.join(STOP_FILE), b"stale").unwrap();
        assert!(validate_launch(&root, &request).is_err());
        fs::remove_file(root.join(STOP_FILE)).unwrap();
        fs::write(root.join("marker"), b"invalid").unwrap();
        assert!(validate_launch(&root, &request).is_err());
        assert!(!validate_origin("http://127.0.0.1:0/"));
        assert!(!validate_origin("http://10.0.0.1:12345/"));
        request.nonce.replace_range(..1, "A");
        assert!(!nonce_valid(&request.nonce));
    }
}
