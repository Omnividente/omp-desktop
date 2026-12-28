use std::{
    collections::HashMap,
    fmt,
    io::{self, Read},
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
    thread,
    time::{Duration, Instant},
};

#[cfg(unix)]
use std::os::unix::process::CommandExt;
#[cfg(windows)]
use std::os::windows::io::AsRawHandle;
#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const POLL_INTERVAL: Duration = Duration::from_millis(20);
pub(crate) const GITHUB_AUTH_ENV_KEYS: [&str; 2] = ["GITHUB_TOKEN", "GH_TOKEN"];

fn apply_omp_environment(
    command: &mut Command,
    env_map: &HashMap<String, String>,
    operation: OmpOperation,
) {
    for (key, value) in env_map {
        command.env(key, value);
    }
    if operation == OmpOperation::Update {
        for key in GITHUB_AUTH_ENV_KEYS {
            command.env_remove(key);
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OmpOperation {
    Probe,
    Config,
    Models,
    Usage,
    Update,
}

impl OmpOperation {
    pub fn label(self) -> &'static str {
        match self {
            Self::Probe => "probe",
            Self::Config => "config",
            Self::Models => "models",
            Self::Usage => "usage",
            Self::Update => "update",
        }
    }

    fn limits(self) -> CommandLimits {
        match self {
            Self::Probe => CommandLimits::new(Duration::from_secs(5), 16 * 1024),
            Self::Config => CommandLimits::new(Duration::from_secs(15), 512 * 1024),
            Self::Models => CommandLimits::new(Duration::from_secs(30), 4 * 1024 * 1024),
            Self::Usage => CommandLimits::new(Duration::from_secs(45), 4 * 1024 * 1024),
            Self::Update => CommandLimits::new(Duration::from_secs(90), 512 * 1024),
        }
    }
}

#[derive(Clone, Copy, Debug)]
struct CommandLimits {
    timeout: Duration,
    stdout_limit: usize,
    stderr_limit: usize,
}

impl CommandLimits {
    const fn new(timeout: Duration, output_limit: usize) -> Self {
        Self {
            timeout,
            stdout_limit: output_limit,
            stderr_limit: output_limit,
        }
    }
}

/// Let the same OMP executable and environment that handle settings choose the
/// active agent directory. Profiles, custom roots and runtime launchers can all
/// override the otherwise conventional ~/.omp/agent path.
pub(crate) fn resolve_omp_agent_directory(
    executable: &str,
    env: &HashMap<String, String>,
) -> Result<PathBuf, String> {
    parse_omp_agent_directory_result(run_omp_command(
        executable,
        &["config", "path"],
        env,
        OmpOperation::Config,
    ))
}

/// Extensions-only selection with a fresh private neutral cwd owned by the
/// caller. Bun auto-loads launch-cwd dotenv before stock code, even when
/// compiled. Never inherit Desktop's launch folder for this config-path
/// witness; ordinary settings/session commands keep their existing cwd.
pub(crate) fn resolve_extension_omp_agent_directory(
    executable: &str,
    env: &HashMap<String, String>,
    neutral: &Path,
) -> Result<PathBuf, String> {
    parse_omp_agent_directory_result(run_omp_command_in(
        executable,
        &["config", "path"],
        env,
        OmpOperation::Config,
        Some(neutral),
    ))
}

fn parse_omp_agent_directory_result(
    result: Result<OmpCommandOutput, OmpCommandError>,
) -> Result<PathBuf, String> {
    let output = result.map_err(|error| {
        format!(
            "[{}] Не удалось определить активный каталог OMP",
            error.code()
        )
    })?;
    if !output.status.success() {
        return Err("Не удалось определить активный каталог OMP".to_owned());
    }
    parse_omp_agent_directory(&output.stdout)
        .ok_or_else(|| "OMP вернул некорректный путь активного каталога".to_owned())
}

fn parse_omp_agent_directory(stdout: &[u8]) -> Option<PathBuf> {
    let text = std::str::from_utf8(stdout).ok()?;
    // Do not trim arbitrary whitespace: it may be part of the actual directory.
    let path = text
        .strip_suffix("\r\n")
        .or_else(|| text.strip_suffix('\n'))
        .unwrap_or(text);
    if path.chars().any(char::is_control) {
        return None;
    }
    let path = PathBuf::from(path);
    path.is_absolute().then_some(path)
}

pub struct OmpCommandOutput {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

#[derive(Debug)]
pub enum OmpCommandError {
    Spawn {
        operation: &'static str,
        error: io::Error,
    },
    Pipe {
        operation: &'static str,
        stream: &'static str,
    },
    ReaderSpawn {
        operation: &'static str,
        stream: &'static str,
        error: io::Error,
    },
    Wait {
        operation: &'static str,
        error: io::Error,
    },
    Timeout {
        operation: &'static str,
        timeout: Duration,
    },
    Reader {
        operation: &'static str,
        stream: &'static str,
        error: String,
    },
    OutputLimit {
        operation: &'static str,
        stream: &'static str,
        limit: usize,
    },
}

impl OmpCommandError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Timeout { .. } => "omp_timeout",
            Self::OutputLimit { .. } => "omp_output_limit",
            Self::Spawn { .. } => "omp_spawn_failed",
            Self::Pipe { .. }
            | Self::ReaderSpawn { .. }
            | Self::Wait { .. }
            | Self::Reader { .. } => "omp_io_failed",
        }
    }
}

impl fmt::Display for OmpCommandError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Spawn { operation, error } => {
                write!(formatter, "не удалось запустить OMP {operation}: {error}")
            }
            Self::Pipe { operation, stream } => {
                write!(formatter, "OMP {operation} не открыл поток {stream}")
            }
            Self::ReaderSpawn {
                operation,
                stream,
                error,
            } => write!(
                formatter,
                "не удалось запустить чтение {stream} для OMP {operation}: {error}"
            ),
            Self::Wait { operation, error } => {
                write!(formatter, "не удалось дождаться OMP {operation}: {error}")
            }
            Self::Timeout { operation, timeout } => write!(
                formatter,
                "OMP {operation} превысил таймаут {} с и был остановлен",
                timeout.as_secs()
            ),
            Self::Reader {
                operation,
                stream,
                error,
            } => write!(
                formatter,
                "не удалось прочитать {stream} OMP {operation}: {error}"
            ),
            Self::OutputLimit {
                operation,
                stream,
                limit,
            } => write!(
                formatter,
                "OMP {operation} превысил лимит {stream} ({limit} байт)"
            ),
        }
    }
}

pub fn run_omp_command(
    executable: &str,
    args: &[&str],
    env_map: &HashMap<String, String>,
    operation: OmpOperation,
) -> Result<OmpCommandOutput, OmpCommandError> {
    run_omp_command_in(executable, args, env_map, operation, None)
}

pub(crate) fn probe_extension_version(
    pinned: &str,
    neutral: &Path,
) -> Result<OmpCommandOutput, OmpCommandError> {
    run_omp_command_in(
        pinned,
        &["--version"],
        &HashMap::new(),
        OmpOperation::Probe,
        Some(neutral),
    )
}

fn run_omp_command_in(
    executable: &str,
    args: &[&str],
    env_map: &HashMap<String, String>,
    operation: OmpOperation,
    neutral: Option<&Path>,
) -> Result<OmpCommandOutput, OmpCommandError> {
    let mut command = Command::new(executable);
    command.args(args);
    apply_omp_environment(&mut command, env_map, operation);
    if let Some(neutral) = neutral {
        command.current_dir(neutral).stdin(Stdio::null());
        if operation == OmpOperation::Probe {
            command.env_clear();
            for key in ["PATH", "SystemRoot", "TMP", "TEMP", "TMPDIR"] {
                if let Some(value) = std::env::var_os(key) {
                    command.env(key, value);
                }
            }
        }
    }
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    run_command(command, operation.label(), operation.limits())
}

/// Package operations use the same process-tree containment as OMP. Never
/// return child diagnostics: CLI errors may echo environment values or URLs.
pub(crate) fn run_extension_command(mut command: Command, write: bool) -> Result<String, String> {
    command.stdin(Stdio::null());
    for key in GITHUB_AUTH_ENV_KEYS {
        command.env_remove(key);
    }
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    let limits = CommandLimits::new(
        Duration::from_secs(if write { 120 } else { 20 }),
        4 * 1024 * 1024,
    );
    let result = run_command(command, "extensions", limits).map_err(|error| match error {
        OmpCommandError::Timeout { .. } => "timeout",
        OmpCommandError::Spawn { .. } => "unavailable",
        _ => "failed",
    })?;
    if !result.status.success() {
        return Err("failed".into());
    }
    String::from_utf8(result.stdout).map_err(|_| "invalid".into())
}
fn run_command(
    mut command: Command,
    operation: &'static str,
    limits: CommandLimits,
) -> Result<OmpCommandOutput, OmpCommandError> {
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let deadline = Instant::now() + limits.timeout;
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    let containment = crate::terminal::WindowsJobObject::new()
        .map_err(|error| OmpCommandError::Spawn { operation, error })?;
    let mut child = command
        .spawn()
        .map_err(|error| OmpCommandError::Spawn { operation, error })?;
    #[cfg(windows)]
    if let Err(error) = containment.assign(child.as_raw_handle()) {
        kill_and_wait(&mut child);
        return Err(OmpCommandError::Spawn { operation, error });
    }
    let stdout = match child.stdout.take() {
        Some(stdout) => stdout,
        None => {
            kill_and_wait(&mut child);
            return Err(OmpCommandError::Pipe {
                operation,
                stream: "stdout",
            });
        }
    };
    let stderr = match child.stderr.take() {
        Some(stderr) => stderr,
        None => {
            kill_and_wait(&mut child);
            return Err(OmpCommandError::Pipe {
                operation,
                stream: "stderr",
            });
        }
    };

    let stdout_reader = thread::Builder::new()
        .name(format!("omp-{operation}-stdout"))
        .spawn(move || read_bounded(stdout, limits.stdout_limit))
        .map_err(|error| {
            kill_and_wait(&mut child);
            OmpCommandError::ReaderSpawn {
                operation,
                stream: "stdout",
                error,
            }
        })?;
    let stderr_reader = match thread::Builder::new()
        .name(format!("omp-{operation}-stderr"))
        .spawn(move || read_bounded(stderr, limits.stderr_limit))
    {
        Ok(reader) => reader,
        Err(error) => {
            kill_and_wait(&mut child);
            #[cfg(windows)]
            drop(containment);
            let _ = join_reader_until(
                stdout_reader,
                operation,
                "stdout",
                Instant::now() + Duration::from_millis(100),
                limits.timeout,
            );
            return Err(OmpCommandError::ReaderSpawn {
                operation,
                stream: "stderr",
                error,
            });
        }
    };

    let status = loop {
        match try_wait_owned(&mut child) {
            Ok(Some(status)) => break Ok(status),
            Ok(None) if Instant::now() < deadline => thread::sleep(POLL_INTERVAL),
            Ok(None) => {
                kill_and_wait(&mut child);
                break Err(OmpCommandError::Timeout {
                    operation,
                    timeout: limits.timeout,
                });
            }
            Err(error) => {
                kill_and_wait(&mut child);
                break Err(OmpCommandError::Wait { operation, error });
            }
        }
    };

    // The short command owns its descendants; none may retain inherited pipes
    // after the root exits. Job handles never target a potentially reused PID.
    #[cfg(windows)]
    drop(containment);
    let capture_deadline = if status.is_err() {
        Instant::now() + Duration::from_millis(100)
    } else {
        deadline
    };
    let stdout = join_reader_until(
        stdout_reader,
        operation,
        "stdout",
        capture_deadline,
        limits.timeout,
    );
    let stderr = join_reader_until(
        stderr_reader,
        operation,
        "stderr",
        capture_deadline,
        limits.timeout,
    );
    let status = status?;
    let stdout = stdout?;
    let stderr = stderr?;
    if stdout.truncated {
        return Err(OmpCommandError::OutputLimit {
            operation,
            stream: "stdout",
            limit: limits.stdout_limit,
        });
    }
    if stderr.truncated {
        return Err(OmpCommandError::OutputLimit {
            operation,
            stream: "stderr",
            limit: limits.stderr_limit,
        });
    }

    Ok(OmpCommandOutput {
        status,
        stdout: stdout.bytes,
        stderr: stderr.bytes,
    })
}

fn kill_and_wait(child: &mut Child) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL);
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(not(unix))]
fn try_wait_owned(child: &mut Child) -> io::Result<Option<ExitStatus>> {
    child.try_wait()
}

#[cfg(unix)]
fn try_wait_owned(child: &mut Child) -> io::Result<Option<ExitStatus>> {
    // Peek without reaping: the leader's PID remains reserved while its owned
    // group is terminated, so cleanup cannot signal an unrelated reused PID.
    let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
    if unsafe {
        libc::waitid(
            libc::P_PID,
            child.id() as libc::id_t,
            &mut info,
            libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    #[cfg(target_os = "linux")]
    let pid = unsafe { info.si_pid() };
    #[cfg(not(target_os = "linux"))]
    let pid = info.si_pid;
    if pid == 0 {
        return Ok(None);
    }
    unsafe {
        libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL);
    }
    child.try_wait()
}

struct BoundedRead {
    bytes: Vec<u8>,
    truncated: bool,
}

fn read_bounded(mut reader: impl Read, limit: usize) -> io::Result<BoundedRead> {
    let mut bytes = Vec::with_capacity(limit.min(64 * 1024));
    let mut truncated = false;
    let mut buffer = [0_u8; 8192];
    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        let remaining = limit.saturating_sub(bytes.len());
        let keep = remaining.min(read);
        bytes.extend_from_slice(&buffer[..keep]);
        truncated |= keep < read;
    }
    Ok(BoundedRead { bytes, truncated })
}

fn join_reader_until(
    reader: thread::JoinHandle<io::Result<BoundedRead>>,
    operation: &'static str,
    stream: &'static str,
    deadline: Instant,
    timeout: Duration,
) -> Result<BoundedRead, OmpCommandError> {
    while !reader.is_finished() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(OmpCommandError::Timeout { operation, timeout });
        }
        thread::sleep(POLL_INTERVAL.min(remaining));
    }
    join_reader(reader, operation, stream)
}

fn join_reader(
    reader: thread::JoinHandle<io::Result<BoundedRead>>,
    operation: &'static str,
    stream: &'static str,
) -> Result<BoundedRead, OmpCommandError> {
    match reader.join() {
        Ok(Ok(capture)) => Ok(capture),
        Ok(Err(error)) => Err(OmpCommandError::Reader {
            operation,
            stream,
            error: error.to_string(),
        }),
        Err(_) => Err(OmpCommandError::Reader {
            operation,
            stream,
            error: "поток чтения завершился паникой".to_owned(),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_directory_stdout_must_be_one_absolute_lossless_path() {
        #[cfg(unix)]
        let absolute = "/tmp/Omp profile ";
        #[cfg(windows)]
        let absolute = r"C:\Users\Sample User\Omp profile";
        for ending in ["", "\n", "\r\n"] {
            let output = format!("{absolute}{ending}");
            assert_eq!(
                parse_omp_agent_directory(output.as_bytes()),
                Some(PathBuf::from(absolute))
            );
        }
        for bad in [
            b"".as_slice(),
            b"relative/agent",
            b"\xff",
            format!("{absolute}\nlogging").as_bytes(),
            format!("Banner\n{absolute}\n").as_bytes(),
            format!("{absolute}\0").as_bytes(),
        ] {
            assert!(parse_omp_agent_directory(bad).is_none());
        }
    }

    use std::{ffi::OsStr, io::Cursor};

    #[test]
    fn bounded_reader_keeps_prefix_and_reports_overflow() {
        let capture = read_bounded(Cursor::new(b"abcdefgh"), 4).unwrap();
        assert_eq!(capture.bytes, b"abcd");
        assert!(capture.truncated);
    }

    #[test]
    fn update_commands_drop_github_auth_without_affecting_other_operations() {
        let env_map = HashMap::from([
            ("GITHUB_TOKEN".to_owned(), "stale-token".to_owned()),
            ("GH_TOKEN".to_owned(), "stale-token".to_owned()),
        ]);
        let mut update = Command::new("omp");
        apply_omp_environment(&mut update, &env_map, OmpOperation::Update);
        for key in GITHUB_AUTH_ENV_KEYS {
            assert!(update
                .get_envs()
                .any(|(name, value)| name == OsStr::new(key) && value.is_none()));
        }

        let mut models = Command::new("omp");
        apply_omp_environment(&mut models, &env_map, OmpOperation::Models);
        for key in GITHUB_AUTH_ENV_KEYS {
            assert!(models.get_envs().any(|(name, value)| {
                name == OsStr::new(key) && value == Some(OsStr::new("stale-token"))
            }));
        }
    }

    #[test]
    fn extension_config_command_uses_explicit_neutral_cwd() {
        let neutral = tempfile::Builder::new()
            .prefix("omp-extension-config-test-")
            .tempdir()
            .unwrap();
        let launch = std::env::current_dir().unwrap();
        assert_ne!(
            neutral.path().canonicalize().unwrap(),
            launch.canonicalize().unwrap()
        );
        #[cfg(windows)]
        let result = run_omp_command_in(
            "cmd.exe",
            &["/D", "/C", "cd"],
            &HashMap::new(),
            OmpOperation::Config,
            Some(neutral.path()),
        );
        #[cfg(not(windows))]
        let result = run_omp_command_in(
            "/bin/sh",
            &["-c", "pwd"],
            &HashMap::new(),
            OmpOperation::Config,
            Some(neutral.path()),
        );
        let result = result.unwrap();
        assert!(result.status.success());
        let observed = parse_omp_agent_directory(&result.stdout).unwrap();
        assert_eq!(
            observed.canonicalize().unwrap(),
            neutral.path().canonicalize().unwrap()
        );
        // Not a process-global cwd change, so other Desktop/session launch
        // paths and parallel tests retain their existing environment.
        assert_eq!(std::env::current_dir().unwrap(), launch);
    }

    #[test]
    fn timed_out_process_is_terminated_and_reaped() {
        #[cfg(windows)]
        let command = {
            let mut command = Command::new("cmd.exe");
            command.args(["/C", "ping -n 6 127.0.0.1 >NUL"]);
            command.creation_flags(CREATE_NO_WINDOW);
            command
        };
        #[cfg(not(windows))]
        let command = {
            let mut command = Command::new("sh");
            command.args(["-c", "sleep 2"]);
            command
        };

        let result = run_command(
            command,
            "timeout-test",
            CommandLimits::new(Duration::from_millis(50), 1024),
        );
        assert!(matches!(result, Err(OmpCommandError::Timeout { .. })));
    }

    #[test]
    fn reader_wait_is_bounded_by_command_deadline() {
        let (release_sender, release_receiver) = std::sync::mpsc::channel();
        let reader = thread::spawn(move || {
            let _ = release_receiver.recv();
            Ok::<_, io::Error>(BoundedRead {
                bytes: Vec::new(),
                truncated: false,
            })
        });
        let timeout = Duration::from_millis(50);
        let started = Instant::now();
        let result = join_reader_until(
            reader,
            "reader-timeout-test",
            "stdout",
            started + timeout,
            timeout,
        );
        let elapsed = started.elapsed();
        let _ = release_sender.send(());

        assert!(matches!(result, Err(OmpCommandError::Timeout { .. })));
        assert!(
            elapsed < Duration::from_secs(1),
            "reader timeout took {elapsed:?}"
        );
    }

    #[test]
    fn completed_command_does_not_wait_for_descendant_output_pipes() {
        #[cfg(windows)]
        let command = {
            let mut command = Command::new("cmd.exe");
            command.args(["/D", "/S", "/C"]);
            command.raw_arg(r#""ping -n 2 127.0.0.1 >NUL & start "" /B cmd.exe /D /C "ping -n 6 127.0.0.1 >NUL" & echo pipe-cleanup-complete""#);
            command
        };
        #[cfg(not(windows))]
        let command = {
            let mut command = Command::new("sh");
            command.args(["-c", "sleep 5 & printf pipe-cleanup-complete"]);
            command
        };
        let result = run_command(
            command,
            "completed-descendant-pipe-test",
            CommandLimits::new(Duration::from_secs(3), 1024),
        )
        .expect("completed command must retain success instead of timing out on inherited pipes");
        assert!(result.status.success());
        assert_eq!(
            String::from_utf8(result.stdout).unwrap().trim(),
            "pipe-cleanup-complete"
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn timeout_is_not_extended_by_descendant_holding_output_pipe() {
        let mut command = Command::new("sh");
        command.args(["-c", "sleep 2 & wait"]);
        let timeout = Duration::from_millis(50);
        let started = Instant::now();
        let result = run_command(
            command,
            "inherited-pipe-timeout-test",
            CommandLimits::new(timeout, 1024),
        );
        let elapsed = started.elapsed();

        assert!(matches!(result, Err(OmpCommandError::Timeout { .. })));
        assert!(
            elapsed < Duration::from_secs(1),
            "timeout waited for an inherited pipe for {elapsed:?}"
        );
    }
}
