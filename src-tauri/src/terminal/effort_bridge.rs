//! Private per-PTY control channel for the bundled OMP extension.
//! Never routes through the PTY, a provider, a user extension directory or TCP.
use portable_pty::CommandBuilder;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const EXTENSION: &[u8] = include_bytes!("../../resources/session-effort.ts");
const EXTENSION_CORE: &[u8] = include_bytes!("../../resources/session-effort-core.mjs");
const MAX_FRAME: usize = 16 * 1024;
const WAIT: Duration = Duration::from_millis(650);
const MODEL_WAIT: Duration = Duration::from_secs(12);
const MAX_SAFE_INT: u64 = 9_007_199_254_740_991;

pub(super) fn fixed_level(level: &str) -> bool {
    matches!(
        level,
        "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "persistent"
    )
}
pub(super) fn supports_version(version: &str) -> bool {
    crate::update::parse_version(version)
        .is_some_and(|v| v.major == 19 && v >= semver::Version::new(19, 8, 14))
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum SelectionBlock {
    Compaction,
    Retry,
    Approval,
    Transition,
    Paused,
    Policy,
    Fallback,
    Journal,
    Unsupported,
    Busy,
    Clear,
}

// Serde's default enum decoder also accepts {"compaction": null}. Only an
// explicit string or null is valid here: the renderer may defer a selection.
fn selection_block<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<SelectionBlock>, D::Error> {
    use serde::de::IntoDeserializer;
    #[derive(Deserialize)]
    #[serde(transparent)]
    struct Name<'a>(#[serde(borrow)] std::borrow::Cow<'a, str>);

    Option::<Name>::deserialize(deserializer)?
        .map(|name| SelectionBlock::deserialize(name.0.as_ref().into_deserializer()))
        .transpose()
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuntimeEffort {
    pub runtime_generation: u64,
    pub selection_revision: u64,
    pub session_id: String,
    pub session_path: Option<String>,
    pub provider: String,
    pub model_id: String,
    pub effective_level: Option<String>,
    pub configured_level: Option<String>,
    pub supported_levels: Vec<String>,
    pub can_set: bool,
    pub can_set_model: bool,
    // Both keys are required even when their value is null.
    #[serde(deserialize_with = "selection_block")]
    pub effort_block: Option<SelectionBlock>,
    #[serde(deserialize_with = "selection_block")]
    pub model_block: Option<SelectionBlock>,
    pub clear_pending: bool,
}
impl RuntimeEffort {
    fn valid(&self) -> bool {
        (1..=MAX_SAFE_INT).contains(&self.runtime_generation)
            && self.selection_revision <= MAX_SAFE_INT
            && self.can_set == self.effort_block.is_none()
            && self.can_set_model == self.model_block.is_none()
            && valid_text(&self.session_id, 256)
            && self
                .session_path
                .as_ref()
                .is_none_or(|s| valid_text(s, 8192))
            && [&self.provider, &self.model_id]
                .iter()
                .all(|s| valid_text(s, 1024))
            && self.effective_level.as_deref().is_none_or(fixed_level)
            && self.configured_level.as_deref().is_none_or(|s| {
                s == "auto" || (fixed_level(s) && self.effective_level.as_deref() == Some(s))
            })
            && self.supported_levels.len() <= 8
            && self
                .supported_levels
                .iter()
                .enumerate()
                .all(|(i, s)| fixed_level(s) && !self.supported_levels[..i].contains(s))
            && (!self.can_set || !self.supported_levels.is_empty())
            && (!self.clear_pending || !self.can_set_model)
    }
}
#[derive(Serialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
pub(super) enum Change {
    Effort {
        level: String,
    },
    Model {
        next_provider: String,
        next_model_id: String,
    },
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EffortTarget {
    pub runtime_generation: u64,
    pub selection_revision: u64,
    pub session_id: String,
    pub session_path: Option<String>,
    pub provider: String,
    pub model_id: String,
    #[serde(flatten)]
    pub change: Change,
}
impl EffortTarget {
    fn same_session(&self, state: &RuntimeEffort) -> bool {
        self.runtime_generation == state.runtime_generation
            && self.session_id == state.session_id
            && self.session_path == state.session_path
    }
    fn same_model(&self, state: &RuntimeEffort) -> bool {
        self.provider == state.provider && self.model_id == state.model_id
    }
    fn allowed_by(&self, state: &RuntimeEffort) -> bool {
        // Identity and supported levels are already validated on receipt.
        self.same_session(state)
            && self.same_model(state)
            && self.selection_revision == state.selection_revision
            && match &self.change {
                Change::Effort { level } => state.can_set && state.supported_levels.contains(level),
                Change::Model {
                    next_provider,
                    next_model_id,
                } => {
                    state.can_set_model
                        && valid_text(next_provider, 1024)
                        && valid_text(next_model_id, 1024)
                }
            }
    }
    fn confirmed_by(&self, state: &RuntimeEffort) -> bool {
        self.same_session(state)
            && match &self.change {
                Change::Effort { level } => {
                    self.same_model(state)
                        && state.configured_level.as_ref() == Some(level)
                        && state.effective_level.as_ref() == Some(level)
                }
                Change::Model {
                    next_provider,
                    next_model_id,
                } => state.provider == *next_provider && state.model_id == *next_model_id,
            }
    }
}
fn valid_text(value: &str, max: usize) -> bool {
    !value.is_empty() && value.len() <= max && !value.chars().any(char::is_control)
}
/// Only already verified, host-owned binding and authenticated runtime paths.
/// No path received from a renderer is resolved, opened or canonicalized.
pub(super) fn verified_path_matches(bound: Option<&str>, runtime: Option<&str>) -> bool {
    bound.is_none_or(|b| {
        runtime.is_some_and(|r| {
            if b == r {
                return true;
            }
            #[cfg(windows)]
            {
                // Pure lexical spelling conversion of the two independently obtained
                // paths, not filesystem/network alias discovery. Preserve case.
                fn normalize(s: &str) -> String {
                    if let Some(t) = s.strip_prefix(r"\\?\UNC\") {
                        format!(r"\\{t}").replace('\\', "/")
                    } else {
                        s.strip_prefix(r"\\?\").unwrap_or(s).replace('\\', "/")
                    }
                }
                normalize(b) == normalize(r)
            }
            #[cfg(not(windows))]
            {
                false
            }
        })
    })
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    id: u64,
    ok: bool,
    #[serde(default)]
    busy: bool,
    state: Option<RuntimeEffort>,
}
#[derive(Serialize)]
struct Request<'a> {
    id: u64,
    token: &'a str,
    deadline: u64,
    op: &'static str,
    target: Option<&'a EffortTarget>,
}

struct PrivateFiles {
    dir: PathBuf,
}
impl PrivateFiles {
    fn create() -> io::Result<Self> {
        let dir = std::env::temp_dir().join(format!("omp-effort-{}", random_hex()));
        #[cfg(unix)]
        let mut builder = fs::DirBuilder::new();
        #[cfg(not(unix))]
        let builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&dir)?;
        let this = Self { dir };
        crate::sessions::harden_private_directory(&this.dir)?;
        this.write_resource("session-effort.ts", EXTENSION)?;
        this.write_resource("session-effort-core.mjs", EXTENSION_CORE)?;
        Ok(this)
    }

    fn write_resource(&self, name: &str, bytes: &[u8]) -> io::Result<()> {
        let file = self.dir.join(name);
        let mut options = fs::OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut handle = options.open(&file)?;
        crate::sessions::harden_private_file(&file)?;
        handle.write_all(bytes)?;
        handle.flush()
    }
}
impl Drop for PrivateFiles {
    fn drop(&mut self) {
        let _ = fs::remove_file(self.dir.join("session-effort.ts"));
        let _ = fs::remove_file(self.dir.join("session-effort-core.mjs"));
        #[cfg(unix)]
        let _ = fs::remove_file(self.dir.join("control"));
        let _ = fs::remove_dir(&self.dir);
    }
}
fn random_hex() -> String {
    use std::fmt::Write as _;
    rand::random::<[u8; 16]>()
        .iter()
        .fold(String::with_capacity(32), |mut out, n| {
            let _ = write!(out, "{n:02x}");
            out
        })
}

pub(super) struct EffortBridge {
    io: Mutex<Option<Channel>>,
    token: String,
    mutation: AtomicBool,
    #[cfg(windows)]
    peer_authority: Option<platform::PeerAuthority>,
    // Drop the socket/pipe before deleting its private extension resource.
    _files: PrivateFiles,
}
struct Channel {
    transport: platform::Transport,
    seq: u64,
    deferred_reply: Option<u64>,
    input: Vec<u8>,
    last: Option<RuntimeEffort>,
}
pub(super) struct EffortMutation(std::sync::Arc<EffortBridge>);
impl Drop for EffortMutation {
    fn drop(&mut self) {
        self.0.mutation.store(false, Ordering::Release);
    }
}
impl EffortBridge {
    pub(super) fn create(command: &mut CommandBuilder) -> io::Result<Self> {
        let files = PrivateFiles::create()?;
        let (transport, endpoint) = platform::Transport::create(&files.dir)?;
        let token = random_hex();
        let extension = files.dir.join("session-effort.ts");
        command.arg("--extension");
        command.arg(extension.as_os_str());
        command.env("OMP_DESKTOP_EFFORT_ENDPOINT", endpoint);
        command.env("OMP_DESKTOP_EFFORT_TOKEN", &token);
        Ok(Self {
            _files: files,
            token,
            mutation: AtomicBool::new(false),
            #[cfg(windows)]
            peer_authority: None,
            io: Mutex::new(Some(Channel {
                transport,
                seq: 0,
                deferred_reply: None,
                input: Vec::new(),
                last: None,
            })),
        })
    }
    #[cfg(target_os = "linux")]
    pub(super) fn bind_linux_owner(mut self, pid: Option<u32>) -> Self {
        // The child already has --extension in argv. On kernels without pidfd
        // retire only the listener; keep its files alive until the child exits.
        let channel = self.io.get_mut().expect("unpublished effort bridge");
        if let Some(io) = channel {
            if !pid.is_some_and(|pid| io.transport.bind_owner(pid).is_ok()) {
                *channel = None;
            }
        }
        self
    }
    #[cfg(test)]
    pub(super) fn fixture(command: &mut CommandBuilder) -> Self {
        let bridge = Self::create(command).unwrap();
        #[cfg(target_os = "linux")]
        let bridge = bridge.bind_linux_owner(Some(std::process::id()));
        bridge
    }
    #[cfg(windows)]
    pub(super) fn bind_windows_owner(&mut self, pid: u32, job: &super::WindowsJobObject) -> bool {
        match platform::PeerAuthority::create(pid, job.0) {
            Ok(authority) => {
                self.peer_authority = Some(authority);
                true
            }
            Err(_) => {
                self.peer_authority = None;
                // Setup precedes Arc publication, so this cannot race a request.
                if let Ok(channel) = self.io.get_mut() {
                    *channel = None;
                }
                false
            }
        }
    }
    pub(super) fn mutating(&self) -> bool {
        self.mutation.load(Ordering::Acquire)
    }
    pub(super) fn begin_mutation(self: &std::sync::Arc<Self>) -> Option<EffortMutation> {
        self.mutation
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| EffortMutation(self.clone()))
    }
    pub(super) fn request(
        &self,
        pid: u32,
        target: Option<&EffortTarget>,
        bound: Option<&str>,
    ) -> io::Result<Option<RuntimeEffort>> {
        // A setter may wait for one in-flight GET on its own channel only.
        // A poll never waits behind another operation.
        let mut lock = if target.is_some() {
            self.io.lock().map_err(|_| error())?
        } else {
            self.io.try_lock().map_err(|e| match e {
                std::sync::TryLockError::WouldBlock => io::ErrorKind::WouldBlock.into(),
                std::sync::TryLockError::Poisoned(_) => error(),
            })?
        };
        let channel = lock.as_mut().ok_or_else(error)?;
        if let Some(target) = target {
            // Untrusted renderer data is compared literally against the last
            // authenticated state before any write, not resolved in the FS.
            if !channel.last.as_ref().is_some_and(|s| {
                target.allowed_by(s) && verified_path_matches(bound, s.session_path.as_deref())
            }) {
                return Ok(None);
            }
        }
        let verify = |transport: &mut platform::Transport| {
            #[cfg(windows)]
            {
                transport.connect(pid, self.peer_authority.as_ref())
            }
            #[cfg(not(windows))]
            {
                transport.connect(pid)
            }
        };
        match verify(&mut channel.transport) {
            Ok(false) => return Ok(None),
            Err(e) => {
                if !channel.relisten(&e) {
                    *lock = None;
                }
                return Err(error());
            }
            Ok(true) => {}
        }
        // Any fully written request may still have a response in flight.
        // Drain ONLY that known ID, without sending a new frame or blocking.
        if let Some(id) = channel.deferred_reply {
            match channel.receive(id, None) {
                Ok(Some(_)) => channel.deferred_reply = None,
                Ok(None) => return Err(io::ErrorKind::WouldBlock.into()),
                Err(e) => {
                    if !channel.relisten(&e) {
                        *lock = None;
                    }
                    return Err(error());
                }
            }
        }
        match channel.exchange(&self.token, target, verify) {
            Ok(Some(reply)) => {
                let state = reply
                    .ok
                    .then_some(reply.state)
                    .flatten()
                    .filter(|s| verified_path_matches(bound, s.session_path.as_deref()))
                    .filter(|s| target.is_none_or(|t| t.confirmed_by(s)));
                channel.last = state.clone();
                if target.is_none() && reply.busy {
                    return Err(io::ErrorKind::WouldBlock.into());
                }
                Ok(state)
            }
            Ok(None) => {
                // No further mutation until a fresh GET after the late reply.
                // Never replay the setter or publish its late result.
                channel.last = None;
                channel.deferred_reply = Some(channel.seq);
                Err(io::ErrorKind::WouldBlock.into())
            }
            Err(e) if channel.relisten(&e) => Err(error()),
            // A framing error or partial write makes the connection unusable.
            Err(_) => {
                *lock = None;
                Err(error())
            }
        }
    }
}
fn error() -> io::Error {
    io::Error::other("session effort channel unavailable")
}
impl Channel {
    // Only an actual loss of the stream between frames is recoverable. Keep
    // sequence and peer identity, but never retry or authorize from old state.
    fn relisten(&mut self, e: &io::Error) -> bool {
        if !matches!(
            e.kind(),
            io::ErrorKind::BrokenPipe
                | io::ErrorKind::ConnectionReset
                | io::ErrorKind::ConnectionAborted
        ) || !self.input.is_empty()
        {
            return false;
        }
        self.last = None;
        self.deferred_reply = None;
        self.transport.relisten().is_ok()
    }
    fn exchange(
        &mut self,
        token: &str,
        target: Option<&EffortTarget>,
        verify: impl Fn(&mut platform::Transport) -> io::Result<bool>,
    ) -> io::Result<Option<Reply>> {
        self.seq = self
            .seq
            .checked_add(1)
            .filter(|n| *n <= MAX_SAFE_INT)
            .ok_or_else(error)?;
        let (op, wait) = match target.map(|t| &t.change) {
            None => ("get", WAIT),
            Some(Change::Effort { .. }) => ("set", WAIT),
            Some(Change::Model { .. }) => ("model", MODEL_WAIT),
        };
        let deadline = Instant::now() + wait;
        let expires = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| error())?
            .as_millis()
            + wait.as_millis();
        let req = Request {
            id: self.seq,
            token,
            deadline: expires.try_into().map_err(|_| error())?,
            op,
            target,
        };
        let mut bytes = serde_json::to_vec(&req).map_err(|_| error())?;
        bytes.push(b'\n');
        if bytes.len() > MAX_FRAME {
            return Err(error());
        }
        let mut tail = bytes.as_slice();
        while !tail.is_empty() {
            if Instant::now() >= deadline || !verify(&mut self.transport)? {
                return Err(error());
            }
            match self.transport.write(tail) {
                Ok(n) if n > 0 => tail = &tail[n..],
                Ok(_) => return Err(error()),
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(5))
                }
                Err(e) if tail.len() == bytes.len() => return Err(e),
                Err(_) => return Err(error()), // partial frame
            }
        }
        let reply = self.receive(self.seq, Some(deadline))?;
        if reply.is_some() && !verify(&mut self.transport)? {
            return Err(error());
        }
        Ok(reply)
    }
    fn receive(&mut self, id: u64, deadline: Option<Instant>) -> io::Result<Option<Reply>> {
        let mut chunk = [0; 4096];
        // At most a frame's worth of nonblocking drain reads per poll.
        let mut drain_reads = 0;
        loop {
            if let Some(pos) = self.input.iter().position(|b| *b == b'\n') {
                if pos + 1 != self.input.len() {
                    return Err(error());
                }
                let reply: Reply =
                    serde_json::from_slice(&self.input[..pos]).map_err(|_| error())?;
                self.input.clear();
                if reply.id != id
                    || reply.ok != reply.state.is_some()
                    || (reply.ok && reply.busy)
                    || reply.state.as_ref().is_some_and(|s| !s.valid())
                {
                    return Err(error());
                }
                return Ok(Some(reply));
            }
            if deadline.is_none() && drain_reads >= 16 {
                return Ok(None);
            }
            drain_reads += 1;
            loop {
                if deadline.is_some_and(|end| Instant::now() >= end) {
                    return Ok(None);
                }
                match self.transport.read(&mut chunk) {
                    Ok(0) => return Err(io::ErrorKind::BrokenPipe.into()),
                    Ok(n) => {
                        self.input.extend_from_slice(&chunk[..n]);
                        if self.input.len() > MAX_FRAME {
                            return Err(error());
                        }
                        break;
                    }
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                        if deadline.is_none() {
                            return Ok(None);
                        }
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    Err(e) => return Err(e),
                }
            }
        }
    }
}
#[cfg(target_os = "linux")]
mod platform {
    use super::*;
    use std::os::{
        fd::{AsRawFd, FromRawFd, OwnedFd},
        unix::{
            fs::PermissionsExt,
            net::{UnixListener, UnixStream},
        },
    };
    pub struct Transport {
        listener: UnixListener,
        stream: Option<UnixStream>,
        owner: Option<(u32, OwnedFd)>,
    }
    impl Transport {
        pub fn create(dir: &Path) -> io::Result<(Self, String)> {
            let path = dir.join("control");
            let listener = UnixListener::bind(&path)?;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
            listener.set_nonblocking(true)?;
            Ok((
                Self {
                    listener,
                    stream: None,
                    owner: None,
                },
                path.to_str().ok_or_else(error)?.to_owned(),
            ))
        }
        pub fn bind_owner(&mut self, pid: u32) -> io::Result<()> {
            if self.owner.is_some() {
                return Err(error());
            }
            let fd = unsafe { libc::syscall(libc::SYS_pidfd_open, pid, 0u32) };
            if fd < 0 {
                return Err(io::Error::last_os_error());
            }
            self.owner = Some((pid, unsafe { OwnedFd::from_raw_fd(fd as i32) }));
            self.check_peer(pid)
        }
        pub fn relisten(&mut self) -> io::Result<()> {
            self.stream = None;
            Ok(())
        }
        fn check_peer(&self, pid: u32) -> io::Result<()> {
            let (original, handle) = self.owner.as_ref().ok_or_else(error)?;
            let mut poll = libc::pollfd {
                fd: handle.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            // A pidfd stays bound to the original process even after PID reuse.
            if *original != pid || unsafe { libc::poll(&mut poll, 1, 0) } != 0 {
                return Err(error());
            }
            Ok(())
        }
        pub fn connect(&mut self, pid: u32) -> io::Result<bool> {
            self.check_peer(pid)?;
            if self.stream.is_some() {
                return Ok(true);
            }
            match self.listener.accept() {
                Ok((stream, _)) => {
                    let mut cred: libc::ucred = unsafe { std::mem::zeroed() };
                    let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
                    let verified = unsafe {
                        libc::getsockopt(
                            stream.as_raw_fd(),
                            libc::SOL_SOCKET,
                            libc::SO_PEERCRED,
                            (&mut cred as *mut libc::ucred).cast(),
                            &mut len,
                        )
                    } == 0
                        && len as usize == std::mem::size_of::<libc::ucred>()
                        && u32::try_from(cred.pid).ok() == Some(pid)
                        && cred.uid == unsafe { libc::geteuid() };
                    if !verified {
                        return Err(error());
                    }
                    self.check_peer(pid)?;
                    stream.set_nonblocking(true)?;
                    self.stream = Some(stream);
                    Ok(true)
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => Ok(false),
                Err(e) => Err(e),
            }
        }
    }
    impl Read for Transport {
        fn read(&mut self, b: &mut [u8]) -> io::Result<usize> {
            self.stream.as_mut().ok_or_else(error)?.read(b)
        }
    }
    impl Write for Transport {
        fn write(&mut self, b: &[u8]) -> io::Result<usize> {
            self.stream.as_mut().ok_or_else(error)?.write(b)
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::{ffi::c_void, ptr};
    use windows_sys::Win32::{
        Foundation::{
            CloseHandle, LocalFree, ERROR_BROKEN_PIPE, ERROR_NO_DATA, ERROR_PIPE_CONNECTED,
            ERROR_PIPE_LISTENING, ERROR_PIPE_NOT_CONNECTED, ERROR_SUCCESS, HANDLE,
            INVALID_HANDLE_VALUE,
        },
        Security::{
            Authorization::{
                SetEntriesInAclW, EXPLICIT_ACCESS_W, NO_MULTIPLE_TRUSTEE, SET_ACCESS,
                TRUSTEE_IS_SID, TRUSTEE_IS_USER, TRUSTEE_W,
            },
            InitializeSecurityDescriptor, SetSecurityDescriptorControl, SetSecurityDescriptorDacl,
            ACL, SECURITY_ATTRIBUTES, SECURITY_DESCRIPTOR, SE_DACL_PROTECTED,
        },
        Storage::FileSystem::{
            ReadFile, WriteFile, FILE_ALL_ACCESS, FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX,
        },
        System::Pipes::{
            ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, GetNamedPipeClientProcessId,
            PIPE_NOWAIT, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE,
        },
    };

    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::{DuplicateHandle, DUPLICATE_SAME_ACCESS, FILETIME, WAIT_TIMEOUT},
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
                TH32CS_SNAPPROCESS,
            },
            JobObjects::IsProcessInJob,
            Threading::{
                GetCurrentProcess, GetProcessId, GetProcessTimes, OpenProcess,
                QueryFullProcessImageNameW, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION,
            },
        },
    };
    // OMP's documented Windows TUI restart supervisor spawns the actual
    // interactive runtime as a direct child of the same executable.
    // The channel is not authorized by ancestry alone: keep a live handle to
    // the original launched root and a duplicate of its existing Desktop
    // Job object. Require direct parent + image + process age + membership.
    pub struct PeerAuthority {
        root: OwnedHandle,
        job: OwnedHandle,
        root_pid: u32,
        root_image: Vec<u16>,
        root_created: u64,
    }
    const SYNCHRONIZE_ACCESS: u32 = 0x0010_0000;
    fn process_handle(pid: u32) -> io::Result<OwnedHandle> {
        let handle = unsafe {
            OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE_ACCESS,
                0,
                pid,
            )
        };
        if handle.is_null() {
            return Err(error());
        }
        Ok(unsafe { OwnedHandle::from_raw_handle(handle.cast()) })
    }
    fn live(handle: &OwnedHandle) -> bool {
        (unsafe { WaitForSingleObject(handle.as_raw_handle().cast(), 0) }) == WAIT_TIMEOUT
    }
    fn in_job(handle: &OwnedHandle, job: &OwnedHandle) -> bool {
        let mut yes = 0;
        (unsafe {
            IsProcessInJob(
                handle.as_raw_handle().cast(),
                job.as_raw_handle().cast(),
                &mut yes,
            )
        }) != 0
            && yes != 0
    }
    fn image(handle: &OwnedHandle) -> io::Result<Vec<u16>> {
        let mut buf = vec![0u16; 32768];
        let mut len = buf.len() as u32;
        if unsafe {
            QueryFullProcessImageNameW(handle.as_raw_handle().cast(), 0, buf.as_mut_ptr(), &mut len)
        } == 0
            || len == 0
            || len as usize > buf.len()
        {
            return Err(error());
        }
        buf.truncate(len as usize);
        Ok(buf)
    }
    fn created(handle: &OwnedHandle) -> io::Result<u64> {
        let (mut creation, mut exit, mut kernel, mut user) = (
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
        );
        if unsafe {
            GetProcessTimes(
                handle.as_raw_handle().cast(),
                &mut creation,
                &mut exit,
                &mut kernel,
                &mut user,
            )
        } == 0
        {
            return Err(error());
        }
        Ok((u64::from(creation.dwHighDateTime) << 32) | u64::from(creation.dwLowDateTime))
    }
    fn parent_pid(pid: u32) -> Option<u32> {
        let raw = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if raw == INVALID_HANDLE_VALUE {
            return None;
        }
        let snapshot = unsafe { OwnedHandle::from_raw_handle(raw.cast()) };
        let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if unsafe { Process32FirstW(snapshot.as_raw_handle().cast(), &mut entry) } == 0 {
            return None;
        }
        loop {
            if entry.th32ProcessID == pid {
                return Some(entry.th32ParentProcessID);
            }
            if unsafe { Process32NextW(snapshot.as_raw_handle().cast(), &mut entry) } == 0 {
                return None;
            }
        }
    }
    impl PeerAuthority {
        pub fn create(pid: u32, raw_job: HANDLE) -> io::Result<Self> {
            let root = process_handle(pid)?;
            let mut duplicate = ptr::null_mut();
            if unsafe {
                DuplicateHandle(
                    GetCurrentProcess(),
                    raw_job,
                    GetCurrentProcess(),
                    &mut duplicate,
                    0,
                    0,
                    DUPLICATE_SAME_ACCESS,
                )
            } == 0
                || duplicate.is_null()
            {
                return Err(error());
            }
            let job = unsafe { OwnedHandle::from_raw_handle(duplicate.cast()) };
            if !live(&root)
                || !in_job(&root, &job)
                || unsafe { GetProcessId(root.as_raw_handle().cast()) } != pid
            {
                return Err(error());
            }
            let root_image = image(&root)?;
            let root_created = created(&root)?;
            Ok(Self {
                root,
                job,
                root_pid: pid,
                root_image,
                root_created,
            })
        }
        pub fn admit(&self, expected: u32, peer: u32) -> Option<AdmittedPeer> {
            if expected != self.root_pid || !live(&self.root) {
                return None;
            }
            let handle = process_handle(peer).ok()?;
            if !live(&handle)
                || !in_job(&handle, &self.job)
                || unsafe { GetProcessId(handle.as_raw_handle().cast()) } != peer
                || !image(&handle).is_ok_and(|path| path == self.root_image)
                || !created(&handle).is_ok_and(|time| time >= self.root_created)
                || (peer != self.root_pid && parent_pid(peer) != Some(self.root_pid))
                || !live(&self.root)
                || !live(&handle)
            {
                return None;
            }
            Some(AdmittedPeer { handle, pid: peer })
        }
        fn still_current(&self, expected: u32, peer: &AdmittedPeer) -> bool {
            expected == self.root_pid
                && live(&self.root)
                && in_job(&self.root, &self.job)
                && live(&peer.handle)
                && in_job(&peer.handle, &self.job)
                && unsafe { GetProcessId(self.root.as_raw_handle().cast()) } == self.root_pid
                && unsafe { GetProcessId(peer.handle.as_raw_handle().cast()) } == peer.pid
        }
        #[cfg(test)]
        pub fn verifies(&self, expected: u32, peer: u32) -> bool {
            self.admit(expected, peer).is_some()
        }
    }
    pub struct AdmittedPeer {
        handle: OwnedHandle,
        pid: u32,
    }
    struct Acl(*mut ACL);
    impl Drop for Acl {
        fn drop(&mut self) {
            unsafe {
                LocalFree(self.0.cast::<c_void>());
            }
        }
    }
    pub struct Transport {
        handle: HANDLE,
        admitted: Option<AdmittedPeer>,
        connected: bool,
    }
    // Unique non-inheritable HANDLE; all accesses are serialized by EffortBridge::io.
    unsafe impl Send for Transport {}
    impl Drop for Transport {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.handle);
            }
        }
    }
    impl Transport {
        pub fn create(_dir: &Path) -> io::Result<(Self, String)> {
            let name = format!(r"\\.\pipe\omp-desktop-effort-{}", random_hex());
            let wide: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
            let mut storage = Vec::new();
            let sid = crate::sessions::current_process_user_sid(&mut storage)?;
            let entry = EXPLICIT_ACCESS_W {
                grfAccessPermissions: FILE_ALL_ACCESS,
                grfAccessMode: SET_ACCESS,
                grfInheritance: 0,
                Trustee: TRUSTEE_W {
                    pMultipleTrustee: ptr::null_mut(),
                    MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                    TrusteeForm: TRUSTEE_IS_SID,
                    TrusteeType: TRUSTEE_IS_USER,
                    ptstrName: sid.cast(),
                },
            };
            let mut acl = ptr::null_mut();
            if unsafe { SetEntriesInAclW(1, &entry, ptr::null(), &mut acl) } != ERROR_SUCCESS
                || acl.is_null()
            {
                return Err(error());
            }
            let acl = Acl(acl);
            let mut sd: SECURITY_DESCRIPTOR = unsafe { std::mem::zeroed() };
            // SECURITY_DESCRIPTOR_REVISION is 1. Explicit DACL with current user's SID only.
            let descriptor: *mut c_void = (&mut sd as *mut SECURITY_DESCRIPTOR).cast();
            if unsafe { InitializeSecurityDescriptor(descriptor, 1) } == 0
                || unsafe { SetSecurityDescriptorDacl(descriptor, 1, acl.0, 0) } == 0
                || unsafe {
                    SetSecurityDescriptorControl(descriptor, SE_DACL_PROTECTED, SE_DACL_PROTECTED)
                } == 0
            {
                return Err(error());
            }
            let sa = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: descriptor,
                bInheritHandle: 0,
            };
            let handle = unsafe {
                CreateNamedPipeW(
                    wide.as_ptr(),
                    PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
                    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_NOWAIT | PIPE_REJECT_REMOTE_CLIENTS,
                    1,
                    MAX_FRAME as u32,
                    MAX_FRAME as u32,
                    0,
                    &sa,
                )
            };
            if handle == INVALID_HANDLE_VALUE {
                return Err(error());
            }
            Ok((
                Self {
                    handle,
                    admitted: None,
                    connected: false,
                },
                name,
            ))
        }
        pub fn relisten(&mut self) -> io::Result<()> {
            // Never replace the first instance or drop the admitted process handle.
            if unsafe { DisconnectNamedPipe(self.handle) } == 0 {
                return Err(error());
            }
            self.connected = false;
            // PIPE_NOWAIT: the first call after disconnect arms the listener.
            if unsafe { ConnectNamedPipe(self.handle, ptr::null_mut()) } == 0
                && !matches!(
                    io::Error::last_os_error().raw_os_error().map(|n| n as u32),
                    Some(ERROR_PIPE_LISTENING | ERROR_PIPE_CONNECTED)
                )
            {
                return Err(error());
            }
            Ok(())
        }
        pub fn connect(&mut self, pid: u32, authority: Option<&PeerAuthority>) -> io::Result<bool> {
            if let Some(admitted) = self.admitted.as_ref() {
                let valid = match authority {
                    Some(auth) => auth.still_current(pid, admitted),
                    #[cfg(test)]
                    None => pid == admitted.pid && live(&admitted.handle),
                    #[cfg(not(test))]
                    None => false,
                };
                if !valid {
                    return Err(error());
                }
            }
            if !self.connected {
                if unsafe { ConnectNamedPipe(self.handle, ptr::null_mut()) } != 0 {
                    return Ok(false);
                }
                match io::Error::last_os_error().raw_os_error().map(|n| n as u32) {
                    Some(ERROR_PIPE_LISTENING) => return Ok(false),
                    // The client closed before admission. Treat it as a lost
                    // stream so the channel clears its snapshot and rearms.
                    Some(ERROR_NO_DATA) => return Err(io::ErrorKind::BrokenPipe.into()),
                    Some(ERROR_PIPE_CONNECTED) => {}
                    _ => return Err(error()),
                }
            }
            let mut peer = 0;
            if unsafe { GetNamedPipeClientProcessId(self.handle, &mut peer) } == 0 {
                let code = io::Error::last_os_error().raw_os_error().map(|n| n as u32);
                if matches!(
                    code,
                    Some(ERROR_PIPE_NOT_CONNECTED | ERROR_BROKEN_PIPE | ERROR_NO_DATA)
                ) {
                    return Err(io::ErrorKind::BrokenPipe.into());
                }
                return Err(error());
            }
            if peer == 0 {
                return Err(error());
            }
            if let Some(original) = &self.admitted {
                if original.pid != peer {
                    return Err(error());
                }
                if self.connected {
                    return Ok(true);
                }
            }
            let admitted = match authority {
                Some(auth) => auth.admit(pid, peer),
                // Standalone test peers are not launched in Desktop Jobs.
                // This shortcut is not compiled into the product.
                #[cfg(test)]
                None if peer == pid => process_handle(peer)
                    .ok()
                    .filter(live)
                    .map(|handle| AdmittedPeer { handle, pid: peer }),
                _ => None,
            }
            .ok_or_else(error)?;
            self.connected = true;
            self.admitted = Some(admitted);
            Ok(true)
        }
    }
    fn io_result(ok: i32, count: u32, reading: bool) -> io::Result<usize> {
        if ok != 0 {
            return if count == 0 {
                Err(io::ErrorKind::WouldBlock.into())
            } else {
                Ok(count as usize)
            };
        }
        match io::Error::last_os_error().raw_os_error().map(|n| n as u32) {
            Some(ERROR_NO_DATA) if reading => Err(io::ErrorKind::WouldBlock.into()),
            Some(ERROR_NO_DATA | ERROR_BROKEN_PIPE | ERROR_PIPE_NOT_CONNECTED) => {
                Err(io::ErrorKind::BrokenPipe.into())
            }
            _ => Err(error()),
        }
    }
    impl Read for Transport {
        fn read(&mut self, b: &mut [u8]) -> io::Result<usize> {
            let mut n = 0;
            let ok = unsafe {
                ReadFile(
                    self.handle,
                    b.as_mut_ptr(),
                    b.len() as u32,
                    &mut n,
                    ptr::null_mut(),
                )
            };
            io_result(ok, n, true)
        }
    }
    impl Write for Transport {
        fn write(&mut self, b: &[u8]) -> io::Result<usize> {
            let mut n = 0;
            let ok = unsafe {
                WriteFile(
                    self.handle,
                    b.as_ptr(),
                    b.len() as u32,
                    &mut n,
                    ptr::null_mut(),
                )
            };
            io_result(ok, n, false)
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
}

#[cfg(not(any(target_os = "linux", windows)))]
mod platform {
    use super::*;
    pub struct Transport;
    impl Transport {
        pub fn create(_: &Path) -> io::Result<(Self, String)> {
            Err(error())
        }
        pub fn relisten(&mut self) -> io::Result<()> {
            Err(error())
        }
        pub fn connect(&mut self, _: u32) -> io::Result<bool> {
            Err(error())
        }
    }
    impl Read for Transport {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            Err(error())
        }
    }
    impl Write for Transport {
        fn write(&mut self, _: &[u8]) -> io::Result<usize> {
            Err(error())
        }
        fn flush(&mut self) -> io::Result<()> {
            Err(error())
        }
    }
}

#[cfg(all(test, any(target_os = "linux", windows)))]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader},
        thread,
    };
    trait Duplex: Read + Write + Send {}
    impl<T: Read + Write + Send> Duplex for T {}
    fn client(endpoint: &str) -> Box<dyn Duplex> {
        #[cfg(target_os = "linux")]
        {
            Box::new(std::os::unix::net::UnixStream::connect(endpoint).unwrap())
        }
        #[cfg(windows)]
        {
            Box::new(
                fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .open(endpoint)
                    .unwrap(),
            )
        }
    }
    fn connect_test(transport: &mut platform::Transport, pid: u32) -> io::Result<bool> {
        #[cfg(windows)]
        {
            transport.connect(pid, None)
        }
        #[cfg(not(windows))]
        {
            transport.connect(pid)
        }
    }
    fn state() -> RuntimeEffort {
        RuntimeEffort {
            runtime_generation: 1,
            selection_revision: 0,
            session_id: "fixture".into(),
            session_path: Some("/fixture/session".into()),
            provider: "fixture".into(),
            model_id: "model".into(),
            effective_level: Some("high".into()),
            configured_level: None,
            supported_levels: vec!["low".into(), "high".into()],
            can_set: true,
            can_set_model: true,
            effort_block: None,
            model_block: None,
            clear_pending: false,
        }
    }
    #[test]
    fn exact_capability_and_receipt_shape() {
        let mut sample = state();
        assert!(sample.valid());
        sample.clear_pending = true;
        assert!(!sample.valid());
        sample.can_set_model = false;
        sample.model_block = Some(SelectionBlock::Clear);
        assert!(sample.valid()); // synchronous effort can settle before an unconfirmed reset
        sample.can_set = false;
        sample.effort_block = Some(SelectionBlock::Busy);
        assert!(sample.valid());
        sample = state();
        sample.configured_level = Some("auto".into());
        assert!(sample.valid());
        sample.configured_level = Some("medium".into());
        assert!(!sample.valid()); // effective is still high, not a confirmed fixed medium
        sample.configured_level = None;
        sample.supported_levels.push("auto".into());
        assert!(!sample.valid());
        sample.supported_levels.pop();
        sample.supported_levels.push("low".into());
        assert!(!sample.valid());
        assert!(!fixed_level("auto"));
        assert!(!fixed_level("ultra"));
        assert!(!supports_version("19.8.13"));
        assert!(supports_version("19.8.14"));
    }
    #[test]
    fn selection_requires_safe_revision_and_consistent_block_reasons() {
        let mut sample = state();
        sample.selection_revision = MAX_SAFE_INT;
        assert!(sample.valid());
        sample.selection_revision += 1;
        assert!(!sample.valid());
        for field in ["selectionRevision", "effortBlock", "modelBlock"] {
            let mut wire = serde_json::to_value(state()).unwrap();
            wire.as_object_mut().unwrap().remove(field);
            assert!(serde_json::from_value::<RuntimeEffort>(wire).is_err());
        }
        for (flag, reason) in [("canSet", "effortBlock"), ("canSetModel", "modelBlock")] {
            let mut wire = serde_json::to_value(state()).unwrap();
            let valid =
                |value| serde_json::from_value::<RuntimeEffort>(value).is_ok_and(|s| s.valid());
            wire[flag] = false.into();
            assert!(!valid(wire.clone()));
            wire[reason] = "unknown".into();
            assert!(!valid(wire.clone()));
            wire[reason] = serde_json::json!({"compaction": null});
            assert!(!valid(wire.clone()));
            wire[reason] = "compaction".into();
            assert!(valid(wire.clone()));
            wire[flag] = true.into();
            assert!(!valid(wire));
        }
    }

    #[test]
    fn model_receipt_cannot_cross_session_or_generation() {
        let mut source = state();
        let change = EffortTarget {
            runtime_generation: source.runtime_generation,
            selection_revision: source.selection_revision,
            session_id: source.session_id.clone(),
            session_path: source.session_path.clone(),
            provider: source.provider.clone(),
            model_id: source.model_id.clone(),
            change: Change::Model {
                next_provider: "other".into(),
                next_model_id: "next".into(),
            },
        };
        assert!(change.allowed_by(&source));
        source.selection_revision += 1;
        assert!(!change.allowed_by(&source));
        source.selection_revision = change.selection_revision;
        source.can_set_model = false;
        source.model_block = Some(SelectionBlock::Busy);
        assert!(!change.allowed_by(&source));
        let mut receipt = source;
        receipt.selection_revision += 1;
        receipt.provider = "other".into();
        assert!(!change.confirmed_by(&receipt));
        receipt.model_id = "next".into();
        assert!(change.confirmed_by(&receipt));
        receipt.runtime_generation += 1;
        assert!(!change.confirmed_by(&receipt));
        receipt.runtime_generation -= 1;
        receipt.session_path = None;
        assert!(!change.confirmed_by(&receipt));
        receipt.session_path = change.session_path.clone();
        receipt.session_id = "replaced".into();
        assert!(!change.confirmed_by(&receipt));
    }

    #[test]
    fn private_extension_resources_are_code_only_and_cleaned_together() {
        let files = PrivateFiles::create().unwrap();
        let directory = files.dir.clone();
        let registrar = directory.join("session-effort.ts");
        let core = directory.join("session-effort-core.mjs");
        assert_eq!(fs::read(&registrar).unwrap(), EXTENSION);
        assert_eq!(fs::read(&core).unwrap(), EXTENSION_CORE);
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 2);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for path in [&registrar, &core] {
                assert_eq!(
                    fs::metadata(path).unwrap().permissions().mode() & 0o777,
                    0o600
                );
            }
        }
        assert!(files
            .write_resource("session-effort-core.mjs", b"replacement")
            .is_err());
        assert_eq!(fs::read(&core).unwrap(), EXTENSION_CORE);
        drop(files);
        assert!(!directory.exists());
    }
    #[test]
    fn private_local_transport_requires_exact_peer() {
        let private = PrivateFiles::create().unwrap();
        let (mut transport, endpoint) = platform::Transport::create(&private.dir).unwrap();
        #[cfg(target_os = "linux")]
        {
            use std::os::unix::fs::PermissionsExt;
            transport.bind_owner(std::process::id()).unwrap();
            assert_eq!(
                fs::metadata(&private.dir).unwrap().permissions().mode() & 0o777,
                0o700
            );
            assert_eq!(
                fs::metadata(&endpoint).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        assert!(!connect_test(&mut transport, std::process::id()).unwrap());
        let _client = client(&endpoint);
        assert!(connect_test(&mut transport, std::process::id().wrapping_add(1)).is_err());

        let private = PrivateFiles::create().unwrap();
        let (mut transport, endpoint) = platform::Transport::create(&private.dir).unwrap();
        #[cfg(target_os = "linux")]
        transport.bind_owner(std::process::id()).unwrap();
        assert!(!connect_test(&mut transport, std::process::id()).unwrap());
        let _client = client(&endpoint);
        assert!(connect_test(&mut transport, std::process::id()).unwrap());
    }
    #[test]
    fn bounded_frames_id_match_and_no_replay_after_failure() {
        let (bridge, endpoint) = test_bridge();
        let stream = client(&endpoint);
        let join = thread::spawn(move || {
            let mut reader = BufReader::new(stream);
            let mut incoming = String::new();
            reader.read_line(&mut incoming).unwrap();
            let req: serde_json::Value = serde_json::from_str(&incoming).unwrap();
            assert_eq!(req["op"], "get");
            let reply = serde_json::json!({"id": req["id"], "ok": true, "state": state()});
            writeln!(reader.get_mut(), "{reply}").unwrap();
            reader.get_mut().flush().unwrap();
            incoming.clear();
            reader.read_line(&mut incoming).unwrap();
            let req: serde_json::Value = serde_json::from_str(&incoming).unwrap();
            // Wrong sequence is neither an acknowledgement nor an invitation
            // to repeat the operation.
            let reply = serde_json::json!({"id": req["id"].as_u64().unwrap() + 1, "ok": true, "state": state()});
            writeln!(reader.get_mut(), "{reply}").unwrap();
            reader.get_mut().flush().unwrap();
            incoming.clear();
            let result = reader.read_line(&mut incoming);
            assert!(result.is_err() || incoming.is_empty());
        });
        assert!(bridge
            .request(std::process::id(), None, None)
            .unwrap()
            .unwrap()
            .valid());
        let target = EffortTarget {
            runtime_generation: 1,
            selection_revision: 0,
            session_id: "fixture".into(),
            session_path: Some("/fixture/session".into()),
            provider: "fixture".into(),
            model_id: "model".into(),
            change: Change::Effort {
                level: "high".into(),
            },
        };
        let mut forged = EffortTarget {
            runtime_generation: target.runtime_generation,
            selection_revision: target.selection_revision,
            session_id: target.session_id.clone(),
            session_path: Some(r"\\untrusted.invalid\share\secret".into()),
            provider: target.provider.clone(),
            model_id: target.model_id.clone(),
            change: Change::Effort {
                level: "high".into(),
            },
        };
        assert!(bridge
            .request(std::process::id(), Some(&forged), None)
            .unwrap()
            .is_none());
        forged.session_path = Some("invalid\0path".into());
        assert!(bridge
            .request(std::process::id(), Some(&forged), None)
            .unwrap()
            .is_none());
        assert!(bridge
            .request(std::process::id(), Some(&target), None)
            .is_err());
        assert!(bridge
            .request(std::process::id(), Some(&target), None)
            .is_err());
        join.join().unwrap();
    }

    fn test_bridge() -> (EffortBridge, String) {
        let mut command = CommandBuilder::new("synthetic");
        let bridge = EffortBridge::fixture(&mut command);
        let endpoint = command
            .get_env("OMP_DESKTOP_EFFORT_ENDPOINT")
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert!(bridge
            .request(std::process::id(), None, None)
            .unwrap()
            .is_none());
        (bridge, endpoint)
    }

    fn expect_frame(
        reader: &mut BufReader<Box<dyn Duplex>>,
        id: u64,
        op: &str,
    ) -> serde_json::Value {
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        let req: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(req["id"], id);
        assert_eq!(req["op"], op);
        req
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_accept_cannot_establish_launch_identity() {
        let private = PrivateFiles::create().unwrap();
        let (mut transport, endpoint) = platform::Transport::create(&private.dir).unwrap();
        let _client = client(&endpoint);
        // Matching credentials at accept are not proof that this is the
        // original child. Without launch-time binding this could be PID reuse.
        assert!(connect_test(&mut transport, std::process::id()).is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_launch_owner_exit_before_first_accept_retires_listener() {
        let private = PrivateFiles::create().unwrap();
        let (mut transport, _) = platform::Transport::create(&private.dir).unwrap();
        let mut child = std::process::Command::new("cat")
            .stdin(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let pid = child.id();
        transport.bind_owner(pid).unwrap();
        assert!(child.wait().unwrap().success());
        assert!(transport.connect(pid).is_err());
        assert!(transport.bind_owner(std::process::id()).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn windows_close_before_accept_and_repeated_peer_reconnect() {
        let (bridge, endpoint) = test_bridge();
        let pid = std::process::id();
        for id in [1, 3, 5] {
            // Client closes before the next ConnectNamedPipe call.
            drop(client(&endpoint));
            assert!(bridge.request(pid, None, None).is_err());
            let mut reader = BufReader::new(client(&endpoint));
            let peer = thread::spawn(move || {
                expect_frame(&mut reader, id, "get");
                let reply = serde_json::json!({"id":id,"ok":true,"state":state()});
                writeln!(reader.get_mut(), "{reply}").unwrap();
                expect_frame(&mut reader, id + 1, "get");
            });
            assert!(bridge.request(pid, None, None).unwrap().is_some());
            assert!(bridge.request(pid, None, None).is_err());
            peer.join().unwrap();
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn failed_pidfd_retires_listener_but_keeps_extension_until_exit() {
        let mut command = CommandBuilder::new("synthetic");
        let bridge = EffortBridge::create(&mut command).unwrap();
        let dir = bridge._files.dir.clone();
        let bridge = bridge.bind_linux_owner(Some(0));
        assert!(dir.join("session-effort.ts").is_file());
        assert!(dir.join("session-effort-core.mjs").is_file());
        assert!(std::os::unix::net::UnixStream::connect(dir.join("control")).is_err());
        assert!(bridge.request(std::process::id(), None, None).is_err());
        drop(bridge);
        assert!(!dir.exists());
    }

    #[test]
    fn only_explicit_busy_preserves_intent_and_neither_empty_reply_authorizes_set() {
        let (bridge, endpoint) = test_bridge();
        let mut reader = BufReader::new(client(&endpoint));
        let peer = thread::spawn(move || {
            for id in 1..=5 {
                expect_frame(&mut reader, id, "get");
                let sample = (id % 2 == 1).then(state);
                let reply = serde_json::json!({"id":id,"ok":sample.is_some(),"busy":id == 2,"state":sample});
                writeln!(reader.get_mut(), "{reply}").unwrap();
            }
            reader
        });
        let pid = std::process::id();
        let initial = bridge.request(pid, None, None).unwrap().unwrap();
        let target = EffortTarget {
            runtime_generation: initial.runtime_generation,
            selection_revision: initial.selection_revision,
            session_id: initial.session_id,
            session_path: initial.session_path,
            provider: initial.provider,
            model_id: initial.model_id,
            change: Change::Effort {
                level: "high".into(),
            },
        };
        let result = bridge.request(pid, None, None);
        assert!(matches!(result, Err(e) if e.kind() == io::ErrorKind::WouldBlock));
        assert!(bridge.request(pid, Some(&target), None).unwrap().is_none());
        assert!(bridge.request(pid, None, None).unwrap().is_some());
        assert!(bridge.request(pid, None, None).unwrap().is_none());
        assert!(bridge.request(pid, Some(&target), None).unwrap().is_none());
        assert!(bridge.request(pid, None, None).unwrap().is_some());
        drop(peer.join().unwrap());
    }

    #[test]
    fn timed_out_effort_discards_late_ack_and_reads_the_actual_selection() {
        let (bridge, endpoint) = test_bridge();
        let mut reader = BufReader::new(client(&endpoint));
        let (release, timeout) = std::sync::mpsc::channel();
        let (written, available) = std::sync::mpsc::channel();
        let peer = thread::spawn(move || {
            expect_frame(&mut reader, 1, "get");
            let mut sample = state();
            let reply =
                |id, state: &RuntimeEffort| serde_json::json!({"id":id,"ok":true,"state":state});
            writeln!(reader.get_mut(), "{}", reply(1, &sample)).unwrap();
            expect_frame(&mut reader, 2, "set");
            timeout.recv().unwrap();
            sample.selection_revision = 1;
            sample.configured_level = Some("high".into());
            writeln!(reader.get_mut(), "{}", reply(2, &sample)).unwrap();
            written.send(()).unwrap();
            expect_frame(&mut reader, 3, "get");
            sample.selection_revision = 2;
            sample.configured_level = Some("low".into());
            sample.effective_level = Some("low".into());
            writeln!(reader.get_mut(), "{}", reply(3, &sample)).unwrap();
            reader
        });
        let pid = std::process::id();
        let initial = bridge.request(pid, None, None).unwrap().unwrap();
        let target = EffortTarget {
            runtime_generation: initial.runtime_generation,
            selection_revision: initial.selection_revision,
            session_id: initial.session_id,
            session_path: initial.session_path,
            provider: initial.provider,
            model_id: initial.model_id,
            change: Change::Effort {
                level: "high".into(),
            },
        };
        assert!(bridge.request(pid, Some(&target), None).is_err());
        assert!(bridge.request(pid, Some(&target), None).unwrap().is_none());
        release.send(()).unwrap();
        available.recv_timeout(Duration::from_secs(2)).unwrap();
        let actual = bridge.request(pid, None, None).unwrap().unwrap();
        assert_eq!(actual.configured_level.as_deref(), Some("low"));
        assert_eq!(actual.selection_revision, 2);
        drop(peer.join().unwrap());
    }

    #[test]
    fn lost_mutation_reply_requires_fresh_get_on_original_endpoint_without_replay() {
        for op in ["set", "model"] {
            let pid = std::process::id();
            let (bridge, endpoint) = test_bridge();
            let mut reader = BufReader::new(client(&endpoint));
            let peer = thread::spawn(move || {
                expect_frame(&mut reader, 1, "get");
                let reply = serde_json::json!({"id":1,"ok":true,"state":state()});
                writeln!(reader.get_mut(), "{reply}").unwrap();
                let req = expect_frame(&mut reader, 2, op);
                assert_eq!(req["target"]["selectionRevision"], 0);
                // Simulate a completed write whose acknowledgement was lost.
            });
            let initial = bridge.request(pid, None, None).unwrap().unwrap();
            let mut target = EffortTarget {
                runtime_generation: initial.runtime_generation,
                selection_revision: initial.selection_revision,
                session_id: initial.session_id,
                session_path: initial.session_path,
                provider: initial.provider,
                model_id: initial.model_id,
                change: if op == "set" {
                    Change::Effort {
                        level: "low".into(),
                    }
                } else {
                    Change::Model {
                        next_provider: "other".into(),
                        next_model_id: "next".into(),
                    }
                },
            };
            assert!(bridge.request(pid, Some(&target), None).is_err());
            peer.join().unwrap();
            let mut reader = BufReader::new(client(&endpoint));
            assert!(bridge.request(pid, Some(&target), None).unwrap().is_none());
            let peer = thread::spawn(move || {
                expect_frame(&mut reader, 3, "get");
                let mut fresh = state();
                fresh.selection_revision = 1;
                let reply = serde_json::json!({"id":3,"ok":true,"state":fresh});
                writeln!(reader.get_mut(), "{reply}").unwrap();
                let req = expect_frame(&mut reader, 4, "set");
                assert_eq!(req["target"]["selectionRevision"], 1);
                fresh.selection_revision += 1;
                fresh.configured_level = Some("high".into());
                let reply = serde_json::json!({"id":4,"ok":true,"state":fresh});
                writeln!(reader.get_mut(), "{reply}").unwrap();
                let mut rest = [0];
                let _ = reader.read(&mut rest);
            });
            let fresh = bridge.request(pid, None, None).unwrap().unwrap();
            assert_eq!(fresh.selection_revision, 1);
            assert!(bridge.request(pid, Some(&target), None).unwrap().is_none());
            target.selection_revision = fresh.selection_revision;
            target.change = Change::Effort {
                level: "high".into(),
            };
            let receipt = bridge.request(pid, Some(&target), None).unwrap().unwrap();
            assert_eq!(receipt.selection_revision, 2);
            drop(bridge);
            peer.join().unwrap();
        }
    }

    #[test]
    fn truncated_or_invalid_reply_permanently_retires_channel() {
        for reply in ["{\"id\":1", "{bad}\n", "{\"id\":1,\"ok\":true}\n"] {
            let (bridge, endpoint) = test_bridge();
            let mut reader = BufReader::new(client(&endpoint));
            let peer = thread::spawn(move || {
                expect_frame(&mut reader, 1, "get");
                reader.get_mut().write_all(reply.as_bytes()).unwrap();
            });
            let pid = std::process::id();
            assert!(bridge.request(pid, None, None).is_err());
            peer.join().unwrap();
            assert!(bridge.request(pid, None, None).is_err());
        }
    }

    #[test]
    #[ignore = "spawned only by the reconnect fixture"]
    fn foreign_reconnect_entry() {
        let Ok(endpoint) = std::env::var("OMP_EFFORT_TEST_FOREIGN_ENDPOINT") else {
            return;
        };
        let mut socket = client(&endpoint);
        fs::write(std::env::var_os("OMP_EFFORT_TEST_READY").unwrap(), b"ready").unwrap();
        // A wrong process must not receive even the first byte of a GET.
        assert!(!socket.read(&mut [0]).is_ok_and(|n| n > 0));
    }

    #[test]
    fn idle_disconnect_does_not_authorize_another_process() {
        let (bridge, endpoint) = test_bridge();
        let pid = std::process::id();
        let mut reader = BufReader::new(client(&endpoint));
        let peer = thread::spawn(move || {
            expect_frame(&mut reader, 1, "get");
            let reply = serde_json::json!({"id":1,"ok":true,"state":state()});
            writeln!(reader.get_mut(), "{reply}").unwrap();
            reader
        });
        assert!(bridge.request(pid, None, None).unwrap().is_some());
        drop(peer.join().unwrap());
        assert!(bridge.request(pid, None, None).is_err());
        assert!(bridge.request(pid, None, None).unwrap().is_none());

        let folder = tempfile::tempdir().unwrap();
        let marker = folder.path().join("connected");
        let mut foreign = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--ignored",
                "--exact",
                "terminal::effort_bridge::tests::foreign_reconnect_entry",
            ])
            .env("OMP_EFFORT_TEST_FOREIGN_ENDPOINT", endpoint)
            .env("OMP_EFFORT_TEST_READY", &marker)
            .spawn()
            .unwrap();
        let until = Instant::now() + Duration::from_secs(5);
        while !marker.is_file() {
            if Instant::now() >= until || foreign.try_wait().unwrap().is_some() {
                let _ = foreign.kill();
                let _ = foreign.wait();
                panic!("foreign client did not connect");
            }
            thread::sleep(Duration::from_millis(10));
        }
        let rejected = bridge.request(pid, None, None).is_err();
        let retired = bridge.request(pid, None, None).is_err();
        drop(bridge);
        assert!(foreign.wait().unwrap().success());
        assert!(rejected && retired);
    }

    #[test]
    fn reconnect_cannot_change_the_expected_process() {
        let (bridge, endpoint) = test_bridge();
        let pid = std::process::id();
        let mut reader = BufReader::new(client(&endpoint));
        let peer = thread::spawn(move || {
            expect_frame(&mut reader, 1, "get");
        });
        assert!(bridge.request(pid, None, None).is_err());
        peer.join().unwrap();
        let _client = client(&endpoint);
        assert!(bridge.request(pid.wrapping_add(1), None, None).is_err());
        assert!(bridge.request(pid, None, None).is_err());
    }

    #[test]
    fn delayed_get_is_drained_by_id_and_other_channel_stays_ready() {
        let mut cmd = CommandBuilder::new("synthetic");
        let bridge = std::sync::Arc::new(EffortBridge::fixture(&mut cmd));
        let endpoint = cmd
            .get_env("OMP_DESKTOP_EFFORT_ENDPOINT")
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert!(bridge
            .request(std::process::id(), None, None)
            .unwrap()
            .is_none());
        let stream = client(&endpoint);
        let (got_tx, got_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let peer = thread::spawn(move || {
            let mut reader = BufReader::new(stream);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let req: serde_json::Value = serde_json::from_str(&line).unwrap();
            assert_eq!(req["id"], 1);
            got_tx.send(()).unwrap();
            release_rx.recv().unwrap();
            writeln!(
                reader.get_mut(),
                "{}",
                serde_json::json!({"id":1,"ok":true,"state":state()})
            )
            .unwrap();
            done_tx.send(()).unwrap();
            line.clear();
            reader.read_line(&mut line).unwrap();
            let req: serde_json::Value = serde_json::from_str(&line).unwrap();
            assert_eq!(req["id"], 2);
            assert_eq!(req["op"], "get");
            let mut newer = state();
            newer.configured_level = Some("high".into());
            writeln!(
                reader.get_mut(),
                "{}",
                serde_json::json!({"id":2,"ok":true,"state":newer})
            )
            .unwrap();
            let mut rest = [0];
            let _ = reader.get_mut().read(&mut rest);
        });
        let running = bridge.clone();
        let delayed = thread::spawn(move || running.request(std::process::id(), None, None));
        got_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        // Another channel owns an unrelated mutex; it is not blocked by this GET.
        let mut other_cmd = CommandBuilder::new("synthetic");
        let other = EffortBridge::fixture(&mut other_cmd);
        assert!(other
            .request(std::process::id(), None, None)
            .unwrap()
            .is_none());
        for result in [
            delayed.join().unwrap(),
            bridge.request(std::process::id(), None, None),
        ] {
            assert!(matches!(result, Err(e) if e.kind() == io::ErrorKind::WouldBlock));
        }
        release_tx.send(()).unwrap();
        done_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        let newer = bridge
            .request(std::process::id(), None, None)
            .unwrap()
            .unwrap();
        assert_eq!(newer.configured_level.as_deref(), Some("high"));
        drop(bridge);
        peer.join().unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn windows_job_sibling_and_stale_root_do_not_authorize_peer() {
        use std::{
            os::windows::{io::AsRawHandle, process::CommandExt},
            process::{Child, Command},
        };
        struct ChildGuard(Child);
        impl Drop for ChildGuard {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let exe = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        let spawn = || {
            ChildGuard(
                Command::new(&exe)
                    .args([
                        "-NoProfile",
                        "-NonInteractive",
                        "-Command",
                        "Start-Sleep -Seconds 15",
                    ])
                    .creation_flags(0x0800_0000)
                    .spawn()
                    .unwrap(),
            )
        };
        let job = super::super::WindowsJobObject::new().unwrap();
        let mut root = spawn();
        let sibling = spawn();
        job.assign(root.0.as_raw_handle()).unwrap();
        job.assign(sibling.0.as_raw_handle()).unwrap();
        let root_pid = root.0.id();
        let auth = platform::PeerAuthority::create(root_pid, job.0).unwrap();
        assert!(auth.verifies(root_pid, root_pid));
        // Same user, same executable, same job, but not a direct descendant.
        assert!(!auth.verifies(root_pid, sibling.0.id()));
        assert!(!auth.verifies(root_pid, std::process::id()));
        root.0.kill().unwrap();
        root.0.wait().unwrap();
        assert!(!auth.verifies(root_pid, root_pid));
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "spawned only by the owned-process fixture"]
    fn windows_peer_fixture_child_entry() {
        let role = std::env::var("OMP_EFFORT_TEST_ROLE").unwrap_or_default();
        if role.is_empty() {
            return;
        }
        let root = PathBuf::from(std::env::var_os("OMP_EFFORT_TEST_ROOT").unwrap());
        if role == "root" {
            let until = Instant::now() + Duration::from_secs(8);
            while !root.join("job-ready").is_file() {
                assert!(Instant::now() < until);
                thread::sleep(Duration::from_millis(10));
            }
            let mut child = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--ignored",
                    "--exact",
                    "terminal::effort_bridge::tests::windows_peer_fixture_child_entry",
                ])
                .env("OMP_EFFORT_TEST_ROLE", "peer")
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .unwrap();
            fs::write(root.join("peer"), child.id().to_string()).unwrap();
            // The test host's existing Job owns the root and its spawned peer.
            thread::sleep(Duration::from_secs(12));
            let _ = child.kill();
            let _ = child.wait();
            return;
        }
        assert_eq!(role, "peer");
        let endpoint = std::env::var("OMP_EFFORT_TEST_ENDPOINT").unwrap();
        let mut reader = BufReader::new(client(&endpoint));
        let mut count = 0;
        loop {
            let mut line = String::new();
            if !reader.read_line(&mut line).is_ok_and(|n| n > 0) {
                break;
            }
            count += 1;
            fs::write(root.join("frames"), count.to_string()).unwrap();
            let req: serde_json::Value = serde_json::from_str(&line).unwrap();
            let reply = serde_json::json!({"id":req["id"],"ok":true,"state":state()});
            if writeln!(reader.get_mut(), "{reply}").is_err() {
                break;
            }
        }
    }
    #[cfg(windows)]
    #[test]
    fn production_authority_creation_failure_is_closed() {
        let job = super::super::WindowsJobObject::new().unwrap();
        let mut command = CommandBuilder::new("fixture");
        let mut bridge = EffortBridge::create(&mut command).unwrap();
        // PID 0 is not a user-mode OMP process.
        assert!(!bridge.bind_windows_owner(0, &job));
        assert!(bridge.request(std::process::id(), None, None).is_err());
    }
    #[cfg(windows)]
    #[test]
    fn admitted_peer_or_root_death_never_sends_another_frame() {
        use std::{
            os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
            process::{Child, Command, Stdio},
        };
        use windows_sys::Win32::{
            Foundation::WAIT_TIMEOUT,
            System::Threading::{
                OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_TERMINATE,
            },
        };
        struct Stop(Child);
        impl Drop for Stop {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let open = |pid| {
            let raw = unsafe { OpenProcess(PROCESS_TERMINATE | 0x0010_0000, 0, pid) };
            assert!(!raw.is_null());
            unsafe { OwnedHandle::from_raw_handle(raw.cast()) }
        };
        for mode in ["root", "peer", "job"] {
            let folder = tempfile::tempdir().unwrap();
            let mut command = CommandBuilder::new("fixture");
            let mut bridge = EffortBridge::create(&mut command).unwrap();
            let ep = command
                .get_env("OMP_DESKTOP_EFFORT_ENDPOINT")
                .unwrap()
                .to_os_string();
            let job = super::super::WindowsJobObject::new().unwrap();
            let mut root = Stop(
                Command::new(std::env::current_exe().unwrap())
                    .args([
                        "--ignored",
                        "--exact",
                        "terminal::effort_bridge::tests::windows_peer_fixture_child_entry",
                    ])
                    .env("OMP_EFFORT_TEST_ROLE", "root")
                    .env("OMP_EFFORT_TEST_ROOT", folder.path())
                    .env("OMP_EFFORT_TEST_ENDPOINT", ep)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .unwrap(),
            );
            job.assign(root.0.as_raw_handle()).unwrap();
            let pid = root.0.id();
            assert!(bridge.bind_windows_owner(pid, &job));
            fs::write(folder.path().join("job-ready"), "yes").unwrap();
            let until = Instant::now() + Duration::from_secs(8);
            let peer_pid = loop {
                if let Ok(value) = fs::read_to_string(folder.path().join("peer")) {
                    if let Ok(pid) = value.parse::<u32>() {
                        break pid;
                    }
                }
                assert!(Instant::now() < until);
                thread::sleep(Duration::from_millis(10));
            };
            let peer = open(peer_pid);
            let until = Instant::now() + Duration::from_secs(8);
            loop {
                if bridge.request(pid, None, None).unwrap().is_some() {
                    break;
                }
                assert!(Instant::now() < until);
                thread::sleep(Duration::from_millis(10));
            }
            assert_eq!(
                fs::read_to_string(folder.path().join("frames")).unwrap(),
                "1"
            );
            if mode == "root" {
                root.0.kill().unwrap();
                root.0.wait().unwrap();
                // A duplicate Job handle deliberately still exists; prove that
                // the pipe peer itself is alive and cannot receive another frame.
                assert_eq!(
                    unsafe { WaitForSingleObject(peer.as_raw_handle().cast(), 0) },
                    WAIT_TIMEOUT
                );
            } else if mode == "peer" {
                assert_ne!(
                    unsafe { TerminateProcess(peer.as_raw_handle().cast(), 1) },
                    0
                );
                assert_ne!(
                    unsafe { WaitForSingleObject(peer.as_raw_handle().cast(), 2000) },
                    WAIT_TIMEOUT
                );
                assert!(root.0.try_wait().unwrap().is_none());
            } else {
                // Explicit owned Job teardown must retain old kill-on-close
                // behavior even while the bridge's duplicate handle exists.
                job.terminate();
                root.0.wait().unwrap();
                assert_ne!(
                    unsafe { WaitForSingleObject(peer.as_raw_handle().cast(), 2000) },
                    WAIT_TIMEOUT
                );
            }
            assert!(
                bridge.request(pid, None, None).is_err(),
                "{mode} death was not retired"
            );
            assert_eq!(
                fs::read_to_string(folder.path().join("frames")).unwrap(),
                "1"
            );
        }
    }
}
