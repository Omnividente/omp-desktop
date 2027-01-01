#[cfg(windows)]
use crate::sessions::normalize_windows_verbatim_path;
use crate::{
    diagnostics,
    omp_command::GITHUB_AUTH_ENV_KEYS,
    runtime_approval::RuntimeApprovals,
    session_lease::{SessionLease, SessionLeasePurpose},
    sessions::{
        apply_handoff_title_pins, apply_session_primary_provider_pin, apply_session_title_pin,
        atomic_write_private_file, canonical_project_path, encode_session_dir_name,
        harden_private_directory, is_fallback_return, model_fallback_flag, parse_session, path_key,
        read_resume_project_key_from_file, selector_role, session_title_fallback_from_line,
        transfer_session_primary_provider_pin, validated_session_file,
    },
    settings::{
        ensure_primary_provider_pin_overlay, ensure_proxy_provider_overlay, resolve_omp,
        save_settings, settings_snapshot, with_settings_transaction, SettingsState,
    },
    update,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use serde_json::Value;
#[cfg(windows)]
use std::sync::atomic::AtomicU32;
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet, VecDeque},
    env, fs,
    io::{BufRead, BufReader, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
#[cfg(windows)]
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE},
    System::{
        JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        },
        Threading::{GetCurrentThreadId, OpenThread, THREAD_TERMINATE},
        IO::CancelSynchronousIo,
    },
};
mod effort_bridge;
mod resume_selection;

const MAX_REPLAY_OUTPUT: usize = 2 * 1024 * 1024;
const PTY_OUTPUT_BATCH_INTERVAL: Duration = Duration::from_millis(5);
const PTY_EXIT_FINALIZE_TIMEOUT: Duration = Duration::from_secs(5);
const PTY_EXIT_TRUNCATION_ERROR: &str =
    "Вывод PTY может быть неполным: истекло время ожидания оставшегося вывода после завершения OMP";
const PTY_OUTPUT_BATCH_LIMIT: usize = 64 * 1024;
const PTY_OUTPUT_QUEUE_CAPACITY: usize = 64;
const PTY_INPUT_QUEUE_CAPACITY: usize = 64;
const PTY_INPUT_WRITE_TIMEOUT: Duration = Duration::from_secs(5);
static NEXT_TERMINAL_ID: AtomicU64 = AtomicU64::new(1);
static NEXT_OUTPUT_GENERATION: AtomicU64 = AtomicU64::new(1);
static NEXT_TOOL_APPROVAL_SCOPE: AtomicU64 = AtomicU64::new(1);
// Deliberate 4 Hz polling: watchers exist only while the PTY is alive, and polling avoids
// platform-specific rename/replacement gaps for OMP's append-only runtime files.
const SESSION_DISCOVERY_INTERVAL: Duration = Duration::from_millis(250);
const RUNTIME_FILE_ANCHOR: usize = 64;
const MAX_RUNTIME_EVENT_LINE: usize = 64 * 1024;
const MAX_RUNTIME_WATERMARK_KEYS: usize = 256;
const RUNTIME_BASELINE_REGION_BYTES: u64 = 2 * 1024 * 1024;
const RUNTIME_TITLE_BASELINE_LINES: usize = 64;
const THINKING_LEVELS: &[&str] = &[
    "off",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
    "persistent",
    "auto",
];
const MAX_SWITCH_INPUT_BUFFER: usize = 64 * 1024;

#[cfg(windows)]
pub(crate) struct WindowsJobObject(HANDLE);

#[cfg(windows)]
unsafe impl Send for WindowsJobObject {}

#[cfg(windows)]
impl WindowsJobObject {
    pub(crate) fn new() -> std::io::Result<Self> {
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        let job = Self(handle);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let configured = unsafe {
            SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if configured == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(job)
    }

    pub(crate) fn terminate(&self) {
        unsafe {
            TerminateJobObject(self.0, 1);
        }
    }

    pub(crate) fn assign(&self, process: std::os::windows::io::RawHandle) -> std::io::Result<()> {
        if unsafe { AssignProcessToJobObject(self.0, process.cast()) } == 0 {
            Err(std::io::Error::last_os_error())
        } else {
            Ok(())
        }
    }
}

#[cfg(windows)]
const MAX_TERMINAL_WORKING_SET_ROWS: usize = 16;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalWorkingSet {
    terminal_id: String,
    process_id: u32,
    rows: Vec<TerminalWorkingSetRow>,
    partial: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalWorkingSetRow {
    process_id: u32,
    resident_bytes: u64,
}

#[cfg(windows)]
type TerminalMemberHandle = (u32, std::os::windows::io::OwnedHandle);

#[cfg(windows)]
fn captured_job_members(
    job: &WindowsJobObject,
) -> std::io::Result<(Vec<TerminalMemberHandle>, bool)> {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::ERROR_MORE_DATA,
        System::{
            JobObjects::{IsProcessInJob, JobObjectBasicProcessIdList, QueryInformationJobObject},
            Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
        },
    };

    #[repr(C)]
    struct MemberList {
        assigned: u32,
        listed: u32,
        ids: [usize; MAX_TERMINAL_WORKING_SET_ROWS],
    }
    let mut list = MemberList {
        assigned: 0,
        listed: 0,
        ids: [0; MAX_TERMINAL_WORKING_SET_ROWS],
    };
    let success = unsafe {
        QueryInformationJobObject(
            job.0,
            JobObjectBasicProcessIdList,
            (&mut list as *mut MemberList).cast(),
            std::mem::size_of::<MemberList>() as u32,
            std::ptr::null_mut(),
        )
    };
    if success == 0 {
        let error = std::io::Error::last_os_error();
        if error.raw_os_error() != Some(ERROR_MORE_DATA as i32) {
            return Err(error);
        }
    }

    let count = (list.listed as usize).min(list.ids.len());
    let mut partial = success == 0 || count != list.assigned as usize;
    let mut members = Vec::with_capacity(count);
    let mut seen = HashSet::with_capacity(count);
    for &entry in &list.ids[..count] {
        let Ok(pid) = u32::try_from(entry) else {
            partial = true;
            continue;
        };
        if pid == 0 || !seen.insert(pid) {
            partial = true;
            continue;
        }
        let raw = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if raw.is_null() {
            partial = true;
            continue;
        }
        let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut belongs = 0;
        // A PID can be reused between the list and OpenProcess. Confirm against this exact Job.
        if unsafe { IsProcessInJob(raw, job.0, &mut belongs) } == 0 || belongs == 0 {
            partial = true;
            continue;
        }
        members.push((pid, handle));
    }
    Ok((members, partial))
}

#[cfg(windows)]
fn terminal_member_resident_bytes(handle: &std::os::windows::io::OwnedHandle) -> Option<u64> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::ProcessStatus::{
        K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
    };

    let size = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
    let mut counters = PROCESS_MEMORY_COUNTERS {
        cb: size,
        ..Default::default()
    };
    let ok = unsafe { K32GetProcessMemoryInfo(handle.as_raw_handle(), &mut counters, size) };
    (ok != 0 && counters.WorkingSetSize != 0).then_some(counters.WorkingSetSize as u64)
}

static NEXT_SWITCH_RECOVERY_TOKEN: AtomicU64 = AtomicU64::new(1);

#[cfg(windows)]
impl Drop for WindowsJobObject {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

/// Префикс fallback breadcrumb для TERM_SESSION_ID; Unix предпочитает имя выделенного PTY.
/// Wire contract (не менять без доказанного стабильного OMP RPC):
///   Файл: <terminal-sessions>/<TTY key>, например pts-42, или apple-{terminal_id}.
///   Содержимое (две строки, без кавычек):
///     <cwd проекта>\n
///     <полный путь к session.jsonl>\n
/// Используется resolve_resume_path / discover_session / cache_resume_path для resume и переключения модели.
const BREADCRUMB_FILE_PREFIX: &str = "apple-";

/// Escape-префикс и суффикс для команды смены модели по приватному протоколу OMP.
/// Текущий wire contract (фиксируем тестами; не менять без доказанного стабильного OMP RPC):
///   ESC p <provider/model> CR
const OMP_MODEL_SWITCH_ESC: &[u8] = b"\x1bp";
const OMP_MODEL_SWITCH_SUFFIX: &[u8] = b"\r";

/// Escape для циклического переключения уровня рассуждений (thinking).
/// Текущий wire: ESC [ Z . Отправляется нужное число раз в цикле.
/// Фиксируем константой и тестами.
const OMP_THINKING_CYCLE_ESC: &[u8] = b"\x1b[Z";
struct PtyWriteRequest {
    data: Vec<u8>,
    completion: Option<mpsc::SyncSender<Result<(), String>>>,
}

#[derive(Default)]
struct PtyWriterControl {
    closed: AtomicBool,
    io_active: AtomicBool,
    error: Mutex<Option<String>>,
    #[cfg(windows)]
    thread_id: AtomicU32,
    #[cfg(windows)]
    guard_cancellation: Option<crate::windows_terminal_input::GuardCancellation>,
}

struct TerminalWriter {
    sender: Mutex<Option<mpsc::SyncSender<PtyWriteRequest>>>,
    control: Arc<PtyWriterControl>,
}

impl TerminalWriter {
    fn enqueue(&self, data: Vec<u8>, wait_for_completion: bool) -> Result<(), String> {
        let completion = self.enqueue_request(data, wait_for_completion)?;
        match completion {
            Some(receiver) => self.wait_for_completion(receiver),
            None => Ok(()),
        }
    }

    fn enqueue_request(
        &self,
        data: Vec<u8>,
        wait_for_completion: bool,
    ) -> Result<Option<mpsc::Receiver<Result<(), String>>>, String> {
        if self.control.closed.load(Ordering::Acquire) {
            return Err("Процесс OMP уже завершён".to_owned());
        }
        if let Some(error) = self.error() {
            return Err(error);
        }

        let (completion, completion_receiver) = if wait_for_completion {
            let (sender, receiver) = mpsc::sync_channel(1);
            (Some(sender), Some(receiver))
        } else {
            (None, None)
        };
        let sender = self
            .sender
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .as_ref()
            .cloned()
            .ok_or_else(|| "Процесс OMP уже завершён".to_owned())?;
        match sender.try_send(PtyWriteRequest { data, completion }) {
            Ok(()) => Ok(completion_receiver),
            Err(mpsc::TrySendError::Full(_)) => Err("Буфер ввода PTY заполнен".to_owned()),
            Err(mpsc::TrySendError::Disconnected(_)) => Err(self
                .error()
                .unwrap_or_else(|| "Процесс OMP уже завершён".to_owned())),
        }
    }

    fn wait_for_completion(
        &self,
        receiver: mpsc::Receiver<Result<(), String>>,
    ) -> Result<(), String> {
        match receiver.recv_timeout(PTY_INPUT_WRITE_TIMEOUT) {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                Err("OMP не принимает ввод PTY более 5 секунд".to_owned())
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(self
                .error()
                .unwrap_or_else(|| "Процесс OMP уже завершён".to_owned())),
        }
    }

    fn close(&self) {
        self.control.closed.store(true, Ordering::Release);
        self.sender
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        #[cfg(windows)]
        cancel_pending_writer_io(&self.control);
    }

    fn error(&self) -> Option<String> {
        self.control
            .error
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }
}

impl Drop for TerminalWriter {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(windows)]
fn cancel_pending_writer_io(control: &PtyWriterControl) {
    if let Some(cancellation) = control.guard_cancellation.as_ref() {
        cancellation.cancel();
    }
    let deadline = Instant::now() + Duration::from_millis(250);
    while control.io_active.load(Ordering::Acquire) {
        let thread_id = control.thread_id.load(Ordering::Acquire);
        if thread_id != 0 {
            unsafe {
                let thread_handle = OpenThread(THREAD_TERMINATE, 0, thread_id);
                if !thread_handle.is_null() {
                    let _ = CancelSynchronousIo(thread_handle);
                    let _ = CloseHandle(thread_handle);
                }
            }
        }
        if Instant::now() >= deadline {
            break;
        }
        thread::sleep(Duration::from_millis(1));
    }
}

fn spawn_terminal_writer<F>(
    terminal_id: &str,
    mut writer: Box<dyn Write + Send>,
    #[cfg(windows)] guard_cancellation: Option<crate::windows_terminal_input::GuardCancellation>,
    on_error: F,
) -> Result<Arc<TerminalWriter>, String>
where
    F: FnOnce(String) + Send + 'static,
{
    let (sender, receiver) = mpsc::sync_channel(PTY_INPUT_QUEUE_CAPACITY);
    let control = Arc::new(PtyWriterControl {
        #[cfg(windows)]
        guard_cancellation,
        ..PtyWriterControl::default()
    });
    let terminal_writer = Arc::new(TerminalWriter {
        sender: Mutex::new(Some(sender)),
        control: control.clone(),
    });
    let mut on_error = Some(on_error);
    thread::Builder::new()
        .name(format!("pty-writer-{terminal_id}"))
        .spawn(move || {
            #[cfg(windows)]
            control
                .thread_id
                .store(unsafe { GetCurrentThreadId() }, Ordering::Release);
            while let Ok(request) = receiver.recv() {
                let PtyWriteRequest { data, completion } = request;
                if control.closed.load(Ordering::Acquire) {
                    if let Some(completion) = completion {
                        let _ = completion.send(Err("Процесс OMP уже завершён".to_owned()));
                    }
                    break;
                }

                control.io_active.store(true, Ordering::Release);
                if control.closed.load(Ordering::Acquire) {
                    control.io_active.store(false, Ordering::Release);
                    if let Some(completion) = completion {
                        let _ = completion.send(Err("Процесс OMP уже завершён".to_owned()));
                    }
                    break;
                }
                let result = writer
                    .write_all(&data)
                    .and_then(|()| writer.flush())
                    .map_err(|error| format!("Не удалось отправить ввод в OMP: {error}"));
                control.io_active.store(false, Ordering::Release);

                match result {
                    Ok(()) => {
                        if let Some(completion) = completion {
                            let _ = completion.send(Ok(()));
                        }
                    }
                    Err(error) => {
                        let reported = if control.closed.load(Ordering::Acquire) {
                            "Процесс OMP уже завершён".to_owned()
                        } else {
                            *control
                                .error
                                .lock()
                                .unwrap_or_else(|poisoned| poisoned.into_inner()) =
                                Some(error.clone());
                            if let Some(on_error) = on_error.take() {
                                on_error(error.clone());
                            }
                            error
                        };
                        if let Some(completion) = completion {
                            let _ = completion.send(Err(reported));
                        }
                        break;
                    }
                }
            }
            control.io_active.store(false, Ordering::Release);
            #[cfg(windows)]
            control.thread_id.store(0, Ordering::Release);
        })
        .map_err(|error| format!("Не удалось запустить поток ввода PTY: {error}"))?;
    Ok(terminal_writer)
}
#[derive(Clone)]
struct BufferedOutput {
    seq: u64,
    data: Vec<u8>,
    start: usize,
}

impl BufferedOutput {
    fn bytes(&self) -> &[u8] {
        &self.data[self.start..]
    }

    fn len(&self) -> usize {
        self.data.len() - self.start
    }
}

#[derive(Default)]
struct OutputReplay {
    batches: VecDeque<BufferedOutput>,
    byte_count: usize,
    dropped_bytes: u64,
    dropped_through_seq: Option<u64>,
}

struct OutputReplaySnapshot {
    data: Vec<u8>,
    first_seq: Option<u64>,
    last_seq: Option<u64>,
    truncated: bool,
    dropped_bytes: u64,
}

impl OutputReplay {
    fn push(&mut self, seq: u64, data: &[u8]) {
        if data.len() >= MAX_REPLAY_OUTPUT {
            self.dropped_bytes = self
                .dropped_bytes
                .saturating_add(self.byte_count as u64)
                .saturating_add((data.len() - MAX_REPLAY_OUTPUT) as u64);
            self.dropped_through_seq = Some(seq);
            self.batches.clear();
            self.byte_count = MAX_REPLAY_OUTPUT;
            self.batches.push_back(BufferedOutput {
                seq,
                data: data[data.len() - MAX_REPLAY_OUTPUT..].to_vec(),
                start: 0,
            });
            return;
        }

        let mut overflow = self
            .byte_count
            .saturating_add(data.len())
            .saturating_sub(MAX_REPLAY_OUTPUT);
        while overflow > 0 {
            let Some(front) = self.batches.front_mut() else {
                break;
            };
            if front.len() <= overflow {
                let removed = self.batches.pop_front().expect("front batch should exist");
                let removed_len = removed.len();
                overflow -= removed_len;
                self.byte_count -= removed_len;
                self.dropped_bytes = self.dropped_bytes.saturating_add(removed_len as u64);
                self.dropped_through_seq = Some(removed.seq);
            } else {
                front.start += overflow;
                self.byte_count -= overflow;
                self.dropped_bytes = self.dropped_bytes.saturating_add(overflow as u64);
                self.dropped_through_seq = Some(front.seq);
                overflow = 0;
            }
        }
        self.byte_count += data.len();
        self.batches.push_back(BufferedOutput {
            seq,
            data: data.to_vec(),
            start: 0,
        });
    }

    fn snapshot(&self, after_seq: Option<u64>, baseline_reset: bool) -> OutputReplaySnapshot {
        let effective_after = (!baseline_reset).then_some(after_seq).flatten();
        let data_len = self
            .batches
            .iter()
            .filter(|batch| effective_after.is_none_or(|after| batch.seq > after))
            .map(BufferedOutput::len)
            .sum();
        let mut data = Vec::with_capacity(data_len);
        let mut first_seq = None;
        let mut last_seq = None;
        for batch in self
            .batches
            .iter()
            .filter(|batch| effective_after.is_none_or(|after| batch.seq > after))
        {
            first_seq.get_or_insert(batch.seq);
            last_seq = Some(batch.seq);
            data.extend_from_slice(batch.bytes());
        }
        let truncated = match effective_after {
            Some(after) => self
                .dropped_through_seq
                .is_some_and(|dropped| after < dropped),
            None => self.dropped_bytes > 0,
        };
        OutputReplaySnapshot {
            data,
            first_seq,
            last_seq,
            truncated,
            dropped_bytes: self.dropped_bytes,
        }
    }
}

#[derive(Default)]
pub struct TerminalState {
    pub(crate) close_gate: crate::window_close::WindowCloseGate,
    processes: Mutex<HashMap<String, TerminalProcess>>,
    session_files: Mutex<()>,
}

type SharedTerminalOutput = Arc<Mutex<TerminalOutputState>>;

enum SessionControl {
    Legacy,
    Unavailable,
    Direct(Arc<effort_bridge::EffortBridge>),
}

impl SessionControl {
    fn for_launch(required: bool, bridge: Option<effort_bridge::EffortBridge>) -> Self {
        match bridge {
            Some(bridge) => Self::Direct(Arc::new(bridge)),
            None if required => Self::Unavailable,
            None => Self::Legacy,
        }
    }

    fn requires_bridge(&self) -> bool {
        !matches!(self, Self::Legacy)
    }

    fn bridge(&self) -> Option<&Arc<effort_bridge::EffortBridge>> {
        match self {
            Self::Direct(bridge) => Some(bridge),
            _ => None,
        }
    }
}

struct TerminalProcess {
    master: Option<Box<dyn MasterPty + Send>>,
    writer: Option<Arc<TerminalWriter>>,
    killer: Option<Box<dyn ChildKiller + Send + Sync>>,
    process_id: Option<u32>,
    launched_at: OffsetDateTime,
    tool_approval_scope: u64,
    scoped_selection: bool,
    control: SessionControl,
    selection_invalidated: bool,
    selector_generation: u64,
    temporary_model: bool,
    switch_origin: Option<(u64, u64)>,
    cwd: String,
    resume_path: Option<String>,
    // Exact catalog spelling already validated at resume, or exact file_path
    // published by the trusted session watcher. Never used for filesystem I/O.
    effort_renderer_path: Option<String>,
    pending_resume_path: Option<String>,
    discovery_pending: bool,
    session_lease: Option<SessionLease>,
    saved_work_origin: Option<String>,
    terminal_sessions_dir: PathBuf,
    breadcrumb_snapshot: HashMap<PathBuf, u128>,
    breadcrumb_name: String,
    output: SharedTerminalOutput,
    exit_pending: bool,
    wait_returned: bool,
    saved_stop_requested: bool,
    exited: bool,
    exit_code: Option<u32>,
    exit_success: bool,
    exit_error: Option<String>,
    thinking: bool,
    restartable: bool,
    switch_pending: bool,
    switch_input_buffer: Vec<u8>,
    switch_input_overflow_notified: bool,
    exit_waiter: Option<mpsc::Receiver<()>>,
    switch_generation: u64,
    switch_recovery: Option<SwitchInputRecovery>,
    #[cfg(windows)]
    _containment: WindowsJobObject,
}

struct TerminalOutputState {
    replay: OutputReplay,
    attachment_id: Option<String>,
    generation: u64,
    next_seq: u64,
    closed: bool,
}

struct PreparedTerminalAttachment {
    snapshot: OutputReplaySnapshot,
    generation: u64,
    next_seq: u64,
    baseline_reset: bool,
}

impl TerminalOutputState {
    fn new(generation: u64) -> Self {
        Self {
            replay: OutputReplay::default(),
            attachment_id: None,
            generation,
            next_seq: 1,
            closed: false,
        }
    }

    fn attach(
        &mut self,
        request: &TerminalAttachmentRequest,
    ) -> Result<PreparedTerminalAttachment, String> {
        if request.attachment_id.trim().is_empty() {
            return Err("[terminal_attachment_invalid] Пустой attachment id".to_owned());
        }
        if self.closed {
            return Err("Процесс OMP уже завершён".to_owned());
        }
        let baseline_reset = request.generation != Some(self.generation);
        if !baseline_reset
            && request
                .after_seq
                .is_some_and(|after| after >= self.next_seq)
        {
            return Err(format!(
                "[terminal_sequence_invalid] Sequence baseline {} опережает terminal {}",
                request.after_seq.unwrap_or_default(),
                self.next_seq.saturating_sub(1)
            ));
        }
        self.attachment_id = Some(request.attachment_id.clone());
        Ok(PreparedTerminalAttachment {
            snapshot: self.replay.snapshot(request.after_seq, baseline_reset),
            generation: self.generation,
            next_seq: self.next_seq,
            baseline_reset,
        })
    }

    fn detach(&mut self, attachment_id: &str) {
        if self.attachment_id.as_deref() == Some(attachment_id) {
            self.attachment_id = None;
        }
    }

    fn record(&mut self, data: &[u8]) -> Option<(u64, u64, bool)> {
        if self.closed {
            return None;
        }
        let seq = self.next_seq;
        self.next_seq = self.next_seq.saturating_add(1);
        self.replay.push(seq, data);
        Some((self.generation, seq, self.attachment_id.is_some()))
    }

    fn is_current_attachment(&self, generation: u64) -> bool {
        !self.closed && self.generation == generation && self.attachment_id.is_some()
    }

    fn has_attachment(&self) -> bool {
        !self.closed && self.attachment_id.is_some()
    }

    fn close(&mut self) {
        self.closed = true;
        self.attachment_id = None;
    }
}

impl Drop for TerminalProcess {
    fn drop(&mut self) {
        #[cfg(windows)]
        self._containment.terminate();
        lock_terminal_output(&self.output).close();
        if let Some(writer) = self.writer.as_ref() {
            writer.close();
        }
        if !self.exited && !self.exit_pending {
            if let Some(killer) = self.killer.as_mut() {
                let _ = killer.kill();
            }
        }
    }
}

pub(crate) struct PreparedSessionDeletion<'a> {
    canonical: String,
    key: String,
    root: PathBuf,
    _lease: SessionLease,
    _session_file_guard: std::sync::MutexGuard<'a, ()>,
}

impl PreparedSessionDeletion<'_> {
    pub(crate) fn key(&self) -> &str {
        &self.key
    }

    pub(crate) fn canonical_path(&self) -> &Path {
        Path::new(&self.canonical)
    }

    pub(crate) fn commit(self) -> Result<crate::session_deletion::DeleteOutcome, String> {
        crate::sessions::delete_session(&self.canonical, &self.root, &self._lease)
    }
}

impl TerminalState {
    pub(crate) fn import_sessions(
        &self,
        requests: &[crate::models::ImportSessionRequest],
        root: &Path,
    ) -> Vec<crate::models::ImportItemResult> {
        // The caller releases its settings snapshot before entering. Keep session_files
        // for the entire batch, but release processes before filesystem work/import locks.
        let _session_file_guard = lock_session_files(self);
        let active = {
            let processes = lock_processes(self);
            processes
                .values()
                .filter(|process| !process.exited)
                .map(|process| {
                    (
                        process.breadcrumb_name.clone(),
                        process.resume_path.clone(),
                        process.pending_resume_path.clone(),
                        process.cwd.clone(),
                        process.terminal_sessions_dir.clone(),
                        process.breadcrumb_snapshot.clone(),
                    )
                })
                .collect::<Vec<_>>()
        };
        let mut active_paths = HashSet::new();
        for (breadcrumb_name, resume_path, pending_path, cwd, directory, snapshot) in active {
            for path in [resume_path.as_deref(), pending_path.as_deref()]
                .into_iter()
                .flatten()
            {
                active_paths.insert(path_key(path));
            }
            // A fresh writer can materialize its first JSONL before the discovery tick.
            if let Some(path) = resolve_resume_path_for_current(
                &breadcrumb_name,
                &cwd,
                &directory,
                &snapshot,
                resume_path.as_deref(),
            ) {
                active_paths.insert(path_key(&path));
            }
        }
        crate::sessions::import_sessions(requests, root, &active_paths)
    }

    pub(crate) fn has_live_terminals(&self) -> bool {
        lock_processes(self).values().any(|process| !process.exited)
    }

    pub fn shutdown_all(&self) {
        let processes = std::mem::take(&mut *lock_processes(self));
        drop(processes);
    }

    pub fn resource_processes(&self) -> Vec<(String, u32)> {
        lock_processes(self)
            .iter()
            .filter_map(|(terminal_id, process)| {
                (!process.exited && !process.exit_pending)
                    .then_some(process.process_id)
                    .flatten()
                    .map(|process_id| (terminal_id.clone(), process_id))
            })
            .collect()
    }
    pub fn resource_working_set(
        &self,
        terminal_id: String,
        expected_pid: u32,
    ) -> Result<TerminalWorkingSet, String> {
        #[cfg(not(windows))]
        {
            let _ = (terminal_id, expected_pid);
            Err("Подробности памяти терминала доступны только в Windows".to_owned())
        }
        #[cfg(windows)]
        {
            const STALE: &str = "Запущенный терминал уже изменился";
            let (generation, members, mut partial) = {
                let processes = lock_processes(self);
                let process = processes
                    .get(&terminal_id)
                    .filter(|process| {
                        !process.exited
                            && !process.exit_pending
                            && process.process_id == Some(expected_pid)
                    })
                    .ok_or_else(|| STALE.to_owned())?;
                // Borrow the existing Job only for bounded membership capture. Retaining it
                // would delay kill-on-close; only individual process handles leave this block.
                let (members, partial) = captured_job_members(&process._containment)
                    .map_err(|error| format!("Не удалось получить процессы терминала: {error}"))?;
                (process.tool_approval_scope, members, partial)
            };
            let mut rows = Vec::with_capacity(members.len());
            for (process_id, handle) in members {
                match terminal_member_resident_bytes(&handle) {
                    Some(resident_bytes) => rows.push(TerminalWorkingSetRow {
                        process_id,
                        resident_bytes,
                    }),
                    None => partial = true,
                }
            }
            {
                let processes = lock_processes(self);
                if !processes.get(&terminal_id).is_some_and(|process| {
                    !process.exited
                        && !process.exit_pending
                        && process.process_id == Some(expected_pid)
                        && process.tool_approval_scope == generation
                }) {
                    return Err(STALE.to_owned());
                }
            }
            partial |= !rows.iter().any(|row| row.process_id == expected_pid);
            rows.sort_by_key(|row| (std::cmp::Reverse(row.resident_bytes), row.process_id));
            Ok(TerminalWorkingSet {
                terminal_id,
                process_id: expected_pid,
                rows,
                partial,
            })
        }
    }

    fn is_session_active(&self, path: &str) -> bool {
        let key = path_key(path);
        lock_processes(self).values().any(|process| {
            !process.exited
                && ([
                    process.resume_path.as_deref(),
                    process.pending_resume_path.as_deref(),
                ]
                .into_iter()
                .flatten()
                .any(|path| path_key(path) == key)
                    || resolve_resume_path_for_current(
                        &process.breadcrumb_name,
                        &process.cwd,
                        &process.terminal_sessions_dir,
                        &process.breadcrumb_snapshot,
                        process.resume_path.as_deref(),
                    )
                    .is_some_and(|path| path_key(&path) == key))
        })
    }

    pub(crate) fn prepare_inactive_session_deletion<'a>(
        &'a self,
        path: &str,
        root: &Path,
        force_session_lease: bool,
    ) -> Result<PreparedSessionDeletion<'a>, String> {
        let session_file_guard = lock_session_files(self);
        let session_path = validated_session_file(path, root)?;
        let canonical = session_path.to_string_lossy().into_owned();
        let key = path_key(&canonical);
        if self.is_session_active(&canonical) {
            return Err(format!(
                "[session_active_delete] Сессия используется активным терминалом: {canonical}"
            ));
        }
        let lease = SessionLease::acquire(
            &session_path,
            SessionLeasePurpose::Delete,
            force_session_lease,
        )?;
        Ok(PreparedSessionDeletion {
            canonical,
            key,
            root: root.to_path_buf(),
            _lease: lease,
            _session_file_guard: session_file_guard,
        })
    }

    #[allow(dead_code)]
    pub fn delete_inactive_session(
        &self,
        path: &str,
        root: &Path,
        force_session_lease: bool,
    ) -> Result<String, String> {
        let deletion = self.prepare_inactive_session_deletion(path, root, force_session_lease)?;
        let key = deletion.key().to_owned();
        crate::session_deletion::settle(deletion.commit(), || Ok(()))?;
        Ok(key)
    }
}
fn lock_processes(
    state: &TerminalState,
) -> std::sync::MutexGuard<'_, HashMap<String, TerminalProcess>> {
    state
        .processes
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn lock_terminal_output(
    output: &SharedTerminalOutput,
) -> std::sync::MutexGuard<'_, TerminalOutputState> {
    output
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn lock_session_files(state: &TerminalState) -> std::sync::MutexGuard<'_, ()> {
    state
        .session_files
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn try_lock_session_files(state: &TerminalState) -> Option<std::sync::MutexGuard<'_, ()>> {
    match state.session_files.try_lock() {
        Ok(guard) => Some(guard),
        Err(std::sync::TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
        Err(std::sync::TryLockError::WouldBlock) => None,
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumeIdentity {
    id: String,
    cwd: String,
    created_at: String,
    copy_write_nonce: Option<String>,
    #[serde(default)]
    file_stamp: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkTabStampRequest {
    terminal_id: String,
    file_path: String,
    id: String,
    cwd: String,
    created_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchRequest {
    pub cwd: String,
    #[serde(default)]
    pub startup_model: Option<StartupModelSelection>,
    pub resume_path: Option<String>,
    #[serde(default)]
    pub resume_model_selector: Option<String>,
    #[serde(default)]
    pub resume_thinking_level: Option<String>,
    #[serde(default)]
    pub resume_identity: Option<ResumeIdentity>,
    #[serde(default)]
    pub args: Option<Vec<String>>,
    #[serde(default)]
    pub force_session_lease: bool,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StartupModelSelection {
    pub selector: String,
    pub thinking_level: Option<String>,
}

impl StartupModelSelection {
    pub(crate) fn validate(&self) -> Result<(), String> {
        let Some((provider, id)) = self.selector.split_once('/') else {
            return Err("Модель для запуска должна иметь формат provider/model".to_owned());
        };
        if provider.is_empty()
            || id.is_empty()
            || self.selector.starts_with('-')
            || self.selector.len() > 512
            || self.selector.chars().any(|c| {
                c.is_control()
                    || c.is_whitespace()
                    || matches!(c, '*' | '?' | '[' | ']' | '{' | '}')
            })
            || id.rsplit_once(':').is_some_and(|(_, suffix)| {
                THINKING_LEVELS
                    .iter()
                    .any(|level| level.eq_ignore_ascii_case(suffix))
            })
        {
            return Err("Некорректная модель для запуска".to_owned());
        }
        if self
            .thinking_level
            .as_deref()
            .is_some_and(|level| !THINKING_LEVELS.contains(&level))
        {
            return Err("Некорректный режим рассуждения для запуска".to_owned());
        }
        Ok(())
    }

    fn append_args(&self, args: &mut Vec<String>) {
        args.extend(["--model".to_owned(), self.selector.clone()]);
        if let Some(level) = &self.thinking_level {
            args.extend(["--thinking".to_owned(), level.clone()]);
        }
    }
}

impl LaunchRequest {
    fn validated_startup_model(&self) -> Result<Option<&StartupModelSelection>, String> {
        let Some(startup_model) = &self.startup_model else {
            return Ok(None);
        };
        if self.resume_path.is_some()
            || self.force_session_lease
            || self.args.as_ref().is_some_and(|args| !args.is_empty())
        {
            return Err("Выбор модели при запуске доступен только для новой сессии".to_owned());
        }
        startup_model.validate()?;
        Ok(Some(startup_model))
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrimaryProviderPinRequest {
    pub terminal_id: String,
    pub expected_scope: u64,
    #[serde(default)]
    pub expected_generation: u64,
    pub pinned: bool,
}

const TERMINAL_STOP_TIMEOUT: Duration = Duration::from_secs(6);
const TERMINAL_RESTART_STOPPED_ERROR_CODE: &str = "terminal_restart_stopped";

fn terminal_restart_stopped_error(error: impl std::fmt::Display) -> String {
    format!("[{TERMINAL_RESTART_STOPPED_ERROR_CODE}] {error}")
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchRequest {
    pub terminal_id: String,
    pub expected_scope: u64,
    #[serde(default)]
    pub expected_generation: u64,
    pub model_selector: String,
    pub thinking_level: Option<String>,
    #[serde(default)]
    pub supported_thinking: Vec<String>,
    pub current_model: Option<String>,
    pub current_thinking: Option<String>,
    pub current_thinking_configured: Option<String>,
    #[serde(default)]
    pub current_thinking_reset: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum SwitchInputRecoveryState {
    Pending,
    Sending,
    FailedSend,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchInputRecoveryMetadata {
    terminal_id: String,
    state: SwitchInputRecoveryState,
    generation: u64,
    byte_count: usize,
    token: String,
}

struct SwitchInputRecovery {
    state: SwitchInputRecoveryState,
    generation: u64,
    token: String,
    buffer: Vec<u8>,
}

impl SwitchInputRecovery {
    fn new(terminal_id: &str, generation: u64, buffer: Vec<u8>) -> Self {
        let nonce = NEXT_SWITCH_RECOVERY_TOKEN.fetch_add(1, Ordering::Relaxed);
        Self {
            state: SwitchInputRecoveryState::Pending,
            generation,
            token: format!("{terminal_id}-{generation:016x}-{nonce:016x}"),
            buffer,
        }
    }

    fn metadata(&self, terminal_id: &str) -> SwitchInputRecoveryMetadata {
        SwitchInputRecoveryMetadata {
            terminal_id: terminal_id.to_owned(),
            state: self.state,
            generation: self.generation,
            byte_count: self.buffer.len(),
            token: self.token.clone(),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSwitchError {
    code: String,
    message: String,
    recovery: Option<SwitchInputRecoveryMetadata>,
}

impl TerminalSwitchError {
    fn new(code: &str, message: impl Into<String>) -> Self {
        let message = message.into();
        Self {
            code: code.to_owned(),
            message: crate::models::sanitize_error_text(&message),
            recovery: None,
        }
    }

    fn with_recovery(
        code: &str,
        message: impl Into<String>,
        recovery: SwitchInputRecoveryMetadata,
    ) -> Self {
        let message = message.into();
        Self {
            code: code.to_owned(),
            message: crate::models::sanitize_error_text(&message),
            recovery: Some(recovery),
        }
    }
}

impl From<String> for TerminalSwitchError {
    fn from(message: String) -> Self {
        Self::new("terminal_switch_failed", message)
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchInputRecoveryRequest {
    terminal_id: String,
    generation: u64,
    token: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalStarted {
    pub terminal_id: String,
    pub tool_approval_scope: u64,
    pub scoped_selection: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub effort_bridge: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub restoring_selection: bool,
    pub process_id: Option<u32>,
    pub cwd: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalRuntime {
    pub terminal_id: String,
    pub model: String,
    pub model_role: Option<String>,
    pub thinking_level: Option<String>,
    pub configured_thinking_level: Option<String>,
    pub thinking_reset: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verified_through: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalAttachmentRequest {
    terminal_id: String,
    attachment_id: String,
    generation: Option<u64>,
    after_seq: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalDetachRequest {
    terminal_id: String,
    attachment_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalAttachment {
    pub data: String,
    pub generation: u64,
    pub first_seq: Option<u64>,
    pub last_seq: Option<u64>,
    pub next_seq: u64,
    pub truncated: bool,
    pub dropped_bytes: u64,
    pub baseline_reset: bool,
    pub exited: bool,
    pub exit_code: Option<u32>,
    pub success: bool,
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalCapture {
    pub path: String,
    pub metadata_path: String,
    pub bytes: usize,
    pub first_seq: Option<u64>,
    pub last_seq: Option<u64>,
    pub truncated: bool,
    pub dropped_bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalCaptureMetadata<'a> {
    terminal_id: &'a str,
    captured_at: &'a str,
    bytes: usize,
    first_seq: Option<u64>,
    last_seq: Option<u64>,
    truncated: bool,
    dropped_bytes: u64,
    replay_window_bytes: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PtyOutputEvent {
    terminal_id: String,
    data: String,
    generation: u64,
    seq: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PtyExitEvent {
    terminal_id: String,
    exit_code: Option<u32>,
    success: bool,
    error: Option<String>,
    #[serde(skip)]
    output_truncated: bool,
}

struct PtyExitSignal {
    event_sender: mpsc::SyncSender<PtyExitEvent>,
    output_waker: mpsc::SyncSender<Vec<u8>>,
    output: SharedTerminalOutput,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PtySessionEvent {
    terminal_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    title_identity: Option<SessionTitleSource>,
    tool_approval_scope: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    selector_binding: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    runtime_snapshot_end: Option<u64>,
    session: crate::models::SessionSummary,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PtySessionTitleEvent<'a> {
    terminal_id: &'a str,
    session_path: &'a str,
    scope: u64,
    title: &'a str,
    source_identity: Option<SessionTitleSource>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionTitleSource {
    file_path: String,
    #[serde(flatten)]
    identity: crate::models::SessionTranscriptIdentity,
}

// Lazily sample at most 16 KiB, from the very descriptor providing this
// batch, only if a title is emitted. Never obtain a header by reopening a path.
struct RuntimeTitleInput<'a> {
    file: &'a mut fs::File,
    header: std::cell::OnceCell<Option<crate::models::SessionTranscriptIdentity>>,
}

impl<'a> RuntimeTitleInput<'a> {
    fn new(file: &'a mut fs::File) -> Self {
        Self {
            file,
            header: std::cell::OnceCell::new(),
        }
    }

    fn source(&mut self, path: &str, root: Option<&Path>) -> Option<SessionTitleSource> {
        let root = root?;
        let identity = self
            .header
            .get_or_init(|| crate::saved_session_artifacts::read_title_identity(self.file).ok())
            .as_ref()?;
        if identity.id.is_empty() || identity.cwd.is_empty() || identity.created_at.is_empty() {
            return None;
        }
        let file_path = crate::sessions::watcher_title_catalog_path(self.file, path, root)?;
        Some(SessionTitleSource {
            file_path,
            identity: identity.clone(),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum PtyRuntimeEventKind {
    Activity,
    ToolApprovalPending,
    ToolApprovalCleared,
    RuntimeError,
    ModelChange,
    RetryFallbackApplied,
    ThinkingLevelChange,
    ModelError,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PtyRuntimeEvent {
    terminal_id: String,
    kind: PtyRuntimeEventKind,
    model: Option<String>,
    model_role: Option<String>,
    thinking_level: Option<String>,
    configured_thinking_level: Option<String>,
    activity: Option<String>,
    error_message: Option<String>,
    fallback_from: Option<String>,
    fallback_to: Option<String>,
    fallback_role: Option<String>,
    resolved_model_is_fallback: Option<bool>,
    #[serde(skip)]
    saved_answer: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    saved_answer_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tool_approval_scope: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PtyUpdateEvent {
    terminal_id: String,
}

const MAX_REOPEN_HEADER_BYTES: usize = 64 * 1024;
const REOPEN_SESSION_UNAVAILABLE: &str =
    "[reopen_session_unavailable] Сохранённая сессия отсутствует или изменилась";

fn open_reopen_regular_file(path: &Path) -> Option<(fs::File, fs::Metadata)> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path).ok()?;
    let metadata = file.metadata().ok()?;
    let file_type = metadata.file_type();
    if !file_type.is_file() || file_type.is_symlink() {
        return None;
    }
    Some((file, metadata))
}

fn read_saved_work_file_stamp(path: &Path) -> Option<String> {
    let (file, metadata) = open_reopen_regular_file(path)?;
    saved_work_file_stamp(&file, &metadata)
}

fn check_reopen_header(path: &Path, identity: &ResumeIdentity, cwd: &str) -> Result<(), String> {
    checked_reopen_header_stamp(path, identity, cwd, identity.file_stamp.is_some()).map(|_| ())
}

fn checked_reopen_header_stamp(
    path: &Path,
    identity: &ResumeIdentity,
    cwd: &str,
    require_stamp: bool,
) -> Result<Option<String>, String> {
    #[derive(Deserialize)]
    struct Header {
        #[serde(rename = "type")]
        kind: String,
        id: String,
        cwd: String,
        timestamp: String,
        #[serde(rename = "importSource")]
        import_source: Option<Value>,
    }

    // The session starts with a JSONL header. Do not consult the length/mtime
    // summary cache: a replaced file can carry the same timestamp and size.
    let read_header = || -> Option<(Header, Option<String>)> {
        let (file, metadata) = open_reopen_regular_file(path)?;
        let stamp = if require_stamp {
            Some(saved_work_file_stamp(&file, &metadata)?)
        } else {
            None
        };
        let mut reader = BufReader::new(file).take((MAX_REOPEN_HEADER_BYTES + 1) as u64);
        let mut line = Vec::new();
        reader.read_until(b'\n', &mut line).ok()?;
        // Current Oh My Pi and Desktop imports reserve one fixed-width title
        // record before the session header; legacy journals start with the header.
        // Do not search arbitrary subsequent records for a matching identity.
        if line.len() == crate::sessions::TITLE_SLOT_BYTES
            && line.ends_with(b"\n")
            && serde_json::from_slice::<Value>(&line).is_ok_and(|slot| {
                slot.get("type").and_then(Value::as_str) == Some("title")
                    && slot.get("v").and_then(Value::as_u64) == Some(1)
                    && ["title", "updatedAt", "pad"]
                        .iter()
                        .all(|key| slot.get(key).and_then(Value::as_str).is_some())
                    && slot
                        .get("source")
                        .is_none_or(|source| matches!(source.as_str(), Some("auto" | "user")))
            })
        {
            line.clear();
            reader.read_until(b'\n', &mut line).ok()?;
        }
        if reader.limit() == 0 {
            return None;
        }
        let header = serde_json::from_slice(&line).ok()?;
        if identity.copy_write_nonce.is_some() {
            // Revalidate the currently opened file, not just the imported snapshot.
            // Do not launch a copy if automatic scheduled sends could have been added.
            let mut rows = reader
                .into_inner()
                .take(crate::sessions::MAX_VERIFIED_COPY_RESUME_BYTES + 1);
            loop {
                line.clear();
                let size = rows.read_until(b'\n', &mut line).ok()?;
                if rows.limit() == 0 {
                    return None;
                }
                if size == 0 {
                    break;
                }
                if line.iter().all(|byte| byte.is_ascii_whitespace()) {
                    continue;
                }
                let value = serde_json::from_slice::<Value>(&line).ok()?;
                if crate::sessions::is_saved_schedule_snapshot(&value) {
                    return None;
                }
            }
        }
        Some((header, stamp))
    };

    let failure = || REOPEN_SESSION_UNAVAILABLE.to_owned();
    if identity.id.is_empty() || identity.created_at.is_empty() {
        return Err(failure());
    }
    let (header, stamp) = read_header().ok_or_else(failure)?;
    if header.kind != "session"
        || header.id != identity.id
        || header.cwd != identity.cwd
        || header.timestamp != identity.created_at
        || path_key(&header.cwd) != path_key(cwd)
        || identity
            .file_stamp
            .as_deref()
            .is_some_and(|expected| stamp.as_deref() != Some(expected))
        || identity
            .copy_write_nonce
            .as_deref()
            .is_some_and(|expected| {
                expected.is_empty()
                    || header
                        .import_source
                        .as_ref()
                        .and_then(|source| source.get("copyWriteNonce"))
                        .and_then(Value::as_str)
                        != Some(expected)
            })
    {
        return Err(failure());
    }
    Ok(stamp)
}

const MAX_SAVED_WORK_TABS: usize = 16;

#[tauri::command]
pub async fn capture_saved_work_tab_stamps(
    requests: Vec<WorkTabStampRequest>,
    app: AppHandle,
) -> Result<Vec<String>, crate::models::AppError> {
    crate::run_blocking(
        "сохранения рабочих вкладок",
        "saved_work_tabs_unavailable",
        "Не удалось проверить сохранённые истории",
        move || {
            if requests.is_empty() || requests.len() > MAX_SAVED_WORK_TABS {
                return Err(REOPEN_SESSION_UNAVAILABLE.to_owned());
            }
            let settings_state = app.state::<SettingsState>();
            let settings = settings_snapshot(&app, &settings_state)?;
            let session_root = crate::settings::session_root(&app, &settings)?;
            let terminals = app.state::<TerminalState>();
            let _session_file_guard = lock_session_files(&terminals);
            let mut seen = HashSet::new();
            requests
                .into_iter()
                .map(|request| {
                    let path = validated_session_file(&request.file_path, &session_root)
                        .map_err(|_| REOPEN_SESSION_UNAVAILABLE.to_owned())?;
                    let key = path_key(&path.to_string_lossy());
                    if !seen.insert(key.clone()) {
                        return Err(REOPEN_SESSION_UNAVAILABLE.to_owned());
                    }
                    // An exited or switched tab no longer owns this path; it
                    // must not attest a replacement that reused the same header.
                    let processes = lock_processes(&terminals);
                    let process = processes
                        .get(&request.terminal_id)
                        .filter(|process| {
                            !process.exit_pending
                                && !process.exited
                                && !process.switch_pending
                                && process
                                    .resume_path
                                    .as_deref()
                                    .is_some_and(|current| path_key(current) == key)
                                && process
                                    .session_lease
                                    .as_ref()
                                    .is_some_and(|lease| lease.owns_path(&path))
                        })
                        .ok_or_else(|| REOPEN_SESSION_UNAVAILABLE.to_owned())?;
                    let origin = process
                        .saved_work_origin
                        .as_ref()
                        .ok_or_else(|| REOPEN_SESSION_UNAVAILABLE.to_owned())?;
                    let identity = ResumeIdentity {
                        id: request.id,
                        cwd: request.cwd,
                        created_at: request.created_at,
                        file_stamp: Some(origin.clone()),
                        copy_write_nonce: None,
                    };
                    checked_reopen_header_stamp(&path, &identity, &process.cwd, true)?
                        .ok_or_else(|| REOPEN_SESSION_UNAVAILABLE.to_owned())
                })
                .collect()
        },
    )
    .await
}

fn validated_ordinary_resume_file(
    path: &Path,
    cwd: &str,
) -> Result<(fs::File, fs::Metadata), String> {
    let (mut file, metadata) = open_reopen_regular_file(path)
        .ok_or_else(|| format!("Не удалось открыть файл сессии: {}", path.display()))?;
    let project_key = read_resume_project_key_from_file(path, &mut file)?
        .ok_or_else(|| format!("В файле нет session header: {}", path.display()))?;
    if project_key != path_key(cwd) {
        return Err("Сессия принадлежит другой папке проекта".to_owned());
    }
    Ok((file, metadata))
}

fn validated_resume_path(
    path: &str,
    session_root: &Path,
    cwd: &str,
    identity: Option<&ResumeIdentity>,
) -> Result<String, String> {
    let path = validated_session_file(path, session_root).map_err(|error| {
        if identity.is_some() {
            REOPEN_SESSION_UNAVAILABLE.to_owned()
        } else {
            error
        }
    })?;
    if let Some(identity) = identity {
        check_reopen_header(&path, identity, cwd)?;
    } else {
        drop(validated_ordinary_resume_file(&path, cwd)?);
    }
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn start_terminal(
    request: LaunchRequest,
    app: AppHandle,
) -> Result<TerminalStarted, crate::models::AppError> {
    crate::run_blocking(
        "запуска OMP",
        "terminal_start_failed",
        "Не удалось запустить OMP",
        move || start_terminal_blocking(request, app),
    )
    .await
}

fn start_terminal_blocking(
    request: LaunchRequest,
    app: AppHandle,
) -> Result<TerminalStarted, String> {
    let startup_model = request.validated_startup_model()?.cloned();
    let terminals = app.state::<TerminalState>();
    let _operation = terminals.close_gate.terminal_operation()?;
    let settings_state = app.state::<SettingsState>();
    let settings = settings_snapshot(&app, &settings_state)?;
    let _session_file_guard = lock_session_files(&terminals);
    let cwd = canonical_project_path(&request.cwd)?;
    let cwd = cwd.to_string_lossy().into_owned();
    let session_root = crate::settings::session_root(&app, &settings)?;
    let restartable = request.args.as_ref().is_none_or(Vec::is_empty);
    if request.resume_identity.is_some() && (request.resume_path.is_none() || !restartable) {
        return Err(REOPEN_SESSION_UNAVAILABLE.to_owned());
    }
    let resume_path = request
        .resume_path
        .as_deref()
        .map(|path| {
            validated_resume_path(path, &session_root, &cwd, request.resume_identity.as_ref())
        })
        .transpose()?;

    let omp = resolve_omp(&app, &settings);
    if omp.version.is_none() {
        return Err(format!(
            "OMP не найден. Проверьте путь к исполняемому файлу в настройках: {}",
            omp.executable
        ));
    }

    let resume_args = resume_override_args(
        request.resume_model_selector.as_deref(),
        request.resume_thinking_level.as_deref(),
        resume_path.as_deref(),
        restartable,
        request.resume_identity.is_some(),
    )?;
    let has_resume_override = !resume_args.is_empty();
    let proxy_overlay = if restartable {
        ensure_proxy_provider_overlay(&app, &settings.proxy_providers)?
    } else {
        None
    };
    let pin_overlay = if restartable
        && resume_path.as_deref().is_some_and(|path| {
            settings.primary_provider_pins.contains(&path_key(path))
                || settings.primary_provider_pins.contains(path)
        }) {
        Some(ensure_primary_provider_pin_overlay(&app)?)
    } else {
        None
    };
    let config_paths = [proxy_overlay, pin_overlay]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
    let mut args = if restartable {
        let mut args = initial_terminal_args_with_config(
            &cwd,
            resume_path.as_deref(),
            &config_paths,
            &session_root,
        )?;
        args.extend(resume_args);
        args
    } else {
        request.args.unwrap_or_default()
    };
    let scoped_selection = restartable
        && omp
            .version
            .as_deref()
            .is_some_and(supports_scoped_selection);
    if let Some(startup_model) = startup_model {
        startup_model.append_args(&mut args);
    }
    let restore = if restartable && !has_resume_override {
        resume_path
            .as_deref()
            .zip(request.resume_path.as_deref())
            .and_then(|(path, original)| resume_selection::Snapshot::capture(path, original))
    } else {
        None
    };
    let mut started = spawn_terminal_process(
        &app,
        &terminals,
        &omp.executable,
        &settings.provider_env,
        cwd,
        &session_root,
        resume_path,
        request.resume_path.as_deref(),
        args,
        PtySize {
            rows: request.rows.clamp(5, 300),
            cols: request.cols.clamp(20, 500),
            pixel_width: 0,
            pixel_height: 0,
        },
        restartable,
        scoped_selection,
        restartable
            && omp
                .version
                .as_deref()
                .is_some_and(effort_bridge::supports_version),
        request.force_session_lease,
        request.resume_identity.as_ref(),
    )?;
    if let Some(snapshot) = restore {
        started.restoring_selection = true;
        snapshot.resolve_for_tab(app.clone(), &started);
    }
    Ok(started)
}

fn supports_scoped_selection(version: &str) -> bool {
    crate::update::parse_version(version)
        .is_some_and(|release| release >= semver::Version::new(19, 6, 1))
}

#[tauri::command]
pub async fn set_terminal_primary_provider_pin(
    request: PrimaryProviderPinRequest,
    app: AppHandle,
) -> Result<TerminalStarted, crate::models::AppError> {
    crate::run_blocking(
        "перезапуска сессии с фиксацией провайдера",
        "terminal_provider_pin_failed",
        "Не удалось перезапустить сессию",
        move || set_terminal_primary_provider_pin_blocking(request, app),
    )
    .await
}

fn pin_target(
    process: &TerminalProcess,
    request: &PrimaryProviderPinRequest,
) -> Result<(), String> {
    if !process.restartable {
        return Err("Эта служебная вкладка не поддерживает фиксацию провайдера".to_owned());
    }
    if process.switch_pending
        || process
            .control
            .bridge()
            .is_some_and(|bridge| bridge.mutating())
    {
        return Err("Сначала дождитесь завершения смены модели".to_owned());
    }
    if process.switch_recovery.is_some() {
        return Err("Сначала отправьте или удалите сохранённый ввод".to_owned());
    }
    if process.thinking {
        return Err("Дождитесь завершения текущего запроса".to_owned());
    }
    if process.exited || process.exit_pending {
        return Err("Процесс OMP уже завершён".to_owned());
    }
    if process.tool_approval_scope != request.expected_scope
        || process.selector_generation != request.expected_generation
        || process.temporary_model
        || process.discovery_pending
        || process
            .resume_path
            .as_deref()
            .is_none_or(|path| !switch_target_matches(process, path))
    {
        return Err(SWITCH_BINDING_CHANGED.to_owned());
    }
    Ok(())
}

fn set_terminal_primary_provider_pin_blocking(
    request: PrimaryProviderPinRequest,
    app: AppHandle,
) -> Result<TerminalStarted, String> {
    let terminals = app.state::<TerminalState>();
    let _operation = terminals.close_gate.terminal_operation()?;
    let settings_state = app.state::<SettingsState>();
    let (known_resume_path, cwd, renderer_resume_path) = {
        let processes = lock_processes(&terminals);
        let process = processes
            .get(&request.terminal_id)
            .ok_or_else(|| SWITCH_BINDING_CHANGED.to_owned())?;
        pin_target(process, &request)?;
        (
            process
                .resume_path
                .clone()
                .ok_or_else(|| SWITCH_BINDING_CHANGED.to_owned())?,
            process.cwd.clone(),
            process.effort_renderer_path.clone(),
        )
    };
    verify_switch_target(&request.terminal_id, &known_resume_path, &terminals)?;

    with_settings_transaction(&app, &settings_state, |transaction| {
        let settings = transaction.candidate().clone();
        let session_root = crate::settings::session_root(&app, &settings)?;
        let resume_path = validated_resume_path(&known_resume_path, &session_root, &cwd, None)?;
        if !Path::new(&resume_path).is_file() {
            return Err(format!("Файл сессии не найден: {resume_path}"));
        }

        let omp = resolve_omp(&app, &settings);
        if omp.version.is_none() {
            return Err(format!(
                "OMP не найден. Проверьте путь к исполняемому файлу в настройках: {}",
                omp.executable
            ));
        }
        let mut config_paths = ensure_proxy_provider_overlay(&app, &settings.proxy_providers)?
            .into_iter()
            .collect::<Vec<_>>();
        if request.pinned {
            config_paths.push(ensure_primary_provider_pin_overlay(&app)?);
        }
        let args = initial_agent_args_with_config(&cwd, Some(&resume_path), &config_paths);

        let _session_file_guard = lock_session_files(&terminals);
        stop_terminal_for_restart_checked(
            &request.terminal_id,
            &terminals,
            Some((&request, &known_resume_path)),
        )?;
        let started = spawn_terminal_process(
            &app,
            &terminals,
            &omp.executable,
            &settings.provider_env,
            cwd.clone(),
            &session_root,
            Some(resume_path.clone()),
            renderer_resume_path.as_deref(),
            args,
            PtySize {
                rows: 36,
                cols: 120,
                pixel_width: 0,
                pixel_height: 0,
            },
            true,
            omp.version
                .as_deref()
                .is_some_and(supports_scoped_selection),
            omp.version
                .as_deref()
                .is_some_and(effort_bridge::supports_version),
            false,
            None,
        )
        .map_err(terminal_restart_stopped_error)?;

        let mut next = settings;
        let session_key = path_key(&resume_path);
        crate::sessions::remove_session_primary_provider_pin(
            &session_key,
            &mut next.primary_provider_pins,
        );
        if request.pinned {
            next.primary_provider_pins.insert(session_key);
        }
        if let Err(error) = save_settings(&app, &next) {
            let cleanup = stop_terminal_for_restart(&started.terminal_id, &terminals).err();
            let detail = match cleanup {
                Some(cleanup) => {
                    format!("{error}; не удалось остановить незаписанный restart: {cleanup}")
                }
                None => error,
            };
            return Err(terminal_restart_stopped_error(detail));
        }
        *transaction.candidate_mut() = next;
        Ok(started)
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionEffortQuery {
    terminal_id: String,
    expected_scope: u64,
    expected_generation: u64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionEffortSetRequest {
    terminal_id: String,
    expected_scope: u64,
    expected_generation: u64,
    runtime_generation: u64,
    selection_revision: u64,
    session_id: String,
    session_path: Option<String>,
    provider: String,
    model_id: String,
    level: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionModelSetRequest {
    terminal_id: String,
    expected_scope: u64,
    expected_generation: u64,
    runtime_generation: u64,
    selection_revision: u64,
    session_id: String,
    session_path: Option<String>,
    provider: String,
    model_id: String,
    next_provider: String,
    next_model_id: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionEffortState {
    terminal_id: String,
    scope: u64,
    generation: u64,
    bound_session_path: Option<String>,
    #[serde(flatten)]
    runtime: effort_bridge::RuntimeEffort,
}

#[derive(Serialize)]
pub enum EffortRead<T> {
    #[serde(rename = "busy")]
    Busy,
    #[serde(untagged)]
    Sample(T),
}

impl<T> EffortRead<Option<T>> {
    fn into_state(self) -> Option<T> {
        match self {
            Self::Sample(state) => state,
            Self::Busy => None,
        }
    }
}

fn effort_process_matches(process: &TerminalProcess, query: &SessionEffortQuery) -> bool {
    process.restartable
        && !process.exited
        && !process.exit_pending
        && !process.selection_invalidated
        && !process.discovery_pending
        && !process.switch_pending
        && process.switch_recovery.is_none()
        && !process.temporary_model
        && process.tool_approval_scope == query.expected_scope
        && process.selector_generation == query.expected_generation
}
const EFFORT_REJECTED: &str =
    "OMP не подтвердил изменение уровня рассуждений. Проверьте уровень в терминале.";
const MODEL_REJECTED: &str = "OMP не подтвердил смену модели. Проверьте модель в терминале.";

fn session_effort_blocking(
    terminals: &TerminalState,
    query: SessionEffortQuery,
    target: Option<effort_bridge::EffortTarget>,
) -> Result<EffortRead<Option<SessionEffortState>>, String> {
    use EffortRead::{Busy, Sample};
    let _operation = terminals.close_gate.terminal_operation()?;
    let rejected = match target.as_ref().map(|t| &t.change) {
        Some(effort_bridge::Change::Model { .. }) => MODEL_REJECTED,
        _ => EFFORT_REJECTED,
    };
    // Capture only the owner/stamp under the global lock. A blocked CLI or
    // delayed GET can never delay another tab's PTY input or resize.
    let (bridge, pid, binding, _mutation) = {
        let processes = lock_processes(terminals);
        let Some(process) = processes
            .get(&query.terminal_id)
            .filter(|p| effort_process_matches(p, &query))
        else {
            return Ok(Sample(None));
        };
        let (Some(bridge), Some(pid)) = (process.control.bridge(), process.process_id) else {
            return Ok(Sample(None));
        };
        let mutation = if target.is_some() {
            Some(bridge.begin_mutation().ok_or_else(|| rejected.to_owned())?)
        } else {
            if bridge.mutating() {
                return Ok(Busy);
            }
            None
        };
        (
            bridge.clone(),
            pid,
            process
                .resume_path
                .clone()
                .or_else(|| process.pending_resume_path.clone()),
            mutation,
        )
    };
    let result = bridge.request(pid, target.as_ref(), binding.as_deref());
    let processes = lock_processes(terminals);
    let Some(process) = processes.get(&query.terminal_id).filter(|p| {
        effort_process_matches(p, &query)
            && p.process_id == Some(pid)
            && p.control
                .bridge()
                .is_some_and(|active| Arc::ptr_eq(active, &bridge))
    }) else {
        return Ok(Sample(None));
    };
    let current_binding = process
        .resume_path
        .as_deref()
        .or(process.pending_resume_path.as_deref());
    if current_binding != binding.as_deref() {
        return Ok(Sample(None));
    }
    // A busy read carries no snapshot, and never masks a change of owner.
    let runtime = match result {
        Ok(Some(runtime)) => runtime,
        Ok(None) => return Ok(Sample(None)),
        Err(_) if target.is_some() => return Err(rejected.to_owned()),
        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => return Ok(Busy),
        Err(_) => return Ok(Sample(None)),
    };
    if target.is_none() && bridge.mutating() {
        return Ok(Busy);
    }
    Ok(Sample(Some(SessionEffortState {
        terminal_id: query.terminal_id,
        scope: query.expected_scope,
        generation: query.expected_generation,
        bound_session_path: process
            .resume_path
            .as_ref()
            .and(process.effort_renderer_path.as_ref())
            .cloned(),
        runtime,
    })))
}

#[tauri::command]
pub async fn get_session_effort_state(
    request: SessionEffortQuery,
    app: AppHandle,
) -> Result<EffortRead<Option<SessionEffortState>>, crate::models::AppError> {
    // Lack of a channel is normal on old/unbridged or restarting sessions.
    crate::run_blocking(
        "reading session effort",
        "terminal_effort_unavailable",
        "Session effort unavailable",
        move || session_effort_blocking(&app.state::<TerminalState>(), request, None),
    )
    .await
}

#[tauri::command]
pub async fn set_session_effort(
    request: SessionEffortSetRequest,
    app: AppHandle,
) -> Result<SessionEffortState, crate::models::AppError> {
    crate::run_blocking(
        "setting session effort",
        "terminal_effort_unconfirmed",
        EFFORT_REJECTED,
        move || {
            let query = SessionEffortQuery {
                terminal_id: request.terminal_id,
                expected_scope: request.expected_scope,
                expected_generation: request.expected_generation,
            };
            let target = effort_bridge::EffortTarget {
                runtime_generation: request.runtime_generation,
                selection_revision: request.selection_revision,
                session_id: request.session_id,
                session_path: request.session_path,
                provider: request.provider,
                model_id: request.model_id,
                change: effort_bridge::Change::Effort {
                    level: request.level,
                },
            };
            session_effort_blocking(&app.state::<TerminalState>(), query, Some(target))?
                .into_state()
                .ok_or_else(|| EFFORT_REJECTED.to_owned())
        },
    )
    .await
}

#[tauri::command]
pub async fn set_session_model(
    request: SessionModelSetRequest,
    app: AppHandle,
) -> Result<SessionEffortState, crate::models::AppError> {
    crate::run_blocking(
        "setting session model",
        "terminal_model_unconfirmed",
        MODEL_REJECTED,
        move || {
            let query = SessionEffortQuery {
                terminal_id: request.terminal_id,
                expected_scope: request.expected_scope,
                expected_generation: request.expected_generation,
            };
            let target = effort_bridge::EffortTarget {
                runtime_generation: request.runtime_generation,
                selection_revision: request.selection_revision,
                session_id: request.session_id,
                session_path: request.session_path,
                provider: request.provider,
                model_id: request.model_id,
                change: effort_bridge::Change::Model {
                    next_provider: request.next_provider,
                    next_model_id: request.next_model_id,
                },
            };
            session_effort_blocking(&app.state::<TerminalState>(), query, Some(target))?
                .into_state()
                .ok_or_else(|| MODEL_REJECTED.to_owned())
        },
    )
    .await
}

#[tauri::command]
pub async fn switch_terminal(
    request: SwitchRequest,
    app: AppHandle,
) -> Result<TerminalRuntime, TerminalSwitchError> {
    tauri::async_runtime::spawn_blocking(move || switch_terminal_blocking(request, app))
        .await
        .map_err(|error| {
            TerminalSwitchError::new(
                "backend_join_failed",
                format!("Не удалось дождаться переключения модели: {error}"),
            )
        })?
}

fn switch_terminal_blocking(
    request: SwitchRequest,
    app: AppHandle,
) -> Result<TerminalRuntime, TerminalSwitchError> {
    validate_switch_request(&request).map_err(TerminalSwitchError::from)?;
    let terminals = app.state::<TerminalState>();
    let _operation = terminals
        .close_gate
        .terminal_operation()
        .map_err(TerminalSwitchError::from)?;
    let (
        known_resume_path,
        pending_resume_path,
        cwd,
        terminal_sessions_dir,
        breadcrumb_snapshot,
        breadcrumb_name,
    ) = {
        let processes = lock_processes(&terminals);
        let process = processes.get(&request.terminal_id).ok_or_else(|| {
            TerminalSwitchError::new(
                "terminal_switch_failed",
                format!("Терминал не найден: {}", request.terminal_id),
            )
        })?;
        if !process.restartable {
            return Err(TerminalSwitchError::new(
                "terminal_switch_failed",
                "Эта служебная вкладка не поддерживает смену модели",
            ));
        }
        require_legacy_switch(process)?;
        if process.switch_pending {
            return Err(TerminalSwitchError::new(
                "terminal_switch_busy",
                "Смена модели уже выполняется",
            ));
        }
        if let Some(recovery) = process.switch_recovery.as_ref() {
            return Err(TerminalSwitchError::with_recovery(
                "terminal_switch_recovery_pending",
                "Сначала отправьте или удалите сохранённый ввод",
                recovery.metadata(&request.terminal_id),
            ));
        }
        if process.exited || process.exit_pending {
            return Err(TerminalSwitchError::new(
                "terminal_switch_failed",
                "Процесс OMP уже завершён",
            ));
        }
        (
            process.resume_path.clone(),
            process.pending_resume_path.clone(),
            process.cwd.clone(),
            process.terminal_sessions_dir.clone(),
            process.breadcrumb_snapshot.clone(),
            process.breadcrumb_name.clone(),
        )
    };
    let resume_path = known_resume_path
        .clone()
        .or_else(|| pending_resume_path.clone())
        .or_else(|| {
            resolve_resume_path(
                &breadcrumb_name,
                &cwd,
                &terminal_sessions_dir,
                &breadcrumb_snapshot,
            )
        })
        .ok_or_else(|| {
            TerminalSwitchError::new(
                "terminal_switch_failed",
                "Сессия OMP ещё не готова к переключению",
            )
        })?;
    let session_file_exists = Path::new(&resume_path).is_file();
    let pending_fresh = !session_file_exists
        && is_pending_fresh_breadcrumb(
            &breadcrumb_name,
            &cwd,
            &terminal_sessions_dir,
            &resume_path,
        );
    if !session_file_exists && !pending_fresh {
        return Err(TerminalSwitchError::new(
            "terminal_switch_failed",
            format!("Файл сессии не найден: {resume_path}"),
        ));
    }

    if switch_needs_confirmed_thinking(&request, pending_fresh) {
        return Err(TerminalSwitchError::new(
            "terminal_switch_thinking_unconfirmed",
            SWITCH_THINKING_UNCONFIRMED,
        ));
    }
    begin_terminal_switch(&request, &resume_path, &terminals)?;

    let result = if pending_fresh {
        perform_pending_fresh_terminal_switch(&request, &resume_path, &terminals)
    } else {
        perform_terminal_switch(&request, &resume_path, &terminals)
    };
    let result = result.map(|runtime| (resume_path.as_str(), runtime));
    finalize_switch_result(&request.terminal_id, &terminals, result)
}

const SWITCH_BINDING_CHANGED: &str = "Сессия OMP изменилась во время переключения";

fn switch_target_matches(process: &TerminalProcess, path: &str) -> bool {
    !process.selection_invalidated
        && (!process.switch_pending
            || process.switch_origin
                == Some((process.tool_approval_scope, process.selector_generation)))
        && process
            .resume_path
            .as_deref()
            .is_none_or(|active| active == path)
        && process
            .pending_resume_path
            .as_deref()
            .is_none_or(|pending| pending == path)
}

fn verify_switch_target(
    terminal_id: &str,
    path: &str,
    terminals: &TerminalState,
) -> Result<(), String> {
    // A /new breadcrumb can change before the 250 ms watcher observes it.
    // Read only this terminal's post-launch breadcrumb, outside the process lock.
    let (direct, cwd, previous) = {
        let processes = lock_processes(terminals);
        let process = processes
            .get(terminal_id)
            .ok_or_else(|| SWITCH_BINDING_CHANGED.to_owned())?;
        if !switch_target_matches(process, path) {
            return Err(SWITCH_BINDING_CHANGED.to_owned());
        }
        let direct = process.terminal_sessions_dir.join(&process.breadcrumb_name);
        let previous = process.breadcrumb_snapshot.get(&direct).copied();
        (direct, process.cwd.clone(), previous)
    };
    if breadcrumb_modified(&direct).is_some_and(|time| previous.is_none_or(|before| time > before))
        && read_breadcrumb(&direct, &cwd).is_none_or(|active| path_key(&active) != path_key(path))
    {
        return Err(SWITCH_BINDING_CHANGED.to_owned());
    }
    Ok(())
}

fn require_legacy_switch(process: &TerminalProcess) -> Result<(), TerminalSwitchError> {
    if process.control.requires_bridge() {
        return Err(TerminalSwitchError::new(
            "terminal_switch_bridge_required",
            "В этой сессии модель можно сменить только через API OMP.",
        ));
    }
    Ok(())
}

fn begin_terminal_switch(
    request: &SwitchRequest,
    resume_path: &str,
    terminals: &TerminalState,
) -> Result<(), TerminalSwitchError> {
    verify_switch_target(&request.terminal_id, resume_path, terminals)?;
    let mut processes = lock_processes(terminals);
    let process = processes.get_mut(&request.terminal_id).ok_or_else(|| {
        TerminalSwitchError::new(
            "terminal_switch_failed",
            format!("Терминал не найден: {}", request.terminal_id),
        )
    })?;
    require_legacy_switch(process)?;
    if process.switch_pending {
        return Err(TerminalSwitchError::new(
            "terminal_switch_busy",
            "Смена модели уже выполняется",
        ));
    }
    if let Some(recovery) = process.switch_recovery.as_ref() {
        return Err(TerminalSwitchError::with_recovery(
            "terminal_switch_recovery_pending",
            "Сначала отправьте или удалите сохранённый ввод",
            recovery.metadata(&request.terminal_id),
        ));
    }
    if process.exited || process.exit_pending {
        return Err(TerminalSwitchError::new(
            "terminal_switch_failed",
            "Процесс OMP уже завершён",
        ));
    }
    if !switch_target_matches(process, resume_path)
        || request.expected_scope != process.tool_approval_scope
        || request.expected_generation != process.selector_generation
        || (process.temporary_model
            && (request.current_model.is_some() || request.thinking_level.is_some()))
    {
        return Err(TerminalSwitchError::new(
            "terminal_switch_binding_changed",
            SWITCH_BINDING_CHANGED,
        ));
    }
    // A pre-file model-only selection is absolute. Relative level keys require
    // an already bound session, not a launch request or another config process.
    if process.scoped_selection && process.resume_path.is_none() && request.thinking_level.is_some()
    {
        return Err(TerminalSwitchError::new(
            "terminal_switch_thinking_unconfirmed",
            SWITCH_THINKING_UNCONFIRMED,
        ));
    }
    let next_generation = process.switch_generation.checked_add(1).ok_or_else(|| {
        TerminalSwitchError::new(
            "terminal_switch_failed",
            "Исчерпан счётчик поколений смены модели",
        )
    })?;
    if process.resume_path.is_none() {
        // A ready first JSONL is still pending until discovery acquires its lease
        // and publishes identity. Switching may read it but must not complete discovery.
        process.pending_resume_path = Some(resume_path.to_owned());
    }
    process.switch_origin = Some((process.tool_approval_scope, process.selector_generation));
    process.switch_pending = true;
    process.switch_generation = next_generation;
    process.switch_input_buffer.clear();
    process.switch_input_overflow_notified = false;
    Ok(())
}

fn finalize_switch_result<T>(
    terminal_id: &str,
    terminals: &TerminalState,
    result: Result<(&str, T), String>,
) -> Result<T, TerminalSwitchError> {
    match result {
        Ok((path, value)) => {
            if let Err(message) = verify_switch_target(terminal_id, path, terminals) {
                return Err(fail_switch_input(terminal_id, terminals, message));
            }
            finish_successful_switch_input(terminal_id, path, terminals)?;
            Ok(value)
        }
        Err(error) => Err(fail_switch_input(terminal_id, terminals, error)),
    }
}

fn fail_switch_input(
    terminal_id: &str,
    terminals: &TerminalState,
    message: String,
) -> TerminalSwitchError {
    let mut processes = lock_processes(terminals);
    let Some(process) = processes.get_mut(terminal_id) else {
        return TerminalSwitchError::new("terminal_switch_failed", message);
    };
    process.switch_pending = false;
    process.switch_input_overflow_notified = false;
    let buffered = std::mem::take(&mut process.switch_input_buffer);
    if buffered.is_empty() {
        return TerminalSwitchError::new("terminal_switch_failed", message);
    }

    let recovery = SwitchInputRecovery::new(terminal_id, process.switch_generation, buffered);
    let metadata = recovery.metadata(terminal_id);
    process.switch_recovery = Some(recovery);
    TerminalSwitchError::with_recovery("terminal_switch_input_recovery", message, metadata)
}

fn finish_successful_switch_input(
    terminal_id: &str,
    path: &str,
    terminals: &TerminalState,
) -> Result<(), TerminalSwitchError> {
    let (writer, completion, generation, token) = {
        let mut processes = lock_processes(terminals);
        let process = processes.get_mut(terminal_id).ok_or_else(|| {
            TerminalSwitchError::new(
                "terminal_switch_failed",
                format!("Терминал не найден: {terminal_id}"),
            )
        })?;
        // Discovery can publish another binding while the final file check is in flight.
        if !switch_target_matches(process, path) {
            drop(processes);
            return Err(fail_switch_input(
                terminal_id,
                terminals,
                SWITCH_BINDING_CHANGED.to_owned(),
            ));
        }
        let buffered = std::mem::take(&mut process.switch_input_buffer);
        process.switch_pending = false;
        process.switch_input_overflow_notified = false;
        if buffered.is_empty() {
            return Ok(());
        }

        let mut recovery =
            SwitchInputRecovery::new(terminal_id, process.switch_generation, buffered);
        let writer = match process.writer.clone() {
            Some(writer) => writer,
            None => {
                let metadata = recovery.metadata(terminal_id);
                process.switch_recovery = Some(recovery);
                return Err(TerminalSwitchError::with_recovery(
                    "terminal_switch_input_recovery",
                    "Процесс OMP завершился до отправки сохранённого ввода",
                    metadata,
                ));
            }
        };
        let completion = match writer.enqueue_request(recovery.buffer.clone(), true) {
            Ok(Some(completion)) => completion,
            Ok(None) => unreachable!("confirmed PTY request must return a completion receiver"),
            Err(error) => {
                let metadata = recovery.metadata(terminal_id);
                process.switch_recovery = Some(recovery);
                return Err(TerminalSwitchError::with_recovery(
                    "terminal_switch_input_recovery",
                    format!("Не удалось поставить сохранённый ввод в очередь: {error}"),
                    metadata,
                ));
            }
        };
        recovery.state = SwitchInputRecoveryState::Sending;
        let generation = recovery.generation;
        let token = recovery.token.clone();
        process.switch_recovery = Some(recovery);
        (writer, completion, generation, token)
    };

    let result = writer.wait_for_completion(completion);
    let mut processes = lock_processes(terminals);
    let process = processes.get_mut(terminal_id).ok_or_else(|| {
        TerminalSwitchError::new(
            "terminal_switch_failed",
            "Терминал был закрыт во время отправки сохранённого ввода",
        )
    })?;
    let Some(recovery) = process.switch_recovery.as_mut() else {
        return Err(TerminalSwitchError::new(
            "terminal_switch_recovery_stale",
            "Состояние сохранённого ввода уже изменилось",
        ));
    };
    if recovery.generation != generation || recovery.token != token {
        return Err(TerminalSwitchError::new(
            "terminal_switch_recovery_stale",
            "Состояние сохранённого ввода уже изменилось",
        ));
    }
    match result {
        Ok(()) => {
            process.switch_recovery = None;
            Ok(())
        }
        Err(error) => {
            recovery.state = SwitchInputRecoveryState::FailedSend;
            let metadata = recovery.metadata(terminal_id);
            Err(TerminalSwitchError::with_recovery(
                "terminal_switch_recovery_send_failed",
                format!("Не удалось отправить сохранённый ввод: {error}"),
                metadata,
            ))
        }
    }
}

#[tauri::command]
pub async fn send_switch_input_recovery(
    request: SwitchInputRecoveryRequest,
    app: AppHandle,
) -> Result<(), TerminalSwitchError> {
    tauri::async_runtime::spawn_blocking(move || {
        let terminals = app.state::<TerminalState>();
        send_switch_input_recovery_blocking(&request, &terminals)
    })
    .await
    .map_err(|error| {
        TerminalSwitchError::new(
            "backend_join_failed",
            format!("Не удалось дождаться отправки сохранённого ввода: {error}"),
        )
    })?
}

fn send_switch_input_recovery_blocking(
    request: &SwitchInputRecoveryRequest,
    terminals: &TerminalState,
) -> Result<(), TerminalSwitchError> {
    let (writer, completion) = {
        let mut processes = lock_processes(terminals);
        let process = processes.get_mut(&request.terminal_id).ok_or_else(|| {
            TerminalSwitchError::new(
                "terminal_switch_recovery_stale",
                format!("Терминал не найден: {}", request.terminal_id),
            )
        })?;
        let writer = process.writer.clone().ok_or_else(|| {
            TerminalSwitchError::new("terminal_switch_recovery_stale", "Процесс OMP уже завершён")
        })?;
        let recovery = process.switch_recovery.as_mut().ok_or_else(|| {
            TerminalSwitchError::new(
                "terminal_switch_recovery_stale",
                "Сохранённый ввод уже обработан",
            )
        })?;
        if recovery.generation != request.generation || recovery.token != request.token {
            return Err(TerminalSwitchError::with_recovery(
                "terminal_switch_recovery_stale",
                "Состояние сохранённого ввода уже изменилось",
                recovery.metadata(&request.terminal_id),
            ));
        }
        if recovery.state != SwitchInputRecoveryState::Pending {
            return Err(TerminalSwitchError::with_recovery(
                "terminal_switch_recovery_stale",
                "Повторная отправка сохранённого ввода запрещена",
                recovery.metadata(&request.terminal_id),
            ));
        }

        recovery.state = SwitchInputRecoveryState::Sending;
        let completion = match writer.enqueue_request(recovery.buffer.clone(), true) {
            Ok(Some(completion)) => completion,
            Ok(None) => unreachable!("confirmed PTY request must return a completion receiver"),
            Err(error) => {
                recovery.state = SwitchInputRecoveryState::FailedSend;
                return Err(TerminalSwitchError::with_recovery(
                    "terminal_switch_recovery_send_failed",
                    format!("Не удалось поставить сохранённый ввод в очередь: {error}"),
                    recovery.metadata(&request.terminal_id),
                ));
            }
        };
        (writer, completion)
    };

    let result = writer.wait_for_completion(completion);
    let mut processes = lock_processes(terminals);
    let process = processes.get_mut(&request.terminal_id).ok_or_else(|| {
        TerminalSwitchError::new(
            "terminal_switch_recovery_stale",
            "Терминал был закрыт во время отправки сохранённого ввода",
        )
    })?;
    let Some(recovery) = process.switch_recovery.as_mut() else {
        return Err(TerminalSwitchError::new(
            "terminal_switch_recovery_stale",
            "Сохранённый ввод уже обработан",
        ));
    };
    if recovery.generation != request.generation || recovery.token != request.token {
        return Err(TerminalSwitchError::new(
            "terminal_switch_recovery_stale",
            "Состояние сохранённого ввода уже изменилось",
        ));
    }
    match result {
        Ok(()) => {
            process.switch_recovery = None;
            Ok(())
        }
        Err(error) => {
            recovery.state = SwitchInputRecoveryState::FailedSend;
            Err(TerminalSwitchError::with_recovery(
                "terminal_switch_recovery_send_failed",
                format!("Не удалось отправить сохранённый ввод: {error}"),
                recovery.metadata(&request.terminal_id),
            ))
        }
    }
}

#[tauri::command]
pub fn discard_switch_input_recovery(
    request: SwitchInputRecoveryRequest,
    terminals: State<'_, TerminalState>,
) -> Result<(), TerminalSwitchError> {
    discard_switch_input_recovery_from_state(&request, &terminals)
}

fn discard_switch_input_recovery_from_state(
    request: &SwitchInputRecoveryRequest,
    terminals: &TerminalState,
) -> Result<(), TerminalSwitchError> {
    let mut processes = lock_processes(terminals);
    let process = processes.get_mut(&request.terminal_id).ok_or_else(|| {
        TerminalSwitchError::new(
            "terminal_switch_recovery_stale",
            format!("Терминал не найден: {}", request.terminal_id),
        )
    })?;
    let recovery = process.switch_recovery.as_ref().ok_or_else(|| {
        TerminalSwitchError::new(
            "terminal_switch_recovery_stale",
            "Сохранённый ввод уже обработан",
        )
    })?;
    if recovery.generation != request.generation || recovery.token != request.token {
        return Err(TerminalSwitchError::with_recovery(
            "terminal_switch_recovery_stale",
            "Состояние сохранённого ввода уже изменилось",
            recovery.metadata(&request.terminal_id),
        ));
    }
    if recovery.state == SwitchInputRecoveryState::Sending {
        return Err(TerminalSwitchError::with_recovery(
            "terminal_switch_recovery_busy",
            "Отправка сохранённого ввода уже выполняется",
            recovery.metadata(&request.terminal_id),
        ));
    }
    process.switch_recovery = None;
    Ok(())
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionRuntimeState {
    model: Option<String>,
    model_role: Option<String>,
    thinking_level: Option<String>,
    configured_thinking_level: Option<String>,
    thinking_reset: bool,
}

impl SessionRuntimeState {
    // Only explicit selectors in this PTY's first new transcript are startup state.
    // Retry/health/message records are not a claim about the next primary model.
    fn observe_startup(&mut self, value: &Value) {
        match value.get("type").and_then(Value::as_str) {
            Some("retry_fallback_applied") => *self = Self::default(),
            Some("model_change" | "thinking_level_change") => {
                if let Some(event) = runtime_event_from_value("", value) {
                    if is_temporary_selector(&event) {
                        *self = Self::default();
                    } else {
                        if event.model.is_some()
                            && self.model.is_some()
                            && self.model != event.model
                        {
                            *self = Self::default();
                        }
                        self.apply(event);
                    }
                }
            }
            _ => {}
        }
    }

    fn from_request(request: &SwitchRequest) -> Self {
        Self {
            model: request.current_model.clone(),
            model_role: None,
            thinking_level: request.current_thinking.clone(),
            configured_thinking_level: request.current_thinking_configured.clone(),
            thinking_reset: request.current_thinking_reset,
        }
    }

    fn apply(&mut self, event: PtyRuntimeEvent) {
        if let Some(model) = event.model {
            if is_fallback_return(
                event.model_role.as_deref().unwrap_or("default"),
                event.resolved_model_is_fallback,
            ) {
                self.thinking_level = None;
                self.configured_thinking_level = None;
                self.thinking_reset = false;
            }
            self.model = Some(model);
            self.model_role = Some(if event.kind == PtyRuntimeEventKind::RetryFallbackApplied {
                "fallback".to_owned()
            } else {
                resolved_selector_role(event.model_role, event.resolved_model_is_fallback)
            });
        }
        if event.kind == PtyRuntimeEventKind::ThinkingLevelChange
            && event.thinking_level.is_none()
            && event.configured_thinking_level.is_none()
        {
            self.thinking_level = None;
            self.configured_thinking_level = None;
            self.thinking_reset = true;
            return;
        }
        if event.thinking_level.is_some() || event.configured_thinking_level.is_some() {
            self.thinking_reset = false;
        }
        if let Some(thinking_level) = event.thinking_level {
            self.thinking_level = Some(thinking_level);
        }
        if let Some(configured) = event.configured_thinking_level {
            self.configured_thinking_level = Some(configured);
        }
    }
}

struct RuntimeCursor {
    offset: u64,
    complete_offset: u64,
    line: Vec<u8>,
    line_overflow: bool,
}

impl RuntimeCursor {
    fn at_end(path: &Path) -> Result<Self, String> {
        let offset = fs::metadata(path)
            .map_err(|error| {
                format!(
                    "Не удалось прочитать файл сессии {}: {error}",
                    path.display()
                )
            })?
            .len();
        Ok(Self {
            offset,
            complete_offset: offset,
            line: Vec::with_capacity(1024),
            line_overflow: false,
        })
    }

    fn note_read(&mut self, bytes: &[u8]) {
        if let Some(last) = bytes.iter().rposition(|byte| *byte == b'\n') {
            self.complete_offset = self.offset.saturating_add(last as u64 + 1);
        }
        self.offset = self.offset.saturating_add(bytes.len() as u64);
    }
}

fn model_switch_input(selector: &str) -> Vec<u8> {
    let mut input = Vec::with_capacity(
        OMP_MODEL_SWITCH_ESC.len() + selector.len() + OMP_MODEL_SWITCH_SUFFIX.len(),
    );
    input.extend_from_slice(OMP_MODEL_SWITCH_ESC);
    input.extend_from_slice(selector.as_bytes());
    input.extend_from_slice(OMP_MODEL_SWITCH_SUFFIX);
    input
}

fn perform_terminal_switch(
    request: &SwitchRequest,
    resume_path: &str,
    terminals: &TerminalState,
) -> Result<TerminalRuntime, String> {
    let path = Path::new(resume_path);
    let mut cursor = RuntimeCursor::at_end(path)?;
    let mut runtime = SessionRuntimeState::from_request(request);
    let model_changed = runtime
        .model
        .as_deref()
        .is_none_or(|model| !model.eq_ignore_ascii_case(&request.model_selector));

    if model_changed {
        let input = model_switch_input(&request.model_selector);
        write_switch_input(&request.terminal_id, resume_path, input, terminals)?;
        wait_for_runtime_state(
            &request.terminal_id,
            path,
            &mut cursor,
            &mut runtime,
            |state| {
                state
                    .model
                    .as_deref()
                    .is_some_and(|model| model.eq_ignore_ascii_case(&request.model_selector))
            },
            "OMP не подтвердил смену модели за 5 секунд",
            terminals,
        )?;
        settle_runtime_state(path, &mut cursor, &mut runtime)?;
    }

    let current = runtime
        .configured_thinking_level
        .as_deref()
        .or(runtime.thinking_level.as_deref());
    if unsupported_persistent(current, &request.supported_thinking) {
        return Err(SWITCH_THINKING_UNCONFIRMED.to_owned());
    }

    if let Some(target) = request.thinking_level.as_deref() {
        if runtime.thinking_reset {
            return Err(SWITCH_THINKING_UNCONFIRMED.to_owned());
        }
        apply_thinking_level(
            &request.terminal_id,
            target,
            &request.supported_thinking,
            path,
            &mut cursor,
            &mut runtime,
            terminals,
        )?;
    }

    Ok(TerminalRuntime {
        terminal_id: request.terminal_id.clone(),
        model: runtime
            .model
            .unwrap_or_else(|| request.model_selector.clone()),
        model_role: runtime.model_role,
        thinking_level: runtime
            .thinking_level
            .or_else(|| request.thinking_level.clone()),
        configured_thinking_level: runtime
            .configured_thinking_level
            .or_else(|| request.thinking_level.clone()),
        thinking_reset: runtime.thinking_reset,
        session_path: Some(resume_path.to_owned()),
        verified_through: Some(cursor.complete_offset),
    })
}

const SWITCH_THINKING_UNCONFIRMED: &str =
    "Уровень рассуждений ещё не подтверждён. Выберите модель и уровень в терминале.";

fn unsupported_persistent(current: Option<&str>, supported: &[String]) -> bool {
    current == Some("persistent") && !supported.iter().any(|level| level == "persistent")
}

fn switch_needs_confirmed_thinking(request: &SwitchRequest, pending_fresh: bool) -> bool {
    let current = request
        .current_thinking_configured
        .as_deref()
        .or(request.current_thinking.as_deref());
    // An unconfirmed resume can carry persistent from a different model,
    // even if the destination also supports it.
    (request.thinking_level.is_some()
        && (request.current_thinking_reset
            || request
                .current_model
                .as_deref()
                .is_none_or(|model| model.trim().is_empty())
            || current.is_none_or(|level| !THINKING_LEVELS.contains(&level))))
        || (request.current_model.is_none() && current == Some("persistent"))
        || (pending_fresh && unsupported_persistent(current, &request.supported_thinking))
}

fn pending_fresh_switch_plan(
    request: &SwitchRequest,
) -> Result<(Vec<u8>, TerminalRuntime), String> {
    let runtime = SessionRuntimeState::from_request(request);
    let model_changed = runtime
        .model
        .as_deref()
        .is_none_or(|model| !model.eq_ignore_ascii_case(&request.model_selector));
    let mut input = Vec::new();
    if model_changed {
        input.extend_from_slice(&model_switch_input(&request.model_selector));
    }

    let mut thinking_level = runtime.thinking_level.clone();
    let mut configured_thinking_level = runtime.configured_thinking_level.clone();
    if let Some(target) = request.thinking_level.as_deref() {
        let levels = thinking_cycle(&request.supported_thinking);
        let target_index = levels
            .iter()
            .position(|level| level == target)
            .ok_or_else(|| format!("Модель не поддерживает уровень рассуждений: {target}"))?;
        let current = configured_thinking_level
            .as_deref()
            .or(thinking_level.as_deref())
            .ok_or_else(|| SWITCH_THINKING_UNCONFIRMED.to_owned())?;
        let current = normalize_thinking_level(current, &levels);
        let current_index = levels
            .iter()
            .position(|level| level == current)
            .ok_or_else(|| format!("Неизвестный текущий уровень рассуждений: {current}"))?;
        let steps = (target_index + levels.len() - current_index) % levels.len();
        for _ in 0..steps {
            input.extend_from_slice(OMP_THINKING_CYCLE_ESC);
        }
        thinking_level = Some(target.to_owned());
        configured_thinking_level = Some(target.to_owned());
    }

    Ok((
        input,
        TerminalRuntime {
            terminal_id: request.terminal_id.clone(),
            model: if model_changed {
                request.model_selector.clone()
            } else {
                runtime
                    .model
                    .unwrap_or_else(|| request.model_selector.clone())
            },
            model_role: runtime.model_role,
            thinking_level: thinking_level.or_else(|| request.thinking_level.clone()),
            configured_thinking_level: configured_thinking_level
                .or_else(|| request.thinking_level.clone()),
            thinking_reset: runtime.thinking_reset,
            session_path: None,
            verified_through: None,
        },
    ))
}

fn perform_pending_fresh_terminal_switch(
    request: &SwitchRequest,
    resume_path: &str,
    terminals: &TerminalState,
) -> Result<TerminalRuntime, String> {
    let (input, runtime) = pending_fresh_switch_plan(request)?;
    if !input.is_empty() {
        write_switch_input(&request.terminal_id, resume_path, input, terminals)?;
    }
    Ok(runtime)
}

fn apply_thinking_level(
    terminal_id: &str,
    target: &str,
    supported: &[String],
    path: &Path,
    cursor: &mut RuntimeCursor,
    runtime: &mut SessionRuntimeState,
    terminals: &TerminalState,
) -> Result<(), String> {
    let levels = thinking_cycle(supported);
    let target_index = levels
        .iter()
        .position(|level| level == target)
        .ok_or_else(|| format!("Модель не поддерживает уровень рассуждений: {target}"))?;
    let current = runtime
        .configured_thinking_level
        .as_deref()
        .or(runtime.thinking_level.as_deref())
        .ok_or_else(|| SWITCH_THINKING_UNCONFIRMED.to_owned())?;
    let current = normalize_thinking_level(current, &levels);
    let current_index = levels
        .iter()
        .position(|level| level == current)
        .ok_or_else(|| format!("Неизвестный текущий уровень рассуждений: {current}"))?;
    let steps = (target_index + levels.len() - current_index) % levels.len();

    for step in 1..=steps {
        let expected = levels[(current_index + step) % levels.len()].clone();
        write_switch_input(
            terminal_id,
            &path.to_string_lossy(),
            OMP_THINKING_CYCLE_ESC.to_vec(),
            terminals,
        )?;
        wait_for_runtime_state(
            terminal_id,
            path,
            cursor,
            runtime,
            |state| {
                state
                    .configured_thinking_level
                    .as_deref()
                    .or(state.thinking_level.as_deref())
                    == Some(expected.as_str())
            },
            "OMP не подтвердил уровень рассуждений за 5 секунд",
            terminals,
        )?;
    }
    Ok(())
}

fn thinking_cycle(supported: &[String]) -> Vec<String> {
    let mut levels = vec!["off".to_owned(), "auto".to_owned()];
    for level in supported {
        if !levels.contains(level) {
            levels.push(level.clone());
        }
    }
    levels
}

fn normalize_thinking_level<'a>(level: &str, levels: &'a [String]) -> &'a str {
    let normalized = if level == "inherit" { "off" } else { level };
    if let Some(exact) = levels
        .iter()
        .find(|candidate| candidate.as_str() == normalized)
    {
        return exact;
    }
    let Some(target_rank) = THINKING_LEVELS
        .iter()
        .position(|candidate| *candidate == normalized)
    else {
        return levels.first().map(String::as_str).unwrap_or("off");
    };
    levels
        .iter()
        .filter_map(|candidate| {
            let rank = THINKING_LEVELS
                .iter()
                .position(|known| *known == candidate.as_str())?;
            if matches!(candidate.as_str(), "off" | "auto" | "persistent") {
                return None;
            }
            Some((candidate.as_str(), rank.abs_diff(target_rank), rank))
        })
        .min_by_key(|(_, distance, rank)| (*distance, *rank))
        .map(|(candidate, _, _)| candidate)
        .unwrap_or_else(|| levels.first().map(String::as_str).unwrap_or("off"))
}

fn wait_for_runtime_state<F>(
    terminal_id: &str,
    path: &Path,
    cursor: &mut RuntimeCursor,
    runtime: &mut SessionRuntimeState,
    ready: F,
    timeout_message: &str,
    terminals: &TerminalState,
) -> Result<(), String>
where
    F: Fn(&SessionRuntimeState) -> bool,
{
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        read_runtime_updates(path, cursor, runtime)?;
        if ready(runtime) {
            return Ok(());
        }
        ensure_terminal_alive(terminal_id, terminals)?;
        if Instant::now() >= deadline {
            return Err(timeout_message.to_owned());
        }
        thread::sleep(Duration::from_millis(25));
    }
}

fn settle_runtime_state(
    path: &Path,
    cursor: &mut RuntimeCursor,
    runtime: &mut SessionRuntimeState,
) -> Result<(), String> {
    let deadline = Instant::now() + Duration::from_millis(500);
    let mut quiet_until = Instant::now() + Duration::from_millis(100);
    loop {
        if read_runtime_updates(path, cursor, runtime)? {
            quiet_until = Instant::now() + Duration::from_millis(100);
        }
        let now = Instant::now();
        if now >= quiet_until || now >= deadline {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(25));
    }
}

fn read_runtime_updates(
    path: &Path,
    cursor: &mut RuntimeCursor,
    runtime: &mut SessionRuntimeState,
) -> Result<bool, String> {
    let length = fs::metadata(path)
        .map_err(|error| {
            format!(
                "Не удалось прочитать файл сессии {}: {error}",
                path.display()
            )
        })?
        .len();
    if length < cursor.offset {
        return Err("Файл сессии был перезаписан во время смены модели".to_owned());
    }
    if length == cursor.offset {
        return Ok(false);
    }

    let mut file = fs::File::open(path)
        .map_err(|error| format!("Не удалось открыть файл сессии {}: {error}", path.display()))?;
    file.seek(SeekFrom::Start(cursor.offset)).map_err(|error| {
        format!(
            "Не удалось перейти по файлу сессии {}: {error}",
            path.display()
        )
    })?;
    let mut changed = false;
    let mut buffer = [0_u8; 8192];
    loop {
        let read = file.read(&mut buffer).map_err(|error| {
            format!(
                "Не удалось прочитать файл сессии {}: {error}",
                path.display()
            )
        })?;
        if read == 0 {
            break;
        }
        cursor.note_read(&buffer[..read]);
        // This reader can beat the runtime watcher. A temporary role matching
        // the requested name is not confirmation of the model or the effort.
        let mut temporary = false;
        feed_runtime_lines(
            &buffer[..read],
            &mut cursor.line,
            &mut cursor.line_overflow,
            |line, _| {
                if let Some(event) = runtime_event_from_line("", line) {
                    temporary |= is_temporary_selector(&event);
                    if !temporary {
                        runtime.apply(event);
                    }
                    changed = true;
                }
            },
        );
        if temporary {
            return Err(
                "OMP временно сменил модель. Проверьте текущую модель в терминале.".to_owned(),
            );
        }
    }
    Ok(changed)
}

fn write_switch_input(
    terminal_id: &str,
    resume_path: &str,
    data: Vec<u8>,
    terminals: &TerminalState,
) -> Result<(), String> {
    verify_switch_target(terminal_id, resume_path, terminals)?;
    let (writer, completion) = {
        let processes = lock_processes(terminals);
        let process = processes
            .get(terminal_id)
            .ok_or_else(|| format!("Терминал не найден: {terminal_id}"))?;
        if process.exited || process.exit_pending {
            return Err("Процесс OMP уже завершён".to_owned());
        }
        if !switch_target_matches(process, resume_path) {
            return Err(SWITCH_BINDING_CHANGED.to_owned());
        }
        let writer = process
            .writer
            .clone()
            .ok_or_else(|| "Процесс OMP уже завершён".to_owned())?;
        let completion = writer
            .enqueue_request(data, true)?
            .expect("confirmed PTY request");
        (writer, completion)
    };
    writer
        .wait_for_completion(completion)
        .map_err(|error| format!("Не удалось отправить команду смены модели в OMP: {error}"))
}

fn ensure_terminal_alive(terminal_id: &str, terminals: &TerminalState) -> Result<(), String> {
    let processes = lock_processes(terminals);
    let process = processes
        .get(terminal_id)
        .ok_or_else(|| format!("Терминал не найден: {terminal_id}"))?;
    if process.exited || process.exit_pending {
        Err("Процесс OMP завершился во время смены модели".to_owned())
    } else {
        Ok(())
    }
}

fn validate_switch_request(request: &SwitchRequest) -> Result<(), String> {
    let selector = request.model_selector.as_str();
    let Some((provider, model)) = selector.split_once('/') else {
        return Err("Selector модели должен иметь формат provider/model".to_owned());
    };
    if provider.is_empty()
        || model.is_empty()
        || selector
            .chars()
            .any(|character| character.is_whitespace() || character.is_control())
    {
        return Err("Некорректный selector модели".to_owned());
    }
    if request
        .supported_thinking
        .iter()
        .any(|level| !THINKING_LEVELS.contains(&level.as_str()))
    {
        return Err("Модель содержит неизвестный уровень рассуждений".to_owned());
    }
    if let Some(level) = request.thinking_level.as_deref() {
        if !request
            .supported_thinking
            .iter()
            .any(|candidate| candidate == level)
        {
            return Err(format!(
                "Модель не поддерживает уровень рассуждений: {level}"
            ));
        }
    }
    Ok(())
}

/// Converts native Windows paths at the OMP CLI boundary. `CommandBuilder::cwd`
/// intentionally keeps the native path because it is consumed by CreateProcess,
/// while Bun receives the forward-slash form through `--cwd`, `--config`, and `--resume`.
fn cli_path_arg(path: &str) -> String {
    #[cfg(windows)]
    {
        let normalized = normalize_windows_verbatim_path(PathBuf::from(path));
        normalized.to_string_lossy().replace('\\', "/")
    }
    #[cfg(not(windows))]
    {
        path.to_owned()
    }
}

fn initial_agent_args_with_config(
    cwd: &str,
    resume_path: Option<&str>,
    config_paths: &[PathBuf],
) -> Vec<String> {
    let mut args = vec!["--cwd".to_owned(), cli_path_arg(cwd)];
    for config_path in config_paths {
        args.push("--config".to_owned());
        args.push(cli_path_arg(&config_path.to_string_lossy()));
    }
    if let Some(resume_path) = resume_path {
        args.push("--resume".to_owned());
        args.push(cli_path_arg(resume_path));
    }
    args
}

fn validate_resume_model_override<'a>(
    selector: Option<&'a str>,
    resume_path: Option<&str>,
    restartable: bool,
) -> Result<Option<&'a str>, String> {
    let Some(selector) = selector else {
        return Ok(None);
    };
    if !restartable || resume_path.is_none() {
        return Err("Модель можно указать только при возобновлении сохранённой сессии".to_owned());
    }
    validate_resume_selector(selector)?;
    Ok(Some(selector))
}

fn resume_override_args(
    selector: Option<&str>,
    level: Option<&str>,
    resume_path: Option<&str>,
    restartable: bool,
    has_exact_identity: bool,
) -> Result<Vec<String>, String> {
    if selector.is_some() && !has_exact_identity {
        return Err(REOPEN_SESSION_UNAVAILABLE.to_owned());
    }
    let selector = validate_resume_model_override(selector, resume_path, restartable)?;
    let mut args = Vec::new();
    if let Some(selector) = selector {
        args.extend(["--model".to_owned(), selector.to_owned()]);
    }
    if let Some(level) = level {
        if selector.is_none() || !THINKING_LEVELS.contains(&level) {
            return Err(
                "Уровень рассуждений можно указать только с выбранной моделью при возобновлении"
                    .to_owned(),
            );
        }
        args.extend(["--thinking".to_owned(), level.to_owned()]);
    }
    Ok(args)
}

fn validate_resume_selector(selector: &str) -> Result<(), String> {
    let Some((provider, model)) = selector.split_once('/') else {
        return Err("Selector модели должен иметь формат provider/model".to_owned());
    };
    if !provider
        .as_bytes()
        .first()
        .is_some_and(u8::is_ascii_alphanumeric)
        || model.is_empty()
        || selector.len() > 512
        || selector
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || ",*?[]".contains(c))
    {
        return Err("Некорректный selector модели для возобновления".to_owned());
    }
    Ok(())
}

fn initial_terminal_args_with_config(
    cwd: &str,
    resume_path: Option<&str>,
    config_paths: &[PathBuf],
    session_root: &Path,
) -> Result<Vec<String>, String> {
    let mut args = initial_agent_args_with_config(cwd, resume_path, config_paths);
    if resume_path.is_some() {
        return Ok(args);
    }
    let directory = session_root.join(encode_session_dir_name(cwd));
    fs::create_dir_all(&directory).map_err(|error| {
        format!(
            "Не удалось создать папку сессии {}: {error}",
            directory.display()
        )
    })?;
    args.push("--session-dir".to_owned());
    args.push(cli_path_arg(&directory.to_string_lossy()));
    Ok(args)
}
fn build_omp_command(
    executable: &str,
    cwd: &str,
    terminal_id: &str,
    provider_env: &HashMap<String, String>,
    args: &[String],
) -> CommandBuilder {
    let mut command = CommandBuilder::new(executable);
    command.cwd(Path::new(cwd));
    for arg in args {
        command.arg(arg);
    }
    for (key, value) in provider_env {
        command.env(key, value);
    }
    if args.first().is_some_and(|arg| arg == "update") {
        for key in GITHUB_AUTH_ENV_KEYS {
            command.env_remove(key);
        }
    }
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.env("TERM_PROGRAM", "OMP Desktop");
    command.env("TERM_SESSION_ID", terminal_id);
    // OMP does not identify Desktop's xterm renderer automatically. Advertise
    // OSC 8 support without overriding explicit runtime hyperlink opt-outs.
    if command.get_env("PI_FORCE_HYPERLINKS").is_none() {
        command.env("PI_FORCE_HYPERLINKS", "1");
    }
    command
}

fn effort_renderer_path_for_launch(
    verified: Option<&str>,
    requested: Option<&str>,
) -> Option<String> {
    verified.map(|canonical| requested.unwrap_or(canonical).to_owned())
}

fn checked_ordinary_resume_lease_path(
    path: &str,
    session_root: &Path,
    lease: &SessionLease,
) -> Result<PathBuf, String> {
    let current = validated_session_file(path, session_root)?;
    if current != Path::new(path) || !lease.owns_path(&current) {
        return Err("[session_lease_failed] Lease не соответствует сессии для запуска".to_owned());
    }
    Ok(current)
}

fn resume_origin_after_lease(
    resume_path: Option<&str>,
    session_root: &Path,
    resume_identity: Option<&ResumeIdentity>,
    cwd: &str,
    session_lease: Option<&SessionLease>,
) -> Result<Option<String>, String> {
    let saved_work_origin = if let Some(identity) = resume_identity {
        let path = resume_path.ok_or_else(|| REOPEN_SESSION_UNAVAILABLE.to_owned())?;
        let path = Path::new(path);
        let stamp =
            checked_reopen_header_stamp(path, identity, cwd, identity.file_stamp.is_some())?;
        stamp.or_else(|| read_saved_work_file_stamp(path))
    } else if let Some(lease) = session_lease {
        let path = resume_path.ok_or_else(|| {
            "[session_lease_failed] Отсутствует путь сессии для запуска".to_owned()
        })?;
        let current = checked_ordinary_resume_lease_path(path, session_root, lease)?;
        // Re-read the current journal only after the exact cooperative lease
        // is held, before command / PTY creation. The earlier guard is not
        // authority for a replacement that occurred while waiting to launch.
        let (file, metadata) = validated_ordinary_resume_file(&current, cwd)?;
        checked_ordinary_resume_lease_path(path, session_root, lease)?;
        saved_work_file_stamp(&file, &metadata)
    } else {
        None
    };
    Ok(saved_work_origin)
}

#[allow(clippy::too_many_arguments)]
fn spawn_terminal_process(
    app: &AppHandle,
    terminals: &TerminalState,
    executable: &str,
    provider_env: &HashMap<String, String>,
    cwd: String,
    session_root: &Path,
    resume_path: Option<String>,
    renderer_resume_path: Option<&str>,
    args: Vec<String>,
    size: PtySize,
    restartable: bool,
    scoped_selection: bool,
    bridge_supported: bool,
    force_session_lease: bool,
    resume_identity: Option<&ResumeIdentity>,
) -> Result<TerminalStarted, String> {
    let terminal_id = format!(
        "terminal-{}-{}",
        std::process::id(),
        NEXT_TERMINAL_ID.fetch_add(1, Ordering::Relaxed)
    );
    let terminal_sessions_dir = terminal_sessions_dir(app)?;
    let breadcrumb_snapshot = snapshot_breadcrumbs(&terminal_sessions_dir);
    let session_lease = if restartable {
        resume_path
            .as_deref()
            .map(|path| {
                SessionLease::acquire(
                    Path::new(path),
                    SessionLeasePurpose::Resume,
                    force_session_lease,
                )
            })
            .transpose()?
    } else {
        None
    };
    let saved_work_origin = resume_origin_after_lease(
        resume_path.as_deref(),
        session_root,
        resume_identity,
        &cwd,
        session_lease.as_ref(),
    )?;
    let mut command = build_omp_command(executable, &cwd, &terminal_id, provider_env, &args);
    // Select the control path by capability, not by whether setup succeeded.
    let bridge_required = restartable && bridge_supported;
    let effort_bridge = if bridge_required {
        effort_bridge::EffortBridge::create(&mut command).ok()
    } else {
        None
    };
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(size)
        .map_err(|error| format!("Не удалось создать PTY: {error}"))?;
    #[cfg(unix)]
    let breadcrumb_name =
        breadcrumb_name_for_terminal(&terminal_id, pair.master.tty_name().as_deref());
    #[cfg(not(unix))]
    let breadcrumb_name = breadcrumb_name_for_terminal(&terminal_id, None);
    // Preserve the pre-PTY capture time; the actual PTY name is known only now.
    let breadcrumb_snapshot = own_breadcrumb_snapshot(
        breadcrumb_snapshot,
        &terminal_sessions_dir.join(&breadcrumb_name),
    );
    #[cfg(windows)]
    let containment = match WindowsJobObject::new() {
        Ok(job) => job,
        Err(error) => {
            let os_code = error.raw_os_error().unwrap_or(-1);
            crate::diagnostics::warn(
                "windows_job.create",
                &format!("CreateJobObject failed (code {os_code}): {error}"),
            );
            return Err(format!(
                "Не удалось создать Windows Job Object для изоляции OMP (код {os_code}: {error}). \
                 Проверьте политики безопасности Windows, ограничения прав или настройки антивируса/EDR."
            ));
        }
    };
    // OMP can append its activation and selectors before spawn_command returns.
    // Freeze only the file and EOF anchor here; parse history on the watcher thread.
    let resume_baseline = resume_path
        .as_deref()
        .filter(|_| restartable)
        .and_then(|path| fs::File::open(path).ok())
        .and_then(RuntimeWatchCursor::capture);
    let launched_at = OffsetDateTime::now_utc();
    let mut child = pair
        .slave
        .spawn_command(command)
        .map_err(|error| format!("Не удалось запустить OMP: {error}"))?;
    #[cfg(windows)]
    {
        let process_handle = child.as_raw_handle().ok_or_else(|| {
            "Не удалось получить Windows process handle для containment OMP".to_owned()
        })?;
        if let Err(error) = containment.assign(process_handle) {
            let os_code = error.raw_os_error().unwrap_or(-1);
            let _ = child.kill();
            crate::diagnostics::warn(
                "windows_job.assign",
                &format!("AssignProcessToJobObject failed (code {os_code}): {error}"),
            );
            let hint = if os_code == 5 {
                " (ERROR_ACCESS_DENIED: возможно, процесс уже входит в сторонний Job Object или ограничен политиками окружения)"
            } else {
                ""
            };
            return Err(format!(
                "Не удалось назначить OMP в Windows Job Object (код {os_code}: {error}){hint}. \
                 Запуск отклонён для предотвращения появления неуправляемых фоновых процессов."
            ));
        }
    }
    let process_id = child.process_id();
    // Pin the unreaped child before publishing the bridge or starting wait().
    // Without a pidfd there is no safe way to authenticate a late first accept.
    #[cfg(target_os = "linux")]
    let effort_bridge = effort_bridge.map(|bridge| bridge.bind_linux_owner(process_id));
    #[cfg(windows)]
    let effort_bridge = {
        let mut bridge = effort_bridge;
        if let (Some(bridge), Some(pid)) = (bridge.as_mut(), process_id) {
            bridge.bind_windows_owner(pid, &containment);
        }
        bridge
    };
    let control = SessionControl::for_launch(bridge_required, effort_bridge);
    let requires_bridge = control.requires_bridge();
    let killer = child.clone_killer();
    let reader = match pair.master.try_clone_reader() {
        Ok(reader) => reader,
        Err(error) => {
            let _ = child.kill();
            return Err(format!("Не удалось подключить вывод PTY: {error}"));
        }
    };
    let writer = match pair.master.take_writer() {
        Ok(writer) => writer,
        Err(error) => {
            let _ = child.kill();
            return Err(format!("Не удалось подключить ввод PTY: {error}"));
        }
    };
    #[cfg(windows)]
    let (writer, guard_cancellation) = {
        let guarded = process_id
            .ok_or_else(|| "Не удалось получить PID OMP для защиты ввода ConPTY".to_owned())
            .and_then(|pid| {
                crate::windows_terminal_input::GuardedWriter::spawn(
                    writer,
                    pid,
                    PTY_INPUT_WRITE_TIMEOUT,
                )
                .map_err(|error| format!("Не удалось запустить защиту ввода ConPTY: {error}"))
            });
        match guarded {
            Ok(guarded) => {
                let cancellation = guarded.cancellation();
                (
                    Box::new(guarded) as Box<dyn Write + Send>,
                    Some(cancellation),
                )
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
        }
    };
    drop(pair.slave);
    let writer_error_app = app.clone();
    let writer_error_terminal_id = terminal_id.clone();
    let writer = match spawn_terminal_writer(
        &terminal_id,
        writer,
        #[cfg(windows)]
        guard_cancellation,
        move |error| {
            emit_runtime_error(&writer_error_app, &writer_error_terminal_id, error);
        },
    ) {
        Ok(writer) => writer,
        Err(error) => {
            let _ = child.kill();
            #[cfg(windows)]
            let _ = child.wait();
            return Err(error);
        }
    };
    #[cfg(windows)]
    if let Err(error) = writer.enqueue(Vec::new(), true) {
        // An empty queued request flushes/reads R on the existing cancellable writer,
        // not the GUI thread. No user bytes can reach a PTY with an unready guard.
        writer.close();
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!(
            "Не удалось подготовить защиту ввода ConPTY: {error}"
        ));
    }
    let runtime_session_path = resume_path.clone();
    let tool_approval_scope = NEXT_TOOL_APPROVAL_SCOPE.fetch_add(1, Ordering::Relaxed);
    let (exit_sender, exit_receiver) = mpsc::sync_channel(1);
    let output = Arc::new(Mutex::new(TerminalOutputState::new(
        NEXT_OUTPUT_GENERATION.fetch_add(1, Ordering::Relaxed),
    )));

    let process = TerminalProcess {
        master: Some(pair.master),
        writer: Some(writer),
        killer: Some(killer),
        process_id,
        launched_at,
        tool_approval_scope,
        scoped_selection,
        control,
        selection_invalidated: false,
        selector_generation: 0,
        temporary_model: false,
        switch_origin: None,
        cwd: cwd.clone(),
        effort_renderer_path: effort_renderer_path_for_launch(
            resume_path.as_deref(),
            renderer_resume_path,
        ),
        resume_path,
        pending_resume_path: None,
        discovery_pending: false,
        session_lease,
        saved_work_origin,
        terminal_sessions_dir,
        breadcrumb_snapshot,
        breadcrumb_name,
        output: output.clone(),
        exit_pending: false,
        wait_returned: false,
        saved_stop_requested: false,
        exited: false,
        exit_code: None,
        exit_success: false,
        exit_error: None,
        thinking: false,
        restartable,
        switch_pending: false,
        switch_input_buffer: Vec::new(),
        switch_input_overflow_notified: false,
        exit_waiter: Some(exit_receiver),
        switch_generation: 0,
        switch_recovery: None,
        #[cfg(windows)]
        _containment: containment,
    };
    lock_processes(terminals).insert(terminal_id.clone(), process);
    let output_exit = match spawn_reader(
        app.clone(),
        terminal_id.clone(),
        output.clone(),
        reader,
        exit_sender,
    ) {
        Ok(output_exit) => output_exit,
        Err(error) => {
            drop(lock_processes(terminals).remove(&terminal_id));
            return Err(error);
        }
    };
    if let Err(error) = spawn_waiter(app.clone(), terminal_id.clone(), output_exit, move || {
        child.wait()
    }) {
        drop(lock_processes(terminals).remove(&terminal_id));
        return Err(error);
    }
    if restartable {
        if let Some(session_path) = runtime_session_path {
            spawn_runtime_watcher(
                app.clone(),
                terminal_id.clone(),
                session_path,
                output,
                tool_approval_scope,
                false,
                resume_baseline,
            );
        }
        spawn_session_watcher(app.clone(), terminal_id.clone());
    }

    Ok(TerminalStarted {
        terminal_id,
        tool_approval_scope,
        scoped_selection,
        effort_bridge: requires_bridge,
        restoring_selection: false,
        process_id,
        cwd,
    })
}

fn terminal_sessions_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(root) = env::var_os("PI_CODING_AGENT_DIR") {
        return Ok(PathBuf::from(root).join("terminal-sessions"));
    }
    app.path()
        .home_dir()
        .map(|home| home.join(".omp").join("agent").join("terminal-sessions"))
        .map_err(|error| format!("Не удалось определить папку terminal-sessions: {error}"))
}

fn snapshot_breadcrumbs(directory: &Path) -> HashMap<PathBuf, u128> {
    let Ok(entries) = fs::read_dir(directory) else {
        return HashMap::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            breadcrumb_modified(&path).map(|modified| (path, modified))
        })
        .collect()
}

fn own_breadcrumb_snapshot(
    mut snapshot: HashMap<PathBuf, u128>,
    direct: &Path,
) -> HashMap<PathBuf, u128> {
    // A new map drops both the neighboring paths and the directory-sized allocation.
    snapshot.remove_entry(direct).into_iter().collect()
}

fn breadcrumb_modified(path: &Path) -> Option<u128> {
    fs::metadata(path)
        .ok()?
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|duration| duration.as_nanos())
}

fn breadcrumb_name_for_terminal(terminal_id: &str, tty_name: Option<&Path>) -> String {
    // OMP prefers its actual stdin TTY identity over TERM_SESSION_ID on Unix.
    // Only the PTY allocated for this process is eligible; never scan other terminals.
    tty_name
        .and_then(Path::to_str)
        .and_then(|path| path.strip_prefix("/dev/"))
        .filter(|path| !path.is_empty())
        .map(|path| path.replace('/', "-"))
        .unwrap_or_else(|| format!("{BREADCRUMB_FILE_PREFIX}{terminal_id}"))
}

fn resolve_resume_path(
    breadcrumb_name: &str,
    cwd: &str,
    directory: &Path,
    snapshot: &HashMap<PathBuf, u128>,
) -> Option<String> {
    resolve_resume_path_for_current(breadcrumb_name, cwd, directory, snapshot, None)
}

fn resolve_resume_path_for_current(
    breadcrumb_name: &str,
    cwd: &str,
    directory: &Path,
    snapshot: &HashMap<PathBuf, u128>,
    current_path: Option<&str>,
) -> Option<String> {
    let direct = directory.join(breadcrumb_name);
    if !breadcrumb_changed(&direct, snapshot) {
        return None;
    }
    let path = read_breadcrumb(&direct, cwd)?;
    if current_path.is_some_and(|current| path_key(current) == path_key(&path)) {
        return None;
    }
    Some(path)
}

fn breadcrumb_changed(path: &Path, snapshot: &HashMap<PathBuf, u128>) -> bool {
    let Some(current) = breadcrumb_modified(path) else {
        return false;
    };
    snapshot
        .get(path)
        .is_none_or(|previous| current > *previous)
}

fn read_breadcrumb_state(path: &Path, cwd: &str) -> Option<(String, bool)> {
    let contents = fs::read_to_string(path).ok()?;
    let mut lines = contents.lines();
    let breadcrumb_cwd = lines.next()?.trim();
    let session_path = lines.next()?.trim();
    let fresh = lines.next().is_some_and(|marker| marker.trim() == "fresh");
    if path_key(breadcrumb_cwd) != path_key(cwd) || (!fresh && !Path::new(session_path).is_file()) {
        return None;
    }
    Some((session_path.to_owned(), fresh))
}

fn read_breadcrumb(path: &Path, cwd: &str) -> Option<String> {
    read_breadcrumb_state(path, cwd).map(|(session_path, _)| session_path)
}

fn is_pending_fresh_breadcrumb(
    breadcrumb_name: &str,
    cwd: &str,
    directory: &Path,
    expected_path: &str,
) -> bool {
    let breadcrumb = directory.join(breadcrumb_name);
    read_breadcrumb_state(&breadcrumb, cwd).is_some_and(|(session_path, fresh)| {
        fresh
            && path_key(&session_path) == path_key(expected_path)
            && !Path::new(&session_path).is_file()
    })
}

enum SessionDiscovery {
    PendingFresh {
        resume_path: String,
    },
    Ready {
        resume_path: String,
        session: Box<crate::models::SessionSummary>,
    },
}

fn discover_session(
    breadcrumb_name: &str,
    cwd: &str,
    directory: &Path,
    snapshot: &HashMap<PathBuf, u128>,
    current_path: Option<&str>,
) -> Option<SessionDiscovery> {
    let resume_path =
        resolve_resume_path_for_current(breadcrumb_name, cwd, directory, snapshot, current_path)?;
    if !Path::new(&resume_path).is_file() {
        return Some(SessionDiscovery::PendingFresh { resume_path });
    }
    let session = parse_session(Path::new(&resume_path)).ok().flatten()?;
    Some(SessionDiscovery::Ready {
        resume_path,
        session: Box::new(session),
    })
}

fn apply_known_session_title_pin(
    app: &AppHandle,
    session: &mut crate::models::SessionSummary,
) -> Result<(), String> {
    let settings_state = app.state::<SettingsState>();
    let Ok(settings) = settings_snapshot(app, &settings_state) else {
        return Ok(());
    };
    if settings.session_tab_title_pins.is_empty() {
        apply_session_title_pin(session, &settings, None)?;
    } else {
        let root = crate::settings::session_root(app, &settings)?;
        crate::sessions::apply_runtime_title_pin(session, &settings, &root)?;
    }
    apply_session_primary_provider_pin(session, &settings.primary_provider_pins);
    Ok(())
}

fn apply_handoff_session_titles(
    app: &AppHandle,
    previous_path: &str,
    active_path: &str,
    active_session: &mut crate::models::SessionSummary,
) -> Result<(), String> {
    let settings_state = app.state::<SettingsState>();
    let terminals = app.state::<TerminalState>();
    with_settings_transaction(app, &settings_state, |transaction| {
        let _session_file_guard = lock_session_files(&terminals);
        let root = crate::settings::session_root(app, transaction.candidate())?;
        let previous_literal = previous_path;
        let previous_path = validated_session_file(previous_literal, &root)?;
        let active_path = validated_session_file(active_path, &root)?;
        if path_key(previous_path.to_string_lossy().as_ref())
            == path_key(active_path.to_string_lossy().as_ref())
        {
            crate::sessions::apply_runtime_title_pin(
                active_session,
                transaction.candidate(),
                &root,
            )?;
            apply_session_primary_provider_pin(
                active_session,
                &transaction.candidate().primary_provider_pins,
            );
            return Ok(());
        }

        let mut previous_session = parse_session(&previous_path)?
            .ok_or_else(|| format!("В файле нет session header: {}", previous_path.display()))?;
        crate::sessions::preserve_transcript_root_alias(
            &mut previous_session,
            previous_literal,
            &root,
            &previous_path,
        );
        let previous_title_path = crate::sessions::apply_runtime_title_pin(
            &mut previous_session,
            transaction.candidate(),
            &root,
        )?;
        let active_title_path = crate::sessions::runtime_title_catalog_path(
            active_session,
            transaction.candidate(),
            &root,
        );
        let archive_label = match transaction.candidate().language.as_str() {
            "en" => "archive",
            "zh" => "归档",
            _ => "архив",
        };
        let previous_path_string = previous_path.to_string_lossy().into_owned();
        let active_path_string = active_path.to_string_lossy().into_owned();
        {
            let candidate = transaction.candidate_mut();
            apply_handoff_title_pins(
                (
                    &previous_title_path,
                    &previous_session.id,
                    &previous_session.cwd,
                    &previous_session.created_at,
                ),
                (
                    &active_title_path,
                    &active_session.id,
                    &active_session.cwd,
                    &active_session.created_at,
                ),
                &previous_session.title,
                candidate,
                archive_label,
                &root,
            )?;
            transfer_session_primary_provider_pin(
                &previous_path_string,
                &active_path_string,
                &mut candidate.primary_provider_pins,
            );
        }
        let next = transaction.candidate().clone();
        let mut projected = active_session.clone();
        crate::sessions::apply_runtime_title_pin(&mut projected, &next, &root)?;
        apply_session_primary_provider_pin(&mut projected, &next.primary_provider_pins);
        crate::settings::save_settings(app, &next)?;
        *active_session = projected;
        Ok(())
    })
}

struct DiscoveredSessionLease {
    // None on a return to the still-leased A after a lazy /new.
    lease: Option<SessionLease>,
    saved_work_origin: Option<String>,
}

enum ResumePathPoll {
    Stop,
    Continue,
    SelectionInvalidated(u64),
    LeaseFailed(String),
    Discovered {
        resume_path: String,
        previous_path: Option<String>,
        session_lease: Box<DiscoveredSessionLease>,
        output: SharedTerminalOutput,
        session: Box<crate::models::SessionSummary>,
    },
}

fn cache_resume_path(app: &AppHandle, terminal_id: &str) -> bool {
    let state = app.state::<TerminalState>();
    let poll = {
        let _session_file_guard = lock_session_files(&state);
        poll_resume_path_locked(terminal_id, &state)
    };
    finish_resume_path_poll(app, terminal_id, poll)
}

fn poll_resume_path_locked(terminal_id: &str, state: &TerminalState) -> ResumePathPoll {
    let context = {
        let processes = lock_processes(state);
        let Some(process) = processes.get(terminal_id) else {
            return ResumePathPoll::Stop;
        };
        if !process.restartable || process.exited || process.exit_pending {
            return ResumePathPoll::Stop;
        }
        if process.discovery_pending {
            return ResumePathPoll::Continue;
        }
        (
            process.cwd.clone(),
            process.terminal_sessions_dir.clone(),
            process.breadcrumb_snapshot.clone(),
            process.resume_path.clone(),
            process.output.clone(),
            process.breadcrumb_name.clone(),
            process.pending_resume_path.is_some() && process.resume_path.is_some(),
        )
    };
    let Some(discovery) = discover_session(
        &context.5,
        &context.0,
        &context.1,
        &context.2,
        if context.6 {
            None
        } else {
            context.3.as_deref()
        },
    ) else {
        return ResumePathPoll::Continue;
    };
    let (resume_path, session) = match discovery {
        SessionDiscovery::PendingFresh { resume_path } => {
            let mut processes = lock_processes(state);
            let Some(process) = processes.get_mut(terminal_id) else {
                return ResumePathPoll::Stop;
            };
            if !process.restartable || process.exited || process.exit_pending {
                return ResumePathPoll::Stop;
            }
            if process.pending_resume_path.as_deref() != Some(resume_path.as_str()) {
                let changed =
                    process.resume_path.is_some() || process.pending_resume_path.is_some();
                process.pending_resume_path = Some(resume_path);
                if changed && !process.selection_invalidated {
                    process.selection_invalidated = true;
                    return ResumePathPoll::SelectionInvalidated(process.tool_approval_scope);
                }
            }
            return ResumePathPoll::Continue;
        }
        SessionDiscovery::Ready {
            resume_path,
            session,
        } => (resume_path, session),
    };
    let lease = if context
        .3
        .as_ref()
        .is_some_and(|prior| path_key(prior) == path_key(&resume_path))
    {
        None
    } else {
        match SessionLease::acquire(
            Path::new(&resume_path),
            SessionLeasePurpose::RuntimeDiscovered,
            false,
        ) {
            Ok(lease) => Some(lease),
            Err(error) => return ResumePathPoll::LeaseFailed(error),
        }
    };
    let session_lease = DiscoveredSessionLease {
        lease,
        saved_work_origin: read_saved_work_file_stamp(Path::new(&resume_path)),
    };

    {
        let mut processes = lock_processes(state);
        let Some(process) = processes.get_mut(terminal_id) else {
            return ResumePathPoll::Stop;
        };
        if process.exited || process.exit_pending || !Arc::ptr_eq(&process.output, &context.4) {
            return ResumePathPoll::Stop;
        }
        // Reserve this transition before releasing session_files. The watcher and exit
        // waiter may both poll; the second must not mistake our lease for another owner.
        process.discovery_pending = true;
        if process
            .pending_resume_path
            .as_ref()
            .is_some_and(|pending| pending != &resume_path)
        {
            process.selection_invalidated = true;
        }
        process.pending_resume_path = Some(resume_path.clone());
    }
    ResumePathPoll::Discovered {
        resume_path,
        previous_path: context.3,
        session_lease: Box::new(session_lease),
        output: context.4,
        session,
    }
}

#[allow(clippy::too_many_arguments)]
fn publish_discovered_session<F>(
    state: &TerminalState,
    terminal_id: &str,
    resume_path: &str,
    renderer_path: &str,
    previous_path: Option<&str>,
    output: &SharedTerminalOutput,
    session_lease: DiscoveredSessionLease,
    publish: F,
) -> Option<u64>
where
    F: FnOnce(u64),
{
    let (previous_lease, scope) = {
        let mut processes = lock_processes(state);
        let process = processes.get_mut(terminal_id)?;
        if !process.restartable
            || process.exited
            || process.exit_pending
            || !Arc::ptr_eq(&process.output, output)
            || !process.discovery_pending
            || process.resume_path.as_deref() != previous_path
            || (session_lease.lease.is_none() && process.session_lease.is_none())
        {
            return None;
        }
        let initial_binding = process.resume_path.is_none() && !process.selection_invalidated;
        process.pending_resume_path = None;
        process.selection_invalidated = false;
        process.discovery_pending = false;
        process.resume_path = Some(resume_path.to_owned());
        process.effort_renderer_path = Some(renderer_path.to_owned());
        let scope = NEXT_TOOL_APPROVAL_SCOPE.fetch_add(1, Ordering::Relaxed);
        // Only a genuinely initial, same-path binding can carry an in-flight switch forward.
        if initial_binding
            && process.switch_pending
            && process.switch_origin
                == Some((process.tool_approval_scope, process.selector_generation))
        {
            process.switch_origin = Some((scope, 0));
        }
        process.selector_generation = 0;
        process.temporary_model = false;
        process.tool_approval_scope = scope;
        process.saved_work_origin = session_lease.saved_work_origin;
        let previous_lease = session_lease
            .lease
            .and_then(|lease| process.session_lease.replace(lease));
        // Event publication is serialized with close/exit and the path+lease transition.
        // The callback must not reacquire processes/session_files/settings.
        publish(scope);
        (previous_lease, scope)
    };
    drop(previous_lease);
    Some(scope)
}

fn selector_binding(
    process: &TerminalProcess,
    session: &crate::models::SessionSummary,
) -> Option<&'static str> {
    if process.resume_path.is_some() || process.selection_invalidated {
        return Some("handoff");
    }
    if !process.scoped_selection {
        return None;
    }
    // A generic pending path is also set by begin_terminal_switch for an existing file.
    // Only the first session header created during this launch is startup evidence.
    let created = OffsetDateTime::parse(&session.created_at, &Rfc3339).ok();
    Some(match created {
        Some(time) if time < process.launched_at => "restored",
        Some(time)
            if time <= OffsetDateTime::now_utc()
                && session.parent_session_path.is_none()
                && crate::sessions::lexical_path_key(&session.cwd)
                    == crate::sessions::lexical_path_key(&process.cwd) =>
        {
            "fresh"
        }
        _ => "handoff",
    })
}

fn finish_resume_path_poll(app: &AppHandle, terminal_id: &str, poll: ResumePathPoll) -> bool {
    let (resume_path, previous_path, session_lease, output, mut session) = match poll {
        ResumePathPoll::Stop => return true,
        ResumePathPoll::Continue => return false,
        ResumePathPoll::SelectionInvalidated(scope) => {
            let _ = app.emit(
                "pty-selection",
                serde_json::json!({
                    "kind": "invalidated", "terminalId": terminal_id, "scope": scope
                }),
            );
            return false;
        }
        ResumePathPoll::LeaseFailed(error) => {
            emit_runtime_error(app, terminal_id, error);
            let state = app.state::<TerminalState>();
            if let Some(process) = lock_processes(&state).get_mut(terminal_id) {
                if let Some(killer) = process.killer.as_mut() {
                    let _ = killer.kill();
                }
            }
            return true;
        }
        ResumePathPoll::Discovered {
            resume_path,
            previous_path,
            session_lease,
            output,
            session,
        } => (resume_path, previous_path, session_lease, output, *session),
    };

    let state = app.state::<TerminalState>();
    let binding = {
        let processes = lock_processes(&state);
        let Some(process) = processes.get(terminal_id) else {
            return true;
        };
        if process.exited || process.exit_pending || !Arc::ptr_eq(&process.output, &output) {
            return true;
        }
        selector_binding(process, &session)
    };
    // No session_files/processes guard while settings are acquired for handoff titles.
    if let Some(previous_path) = previous_path.as_deref() {
        if let Err(error) =
            apply_handoff_session_titles(app, previous_path, &resume_path, &mut session)
        {
            if apply_known_session_title_pin(app, &mut session).is_err() {
                return false;
            }
            emit_runtime_error(
                app,
                terminal_id,
                format!("Не удалось сохранить названия handoff-сессий: {error}"),
            );
        }
    } else if apply_known_session_title_pin(app, &mut session).is_err() {
        return false;
    }
    let title_identity = app
        .state::<SettingsState>()
        .committed_snapshot()
        .and_then(|settings| crate::settings::session_root(app, &settings).ok())
        .and_then(|root| crate::sessions::discovered_title_alias(&session, &resume_path, &root))
        .map(|(file_path, identity)| SessionTitleSource {
            file_path,
            identity,
        });
    let effort_published_path = session.file_path.clone();
    if let Some(scope) = publish_discovered_session(
        &state,
        terminal_id,
        &resume_path,
        &effort_published_path,
        previous_path.as_deref(),
        &output,
        *session_lease,
        |scope| {
            let _ = app.emit(
                "pty-session",
                PtySessionEvent {
                    title_identity,
                    terminal_id: terminal_id.to_owned(),
                    runtime_snapshot_end: session.runtime_snapshot_end,
                    selector_binding: binding,
                    session,
                    tool_approval_scope: scope,
                },
            );
        },
    ) {
        spawn_runtime_watcher(
            app.clone(),
            terminal_id.to_owned(),
            resume_path,
            output,
            scope,
            binding == Some("fresh"),
            None,
        );
    }
    false
}

fn spawn_session_watcher(app: AppHandle, terminal_id: String) {
    let error_app = app.clone();
    let error_terminal_id = terminal_id.clone();
    if let Err(error) = thread::Builder::new()
        .name(format!("session-watcher-{terminal_id}"))
        .spawn(move || {
            while !cache_resume_path(&app, &terminal_id) {
                thread::sleep(SESSION_DISCOVERY_INTERVAL);
            }
        })
    {
        emit_runtime_error(
            &error_app,
            &error_terminal_id,
            format!("Не удалось запустить наблюдение за сессией: {error}"),
        );
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct RuntimeFileIdentity {
    #[cfg(unix)]
    device: u64,
    #[cfg(unix)]
    inode: u64,
    #[cfg(windows)]
    file_id: Option<(u32, u64)>,
    #[cfg(windows)]
    creation_time: u64,
    #[cfg(all(not(unix), not(windows)))]
    created_at: Option<u128>,
}

impl RuntimeFileIdentity {
    fn from_file(_file: &fs::File, metadata: &fs::Metadata) -> Self {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;

            Self {
                device: metadata.dev(),
                inode: metadata.ino(),
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            use std::{mem::MaybeUninit, os::windows::io::AsRawHandle};
            use windows_sys::Win32::Storage::FileSystem::{
                GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
            };

            let mut information = MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
            let file_id = if unsafe {
                GetFileInformationByHandle(_file.as_raw_handle(), information.as_mut_ptr())
            } == 0
            {
                None
            } else {
                let information = unsafe { information.assume_init() };
                Some((
                    information.dwVolumeSerialNumber,
                    (u64::from(information.nFileIndexHigh) << 32)
                        | u64::from(information.nFileIndexLow),
                ))
            };
            Self {
                file_id,
                creation_time: metadata.creation_time(),
            }
        }
        #[cfg(all(not(unix), not(windows)))]
        {
            Self {
                created_at: metadata
                    .created()
                    .ok()
                    .and_then(|created| created.duration_since(UNIX_EPOCH).ok())
                    .map(|duration| duration.as_nanos()),
            }
        }
    }
}

// A user-saved list may outlive both Desktop and the JSONL's generation.
// Reuse the watcher's native file identifiers but additionally require birth on Unix,
// where a deleted file's inode can be reused. Never fall back to length or mtime.
pub(crate) fn saved_work_file_stamp(file: &fs::File, metadata: &fs::Metadata) -> Option<String> {
    let identity = RuntimeFileIdentity::from_file(file, metadata);
    #[cfg(unix)]
    {
        let birth = metadata
            .created()
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_nanos();
        (identity.inode != 0 && birth != 0)
            .then(|| format!("unix:{}:{}:{birth}", identity.device, identity.inode))
    }
    #[cfg(windows)]
    {
        let (volume, file_index) = identity.file_id?;
        (file_index != 0 && identity.creation_time != 0)
            .then(|| format!("windows:{volume}:{file_index}:{}", identity.creation_time))
    }
    #[cfg(all(not(unix), not(windows)))]
    {
        let _ = identity;
        None
    }
}

// Rewrites normally retain the last JSONL event, so its id (or exact legacy line) is the
// strongest recovery point. The bounded timestamp watermark is the fallback for disjoint
// rotated segments: current OMP events carry RFC 3339 timestamps and unique top-level ids.
#[derive(Clone, Debug, PartialEq, Eq)]
struct RuntimeLineKey {
    id: Option<String>,
    line_without_id: Option<Vec<u8>>,
}

impl RuntimeLineKey {
    fn from_value_and_line(value: &Value, line: &[u8]) -> Self {
        let id = value.get("id").and_then(Value::as_str).map(str::to_owned);
        Self {
            line_without_id: id.is_none().then(|| line.to_vec()),
            id,
        }
    }

    fn matches(&self, other: &Self) -> bool {
        match (&self.id, &other.id) {
            (Some(left), Some(right)) => left == right,
            (None, None) => self.line_without_id == other.line_without_id,
            _ => false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct RuntimeLineCheckpoint {
    key: RuntimeLineKey,
    timestamp_nanos: Option<i128>,
}

impl RuntimeLineCheckpoint {
    fn matches(&self, other: &Self) -> bool {
        self.timestamp_nanos == other.timestamp_nanos && self.key.matches(&other.key)
    }
}

#[derive(Clone, Debug, Default)]
struct RuntimeEventWatermark {
    timestamp_nanos: Option<i128>,
    keys: Vec<RuntimeLineKey>,
}

impl RuntimeEventWatermark {
    fn push_key(&mut self, key: RuntimeLineKey) {
        if self.keys.iter().any(|existing| existing.matches(&key)) {
            return;
        }
        if self.keys.len() >= MAX_RUNTIME_WATERMARK_KEYS {
            self.keys.remove(0);
        }
        self.keys.push(key);
    }

    fn observe(&mut self, checkpoint: &RuntimeLineCheckpoint) {
        let Some(timestamp) = checkpoint.timestamp_nanos else {
            return;
        };
        match self.timestamp_nanos {
            None => {
                self.timestamp_nanos = Some(timestamp);
                self.keys.push(checkpoint.key.clone());
            }
            Some(current) if timestamp > current => {
                self.timestamp_nanos = Some(timestamp);
                self.keys.clear();
                self.keys.push(checkpoint.key.clone());
            }
            Some(current) if timestamp == current => {
                self.push_key(checkpoint.key.clone());
            }
            Some(_) => {}
        }
    }

    fn is_unseen_after(&self, checkpoint: &RuntimeLineCheckpoint) -> bool {
        let (Some(current), Some(candidate)) = (self.timestamp_nanos, checkpoint.timestamp_nanos)
        else {
            return false;
        };
        candidate > current
            || (candidate == current && !self.keys.iter().any(|key| key.matches(&checkpoint.key)))
    }

    fn merge(&mut self, other: &Self) {
        let Some(other_timestamp) = other.timestamp_nanos else {
            return;
        };
        match self.timestamp_nanos {
            None => *self = other.clone(),
            Some(current) if other_timestamp > current => *self = other.clone(),
            Some(current) if other_timestamp == current => {
                for key in &other.keys {
                    self.push_key(key.clone());
                }
            }
            Some(_) => {}
        }
    }
}

struct RuntimeBaselineSnapshot {
    file: fs::File,
    length: u64,
    anchor: [u8; RUNTIME_FILE_ANCHOR],
}

impl RuntimeBaselineSnapshot {
    fn anchor_matches(&mut self) -> bool {
        let mut actual = [0_u8; RUNTIME_FILE_ANCHOR];
        self.file
            .seek(SeekFrom::Start(
                self.length.saturating_sub(RUNTIME_FILE_ANCHOR as u64),
            ))
            .is_ok()
            && self.file.read_exact(&mut actual).is_ok()
            && actual == self.anchor
    }
}

#[derive(Default)]
struct RuntimeWatchCursor {
    initialized: bool,
    offset: u64,
    identity: Option<RuntimeFileIdentity>,
    anchor: Vec<u8>,
    line: Vec<u8>,
    line_overflow: bool,
    checkpoint: Option<RuntimeLineCheckpoint>,
    watermark: RuntimeEventWatermark,
    baseline_snapshot: Option<RuntimeBaselineSnapshot>,
    initial_history_complete: bool,
    approval_replayed_through: u64,
    checkpoint_from_tail: bool,
    baseline_session_title: Option<String>,
    baseline_fallback_title: Option<String>,
}

struct RuntimeFileScan {
    file: fs::File,
    scanned_length: u64,
    current_length: u64,
}

#[derive(Clone)]
enum RuntimeRecoveryFilter {
    Watermark(RuntimeEventWatermark),
    Checkpoint(RuntimeEventWatermark),
}

impl RuntimeRecoveryFilter {
    fn should_emit(&self, candidate: Option<&RuntimeLineCheckpoint>) -> bool {
        match (self, candidate) {
            (Self::Watermark(previous), Some(next)) => previous.is_unseen_after(next),
            (Self::Watermark(_), None) => false,
            (Self::Checkpoint(previous), Some(next)) => {
                previous.timestamp_nanos.is_none()
                    || next.timestamp_nanos.is_none()
                    || previous.is_unseen_after(next)
            }
            (Self::Checkpoint(_), None) => true,
        }
    }
}

struct RuntimeRecovery {
    file: fs::File,
    length: u64,
    cursor: RuntimeWatchCursor,
    filter: Option<RuntimeRecoveryFilter>,
    scanned_length: u64,
}

impl RuntimeWatchCursor {
    #[cfg(test)]
    fn at_end(path: &Path, approvals: Option<&mut RuntimeApprovals>) -> Self {
        let Ok(file) = fs::File::open(path) else {
            return Self::default();
        };
        Self::baseline(file, approvals, None).unwrap_or_default()
    }

    fn take_baseline_session_title(&mut self) -> (Option<String>, bool) {
        let generated = self.baseline_session_title.take();
        let generated_seen = generated.is_some();
        let fallback = self.baseline_fallback_title.take();
        (generated.or(fallback), generated_seen)
    }

    fn capture(mut file: fs::File) -> Option<(fs::File, Self)> {
        let length = file.metadata().ok()?.len();
        let cursor = Self::at_offset(&mut file, length)?;
        Some((file, cursor))
    }

    fn baseline(
        file: fs::File,
        approvals: Option<&mut RuntimeApprovals>,
        startup: Option<&mut SessionRuntimeState>,
    ) -> Option<Self> {
        Self::read_baseline(Self::capture(file)?, approvals, startup)
    }

    fn read_baseline(
        (mut file, mut cursor): (fs::File, Self),
        mut approvals: Option<&mut RuntimeApprovals>,
        mut startup: Option<&mut SessionRuntimeState>,
    ) -> Option<Self> {
        let identity = cursor.identity?;
        let length = cursor.offset;
        let prefix_end = length.min(RUNTIME_BASELINE_REGION_BYTES);
        let tail_start = length
            .saturating_sub(RUNTIME_BASELINE_REGION_BYTES)
            .max(prefix_end);
        let mut baseline_lines_remaining = RUNTIME_TITLE_BASELINE_LINES;
        let mut baseline_session_title = None;
        let mut baseline_fallback_title = None;
        let mut checkpoint_from_tail = tail_start == prefix_end;
        let RuntimeWatchCursor {
            line,
            line_overflow,
            checkpoint,
            watermark,
            ..
        } = &mut cursor;
        let mut buffer = [0_u8; 8192];
        // Like session summaries, read only a bounded prefix and tail. The skipped middle
        // is needed only if the file is replaced, not while watching ordinary appends.
        for (start, end) in [(0, prefix_end), (tail_start, length)] {
            if start == end {
                continue;
            }
            let separated_tail = start > prefix_end;
            let accept_generated_title = !separated_tail || baseline_session_title.is_none();
            if separated_tail {
                file.seek(SeekFrom::Start(start - 1)).ok()?;
                let mut preceding = [0_u8; 1];
                file.read_exact(&mut preceding).ok()?;
                line.clear();
                // A suffix of an oversized historical row must never become a runtime event.
                *line_overflow = preceding[0] != b'\n';
                // A dense prefix must not consume the tail's title lookup budget. A current
                // title slot in the prefix remains authoritative over legacy tail records.
                baseline_lines_remaining = RUNTIME_TITLE_BASELINE_LINES;
                if let Some(approvals) = approvals.as_deref_mut() {
                    approvals.invalidate();
                }
            }
            let mut observe = |bytes: &[u8]| {
                let read_title = baseline_lines_remaining > 0;
                baseline_lines_remaining = baseline_lines_remaining.saturating_sub(1);
                let Some(value) = serde_json::from_slice::<Value>(bytes).ok() else {
                    return false;
                };
                let next = runtime_checkpoint_from_value(&value, bytes);
                watermark.observe(&next);
                *checkpoint = Some(next);
                if let Some(state) = startup.as_deref_mut() {
                    state.observe_startup(&value);
                }
                if let Some(approvals) = approvals.as_deref_mut() {
                    approvals.observe(&value);
                }
                if separated_tail {
                    checkpoint_from_tail = true;
                }
                if read_title {
                    if accept_generated_title {
                        if let Some(title) = session_title_from_line(bytes) {
                            baseline_session_title = Some(title);
                        }
                    }
                    if baseline_fallback_title.is_none() {
                        baseline_fallback_title = session_title_fallback_from_line(bytes);
                    }
                }
                true
            };
            file.seek(SeekFrom::Start(start)).ok()?;
            let mut remaining = end - start;
            while remaining > 0 {
                let chunk = usize::try_from(remaining.min(buffer.len() as u64)).ok()?;
                let read = file.read(&mut buffer[..chunk]).ok()?;
                if read == 0 {
                    return None;
                }
                remaining -= read as u64;
                feed_runtime_lines(&buffer[..read], line, line_overflow, |bytes, _| {
                    observe(bytes);
                });
            }
            // Valid JSON at EOF is historical even without a newline. An incomplete row
            // stays buffered so the next append can complete it exactly once.
            if end == length && !*line_overflow && !line.is_empty() && observe(line) {
                line.clear();
            }
        }
        let current_metadata = file.metadata().ok()?;
        if RuntimeFileIdentity::from_file(&file, &current_metadata) != identity
            || current_metadata.len() < length
            || !cursor.anchor_matches(&mut file)
        {
            return None;
        }
        cursor.initial_history_complete = tail_start == prefix_end;
        cursor.checkpoint_from_tail = checkpoint_from_tail;
        if !cursor.initial_history_complete {
            // Keep the original inode available across an atomic replacement. Do not scan
            // it now: recovery alone needs its full timestamp watermark, including the gap.
            cursor.baseline_snapshot = Some(RuntimeBaselineSnapshot {
                file,
                length,
                anchor: cursor.anchor.as_slice().try_into().ok()?,
            });
        }
        cursor.baseline_session_title = baseline_session_title;
        cursor.baseline_fallback_title = baseline_fallback_title;
        Some(cursor)
    }

    fn complete_baseline_watermark(
        &mut self,
        replacement_identity: RuntimeFileIdentity,
    ) -> Option<bool> {
        if self.initial_history_complete {
            return Some(true);
        }
        let Some(snapshot) = self.baseline_snapshot.as_mut() else {
            return Some(false);
        };
        // An in-place destructive rewrite has no immutable old inode to consult. Do not
        // misclassify its new prefix as historical, or trust an incomplete timestamp maximum.
        if self.identity == Some(replacement_identity) || !snapshot.anchor_matches() {
            self.baseline_snapshot = None;
            return Some(false);
        }
        let mut historical = RuntimeEventWatermark::default();
        scan_runtime_prefix(&mut snapshot.file, snapshot.length, |_, _, bytes| {
            if let Some(checkpoint) = runtime_line_checkpoint(bytes) {
                historical.observe(&checkpoint);
            }
        })?;
        if !snapshot.anchor_matches() {
            self.baseline_snapshot = None;
            return Some(false);
        }
        self.watermark.merge(&historical);
        self.initial_history_complete = true;
        self.baseline_snapshot = None;
        Some(true)
    }

    fn at_offset(file: &mut fs::File, offset: u64) -> Option<Self> {
        let metadata = file.metadata().ok()?;
        if metadata.len() < offset {
            return None;
        }
        Some(Self {
            initialized: true,
            offset,
            identity: Some(RuntimeFileIdentity::from_file(file, &metadata)),
            anchor: read_runtime_anchor(file, offset)?,
            line: Vec::with_capacity(1024),
            line_overflow: false,
            checkpoint: None,
            watermark: RuntimeEventWatermark::default(),
            baseline_snapshot: None,
            initial_history_complete: true,
            approval_replayed_through: 0,
            checkpoint_from_tail: true,
            baseline_session_title: None,
            baseline_fallback_title: None,
        })
    }

    fn anchor_matches(&self, file: &mut fs::File) -> bool {
        if self.anchor.is_empty() {
            return true;
        }
        let Ok(anchor_length) = u64::try_from(self.anchor.len()) else {
            return false;
        };
        let Some(anchor_start) = self.offset.checked_sub(anchor_length) else {
            return false;
        };
        if file.seek(SeekFrom::Start(anchor_start)).is_err() {
            return false;
        }
        let mut actual = [0_u8; RUNTIME_FILE_ANCHOR];
        file.read_exact(&mut actual[..self.anchor.len()]).is_ok()
            && actual[..self.anchor.len()] == self.anchor
    }

    fn record_anchor(&mut self, data: &[u8]) {
        record_runtime_anchor(&mut self.anchor, data);
    }
}

fn read_runtime_anchor(file: &mut fs::File, offset: u64) -> Option<Vec<u8>> {
    let anchor_start = offset.saturating_sub(RUNTIME_FILE_ANCHOR as u64);
    let anchor_length = usize::try_from(offset - anchor_start).ok()?;
    let mut anchor = vec![0_u8; anchor_length];
    if anchor_length > 0 {
        file.seek(SeekFrom::Start(anchor_start)).ok()?;
        file.read_exact(&mut anchor).ok()?;
    }
    Some(anchor)
}

fn record_runtime_anchor(anchor: &mut Vec<u8>, data: &[u8]) {
    if data.len() >= RUNTIME_FILE_ANCHOR {
        anchor.clear();
        anchor.extend_from_slice(&data[data.len() - RUNTIME_FILE_ANCHOR..]);
        return;
    }
    let overflow = anchor
        .len()
        .saturating_add(data.len())
        .saturating_sub(RUNTIME_FILE_ANCHOR);
    if overflow > 0 {
        anchor.drain(..overflow);
    }
    anchor.extend_from_slice(data);
}

fn runtime_line_checkpoint(line: &[u8]) -> Option<RuntimeLineCheckpoint> {
    let value = serde_json::from_slice::<Value>(line).ok()?;
    Some(runtime_checkpoint_from_value(&value, line))
}

fn runtime_checkpoint_from_value(value: &Value, line: &[u8]) -> RuntimeLineCheckpoint {
    let timestamp_nanos = value
        .get("timestamp")
        .and_then(Value::as_str)
        .or_else(|| value.pointer("/message/timestamp").and_then(Value::as_str))
        .and_then(|timestamp| OffsetDateTime::parse(timestamp, &Rfc3339).ok())
        .map(OffsetDateTime::unix_timestamp_nanos);
    RuntimeLineCheckpoint {
        key: RuntimeLineKey::from_value_and_line(value, line),
        timestamp_nanos,
    }
}

fn scan_runtime_file<F>(mut file: fs::File, on_line: F) -> Option<RuntimeFileScan>
where
    F: FnMut(u64, u64, &[u8]),
{
    let length = file.metadata().ok()?.len();
    let current_length = scan_runtime_prefix(&mut file, length, on_line)?;
    Some(RuntimeFileScan {
        file,
        scanned_length: length,
        current_length,
    })
}

fn scan_runtime_prefix<F>(file: &mut fs::File, length: u64, mut on_line: F) -> Option<u64>
where
    F: FnMut(u64, u64, &[u8]),
{
    let metadata = file.metadata().ok()?;
    let identity = RuntimeFileIdentity::from_file(file, &metadata);
    if metadata.len() < length {
        return None;
    }
    file.seek(SeekFrom::Start(0)).ok()?;

    let mut remaining = length;
    let mut absolute = 0_u64;
    let mut line_start = 0_u64;
    let mut line = Vec::with_capacity(1024);
    let mut line_overflow = false;
    let mut end_anchor = Vec::with_capacity(RUNTIME_FILE_ANCHOR);
    let mut buffer = [0_u8; 8192];
    while remaining > 0 {
        let chunk = usize::try_from(remaining.min(buffer.len() as u64)).unwrap_or(buffer.len());
        let read = file.read(&mut buffer[..chunk]).ok()?;
        if read == 0 {
            return None;
        }
        let data = &buffer[..read];
        record_runtime_anchor(&mut end_anchor, data);
        remaining = remaining.saturating_sub(read as u64);
        for byte in data {
            absolute = absolute.saturating_add(1);
            if *byte == b'\n' {
                if !line_overflow {
                    on_line(line_start, absolute, &line);
                }
                line.clear();
                line_overflow = false;
                line_start = absolute;
            } else if !line_overflow {
                if line.len() < MAX_RUNTIME_EVENT_LINE {
                    line.push(*byte);
                } else {
                    line.clear();
                    line_overflow = true;
                }
            }
        }
    }
    if !line_overflow && !line.is_empty() && serde_json::from_slice::<Value>(&line).is_ok() {
        on_line(line_start, absolute, &line);
    }

    let current_metadata = file.metadata().ok()?;
    if RuntimeFileIdentity::from_file(file, &current_metadata) != identity
        || current_metadata.len() < length
        || read_runtime_anchor(file, length)? != end_anchor
    {
        return None;
    }
    Some(current_metadata.len())
}

fn recover_runtime_cursor(
    file: fs::File,
    cursor: &mut RuntimeWatchCursor,
    mut approvals: Option<&mut RuntimeApprovals>,
) -> Option<RuntimeRecovery> {
    let metadata = file.metadata().ok()?;
    let history_complete =
        cursor.complete_baseline_watermark(RuntimeFileIdentity::from_file(&file, &metadata))?;
    let previous_checkpoint = cursor.checkpoint.clone();
    let mut previous_watermark = cursor.watermark.clone();
    // A replaced inode can consult the pinned initial snapshot. After a destructive in-place
    // rewrite, only a unique known tail checkpoint supplies a safe physical boundary; unknown
    // history must not be emitted using the sampled, understated timestamp watermark.
    let mut matching_checkpoint_end = None;
    let mut checkpoint_matches = 0_usize;
    let mut first_unseen_start = None;
    let mut baseline_checkpoint = None;
    let mut baseline_watermark = RuntimeEventWatermark::default();
    let mut checkpoint_watermark = RuntimeEventWatermark::default();
    let mut scanned = scan_runtime_file(file, |start, end, line| {
        let Ok(value) = serde_json::from_slice::<Value>(line) else {
            return;
        };
        if let Some(approvals) = approvals.as_deref_mut() {
            approvals.observe(&value);
        }
        let candidate = runtime_checkpoint_from_value(&value, line);
        baseline_watermark.observe(&candidate);
        if previous_checkpoint
            .as_ref()
            .is_some_and(|checkpoint| checkpoint.matches(&candidate))
        {
            checkpoint_matches = checkpoint_matches.saturating_add(1);
            matching_checkpoint_end = Some(end);
            if !history_complete && checkpoint_matches == 1 {
                checkpoint_watermark = baseline_watermark.clone();
            }
        }
        if first_unseen_start.is_none() && previous_watermark.is_unseen_after(&candidate) {
            first_unseen_start = Some(start);
        }
        baseline_checkpoint = Some(candidate);
    })?;

    let exact_checkpoint_end = (checkpoint_matches == 1)
        .then_some(matching_checkpoint_end)
        .flatten();
    let use_watermark = match (first_unseen_start, exact_checkpoint_end) {
        (Some(unseen), Some(checkpoint_end)) => unseen < checkpoint_end,
        (Some(_), None) => true,
        _ => false,
    };
    let (resume_offset, filter) = if !history_complete {
        if let Some(checkpoint_end) = exact_checkpoint_end.filter(|_| cursor.checkpoint_from_tail) {
            previous_watermark.merge(&checkpoint_watermark);
            (
                checkpoint_end,
                Some(RuntimeRecoveryFilter::Checkpoint(
                    previous_watermark.clone(),
                )),
            )
        } else {
            (scanned.scanned_length, None)
        }
    } else if use_watermark {
        (
            first_unseen_start.unwrap_or(scanned.scanned_length),
            Some(RuntimeRecoveryFilter::Watermark(previous_watermark.clone())),
        )
    } else if let Some(checkpoint_end) = exact_checkpoint_end {
        (
            checkpoint_end,
            Some(RuntimeRecoveryFilter::Checkpoint(
                previous_watermark.clone(),
            )),
        )
    } else {
        (scanned.scanned_length, None)
    };

    let has_scanned_tail = resume_offset < scanned.scanned_length;
    let mut next = RuntimeWatchCursor::at_offset(&mut scanned.file, resume_offset)?;
    if has_scanned_tail {
        next.checkpoint = previous_checkpoint;
        next.watermark = previous_watermark;
    } else {
        next.checkpoint = baseline_checkpoint.or(previous_checkpoint);
        next.watermark = previous_watermark;
        next.watermark.merge(&baseline_watermark);
    }
    let length = scanned.file.metadata().ok()?.len();
    if length < scanned.current_length || length < next.offset {
        return None;
    }
    Some(RuntimeRecovery {
        file: scanned.file,
        length,
        cursor: next,
        filter,
        scanned_length: scanned.scanned_length,
    })
}

fn process_runtime_line<F>(
    checkpoint: &mut Option<RuntimeLineCheckpoint>,
    watermark: &mut RuntimeEventWatermark,
    recovery_filter: Option<&RuntimeRecoveryFilter>,
    line: &[u8],
    approvals: Option<&mut RuntimeApprovals>,
    on_line: &mut F,
) -> bool
where
    F: FnMut(&[u8]),
{
    let candidate = serde_json::from_slice::<Value>(line).ok().map(|value| {
        if let Some(approvals) = approvals {
            approvals.observe(&value);
        }
        runtime_checkpoint_from_value(&value, line)
    });
    let should_emit = recovery_filter
        .map(|filter| filter.should_emit(candidate.as_ref()))
        .unwrap_or(true);
    let valid = candidate.is_some();
    if let Some(next) = candidate {
        watermark.observe(&next);
        *checkpoint = Some(next);
    }
    if should_emit {
        on_line(line);
    }
    valid
}

fn read_runtime_tail<F>(
    file: &mut fs::File,
    length: u64,
    cursor: &mut RuntimeWatchCursor,
    recovery_filter: Option<&RuntimeRecoveryFilter>,
    mut approvals: Option<&mut RuntimeApprovals>,
    on_line: &mut F,
) -> bool
where
    F: FnMut(&[u8], u64, &mut RuntimeTitleInput<'_>),
{
    if length <= cursor.offset {
        return true;
    }
    if file.seek(SeekFrom::Start(cursor.offset)).is_err() {
        return false;
    }
    let mut remaining = length - cursor.offset;
    let mut buffer = [0_u8; 8192];
    while remaining > 0 {
        let mut bytes = remaining.min(buffer.len() as u64);
        let mut live_approvals = None;
        if let Some(tracker) = approvals.as_deref_mut() {
            if cursor.offset < cursor.approval_replayed_through {
                // Recovery already reconstructed the approval state up to its
                // captured EOF. Do not feed replayed lines back into that state.
                bytes = bytes.min(cursor.approval_replayed_through - cursor.offset);
            } else {
                live_approvals = Some(tracker);
            }
        }
        let chunk = usize::try_from(bytes).unwrap_or(buffer.len());
        let Ok(read) = file.read(&mut buffer[..chunk]) else {
            return false;
        };
        if read == 0 {
            return false;
        }
        let data = &buffer[..read];
        cursor.offset = cursor.offset.saturating_add(read as u64);
        remaining = remaining.saturating_sub(read as u64);
        cursor.record_anchor(data);
        let RuntimeWatchCursor {
            line,
            line_overflow,
            checkpoint,
            watermark,
            checkpoint_from_tail,
            ..
        } = cursor;
        let end = cursor.offset;
        let mut source = RuntimeTitleInput::new(file);
        feed_runtime_lines(data, line, line_overflow, |runtime_line, remaining| {
            if process_runtime_line(
                checkpoint,
                watermark,
                recovery_filter,
                runtime_line,
                live_approvals.as_deref_mut(),
                &mut |line| on_line(line, end - remaining as u64, &mut source),
            ) {
                *checkpoint_from_tail = true;
            }
        });
        if source.header.get().is_some() && file.seek(SeekFrom::Start(end)).is_err() {
            return false;
        }
    }

    if !cursor.line_overflow
        && !cursor.line.is_empty()
        && serde_json::from_slice::<Value>(&cursor.line).is_ok()
    {
        let mut completed = Vec::with_capacity(cursor.line.capacity());
        std::mem::swap(&mut completed, &mut cursor.line);
        let live_approvals = approvals.filter(|_| cursor.offset > cursor.approval_replayed_through);
        let mut source = RuntimeTitleInput::new(file);
        if process_runtime_line(
            &mut cursor.checkpoint,
            &mut cursor.watermark,
            recovery_filter,
            &completed,
            live_approvals,
            &mut |line| on_line(line, cursor.offset, &mut source),
        ) {
            cursor.checkpoint_from_tail = true;
        }
        if source.header.get().is_some() && file.seek(SeekFrom::Start(cursor.offset)).is_err() {
            return false;
        }
        completed.clear();
        cursor.line = completed;
    }
    true
}

#[cfg(test)]
fn poll_runtime_file<F, R>(
    path: &Path,
    cursor: &mut RuntimeWatchCursor,
    on_reset: R,
    mut on_line: F,
) where
    F: FnMut(&[u8]),
    R: FnMut(),
{
    poll_runtime_file_with_approvals(path, cursor, None, on_reset, |line, _, _| on_line(line));
}

fn poll_runtime_file_with_approvals<F, R>(
    path: &Path,
    cursor: &mut RuntimeWatchCursor,
    approvals: Option<&mut RuntimeApprovals>,
    mut on_reset: R,
    mut on_line: F,
) -> bool
where
    F: FnMut(&[u8], u64, &mut RuntimeTitleInput<'_>),
    R: FnMut(),
{
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    if !cursor.initialized {
        let mut rebuilt = approvals.as_deref().map(RuntimeApprovals::fresh);
        let Some(next) = RuntimeWatchCursor::baseline(file, rebuilt.as_mut(), None) else {
            return false;
        };
        if let Some((tracking, snapshot)) = approvals.zip(rebuilt) {
            *tracking = snapshot;
        }
        *cursor = next;
        return true;
    }

    let Ok(metadata) = file.metadata() else {
        return false;
    };
    let identity = RuntimeFileIdentity::from_file(&file, &metadata);
    let length = metadata.len();
    let reset = cursor.identity.is_some_and(|known| known != identity)
        || length < cursor.offset
        || !cursor.anchor_matches(&mut file);
    if reset {
        on_reset();
        let mut rebuilt = approvals.as_deref().map(RuntimeApprovals::fresh);
        let Some(recovery) = recover_runtime_cursor(file, cursor, rebuilt.as_mut()) else {
            return false;
        };
        let RuntimeRecovery {
            mut file,
            length,
            cursor: next,
            filter,
            scanned_length,
        } = recovery;
        *cursor = next;
        let approvals = approvals.zip(rebuilt).map(|(tracking, snapshot)| {
            *tracking = snapshot;
            cursor.approval_replayed_through = scanned_length;
            tracking
        });
        return read_runtime_tail(
            &mut file,
            length,
            cursor,
            filter.as_ref(),
            approvals,
            &mut on_line,
        );
    }
    read_runtime_tail(&mut file, length, cursor, None, approvals, &mut on_line)
}

fn runtime_event_for_emit(thinking: &mut bool, event: PtyRuntimeEvent) -> Option<PtyRuntimeEvent> {
    let Some(activity) = event.activity.as_deref() else {
        return Some(event);
    };
    let next_thinking = activity == "thinking";
    let changed = *thinking != next_thinking;
    *thinking = next_thinking;
    if event.kind == PtyRuntimeEventKind::Activity && next_thinking && !changed {
        None
    } else {
        Some(event)
    }
}

fn resolved_selector_role(role: Option<String>, fallback: Option<bool>) -> String {
    let Some(role) = role else {
        return selector_role("default", fallback).to_owned();
    };
    let resolved = selector_role(&role, fallback);
    if resolved == role {
        role
    } else {
        resolved.to_owned()
    }
}

fn is_temporary_selector(event: &PtyRuntimeEvent) -> bool {
    event.kind == PtyRuntimeEventKind::RetryFallbackApplied
        || selector_role(
            event.model_role.as_deref().unwrap_or("default"),
            event.resolved_model_is_fallback,
        ) == "fallback"
}

fn emit_runtime_event(
    app: &AppHandle,
    mut event: PtyRuntimeEvent,
    watcher: Option<(&str, &SharedTerminalOutput, u64, u64, u64)>,
) {
    #[derive(Clone, Serialize)]
    struct RuntimePayload {
        #[serde(flatten)]
        event: PtyRuntimeEvent,
        #[serde(rename = "selectorThrough", skip_serializing_if = "Option::is_none")]
        through: Option<u64>,
        #[serde(rename = "selectorGeneration", skip_serializing_if = "Option::is_none")]
        generation: Option<u64>,
    }
    let mut through = None;
    let mut generation = None;
    let event = {
        let state = app.state::<TerminalState>();
        let mut processes = lock_processes(&state);
        let Some(process) = processes.get_mut(&event.terminal_id) else {
            return;
        };
        if let Some((session_path, output, scope, position, file_generation)) = watcher {
            if process.exited
                || process.exit_pending
                || !Arc::ptr_eq(&process.output, output)
                || process.resume_path.as_deref() != Some(session_path)
                || process.tool_approval_scope != scope
            {
                return;
            }
            if matches!(
                event.kind,
                PtyRuntimeEventKind::ModelChange
                    | PtyRuntimeEventKind::ThinkingLevelChange
                    | PtyRuntimeEventKind::RetryFallbackApplied
            ) {
                if process.selection_invalidated {
                    return;
                }
                event.tool_approval_scope = Some(scope);
                through = Some(position);
                generation = (file_generation != 0).then_some(file_generation);
                process.selector_generation = file_generation;
                if event.kind != PtyRuntimeEventKind::ThinkingLevelChange {
                    process.temporary_model = is_temporary_selector(&event);
                    if process.temporary_model && process.switch_pending {
                        process.switch_origin = None;
                    }
                }
            }
            if event.saved_answer {
                event.saved_answer_path = Some(session_path.to_owned());
            }
        }
        runtime_event_for_emit(&mut process.thinking, event)
    };
    if let Some(event) = event {
        let _ = app.emit(
            "pty-runtime",
            RuntimePayload {
                event,
                through,
                generation,
            },
        );
    }
}

fn emit_runtime_error(app: &AppHandle, terminal_id: &str, message: String) {
    emit_runtime_event(
        app,
        PtyRuntimeEvent {
            terminal_id: terminal_id.to_owned(),
            kind: PtyRuntimeEventKind::RuntimeError,
            saved_answer: false,
            saved_answer_path: None,
            model: None,
            model_role: None,
            thinking_level: None,
            configured_thinking_level: None,
            activity: Some("error".to_owned()),
            error_message: Some(message),
            fallback_from: None,
            fallback_to: None,
            fallback_role: None,
            resolved_model_is_fallback: None,
            tool_approval_scope: None,
        },
        None,
    );
}

fn current_session_title<'a>(
    process: &TerminalProcess,
    terminal_id: &'a str,
    path: &'a str,
    output: &SharedTerminalOutput,
    scope: u64,
    title: &'a str,
    source_identity: Option<SessionTitleSource>,
) -> Option<PtySessionTitleEvent<'a>> {
    (!process.exited
        && !process.exit_pending
        && !process.selection_invalidated
        && Arc::ptr_eq(&process.output, output)
        && process.resume_path.as_deref() == Some(path)
        && process.tool_approval_scope == scope)
        .then_some(PtySessionTitleEvent {
            terminal_id,
            session_path: path,
            scope,
            title,
            source_identity,
        })
}

fn emit_session_title(
    app: &AppHandle,
    terminal_id: &str,
    path: &str,
    output: &SharedTerminalOutput,
    scope: u64,
    title: &str,
    source: Option<SessionTitleSource>,
) {
    let state = app.state::<TerminalState>();
    let processes = lock_processes(&state);
    // Keep publication inside the same guard as binding changes and exit.
    if let Some(event) = processes.get(terminal_id).and_then(|process| {
        current_session_title(process, terminal_id, path, output, scope, title, source)
    }) {
        let _ = app.emit("pty-session-title", event);
    }
}

fn emit_tool_approval_status(
    app: &AppHandle,
    terminal_id: &str,
    session_path: &str,
    output: &SharedTerminalOutput,
    scope: u64,
    pending: bool,
) {
    let state = app.state::<TerminalState>();
    let processes = lock_processes(&state);
    if !processes.get(terminal_id).is_some_and(|process| {
        !process.exited
            && !process.exit_pending
            && Arc::ptr_eq(&process.output, output)
            && process.resume_path.as_deref() == Some(session_path)
            && process.tool_approval_scope == scope
    }) {
        return;
    }
    // Serialized with session handoff and exit so the retired watcher can never
    // put the old cue back on the terminal after a new path has been published.
    let _ = app.emit(
        "pty-runtime",
        PtyRuntimeEvent {
            terminal_id: terminal_id.to_owned(),
            kind: if pending {
                PtyRuntimeEventKind::ToolApprovalPending
            } else {
                PtyRuntimeEventKind::ToolApprovalCleared
            },
            model: None,
            model_role: None,
            thinking_level: None,
            configured_thinking_level: None,
            activity: None,
            error_message: None,
            fallback_from: None,
            fallback_to: None,
            fallback_role: None,
            resolved_model_is_fallback: None,
            tool_approval_scope: Some(scope),
            saved_answer: false,
            saved_answer_path: None,
        },
    );
}

fn spawn_runtime_watcher(
    app: AppHandle,
    terminal_id: String,
    session_path: String,
    output: SharedTerminalOutput,
    scope: u64,
    fresh_binding: bool,
    resume_baseline: Option<(fs::File, RuntimeWatchCursor)>,
) {
    let error_app = app.clone();
    let error_terminal_id = terminal_id.clone();
    if let Err(error) = thread::Builder::new()
        .name(format!("runtime-watcher-{terminal_id}"))
        .spawn(move || {
            // Close, exit or handoff can win before this watcher starts.
            let launched_at = {
                let state = app.state::<TerminalState>();
                let processes = lock_processes(&state);
                let Some(process) = processes.get(&terminal_id).filter(|process| {
                    !process.exited
                        && !process.exit_pending
                        && Arc::ptr_eq(&process.output, &output)
                        && process.resume_path.as_deref() == Some(session_path.as_str())
                        && process.tool_approval_scope == scope
                }) else {
                    return;
                };
                process.launched_at
            };
            let path = PathBuf::from(&session_path);
            let title_root = app
                .state::<SettingsState>()
                .committed_snapshot()
                .and_then(|settings| crate::settings::session_root(&app, &settings).ok());
            let mut initial_title_file = None;
            let mut approvals = RuntimeApprovals::new(launched_at);
            let mut cursor =
                if fresh_binding {
                    // Capture one state-only observation using the watcher's bounded read.
                    // Never replay the history as activity, errors or provider transitions.
                    let mut selection = SessionRuntimeState::default();
                    let cursor = fs::File::open(&path)
                        .ok()
                        .and_then(|file| {
                            initial_title_file = file.try_clone().ok();
                            RuntimeWatchCursor::baseline(
                                file,
                                Some(&mut approvals),
                                Some(&mut selection),
                            )
                        })
                        .unwrap_or_default();
                    if cursor.initial_history_complete && !cursor.line_overflow {
                        let through = cursor.offset.saturating_sub(cursor.line.len() as u64);
                        let state = app.state::<TerminalState>();
                        if lock_processes(&state)
                            .get(&terminal_id)
                            .is_some_and(|process| {
                                !process.exited
                                    && !process.exit_pending
                                    && !process.selection_invalidated
                                    && process.tool_approval_scope == scope
                                    && process.resume_path.as_deref() == Some(session_path.as_str())
                            })
                        {
                            let _ = app.emit("pty-selection", serde_json::json!({
                            "kind": "snapshot", "terminalId": terminal_id, "scope": scope,
                            "sessionPath": session_path, "through": through, "state": selection
                        }));
                        }
                    }
                    cursor
                } else if let Some(baseline) = resume_baseline {
                    initial_title_file = baseline.0.try_clone().ok();
                    RuntimeWatchCursor::read_baseline(baseline, Some(&mut approvals), None)
                        .unwrap_or_default()
                } else {
                    fs::File::open(&path)
                        .ok()
                        .and_then(|file| {
                            initial_title_file = file.try_clone().ok();
                            RuntimeWatchCursor::baseline(file, Some(&mut approvals), None)
                        })
                        .unwrap_or_default()
                };
            if !cursor.initialized {
                approvals.invalidate();
            }
            let mut reported_wait = approvals.waiting();
            emit_tool_approval_status(
                &app,
                &terminal_id,
                &session_path,
                &output,
                scope,
                reported_wait,
            );
            let (initial_title, mut generated_title_seen) = cursor.take_baseline_session_title();
            let mut fallback_title_seen = initial_title.is_some() && !generated_title_seen;
            let mut emitted_title = initial_title;
            if let Some(title) = emitted_title.as_ref() {
                emit_session_title(
                    &app,
                    &terminal_id,
                    &session_path,
                    &output,
                    scope,
                    title.as_str(),
                    initial_title_file.as_mut().and_then(|file| {
                        RuntimeTitleInput::new(file).source(&session_path, title_root.as_deref())
                    }),
                );
            }

            drop(initial_title_file);
            // Offsets are comparable only until the watcher detects a rewrite.
            let generation = std::cell::Cell::new(0_u64);
            loop {
                let active = {
                    let state = app.state::<TerminalState>();
                    let processes = lock_processes(&state);
                    let Some(process) = processes.get(&terminal_id) else {
                        return;
                    };
                    if !Arc::ptr_eq(&process.output, &output)
                        || process.resume_path.as_deref() != Some(session_path.as_str())
                        || process.tool_approval_scope != scope
                    {
                        return;
                    }
                    !process.exited && !process.exit_pending
                };
                if !active {
                    return;
                }

                let healthy = poll_runtime_file_with_approvals(
                    &path,
                    &mut cursor,
                    Some(&mut approvals),
                    || generation.set(generation.get().saturating_add(1)),
                    |runtime_line, through, input| {
                        if let Some(title) = session_title_for_emit(
                            &mut generated_title_seen,
                            &mut fallback_title_seen,
                            runtime_line,
                        ) {
                            if emitted_title.as_deref() != Some(title.as_str()) {
                                emit_session_title(
                                    &app,
                                    &terminal_id,
                                    &session_path,
                                    &output,
                                    scope,
                                    title.as_str(),
                                    input.source(&session_path, title_root.as_deref()),
                                );
                            }
                            emitted_title = Some(title);
                        }
                        if let Some(event) = runtime_event_from_line(&terminal_id, runtime_line) {
                            emit_runtime_event(
                                &app,
                                event,
                                Some((
                                    session_path.as_str(),
                                    &output,
                                    scope,
                                    through,
                                    generation.get(),
                                )),
                            );
                        }
                    },
                );
                // Hide an uncertain cue but keep the exact append cursor and
                // state to resume correctly if the same file can be read again.
                let waiting = healthy && approvals.waiting();
                if waiting != reported_wait {
                    emit_tool_approval_status(
                        &app,
                        &terminal_id,
                        &session_path,
                        &output,
                        scope,
                        waiting,
                    );
                    reported_wait = waiting;
                }
                thread::sleep(SESSION_DISCOVERY_INTERVAL);
            }
        })
    {
        emit_runtime_error(
            &error_app,
            &error_terminal_id,
            format!("Не удалось запустить наблюдение за состоянием сессии: {error}"),
        );
    }
}

fn feed_runtime_lines<F>(
    mut data: &[u8],
    line: &mut Vec<u8>,
    line_overflow: &mut bool,
    mut on_line: F,
) where
    F: FnMut(&[u8], usize),
{
    while !data.is_empty() {
        let newline = data.iter().position(|byte| *byte == b'\n');
        let end = newline.unwrap_or(data.len());
        if !*line_overflow {
            if line.len().saturating_add(end) <= MAX_RUNTIME_EVENT_LINE {
                line.extend_from_slice(&data[..end]);
            } else {
                line.clear();
                *line_overflow = true;
            }
        }
        let Some(newline) = newline else {
            return;
        };
        if !*line_overflow {
            on_line(line, data.len() - newline - 1);
        }
        line.clear();
        *line_overflow = false;
        data = &data[newline + 1..];
    }
}

fn runtime_retry_keeps_active(value: &Value, message: &Value) -> bool {
    message
        .pointer("/retryRecovery/status")
        .and_then(Value::as_str)
        == Some("recovered")
        || crate::sessions::is_continued_assistant_error(value)
}

fn activity_from_value(value: &Value) -> Option<&'static str> {
    match value.get("type").and_then(Value::as_str)? {
        "message" => {
            let message = value.get("message").unwrap_or(value);
            match message.get("role").and_then(Value::as_str) {
                Some("user" | "toolResult" | "tool") => Some("thinking"),
                Some("assistant") => {
                    let stop_reason = message.get("stopReason").and_then(Value::as_str);
                    let has_tool_call = message
                        .get("content")
                        .and_then(Value::as_array)
                        .is_some_and(|items| {
                            items.iter().any(|item| {
                                matches!(
                                    item.get("type").and_then(Value::as_str),
                                    Some("toolCall" | "tool_use" | "function_call")
                                )
                            })
                        });
                    let continues_with_tool = stop_reason.is_some_and(|reason| {
                        matches!(reason, "toolUse" | "tool_call" | "function_call")
                    }) || (stop_reason.is_none() && has_tool_call);
                    Some(if stop_reason == Some("error") {
                        if runtime_retry_keeps_active(value, message) {
                            "thinking"
                        } else {
                            "error"
                        }
                    } else if continues_with_tool {
                        "thinking"
                    } else {
                        "idle"
                    })
                }
                _ => None,
            }
        }
        "custom" => match value.get("customType").and_then(Value::as_str) {
            Some("tool_execution_start") => Some("thinking"),
            Some("tool_execution_end") => Some("thinking"),
            _ => None,
        },
        _ => None,
    }
}

fn strip_thinking_suffix(selector: &str) -> String {
    match selector.rsplit_once(':') {
        Some((base, suffix))
            if THINKING_LEVELS
                .iter()
                .any(|level| suffix.eq_ignore_ascii_case(level)) =>
        {
            base.to_owned()
        }
        _ => selector.to_owned(),
    }
}

fn runtime_error_message(value: &Value) -> Option<String> {
    let message = value.get("message").unwrap_or(value);
    if message.get("role").and_then(Value::as_str) != Some("assistant")
        || message.get("stopReason").and_then(Value::as_str) != Some("error")
        || runtime_retry_keeps_active(value, message)
    {
        return None;
    }

    message
        .get("errorMessage")
        .and_then(Value::as_str)
        .map(str::to_owned)
}

fn session_title_from_line(line: &[u8]) -> Option<String> {
    let value = serde_json::from_slice::<Value>(line).ok()?;
    if !matches!(
        value.get("type").and_then(Value::as_str),
        Some("title" | "title_change")
    ) {
        return None;
    }
    value
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|title| !title.is_empty())
        .map(str::to_owned)
}

fn session_title_for_emit(
    generated_title_seen: &mut bool,
    fallback_title_seen: &mut bool,
    line: &[u8],
) -> Option<String> {
    if let Some(title) = session_title_from_line(line) {
        *generated_title_seen = true;
        return Some(title);
    }
    if *generated_title_seen || *fallback_title_seen {
        return None;
    }
    let fallback = session_title_fallback_from_line(line)?;
    *fallback_title_seen = true;
    Some(fallback)
}

fn runtime_event_from_line(terminal_id: &str, line: &[u8]) -> Option<PtyRuntimeEvent> {
    let value = serde_json::from_slice::<Value>(line).ok()?;
    runtime_event_from_value(terminal_id, &value)
}

fn runtime_event_from_value(terminal_id: &str, value: &Value) -> Option<PtyRuntimeEvent> {
    let activity = activity_from_value(value).map(str::to_owned);
    match value.get("type").and_then(Value::as_str)? {
        "retry_fallback_applied" => {
            let fallback_to = value.get("to").and_then(Value::as_str).map(str::to_owned);
            Some(PtyRuntimeEvent {
                terminal_id: terminal_id.to_owned(),
                kind: PtyRuntimeEventKind::RetryFallbackApplied,
                saved_answer: false,
                saved_answer_path: None,
                model: fallback_to.as_deref().map(strip_thinking_suffix),
                model_role: None,
                thinking_level: None,
                configured_thinking_level: None,
                activity: Some("thinking".to_owned()),
                error_message: None,
                fallback_from: value.get("from").and_then(Value::as_str).map(str::to_owned),
                fallback_to,
                fallback_role: value.get("role").and_then(Value::as_str).map(str::to_owned),
                resolved_model_is_fallback: None,
                tool_approval_scope: None,
            })
        }
        "model_change" => Some(PtyRuntimeEvent {
            terminal_id: terminal_id.to_owned(),
            kind: PtyRuntimeEventKind::ModelChange,
            saved_answer: false,
            saved_answer_path: None,
            model: value
                .get("model")
                .and_then(Value::as_str)
                .map(str::to_owned),
            model_role: value.get("role").and_then(Value::as_str).map(str::to_owned),
            thinking_level: None,
            configured_thinking_level: None,
            activity: None,
            error_message: None,
            fallback_from: None,
            fallback_to: None,
            fallback_role: None,
            resolved_model_is_fallback: model_fallback_flag(value),
            tool_approval_scope: None,
        }),
        "thinking_level_change" => {
            let thinking_level = value
                .get("thinkingLevel")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let configured_thinking_level = value
                .get("configured")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .or_else(|| thinking_level.clone());
            // Only an explicitly null effort can clear the existing state.
            let reset = crate::sessions::explicit_thinking_reset(value);
            if thinking_level.is_none() && configured_thinking_level.is_none() && !reset {
                return None;
            }
            Some(PtyRuntimeEvent {
                terminal_id: terminal_id.to_owned(),
                kind: PtyRuntimeEventKind::ThinkingLevelChange,
                saved_answer: false,
                saved_answer_path: None,
                model: None,
                model_role: None,
                thinking_level,
                configured_thinking_level,
                activity: None,
                error_message: None,
                fallback_from: None,
                fallback_to: None,
                fallback_role: None,
                resolved_model_is_fallback: None,
                tool_approval_scope: None,
            })
        }
        "message" | "custom" => {
            let error_message = runtime_error_message(value);
            activity.map(|activity| PtyRuntimeEvent {
                terminal_id: terminal_id.to_owned(),
                kind: if error_message.is_some() {
                    PtyRuntimeEventKind::ModelError
                } else {
                    PtyRuntimeEventKind::Activity
                },
                model: None,
                model_role: None,
                thinking_level: None,
                configured_thinking_level: None,
                saved_answer: activity == "idle"
                    && crate::sessions::is_completed_assistant_answer(value),
                saved_answer_path: None,
                activity: Some(activity),
                error_message,
                fallback_from: None,
                fallback_to: None,
                fallback_role: None,
                resolved_model_is_fallback: None,
                tool_approval_scope: None,
            })
        }
        _ => None,
    }
}

#[tauri::command]
pub fn attach_terminal(
    request: TerminalAttachmentRequest,
    terminals: State<'_, TerminalState>,
) -> Result<TerminalAttachment, String> {
    let output = {
        let processes = lock_processes(&terminals);
        processes
            .get(&request.terminal_id)
            .ok_or_else(|| format!("Терминал не найден: {}", request.terminal_id))?
            .output
            .clone()
    };
    let prepared = lock_terminal_output(&output).attach(&request)?;
    let (exited, exit_code, success, error) = {
        let processes = lock_processes(&terminals);
        let process = processes
            .get(&request.terminal_id)
            .filter(|process| Arc::ptr_eq(&process.output, &output))
            .ok_or_else(|| format!("Терминал не найден: {}", request.terminal_id))?;
        (
            process.exited,
            process.exit_code,
            process.exit_success,
            process.exit_error.clone(),
        )
    };
    Ok(TerminalAttachment {
        data: BASE64.encode(prepared.snapshot.data),
        generation: prepared.generation,
        first_seq: prepared.snapshot.first_seq,
        last_seq: prepared.snapshot.last_seq,
        next_seq: prepared.next_seq,
        truncated: prepared.snapshot.truncated,
        dropped_bytes: prepared.snapshot.dropped_bytes,
        baseline_reset: prepared.baseline_reset,
        exited,
        exit_code,
        success,
        error,
    })
}

#[tauri::command]
pub fn detach_terminal(
    request: TerminalDetachRequest,
    terminals: State<'_, TerminalState>,
) -> Result<(), String> {
    let output = {
        let processes = lock_processes(&terminals);
        processes
            .get(&request.terminal_id)
            .ok_or_else(|| format!("Терминал не найден: {}", request.terminal_id))?
            .output
            .clone()
    };
    lock_terminal_output(&output).detach(&request.attachment_id);
    Ok(())
}

/// Writes the bytes the engine actually sent to this terminal to a file, so a
/// repaint problem (for example the anchored bottom region being committed to
/// native scrollback under ConPTY) can be diagnosed from a capture instead of a
/// live reproduction session.
///
/// The capture is the same replay window used for reattach, so it always covers
/// the most recent [`MAX_REPLAY_OUTPUT`] bytes and never needs a live tee. A
/// JSON sidecar records the sequence range and whether the window was truncated,
/// because the raw `.bin` is meant to be replayed byte-for-byte through a
/// terminal emulator and must stay free of headers.
#[tauri::command]
pub async fn save_terminal_capture(
    terminal_id: String,
    app: AppHandle,
) -> Result<TerminalCapture, crate::models::AppError> {
    crate::run_blocking(
        "сохранения вывода терминала",
        "terminal_capture_failed",
        "Не удалось сохранить вывод терминала",
        move || save_terminal_capture_blocking(&terminal_id, &app),
    )
    .await
}

fn save_terminal_capture_blocking(
    terminal_id: &str,
    app: &AppHandle,
) -> Result<TerminalCapture, String> {
    let terminals = app.state::<TerminalState>();
    let output = {
        let processes = lock_processes(&terminals);
        processes
            .get(terminal_id)
            .ok_or_else(|| format!("Терминал не найден: {terminal_id}"))?
            .output
            .clone()
    };
    // `baseline_reset` drops the `after_seq` filter, giving the whole window.
    let snapshot = lock_terminal_output(&output).replay.snapshot(None, true);

    let log_directory = app
        .path()
        .app_log_dir()
        .map_err(|error| format!("не удалось определить каталог логов: {error}"))?;
    save_terminal_capture_files(
        &log_directory,
        terminal_id,
        &snapshot,
        OffsetDateTime::now_utc(),
    )
}

fn save_terminal_capture_files(
    log_directory: &Path,
    terminal_id: &str,
    snapshot: &OutputReplaySnapshot,
    captured_at: OffsetDateTime,
) -> Result<TerminalCapture, String> {
    let captured_at_text = captured_at
        .format(&Rfc3339)
        .map_err(|error| format!("не удалось записать время захвата: {error}"))?;
    let metadata = TerminalCaptureMetadata {
        terminal_id,
        captured_at: &captured_at_text,
        bytes: snapshot.data.len(),
        first_seq: snapshot.first_seq,
        last_seq: snapshot.last_seq,
        truncated: snapshot.truncated,
        dropped_bytes: snapshot.dropped_bytes,
        replay_window_bytes: MAX_REPLAY_OUTPUT,
    };
    let encoded = serde_json::to_vec_pretty(&metadata)
        .map_err(|error| format!("не удалось собрать метаданные захвата: {error}"))?;

    let captures = log_directory.join("captures");
    // Do not depend on diagnostics::init having run or succeeded. In particular,
    // harden the parent before a new child can inherit its Windows DACL.
    for directory in [log_directory, captures.as_path()] {
        fs::create_dir_all(directory)
            .map_err(|error| format!("не удалось создать {}: {error}", directory.display()))?;
        harden_private_directory(directory).map_err(|error| {
            format!(
                "не удалось ограничить права каталога {}: {error}",
                directory.display()
            )
        })?;
    }
    let stem = format!(
        "omp-pty-{}-{}",
        capture_file_component(terminal_id),
        captured_at.unix_timestamp()
    );
    let directory = create_terminal_capture_directory(&captures, &stem)?;
    write_terminal_capture_files(&directory, snapshot, &encoded)
}

fn create_terminal_capture_directory(captures: &Path, stem: &str) -> Result<PathBuf, String> {
    let mut candidate = captures.join(stem);
    for _ in 0..16 {
        let builder = fs::DirBuilder::new();
        #[cfg(unix)]
        let mut builder = builder;
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        // This exclusive filesystem operation, not the timestamp or randomness,
        // establishes ownership. Never open, harden or clean up a colliding dir.
        match builder.create(&candidate) {
            Ok(()) => return Ok(candidate),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                candidate = captures.join(format!("{stem}-{:016x}", rand::random::<u64>()));
            }
            Err(error) => {
                return Err(format!(
                    "не удалось создать каталог захвата {}: {error}",
                    candidate.display()
                ));
            }
        }
    }
    Err(format!(
        "не удалось создать уникальный каталог захвата в {}",
        captures.display()
    ))
}

// The caller must have exclusively created this directory for this capture.
fn write_terminal_capture_files(
    directory: &Path,
    snapshot: &OutputReplaySnapshot,
    metadata: &[u8],
) -> Result<TerminalCapture, String> {
    let result = (|| {
        harden_private_directory(directory).map_err(|error| {
            format!(
                "не удалось ограничить права каталога {}: {error}",
                directory.display()
            )
        })?;
        let path = directory.join("output.bin");
        let metadata_path = directory.join("metadata.json");
        // Each file is atomic; the pair is not a crash-safe transaction. Publish
        // success only after both writes succeed. An ordinary error rolls back
        // only our exclusive directory, including any atomic-write temporary.
        atomic_write_private_file(&path, &snapshot.data)?;
        atomic_write_private_file(&metadata_path, metadata)?;
        Ok(TerminalCapture {
            path: path.display().to_string(),
            metadata_path: metadata_path.display().to_string(),
            bytes: snapshot.data.len(),
            first_seq: snapshot.first_seq,
            last_seq: snapshot.last_seq,
            truncated: snapshot.truncated,
            dropped_bytes: snapshot.dropped_bytes,
        })
    })();
    match result {
        Ok(capture) => Ok(capture),
        Err(error) => match fs::remove_dir_all(directory) {
            Ok(()) => Err(error),
            Err(cleanup_error) => Err(format!(
                "{error}; не удалось удалить незавершённый захват {}: {cleanup_error}",
                directory.display()
            )),
        },
    }
}

/// Keeps a terminal id usable as a path component without changing the ids a
/// reader would compare against the session files.
fn capture_file_component(terminal_id: &str) -> String {
    terminal_id
        .chars()
        .take(64)
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else {
                '_'
            }
        })
        .collect()
}

#[tauri::command]
pub fn write_terminal(
    terminal_id: String,
    data: String,
    terminals: State<'_, TerminalState>,
) -> Result<(), String> {
    write_bytes(&terminal_id, data.into_bytes(), &terminals)
}

#[tauri::command]
pub fn write_terminal_binary(
    terminal_id: String,
    data: String,
    terminals: State<'_, TerminalState>,
) -> Result<(), String> {
    let bytes = decode_terminal_binary(&data)?;
    write_bytes(&terminal_id, bytes, &terminals)
}

fn decode_terminal_binary(data: &str) -> Result<Vec<u8>, String> {
    BASE64
        .decode(data)
        .map_err(|error| format!("Некорректный base64 бинарного ввода PTY: {error}"))
}

#[tauri::command]
pub fn resize_terminal(
    terminal_id: String,
    cols: u16,
    rows: u16,
    terminals: State<'_, TerminalState>,
) -> Result<(), String> {
    let processes = lock_processes(&terminals);
    let process = processes
        .get(&terminal_id)
        .ok_or_else(|| format!("Терминал не найден: {terminal_id}"))?;
    let master = process
        .master
        .as_ref()
        .ok_or_else(|| "Процесс OMP уже завершён".to_owned())?;
    master
        .resize(PtySize {
            rows: rows.clamp(5, 300),
            cols: cols.clamp(20, 500),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| format!("Не удалось изменить размер терминала: {error}"))
}

fn stop_terminal_for_restart(terminal_id: &str, terminals: &TerminalState) -> Result<(), String> {
    stop_terminal_for_restart_checked(terminal_id, terminals, None)
}

fn stop_terminal_for_restart_checked(
    terminal_id: &str,
    terminals: &TerminalState,
    pin: Option<(&PrimaryProviderPinRequest, &str)>,
) -> Result<(), String> {
    // Cleanup after failed settings persistence stops only our newly spawned process.
    if let Some((_, path)) = pin {
        verify_switch_target(terminal_id, path, terminals)?;
    }
    let (exit_waiter, writer) = {
        let mut processes = lock_processes(terminals);
        let process = processes
            .get_mut(terminal_id)
            .ok_or_else(|| format!("Терминал не найден: {terminal_id}"))?;
        if let Some((request, path)) = pin {
            pin_target(process, request)?;
            if process.resume_path.as_deref() != Some(path) {
                return Err(SWITCH_BINDING_CHANGED.to_owned());
            }
        }
        if !process.exited && !process.exit_pending {
            let killer = process
                .killer
                .as_mut()
                .ok_or_else(|| "Процесс OMP нельзя остановить".to_owned())?;
            killer
                .kill()
                .map_err(|error| format!("Не удалось остановить процесс OMP: {error}"))?;
            process.exit_pending = true;
        }
        let exit_waiter = process
            .exit_waiter
            .take()
            .ok_or_else(|| "Остановка процесса OMP уже выполняется".to_owned())?;
        (exit_waiter, process.writer.clone())
    };
    if let Some(writer) = writer {
        writer.close();
    }

    if let Err(error) = exit_waiter.recv_timeout(TERMINAL_STOP_TIMEOUT) {
        drop(lock_processes(terminals).remove(terminal_id));
        return Err(terminal_restart_stopped_error(format!(
            "Процесс OMP не завершился после остановки: {error}"
        )));
    }
    drop(lock_processes(terminals).remove(terminal_id));
    Ok(())
}

#[tauri::command]
pub fn close_terminal(
    terminal_id: String,
    terminals: State<'_, TerminalState>,
) -> Result<(), String> {
    close_terminal_in_state(&terminal_id, &terminals)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedTerminalClose {
    confirmed_exit: bool,
    independent_failure: Option<PtyExitEvent>,
}

fn saved_close_result(terminal_id: &str, process: &mut TerminalProcess) -> SavedTerminalClose {
    SavedTerminalClose {
        confirmed_exit: process.exit_code.is_some(),
        independent_failure: (!process.saved_stop_requested && !process.exit_success).then(|| {
            PtyExitEvent {
                terminal_id: terminal_id.to_owned(),
                exit_code: process.exit_code,
                success: false,
                error: process.exit_error.take(),
                output_truncated: false,
            }
        }),
    }
}

#[tauri::command]
pub async fn close_saved_terminal(
    terminal_id: String,
    app: AppHandle,
) -> Result<SavedTerminalClose, crate::models::AppError> {
    crate::run_blocking(
        "закрытия сохранённой сессии",
        "saved_terminal_close_failed",
        "Не удалось подтвердить завершение сессии",
        move || {
            close_saved_terminal_in_state(
                &terminal_id,
                &app.state::<TerminalState>(),
                TERMINAL_STOP_TIMEOUT,
            )
        },
    )
    .await
}

fn close_saved_terminal_in_state(
    terminal_id: &str,
    terminals: &TerminalState,
    timeout: Duration,
) -> Result<SavedTerminalClose, String> {
    let mut stop_error = None;
    let (exit_waiter, writer) = {
        let mut processes = lock_processes(terminals);
        let process = processes
            .get_mut(terminal_id)
            .ok_or_else(|| "Терминал больше не открыт".to_owned())?;
        if process.exited {
            let result = saved_close_result(terminal_id, process);
            drop(processes.remove(terminal_id));
            return Ok(result);
        }
        if process.exit_waiter.is_none() {
            return Err("Остановка процесса OMP уже выполняется".to_owned());
        }
        if !process.exit_pending && !process.wait_returned {
            let killer = process
                .killer
                .as_mut()
                .ok_or_else(|| "Процесс OMP нельзя остановить".to_owned())?;
            // TerminateProcess can fail with access denied if the child has
            // already exited. Let the waiter resolve the race before reporting it.
            if let Err(error) = killer.kill() {
                stop_error = Some(error);
            } else {
                process.saved_stop_requested = true;
                process.exit_pending = true;
            }
        }
        (
            process.exit_waiter.take(),
            process
                .writer
                .as_ref()
                .filter(|_| stop_error.is_none())
                .cloned(),
        )
    };
    if let Some(writer) = writer {
        writer.close();
    }
    let exit_waiter =
        exit_waiter.ok_or_else(|| "Остановка процесса OMP уже выполняется".to_owned())?;
    let _ = exit_waiter.recv_timeout(timeout);
    let mut processes = lock_processes(terminals);
    let process = processes
        .get_mut(terminal_id)
        .ok_or_else(|| "Терминал больше не открыт".to_owned())?;
    if !process.exited {
        // A timeout is not permission to drop a still-tracked process/lease.
        process.exit_waiter = Some(exit_waiter);
        if let Some(error) = stop_error {
            return Err(format!("Не удалось остановить процесс OMP: {error}"));
        }
        return Err("Завершение процесса OMP не подтверждено".to_owned());
    }
    // An already finalized wait error can be dismissed like an ordinary close,
    // but the caller must not offer reopening without a confirmed process exit.
    let result = saved_close_result(terminal_id, process);
    drop(processes.remove(terminal_id));
    Ok(result)
}

fn close_terminal_in_state(terminal_id: &str, terminals: &TerminalState) -> Result<(), String> {
    let process = lock_processes(terminals).remove(terminal_id);
    drop(process);
    Ok(())
}

fn append_switch_input(
    buffer: &mut Vec<u8>,
    overflow_notified: &mut bool,
    data: &[u8],
) -> Result<(), String> {
    if *overflow_notified {
        return Ok(());
    }
    let available = MAX_SWITCH_INPUT_BUFFER.saturating_sub(buffer.len());
    if data.len() > available {
        if !*overflow_notified {
            *overflow_notified = true;
            return Err(format!(
                "Буфер ввода во время смены модели ограничен {} KiB; текущие {} байт не приняты, дальнейший ввод до завершения переключения игнорируется",
                MAX_SWITCH_INPUT_BUFFER / 1024,
                data.len()
            ));
        }
        return Ok(());
    }
    buffer.extend_from_slice(data);
    Ok(())
}

fn write_bytes(terminal_id: &str, data: Vec<u8>, terminals: &TerminalState) -> Result<(), String> {
    let writer = {
        let mut processes = lock_processes(terminals);
        let process = processes
            .get_mut(terminal_id)
            .ok_or_else(|| format!("Терминал не найден: {terminal_id}"))?;
        if process.exited || process.exit_pending {
            return Err("Процесс OMP уже завершён".to_owned());
        }
        if process.switch_pending {
            return append_switch_input(
                &mut process.switch_input_buffer,
                &mut process.switch_input_overflow_notified,
                &data,
            );
        }
        process
            .writer
            .clone()
            .ok_or_else(|| "Процесс OMP уже завершён".to_owned())?
    };
    writer.enqueue(data, false)
}

fn receive_ready_output_batch(receiver: &mpsc::Receiver<Vec<u8>>, mut batch: Vec<u8>) -> Vec<u8> {
    while batch.len() < PTY_OUTPUT_BATCH_LIMIT {
        match receiver.try_recv() {
            Ok(chunk) => batch.extend_from_slice(&chunk),
            Err(mpsc::TryRecvError::Empty | mpsc::TryRecvError::Disconnected) => break,
        }
    }
    batch
}

fn receive_timed_output_batch(
    receiver: &mpsc::Receiver<Vec<u8>>,
    mut batch: Vec<u8>,
    batch_interval: Duration,
) -> Vec<u8> {
    let deadline = Instant::now() + batch_interval;
    while batch.len() < PTY_OUTPUT_BATCH_LIMIT {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match receiver.recv_timeout(remaining) {
            Ok(chunk) => batch.extend_from_slice(&chunk),
            Err(mpsc::RecvTimeoutError::Timeout | mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    batch
}

enum OutputDrainResult {
    OutputDisconnected,
    Exit(PtyExitEvent),
    ExitDisconnected,
}

fn try_output_exit(receiver: &mpsc::Receiver<PtyExitEvent>) -> Option<OutputDrainResult> {
    match receiver.try_recv() {
        Ok(event) => Some(OutputDrainResult::Exit(event)),
        Err(mpsc::TryRecvError::Empty) => None,
        Err(mpsc::TryRecvError::Disconnected) => Some(OutputDrainResult::ExitDisconnected),
    }
}

fn drain_output_batches<Forward>(
    output_receiver: &mpsc::Receiver<Vec<u8>>,
    exit_receiver: &mpsc::Receiver<PtyExitEvent>,
    batch_interval: Duration,
    mut forward: Forward,
) -> OutputDrainResult
where
    Forward: FnMut(&[u8]),
{
    'idle: loop {
        let first = match output_receiver.recv() {
            Ok(first) => first,
            Err(_) => return OutputDrainResult::OutputDisconnected,
        };
        let batch = receive_ready_output_batch(output_receiver, first);
        if !batch.is_empty() {
            forward(&batch);
        }
        if let Some(result) = try_output_exit(exit_receiver) {
            return result;
        }

        loop {
            let first = match output_receiver.recv_timeout(batch_interval) {
                Ok(first) => first,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if let Some(result) = try_output_exit(exit_receiver) {
                        return result;
                    }
                    continue 'idle;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return OutputDrainResult::OutputDisconnected;
                }
            };
            let batch = receive_timed_output_batch(output_receiver, first, batch_interval);
            if !batch.is_empty() {
                forward(&batch);
            }
            if let Some(result) = try_output_exit(exit_receiver) {
                return result;
            }
        }
    }
}

fn drain_output_after_exit<Forward>(
    receiver: &mpsc::Receiver<Vec<u8>>,
    timeout: Duration,
    mut forward: Forward,
) -> bool
where
    Forward: FnMut(&[u8]),
{
    let deadline = Instant::now() + timeout;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return false;
        }
        match receiver.recv_timeout(remaining) {
            Ok(first) => {
                let batch = receive_ready_output_batch(receiver, first);
                if !batch.is_empty() {
                    forward(&batch);
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => return false,
            Err(mpsc::RecvTimeoutError::Disconnected) => return true,
        }
    }
}

fn run_output_pipeline<Output, Exit>(
    output_receiver: mpsc::Receiver<Vec<u8>>,
    exit_receiver: mpsc::Receiver<PtyExitEvent>,
    exit_finalize_timeout: Duration,
    mut output: Output,
    mut exit: Exit,
) where
    Output: FnMut(&[u8]),
    Exit: FnMut(PtyExitEvent),
{
    let event = match drain_output_batches(
        &output_receiver,
        &exit_receiver,
        PTY_OUTPUT_BATCH_INTERVAL,
        |batch| output(batch),
    ) {
        OutputDrainResult::OutputDisconnected => match exit_receiver.recv() {
            Ok(event) => event,
            Err(_) => return,
        },
        OutputDrainResult::Exit(mut event) => {
            if !drain_output_after_exit(&output_receiver, exit_finalize_timeout, |batch| {
                output(batch)
            }) {
                event.success = false;
                event.output_truncated = true;
                event.error = Some(match event.error.take() {
                    Some(error) => format!("{error}; {PTY_EXIT_TRUNCATION_ERROR}"),
                    None => PTY_EXIT_TRUNCATION_ERROR.to_owned(),
                });
            }
            event
        }
        OutputDrainResult::ExitDisconnected => return,
    };
    exit(event);
}

fn finalize_terminal_exit_in_state(
    state: &TerminalState,
    terminal_id: &str,
    output: &SharedTerminalOutput,
    event: &PtyExitEvent,
) -> bool {
    let session_lease = {
        let mut processes = lock_processes(state);
        let Some(process) = processes
            .get_mut(terminal_id)
            .filter(|process| Arc::ptr_eq(&process.output, output))
        else {
            return false;
        };
        if process.exited {
            return false;
        }
        process.exit_pending = false;
        process.exited = true;
        process.exit_code = event.exit_code;
        process.exit_success = event.success;
        process.exit_error = event.error.clone();
        process.switch_pending = false;
        process.switch_input_buffer.clear();
        process.switch_input_overflow_notified = false;
        process.switch_recovery = None;
        process.control = SessionControl::Unavailable;
        process.session_lease.take()
    };
    drop(session_lease);
    true
}

fn finalize_terminal_exit(
    app: &AppHandle,
    terminal_id: &str,
    output: &SharedTerminalOutput,
    event: PtyExitEvent,
) {
    if !finalize_terminal_exit_in_state(&app.state::<TerminalState>(), terminal_id, output, &event)
    {
        return;
    }
    if lock_terminal_output(output).has_attachment() {
        if event.output_truncated {
            if let Some(error) = event.error.clone() {
                emit_runtime_error(app, terminal_id, error);
            }
        }
        let _ = app.emit("pty-exit", event);
    }
}

fn forward_output_batches(
    app: AppHandle,
    terminal_id: String,
    output: SharedTerminalOutput,
    output_receiver: mpsc::Receiver<Vec<u8>>,
    exit_receiver: mpsc::Receiver<PtyExitEvent>,
    finalized_sender: mpsc::SyncSender<()>,
) {
    let update_detector = RefCell::new(UpdateDetector::new());
    let transient_backend_detector = RefCell::new(TransientBackendErrorDetector::default());
    run_output_pipeline(
        output_receiver,
        exit_receiver,
        PTY_EXIT_FINALIZE_TIMEOUT,
        |batch| {
            route_output(
                &app,
                &terminal_id,
                &output,
                batch,
                &mut update_detector.borrow_mut(),
                &mut transient_backend_detector.borrow_mut(),
            )
        },
        |event| {
            if update_detector.borrow_mut().flush() {
                let _ = app.emit(
                    "omp-update-notice",
                    PtyUpdateEvent {
                        terminal_id: terminal_id.clone(),
                    },
                );
            }
            finalize_terminal_exit(&app, &terminal_id, &output, event)
        },
    );
    let _ = finalized_sender.send(());
}

fn read_terminal_chunk(reader: &mut dyn Read, buffer: &mut [u8]) -> std::io::Result<usize> {
    loop {
        match reader.read(buffer) {
            // An interrupted read consumes no bytes and does not end the PTY stream.
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            result => return result,
        }
    }
}

fn spawn_reader(
    app: AppHandle,
    terminal_id: String,
    output: SharedTerminalOutput,
    mut reader: Box<dyn Read + Send>,
    finalized_sender: mpsc::SyncSender<()>,
) -> Result<PtyExitSignal, String> {
    let (output_sender, output_receiver) = mpsc::sync_channel(PTY_OUTPUT_QUEUE_CAPACITY);
    let output_waker = output_sender.clone();
    let (exit_sender, exit_receiver) = mpsc::sync_channel(1);
    let output_app = app.clone();
    let output_terminal_id = terminal_id.clone();
    let output_for_thread = output.clone();

    thread::Builder::new()
        .name(format!("pty-output-{terminal_id}"))
        .spawn(move || {
            forward_output_batches(
                output_app,
                output_terminal_id,
                output_for_thread,
                output_receiver,
                exit_receiver,
                finalized_sender,
            )
        })
        .map_err(|error| format!("Не удалось запустить поток группировки PTY: {error}"))?;

    thread::Builder::new()
        .name(format!("pty-reader-{terminal_id}"))
        .spawn(move || {
            let mut buffer = [0_u8; 8192];
            loop {
                match read_terminal_chunk(reader.as_mut(), &mut buffer) {
                    Ok(0) => break,
                    Ok(read) => {
                        if output_sender.send(buffer[..read].to_vec()).is_err() {
                            break;
                        }
                    }
                    Err(error) => {
                        emit_runtime_error(
                            &app,
                            &terminal_id,
                            format!("Ошибка чтения PTY: {error}"),
                        );
                        break;
                    }
                }
            }
        })
        .map_err(|error| format!("Не удалось запустить поток чтения PTY: {error}"))?;

    Ok(PtyExitSignal {
        event_sender: exit_sender,
        output_waker,
        output,
    })
}

fn terminal_child_exit_event(
    terminal_id: &str,
    status: std::io::Result<portable_pty::ExitStatus>,
) -> PtyExitEvent {
    match status {
        Ok(status) => PtyExitEvent {
            terminal_id: terminal_id.to_owned(),
            exit_code: Some(status.exit_code()),
            success: status.success(),
            error: status.signal().map(|signal| format!("Сигнал: {signal}")),
            output_truncated: false,
        },
        Err(error) => PtyExitEvent {
            terminal_id: terminal_id.to_owned(),
            exit_code: None,
            success: false,
            error: Some(error.to_string()),
            output_truncated: false,
        },
    }
}

fn release_terminal_io_after_wait(
    state: &TerminalState,
    terminal_id: &str,
    output: &SharedTerminalOutput,
    wait_failed: bool,
) -> bool {
    let (master, writer, mut killer) = {
        let mut processes = lock_processes(state);
        let Some(process) = processes
            .get_mut(terminal_id)
            .filter(|process| Arc::ptr_eq(&process.output, output))
        else {
            return false;
        };
        process.exit_pending = true;
        (
            process.master.take(),
            process.writer.take(),
            process.killer.take(),
        )
    };
    if wait_failed {
        if let Some(killer) = killer.as_mut() {
            let _ = killer.kill();
        }
    }
    if let Some(writer) = writer.as_ref() {
        writer.close();
    }
    drop(writer);
    drop(master);
    drop(killer);
    true
}

fn record_child_wait(
    process: &mut TerminalProcess,
    status: &std::io::Result<portable_pty::ExitStatus>,
) {
    process.wait_returned = true;
    // Sending SIGHUP to a zombie can succeed. Only suppress a failure when
    // the observed status matches the termination used by our PTY backend.
    if process.saved_stop_requested {
        process.saved_stop_requested = status.as_ref().is_ok_and(|status| {
            #[cfg(unix)]
            {
                use std::os::unix::process::ExitStatusExt;
                // OMP's postmortem handler exits normally with 128 + SIGHUP.
                // Before it is installed, wait reports the signal itself.
                if let Some(signal) = status.signal() {
                    let hangup = portable_pty::ExitStatus::from(
                        std::process::ExitStatus::from_raw(libc::SIGHUP),
                    );
                    Some(signal) == hangup.signal()
                } else {
                    status.exit_code() == 128 + libc::SIGHUP as u32
                }
            }
            #[cfg(windows)]
            {
                // WinChildKiller calls TerminateProcess(handle, 1).
                status.exit_code() == 1
            }
        });
    }
}

fn spawn_waiter<F>(
    app: AppHandle,
    terminal_id: String,
    exit_signal: PtyExitSignal,
    wait: F,
) -> Result<(), String>
where
    F: FnOnce() -> std::io::Result<portable_pty::ExitStatus> + Send + 'static,
{
    thread::Builder::new()
        .name(format!("pty-waiter-{terminal_id}"))
        .spawn(move || {
            let status = wait();
            // Do not mistake a completed child for a requested stop while we resolve
            // its last session or drain output. exit_pending would block that lookup.
            if let Some(process) = lock_processes(&app.state::<TerminalState>())
                .get_mut(&terminal_id)
                .filter(|process| Arc::ptr_eq(&process.output, &exit_signal.output))
            {
                record_child_wait(process, &status);
            }
            let wait_failed = status.is_err();
            let event = terminal_child_exit_event(&terminal_id, status);

            // Preserve the last breadcrumb for very short-lived sessions without
            // putting filesystem work back into the PTY output hot path. A pin
            // restart already owns this guard and already has an exact resume path.
            {
                let state = app.state::<TerminalState>();
                let poll = try_lock_session_files(&state).map(|session_file_guard| {
                    let poll = poll_resume_path_locked(&terminal_id, &state);
                    drop(session_file_guard);
                    poll
                });
                if let Some(poll) = poll {
                    let _ = finish_resume_path_poll(&app, &terminal_id, poll);
                }
            }

            if !release_terminal_io_after_wait(
                &app.state::<TerminalState>(),
                &terminal_id,
                &exit_signal.output,
                wait_failed,
            ) {
                return;
            }

            let fallback_event = event.clone();
            if let Err(error) = exit_signal.event_sender.send(event) {
                finalize_terminal_exit(&app, &terminal_id, &exit_signal.output, error.0);
                return;
            }
            if exit_signal.output_waker.send(Vec::new()).is_err() {
                finalize_terminal_exit(&app, &terminal_id, &exit_signal.output, fallback_event);
            }
        })
        .map(|_| ())
        .map_err(|error| format!("Не удалось запустить поток ожидания PTY: {error}"))
}

fn output_event_name(terminal_id: &str) -> String {
    format!("pty-output:{terminal_id}")
}

fn route_output(
    app: &AppHandle,
    terminal_id: &str,
    output: &SharedTerminalOutput,
    data: &[u8],
    update_detector: &mut UpdateDetector,
    transient_backend_detector: &mut TransientBackendErrorDetector,
) {
    let Some((generation, seq, should_emit)) = lock_terminal_output(output).record(data) else {
        return;
    };
    let emit_update = update_detector.observe(data);
    for category in transient_backend_detector
        .observe(data)
        .into_iter()
        .flatten()
    {
        diagnostics::warn(
            "pty.transient_backend",
            &format!("terminal_id={terminal_id}; category={category}"),
        );
    }

    if should_emit {
        let encoded = BASE64.encode(data);
        if lock_terminal_output(output).is_current_attachment(generation) {
            let event_name = output_event_name(terminal_id);
            let _ = app.emit(
                &event_name,
                PtyOutputEvent {
                    terminal_id: terminal_id.to_owned(),
                    data: encoded,
                    generation,
                    seq,
                },
            );
        }
    }
    if emit_update {
        let _ = app.emit(
            "omp-update-notice",
            PtyUpdateEvent {
                terminal_id: terminal_id.to_owned(),
            },
        );
    }
}

const MAX_UPDATE_BUFFER: usize = 4096;
const UPDATE_DETECTOR_VOLUME_THRESHOLD: usize = 2048;
const MAX_UPDATE_NOTICE_SPAN: usize = 512;
const _: () =
    assert!(UPDATE_DETECTOR_VOLUME_THRESHOLD <= MAX_UPDATE_BUFFER - MAX_UPDATE_NOTICE_SPAN);

#[derive(Default)]
struct UpdateDetector {
    buffer: Vec<u8>,
    uninspected_bytes: usize,
    notified: bool,
}

impl UpdateDetector {
    fn new() -> Self {
        Self::default()
    }

    /// Feeds output bytes into the rolling buffer.
    ///
    /// Volume throttling triggers scanning only when at least
    /// `UPDATE_DETECTOR_VOLUME_THRESHOLD` (2048) new bytes have accumulated since the
    /// last check.
    ///
    /// Invariant: the supported OMP update-notice span is bounded to
    /// `MAX_UPDATE_NOTICE_SPAN` (512) bytes. The retained overlap is
    /// `MAX_UPDATE_BUFFER - UPDATE_DETECTOR_VOLUME_THRESHOLD = 2048` bytes, so a
    /// notice split across detector runs remains fully present for the next scan.
    fn observe(&mut self, data: &[u8]) -> bool {
        if self.notified {
            return false;
        }
        append_update_buffer(&mut self.buffer, data);
        self.uninspected_bytes = self.uninspected_bytes.saturating_add(data.len());
        if self.uninspected_bytes >= UPDATE_DETECTOR_VOLUME_THRESHOLD {
            self.scan()
        } else {
            false
        }
    }

    fn flush(&mut self) -> bool {
        if self.notified || self.uninspected_bytes == 0 {
            return false;
        }
        self.scan()
    }

    fn scan(&mut self) -> bool {
        self.uninspected_bytes = 0;
        if detect_update_notice_in_buffer(&self.buffer) {
            self.notified = true;
            true
        } else {
            false
        }
    }
}

const MAX_TRANSIENT_BACKEND_PATTERN_SPAN: usize = 64;
const TRANSIENT_BACKEND_CATEGORIES: [&str; 4] = [
    "stale_response_owner",
    "websocket_service_restart",
    "provider_overloaded",
    "network_unavailable",
];
const TRANSIENT_BACKEND_PATTERNS: [(&[u8], usize); 6] = [
    (b"previous response owner account is unavailable", 0),
    (b"1012 (service restart)", 1),
    (b"overloaded_error", 2),
    (b"ENETUNREACH", 3),
    (b"EHOSTUNREACH", 3),
    (b"EAI_AGAIN", 3),
];
const _: () = {
    assert!(TRANSIENT_BACKEND_CATEGORIES.len() <= u8::BITS as usize);
    let mut index = 0;
    while index < TRANSIENT_BACKEND_PATTERNS.len() {
        let (pattern, category) = TRANSIENT_BACKEND_PATTERNS[index];
        assert!(!pattern.is_empty());
        assert!(pattern.len() <= MAX_TRANSIENT_BACKEND_PATTERN_SPAN);
        assert!(category < TRANSIENT_BACKEND_CATEGORIES.len());
        index += 1;
    }
};

#[derive(Default)]
struct TransientBackendErrorDetector {
    tail: Vec<u8>,
    notified: u8,
}

impl TransientBackendErrorDetector {
    fn observe(
        &mut self,
        data: &[u8],
    ) -> [Option<&'static str>; TRANSIENT_BACKEND_CATEGORIES.len()] {
        let mut events = [None; TRANSIENT_BACKEND_CATEGORIES.len()];
        for (pattern, category) in TRANSIENT_BACKEND_PATTERNS {
            let bit = 1 << category;
            if self.notified & bit != 0 {
                continue;
            }
            if contains_ascii_case_insensitive(data, pattern)
                || pattern_crosses_output_boundary(&self.tail, data, pattern)
            {
                self.notified |= bit;
                events[category] = Some(TRANSIENT_BACKEND_CATEGORIES[category]);
            }
        }
        append_transient_backend_tail(&mut self.tail, data);
        events
    }
}

fn contains_ascii_case_insensitive(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window.eq_ignore_ascii_case(needle))
}

fn pattern_crosses_output_boundary(tail: &[u8], data: &[u8], pattern: &[u8]) -> bool {
    (1..pattern.len()).any(|tail_len| {
        tail.get(tail.len().saturating_sub(tail_len)..)
            .is_some_and(|suffix| {
                suffix.len() == tail_len && suffix.eq_ignore_ascii_case(&pattern[..tail_len])
            })
            && data
                .get(..pattern.len() - tail_len)
                .is_some_and(|prefix| prefix.eq_ignore_ascii_case(&pattern[tail_len..]))
    })
}

fn append_transient_backend_tail(tail: &mut Vec<u8>, data: &[u8]) {
    if data.len() >= MAX_TRANSIENT_BACKEND_PATTERN_SPAN {
        tail.clear();
        tail.extend_from_slice(&data[data.len() - MAX_TRANSIENT_BACKEND_PATTERN_SPAN..]);
        return;
    }
    let overflow = tail
        .len()
        .saturating_add(data.len())
        .saturating_sub(MAX_TRANSIENT_BACKEND_PATTERN_SPAN);
    if overflow > 0 {
        tail.drain(..overflow);
    }
    tail.extend_from_slice(data);
}

fn append_update_buffer(buffer: &mut Vec<u8>, data: &[u8]) {
    if data.len() >= MAX_UPDATE_BUFFER {
        buffer.clear();
        buffer.extend_from_slice(&data[data.len() - MAX_UPDATE_BUFFER..]);
    } else {
        let overflow = buffer
            .len()
            .saturating_add(data.len())
            .saturating_sub(MAX_UPDATE_BUFFER);
        if overflow > 0 {
            buffer.drain(..overflow);
        }
        buffer.extend_from_slice(data);
    }
}

#[cfg(test)]
fn detect_update_notice(buffer: &mut Vec<u8>, data: &[u8]) -> bool {
    append_update_buffer(buffer, data);
    detect_update_notice_in_buffer(buffer)
}

fn detect_update_notice_in_buffer(buffer: &[u8]) -> bool {
    let clean = strip_ansi_bytes(buffer);
    let text = String::from_utf8_lossy(&clean);
    let lower = text.to_lowercase();
    let advertises_update = [
        "new version",
        "update available",
        "upgrade available",
        "новая версия",
        "доступно обновление",
    ]
    .iter()
    .any(|marker| lower.contains(marker));
    advertises_update && lower.contains("omp update") && update::contains_version(&text)
}

fn strip_ansi_bytes(input: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len());
    let mut i = 0;
    while i < input.len() {
        if input[i] == 0x1b {
            i += 1;
            if i < input.len() && (input[i] == b'[' || input[i] == b'(' || input[i] == b')') {
                i += 1;
                while i < input.len() && !input[i].is_ascii_alphabetic() {
                    i += 1;
                }
                if i < input.len() {
                    i += 1;
                }
            }
        } else {
            out.push(input[i]);
            i += 1;
        }
    }
    out
}

#[cfg(test)]
mod tests {

    #[cfg(any(target_os = "linux", windows))]
    #[test]
    fn effort_pending_path_is_unbound_and_verified_renderer_alias_stays_literal() {
        use std::{
            io::{BufRead, BufReader, Read as _, Write as _},
            sync::Arc,
        };
        let state = TerminalState::default();
        let mut command = portable_pty::CommandBuilder::new("fixture");
        let bridge = Arc::new(super::effort_bridge::EffortBridge::fixture(&mut command));
        assert!(bridge
            .request(std::process::id(), None, None)
            .unwrap()
            .is_none());
        let endpoint = command
            .get_env("OMP_DESKTOP_EFFORT_ENDPOINT")
            .unwrap()
            .to_string_lossy()
            .into_owned();
        #[cfg(target_os = "linux")]
        let peer = std::os::unix::net::UnixStream::connect(&endpoint).unwrap();
        #[cfg(windows)]
        let peer = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&endpoint)
            .unwrap();
        #[cfg(windows)]
        let (actual, alias) = (
            r"C:\fixture\real\session.jsonl",
            r"c:/fixture/alias/session.jsonl",
        );
        #[cfg(not(windows))]
        let (actual, alias) = (
            "/fixture/real/session.jsonl",
            "/fixture/alias/session.jsonl",
        );
        let mut process = terminal_process(None, None);
        process.process_id = Some(std::process::id());
        process.control = super::SessionControl::Direct(bridge);
        process.pending_resume_path = Some(actual.into());
        lock_processes(&state).insert("fresh".into(), process);
        let peer = std::thread::spawn(move || {
            let mut reader = BufReader::new(peer);
            for op in ["get", "get", "set"] {
                let mut input = String::new();
                reader.read_line(&mut input).unwrap();
                let req: serde_json::Value = serde_json::from_str(&input).unwrap();
                assert_eq!(req["op"], op);
                let level = req["target"]["level"].as_str();
                let reply = serde_json::json!({"id":req["id"],"ok":true,"state":{
                    "runtimeGeneration":1,"sessionId":"fixture","sessionPath":actual,
                    "selectionRevision":u64::from(level.is_some()),"effortBlock":null,"modelBlock":"unsupported",
                    "provider":"fixture","modelId":"model","effectiveLevel":level.unwrap_or("low"),
                    "configuredLevel":level,"supportedLevels":["low","high"],"clearPending":false,"canSet":true,"canSetModel":false
                }});
                writeln!(reader.get_mut(), "{reply}").unwrap();
            }
            let mut rest = [0];
            let _ = reader.get_mut().read(&mut rest);
        });
        let query = |scope| super::SessionEffortQuery {
            terminal_id: "fresh".into(),
            expected_scope: scope,
            expected_generation: 0,
        };
        let pending = super::session_effort_blocking(&state, query(0), None)
            .unwrap()
            .into_state()
            .unwrap();
        assert_eq!(pending.bound_session_path, None);
        assert_eq!(pending.runtime.session_path.as_deref(), Some(actual));
        {
            let mut processes = lock_processes(&state);
            let p = processes.get_mut("fresh").unwrap();
            p.pending_resume_path = None;
            p.resume_path = Some(actual.into());
            p.effort_renderer_path =
                super::effort_renderer_path_for_launch(Some(actual), Some(alias));
            p.tool_approval_scope = 1;
            p.thinking = true;
        }
        let bound = super::session_effort_blocking(&state, query(1), None)
            .unwrap()
            .into_state()
            .unwrap();
        assert_eq!(bound.bound_session_path.as_deref(), Some(alias));
        assert_eq!(bound.runtime.session_path.as_deref(), Some(actual));
        assert!(bound.runtime.can_set);
        let target = super::effort_bridge::EffortTarget {
            runtime_generation: bound.runtime.runtime_generation,
            selection_revision: bound.runtime.selection_revision,
            session_id: bound.runtime.session_id,
            session_path: bound.runtime.session_path,
            provider: bound.runtime.provider,
            model_id: bound.runtime.model_id,
            change: super::effort_bridge::Change::Effort {
                level: "high".into(),
            },
        };
        let changed = super::session_effort_blocking(&state, query(1), Some(target))
            .unwrap()
            .into_state()
            .unwrap();
        assert_eq!(changed.runtime.configured_level.as_deref(), Some("high"));
        assert_eq!(changed.runtime.selection_revision, 1);
        assert!(lock_processes(&state)["fresh"].thinking);
        assert!(matches!(
            super::session_effort_blocking(&state, query(0), None).unwrap(),
            super::EffortRead::Sample(None)
        ));
        drop(state);
        peer.join().unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn validated_resume_via_configured_symlink_root_preserves_literal_display_path() {
        let temp = tempfile::tempdir().unwrap();
        let real = temp.path().join("real");
        let alias = temp.path().join("alias");
        let project = temp.path().join("project");
        fs::create_dir(&real).unwrap();
        fs::create_dir(&project).unwrap();
        std::os::unix::fs::symlink(&real, &alias).unwrap();
        let actual = real.join("fixture.jsonl");
        fs::write(&actual,format!("{}\n",serde_json::json!({"type":"session","version":3,"id":"fixture","cwd":project,"timestamp":"2026-12-26T00:00:00Z"}))).unwrap();
        let requested = alias.join("fixture.jsonl");
        let cwd = project.canonicalize().unwrap();
        let resolved = super::validated_resume_path(
            requested.to_str().unwrap(),
            &alias,
            cwd.to_str().unwrap(),
            None,
        )
        .unwrap();
        assert_eq!(Path::new(&resolved), actual.canonicalize().unwrap());
        assert_eq!(
            super::effort_renderer_path_for_launch(Some(&resolved), requested.to_str()).as_deref(),
            requested.to_str()
        );
        // The literal is a display binding, not a path used to validate
        // or execute a renderer's subsequent request.
        assert_ne!(resolved, requested.to_str().unwrap());
    }

    #[test]
    fn bridged_model_channel_setup_failure_never_enables_terminal_input() {
        let state = TerminalState::default();
        let path = "/fixture/session.jsonl";
        let mut process = terminal_process(Some(path.into()), None);
        process.control = super::SessionControl::for_launch(false, None);
        assert!(super::require_legacy_switch(&process).is_ok());
        process.control = super::SessionControl::for_launch(true, None);
        assert!(process.control.requires_bridge());
        lock_processes(&state).insert("terminal-1".into(), process);
        assert_eq!(
            begin_terminal_switch(&switch_request(), path, &state)
                .unwrap_err()
                .code,
            "terminal_switch_bridge_required"
        );
        assert!(!lock_processes(&state)["terminal-1"].switch_pending);
    }

    #[cfg(any(target_os = "linux", windows))]
    #[test]
    fn bridged_model_switch_requires_exact_receipt_without_pty_fallback() {
        use super::effort_bridge::{Change, EffortBridge, EffortTarget};
        use super::{session_effort_blocking, SessionEffortQuery};
        use std::io::{BufRead, BufReader, Read};

        let state = Arc::new(TerminalState::default());
        let mut command = CommandBuilder::new("fixture");
        let bridge = Arc::new(EffortBridge::fixture(&mut command));
        let pid = std::process::id();
        assert!(bridge.request(pid, None, None).unwrap().is_none());
        let endpoint = command.get_env("OMP_DESKTOP_EFFORT_ENDPOINT").unwrap();
        #[cfg(target_os = "linux")]
        let peer = std::os::unix::net::UnixStream::connect(Path::new(endpoint)).unwrap();
        #[cfg(windows)]
        let peer = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(endpoint)
            .unwrap();
        let path = "/fixture/session.jsonl";
        let mut process = terminal_process(Some(path.into()), None);
        process.process_id = Some(pid);
        process.control = super::SessionControl::Direct(bridge);
        lock_processes(&state).insert("terminal-1".into(), process);
        let assert_no_legacy = || {
            assert_eq!(
                begin_terminal_switch(&switch_request(), path, &state)
                    .unwrap_err()
                    .code,
                "terminal_switch_bridge_required"
            );
            assert!(!lock_processes(&state)["terminal-1"].switch_pending);
        };
        assert_no_legacy();
        let (sent, received) = mpsc::channel();
        let (release, wait) = mpsc::channel();
        let server = thread::spawn(move || {
            let mut reader = BufReader::new(peer);
            let original = serde_json::json!({
                "runtimeGeneration":1,"sessionId":"fixture","sessionPath":path,
                "provider":"source","modelId":"old","effectiveLevel":null,
                "selectionRevision":7,"effortBlock":"unsupported","modelBlock":null,
                "configuredLevel":null,"supportedLevels":[],"clearPending":false,"canSet":false,"canSetModel":true
            });
            for id in 1..=5 {
                let mut input = String::new();
                reader.read_line(&mut input).unwrap();
                let req: serde_json::Value = serde_json::from_str(&input).unwrap();
                assert_eq!(req["id"], id);
                let mut snapshot = original.clone();
                if id == 2 || id == 4 {
                    assert_eq!(req["op"], "model");
                    assert_eq!(
                        req["target"],
                        serde_json::json!({
                            "runtimeGeneration":1,"sessionId":"fixture","sessionPath":path,
                            "provider":"source","modelId":"old",
                            "selectionRevision":7,
                            "nextProvider":"destination","nextModelId":"new"
                        })
                    );
                    snapshot["modelId"] = "new".into();
                    if id == 4 {
                        sent.send(()).unwrap();
                        wait.recv_timeout(Duration::from_secs(3)).unwrap();
                    }
                } else {
                    assert_eq!(req["op"], "get");
                }
                // The first acknowledgement has the requested model ID but
                // still names the source provider. It must not be published.
                if id >= 4 {
                    snapshot["provider"] = "destination".into();
                    snapshot["selectionRevision"] = 8.into();
                    snapshot["modelId"] = "new".into();
                }
                let reply = serde_json::json!({"id":id,"ok":true,"state":snapshot});
                writeln!(reader.get_mut(), "{reply}").unwrap();
            }
            let mut rest = [0];
            let _ = reader.get_mut().read(&mut rest);
        });
        let query = || SessionEffortQuery {
            terminal_id: "terminal-1".into(),
            expected_scope: 0,
            expected_generation: 0,
        };
        let target = || EffortTarget {
            runtime_generation: 1,
            selection_revision: 7,
            session_id: "fixture".into(),
            session_path: Some("/fixture/session.jsonl".into()),
            provider: "source".into(),
            model_id: "old".into(),
            change: Change::Model {
                next_provider: "destination".into(),
                next_model_id: "new".into(),
            },
        };
        let get = || {
            session_effort_blocking(&state, query(), None)
                .unwrap()
                .into_state()
        };
        let initial = get().unwrap();
        assert!(initial.runtime.can_set_model && !initial.runtime.can_set);
        let mut old_selection = target();
        old_selection.selection_revision -= 1;
        assert!(
            session_effort_blocking(&state, query(), Some(old_selection))
                .unwrap()
                .into_state()
                .is_none()
        );
        let mut stale = target();
        stale.model_id = "other".into();
        assert!(session_effort_blocking(&state, query(), Some(stale))
            .unwrap()
            .into_state()
            .is_none());
        assert!(session_effort_blocking(&state, query(), Some(target()))
            .unwrap()
            .into_state()
            .is_none());
        assert_no_legacy();
        assert_eq!(get().unwrap().runtime.model_id, "old");
        let running = state.clone();
        let setter =
            thread::spawn(move || session_effort_blocking(&running, query(), Some(target())));
        received.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(matches!(
            session_effort_blocking(&state, query(), None).unwrap(),
            super::EffortRead::Busy
        ));
        let mut competing = target();
        competing.change = Change::Effort {
            level: "high".into(),
        };
        assert!(session_effort_blocking(&state, query(), Some(competing)).is_err());
        assert!(session_effort_blocking(&state, query(), Some(target())).is_err());
        // Longer than the GET/effort deadline, while a model setter is pending.
        thread::sleep(Duration::from_millis(750));
        release.send(()).unwrap();
        let changed = setter.join().unwrap().unwrap().into_state().unwrap();
        assert_eq!(changed.generation, initial.generation);
        assert_eq!(changed.runtime.runtime_generation, 1);
        assert_eq!(changed.runtime.selection_revision, 8);
        assert_eq!(changed.runtime.provider, "destination");
        assert_eq!(changed.runtime.model_id, "new");
        assert_eq!(get().unwrap().runtime.model_id, "new");
        drop(state);
        server.join().unwrap();
    }

    #[cfg(any(target_os = "linux", windows))]
    #[test]
    fn delayed_effort_read_does_not_hold_unrelated_terminal_state() {
        use std::{
            io::{BufRead, BufReader, Read as _, Write as _},
            sync::{mpsc, Arc},
        };
        let state = Arc::new(TerminalState::default());
        let mut command = portable_pty::CommandBuilder::new("fixture");
        let bridge = Arc::new(super::effort_bridge::EffortBridge::fixture(&mut command));
        assert!(bridge
            .request(std::process::id(), None, None)
            .unwrap()
            .is_none());
        let endpoint = command
            .get_env("OMP_DESKTOP_EFFORT_ENDPOINT")
            .unwrap()
            .to_string_lossy()
            .into_owned();
        #[cfg(target_os = "linux")]
        let peer = std::os::unix::net::UnixStream::connect(&endpoint).unwrap();
        #[cfg(windows)]
        let peer = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&endpoint)
            .unwrap();
        let mut first = terminal_process(None, None);
        first.process_id = Some(std::process::id());
        first.control = super::SessionControl::Direct(bridge);
        {
            let mut processes = lock_processes(&state);
            processes.insert("first".into(), first);
            processes.insert(
                "second".into(),
                terminal_process(None, Some(Box::new(std::io::sink()))),
            );
        }
        let (got_tx, got_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let server = std::thread::spawn(move || {
            let mut peer = BufReader::new(peer);
            let mut input = String::new();
            peer.read_line(&mut input).unwrap();
            let req: serde_json::Value = serde_json::from_str(&input).unwrap();
            got_tx.send(()).unwrap();
            release_rx.recv().unwrap();
            let response = serde_json::json!({"id":req["id"],"ok":true,"state":{
                "runtimeGeneration":1,"sessionId":"fixture","sessionPath":"/fixture/p",
                "selectionRevision":0,"effortBlock":null,"modelBlock":null,
                "provider":"fixture","modelId":"model","effectiveLevel":"low",
                "configuredLevel":null,"supportedLevels":["low"],"clearPending":false,
                "canSet":true,"canSetModel":true
            }});
            writeln!(peer.get_mut(), "{response}").unwrap();
            let mut byte = [0];
            let _ = peer.get_mut().read(&mut byte);
        });
        let capture = state.clone();
        let reader = std::thread::spawn(move || {
            super::session_effort_blocking(
                &capture,
                super::SessionEffortQuery {
                    terminal_id: "first".into(),
                    expected_scope: 0,
                    expected_generation: 0,
                },
                None,
            )
        });
        got_rx
            .recv_timeout(std::time::Duration::from_secs(2))
            .unwrap();
        let concurrent = super::session_effort_blocking(
            &state,
            super::SessionEffortQuery {
                terminal_id: "first".into(),
                expected_scope: 0,
                expected_generation: 0,
            },
            None,
        )
        .unwrap();
        assert_eq!(serde_json::to_value(concurrent).unwrap(), "busy");
        // Synchronized after the outstanding frame reaches the first tab's client.
        // On R1, try_lock would fail throughout the socket round-trip.
        let processes = state
            .processes
            .try_lock()
            .expect("unrelated terminal map held during remote GET");
        assert!(processes.contains_key("second"));
        drop(processes);
        assert!(super::write_bytes("second", b"fixture".to_vec(), &state).is_ok());
        // Retire the captured binding while the GET is outstanding. Its result
        // is not allowed to publish to the newly scoped tab.
        lock_processes(&state)
            .get_mut("first")
            .unwrap()
            .tool_approval_scope = 1;
        release_tx.send(()).unwrap();
        assert!(matches!(
            reader.join().unwrap().unwrap(),
            super::EffortRead::Sample(None)
        ));
        drop(state);
        server.join().unwrap();
    }

    #[test]
    fn tab_title_source_uses_the_open_journal_even_after_a_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let root =
            crate::sessions::normalize_windows_verbatim_path(dir.path().canonicalize().unwrap());
        let path = root.join("session.jsonl");
        let name = path.to_str().unwrap();
        let write = |created: &str| {
            let header =
                serde_json::json!({"type":"session","id":"same","cwd":root,"timestamp":created});
            fs::write(&path, format!("{header}\n")).unwrap();
        };
        write("A");
        let mut old = fs::File::open(&path).unwrap();
        assert_eq!(
            super::RuntimeTitleInput::new(&mut old)
                .source(name, Some(&root))
                .unwrap()
                .identity
                .created_at,
            "A"
        );
        let mut cursor = RuntimeWatchCursor::at_end(&path, None);
        fs::rename(&path, root.join("old.jsonl")).unwrap();
        write("C");
        assert!(super::RuntimeTitleInput::new(&mut old)
            .source(name, Some(&root))
            .is_none());
        let mut titles = Vec::new();
        let mut poll = |cursor: &mut RuntimeWatchCursor| {
            assert!(super::poll_runtime_file_with_approvals(
                &path,
                cursor,
                None,
                || {},
                |line, _, input| {
                    if let Some(title) = session_title_from_line(line) {
                        let source = input.source(name, Some(&root)).unwrap();
                        titles.push((title, source.identity.created_at, source.file_path));
                    }
                }
            ));
        };
        poll(&mut cursor);
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(file, "{{\"type\":\"title_change\",\"title\":\"first\"}}").unwrap();
        writeln!(
            file,
            "{{\"type\":\"custom\",\"padding\":\"{}\"}}",
            "x".repeat(9000)
        )
        .unwrap();
        write!(file, "{{\"type\":\"title_change\",\"title\":\"last\"}}").unwrap(); // complete JSON, no final newline.
        poll(&mut cursor);
        assert_eq!(
            titles,
            vec![
                ("first".into(), "C".into(), name.into()),
                ("last".into(), "C".into(), name.into())
            ]
        );
    }

    #[test]
    fn tab_title_event_is_bound_to_the_literal_watcher_and_live_generation() {
        let mut process = terminal_process(Some("literal/A".into()), None);
        let output = process.output.clone();
        let other_output = terminal_process(None, None).output.clone();
        process.tool_approval_scope = 10;
        let probe = |p: &TerminalProcess, path, out, scope| {
            super::current_session_title(p, "terminal-1", path, out, scope, "title", None)
                .map(|event| serde_json::to_value(event).unwrap())
        };
        assert_eq!(
            probe(&process, "literal/A", &output, 10),
            Some(serde_json::json!({
                "terminalId":"terminal-1", "sessionPath":"literal/A", "scope":10, "title":"title","sourceIdentity":null
            }))
        );
        assert!(probe(&process, "literal/a", &output, 10).is_none());
        assert!(probe(&process, "literal/A", &other_output, 10).is_none());
        process.selection_invalidated = true;
        assert!(probe(&process, "literal/A", &output, 10).is_none());
        process.selection_invalidated = false;
        process.tool_approval_scope = 12; // A → B → A, identical path but a different watcher.
        assert!(probe(&process, "literal/A", &output, 10).is_none());
        process.exit_pending = true;
        assert!(probe(&process, "literal/A", &output, 12).is_none());
    }

    #[test]
    fn import_update_refuses_live_local_and_independent_owners_then_succeeds_after_close() {
        use crate::models::{ImportItemStatus, ImportMode, ImportSessionRequest};
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-import-ownership-{}-{nonce}",
            std::process::id()
        ));
        let project = root.join("project");
        let session_root = root.join("sessions");
        fs::create_dir_all(&project).unwrap();
        let state = TerminalState::default();
        for with_artifacts in [false, true] {
            let source = root.join(format!("source-{with_artifacts}.jsonl"));
            let original = format!("{{\"type\":\"session\",\"id\":\"source-{with_artifacts}\",\"cwd\":\"/tmp/source\"}}\n");
            fs::write(&source, &original).unwrap();
            if with_artifacts {
                fs::create_dir(source.with_extension("")).unwrap();
                fs::write(source.with_extension("").join("version"), b"old").unwrap();
            }
            let mut request = ImportSessionRequest {
                path: source.to_string_lossy().into_owned(),
                target_cwd: project.to_string_lossy().into_owned(),
                mode: ImportMode::Update,
            };
            let first = state
                .import_sessions(&[request.clone()], &session_root)
                .remove(0);
            assert_eq!(first.status, ImportItemStatus::Imported);
            let path = first.destination_path.unwrap();
            fs::OpenOptions::new()
                .append(true)
                .open(&path)
                .unwrap()
                .write_all(b"{\"type\":\"custom\",\"id\":\"unique-live-row\"}\n")
                .unwrap();
            let before = fs::read(&path).unwrap();
            fs::write(
                &source,
                format!("{original}{{\"type\":\"custom\",\"id\":\"new-source-row\"}}\n"),
            )
            .unwrap();
            if with_artifacts {
                fs::write(source.with_extension("").join("version"), b"new").unwrap();
            }
            let mut process = terminal_process(Some(path.clone()), None);
            process.session_lease = Some(
                SessionLease::acquire(
                    std::path::Path::new(&path),
                    SessionLeasePurpose::Resume,
                    false,
                )
                .unwrap(),
            );
            lock_processes(&state).insert("terminal-1".to_owned(), process);
            let refused = state
                .import_sessions(&[request.clone()], &session_root)
                .remove(0);
            assert_eq!(refused.status, ImportItemStatus::Failed);
            assert!(refused.message.unwrap().contains("[session_lease_active]"));
            assert_eq!(fs::read(&path).unwrap(), before);
            if with_artifacts {
                assert_eq!(
                    fs::read(
                        std::path::Path::new(&path)
                            .with_extension("")
                            .join("version")
                    )
                    .unwrap(),
                    b"old"
                );
            }
            for mode in [ImportMode::Skip, ImportMode::Copy] {
                request.mode = mode;
                assert_ne!(
                    state.import_sessions(&[request.clone()], &session_root)[0].status,
                    ImportItemStatus::Failed
                );
            }
            request.mode = ImportMode::Update;
            drop(lock_processes(&state).remove("terminal-1"));
            // Neither an unpublished first file nor a handoff breadcrumb has a lease yet.
            // All three active path sources must still exclude Update, including aliases.
            let alias = std::path::Path::new(&path)
                .parent()
                .unwrap()
                .join(".")
                .join(std::path::Path::new(&path).file_name().unwrap())
                .to_string_lossy()
                .into_owned();
            for active_kind in ["resume", "pending", "breadcrumb", "tty-breadcrumb"] {
                let mut process = terminal_process(None, None);
                match active_kind {
                    "resume" => process.resume_path = Some(alias.clone()),
                    "pending" => process.pending_resume_path = Some(alias.clone()),
                    _ => {
                        process.terminal_sessions_dir = root.clone();
                        if active_kind == "tty-breadcrumb" {
                            process.breadcrumb_name = "pts-42".to_owned();
                        }
                        fs::write(
                            root.join(&process.breadcrumb_name),
                            format!("/tmp/project\n{alias}\nfresh\n"),
                        )
                        .unwrap();
                    }
                }
                lock_processes(&state).insert("terminal-1".to_owned(), process);
                assert!(state.is_session_active(&path), "{active_kind}");
                let refused = state
                    .import_sessions(&[request.clone()], &session_root)
                    .remove(0);
                assert_eq!(refused.status, ImportItemStatus::Failed, "{active_kind}");
                assert!(refused.message.unwrap().contains("[session_lease_active]"));
                assert_eq!(fs::read(&path).unwrap(), before);
                if with_artifacts {
                    assert_eq!(
                        fs::read(
                            std::path::Path::new(&path)
                                .with_extension("")
                                .join("version")
                        )
                        .unwrap(),
                        b"old"
                    );
                }
                drop(lock_processes(&state).remove("terminal-1"));
            }
            // Independent lock handle exercises the second Desktop exclusion boundary.
            let owner = SessionLease::acquire(
                std::path::Path::new(&path),
                SessionLeasePurpose::Resume,
                false,
            )
            .unwrap();
            let refused = state
                .import_sessions(&[request.clone()], &session_root)
                .remove(0);
            assert_eq!(refused.status, ImportItemStatus::Failed);
            assert!(refused.message.unwrap().contains("[session_lease_active]"));
            assert_eq!(fs::read(&path).unwrap(), before);
            if with_artifacts {
                assert_eq!(
                    fs::read(
                        std::path::Path::new(&path)
                            .with_extension("")
                            .join("version")
                    )
                    .unwrap(),
                    b"old"
                );
            }
            drop(owner);
            let updated = state.import_sessions(&[request], &session_root).remove(0);
            assert_eq!(updated.status, ImportItemStatus::Updated);
            let updated_body = fs::read_to_string(&path).unwrap();
            assert!(updated_body.contains("new-source-row"));
            assert!(!updated_body.contains("unique-live-row"));
            if with_artifacts {
                assert_eq!(
                    fs::read(
                        std::path::Path::new(&path)
                            .with_extension("")
                            .join("version")
                    )
                    .unwrap(),
                    b"new"
                );
            }
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn new_breadcrumb_fences_previous_session_before_and_after_poll() {
        let root = terminal_capture_fixture_root();
        let a = root.join("a.jsonl").to_string_lossy().into_owned();
        let b = root.join("b.jsonl").to_string_lossy().into_owned();
        fs::write(&a, "{}\n").unwrap();
        fs::write(
            root.join("apple-terminal-1"),
            format!("/tmp/project\n{b}\nfresh\n"),
        )
        .unwrap();
        let state = TerminalState::default();
        let bytes = Arc::new(Mutex::new(Vec::new()));
        let mut process = terminal_process(
            Some(a.clone()),
            Some(Box::new(RecordingWriter {
                bytes: bytes.clone(),
            })),
        );
        process.terminal_sessions_dir = root.clone();
        process.switch_input_buffer = b"draft".to_vec();
        lock_processes(&state).insert("terminal-1".to_owned(), process);
        for after_poll in [false, true] {
            if after_poll {
                let _guard = lock_session_files(&state);
                assert!(matches!(
                    poll_resume_path_locked("terminal-1", &state),
                    ResumePathPoll::SelectionInvalidated(0)
                ));
                assert!(matches!(
                    poll_resume_path_locked("terminal-1", &state),
                    ResumePathPoll::Continue
                ));
            }
            assert!(begin_terminal_switch(&switch_request(), &a, &state).is_err());
            let processes = lock_processes(&state);
            let current = &processes["terminal-1"];
            assert!(!current.switch_pending);
            assert_eq!(current.switch_input_buffer, b"draft");
            assert!(bytes.lock().unwrap().is_empty());
        }
        // A switch which began before the handoff must not flush intercepted input.
        {
            let mut processes = lock_processes(&state);
            let current = processes.get_mut("terminal-1").unwrap();
            current.switch_pending = true;
            current.switch_input_buffer.clear();
        }
        write_bytes("terminal-1", b"intercepted".to_vec(), &state).unwrap();
        assert!(super::write_switch_input("terminal-1", &a, b"control".to_vec(), &state).is_err());
        let err = finalize_switch_result("terminal-1", &state, Ok((a.as_str(), ()))).unwrap_err();
        assert!(err.recovery.is_some());
        assert_eq!(
            lock_processes(&state)["terminal-1"]
                .switch_recovery
                .as_ref()
                .unwrap()
                .buffer,
            b"intercepted"
        );
        assert!(bytes.lock().unwrap().is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn new_session_binding_requires_first_launch_time_not_a_pending_path() {
        let root = terminal_capture_fixture_root();
        let file = root.join("first.jsonl");
        fs::write(&file, "{\"type\":\"session\",\"id\":\"A\",\"cwd\":\"/tmp/project\",\"timestamp\":\"2026-01-01T10:00:00Z\"}\n").unwrap();
        let mut session = super::parse_session(&file).unwrap().unwrap();
        let mut process = terminal_process(None, None);
        process.pending_resume_path = Some(session.file_path.clone());
        process.launched_at = super::OffsetDateTime::now_utc();
        session.created_at = "2019-01-01T10:00:00Z".into();
        assert_eq!(
            super::selector_binding(&process, &session),
            Some("restored")
        );
        process.launched_at = super::OffsetDateTime::UNIX_EPOCH;
        assert_eq!(super::selector_binding(&process, &session), Some("fresh"));
        process.resume_path = Some("previous.jsonl".into());
        assert_eq!(super::selector_binding(&process, &session), Some("handoff"));
        process.resume_path = None;
        process.scoped_selection = false;
        assert_eq!(super::selector_binding(&process, &session), None);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn handoff_guard_stops_pin_before_killing_the_pty() {
        #[derive(Clone, Debug)]
        struct DraftPty(Arc<Mutex<bool>>);
        impl portable_pty::ChildKiller for DraftPty {
            fn kill(&mut self) -> std::io::Result<()> {
                *self.0.lock().unwrap() = true;
                Ok(())
            }
            fn clone_killer(&self) -> Box<dyn portable_pty::ChildKiller + Send + Sync> {
                Box::new(self.clone())
            }
        }
        let root = terminal_capture_fixture_root();
        let a = root.join("a.jsonl").to_string_lossy().into_owned();
        let b = root.join("b.jsonl");
        fs::write(&a, "{}\n").unwrap();
        fs::write(
            root.join("apple-terminal-1"),
            format!("/tmp/project\n{}\nfresh\n", b.display()),
        )
        .unwrap();
        let state = TerminalState::default();
        let mut process = terminal_process(Some(a.clone()), None);
        let stopped = Arc::new(Mutex::new(false));
        process.killer = Some(Box::new(DraftPty(stopped.clone())));
        process.terminal_sessions_dir = root.clone();
        lock_processes(&state).insert("terminal-1".to_owned(), process);
        {
            let _guard = lock_session_files(&state);
            let request = super::PrimaryProviderPinRequest {
                terminal_id: "terminal-1".into(),
                pinned: true,
                expected_scope: 0,
                expected_generation: 0,
            };
            let stop = || {
                super::stop_terminal_for_restart_checked("terminal-1", &state, Some((&request, &a)))
            };
            assert!(stop().is_err());
            assert!(matches!(
                poll_resume_path_locked("terminal-1", &state),
                ResumePathPoll::SelectionInvalidated(0)
            ));
            assert!(stop().is_err());
            assert!(!lock_processes(&state)["terminal-1"].exit_pending);
            assert!(!*stopped.lock().unwrap());
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn handoff_guard_republishes_existing_a_without_a_second_lease_or_startup_replay() {
        for modern in [false, true] {
            let root = terminal_capture_fixture_root();
            let a = root.join("a.jsonl");
            let b = root.join("b.jsonl");
            fs::write(&a, "{\"type\":\"session\",\"id\":\"A\",\"cwd\":\"/tmp/project\",\"timestamp\":\"2026-01-01T10:00:00Z\"}\n").unwrap();
            let direct = root.join("apple-terminal-1");
            fs::write(&direct, format!("/tmp/project\n{}\n", a.display())).unwrap();
            let state = TerminalState::default();
            let mut process = terminal_process(Some(a.to_string_lossy().into_owned()), None);
            process.session_lease =
                Some(SessionLease::acquire(&a, SessionLeasePurpose::Resume, false).unwrap());
            process.scoped_selection = modern;
            process.terminal_sessions_dir = root.clone();
            lock_processes(&state).insert("terminal-1".to_owned(), process);
            let path = a.to_str().unwrap();
            begin_terminal_switch(&switch_request(), path, &state).unwrap();
            let _guard = lock_session_files(&state);
            fs::write(&direct, format!("/tmp/project\n{}\nfresh\n", b.display())).unwrap();
            poll_resume_path_locked("terminal-1", &state);
            fs::write(&direct, format!("/tmp/project\n{}\n", a.display())).unwrap();
            let ResumePathPoll::Discovered {
                resume_path,
                previous_path,
                session_lease,
                output,
                session,
            } = poll_resume_path_locked("terminal-1", &state)
            else {
                panic!("return to A must not be suppressed as an unchanged path")
            };
            assert_ne!(
                super::selector_binding(&lock_processes(&state)["terminal-1"], &session),
                Some("fresh")
            );
            let scope = publish_discovered_session(
                &state,
                "terminal-1",
                &resume_path,
                &resume_path,
                previous_path.as_deref(),
                &output,
                *session_lease,
                |_| {},
            )
            .unwrap();
            assert_ne!(scope, 0);
            assert!(finalize_switch_result("terminal-1", &state, Ok((path, ()))).is_err());
            assert!(SessionLease::acquire(&a, SessionLeasePurpose::Resume, false).is_err());
            let mut request = switch_request();
            request.expected_scope = 0;
            assert!(begin_terminal_switch(&request, path, &state).is_err());
            request.expected_scope = scope;
            begin_terminal_switch(&request, path, &state).unwrap();
            assert!(matches!(
                poll_resume_path_locked("terminal-1", &state),
                ResumePathPoll::Continue
            ));
            drop(_guard);
            drop(state);
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn fallback_effort_gap_keeps_only_the_startup_model_until_its_level_arrives() {
        let mut state = super::SessionRuntimeState::default();
        for level in [serde_json::json!("high"), serde_json::Value::Null] {
            state.observe_startup(&serde_json::json!({"type":"model_change","model":"p/b","role":"fallback","resolvedModelIsFallback":true}));
            state.observe_startup(&serde_json::json!({"type":"thinking_level_change","thinkingLevel":level,"configured":level}));
            state.observe_startup(&serde_json::json!({"type":"model_change","model":"p/a","role":"fallback","resolvedModelIsFallback":false}));
            assert_eq!(state.model.as_deref(), Some("p/a"));
            assert!(state.thinking_level.is_none());
            assert!(state.configured_thinking_level.is_none());
            assert!(!state.thinking_reset);
            state.observe_startup(&serde_json::json!({"type":"thinking_level_change","thinkingLevel":"medium","configured":"auto"}));
            assert_eq!(state.thinking_level.as_deref(), Some("medium"));
            assert_eq!(state.configured_thinking_level.as_deref(), Some("auto"));
        }
    }

    #[test]
    fn fallback_return_restores_only_the_confirmed_selector() {
        let mut state = super::SessionRuntimeState::default();
        for row in [
            serde_json::json!({"type":"model_change","model":"p/b","role":"fallback"}),
            serde_json::json!({"type":"model_change","model":"p/b","role":"fallback","resolvedModelIsFallback":true}),
            serde_json::json!({"type":"model_change","model":"p/b","fallback":{},"resolvedModelIsFallback":false}),
        ] {
            state.observe_startup(&row);
            assert!(state.model.is_none(), "{row}");
            let restored = serde_json::json!({"type":"model_change","model":"p/a","role":"fallback","resolvedModelIsFallback":false});
            state.observe_startup(&restored);
            assert_eq!(state.model.as_deref(), Some("p/a"));
            assert_eq!(state.model_role.as_deref(), Some("default"));
        }
    }

    #[test]
    fn switch_reader_never_confirms_a_temporary_target_before_the_watcher() {
        struct ReplyWriter {
            path: PathBuf,
            row: &'static str,
            sent: Arc<Mutex<Vec<Vec<u8>>>>,
        }
        impl Write for ReplyWriter {
            fn write(&mut self, data: &[u8]) -> io::Result<usize> {
                let mut sent = self.sent.lock().unwrap();
                sent.push(data.to_vec());
                let row = if sent.len() == 1 {
                    self.row
                } else {
                    r#"{"type":"thinking_level_change","thinkingLevel":"high"}"#
                };
                writeln!(
                    fs::OpenOptions::new().append(true).open(&self.path)?,
                    "{row}"
                )?;
                Ok(data.len())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }

        for row in [
            r#"{"type":"retry_fallback_applied","from":"p/alpha","to":"p/beta:high","role":"default"}"#,
            r#"{"type":"model_change","model":"p/beta","role":"default","resolvedModelIsFallback":true}"#,
        ] {
            let root = terminal_capture_fixture_root();
            let path = root.join("switch.jsonl");
            fs::write(&path, "{\"type\":\"session\",\"id\":\"A\"}\n").unwrap();
            let sent = Arc::new(Mutex::new(Vec::new()));
            let writer = ReplyWriter {
                path: path.clone(),
                row,
                sent: sent.clone(),
            };
            let state = TerminalState::default();
            let path = path.to_str().unwrap();
            let mut process = terminal_process(Some(path.into()), Some(Box::new(writer)));
            process.terminal_sessions_dir = root.clone();
            lock_processes(&state).insert("terminal-1".into(), process);
            let request = SwitchRequest {
                current_model: Some("p/alpha".into()),
                current_thinking: Some("medium".into()),
                current_thinking_configured: Some("medium".into()),
                model_selector: "p/beta".into(),
                supported_thinking: vec!["medium".into(), "high".into()],
                thinking_level: Some("high".into()),
                ..switch_request()
            };
            begin_terminal_switch(&request, path, &state).unwrap();
            write_bytes("terminal-1", b"draft".to_vec(), &state).unwrap();
            let result = super::perform_terminal_switch(&request, path, &state);
            let error = finalize_switch_result("terminal-1", &state, result.map(|_| (path, ())))
                .unwrap_err();
            assert!(error.recovery.is_some());
            assert_eq!(
                sent.lock().unwrap().as_slice(),
                [super::model_switch_input("p/beta")]
            );
            assert_eq!(
                lock_processes(&state)["terminal-1"]
                    .switch_recovery
                    .as_ref()
                    .unwrap()
                    .buffer,
                b"draft"
            );
            drop(state);
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn early_ready_jsonl_switch_publishes_identity_and_lease_once() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-early-discovery-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("fresh.jsonl");
        let path_string = path.to_string_lossy().into_owned();
        fs::write(
            root.join("apple-terminal-1"),
            format!("/tmp/project\n{path_string}\nfresh\n"),
        )
        .unwrap();
        let state = TerminalState::default();
        let mut process = terminal_process(None, None);
        process.terminal_sessions_dir = root.clone();
        lock_processes(&state).insert("terminal-1".to_owned(), process);
        // No relative input on a scoped launch before the watcher binds a transcript.
        let mut absolute = switch_request();
        assert_eq!(
            begin_terminal_switch(&absolute, &path_string, &state)
                .unwrap_err()
                .code,
            "terminal_switch_thinking_unconfirmed",
        );
        assert!(!lock_processes(&state)["terminal-1"].switch_pending);
        absolute.thinking_level = None;
        absolute.current_model = None;
        absolute.current_thinking = None;
        absolute.current_thinking_configured = None;
        // An absolute model switch only records a pending path.
        begin_terminal_switch(&absolute, &path_string, &state).unwrap();
        assert!(lock_processes(&state)["terminal-1"].resume_path.is_none());
        finalize_switch_result("terminal-1", &state, Ok((path_string.as_str(), ()))).unwrap();
        assert_eq!(
            lock_processes(&state)["terminal-1"]
                .pending_resume_path
                .as_deref(),
            Some(path_string.as_str())
        );
        fs::write(
            &path,
            "{\"type\":\"session\",\"id\":\"fresh-id\",\"cwd\":\"/tmp/project\"}\n",
        )
        .unwrap();
        assert!(begin_terminal_switch(&switch_request(), &path_string, &state).is_err());
        begin_terminal_switch(&absolute, &path_string, &state).unwrap();
        let poll = {
            let _guard = lock_session_files(&state);
            poll_resume_path_locked("terminal-1", &state)
        };
        let ResumePathPoll::Discovered {
            resume_path,
            previous_path,
            session_lease,
            output,
            session,
        } = poll
        else {
            panic!("first ready JSONL must remain discoverable after the switch");
        };
        assert!(lock_processes(&state)["terminal-1"].resume_path.is_none());
        // A concurrent exit-waiter poll must not produce a duplicate event or lease failure.
        {
            let _guard = lock_session_files(&state);
            assert!(matches!(
                poll_resume_path_locked("terminal-1", &state),
                ResumePathPoll::Continue
            ));
        }
        let mut events = Vec::new();
        assert!(publish_discovered_session(
            &state,
            "terminal-1",
            &resume_path,
            &resume_path,
            previous_path.as_deref(),
            &output,
            *session_lease,
            |scope| {
                events.push(PtySessionEvent {
                    title_identity: None,
                    terminal_id: "terminal-1".to_owned(),
                    tool_approval_scope: scope,
                    selector_binding: None,
                    runtime_snapshot_end: session.runtime_snapshot_end,
                    session: *session,
                });
            }
        )
        .is_some());
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].terminal_id, "terminal-1");
        assert_eq!(events[0].session.id, "fresh-id");
        assert_eq!(events[0].session.file_path, path_string);
        let saved_work_origin = super::read_saved_work_file_stamp(&path);
        let processes = lock_processes(&state);
        assert_eq!(
            processes["terminal-1"].resume_path.as_deref(),
            Some(path_string.as_str())
        );
        assert!(processes["terminal-1"].session_lease.is_some());
        assert_eq!(processes["terminal-1"].saved_work_origin, saved_work_origin);
        assert!(processes["terminal-1"].pending_resume_path.is_none());
        drop(processes);
        finalize_switch_result("terminal-1", &state, Ok((path_string.as_str(), ()))).unwrap();
        for force in [false, true] {
            let error = SessionLease::acquire(&path, SessionLeasePurpose::Resume, force)
                .err()
                .unwrap();
            assert!(error.starts_with("[session_lease_active]"));
        }
        {
            let _guard = lock_session_files(&state);
            assert!(matches!(
                poll_resume_path_locked("terminal-1", &state),
                ResumePathPoll::Continue
            ));
        }
        drop(lock_processes(&state).remove("terminal-1"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn first_discovery_does_not_publish_after_close_or_exit() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-discovery-close-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("fresh.jsonl");
        fs::write(
            &path,
            "{\"type\":\"session\",\"id\":\"fresh-id\",\"cwd\":\"/tmp/project\"}\n",
        )
        .unwrap();
        fs::write(
            root.join("apple-terminal-1"),
            format!("/tmp/project\n{}\nfresh\n", path.display()),
        )
        .unwrap();
        for interruption in ["close", "exit_pending", "exited", "replacement"] {
            let state = TerminalState::default();
            let mut process = terminal_process(None, None);
            process.terminal_sessions_dir = root.clone();
            lock_processes(&state).insert("terminal-1".to_owned(), process);
            let poll = {
                let _guard = lock_session_files(&state);
                poll_resume_path_locked("terminal-1", &state)
            };
            let ResumePathPoll::Discovered {
                resume_path,
                previous_path,
                session_lease,
                output,
                ..
            } = poll
            else {
                panic!("discovery should acquire ownership");
            };
            match interruption {
                "close" => drop(lock_processes(&state).remove("terminal-1")),
                "exit_pending" => {
                    lock_processes(&state)
                        .get_mut("terminal-1")
                        .unwrap()
                        .exit_pending = true
                }
                "exited" => lock_processes(&state).get_mut("terminal-1").unwrap().exited = true,
                _ => {
                    drop(
                        lock_processes(&state)
                            .insert("terminal-1".to_owned(), terminal_process(None, None)),
                    );
                }
            }
            let mut publications = 0;
            assert!(publish_discovered_session(
                &state,
                "terminal-1",
                &resume_path,
                &resume_path,
                previous_path.as_deref(),
                &output,
                *session_lease,
                |_| publications += 1
            )
            .is_none());
            assert_eq!(publications, 0);
            let owner = SessionLease::acquire(&path, SessionLeasePurpose::Resume, false).unwrap();
            drop(owner);
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn handoff_keeps_both_leases_until_identity_publication() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-discovery-handoff-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).unwrap();
        let previous = root.join("previous.jsonl");
        let next = root.join("next.jsonl");
        for (path, id) in [(&previous, "previous-id"), (&next, "next-id")] {
            fs::write(
                path,
                format!("{{\"type\":\"session\",\"id\":\"{id}\",\"cwd\":\"/tmp/project\"}}\n"),
            )
            .unwrap();
        }
        fs::write(
            root.join("apple-terminal-1"),
            format!("/tmp/project\n{}\n", next.display()),
        )
        .unwrap();
        let state = TerminalState::default();
        let mut process = terminal_process(Some(previous.to_string_lossy().into_owned()), None);
        process.session_lease =
            Some(SessionLease::acquire(&previous, SessionLeasePurpose::Resume, false).unwrap());
        process.terminal_sessions_dir = root.clone();
        lock_processes(&state).insert("terminal-1".to_owned(), process);
        let poll = {
            let _guard = lock_session_files(&state);
            poll_resume_path_locked("terminal-1", &state)
        };
        let ResumePathPoll::Discovered {
            resume_path,
            previous_path,
            session_lease,
            output,
            session,
        } = poll
        else {
            panic!("handoff must reserve the next session");
        };
        let observed = session_lease.saved_work_origin.clone();
        let substitute = root.join("substitute.jsonl");
        fs::copy(&next, &substitute).unwrap();
        fs::remove_file(&next).unwrap();
        fs::rename(&substitute, &next).unwrap();
        if observed.is_some() {
            let replaced = super::read_saved_work_file_stamp(&next);
            assert!(replaced.is_some());
            assert_ne!(observed, replaced);
        }
        let mut events = Vec::new();
        assert!(publish_discovered_session(
            &state,
            "terminal-1",
            &resume_path,
            &resume_path,
            previous_path.as_deref(),
            &output,
            *session_lease,
            |scope| {
                for path in [&previous, &next] {
                    let error = SessionLease::acquire(path, SessionLeasePurpose::Resume, false)
                        .err()
                        .unwrap();
                    assert!(error.starts_with("[session_lease_active]"));
                }
                events.push(PtySessionEvent {
                    title_identity: None,
                    terminal_id: "terminal-1".to_owned(),
                    tool_approval_scope: scope,
                    selector_binding: None,
                    runtime_snapshot_end: session.runtime_snapshot_end,
                    session: *session,
                });
            }
        )
        .is_some());
        assert_eq!(events.len(), 1);
        assert_ne!(events[0].tool_approval_scope, 0);
        assert_eq!(events[0].session.id, "next-id");
        assert_eq!(
            lock_processes(&state)["terminal-1"].saved_work_origin,
            observed
        );
        let owner = SessionLease::acquire(&previous, SessionLeasePurpose::Resume, false).unwrap();
        drop(owner);
        let error = SessionLease::acquire(&next, SessionLeasePurpose::Resume, false)
            .err()
            .unwrap();
        assert!(error.starts_with("[session_lease_active]"));
        {
            let _guard = lock_session_files(&state);
            assert!(matches!(
                poll_resume_path_locked("terminal-1", &state),
                ResumePathPoll::Continue
            ));
        }
        drop(lock_processes(&state).remove("terminal-1"));
        fs::remove_dir_all(root).unwrap();
    }

    use super::{
        append_switch_input, begin_terminal_switch, breadcrumb_modified,
        breadcrumb_name_for_terminal, build_omp_command, cli_path_arg, decode_terminal_binary,
        discard_switch_input_recovery_from_state, discover_session, drain_output_batches,
        encode_session_dir_name, feed_runtime_lines, finalize_switch_result,
        initial_agent_args_with_config, initial_terminal_args_with_config,
        is_pending_fresh_breadcrumb, lock_processes, lock_session_files, lock_terminal_output,
        model_switch_input, normalize_thinking_level, output_event_name, pending_fresh_switch_plan,
        poll_resume_path_locked, poll_runtime_file, publish_discovered_session, read_runtime_tail,
        receive_ready_output_batch, receive_timed_output_batch, recover_runtime_cursor,
        resolve_resume_path_for_current, run_output_pipeline, runtime_event_for_emit,
        runtime_event_from_line, send_switch_input_recovery_blocking, session_title_for_emit,
        session_title_from_line, spawn_terminal_writer, thinking_cycle, validate_switch_request,
        validated_resume_path, write_bytes, PtyExitEvent, PtyRuntimeEventKind, PtySessionEvent,
        ResumePathPoll, RuntimeRecovery, RuntimeWatchCursor, SessionDiscovery, SessionLease,
        SessionLeasePurpose, SessionRuntimeState, SwitchInputRecoveryRequest,
        SwitchInputRecoveryState, SwitchRequest, TerminalAttachmentRequest, TerminalOutputState,
        TerminalProcess, TerminalState, BREADCRUMB_FILE_PREFIX, MAX_REPLAY_OUTPUT,
        MAX_RUNTIME_EVENT_LINE, MAX_SWITCH_INPUT_BUFFER, OMP_THINKING_CYCLE_ESC,
        PTY_OUTPUT_BATCH_INTERVAL, PTY_OUTPUT_BATCH_LIMIT,
    };
    use super::{native_pty_system, CommandBuilder, PtySize};
    #[cfg(windows)]
    use super::{RuntimeFileIdentity, WindowsJobObject};
    #[cfg(windows)]
    use std::time::Instant;
    use std::{
        cell::RefCell,
        collections::HashMap,
        ffi::OsStr,
        fs,
        io::{self, Seek, SeekFrom, Write},
        path::{Path, PathBuf},
        sync::{mpsc, Arc, Mutex},
        thread,
        time::{Duration, SystemTime, UNIX_EPOCH},
    };

    #[cfg(windows)]
    struct ProcessFixture {
        child: Option<std::process::Child>,
    }

    #[cfg(windows)]
    impl ProcessFixture {
        fn new(child: std::process::Child) -> Self {
            Self { child: Some(child) }
        }

        fn id(&self) -> u32 {
            self.child
                .as_ref()
                .expect("fixture child should exist")
                .id()
        }

        fn raw_handle(&self) -> std::os::windows::io::RawHandle {
            use std::os::windows::io::AsRawHandle;
            self.child
                .as_ref()
                .expect("fixture child should exist")
                .as_raw_handle()
        }

        fn try_wait(&mut self) -> io::Result<Option<std::process::ExitStatus>> {
            self.child
                .as_mut()
                .expect("fixture child should exist")
                .try_wait()
        }

        fn wait(&mut self) -> io::Result<std::process::ExitStatus> {
            let result = self
                .child
                .as_mut()
                .expect("fixture child should exist")
                .wait();
            if result.is_ok() {
                self.child = None;
            }
            result
        }
    }

    #[cfg(windows)]
    impl Drop for ProcessFixture {
        fn drop(&mut self) {
            let Some(mut child) = self.child.take() else {
                return;
            };
            if !matches!(child.try_wait(), Ok(Some(_))) {
                let _ = child.kill();
            }
            let _ = child.wait();
        }
    }

    #[cfg(windows)]
    struct PtyChildFixture {
        child: Option<Box<dyn portable_pty::Child + Send + Sync>>,
        killer: Box<dyn portable_pty::ChildKiller + Send + Sync>,
    }

    #[cfg(windows)]
    impl PtyChildFixture {
        fn new(child: Box<dyn portable_pty::Child + Send + Sync>) -> Self {
            let killer = child.clone_killer();
            Self {
                child: Some(child),
                killer,
            }
        }

        fn clone_killer(&self) -> Box<dyn portable_pty::ChildKiller + Send + Sync> {
            self.child
                .as_ref()
                .expect("fixture child should exist")
                .clone_killer()
        }

        fn try_wait(&mut self) -> io::Result<Option<portable_pty::ExitStatus>> {
            self.child
                .as_mut()
                .expect("fixture child should exist")
                .try_wait()
        }

        fn wait(&mut self) -> io::Result<portable_pty::ExitStatus> {
            let result = self
                .child
                .as_mut()
                .expect("fixture child should exist")
                .wait();
            if result.is_ok() {
                self.child = None;
            }
            result
        }
    }

    #[cfg(windows)]
    impl Drop for PtyChildFixture {
        fn drop(&mut self) {
            let Some(mut child) = self.child.take() else {
                return;
            };
            if !matches!(child.try_wait(), Ok(Some(_))) {
                let _ = self.killer.kill();
            }
            let _ = child.wait();
        }
    }

    fn switch_request() -> SwitchRequest {
        SwitchRequest {
            terminal_id: "terminal-1".to_owned(),
            expected_scope: 0,
            expected_generation: 0,
            model_selector: "provider/model".to_owned(),
            thinking_level: Some("max".to_owned()),
            supported_thinking: vec!["low".to_owned(), "xhigh".to_owned(), "max".to_owned()],
            current_model: Some("provider/old".to_owned()),
            current_thinking: Some("xhigh".to_owned()),
            current_thinking_configured: Some("xhigh".to_owned()),
            current_thinking_reset: false,
        }
    }

    #[test]
    fn resumed_watcher_reads_only_selectors_appended_between_spawn_and_attach_once() {
        let nonce = super::OffsetDateTime::now_utc().unix_timestamp_nanos();
        let path =
            std::env::temp_dir().join(format!("omp-resume-{}-{nonce}.jsonl", std::process::id()));
        fs::write(
            &path,
            b"{\"type\":\"model_change\",\"model\":\"old/model\"}\n",
        )
        .unwrap();
        let captured = RuntimeWatchCursor::capture(fs::File::open(&path).unwrap()).unwrap();
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        let model = br#"{"type":"model_change","model":"live/model"}"#;
        let level = br#"{"type":"thinking_level_change","thinkingLevel":"high"}"#;
        for row in [model.as_slice(), level.as_slice()] {
            file.write_all(row).unwrap();
            file.write_all(b"\n").unwrap();
        }
        let mut cursor = RuntimeWatchCursor::read_baseline(captured, None, None).unwrap();
        let mut lines = Vec::new();
        for _ in 0..2 {
            poll_runtime_file(
                &path,
                &mut cursor,
                || panic!("unexpected reset"),
                |line| lines.push(line.to_vec()),
            );
        }
        assert_eq!(lines, [model.as_slice(), level.as_slice()]);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn watcher_baseline_distinguishes_new_activation_from_an_old_unresolved_approval() {
        let nonce = super::OffsetDateTime::now_utc().unix_timestamp_nanos();
        let path =
            std::env::temp_dir().join(format!("omp-approval-{}-{nonce}.jsonl", std::process::id()));
        let launch =
            super::OffsetDateTime::parse("2026-11-30T16:06:42.200Z", &super::Rfc3339).unwrap();
        let old = r#"{"type":"custom","customType":"session_activation","timestamp":"2026-11-29T16:06:42.335Z"}
{"type":"custom","customType":"tool_approval_requested","data":{"toolCallId":"old","requestedAt":"2026-11-29T16:06:42.437Z"}}
"#;
        let new = r#"{"type":"custom","customType":"session_activation","timestamp":"2026-11-30T16:06:42.335Z"}
{"type":"custom","customType":"tool_approval_requested","data":{"toolCallId":"fresh","requestedAt":"2026-11-30T16:06:42.437Z"}}
"#;
        let mut approvals = super::RuntimeApprovals::new(launch);
        fs::write(&path, old).unwrap();
        let cursor = RuntimeWatchCursor::at_end(&path, Some(&mut approvals));
        assert!(cursor.initialized);
        assert!(!approvals.waiting());
        fs::write(&path, format!("{old}{new}")).unwrap();
        let cursor = RuntimeWatchCursor::at_end(&path, Some(&mut approvals));
        assert!(cursor.initialized);
        assert!(approvals.waiting());
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn approval_poll_recovers_first_attach_transient_loss_and_replacement() {
        let nonce = super::OffsetDateTime::now_utc().unix_timestamp_nanos();
        let directory =
            std::env::temp_dir().join(format!("omp-approval-poll-{}-{nonce}", std::process::id()));
        fs::create_dir(&directory).unwrap();
        let path = directory.join("active.jsonl");
        let held = directory.join("held.jsonl");
        let launch =
            super::OffsetDateTime::parse("2026-11-30T16:06:42.200Z", &super::Rfc3339).unwrap();
        let mut tracker = super::RuntimeApprovals::new(launch);
        let mut cursor = RuntimeWatchCursor::default();
        let poll = |cursor: &mut RuntimeWatchCursor, tracker: &mut super::RuntimeApprovals| {
            super::poll_runtime_file_with_approvals(
                &path,
                cursor,
                Some(tracker),
                || {},
                |_, _, _| {},
            )
        };
        assert!(!poll(&mut cursor, &mut tracker));
        let activation = r#"{"type":"custom","customType":"session_activation","timestamp":"2026-11-30T16:06:42.335Z"}
"#;
        let request = r#"{"type":"custom","customType":"tool_approval_requested","timestamp":"2026-11-30T16:06:42.437Z","data":{"toolCallId":"first","requestedAt":"2026-11-30T16:06:42.437Z"}}
"#;
        let resolved = r#"{"type":"custom","customType":"tool_approval_resolved","timestamp":"2026-11-30T16:07:00.000Z","data":{"toolCallId":"first","approved":false}}
"#;
        fs::write(&path, format!("{activation}{request}")).unwrap();
        assert!(poll(&mut cursor, &mut tracker) && tracker.waiting());
        fs::rename(&path, &held).unwrap();
        assert!(!poll(&mut cursor, &mut tracker));
        {
            use std::io::Write;
            let mut file = fs::OpenOptions::new().append(true).open(&held).unwrap();
            file.write_all(resolved.as_bytes()).unwrap();
        }
        fs::rename(&held, &path).unwrap();
        assert!(poll(&mut cursor, &mut tracker) && !tracker.waiting());
        fs::rename(&path, &held).unwrap();
        let next = request
            .replace("first", "second")
            .replace("16:06:42.437Z", "16:07:01.100Z");
        fs::write(&path, format!("{activation}{request}{resolved}{next}")).unwrap();
        assert!(poll(&mut cursor, &mut tracker) && tracker.waiting());
        {
            use std::io::Write;
            let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
            file.write_all(resolved.replace("first", "second").as_bytes())
                .unwrap();
        }
        assert!(poll(&mut cursor, &mut tracker) && !tracker.waiting());
        drop(cursor);
        fs::remove_dir_all(directory).unwrap();
    }

    fn terminal_process(
        resume_path: Option<String>,
        writer: Option<Box<dyn Write + Send>>,
    ) -> TerminalProcess {
        TerminalProcess {
            master: None,
            writer: writer.map(|writer| {
                spawn_terminal_writer(
                    "test",
                    writer,
                    #[cfg(windows)]
                    None,
                    |_| {},
                )
                .expect("test PTY writer should start")
            }),
            killer: None,
            process_id: Some(7),
            launched_at: super::OffsetDateTime::UNIX_EPOCH,
            tool_approval_scope: 0,
            scoped_selection: true,
            control: super::SessionControl::Legacy,
            selection_invalidated: false,
            selector_generation: 0,
            temporary_model: false,
            switch_origin: None,
            cwd: "/tmp/project".to_owned(),
            effort_renderer_path: resume_path.clone(),
            resume_path,
            pending_resume_path: None,
            discovery_pending: false,
            session_lease: None,
            saved_work_origin: None,
            terminal_sessions_dir: PathBuf::new(),
            breadcrumb_snapshot: HashMap::new(),
            breadcrumb_name: "apple-terminal-1".to_owned(),
            output: Arc::new(Mutex::new(TerminalOutputState::new(7))),
            exit_pending: false,
            wait_returned: false,
            saved_stop_requested: false,
            exited: false,
            exit_code: None,
            exit_success: false,
            exit_error: None,
            thinking: false,
            restartable: true,
            switch_pending: false,
            switch_input_buffer: Vec::new(),
            switch_input_overflow_notified: false,
            exit_waiter: None,
            switch_generation: 0,
            switch_recovery: None,

            #[cfg(windows)]
            _containment: super::WindowsJobObject::new()
                .expect("test Windows Job Object should initialize"),
        }
    }
    #[test]
    fn attach_detach_reattach_replays_only_unseen_output_and_exit_state() {
        let mut process = terminal_process(None, None);
        let first = {
            let mut output = lock_terminal_output(&process.output);
            assert_eq!(output.record(b"first"), Some((7, 1, false)));
            output
                .attach(&TerminalAttachmentRequest {
                    terminal_id: "terminal-1".to_owned(),
                    attachment_id: "view-1".to_owned(),
                    generation: None,
                    after_seq: None,
                })
                .expect("first view should attach")
        };
        assert!(first.baseline_reset);
        assert_eq!(first.snapshot.data, b"first");
        assert_eq!(first.snapshot.first_seq, Some(1));
        assert_eq!(first.snapshot.last_seq, Some(1));

        {
            let mut output = lock_terminal_output(&process.output);
            output.detach("view-1");
            assert!(output.attachment_id.is_none());
            assert_eq!(output.record(b"second"), Some((7, 2, false)));
        }
        process.exited = true;
        process.exit_code = Some(0);
        process.exit_success = true;
        let second = lock_terminal_output(&process.output)
            .attach(&TerminalAttachmentRequest {
                terminal_id: "terminal-1".to_owned(),
                attachment_id: "view-2".to_owned(),
                generation: Some(7),
                after_seq: Some(1),
            })
            .expect("replacement view should reattach");
        assert!(!second.baseline_reset);
        assert_eq!(second.snapshot.data, b"second");
        assert_eq!(second.snapshot.first_seq, Some(2));
        assert_eq!(second.snapshot.last_seq, Some(2));
        assert!(process.exited);
        assert_eq!(process.exit_code, Some(0));
        assert!(process.exit_success);
    }

    #[test]
    fn stale_detach_cannot_disconnect_newer_attachment() {
        let process = terminal_process(None, None);
        let mut output = lock_terminal_output(&process.output);
        output
            .attach(&TerminalAttachmentRequest {
                terminal_id: "terminal-1".to_owned(),
                attachment_id: "old-view".to_owned(),
                generation: None,
                after_seq: None,
            })
            .expect("old view should attach");
        output
            .attach(&TerminalAttachmentRequest {
                terminal_id: "terminal-1".to_owned(),
                attachment_id: "new-view".to_owned(),
                generation: Some(7),
                after_seq: Some(0),
            })
            .expect("new view should atomically replace old view");
        output.detach("old-view");
        assert_eq!(output.attachment_id.as_deref(), Some("new-view"));
        output.detach("new-view");
        assert!(output.attachment_id.is_none());
    }

    #[test]
    fn bounded_replay_marks_partial_batch_truncation() {
        let process = terminal_process(None, None);
        let oversized = vec![b'x'; MAX_REPLAY_OUTPUT + 37];
        let mut output = lock_terminal_output(&process.output);
        assert_eq!(output.record(&oversized), Some((7, 1, false)));
        let attachment = output
            .attach(&TerminalAttachmentRequest {
                terminal_id: "terminal-1".to_owned(),
                attachment_id: "view".to_owned(),
                generation: Some(7),
                after_seq: Some(0),
            })
            .expect("view should attach after overflow");
        assert_eq!(attachment.snapshot.data.len(), MAX_REPLAY_OUTPUT);
        assert!(attachment.snapshot.truncated);
        assert_eq!(attachment.snapshot.dropped_bytes, 37);
        assert_eq!(attachment.snapshot.first_seq, Some(1));
        assert_eq!(attachment.snapshot.last_seq, Some(1));
    }

    fn terminal_capture_fixture_root() -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "omp-terminal-capture-{}-{:016x}",
            std::process::id(),
            rand::random::<u64>()
        ));
        fs::create_dir(&root).expect("exclusive fixture directory should be creatable");
        root
    }

    #[test]
    fn terminal_capture_preserves_private_raw_replay_across_concurrent_collisions() {
        let root = terminal_capture_fixture_root();
        let terminal_id = "terminal/../../synthetic";
        let captured_at = super::OffsetDateTime::from_unix_timestamp(1_800_000_000).unwrap();
        let captures = root.join("captures");
        let collision = captures.join(format!(
            "omp-pty-{}-{}",
            super::capture_file_component(terminal_id),
            captured_at.unix_timestamp()
        ));
        fs::create_dir_all(&collision).unwrap();
        let sentinel = collision.join("foreign.bin");
        fs::write(&sentinel, b"not this capture").unwrap();

        let mut replay = super::OutputReplay::default();
        let mut raw = vec![0xff; MAX_REPLAY_OUTPUT + 37];
        let ending = b"\0\x1b[31mAuthorization: synthetic-only\x1b[0m\r\n";
        let start = raw.len() - ending.len();
        raw[start..].copy_from_slice(ending);
        replay.push(11, &raw);
        let snapshot = replay.snapshot(None, true);
        // No diagnostics initialization; all workers use the very same second.
        let saved = thread::scope(|scope| {
            let workers: Vec<_> = (0..4)
                .map(|_| {
                    scope.spawn(|| {
                        super::save_terminal_capture_files(
                            &root,
                            terminal_id,
                            &snapshot,
                            captured_at,
                        )
                        .expect("concurrent capture should succeed")
                    })
                })
                .collect();
            workers
                .into_iter()
                .map(|worker| worker.join().unwrap())
                .collect::<Vec<_>>()
        });
        let unique: std::collections::HashSet<_> = saved.iter().map(|item| &item.path).collect();
        assert_eq!(unique.len(), saved.len());
        assert_eq!(fs::read(&sentinel).unwrap(), b"not this capture");
        assert_eq!(fs::read_dir(&collision).unwrap().count(), 1);
        assert_eq!(fs::read_dir(&captures).unwrap().count(), saved.len() + 1);
        for capture in saved {
            let path = std::path::Path::new(&capture.path);
            let metadata_path = std::path::Path::new(&capture.metadata_path);
            let directory = path.parent().unwrap();
            assert_eq!(metadata_path.parent(), Some(directory));
            assert_eq!(directory.parent(), Some(captures.as_path()));
            assert_eq!(fs::read_dir(directory).unwrap().count(), 2);
            assert_eq!(fs::read(path).unwrap(), raw[37..]);
            assert_eq!(capture.bytes, MAX_REPLAY_OUTPUT);
            assert_eq!(capture.first_seq, Some(11));
            assert_eq!(capture.last_seq, Some(11));
            assert!(capture.truncated);
            assert_eq!(capture.dropped_bytes, 37);
            let metadata: serde_json::Value =
                serde_json::from_slice(&fs::read(metadata_path).unwrap()).unwrap();
            let returned = serde_json::to_value(&capture).unwrap();
            for key in ["bytes", "firstSeq", "lastSeq", "truncated", "droppedBytes"] {
                assert_eq!(metadata[key], returned[key]);
            }
            assert_eq!(metadata["terminalId"], terminal_id);
            assert_eq!(metadata["replayWindowBytes"], MAX_REPLAY_OUTPUT);
            assert_eq!(
                metadata["capturedAt"],
                captured_at.format(&super::Rfc3339).unwrap()
            );
            for private_path in [
                root.as_path(),
                captures.as_path(),
                directory,
                path,
                metadata_path,
            ] {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let metadata = fs::metadata(private_path).unwrap();
                    assert_eq!(
                        metadata.permissions().mode() & 0o777,
                        if metadata.is_dir() { 0o700 } else { 0o600 }
                    );
                }
                #[cfg(windows)]
                assert_eq!(
                    crate::sessions::windows_private_acl_summary(private_path).unwrap(),
                    (true, 3, true, true, true)
                );
            }
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn terminal_capture_metadata_failure_removes_only_its_owned_directory() {
        let root = terminal_capture_fixture_root();
        let foreign = root.join("foreign.bin");
        fs::write(&foreign, b"keep me").unwrap();
        let owned = super::create_terminal_capture_directory(&root, "owned").unwrap();
        // A real filesystem type failure on the second private atomic write,
        // after output.bin has already been installed successfully.
        fs::create_dir(owned.join("metadata.json")).unwrap();
        let mut replay = super::OutputReplay::default();
        replay.push(1, b"\0\xff\x1b[0m");
        let error =
            super::write_terminal_capture_files(&owned, &replay.snapshot(None, true), b"{}")
                .expect_err("metadata destination directory must fail closed");
        assert!(error.contains("metadata.json"));
        assert!(!owned.exists());
        assert_eq!(fs::read(&foreign).unwrap(), b"keep me");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn terminal_capture_rejects_a_non_directory_capture_root_without_removing_it() {
        let root = terminal_capture_fixture_root();
        let obstacle = root.join("captures");
        fs::write(&obstacle, b"keep me").unwrap();
        let snapshot = super::OutputReplay::default().snapshot(None, true);
        assert!(super::save_terminal_capture_files(
            &root,
            "synthetic",
            &snapshot,
            super::OffsetDateTime::now_utc(),
        )
        .is_err());
        assert_eq!(fs::read(&obstacle).unwrap(), b"keep me");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn terminal_capture_rejects_a_symlink_capture_root_before_writing_raw_bytes() {
        use std::os::unix::{fs::symlink, fs::PermissionsExt};

        let root = terminal_capture_fixture_root();
        let foreign = terminal_capture_fixture_root();
        fs::set_permissions(&foreign, fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(foreign.join("sentinel"), b"keep me").unwrap();
        symlink(&foreign, root.join("captures")).unwrap();
        let mut replay = super::OutputReplay::default();
        replay.push(1, b"synthetic raw output");
        assert!(super::save_terminal_capture_files(
            &root,
            "synthetic",
            &replay.snapshot(None, true),
            super::OffsetDateTime::now_utc(),
        )
        .is_err());
        assert_eq!(fs::read_dir(&foreign).unwrap().count(), 1);
        assert_eq!(fs::read(foreign.join("sentinel")).unwrap(), b"keep me");
        assert_eq!(
            fs::metadata(&foreign).unwrap().permissions().mode() & 0o777,
            0o755
        );
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(foreign).unwrap();
    }

    #[test]
    fn attachment_rejects_future_sequence_baseline() {
        let process = terminal_process(None, None);
        let error = lock_terminal_output(&process.output)
            .attach(&TerminalAttachmentRequest {
                terminal_id: "terminal-1".to_owned(),
                attachment_id: "view".to_owned(),
                generation: Some(7),
                after_seq: Some(1),
            })
            .err()
            .expect("future sequence must be rejected");
        assert!(error.starts_with("[terminal_sequence_invalid] "));
    }

    struct ScriptedPtyReader {
        reads: std::vec::IntoIter<io::Result<Vec<u8>>>,
        calls: usize,
    }

    impl io::Read for ScriptedPtyReader {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            self.calls += 1;
            let bytes = self.reads.next().expect("unexpected read")?;
            assert!(bytes.len() <= buffer.len());
            buffer[..bytes.len()].copy_from_slice(&bytes);
            Ok(bytes.len())
        }
    }

    #[test]
    fn terminal_reader_retries_interruptions_without_losing_output() {
        let mut reader = ScriptedPtyReader {
            reads: vec![
                Err(io::ErrorKind::Interrupted.into()),
                Ok(vec![0xf0, 0x9f]),
                Err(io::ErrorKind::Interrupted.into()),
                Err(io::ErrorKind::Interrupted.into()),
                Ok(vec![0x99, 0x82, b'\n']),
                Ok(Vec::new()),
            ]
            .into_iter(),
            calls: 0,
        };
        let mut buffer = [0_u8; 8192];
        let mut output = Vec::new();
        loop {
            let read = super::read_terminal_chunk(&mut reader, &mut buffer).unwrap();
            if read == 0 {
                break;
            }
            output.extend_from_slice(&buffer[..read]);
        }
        assert_eq!(output, [0xf0, 0x9f, 0x99, 0x82, b'\n']);
        assert_eq!(reader.calls, 6);
    }

    #[test]
    fn terminal_reader_preserves_immediate_eof() {
        let mut reader = ScriptedPtyReader {
            reads: vec![Ok(Vec::new()), Ok(b"not read".to_vec())].into_iter(),
            calls: 0,
        };
        assert_eq!(
            super::read_terminal_chunk(&mut reader, &mut [0_u8; 32]).unwrap(),
            0
        );
        assert_eq!(reader.calls, 1);
        assert_eq!(reader.reads.len(), 1);
    }

    #[test]
    fn terminal_reader_preserves_eof_after_interruption() {
        let mut reader = ScriptedPtyReader {
            reads: vec![Err(io::ErrorKind::Interrupted.into()), Ok(Vec::new())].into_iter(),
            calls: 0,
        };
        assert_eq!(
            super::read_terminal_chunk(&mut reader, &mut [0_u8; 32]).unwrap(),
            0
        );
        assert_eq!(reader.calls, 2);
    }

    #[test]
    fn terminal_reader_returns_other_errors_without_retrying() {
        for kind in [
            io::ErrorKind::BrokenPipe,
            io::ErrorKind::WouldBlock,
            io::ErrorKind::UnexpectedEof,
            io::ErrorKind::TimedOut,
            io::ErrorKind::Other,
        ] {
            let mut reader = ScriptedPtyReader {
                reads: vec![
                    Ok(b"before".to_vec()),
                    Err(io::ErrorKind::Interrupted.into()),
                    Err(io::Error::new(kind, "synthetic read failure")),
                    Ok(b"not read".to_vec()),
                ]
                .into_iter(),
                calls: 0,
            };
            let mut buffer = [0_u8; 32];
            assert_eq!(
                super::read_terminal_chunk(&mut reader, &mut buffer).unwrap(),
                6
            );
            assert_eq!(&buffer[..6], b"before");
            let error = super::read_terminal_chunk(&mut reader, &mut buffer).unwrap_err();
            assert_eq!(error.kind(), kind);
            assert_eq!(error.to_string(), "synthetic read failure");
            assert_eq!(reader.calls, 3);
            assert_eq!(reader.reads.len(), 1);
        }
    }

    struct BlockingWriter {
        started: Option<mpsc::SyncSender<()>>,
        release: mpsc::Receiver<()>,
    }

    impl Write for BlockingWriter {
        fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
            if let Some(started) = self.started.take() {
                let _ = started.send(());
            }
            self.release
                .recv()
                .map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "writer released"))?;
            Ok(buffer.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    struct RecordingWriter {
        bytes: Arc<Mutex<Vec<u8>>>,
    }

    impl Write for RecordingWriter {
        fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
            self.bytes
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .extend_from_slice(buffer);
            Ok(buffer.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    struct FailingWriter;

    impl Write for FailingWriter {
        fn write(&mut self, _buffer: &[u8]) -> io::Result<usize> {
            Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "injected writer failure",
            ))
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    fn switching_state(writer: Box<dyn Write + Send>, buffered: &[u8]) -> TerminalState {
        let state = TerminalState::default();
        let mut process = terminal_process(None, Some(writer));
        process.switch_origin = Some((0, 0));
        process.switch_pending = true;
        process.switch_generation = 1;
        process.switch_input_buffer = buffered.to_vec();
        lock_processes(&state).insert("terminal-1".to_owned(), process);
        state
    }

    fn recovery_request(state: &TerminalState) -> SwitchInputRecoveryRequest {
        let processes = lock_processes(state);
        let recovery = processes
            .get("terminal-1")
            .and_then(|process| process.switch_recovery.as_ref())
            .expect("recovery should exist");
        SwitchInputRecoveryRequest {
            terminal_id: "terminal-1".to_owned(),
            generation: recovery.generation,
            token: recovery.token.clone(),
        }
    }

    #[test]
    fn switch_wire_bytes_match_omp_contract() {
        assert_eq!(
            model_switch_input("provider/model"),
            b"\x1bpprovider/model\r"
        );
        assert_eq!(OMP_THINKING_CYCLE_ESC, b"\x1b[Z");
    }

    #[test]
    fn pending_fresh_switch_does_not_infer_off_from_unknown_effort() {
        let mut request = switch_request();
        request.current_model = None;
        request.current_thinking = None;
        request.current_thinking_configured = None;
        assert_eq!(
            pending_fresh_switch_plan(&request).unwrap_err(),
            super::SWITCH_THINKING_UNCONFIRMED
        );
        for pending in [false, true] {
            assert!(super::switch_needs_confirmed_thinking(&request, pending));
        }
        request.thinking_level = None;
        let (input, response) = pending_fresh_switch_plan(&request).unwrap();
        assert_eq!(input, b"\x1bpprovider/model\r");
        assert!(response.thinking_level.is_none());
        assert!(response.verified_through.is_none());
    }

    #[test]
    fn pending_fresh_switch_uses_live_controls_without_a_session_file() {
        let (input, runtime) =
            pending_fresh_switch_plan(&switch_request()).expect("fresh switch should be planned");

        assert_eq!(input, b"\x1bpprovider/model\r\x1b[Z");
        assert_eq!(runtime.model, "provider/model");
        assert_eq!(runtime.thinking_level.as_deref(), Some("max"));
        assert_eq!(runtime.configured_thinking_level.as_deref(), Some("max"));
        assert!(runtime.session_path.is_none());
        assert!(runtime.verified_through.is_none());
    }

    #[test]
    fn unsupported_persistent_requires_a_confirmable_switch() {
        let mut request = switch_request();
        request.current_thinking_configured = Some("persistent".to_owned());
        request.thinking_level = None;
        assert!(super::switch_needs_confirmed_thinking(&request, true));
        assert!(!super::switch_needs_confirmed_thinking(&request, false));

        request.current_model = None;
        assert!(super::switch_needs_confirmed_thinking(&request, false));
        request.supported_thinking.push("persistent".to_owned());
        assert!(super::switch_needs_confirmed_thinking(&request, false));

        request.current_model = Some("provider/old".to_owned());
        assert!(!super::switch_needs_confirmed_thinking(&request, true));
        assert!(!super::switch_needs_confirmed_thinking(&request, false));

        request.current_thinking_configured = None;
        request.current_thinking = None;
        request.current_thinking_reset = true;
        assert!(!super::switch_needs_confirmed_thinking(&request, false));
        request.thinking_level = Some("low".to_owned());
        assert!(super::switch_needs_confirmed_thinking(&request, false));
        request.current_thinking_reset = false;
        assert!(super::switch_needs_confirmed_thinking(&request, false));
    }

    #[test]
    fn output_leading_batch_preserves_ready_chunk_order() {
        let (sender, receiver) = mpsc::sync_channel(4);
        sender.send(b"-second".to_vec()).expect("second chunk");
        sender.send(b"-third".to_vec()).expect("third chunk");

        assert_eq!(
            receive_ready_output_batch(&receiver, b"first".to_vec()),
            b"first-second-third"
        );
    }

    #[test]
    fn output_timed_batch_flushes_at_size_limit() {
        let (sender, receiver) = mpsc::sync_channel(8);
        let chunk_size = PTY_OUTPUT_BATCH_LIMIT / 8;
        for byte in 1_u8..8 {
            sender
                .send(vec![byte; chunk_size])
                .expect("queued output chunk");
        }

        let batch =
            receive_timed_output_batch(&receiver, vec![0; chunk_size], PTY_OUTPUT_BATCH_INTERVAL);
        assert_eq!(batch.len(), PTY_OUTPUT_BATCH_LIMIT);
        assert_eq!(batch[0], 0);
        assert_eq!(batch[chunk_size], 1);
        assert_eq!(batch[PTY_OUTPUT_BATCH_LIMIT - 1], 7);
    }

    #[test]
    fn output_pipeline_forwards_leading_chunk_before_batch_window() {
        let (output_sender, output_receiver) = mpsc::sync_channel(1);
        let (_exit_sender, exit_receiver) = mpsc::sync_channel(1);
        let (forwarded_sender, forwarded_receiver) = mpsc::sync_channel(1);

        let pipeline = thread::spawn(move || {
            let _ = drain_output_batches(
                &output_receiver,
                &exit_receiver,
                Duration::from_secs(30),
                |batch| {
                    forwarded_sender
                        .send(batch.to_vec())
                        .expect("forward leading output")
                },
            );
        });

        output_sender
            .send(b"leading".to_vec())
            .expect("queue leading output");
        assert_eq!(
            forwarded_receiver
                .recv_timeout(Duration::from_secs(1))
                .expect("leading output must not wait for the trailing batch window"),
            b"leading"
        );

        drop(output_sender);
        pipeline.join().expect("join output pipeline");
    }

    #[test]
    fn output_pipeline_emits_exit_after_queued_output() {
        let (output_sender, output_receiver) = mpsc::sync_channel(4);
        let (exit_sender, exit_receiver) = mpsc::sync_channel(1);
        exit_sender
            .send(PtyExitEvent {
                terminal_id: "terminal-1".to_owned(),
                exit_code: Some(0),
                success: true,
                error: None,
                output_truncated: false,
            })
            .expect("queued exit");
        output_sender.send(b"first".to_vec()).expect("first output");
        output_sender
            .send(b"-second".to_vec())
            .expect("second output");
        drop(output_sender);
        drop(exit_sender);

        let events = RefCell::new(Vec::new());
        run_output_pipeline(
            output_receiver,
            exit_receiver,
            Duration::from_millis(50),
            |batch| {
                events
                    .borrow_mut()
                    .push(format!("output:{}", String::from_utf8_lossy(batch)))
            },
            |event| events.borrow_mut().push(format!("exit:{}", event.success)),
        );

        assert_eq!(
            events.into_inner(),
            vec!["output:first-second", "exit:true"]
        );
    }

    #[test]
    fn output_pipeline_bounds_exit_when_output_stays_connected() {
        let (output_sender, output_receiver) = mpsc::sync_channel(4);
        let (exit_sender, exit_receiver) = mpsc::sync_channel(1);
        let (event_sender, event_receiver) = mpsc::channel();
        exit_sender
            .send(PtyExitEvent {
                terminal_id: "terminal-1".to_owned(),
                exit_code: Some(0),
                success: true,
                error: None,
                output_truncated: false,
            })
            .expect("queued exit");
        output_sender.send(Vec::new()).expect("exit wake-up");

        let pipeline = thread::spawn(move || {
            run_output_pipeline(
                output_receiver,
                exit_receiver,
                Duration::from_millis(20),
                |_| {},
                move |event| event_sender.send(event).expect("forwarded exit"),
            )
        });

        let event = event_receiver
            .recv_timeout(Duration::from_secs(1))
            .expect("exit must be bounded when PTY output remains connected");
        pipeline.join().expect("output pipeline");

        assert!(!event.success);
        assert!(event.output_truncated);
        assert_eq!(event.exit_code, Some(0));
        assert!(output_sender.send(b"late".to_vec()).is_err());
        drop(exit_sender);
    }

    #[test]
    fn output_timeout_preserves_process_failure_and_exit_code() {
        let (output_sender, output_receiver) = mpsc::sync_channel(1);
        let (exit_sender, exit_receiver) = mpsc::sync_channel(1);
        exit_sender
            .send(PtyExitEvent {
                terminal_id: "terminal-1".to_owned(),
                exit_code: Some(7),
                success: false,
                error: Some("synthetic process failure".to_owned()),
                output_truncated: false,
            })
            .expect("queued exit");
        output_sender.send(Vec::new()).expect("exit wake-up");

        let mut observed = None;
        run_output_pipeline(
            output_receiver,
            exit_receiver,
            Duration::ZERO,
            |_| panic!("the wake-up is not output"),
            |event| observed = Some(event),
        );

        let event = observed.expect("timeout must finalize the exit");
        assert_eq!(event.exit_code, Some(7));
        assert!(!event.success);
        assert!(event.output_truncated);
        assert!(event
            .error
            .as_deref()
            .is_some_and(|error| error.contains("synthetic process failure")));
        assert!(output_sender.send(b"late".to_vec()).is_err());
    }

    #[test]
    fn blocked_terminal_writer_does_not_block_ipc_or_process_registry() {
        let state = Arc::new(TerminalState::default());
        let (started_sender, started_receiver) = mpsc::sync_channel(1);
        let (release_sender, release_receiver) = mpsc::sync_channel(1);
        lock_processes(&state).insert(
            "terminal-1".to_owned(),
            terminal_process(
                None,
                Some(Box::new(BlockingWriter {
                    started: Some(started_sender),
                    release: release_receiver,
                })),
            ),
        );

        let writer_state = state.clone();
        let (write_result_sender, write_result_receiver) = mpsc::sync_channel(1);
        thread::spawn(move || {
            let _ = write_result_sender.send(write_bytes(
                "terminal-1",
                b"input".to_vec(),
                &writer_state,
            ));
        });
        started_receiver
            .recv_timeout(Duration::from_secs(1))
            .expect("writer should receive queued input");
        write_result_receiver
            .recv_timeout(Duration::from_secs(1))
            .expect("IPC write should return after queueing")
            .expect("input should be queued");

        let probe_state = state.clone();
        let (probe_sender, probe_receiver) = mpsc::sync_channel(1);
        thread::spawn(move || {
            let _ = probe_sender.send(probe_state.resource_processes());
        });
        assert_eq!(
            probe_receiver
                .recv_timeout(Duration::from_secs(1))
                .expect("another terminal operation must not wait for the blocked writer"),
            vec![("terminal-1".to_owned(), 7)]
        );

        release_sender.send(()).expect("release blocked writer");
    }

    #[cfg(windows)]
    #[test]
    fn conpty_close_cancels_a_blocked_writer_after_kill() {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("ConPTY fixture should open");
        let mut command = CommandBuilder::new("powershell.exe");
        command.args(["-NoProfile", "-Command", "Start-Sleep -Seconds 30"]);
        let child = pair
            .slave
            .spawn_command(command)
            .expect("sleeping child should start");
        let mut child = PtyChildFixture::new(child);
        let mut killer = child.clone_killer();
        let raw_writer = pair.master.take_writer().expect("PTY writer should open");
        drop(pair.slave);
        let writer = spawn_terminal_writer("conpty-cancel-test", raw_writer, None, |_| {})
            .expect("ConPTY writer thread should start");

        let write_writer = writer.clone();
        let (finished_sender, finished_receiver) = mpsc::sync_channel(1);
        let writer_thread = thread::spawn(move || {
            let result = write_writer.enqueue(vec![b'x'; 8 * 1024 * 1024], true);
            let _ = finished_sender.send(result);
        });
        let deadline = Instant::now() + Duration::from_secs(1);
        while !writer
            .control
            .io_active
            .load(std::sync::atomic::Ordering::Acquire)
            && Instant::now() < deadline
        {
            thread::sleep(Duration::from_millis(1));
        }
        assert!(
            writer
                .control
                .io_active
                .load(std::sync::atomic::Ordering::Acquire),
            "writer fixture should fill the ConPTY input buffer"
        );

        killer.kill().expect("sleeping child should be killable");
        writer.close();
        finished_receiver
            .recv_timeout(Duration::from_secs(5))
            .expect("closing the writer must cancel its synchronous ConPTY write")
            .expect_err("canceled ConPTY input should report terminal closure");
        writer_thread.join().expect("writer caller should finish");
        child.wait().expect("killed child should be waitable");
        drop(pair.master);
    }

    #[cfg(windows)]
    #[test]
    fn windows_job_object_kills_direct_child_and_descendant_on_owner_drop() {
        use super::{captured_job_members, terminal_member_resident_bytes};
        use std::process::{Command, Stdio};
        use windows_sys::Win32::{
            Foundation::{CloseHandle, WAIT_OBJECT_0, WAIT_TIMEOUT},
            System::Threading::{
                OpenProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION,
                PROCESS_SYNCHRONIZE,
            },
        };

        // Re-enter this test in child processes, like the session-lease crash fixture.
        // Exercise Job Objects without depending on PowerShell/.NET startup time.
        const FIXTURE_ROLE: &str = "OMP_DESKTOP_JOB_TREE_FIXTURE_ROLE";
        const TEST_NAME: &str =
            "terminal::tests::windows_job_object_kills_direct_child_and_descendant_on_owner_drop";
        if let Ok(role) = std::env::var(FIXTURE_ROLE) {
            if role == "descendant" {
                thread::sleep(Duration::from_secs(120));
                return;
            }
            assert_eq!(role, "root");
            let gate = std::env::var_os("OMP_DESKTOP_JOB_TREE_GATE")
                .expect("fixture gate should be configured");
            let pid_file = std::env::var_os("OMP_DESKTOP_JOB_TREE_PIDS")
                .expect("fixture PID path should be configured");
            while !std::path::Path::new(&gate).is_file() {
                thread::sleep(Duration::from_millis(10));
            }
            let child =
                Command::new(std::env::current_exe().expect("test executable should resolve"))
                    .args(["--exact", TEST_NAME, "--nocapture"])
                    .env(FIXTURE_ROLE, "descendant")
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::inherit())
                    .spawn()
                    .expect("native descendant fixture should start");
            let mut child = ProcessFixture::new(child);
            fs::write(pid_file, format!("{}\n{}", std::process::id(), child.id()))
                .expect("fixture should publish process tree PIDs");
            child.wait().expect("fixture descendant should be waitable");
            return;
        }

        fn wait_until_terminated(process_id: u32, deadline: Instant) -> bool {
            loop {
                let handle = unsafe {
                    OpenProcess(
                        PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                        0,
                        process_id,
                    )
                };
                if handle.is_null() {
                    let error = io::Error::last_os_error();
                    if error.raw_os_error() == Some(87) {
                        return true;
                    }
                    panic!("process {process_id} could not be inspected: {error}");
                }
                let status = unsafe { WaitForSingleObject(handle, 0) };
                unsafe {
                    CloseHandle(handle);
                }
                if status == WAIT_OBJECT_0 {
                    return true;
                }
                assert_eq!(status, WAIT_TIMEOUT, "unexpected process wait status");
                if Instant::now() >= deadline {
                    return false;
                }
                thread::sleep(Duration::from_millis(10));
            }
        }

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-windows-job-tree-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("fixture directory should be writable");
        let gate = root.join("assigned.gate");
        let pid_file = root.join("pids.txt");

        let child = Command::new(std::env::current_exe().expect("test executable should resolve"))
            .args(["--exact", TEST_NAME, "--nocapture"])
            .env(FIXTURE_ROLE, "root")
            .env("OMP_DESKTOP_JOB_TREE_GATE", &gate)
            .env("OMP_DESKTOP_JOB_TREE_PIDS", &pid_file)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("native tree fixture should start");
        let mut child = ProcessFixture::new(child);
        let job = WindowsJobObject::new().expect("kill-on-close Job Object should initialize");
        job.assign(child.raw_handle())
            .expect("fixture root should join Job Object before descendant launch");
        fs::write(&gate, b"assigned").expect("fixture gate should open");

        let discovery_deadline = Instant::now() + Duration::from_secs(10);
        let process_ids = loop {
            if let Ok(contents) = fs::read_to_string(&pid_file) {
                let ids = contents
                    .lines()
                    .filter_map(|line| line.trim().parse::<u32>().ok())
                    .collect::<Vec<_>>();
                if ids.len() == 2 {
                    break ids;
                }
            }
            if let Some(status) = child
                .try_wait()
                .expect("fixture root status should be readable")
            {
                panic!("fixture root exited before publishing descendant PID: {status}");
            }
            assert!(
                Instant::now() < discovery_deadline,
                "fixture did not publish process tree PIDs"
            );
            thread::sleep(Duration::from_millis(10));
        };
        assert_eq!(process_ids[0], child.id());

        let (members, partial) =
            captured_job_members(&job).expect("fixture Job membership should be readable");
        assert!(!partial);
        let mut actual = members.iter().map(|(pid, _)| *pid).collect::<Vec<_>>();
        let mut expected = process_ids.clone();
        actual.sort_unstable();
        expected.sort_unstable();
        assert_eq!(actual, expected);
        assert!(members.iter().all(|(_, handle)| {
            terminal_member_resident_bytes(handle).is_some_and(|resident| resident > 0)
        }));

        drop(job);
        let termination_deadline = Instant::now() + Duration::from_secs(5);
        assert!(
            wait_until_terminated(process_ids[0], termination_deadline),
            "direct child survived Job Object owner close"
        );
        assert!(
            wait_until_terminated(process_ids[1], termination_deadline),
            "descendant survived Job Object owner close"
        );
        child
            .wait()
            .expect("terminated fixture root should be waitable");
        fs::remove_dir_all(root).expect("fixture directory should be removable");
    }
    #[cfg(windows)]
    #[test]
    fn windows_job_object_assign_returns_os_error_code_on_invalid_handle() {
        let job = WindowsJobObject::new().expect("Job Object should initialize");
        let invalid_handle = std::ptr::null_mut();
        let error = job
            .assign(invalid_handle)
            .expect_err("invalid handle should fail");
        assert!(error.raw_os_error().is_some());
    }
    #[cfg(windows)]
    #[test]
    fn failed_switch_actual_conpty_keeps_input_until_explicit_send() {
        if let Some(ready) = std::env::var_os("OMP_SWITCH_READY") {
            let received = std::env::var_os("OMP_SWITCH_RECEIVED")
                .expect("fixture input path should be configured");
            fs::write(ready, b"ready").expect("input fixture should signal readiness");
            let mut input = String::new();
            std::io::stdin()
                .read_line(&mut input)
                .expect("input fixture should read one console line");
            fs::write(received, input.trim_end_matches(['\r', '\n']))
                .expect("input fixture should persist the received line");
            return;
        }

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("omp-switch-conpty-{}-{nonce}", std::process::id()));
        fs::create_dir_all(&root).expect("fixture directory should be writable");
        let ready = root.join("ready.txt");
        let received = root.join("received.txt");

        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("ConPTY fixture should open");
        let reader = pair
            .master
            .try_clone_reader()
            .expect("ConPTY reader should clone");
        let raw_writer = pair
            .master
            .take_writer()
            .expect("ConPTY writer should open");
        let mut command =
            CommandBuilder::new(std::env::current_exe().expect("test executable should resolve"));
        command.args([
            "--exact",
            "terminal::tests::failed_switch_actual_conpty_keeps_input_until_explicit_send",
            "--nocapture",
        ]);
        command.env("OMP_SWITCH_READY", &ready);
        command.env("OMP_SWITCH_RECEIVED", &received);
        let child = pair
            .slave
            .spawn_command(command)
            .expect("native input fixture should start");
        let mut child = PtyChildFixture::new(child);
        drop(pair.slave);

        let ready_deadline = Instant::now() + Duration::from_secs(10);
        while !ready.is_file() {
            if let Some(status) = child
                .try_wait()
                .expect("fixture process status should be readable")
            {
                panic!("input fixture exited before becoming ready: {status}");
            }
            assert!(
                Instant::now() < ready_deadline,
                "input fixture did not become ready"
            );
            thread::sleep(Duration::from_millis(10));
        }

        let state = switching_state(raw_writer, b"sensitive-input\r");
        let _ = finalize_switch_result::<()>(
            "terminal-1",
            &state,
            Err("injected switch failure".to_owned()),
        );
        thread::sleep(Duration::from_millis(300));
        assert!(
            !received.exists(),
            "failed switch must not send buffered user input automatically"
        );

        let request = recovery_request(&state);
        send_switch_input_recovery_blocking(&request, &state)
            .expect("explicit send should reach the live ConPTY");
        let received_deadline = Instant::now() + Duration::from_secs(10);
        while !received.is_file() {
            assert!(
                Instant::now() < received_deadline,
                "explicitly sent input did not reach ConPTY fixture"
            );
            thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(
            fs::read_to_string(&received).expect("received input should be readable"),
            "sensitive-input"
        );

        drop(lock_processes(&state).remove("terminal-1"));
        drop(pair.master);
        drop(reader);
        child
            .wait()
            .expect("input fixture should exit after one line");
        fs::remove_dir_all(root).expect("fixture directory should be removable");
    }

    #[test]
    fn active_session_cannot_be_deleted_by_backend_command() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-active-session-delete-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("session root should be writable");
        let session = root.join("session.jsonl");
        fs::write(&session, b"{}\n").expect("session fixture should be writable");

        let state = TerminalState::default();
        let session_path = session.to_string_lossy().into_owned();
        lock_processes(&state).insert(
            "terminal-1".to_owned(),
            terminal_process(Some(session_path.clone()), None),
        );

        let error = state
            .delete_inactive_session(&session_path, &root, false)
            .expect_err("active session deletion must fail");
        assert!(error.starts_with("[session_active_delete] "));
        assert!(session.is_file());

        lock_processes(&state)
            .get_mut("terminal-1")
            .expect("terminal fixture")
            .exited = true;
        let external_lease = SessionLease::acquire(&session, SessionLeasePurpose::Resume, false)
            .expect("external owner should acquire the session lease");
        let lease_error = state
            .delete_inactive_session(&session_path, &root, false)
            .expect_err("OS-leased session deletion must fail");
        assert!(lease_error.starts_with("[session_lease_active] "));
        assert!(session.is_file());
        drop(external_lease);
        state
            .delete_inactive_session(&session_path, &root, false)
            .expect("exited session should be deletable");
        assert!(!session.exists());
        fs::remove_dir_all(root).expect("session fixture should be removable");
    }

    #[test]
    fn stale_session_deletion_requires_explicit_reclaim() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-stale-session-delete-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("session root should be writable");
        let session = root.join("session.jsonl");
        fs::write(&session, b"{}\n").expect("session fixture should be writable");
        let session_path = session.to_string_lossy().into_owned();
        let lock_path = root.join("session.jsonl.omp-desktop.lock");
        fs::write(
            &lock_path,
            serde_json::to_vec(&serde_json::json!({
                "ownerToken": "crashed-owner",
                "desktopPid": std::process::id(),
                "desktopStartedAt": "old-start",
                "acquiredAt": "old-acquisition",
                "sessionPath": session_path,
                "purpose": "resume"
            }))
            .expect("stale metadata should serialize"),
        )
        .expect("stale metadata should be writable");

        let state = TerminalState::default();
        let error = state
            .delete_inactive_session(&session_path, &root, false)
            .expect_err("stale metadata should require confirmation before deletion");
        assert!(error.starts_with("[session_lease_stale] "));
        assert!(session.is_file());

        state
            .delete_inactive_session(&session_path, &root, true)
            .expect("confirmed stale metadata reclaim should permit deletion");
        assert!(!session.exists());
        assert_eq!(
            fs::read_dir(&root)
                .expect("fixture directory should be readable")
                .filter_map(Result::ok)
                .filter(|entry| entry.file_name().to_string_lossy().contains(".stale-"))
                .count(),
            1
        );
        fs::remove_dir_all(root).expect("session fixture should be removable");
    }

    #[test]
    fn resume_model_override_is_exact_and_only_valid_for_saved_agent_sessions() {
        let file = Some("/tmp/Проект A/old chat.jsonl");
        let selector = "new-provider/family/model:high";
        assert_eq!(
            super::validate_resume_model_override(None, file, true),
            Ok(None)
        );
        assert_eq!(
            super::validate_resume_model_override(Some(selector), file, true),
            Ok(Some(selector))
        );
        assert!(super::validate_resume_model_override(Some(selector), None, true).is_err());
        assert!(super::validate_resume_model_override(Some(selector), file, false).is_err());
        for invalid in [
            "--model/option",
            "provider/",
            "bare-alias",
            "provider/has space",
            "provider/new,another/model",
            "provider/*",
            "provider/model
",
        ] {
            assert!(super::validate_resume_model_override(Some(invalid), file, true).is_err());
        }
        let overlong = format!("provider/{}", "a".repeat(600));
        assert!(super::validate_resume_model_override(Some(&overlong), file, true).is_err());
    }

    #[test]
    fn resume_effort_is_optional_separate_argv_only_for_an_explicit_saved_model() {
        let path = Some("/tmp/synthetic journal.jsonl");
        let model = Some("fixture/nested/chat:variant");
        assert_eq!(
            super::resume_override_args(None, None, path, true, false),
            Ok(vec![])
        );
        assert_eq!(
            super::resume_override_args(model, None, path, true, true).unwrap(),
            ["--model", "fixture/nested/chat:variant"]
        );
        assert_eq!(
            super::resume_override_args(model, Some("medium"), path, true, true).unwrap(),
            [
                "--model",
                "fixture/nested/chat:variant",
                "--thinking",
                "medium"
            ]
        );
        for effort in [None, Some("medium")] {
            assert!(super::resume_override_args(model, effort, path, true, false).is_err());
        }
        for (selector, level, target, restartable) in [
            (None, "high", path, true),
            (model, "high", None, true),
            (model, "high", path, false),
            (model, "high --other", path, true),
            (model, "", path, true),
        ] {
            assert!(
                super::resume_override_args(selector, Some(level), target, restartable, true)
                    .is_err()
            );
        }
    }

    #[test]
    fn initial_args_always_use_exact_resume_path() {
        assert_eq!(
            initial_agent_args_with_config("/tmp/project", Some("/tmp/session.jsonl"), &[]),
            vec!["--cwd", "/tmp/project", "--resume", "/tmp/session.jsonl",]
        );
    }

    #[test]
    fn fresh_terminal_args_use_session_directory_without_a_resume_target() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-fresh-args-{}-{nonce}",
            std::process::id()
        ));
        let session_root = root.join("sessions");
        fs::create_dir_all(&session_root).expect("session root should be writable");

        let args = initial_terminal_args_with_config("/tmp/project", None, &[], &session_root)
            .expect("fresh terminal args should be built");
        let session_dir = session_root.join(encode_session_dir_name("/tmp/project"));

        assert_eq!(args.len(), 4);
        assert_eq!(args[0], "--cwd");
        assert_eq!(args[1], "/tmp/project");
        assert_eq!(args[2], "--session-dir");
        assert_eq!(args[3], cli_path_arg(&session_dir.to_string_lossy()));
        assert!(
            session_dir.is_dir(),
            "OMP's session directory must exist before launch"
        );
        assert!(!args
            .iter()
            .any(|arg| arg == "--resume" || arg == "--session"));

        fs::remove_dir_all(&root).expect("session fixture should be removable");
    }

    #[test]
    fn startup_selection_is_only_valid_on_the_managed_fresh_route() {
        let mut request: super::LaunchRequest = serde_json::from_value(serde_json::json!({
            "cwd": "/tmp/project", "cols": 120, "rows": 36,
            "startupModel": {"selector": "fixture/bravo", "thinkingLevel": "auto"},
        }))
        .unwrap();
        let selection = request.validated_startup_model().unwrap().unwrap();
        let mut args = vec![
            "--cwd".to_owned(),
            "project".to_owned(),
            "--config".to_owned(),
            "proxy.yml".to_owned(),
            "--session-dir".to_owned(),
            "sessions".to_owned(),
        ];
        selection.append_args(&mut args);
        assert_eq!(
            args,
            [
                "--cwd",
                "project",
                "--config",
                "proxy.yml",
                "--session-dir",
                "sessions",
                "--model",
                "fixture/bravo",
                "--thinking",
                "auto"
            ],
        );

        request.resume_path = Some("existing.jsonl".to_owned());
        assert!(request.validated_startup_model().is_err());
        request.resume_path = None;
        request.args = Some(vec!["update".to_owned()]);
        assert!(request.validated_startup_model().is_err());
        request.args = None;
        request.force_session_lease = true;
        assert!(request.validated_startup_model().is_err());
        request.force_session_lease = false;
        request.startup_model = None;
        assert!(request.validated_startup_model().unwrap().is_none());
    }

    #[test]
    fn startup_selection_rejects_patterns_ambiguous_efforts_and_invalid_values() {
        for selector in [
            "fixture/*",
            "fixture/brav?",
            "--set/x",
            "fixture/x:high",
            "fixture/x\n",
            "fi xture/x",
            "fixture/",
        ] {
            assert!(
                super::StartupModelSelection {
                    selector: selector.to_owned(),
                    thinking_level: None,
                }
                .validate()
                .is_err(),
                "{selector:?}"
            );
        }
        let mut selection = super::StartupModelSelection {
            selector: "fixture/demo:free".to_owned(),
            thinking_level: Some("next-level".to_owned()),
        };
        assert!(selection.validate().is_err());
        selection.thinking_level = None;
        assert!(selection.validate().is_ok());
        let mut args = Vec::new();
        selection.append_args(&mut args);
        assert_eq!(args, ["--model", "fixture/demo:free"]);
    }

    #[test]
    fn fresh_breadcrumb_allows_model_switch_before_the_session_file_exists() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-pending-fresh-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("breadcrumb directory should be writable");
        let session_file = root.join("session.jsonl");
        let breadcrumb = root.join(format!("{BREADCRUMB_FILE_PREFIX}terminal-1"));
        fs::write(
            &breadcrumb,
            format!("/tmp/project\n{}\nfresh\n", session_file.display()),
        )
        .expect("fresh breadcrumb should be writable");

        assert!(is_pending_fresh_breadcrumb(
            "apple-terminal-1",
            "/tmp/project",
            &root,
            &session_file.to_string_lossy(),
        ));

        fs::write(&session_file, "session data").expect("session file should materialize");
        assert!(!is_pending_fresh_breadcrumb(
            "apple-terminal-1",
            "/tmp/project",
            &root,
            &session_file.to_string_lossy(),
        ));
        fs::remove_dir_all(&root).expect("breadcrumb fixture should be removable");
    }

    #[test]
    fn cli_path_arg_preserves_posix_paths() {
        assert_eq!(
            cli_path_arg("/home/user/project with spaces"),
            "/home/user/project with spaces"
        );
    }

    #[cfg(windows)]
    #[test]
    fn cli_path_arg_normalizes_windows_drive_verbatim_and_unc_paths() {
        assert_eq!(
            cli_path_arg(r"C:\Users\Omniv\.omp\sessions\a.jsonl"),
            "C:/Users/Omniv/.omp/sessions/a.jsonl"
        );
        assert_eq!(
            cli_path_arg(r"\\?\C:\Users\x\a.jsonl"),
            "C:/Users/x/a.jsonl"
        );
        assert_eq!(
            cli_path_arg(r"\\server\share\a.jsonl"),
            "//server/share/a.jsonl"
        );
        assert_eq!(
            cli_path_arg(r"\\?\UNC\server\share\a.jsonl"),
            "//server/share/a.jsonl"
        );
        assert_eq!(
            cli_path_arg(r"C:\Users\Name With Spaces\a.jsonl"),
            "C:/Users/Name With Spaces/a.jsonl"
        );
    }

    #[test]
    fn proxy_and_pin_overlays_precede_exact_session_path() {
        assert_eq!(
            initial_agent_args_with_config(
                "/tmp/project",
                Some("/tmp/session.jsonl"),
                &[
                    PathBuf::from("/tmp/proxy-providers.yml"),
                    PathBuf::from("/tmp/primary-provider-pin.yml"),
                ],
            ),
            vec![
                "--cwd",
                "/tmp/project",
                "--config",
                "/tmp/proxy-providers.yml",
                "--config",
                "/tmp/primary-provider-pin.yml",
                "--resume",
                "/tmp/session.jsonl",
            ]
        );
    }

    #[test]
    fn update_pty_drops_github_auth_without_affecting_agent_sessions() {
        let provider_env = HashMap::from([
            ("GITHUB_TOKEN".to_owned(), "stale-token".to_owned()),
            ("GH_TOKEN".to_owned(), "stale-token".to_owned()),
        ]);
        let update = build_omp_command(
            "omp",
            ".",
            "terminal-update",
            &provider_env,
            &["update".to_owned()],
        );
        for key in crate::omp_command::GITHUB_AUTH_ENV_KEYS {
            assert_eq!(update.get_env(key), None);
        }

        let agent = build_omp_command(
            "omp",
            ".",
            "terminal-agent",
            &provider_env,
            &["--cwd".to_owned(), ".".to_owned()],
        );
        for key in crate::omp_command::GITHUB_AUTH_ENV_KEYS {
            assert_eq!(agent.get_env(key), Some(OsStr::new("stale-token")));
        }
    }

    #[test]
    fn binary_transport_decodes_base64_and_scopes_output_event() {
        assert_eq!(
            decode_terminal_binary("AP8Q").expect("base64 should decode"),
            [0, 255, 16]
        );
        assert!(decode_terminal_binary("not base64!").is_err());
        assert_eq!(output_event_name("terminal-7"), "pty-output:terminal-7");
    }

    #[test]
    fn switch_input_buffer_is_bounded_and_reports_overflow_once() {
        let mut buffer = vec![1; MAX_SWITCH_INPUT_BUFFER - 1];
        let mut overflow_notified = false;

        assert!(append_switch_input(&mut buffer, &mut overflow_notified, &[2, 3]).is_err());
        assert_eq!(buffer.len(), MAX_SWITCH_INPUT_BUFFER - 1);
        assert_eq!(buffer.last(), Some(&1));
        assert!(overflow_notified);

        assert!(append_switch_input(&mut buffer, &mut overflow_notified, &[4]).is_ok());
        assert_eq!(buffer.len(), MAX_SWITCH_INPUT_BUFFER - 1);
    }

    #[test]
    fn failed_switch_preserves_input_without_writing_any_user_byte() {
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let state = switching_state(
            Box::new(RecordingWriter {
                bytes: recorded.clone(),
            }),
            b"private draft",
        );

        let error = finalize_switch_result::<()>(
            "terminal-1",
            &state,
            Err("injected switch failure".to_owned()),
        )
        .expect_err("failed switch should return recovery metadata");
        assert!(recorded
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .is_empty());
        let serialized = serde_json::to_value(error).expect("switch error should serialize");
        assert_eq!(
            serialized.pointer("/recovery/byteCount"),
            Some(&serde_json::json!(13))
        );
        assert!(!serialized.to_string().contains("private draft"));

        let processes = lock_processes(&state);
        let process = processes.get("terminal-1").expect("terminal should remain");
        assert!(!process.switch_pending);
        let recovery = process
            .switch_recovery
            .as_ref()
            .expect("input should remain");
        assert_eq!(recovery.state, SwitchInputRecoveryState::Pending);
        assert_eq!(recovery.buffer, b"private draft");
    }

    #[test]
    fn successful_switch_flushes_buffer_exactly_once() {
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let state = switching_state(
            Box::new(RecordingWriter {
                bytes: recorded.clone(),
            }),
            b"ordered input",
        );

        finalize_switch_result("terminal-1", &state, Ok(("a.jsonl", ())))
            .expect("successful switch should flush input");
        assert_eq!(
            *recorded
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()),
            b"ordered input"
        );
        let processes = lock_processes(&state);
        let process = processes.get("terminal-1").expect("terminal should remain");
        assert!(!process.switch_pending);
        assert!(process.switch_recovery.is_none());
    }

    #[test]
    fn recovery_token_is_one_shot_and_duplicate_send_writes_nothing_more() {
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let state = switching_state(
            Box::new(RecordingWriter {
                bytes: recorded.clone(),
            }),
            b"one shot",
        );
        let _ = finalize_switch_result::<()>(
            "terminal-1",
            &state,
            Err("injected switch failure".to_owned()),
        );
        let request = recovery_request(&state);

        send_switch_input_recovery_blocking(&request, &state)
            .expect("first explicit send should succeed");
        assert!(send_switch_input_recovery_blocking(&request, &state).is_err());
        assert_eq!(
            *recorded
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()),
            b"one shot"
        );
    }

    #[test]
    fn stale_recovery_identity_does_not_change_private_buffer() {
        let state = switching_state(Box::new(io::sink()), b"keep me");
        let _ = finalize_switch_result::<()>(
            "terminal-1",
            &state,
            Err("injected switch failure".to_owned()),
        );
        let request = recovery_request(&state);
        let stale = SwitchInputRecoveryRequest {
            terminal_id: request.terminal_id.clone(),
            generation: request.generation + 1,
            token: request.token.clone(),
        };

        assert!(send_switch_input_recovery_blocking(&stale, &state).is_err());
        assert!(discard_switch_input_recovery_from_state(&stale, &state).is_err());
        {
            let processes = lock_processes(&state);
            let recovery = processes
                .get("terminal-1")
                .and_then(|process| process.switch_recovery.as_ref())
                .expect("stale requests must preserve recovery");
            assert_eq!(recovery.buffer, b"keep me");
            assert_eq!(recovery.state, SwitchInputRecoveryState::Pending);
        }
        discard_switch_input_recovery_from_state(&request, &state)
            .expect("current recovery identity should discard");
        assert!(lock_processes(&state)
            .get("terminal-1")
            .expect("terminal should remain")
            .switch_recovery
            .is_none());
    }

    #[test]
    fn writer_failure_becomes_terminal_failed_send_until_discard() {
        let state = switching_state(Box::new(FailingWriter), b"uncertain write");
        let _ = finalize_switch_result::<()>(
            "terminal-1",
            &state,
            Err("injected switch failure".to_owned()),
        );
        let request = recovery_request(&state);

        let error = send_switch_input_recovery_blocking(&request, &state)
            .expect_err("writer failure must be reported");
        let serialized = serde_json::to_value(error).expect("send error should serialize");
        assert_eq!(
            serialized.pointer("/recovery/state"),
            Some(&serde_json::json!("failedSend"))
        );
        assert!(send_switch_input_recovery_blocking(&request, &state).is_err());
        {
            let processes = lock_processes(&state);
            let recovery = processes
                .get("terminal-1")
                .and_then(|process| process.switch_recovery.as_ref())
                .expect("failed send should remain until discard");
            assert_eq!(recovery.state, SwitchInputRecoveryState::FailedSend);
            assert_eq!(recovery.buffer, b"uncertain write");
        }
        discard_switch_input_recovery_from_state(&request, &state)
            .expect("failed send should permit safe discard");
    }

    #[test]
    fn automatic_flush_failure_keeps_metadata_and_disables_retry() {
        let state = switching_state(Box::new(FailingWriter), b"automatic write");

        let error = finalize_switch_result("terminal-1", &state, Ok(("a.jsonl", ())))
            .expect_err("failed automatic flush should be recoverable only by discard");
        let serialized = serde_json::to_value(error).expect("flush error should serialize");
        assert_eq!(
            serialized.pointer("/recovery/state"),
            Some(&serde_json::json!("failedSend"))
        );
        let request = recovery_request(&state);
        assert!(send_switch_input_recovery_blocking(&request, &state).is_err());
    }

    #[test]
    fn switch_request_rejects_unsafe_values() {
        assert!(validate_switch_request(&switch_request()).is_ok());

        let mut invalid_model = switch_request();
        invalid_model.model_selector = "provider/model with space".to_owned();
        assert!(validate_switch_request(&invalid_model).is_err());

        let mut unsupported_thinking = switch_request();
        unsupported_thinking.thinking_level = Some("medium".to_owned());
        assert!(validate_switch_request(&unsupported_thinking).is_err());

        let mut invalid_thinking = switch_request();
        invalid_thinking.supported_thinking.push("turbo".to_owned());
        assert!(validate_switch_request(&invalid_thinking).is_err());
    }

    #[test]
    fn switch_accepts_advertised_persistent_without_requiring_it() {
        let mut request = switch_request();
        request.supported_thinking.push("persistent".to_owned());
        assert!(validate_switch_request(&request).is_ok());

        request.thinking_level = Some("persistent".to_owned());
        assert!(validate_switch_request(&request).is_ok());
        let levels = thinking_cycle(&request.supported_thinking);
        assert_eq!(levels, ["off", "auto", "low", "xhigh", "max", "persistent"]);
        assert_eq!(
            normalize_thinking_level("persistent", &levels),
            "persistent"
        );
        request.supported_thinking.pop();
        assert!(validate_switch_request(&request).is_err());

        let persistent_only = thinking_cycle(&["persistent".to_owned()]);
        assert_eq!(normalize_thinking_level("max", &persistent_only), "off");
    }

    #[test]
    fn explicit_startup_persistent_is_passed_as_a_separate_cli_argument() {
        let selection = super::StartupModelSelection {
            selector: "provider/model".to_owned(),
            thinking_level: Some("persistent".to_owned()),
        };
        assert!(selection.validate().is_ok());
        let mut args = Vec::new();
        selection.append_args(&mut args);
        assert_eq!(
            args,
            ["--model", "provider/model", "--thinking", "persistent"]
        );
    }

    #[test]
    fn retry_fallback_model_strips_only_a_known_final_thinking_suffix() {
        for (selector, expected_model) in [
            ("openai/gpt-5.6:high", "openai/gpt-5.6"),
            ("provider/model:persistent", "provider/model"),
            ("ollama/llama3.1:8b", "ollama/llama3.1:8b"),
            ("ollama/llama3.1:8b:high", "ollama/llama3.1:8b"),
            ("ollama/llama3.1:8b:HIGH", "ollama/llama3.1:8b"),
            ("ollama/llama3.1:8b:HiGh", "ollama/llama3.1:8b"),
            ("ollama/llama3.1:8b:internal", "ollama/llama3.1:8b:internal"),
        ] {
            let line = serde_json::json!({
                "type": "retry_fallback_applied",
                "from": "provider/primary",
                "to": selector,
                "role": "default",
            })
            .to_string();
            let event = runtime_event_from_line("terminal-1", line.as_bytes())
                .expect("fallback event should parse");

            assert_eq!(event.model.as_deref(), Some(expected_model), "{selector}");
            assert_eq!(event.fallback_to.as_deref(), Some(selector), "{selector}");
        }
    }

    #[test]
    fn session_title_parser_accepts_only_non_empty_title_entries() {
        assert_eq!(
            session_title_from_line(
                br#"{"type":"title_change","title":"  Automatic session title  "}"#,
            )
            .as_deref(),
            Some("Automatic session title"),
        );
        assert!(session_title_from_line(br#"{"type":"title_change","title":"   "}"#).is_none());
        assert!(session_title_from_line(br#"{"type":"message","title":"ignored"}"#).is_none());
    }

    #[test]
    fn breadcrumb_identity_matches_tty_before_environment_fallback() {
        assert_eq!(
            breadcrumb_name_for_terminal("terminal-1", Some(Path::new("/dev/pts/42"))),
            "pts-42"
        );
        assert_eq!(
            breadcrumb_name_for_terminal("terminal-1", Some(Path::new("/dev/ttys003"))),
            "ttys003"
        );
        assert_eq!(
            breadcrumb_name_for_terminal("terminal-1", None),
            "apple-terminal-1"
        );
        assert_eq!(
            breadcrumb_name_for_terminal("terminal-1", Some(Path::new("invalid"))),
            "apple-terminal-1"
        );
    }

    #[cfg(unix)]
    #[test]
    fn native_pty_breadcrumb_matches_child_and_discovers_only_own_session() {
        let root = std::env::temp_dir().join(format!(
            "omp-pty-breadcrumb-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let own_name =
            breadcrumb_name_for_terminal("synthetic-terminal", pair.master.tty_name().as_deref());
        let mut command = CommandBuilder::new("/bin/sh");
        command.arg("-c");
        command.arg("p=$(tty); p=${p#/dev/}; printf '%s' \"$p\" | tr / -");
        command.env("TERM_SESSION_ID", "synthetic-terminal");
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut child = pair.slave.spawn_command(command).unwrap();
        drop(pair.slave);
        assert!(child.wait().unwrap().success());
        let mut bytes = vec![0_u8; own_name.len()];
        reader.read_exact(&mut bytes).unwrap();
        assert_eq!(String::from_utf8_lossy(&bytes), own_name);
        assert_ne!(own_name, "apple-synthetic-terminal");
        let session_path = root.join("own.jsonl");
        fs::write(
            &session_path,
            "{\"type\":\"session\",\"id\":\"own\",\"cwd\":\"/tmp/project\"}\n",
        )
        .unwrap();
        fs::write(
            root.join(&own_name),
            format!("/tmp/project\n{}\n", session_path.display()),
        )
        .unwrap();
        assert!(discover_session(
            "apple-synthetic-terminal",
            "/tmp/project",
            &root,
            &HashMap::new(),
            None
        )
        .is_none());
        let Some(SessionDiscovery::Ready { session, .. }) =
            discover_session(&own_name, "/tmp/project", &root, &HashMap::new(), None)
        else {
            panic!("actual PTY breadcrumb must discover the session")
        };
        assert_eq!(session.id, "own");
        let stale = super::snapshot_breadcrumbs(&root);
        assert!(discover_session(&own_name, "/tmp/project", &root, &stale, None).is_none());
        fs::write(
            root.join("pts-other"),
            format!("/tmp/project\n{}\n", session_path.display()),
        )
        .unwrap();
        fs::remove_file(root.join(&own_name)).unwrap();
        assert!(
            discover_session(&own_name, "/tmp/project", &root, &HashMap::new(), None).is_none()
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn runtime_title_uses_baseline_prompt_then_generated_title() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "omp-desktop-runtime-title-{}-{nonce}.jsonl",
            std::process::id()
        ));
        fs::write(
            &path,
            concat!(
                "{\"type\":\"title\",\"title\":\"\"}\n",
                "{\"type\":\"session\",\"id\":\"session-1\",\"cwd\":\"/tmp/project\"}\n",
                "{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"Investigate stale session title\"}]}}\n",
            ),
        )
        .expect("runtime title fixture should be writable");

        let mut cursor = RuntimeWatchCursor::at_end(&path, None);
        let (initial_title, mut generated_title_seen) = cursor.take_baseline_session_title();
        let mut fallback_title_seen = initial_title.is_some() && !generated_title_seen;
        assert_eq!(
            initial_title.as_deref(),
            Some("Investigate stale session title")
        );
        assert!(!generated_title_seen);
        assert!(fallback_title_seen);

        assert!(session_title_for_emit(
            &mut generated_title_seen,
            &mut fallback_title_seen,
            br#"{"type":"message","message":{"role":"user","content":"Do not retitle again"}}"#,
        )
        .is_none());
        assert_eq!(
            session_title_for_emit(
                &mut generated_title_seen,
                &mut fallback_title_seen,
                br#"{"type":"title_change","title":"Automatic session title"}"#,
            )
            .as_deref(),
            Some("Automatic session title"),
        );
        assert!(generated_title_seen);

        fs::remove_file(path).expect("runtime title fixture should be removable");
    }

    #[test]
    fn legacy_primary_provider_pin_entry_is_not_a_runtime_control() {
        assert!(runtime_event_from_line(
            "terminal-1",
            br#"{"type":"custom","customType":"primary_provider_pin","data":{"pinned":true}}"#,
        )
        .is_none());
    }

    #[test]
    fn scoped_startup_selection_requires_supported_cli() {
        assert!(!super::supports_scoped_selection("omp/19.6.0"));
        assert!(super::supports_scoped_selection("omp/19.6.1"));
        assert!(super::supports_scoped_selection("20.0.0"));
    }

    #[test]
    fn fresh_binding_reports_only_committed_startup_selectors() {
        let path = std::env::temp_dir().join(format!(
            "omp-startup-selector-{}-{}.jsonl",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let fixture = concat!(
            "{\"type\":\"model_change\",\"model\":\"provider/primary\",\"role\":\"default\"}\n",
            "{\"type\":\"thinking_level_change\",\"thinkingLevel\":\"high\"}\n",
            "{\"type\":\"retry_fallback_applied\",\"from\":\"provider/primary\",\"to\":\"provider/backup:high\",\"role\":\"default\"}\n",
            "{\"type\":\"thinking_level_change\",\"thinkingLevel\":null,\"configured\":null}\n",
            "{\"type\":\"message\",\"message\":{\"role\":\"assistant\",\"stopReason\":\"stop\"}}\n",
            "{\"type\":\"model_change\",\"model\":\"unfinished"
        );
        fs::write(&path, fixture).unwrap();
        let mut approvals = super::RuntimeApprovals::new(super::OffsetDateTime::now_utc());
        let mut state = super::SessionRuntimeState::default();
        let cursor = RuntimeWatchCursor::baseline(
            fs::File::open(&path).unwrap(),
            Some(&mut approvals),
            Some(&mut state),
        )
        .unwrap();
        assert!(cursor.initial_history_complete);
        assert!(state.model.is_none());
        assert!(state.thinking_reset);
        assert!(state.thinking_level.is_none());
        assert!(!cursor.line.is_empty());
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn runtime_lines_report_model_role_and_configured_thinking() {
        let payload = concat!(
            "{\"type\":\"custom_message\",\"content\":\"ignored\"}\n",
            "{\"type\":\"model_change\",\"model\":\"provider/new\",\"role\":\"fallback\",\"resolvedModelIsFallback\":true}\n",
            "{\"type\":\"retry_fallback_applied\",\"from\":\"provider/primary\",\"to\":\"provider/fallback:high\",\"role\":\"default\"}\n",
            "{\"type\":\"thinking_level_change\",\"thinkingLevel\":\"high\",\"configured\":\"auto\"}\n"
        )
        .as_bytes();
        let split = payload.len() / 2;
        let mut line = Vec::new();
        let mut overflow = false;
        let mut events = Vec::new();

        feed_runtime_lines(
            &payload[..split],
            &mut line,
            &mut overflow,
            |candidate, _| {
                if let Some(event) = runtime_event_from_line("terminal-1", candidate) {
                    events.push(event);
                }
            },
        );
        feed_runtime_lines(
            &payload[split..],
            &mut line,
            &mut overflow,
            |candidate, _| {
                if let Some(event) = runtime_event_from_line("terminal-1", candidate) {
                    events.push(event);
                }
            },
        );

        assert_eq!(events.len(), 3);
        assert_eq!(events[0].kind, PtyRuntimeEventKind::ModelChange);
        assert_eq!(events[0].model.as_deref(), Some("provider/new"));
        assert_eq!(events[0].model_role.as_deref(), Some("fallback"));
        assert_eq!(events[0].resolved_model_is_fallback, Some(true));
        assert_eq!(events[1].kind, PtyRuntimeEventKind::RetryFallbackApplied);
        assert_eq!(events[1].model.as_deref(), Some("provider/fallback"));
        assert!(events[1].model_role.is_none());
        assert_eq!(events[1].fallback_from.as_deref(), Some("provider/primary"));
        assert_eq!(
            events[1].fallback_to.as_deref(),
            Some("provider/fallback:high")
        );
        assert_eq!(events[1].fallback_role.as_deref(), Some("default"));
        assert_eq!(events[2].thinking_level.as_deref(), Some("high"));
        assert_eq!(events[2].configured_thinking_level.as_deref(), Some("auto"));
    }

    #[test]
    fn runtime_cursor_keeps_last_complete_offset_across_long_partial_reads() {
        let mut cursor = super::RuntimeCursor {
            offset: 100,
            complete_offset: 100,
            line: Vec::new(),
            line_overflow: false,
        };
        cursor.note_read(b"record\npartial");
        assert_eq!(cursor.complete_offset, 107);
        cursor.note_read(&vec![b'x'; MAX_RUNTIME_EVENT_LINE + 1]);
        assert_eq!(cursor.complete_offset, 107);
        cursor.note_read(b"\npartial");
        assert_eq!(cursor.complete_offset, cursor.offset - 7);
    }

    #[test]
    fn runtime_thinking_reset_clears_the_previous_effort() {
        let mut state = SessionRuntimeState {
            thinking_level: Some("persistent".to_owned()),
            configured_thinking_level: Some("persistent".to_owned()),
            ..Default::default()
        };
        let model = runtime_event_from_line(
            "terminal-1",
            br#"{"type":"model_change","model":"provider/no-reasoning"}"#,
        )
        .expect("model change should parse");
        state.apply(model);
        assert_eq!(state.thinking_level.as_deref(), Some("persistent"));
        assert!(
            runtime_event_from_line("terminal-1", br#"{"type":"thinking_level_change"}"#,)
                .is_none()
        );

        let reset = runtime_event_from_line(
            "terminal-1",
            br#"{"type":"thinking_level_change","thinkingLevel":null,"configured":null}"#,
        )
        .expect("explicit reset should parse");
        state.apply(reset);
        assert!(state.thinking_level.is_none());
        assert!(state.configured_thinking_level.is_none());
        assert!(state.thinking_reset);
        let explicit = runtime_event_from_line(
            "terminal-1",
            br#"{"type":"thinking_level_change","thinkingLevel":"off","configured":"off"}"#,
        )
        .expect("explicit effort should parse");
        state.apply(explicit);
        assert_eq!(state.configured_thinking_level.as_deref(), Some("off"));
        assert!(!state.thinking_reset);
    }

    #[test]
    fn runtime_model_change_preserves_literal_thinking_suffixes() {
        for selector in [
            "provider/model:high",
            "provider/model:off",
            "provider/model:auto",
        ] {
            let line = serde_json::to_vec(&serde_json::json!({
                "type": "model_change",
                "model": selector,
                "role": "default",
            }))
            .expect("model change should serialize");
            let mut runtime = SessionRuntimeState::default();
            runtime.apply(
                runtime_event_from_line("terminal-1", &line)
                    .expect("model change should update runtime state"),
            );
            runtime.apply(
                runtime_event_from_line(
                    "terminal-1",
                    br#"{"type":"thinking_level_change","thinkingLevel":"low","configured":"auto"}"#,
                )
                .expect("thinking event should update runtime state"),
            );

            assert_eq!(runtime.model.as_deref(), Some(selector));
            assert_eq!(runtime.thinking_level.as_deref(), Some("low"));
            assert_eq!(runtime.configured_thinking_level.as_deref(), Some("auto"));
        }
    }

    #[test]
    fn runtime_dispatch_preserves_model_fallback_and_error_payloads() {
        let lines: &[&[u8]] = &[
            br#"{"type":"model_change","model":"provider/new","role":"review","resolvedModelIsFallback":true}"#,
            br#"{"type":"retry_fallback_applied","from":"provider/primary","to":"provider/fallback:high","role":"default"}"#,
            br#"{"type":"message","message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":"Cloud API error (429):\n  Individual quota reached"}}"#,
        ];
        let mut thinking = true;
        let events = lines
            .iter()
            .filter_map(|line| runtime_event_from_line("terminal-1", line))
            .filter_map(|event| runtime_event_for_emit(&mut thinking, event))
            .collect::<Vec<_>>();

        assert_eq!(events.len(), 3);
        let model = serde_json::to_value(&events[0]).expect("model event should serialize");
        assert_eq!(model["kind"], "modelChange");
        assert_eq!(model["model"], "provider/new");
        assert_eq!(model["modelRole"], "review");
        assert_eq!(model["resolvedModelIsFallback"], true);

        let fallback = serde_json::to_value(&events[1]).expect("fallback event should serialize");
        assert_eq!(fallback["kind"], "retryFallbackApplied");
        assert_eq!(fallback["model"], "provider/fallback");
        assert_eq!(fallback["fallbackFrom"], "provider/primary");
        assert_eq!(fallback["fallbackTo"], "provider/fallback:high");
        assert_eq!(fallback["fallbackRole"], "default");
        assert!(fallback["modelRole"].is_null());

        let error = serde_json::to_value(&events[2]).expect("error event should serialize");
        assert_eq!(error["kind"], "modelError");
        assert_eq!(error["activity"], "error");
        assert_eq!(
            error["errorMessage"],
            "Cloud API error (429):\n  Individual quota reached"
        );
    }

    #[test]
    fn runtime_lines_report_thinking_activity() {
        let lines: &[&[u8]] = &[
            br#"{"type":"message","message":{"role":"user","content":[{"type":"text","text":"hello"}]}}"#,
            br#"{"type":"custom","customType":"tool_execution_start"}"#,
            br#"{"type":"message","message":{"role":"toolResult","content":[{"type":"text","text":"result"}]}}"#,
            br#"{"type":"message","message":{"role":"assistant","content":[{"type":"toolCall","name":"done"}],"stopReason":"stop"}}"#,
            br#"{"type":"message","message":{"role":"assistant","content":[{"type":"toolCall","name":"next"}],"stopReason":"toolUse"}}"#,
            br#"{"type":"custom","customType":"tool_execution_end"}"#,
            br#"{"type":"message","message":{"role":"assistant","content":[{"type":"text","text":"done"}],"stopReason":"stop"}}"#,
            br#"{"type":"message","message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":"quota exhausted"}}"#,
            br#"{"type":"message","message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":"old error","retryRecovery":{"status":"recovered"}}}"#,
        ];

        let activities = lines
            .iter()
            .filter_map(|line| runtime_event_from_line("terminal-1", line))
            .filter_map(|event| event.activity)
            .collect::<Vec<_>>();

        assert_eq!(
            activities,
            [
                "thinking", "thinking", "thinking", "idle", "thinking", "thinking", "idle",
                "error", "thinking",
            ]
        );
    }

    #[test]
    fn runtime_reports_only_new_saved_visible_answers_for_the_marker() {
        let parse = |message: serde_json::Value| {
            let line =
                serde_json::json!({ "type": "message", "id": "fixture", "message": message })
                    .to_string();
            runtime_event_from_line("terminal", line.as_bytes())
                .unwrap()
                .saved_answer
        };
        assert!(parse(serde_json::json!({
            "role": "assistant", "stopReason": "stop", "content": [{ "type": "text", "text": "Visible answer" }]
        })));
        for message in [
            serde_json::json!({"role":"assistant","stopReason":"aborted","content":"Not a complete result"}),
            serde_json::json!({"role":"assistant","stopReason":"error","errorMessage":"synthetic","content":"Oops"}),
            serde_json::json!({"role":"assistant","stopReason":"toolUse","content":[{"type":"toolCall","name":"synthetic"}]}),
            serde_json::json!({"role":"assistant","stopReason":"stop","content":[{"type":"thinking","thinking":"only reasoning"}]}),
            serde_json::json!({"role":"user","content":"Synthetic prompt"}),
        ] {
            assert!(!parse(message));
        }
    }

    #[test]
    fn runtime_lines_report_only_unrecovered_model_errors() {
        let failed = runtime_event_from_line(
            "terminal-1",
            br#"{"type":"message","message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":"Cloud API error (429):\n  Individual quota reached"}}"#,
        )
        .expect("failed model turn should emit runtime state");
        assert_eq!(failed.kind, PtyRuntimeEventKind::ModelError);
        assert_eq!(failed.activity.as_deref(), Some("error"));
        assert_eq!(
            failed.error_message.as_deref(),
            Some("Cloud API error (429):\n  Individual quota reached")
        );

        let recovered = runtime_event_from_line(
            "terminal-1",
            br#"{"type":"message","message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":"old error","retryRecovery":{"status":"recovered"}}}"#,
        )
        .expect("recovered model turn should keep runtime active");
        assert_eq!(recovered.activity.as_deref(), Some("thinking"));
        assert!(recovered.error_message.is_none());
    }

    #[test]
    fn runtime_recognizes_only_recorded_continued_partial_text() {
        use serde_json::json;

        let record = json!({"type":"message","message":{
            "role":"assistant","stopReason":"error","errorMessage":"stream closed",
            "retryRecovery":{"kind":"auto-retry","status":"continued","attempt":1},
            "content":[{"type":"thinking","thinking":"synthetic"},{"type":"text","text":"part"},
                {"type":"redactedThinking","data":"unused"},
                {"type":"fallback","from":{"model":"a"},"to":{"model":"b"}}]
        }});
        let parse = |row: &serde_json::Value| {
            runtime_event_from_line("terminal", row.to_string().as_bytes()).unwrap()
        };
        let event = parse(&record);
        assert_eq!(event.kind, PtyRuntimeEventKind::Activity);
        assert_eq!(event.activity.as_deref(), Some("thinking"));
        assert!(event.error_message.is_none());
        assert!(!event.saved_answer);

        let mut nel = record.clone();
        nel["message"]["content"] = json!([{"type":"text","text":"\u{0085}"}]);
        let event = parse(&nel);
        assert_eq!(event.kind, PtyRuntimeEventKind::Activity);
        assert_eq!(event.activity.as_deref(), Some("thinking"));
        assert!(event.error_message.is_none());
        assert!(!event.saved_answer);

        let assert_error = |row: &serde_json::Value| {
            let event = parse(row);
            assert_eq!(event.kind, PtyRuntimeEventKind::ModelError);
            assert_eq!(event.activity.as_deref(), Some("error"));
            assert_eq!(event.error_message.as_deref(), Some("stream closed"));
            assert!(!event.saved_answer);
        };
        for (field, invalid) in [
            ("kind", json!("manual")),
            ("status", json!("superseded")),
            ("status", json!("unknown")),
            ("attempt", json!(null)),
            ("attempt", json!(0)),
            ("attempt", json!(-1)),
            ("attempt", json!(1.5)),
            ("attempt", json!("1")),
        ] {
            let mut row = record.clone();
            row["message"]["retryRecovery"][field] = invalid;
            assert_error(&row);
        }
        let mut row = record.clone();
        row["message"]
            .as_object_mut()
            .unwrap()
            .remove("retryRecovery");
        assert_error(&row);
        for block in [
            "toolCall",
            "tool_use",
            "function_call",
            "anthropicServerTool",
            "image",
            "other",
        ] {
            let mut row = record.clone();
            row["message"]["content"][0] = json!({"type":block});
            assert_error(&row);
        }
        for content in [
            json!("part"),
            json!([]),
            json!([{"type":"text","text":" "}]),
            json!([{"type":"text","text":"\u{feff}"}]),
        ] {
            let mut row = record.clone();
            row["message"]["content"] = content;
            assert_error(&row);
        }
        let mut row = record.clone();
        row["message"]["content"][0] = json!({"type":"text","text":false});
        assert_error(&row);
        let mut other = record;
        other["message"]["role"] = json!("toolResult");
        assert_eq!(parse(&other).kind, PtyRuntimeEventKind::Activity);
    }

    #[test]
    fn runtime_cursor_does_not_replay_a_historical_error() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "omp-desktop-runtime-seed-{}-{nonce}.jsonl",
            std::process::id()
        ));
        fs::write(
            &path,
            b"{\"type\":\"message\",\"id\":\"error-1\",\"timestamp\":\"2026-08-09T10:00:00Z\",\"message\":{\"role\":\"assistant\",\"stopReason\":\"error\",\"errorMessage\":\"old failure\"}}\n",
        )
        .expect("historical error fixture should be writable");
        let mut cursor = RuntimeWatchCursor::at_end(&path, None);
        let mut events = Vec::new();
        poll_runtime_file(&path, &mut cursor, || {}, |line| events.push(line.to_vec()));

        let mut file = fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .expect("historical error fixture should be appendable");
        file.write_all(
            b"{\"type\":\"message\",\"id\":\"user-2\",\"timestamp\":\"2026-08-09T10:00:01Z\",\"message\":{\"role\":\"user\"}}\n",
        )
        .expect("live activity should be appendable");
        poll_runtime_file(&path, &mut cursor, || {}, |line| events.push(line.to_vec()));
        fs::remove_file(&path).expect("historical error fixture should be removable");

        assert_eq!(events.len(), 1);
        let event =
            runtime_event_from_line("terminal-1", &events[0]).expect("live activity should parse");
        assert_eq!(event.activity.as_deref(), Some("thinking"));
    }

    #[test]
    fn runtime_watcher_baselines_history_after_transient_absence() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "omp-desktop-runtime-absent-{}-{nonce}.jsonl",
            std::process::id()
        ));
        let mut cursor = RuntimeWatchCursor::at_end(&path, None);
        let mut events = Vec::new();

        fs::write(
            &path,
            b"{\"type\":\"message\",\"id\":\"error-1\",\"timestamp\":\"2026-08-09T10:00:00Z\",\"message\":{\"role\":\"assistant\",\"stopReason\":\"error\",\"errorMessage\":\"historical\"}}\n",
        )
        .expect("late historical fixture should be writable");
        poll_runtime_file(&path, &mut cursor, || {}, |line| events.push(line.to_vec()));
        assert!(events.is_empty());

        let mut file = fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .expect("late historical fixture should be appendable");
        file.write_all(
            b"{\"type\":\"message\",\"id\":\"user-2\",\"timestamp\":\"2026-08-09T10:00:01Z\",\"message\":{\"role\":\"user\"}}\n",
        )
        .expect("live activity should be appendable");
        poll_runtime_file(&path, &mut cursor, || {}, |line| events.push(line.to_vec()));
        fs::remove_file(&path).expect("late historical fixture should be removable");

        assert_eq!(events.len(), 1);
        let event =
            runtime_event_from_line("terminal-1", &events[0]).expect("live activity should parse");
        assert_eq!(event.activity.as_deref(), Some("thinking"));
    }

    #[test]
    fn runtime_watcher_catches_up_events_after_rewrite() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "omp-desktop-runtime-rewrite-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("rewrite fixture directory should be writable");
        let path = directory.join("session.jsonl");
        let baseline = concat!(
            "{\"type\":\"session\",\"id\":\"session-1\",\"timestamp\":\"2026-08-09T10:00:00Z\"}\n",
            "{\"type\":\"message\",\"id\":\"user-1\",\"timestamp\":\"2026-08-09T10:00:01Z\",\"message\":{\"role\":\"user\"}}\n"
        );
        fs::write(&path, baseline).expect("baseline fixture should be writable");
        let mut cursor = RuntimeWatchCursor::at_end(&path, None);
        fs::write(
            &path,
            format!(
                "{{\"type\":\"title_change\",\"id\":\"title-0\",\"timestamp\":\"2026-08-09T09:59:59Z\",\"title\":\"rewritten\"}}\n{baseline}{{\"type\":\"retry_fallback_applied\",\"id\":\"fallback-1\",\"timestamp\":\"2026-08-09T10:00:02Z\",\"from\":\"provider/primary\",\"to\":\"provider/fallback\",\"role\":\"default\"}}\n{{\"type\":\"model_change\",\"id\":\"model-1\",\"timestamp\":\"2026-08-09T10:00:03Z\",\"model\":\"provider/fallback\",\"role\":\"fallback\"}}\n"
            ),
        )
        .expect("rewritten fixture should be writable");
        let mut resets = 0;
        let mut events = Vec::new();

        poll_runtime_file(
            &path,
            &mut cursor,
            || resets += 1,
            |line| {
                if let Some(event) = runtime_event_from_line("terminal-1", line) {
                    events.push(event);
                }
            },
        );
        fs::remove_dir_all(&directory).expect("rewrite fixture directory should be removable");

        assert_eq!(resets, 1);
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].kind, PtyRuntimeEventKind::RetryFallbackApplied);
        assert_eq!(events[1].kind, PtyRuntimeEventKind::ModelChange);
    }

    #[test]
    fn runtime_watcher_filters_timestamped_history_after_exact_checkpoint() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "omp-desktop-runtime-exact-filter-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("exact filter directory should be writable");
        let path = directory.join("session.jsonl");
        let checkpoint = "{\"type\":\"message\",\"id\":\"checkpoint\",\"timestamp\":\"2026-08-09T10:00:03Z\",\"message\":{\"role\":\"user\"}}\n";
        fs::write(&path, checkpoint).expect("exact filter baseline should be writable");
        let mut cursor = RuntimeWatchCursor::at_end(&path, None);
        fs::write(
            &path,
            format!(
                "{{\"type\":\"title_change\",\"id\":\"title\",\"timestamp\":\"2026-08-09T10:00:00Z\",\"title\":\"rewritten\"}}\n{checkpoint}{{\"type\":\"message\",\"id\":\"historical-error\",\"timestamp\":\"2026-08-09T10:00:02Z\",\"message\":{{\"role\":\"assistant\",\"stopReason\":\"error\",\"errorMessage\":\"historical\"}}}}\n{{\"type\":\"message\",\"message\":{{\"role\":\"user\"}}}}\n{{\"type\":\"retry_fallback_applied\",\"id\":\"live-fallback\",\"timestamp\":\"2026-08-09T10:00:04Z\",\"from\":\"provider/primary\",\"to\":\"provider/fallback\",\"role\":\"default\"}}\n"
            ),
        )
        .expect("exact filter replacement should be writable");
        let mut events = Vec::new();

        poll_runtime_file(
            &path,
            &mut cursor,
            || {},
            |line| {
                if let Some(event) = runtime_event_from_line("terminal-1", line) {
                    events.push(event);
                }
            },
        );
        fs::remove_dir_all(&directory).expect("exact filter directory should be removable");

        assert_eq!(events.len(), 2);
        assert_eq!(events[0].kind, PtyRuntimeEventKind::Activity);
        assert_eq!(events[0].activity.as_deref(), Some("thinking"));
        assert_eq!(events[1].kind, PtyRuntimeEventKind::RetryFallbackApplied);
    }

    #[test]
    fn runtime_watcher_catches_up_a_disjoint_rotated_segment() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "omp-desktop-runtime-rotation-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("rotation fixture directory should be writable");
        let path = directory.join("session.jsonl");
        fs::write(
            &path,
            b"{\"type\":\"message\",\"id\":\"old-1\",\"timestamp\":\"2026-08-09T10:00:00Z\",\"message\":{\"role\":\"user\"}}\n",
        )
        .expect("old segment should be writable");
        let mut cursor = RuntimeWatchCursor::at_end(&path, None);
        fs::rename(&path, directory.join("session.old.jsonl"))
            .expect("old segment should be rotatable");
        fs::write(
            &path,
            b"{\"type\":\"retry_fallback_applied\",\"id\":\"new-1\",\"timestamp\":\"2026-08-09T10:00:00Z\",\"from\":\"provider/primary\",\"to\":\"provider/fallback\",\"role\":\"default\"}\n",
        )
        .expect("new segment should be writable");
        let mut events = Vec::new();

        poll_runtime_file(
            &path,
            &mut cursor,
            || {},
            |line| {
                if let Some(event) = runtime_event_from_line("terminal-1", line) {
                    events.push(event);
                }
            },
        );
        fs::remove_dir_all(&directory).expect("rotation fixture directory should be removable");

        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, PtyRuntimeEventKind::RetryFallbackApplied);
    }

    #[test]
    fn runtime_watcher_filters_every_watermark_recovery_line() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "omp-desktop-runtime-watermark-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("watermark fixture directory should be writable");
        let path = directory.join("session.jsonl");
        fs::write(
            &path,
            b"{\"type\":\"message\",\"id\":\"old-user\",\"timestamp\":\"2026-08-09T10:00:03Z\",\"message\":{\"role\":\"user\"}}\n",
        )
        .expect("watermark baseline should be writable");
        let mut cursor = RuntimeWatchCursor::at_end(&path, None);
        fs::rename(&path, directory.join("session.old.jsonl"))
            .expect("watermark baseline should be rotatable");
        fs::write(
            &path,
            concat!(
                "{\"type\":\"message\",\"id\":\"historical-before\",\"timestamp\":\"2026-08-09T10:00:01Z\",\"message\":{\"role\":\"assistant\",\"stopReason\":\"error\",\"errorMessage\":\"historical before\"}}\n",
                "{\"type\":\"message\",\"id\":\"live-error\",\"timestamp\":\"2026-08-09T10:00:04Z\",\"message\":{\"role\":\"assistant\",\"stopReason\":\"error\",\"errorMessage\":\"live failure\"}}\n",
                "{\"type\":\"retry_fallback_applied\",\"id\":\"historical-after\",\"timestamp\":\"2026-08-09T10:00:02Z\",\"from\":\"provider/primary\",\"to\":\"provider/fallback\",\"role\":\"default\"}\n"
            ),
        )
        .expect("watermark replacement should be writable");
        let mut events = Vec::new();

        poll_runtime_file(
            &path,
            &mut cursor,
            || {},
            |line| {
                if let Some(event) = runtime_event_from_line("terminal-1", line) {
                    events.push(event);
                }
            },
        );
        fs::remove_dir_all(&directory).expect("watermark fixture directory should be removable");

        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, PtyRuntimeEventKind::ModelError);
        assert_eq!(events[0].error_message.as_deref(), Some("live failure"));
    }

    #[test]
    fn runtime_watcher_distinguishes_reused_ids_by_timestamp() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "omp-desktop-runtime-reused-id-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("reused id directory should be writable");
        let path = directory.join("session.jsonl");
        fs::write(
            &path,
            b"{\"type\":\"message\",\"id\":\"shared\",\"timestamp\":\"2026-08-09T10:00:03Z\",\"message\":{\"role\":\"user\"}}\n",
        )
        .expect("reused id baseline should be writable");
        let mut cursor = RuntimeWatchCursor::at_end(&path, None);
        fs::rename(&path, directory.join("baseline.jsonl"))
            .expect("reused id baseline should be rotatable");
        fs::write(
            &path,
            concat!(
                "{\"type\":\"retry_fallback_applied\",\"id\":\"shared\",\"timestamp\":\"2026-08-09T10:00:04Z\",\"from\":\"provider/primary\",\"to\":\"provider/fallback\",\"role\":\"default\"}\n",
                "{\"type\":\"message\",\"id\":\"shared\",\"timestamp\":\"2026-08-09T10:00:03Z\",\"message\":{\"role\":\"user\"}}\n"
            ),
        )
        .expect("reused id replacement should be writable");
        let mut events = Vec::new();

        poll_runtime_file(
            &path,
            &mut cursor,
            || {},
            |line| {
                if let Some(event) = runtime_event_from_line("terminal-1", line) {
                    events.push(event);
                }
            },
        );
        fs::remove_dir_all(&directory).expect("reused id directory should be removable");

        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, PtyRuntimeEventKind::RetryFallbackApplied);
    }

    #[test]
    fn runtime_watcher_uses_watermark_for_ambiguous_legacy_checkpoints() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "omp-desktop-runtime-ambiguous-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("ambiguous checkpoint directory should be writable");
        let path = directory.join("session.jsonl");
        fs::write(
            &path,
            concat!(
                "{\"type\":\"message\",\"id\":\"old-user\",\"timestamp\":\"2026-08-09T10:00:03Z\",\"message\":{\"role\":\"user\"}}\n",
                "{\"type\":\"custom\",\"customType\":\"tool_execution_end\"}\n"
            ),
        )
        .expect("ambiguous checkpoint baseline should be writable");
        let mut cursor = RuntimeWatchCursor::at_end(&path, None);
        fs::rename(&path, directory.join("baseline.jsonl"))
            .expect("ambiguous checkpoint baseline should be rotatable");
        fs::write(
            &path,
            concat!(
                "{\"type\":\"message\",\"id\":\"live-error\",\"timestamp\":\"2026-08-09T10:00:04Z\",\"message\":{\"role\":\"assistant\",\"stopReason\":\"error\",\"errorMessage\":\"live failure\"}}\n",
                "{\"type\":\"custom\",\"customType\":\"tool_execution_end\"}\n",
                "{\"type\":\"custom\",\"customType\":\"tool_execution_end\"}\n"
            ),
        )
        .expect("ambiguous checkpoint replacement should be writable");
        let mut events = Vec::new();

        poll_runtime_file(
            &path,
            &mut cursor,
            || {},
            |line| {
                if let Some(event) = runtime_event_from_line("terminal-1", line) {
                    events.push(event);
                }
            },
        );
        fs::remove_dir_all(&directory).expect("ambiguous checkpoint directory should be removable");

        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, PtyRuntimeEventKind::ModelError);
        assert_eq!(events[0].error_message.as_deref(), Some("live failure"));
    }

    #[test]
    fn runtime_recovery_keeps_one_open_snapshot_across_a_second_rotation() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "omp-desktop-runtime-double-rotation-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("double rotation directory should be writable");
        let path = directory.join("session.jsonl");
        fs::write(
            &path,
            b"{\"type\":\"message\",\"id\":\"old-user\",\"timestamp\":\"2026-08-09T10:00:00Z\",\"message\":{\"role\":\"user\"}}\n",
        )
        .expect("double rotation baseline should be writable");
        let mut cursor = RuntimeWatchCursor::at_end(&path, None);
        fs::rename(&path, directory.join("baseline.jsonl"))
            .expect("double rotation baseline should be rotatable");
        fs::write(
            &path,
            b"{\"type\":\"retry_fallback_applied\",\"id\":\"segment-1\",\"timestamp\":\"2026-08-09T10:00:01Z\",\"from\":\"provider/primary\",\"to\":\"provider/fallback\",\"role\":\"default\"}\n",
        )
        .expect("first replacement should be writable");
        let held_file = fs::File::open(&path).expect("first replacement should be openable");

        fs::rename(&path, directory.join("segment-1.jsonl"))
            .expect("first replacement should remain rotatable while open");
        fs::write(
            &path,
            b"{\"type\":\"model_change\",\"id\":\"segment-2\",\"timestamp\":\"2026-08-09T10:00:02Z\",\"model\":\"provider/fallback\",\"role\":\"fallback\"}\n",
        )
        .expect("second replacement should be writable");

        let RuntimeRecovery {
            mut file,
            length,
            cursor: next,
            filter,
            ..
        } = recover_runtime_cursor(held_file, &mut cursor, None)
            .expect("held replacement should recover as one snapshot");
        cursor = next;
        let mut ids = Vec::new();
        read_runtime_tail(
            &mut file,
            length,
            &mut cursor,
            filter.as_ref(),
            None,
            &mut |line, _, _| {
                let value = serde_json::from_slice::<serde_json::Value>(line)
                    .expect("recovered line should stay valid JSON");
                ids.push(
                    value["id"]
                        .as_str()
                        .expect("recovered id should exist")
                        .to_owned(),
                );
            },
        );
        poll_runtime_file(
            &path,
            &mut cursor,
            || {},
            |line| {
                let value = serde_json::from_slice::<serde_json::Value>(line)
                    .expect("next rotation line should stay valid JSON");
                ids.push(
                    value["id"]
                        .as_str()
                        .expect("next rotation id should exist")
                        .to_owned(),
                );
            },
        );
        fs::remove_dir_all(&directory).expect("double rotation directory should be removable");

        assert_eq!(ids, ["segment-1", "segment-2"]);
    }
    #[cfg(windows)]
    #[test]
    fn runtime_file_identity_changes_across_a_windows_replacement() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "omp-desktop-runtime-windows-identity-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("identity directory should be writable");
        let path = directory.join("session.jsonl");
        fs::write(&path, b"old\n").expect("old identity fixture should be writable");
        let old_file = fs::File::open(&path).expect("old identity fixture should be openable");
        let old_metadata = old_file
            .metadata()
            .expect("old identity metadata should be readable");
        let old_identity = RuntimeFileIdentity::from_file(&old_file, &old_metadata);

        fs::rename(&path, directory.join("old.jsonl"))
            .expect("old identity fixture should remain rotatable while open");
        fs::write(&path, b"new\n").expect("new identity fixture should be writable");
        let new_file = fs::File::open(&path).expect("new identity fixture should be openable");
        let new_metadata = new_file
            .metadata()
            .expect("new identity metadata should be readable");
        let new_identity = RuntimeFileIdentity::from_file(&new_file, &new_metadata);
        fs::remove_dir_all(&directory).expect("identity directory should be removable");

        assert!(old_identity.file_id.is_some());
        assert!(new_identity.file_id.is_some());
        assert_ne!(old_identity, new_identity);
    }

    #[test]
    fn runtime_watcher_skips_unordered_legacy_history_after_reset() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "omp-desktop-runtime-watcher-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("fixture directory should be writable");
        let path = directory.join("session.jsonl");
        fs::write(
            &path,
            b"{\"type\":\"message\",\"message\":{\"role\":\"user\"}}\n",
        )
        .expect("initial runtime fixture should be writable");
        let mut cursor = RuntimeWatchCursor::at_end(&path, None);
        let mut resets = 0;
        let mut activities = Vec::new();

        poll_runtime_file(
            &path,
            &mut cursor,
            || resets += 1,
            |line| {
                if let Some(event) = runtime_event_from_line("terminal-1", line) {
                    activities.extend(event.activity);
                }
            },
        );
        assert_eq!(resets, 0);
        assert!(activities.is_empty());

        fs::write(
            &path,
            b"{\"type\":\"message\",\"message\":{\"role\":\"assistant\",\"stopReason\":\"stop\"}}\n",
        )
        .expect("runtime fixture should be rewritable");
        poll_runtime_file(
            &path,
            &mut cursor,
            || resets += 1,
            |line| {
                if let Some(event) = runtime_event_from_line("terminal-1", line) {
                    activities.extend(event.activity);
                }
            },
        );
        assert_eq!(resets, 1);
        assert!(activities.is_empty());

        let mut file = fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .expect("rewritten runtime fixture should be appendable");
        file.write_all(b"{\"type\":\"message\",\"message\":{\"role\":\"user\"}}\n")
            .expect("new runtime activity should be appendable");
        poll_runtime_file(
            &path,
            &mut cursor,
            || resets += 1,
            |line| {
                if let Some(event) = runtime_event_from_line("terminal-1", line) {
                    activities.extend(event.activity);
                }
            },
        );
        assert_eq!(activities, ["thinking"]);

        fs::rename(&path, directory.join("rotated.jsonl"))
            .expect("runtime fixture should be rotatable");
        fs::write(
            &path,
            b"{\"type\":\"message\",\"message\":{\"role\":\"user\"}}\n",
        )
        .expect("rotated runtime fixture should be replaceable");
        poll_runtime_file(
            &path,
            &mut cursor,
            || resets += 1,
            |line| {
                if let Some(event) = runtime_event_from_line("terminal-1", line) {
                    activities.extend(event.activity);
                }
            },
        );
        assert_eq!(resets, 2);
        assert_eq!(activities, ["thinking"]);

        let mut file = fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .expect("rotated runtime fixture should be appendable");
        file.write_all(
            b"{\"type\":\"message\",\"message\":{\"role\":\"assistant\",\"stopReason\":\"stop\"}}\n",
        )
        .expect("post-rotation activity should be appendable");
        poll_runtime_file(
            &path,
            &mut cursor,
            || resets += 1,
            |line| {
                if let Some(event) = runtime_event_from_line("terminal-1", line) {
                    activities.extend(event.activity);
                }
            },
        );
        fs::remove_dir_all(&directory).expect("fixture directory should be removable");

        assert_eq!(activities, ["thinking", "idle"]);
    }

    #[test]
    fn runtime_cursor_recovers_middle_maximum_without_replaying_history() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-runtime-middle-watermark-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("runtime fixture root should be creatable");
        let historical = b"{\"type\":\"message\",\"id\":\"middle-max\",\"timestamp\":\"2026-08-09T10:00:07Z\",\"message\":{\"role\":\"assistant\",\"stopReason\":\"error\",\"errorMessage\":\"Historical error must not replay\"}}\n";
        let checkpoint = b"{\"type\":\"model_change\",\"id\":\"old-tail\",\"timestamp\":\"2026-08-09T10:00:03Z\",\"model\":\"provider/old\"}\n";
        let fresh = b"{\"type\":\"model_change\",\"id\":\"fresh\",\"timestamp\":\"2026-08-09T10:00:08Z\",\"model\":\"provider/new\"}\n";
        for (name, atomic, original_truncated) in [
            ("atomic", true, false),
            ("in-place", false, false),
            ("truncated-original", true, true),
        ] {
            let path = root.join(format!("{name}.jsonl"));
            let mut original = fs::File::create(&path).expect("large history should be creatable");
            original
                .write_all(b"{\"type\":\"session\",\"id\":\"header\",\"timestamp\":\"2026-08-09T10:00:00Z\"}\n")
                .expect("session header should be writable");
            original
                .seek(SeekFrom::Start(
                    super::RUNTIME_BASELINE_REGION_BYTES + 1024 * 1024,
                ))
                .expect("middle gap should be seekable");
            original
                .write_all(b"\n")
                .expect("middle boundary should be writable");
            original
                .write_all(historical)
                .expect("middle maximum should be writable");
            original
                .seek(SeekFrom::Start(super::RUNTIME_BASELINE_REGION_BYTES * 4))
                .expect("tail should be seekable");
            original
                .write_all(b"\n")
                .expect("tail boundary should be writable");
            original
                .write_all(checkpoint)
                .expect("historical checkpoint should be writable");
            drop(original);
            let mut cursor = RuntimeWatchCursor::default();
            let mut events = Vec::new();
            poll_runtime_file(
                &path,
                &mut cursor,
                || {},
                |line| {
                    if let Some(event) = runtime_event_from_line("terminal-1", line) {
                        events.push(event);
                    }
                },
            );
            assert!(events.is_empty(), "initial history must stay silent");

            if atomic {
                // A post-baseline append is still fresh even if it exists on the pinned inode.
                fs::OpenOptions::new()
                    .append(true)
                    .open(&path)
                    .expect("old snapshot should still be appendable")
                    .write_all(fresh)
                    .expect("fresh old-inode append should be writable");
                let pinned = root.join(format!("pinned-{name}.jsonl"));
                fs::rename(&path, &pinned).expect("old inode should be replaceable");
                if original_truncated {
                    fs::OpenOptions::new()
                        .write(true)
                        .open(pinned)
                        .expect("detached original should be writable")
                        .set_len(0)
                        .expect("detached original should be truncatable");
                }
            }
            let mut replacement = fs::File::create(&path).expect("replacement should be writable");
            replacement
                .write_all(historical)
                .expect("historical maximum should be retained");
            if atomic && !original_truncated {
                // Timestamp recovery must work even when a fresh event precedes the checkpoint.
                replacement
                    .write_all(fresh)
                    .expect("reordered fresh event should be writable");
            }
            replacement
                .write_all(checkpoint)
                .expect("tail checkpoint should be retained");
            if !atomic || original_truncated {
                replacement
                    .write_all(fresh)
                    .expect("fresh tail should be writable");
            }
            drop(replacement);
            for _ in 0..2 {
                poll_runtime_file(
                    &path,
                    &mut cursor,
                    || {},
                    |line| {
                        if let Some(event) = runtime_event_from_line("terminal-1", line) {
                            events.push(event);
                        }
                    },
                );
            }
            assert_eq!(
                events.len(),
                1,
                "historical middle error must not replay ({name})"
            );
            assert_eq!(events[0].kind, PtyRuntimeEventKind::ModelChange);
            assert_eq!(events[0].model.as_deref(), Some("provider/new"));
            assert!(events[0].error_message.is_none());

            // A recovered cursor observes every appended byte, including a new middle
            // maximum after this second file grows beyond the startup window budget.
            let middle = b"{\"type\":\"model_change\",\"id\":\"second-middle\",\"timestamp\":\"2026-08-09T10:00:10Z\",\"model\":\"provider/middle\"}\n";
            let tail = b"{\"type\":\"model_change\",\"id\":\"second-tail\",\"timestamp\":\"2026-08-09T10:00:09Z\",\"model\":\"provider/tail\"}\n";
            let newest = b"{\"type\":\"model_change\",\"id\":\"newest\",\"timestamp\":\"2026-08-09T10:00:11Z\",\"model\":\"provider/latest\"}\n";
            let mut growing = fs::OpenOptions::new()
                .write(true)
                .open(&path)
                .expect("recovered file should be extendable");
            growing
                .seek(SeekFrom::Start(
                    super::RUNTIME_BASELINE_REGION_BYTES + 1024 * 1024,
                ))
                .expect("new middle should be seekable");
            growing
                .write_all(b"\n")
                .expect("new middle boundary should be writable");
            growing
                .write_all(middle)
                .expect("new middle maximum should be writable");
            growing
                .seek(SeekFrom::Start(super::RUNTIME_BASELINE_REGION_BYTES * 4))
                .expect("new tail should be seekable");
            growing
                .write_all(b"\n")
                .expect("new tail boundary should be writable");
            growing
                .write_all(tail)
                .expect("new tail checkpoint should be writable");
            drop(growing);
            poll_runtime_file(
                &path,
                &mut cursor,
                || {},
                |line| {
                    if let Some(event) = runtime_event_from_line("terminal-1", line) {
                        events.push(event);
                    }
                },
            );
            fs::rename(&path, root.join(format!("second-{name}.old.jsonl")))
                .expect("second large file should be rotatable");
            let mut replacement =
                fs::File::create(&path).expect("second replacement should be writable");
            replacement
                .write_all(middle)
                .expect("second middle maximum should be retained");
            replacement
                .write_all(newest)
                .expect("newest event should be writable");
            replacement
                .write_all(tail)
                .expect("second checkpoint should be retained");
            drop(replacement);
            for _ in 0..2 {
                poll_runtime_file(
                    &path,
                    &mut cursor,
                    || {},
                    |line| {
                        if let Some(event) = runtime_event_from_line("terminal-1", line) {
                            events.push(event);
                        }
                    },
                );
            }
            assert_eq!(
                events
                    .iter()
                    .map(|event| event.model.as_deref())
                    .collect::<Vec<_>>(),
                [
                    Some("provider/new"),
                    Some("provider/middle"),
                    Some("provider/tail"),
                    Some("provider/latest")
                ],
                "second rotation must neither replay old middle nor drop the reordered fresh event"
            );
        }
        fs::remove_dir_all(&root).expect("middle watermark fixture should be removable");
    }

    #[test]
    fn runtime_cursor_tail_title_has_a_budget_without_overriding_the_title_slot() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-runtime-tail-title-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("title fixture root should be creatable");
        for title_slot in [None, Some("Current title")] {
            let path = root.join(format!("{}.jsonl", title_slot.is_some()));
            let mut file =
                fs::File::create(&path).expect("large title history should be creatable");
            if let Some(title) = title_slot {
                writeln!(file, "{{\"type\":\"title\",\"title\":\"{title}\"}}")
                    .expect("title slot should be writable");
            }
            for index in 0..80 {
                writeln!(file, "{{\"type\":\"custom\",\"id\":\"prefix-{index}\"}}")
                    .expect("dense valid prefix should be writable");
            }
            file.seek(SeekFrom::Start(super::RUNTIME_BASELINE_REGION_BYTES * 3))
                .expect("tail title should be seekable");
            file.write_all(b"\n{\"type\":\"title_change\",\"title\":\"Tail title\"}\n")
                .expect("tail title should be writable");
            drop(file);
            let mut cursor = RuntimeWatchCursor::at_end(&path, None);
            assert_eq!(
                cursor.take_baseline_session_title(),
                (Some(title_slot.unwrap_or("Tail title").to_owned()), true)
            );
            let mut historical_titles = Vec::new();
            for _ in 0..2 {
                poll_runtime_file(
                    &path,
                    &mut cursor,
                    || {},
                    |line| {
                        if let Some(title) = session_title_from_line(line) {
                            historical_titles.push(title);
                        }
                    },
                );
            }
            assert!(
                historical_titles.is_empty(),
                "baseline title must not replay as live"
            );
        }
        fs::remove_dir_all(&root).expect("title fixture should be removable");
    }

    #[test]
    fn runtime_cursor_seeds_rewrite_recovery_across_a_large_history_gap() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "omp-desktop-runtime-gap-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("large history directory should be writable");
        let checkpoint = "{\"type\":\"message\",\"id\":\"checkpoint\",\"timestamp\":\"2026-08-09T10:00:02Z\",\"message\":{\"role\":\"assistant\",\"stopReason\":\"error\",\"errorMessage\":\"historical\"}}\n";
        let live = "{\"type\":\"model_change\",\"id\":\"live\",\"timestamp\":\"2026-08-09T10:00:03Z\",\"model\":\"provider/current\"}\n";
        for starts_at_record in [false, true] {
            let path = directory.join(format!("{starts_at_record}.jsonl"));
            let mut file = fs::File::create(&path).expect("large history should be writable");
            file.write_all(
                b"{\"type\":\"title\",\"title\":\"Large session\"}\n{\"type\":\"session\",\"id\":\"session\",\"timestamp\":\"2026-08-09T10:00:00Z\"}\n",
            )
            .expect("baseline title and header should be writable");
            let region = super::RUNTIME_BASELINE_REGION_BYTES;
            if starts_at_record {
                file.seek(SeekFrom::Start(2 * region - 1))
                    .expect("tail boundary should be seekable");
                file.write_all(b"\n")
                    .expect("record boundary should be writable");
                file.write_all(checkpoint.as_bytes())
                    .expect("first tail record should be writable");
                file.seek(SeekFrom::Start(3 * region - 1))
                    .expect("oversized trailing record should be seekable");
                file.write_all(b"\n")
                    .expect("oversized trailing record should terminate");
            } else {
                file.seek(SeekFrom::Start(3 * region))
                    .expect("large history gap should be seekable");
                file.write_all(
                    b"{\"type\":\"model_change\",\"id\":\"clipped\",\"timestamp\":\"2026-08-09T10:00:01Z\",\"model\":\"provider/historical\"}\n",
                )
                .expect("JSON-looking suffix of an oversized row should be writable");
                file.write_all(checkpoint.as_bytes())
                    .expect("final historical record should be writable");
            }
            drop(file);
            let mut cursor = RuntimeWatchCursor::at_end(&path, None);
            assert_eq!(
                cursor.take_baseline_session_title(),
                (Some("Large session".to_owned()), true)
            );
            let mut events = Vec::new();
            poll_runtime_file(
                &path,
                &mut cursor,
                || {},
                |line| {
                    if let Some(event) = runtime_event_from_line("terminal-1", line) {
                        events.push(event);
                    }
                },
            );
            assert!(events.is_empty(), "historical controls must not replay");
            let mut file = fs::OpenOptions::new()
                .append(true)
                .open(&path)
                .expect("large history should be appendable");
            file.write_all(live.as_bytes())
                .expect("live model should be appendable");
            drop(file);
            poll_runtime_file(
                &path,
                &mut cursor,
                || {},
                |line| {
                    if let Some(event) = runtime_event_from_line("terminal-1", line) {
                        events.push(event);
                    }
                },
            );
            fs::rename(
                &path,
                directory.join(format!("{starts_at_record}.old.jsonl")),
            )
            .expect("large history should be rotatable");
            fs::write(
                &path,
                format!(
                    "{checkpoint}{live}{{\"type\":\"retry_fallback_applied\",\"id\":\"new-fallback\",\"timestamp\":\"2026-08-09T10:00:04Z\",\"from\":\"provider/current\",\"to\":\"provider/fallback\",\"role\":\"default\"}}\n"
                ),
            )
            .expect("replacement segment should be writable");
            poll_runtime_file(
                &path,
                &mut cursor,
                || {},
                |line| {
                    if let Some(event) = runtime_event_from_line("terminal-1", line) {
                        events.push(event);
                    }
                },
            );
            assert_eq!(
                events.len(),
                2,
                "history and the observed model must not replay"
            );
            assert_eq!(events[0].kind, PtyRuntimeEventKind::ModelChange);
            assert_eq!(events[0].model.as_deref(), Some("provider/current"));
            assert_eq!(events[1].kind, PtyRuntimeEventKind::RetryFallbackApplied);
            assert_eq!(events[1].fallback_to.as_deref(), Some("provider/fallback"));
        }
        fs::remove_dir_all(&directory).expect("large history directory should be removable");
    }

    #[test]
    fn runtime_cursor_completes_an_event_pending_at_initial_eof_once() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "omp-desktop-runtime-pending-{}-{nonce}.jsonl",
            std::process::id()
        ));
        fs::write(
            &path,
            concat!(
                "{\"type\":\"message\",\"id\":\"old\",\"timestamp\":\"2026-08-09T10:00:00Z\",\"message\":{\"role\":\"assistant\",\"stopReason\":\"error\",\"errorMessage\":\"historical\"}}\n",
                "{\"type\":\"model_change\",\"id\":\"pending\",\"timestamp\":\"2026-08-09T10:00:01Z\",\"model\":\"provider/",
            ),
        )
        .expect("pending event fixture should be writable");
        let mut cursor = RuntimeWatchCursor::at_end(&path, None);
        let mut file = fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .expect("pending event should be appendable");
        file.write_all(b"new\"}")
            .expect("pending JSON should be completable without a newline");
        let mut models = Vec::new();
        poll_runtime_file(
            &path,
            &mut cursor,
            || {},
            |line| {
                if let Some(event) = runtime_event_from_line("terminal-1", line) {
                    assert_eq!(event.kind, PtyRuntimeEventKind::ModelChange);
                    models.extend(event.model);
                }
            },
        );
        file.write_all(
            b"\n{\"type\":\"model_change\",\"id\":\"next\",\"timestamp\":\"2026-08-09T10:00:02Z\",\"model\":\"provider/next\"}\n",
        )
        .expect("the next event should be appendable");
        poll_runtime_file(
            &path,
            &mut cursor,
            || {},
            |line| {
                if let Some(event) = runtime_event_from_line("terminal-1", line) {
                    assert_eq!(event.kind, PtyRuntimeEventKind::ModelChange);
                    models.extend(event.model);
                }
            },
        );
        drop(file);
        fs::remove_file(&path).expect("pending event fixture should be removable");

        assert_eq!(models, ["provider/new", "provider/next"]);
    }

    #[test]
    fn runtime_cursor_baselines_oversized_and_final_historical_lines() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "omp-desktop-runtime-activity-{}-{nonce}.jsonl",
            std::process::id()
        ));
        let mut contents = vec![b'x'; MAX_RUNTIME_EVENT_LINE + 1];
        contents.push(b'\n');
        contents.extend_from_slice(
            b"{\"type\":\"message\",\"id\":\"idle-1\",\"timestamp\":\"2026-08-09T10:00:00Z\",\"message\":{\"role\":\"assistant\",\"stopReason\":\"stop\"}}",
        );
        fs::write(&path, contents).expect("activity fixture should be writable");
        let mut cursor = RuntimeWatchCursor::at_end(&path, None);
        let mut activities = Vec::new();
        poll_runtime_file(
            &path,
            &mut cursor,
            || {},
            |line| {
                if let Some(event) = runtime_event_from_line("terminal-1", line) {
                    activities.extend(event.activity);
                }
            },
        );

        let mut file = fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .expect("activity fixture should be appendable");
        file.write_all(
            b"\n{\"type\":\"message\",\"id\":\"user-2\",\"timestamp\":\"2026-08-09T10:00:01Z\",\"message\":{\"role\":\"user\"}}\n",
        )
        .expect("live activity should be appendable");
        poll_runtime_file(
            &path,
            &mut cursor,
            || {},
            |line| {
                if let Some(event) = runtime_event_from_line("terminal-1", line) {
                    activities.extend(event.activity);
                }
            },
        );
        fs::remove_file(&path).expect("activity fixture should be removable");

        assert_eq!(activities, ["thinking"]);
    }

    #[test]
    fn thinking_cycle_matches_omp_order() {
        assert_eq!(
            thinking_cycle(&["low".to_owned(), "xhigh".to_owned(), "max".to_owned()]),
            ["off", "auto", "low", "xhigh", "max"]
        );

        let levels = thinking_cycle(&["low".to_owned(), "high".to_owned()]);
        assert_eq!(normalize_thinking_level("xhigh", &levels), "high");
        assert_eq!(normalize_thinking_level("medium", &levels), "low");
        assert_eq!(normalize_thinking_level("inherit", &levels), "off");
    }

    #[test]
    fn terminal_breadcrumb_waits_for_parseable_session() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "omp-desktop-breadcrumb-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("fixture directory should be writable");
        let session_path = directory.join("session.jsonl");
        fs::write(&session_path, "{}\n").expect("session fixture should be writable");
        fs::write(
            directory.join("apple-terminal-1"),
            format!("/tmp/project\n{}\n", session_path.display()),
        )
        .expect("breadcrumb fixture should be writable");

        assert!(discover_session(
            "apple-terminal-1",
            "/tmp/project",
            &directory,
            &HashMap::new(),
            None,
        )
        .is_none());
        fs::write(
            &session_path,
            "{\"type\":\"session\",\"id\":\"new-session\",\"timestamp\":\"2026-07-20T12:00:00Z\",\"cwd\":\"/tmp/project\",\"title\":\"New session\"}\n",
        )
        .expect("session header should be writable");

        let Some(SessionDiscovery::Ready {
            resume_path: resolved,
            session,
        }) = discover_session(
            "apple-terminal-1",
            "/tmp/project",
            &directory,
            &HashMap::new(),
            None,
        )
        else {
            panic!("parseable session should be discovered");
        };
        fs::remove_dir_all(&directory).expect("fixture directory should be removable");

        assert_eq!(resolved, session_path.to_string_lossy());
        assert_eq!(session.id, "new-session");
    }

    #[test]
    fn fresh_terminal_breadcrumb_tracks_lazy_session_until_materialized() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "omp-desktop-fresh-breadcrumb-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("fixture directory should be writable");
        let session_path = directory.join("lazy-session.jsonl");
        fs::write(
            directory.join("apple-terminal-1"),
            format!("/tmp/project\n{}\nfresh\n", session_path.display()),
        )
        .expect("fresh breadcrumb should be writable");

        let Some(SessionDiscovery::PendingFresh { resume_path }) = discover_session(
            "apple-terminal-1",
            "/tmp/project",
            &directory,
            &HashMap::new(),
            None,
        ) else {
            panic!("fresh breadcrumb should preserve the lazy session path");
        };
        assert_eq!(resume_path, session_path.to_string_lossy());

        fs::write(
            &session_path,
            "{\"type\":\"session\",\"id\":\"lazy-session\",\"timestamp\":\"2026-07-20T12:00:00Z\",\"cwd\":\"/tmp/project\"}\n",
        )
        .expect("lazy session should materialize");
        assert!(matches!(
            discover_session(
                "apple-terminal-1",
                "/tmp/project",
                &directory,
                &HashMap::new(),
                None,
            ),
            Some(SessionDiscovery::Ready { .. })
        ));

        fs::remove_dir_all(&directory).expect("fixture directory should be removable");
    }

    #[test]
    fn terminal_breadcrumb_discovers_handoff_path_after_initial_session() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "omp-desktop-breadcrumb-handoff-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("fixture directory should be writable");

        let old_path = directory.join("old-session.jsonl");
        let new_path = directory.join("new-session.jsonl");
        fs::write(
            &old_path,
            "{\"type\":\"session\",\"id\":\"old-session\",\"timestamp\":\"2026-07-20T12:00:00Z\",\"cwd\":\"/tmp/project\"}\n",
        )
        .expect("old session should be writable");
        fs::write(
            &new_path,
            "{\"type\":\"session\",\"id\":\"handoff-session\",\"timestamp\":\"2026-07-20T12:01:00Z\",\"cwd\":\"/tmp/project\"}\n",
        )
        .expect("handoff session should be writable");

        let breadcrumb = directory.join("apple-terminal-1");
        fs::write(
            &breadcrumb,
            format!("/tmp/project\n{}\n", old_path.display()),
        )
        .expect("initial breadcrumb should be writable");

        let Some(SessionDiscovery::Ready {
            resume_path: resolved_old,
            session: old_session,
        }) = discover_session(
            "apple-terminal-1",
            "/tmp/project",
            &directory,
            &HashMap::new(),
            None,
        )
        else {
            panic!("initial session should be discovered");
        };
        assert_eq!(resolved_old, old_path.to_string_lossy());
        assert_eq!(old_session.id, "old-session");

        fs::write(
            &breadcrumb,
            format!("/tmp/project\n{}\n", new_path.display()),
        )
        .expect("handoff breadcrumb should be writable");

        let old_path_string = old_path.to_string_lossy().into_owned();
        let Some(SessionDiscovery::Ready {
            resume_path: resolved_new,
            session: new_session,
        }) = discover_session(
            "apple-terminal-1",
            "/tmp/project",
            &directory,
            &HashMap::new(),
            Some(&old_path_string),
        )
        else {
            panic!("handoff session should be discovered");
        };
        assert_eq!(resolved_new, new_path.to_string_lossy());
        assert_eq!(new_session.id, "handoff-session");

        let new_path_string = new_path.to_string_lossy().into_owned();
        assert!(discover_session(
            "apple-terminal-1",
            "/tmp/project",
            &directory,
            &HashMap::new(),
            Some(&new_path_string),
        )
        .is_none());

        fs::remove_dir_all(&directory).expect("fixture directory should be removable");
    }

    #[test]
    fn retained_breadcrumb_baseline_keeps_only_the_exact_prelaunch_entry() {
        let directory = Path::new("synthetic");
        let mut captured: HashMap<_, _> = (0..4096)
            .map(|index| (directory.join(format!("neighbor-{index}")), index as u128))
            .collect();
        let direct = directory.join("pts-42");
        captured.insert(direct.clone(), 17);
        let missing = directory.join("apple-terminal-42");
        let absent = super::own_breadcrumb_snapshot(captured.clone(), &missing);
        assert!(absent.is_empty());
        assert_eq!(
            absent.capacity(),
            HashMap::<PathBuf, u128>::new().capacity()
        );

        let retained = super::own_breadcrumb_snapshot(captured, &direct);
        let expected = HashMap::from([(direct, 17)]);
        assert_eq!(retained, expected);
        assert_eq!(retained.capacity(), expected.capacity());
    }

    #[test]
    fn tracked_terminal_ignores_other_terminal_breadcrumb_changes() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "omp-desktop-breadcrumb-isolation-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("fixture directory should be writable");

        let current_session = directory.join("current.jsonl");
        let other_session = directory.join("other.jsonl");
        fs::write(
            &current_session,
            "{\"type\":\"session\",\"id\":\"current\",\"cwd\":\"/tmp/project\"}\n",
        )
        .expect("current session should be writable");
        fs::write(
            &other_session,
            "{\"type\":\"session\",\"id\":\"other\",\"cwd\":\"/tmp/project\"}\n",
        )
        .expect("other session should be writable");

        let direct = directory.join("apple-terminal-2");
        let other = directory.join("apple-terminal-1");
        fs::write(
            &direct,
            format!("/tmp/project\n{}\n", current_session.display()),
        )
        .expect("direct breadcrumb should be writable");
        fs::write(
            &other,
            format!("/tmp/project\n{}\n", other_session.display()),
        )
        .expect("other breadcrumb should be writable");

        let snapshot = HashMap::from([
            (
                direct.clone(),
                breadcrumb_modified(&direct).expect("direct breadcrumb timestamp"),
            ),
            (other.clone(), 0),
        ]);
        let current_path = current_session.to_string_lossy().into_owned();
        let resolved = resolve_resume_path_for_current(
            "apple-terminal-2",
            "/tmp/project",
            &directory,
            &snapshot,
            Some(&current_path),
        );
        let new_terminal_resolved = resolve_resume_path_for_current(
            "apple-terminal-3",
            "/tmp/project",
            &directory,
            &snapshot,
            None,
        );
        fs::remove_dir_all(&directory).expect("fixture directory should be removable");

        assert!(
            resolved.is_none(),
            "another terminal breadcrumb must not rebind the tracked terminal: {resolved:?}"
        );
        assert!(
            new_terminal_resolved.is_none(),
            "another terminal breadcrumb must not bind a new terminal: {new_terminal_resolved:?}"
        );
    }
    #[test]
    fn saved_terminal_close_waits_for_confirmed_exit_without_dropping_lease_on_timeout() {
        let root =
            std::env::temp_dir().join(format!("omp-saved-close-{:032x}", rand::random::<u128>()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("session.jsonl");
        fs::write(&path, b"synthetic").unwrap();
        let state = TerminalState::default();
        let id = "saved-close-test";
        let mut process = terminal_process(Some(path.to_string_lossy().into_owned()), None);
        process.session_lease =
            Some(SessionLease::acquire(&path, SessionLeasePurpose::Resume, false).unwrap());
        // Controlled boundary: stop already requested, wait/exit acknowledgement withheld.
        process.exit_pending = true;
        process.saved_stop_requested = true;
        let (sender, receiver) = mpsc::sync_channel(1);
        process.exit_waiter = Some(receiver);
        let output = process.output.clone();
        lock_processes(&state).insert(id.to_owned(), process);

        assert!(super::close_saved_terminal_in_state(id, &state, Duration::ZERO).is_err());
        assert!(lock_processes(&state)
            .get(id)
            .unwrap()
            .exit_waiter
            .is_some());
        assert!(SessionLease::acquire(&path, SessionLeasePurpose::Resume, false).is_err());

        #[cfg(unix)]
        let status = {
            use std::os::unix::process::ExitStatusExt;
            Ok(portable_pty::ExitStatus::from(
                std::process::ExitStatus::from_raw(libc::SIGHUP),
            ))
        };
        #[cfg(windows)]
        let status = Ok(portable_pty::ExitStatus::with_exit_code(1));
        super::record_child_wait(lock_processes(&state).get_mut(id).unwrap(), &status);
        let confirmed = super::terminal_child_exit_event(id, status);
        assert!(super::finalize_terminal_exit_in_state(
            &state, id, &output, &confirmed
        ));
        sender.send(()).unwrap();
        let result = super::close_saved_terminal_in_state(id, &state, Duration::ZERO).unwrap();
        assert!(result.confirmed_exit);
        assert!(result.independent_failure.is_none());
        assert!(lock_processes(&state).get(id).is_none());
        assert!(SessionLease::acquire(&path, SessionLeasePurpose::Resume, false).is_ok());
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn saved_terminal_close_recognizes_handled_hangup_only_for_requested_stop() {
        for requested in [false, true] {
            let state = TerminalState::default();
            let id = "handled-hangup";
            let mut process = terminal_process(None, None);
            process.saved_stop_requested = requested;
            let output = process.output.clone();
            let status = Ok(portable_pty::ExitStatus::with_exit_code(129));
            super::record_child_wait(&mut process, &status);
            lock_processes(&state).insert(id.to_owned(), process);
            let event = super::terminal_child_exit_event(id, status);
            assert!(super::finalize_terminal_exit_in_state(
                &state, id, &output, &event
            ));
            let result = super::close_saved_terminal_in_state(id, &state, Duration::ZERO).unwrap();
            assert!(result.confirmed_exit);
            assert_eq!(result.independent_failure.is_some(), !requested);
        }
    }

    #[test]
    fn saved_terminal_close_preserves_a_racing_exit_even_after_kill_succeeds() {
        let state = TerminalState::default();
        let id = "exited-during-stop";
        let mut process = terminal_process(None, None);
        process.saved_stop_requested = true;
        let output = process.output.clone();
        let status = Ok(portable_pty::ExitStatus::with_exit_code(7));
        super::record_child_wait(&mut process, &status);
        lock_processes(&state).insert(id.to_owned(), process);
        let event = super::terminal_child_exit_event(id, status);
        assert!(super::finalize_terminal_exit_in_state(
            &state, id, &output, &event
        ));
        let result = super::close_saved_terminal_in_state(id, &state, Duration::ZERO).unwrap();
        assert_eq!(result.independent_failure.unwrap().exit_code, Some(7));
    }

    #[test]
    fn saved_terminal_close_waits_for_a_racing_exit_after_kill_fails() {
        #[derive(Debug)]
        struct AlreadyExited(mpsc::Sender<()>);
        impl portable_pty::ChildKiller for AlreadyExited {
            fn kill(&mut self) -> std::io::Result<()> {
                self.0.send(()).unwrap();
                Err(std::io::ErrorKind::PermissionDenied.into())
            }
            fn clone_killer(&self) -> Box<dyn portable_pty::ChildKiller + Send + Sync> {
                Box::new(Self(self.0.clone()))
            }
        }
        let state = TerminalState::default();
        let id = "exited-before-kill";
        let mut process = terminal_process(None, None);
        let output = process.output.clone();
        let (stop, attempted) = mpsc::channel();
        let (done, waiter) = mpsc::channel();
        process.killer = Some(Box::new(AlreadyExited(stop)));
        process.exit_waiter = Some(waiter);
        lock_processes(&state).insert(id.to_owned(), process);
        std::thread::scope(|scope| {
            let terminals = &state;
            scope.spawn(move || {
                attempted.recv_timeout(Duration::from_secs(3)).unwrap();
                let event = super::terminal_child_exit_event(
                    id,
                    Ok(portable_pty::ExitStatus::with_exit_code(1)),
                );
                assert!(super::finalize_terminal_exit_in_state(
                    terminals, id, &output, &event
                ));
                done.send(()).unwrap();
            });
            let result =
                super::close_saved_terminal_in_state(id, &state, Duration::from_secs(3)).unwrap();
            assert_eq!(result.independent_failure.unwrap().exit_code, Some(1));
        });
    }

    #[test]
    fn saved_terminal_close_preserves_failure_before_a_stop_request() {
        let state = TerminalState::default();
        let id = "exited-before-stop";
        let mut process = terminal_process(None, None);
        process.exited = true;
        process.exit_code = Some(7);
        process.exit_success = false;
        process.exit_error = Some("independent failure".into());
        lock_processes(&state).insert(id.to_owned(), process);
        let result = super::close_saved_terminal_in_state(id, &state, Duration::ZERO).unwrap();
        assert!(result.confirmed_exit);
        let failure = result.independent_failure.unwrap();
        assert_eq!(failure.exit_code, Some(7));
        assert_eq!(failure.error.as_deref(), Some("independent failure"));
    }

    #[test]
    fn saved_terminal_close_dismisses_a_finalized_wait_error_without_confirming_exit() {
        let state = TerminalState::default();
        let id = "saved-close-finalized-wait-error";
        let mut process = terminal_process(None, None);
        process.exited = true;
        process.exit_code = None;
        lock_processes(&state).insert(id.to_owned(), process);
        assert!(
            !super::close_saved_terminal_in_state(id, &state, Duration::ZERO)
                .unwrap()
                .confirmed_exit
        );
        assert!(lock_processes(&state).get(id).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn ordinary_resume_uses_current_alias_project_without_index_change() {
        use std::os::unix::fs::symlink;

        let _guard = crate::sessions::lock_session_cache_for_test();
        let _names = crate::sessions::IsolatedCodexThreadNames::new();
        let root = tempfile::tempdir().unwrap();
        let session_root = root.path().join("sessions");
        let project_a = root.path().join("project-a");
        let project_b = root.path().join("project-b");
        let alias = root.path().join("alias");
        for directory in [&session_root, &project_a, &project_b] {
            fs::create_dir(directory).unwrap();
        }
        symlink(&project_a, &alias).unwrap();
        let internal = session_root.join("session.jsonl");
        let timestamp = "2026-11-29T15:00:00.000Z";
        let header = serde_json::json!({
            "type":"session", "version":3, "id":"resume-alias", "timestamp":timestamp, "cwd":alias
        });
        let original = format!("{header}\n");
        fs::write(&internal, &original).unwrap();
        let path = internal.to_str().unwrap();
        let a = project_a.to_str().unwrap();
        let b = project_b.to_str().unwrap();
        let identity = super::ResumeIdentity {
            id: "resume-alias".to_owned(),
            cwd: alias.to_str().unwrap().to_owned(),
            created_at: timestamp.to_owned(),
            copy_write_nonce: None,
            file_stamp: None,
        };
        let stamp = fs::metadata(&internal).unwrap();
        assert!(validated_resume_path(path, &session_root, a, None).is_ok());
        assert!(validated_resume_path(path, &session_root, b, None).is_err());
        assert!(validated_resume_path(path, &session_root, a, Some(&identity)).is_ok());
        fs::remove_file(&alias).unwrap();
        symlink(&project_b, &alias).unwrap();
        let unchanged = fs::metadata(&internal).unwrap();
        assert_eq!(unchanged.modified().unwrap(), stamp.modified().unwrap());
        assert_eq!(unchanged.len(), stamp.len());
        // The separate exact-identity route must keep its fresh-header guard.
        assert!(validated_resume_path(path, &session_root, b, Some(&identity)).is_ok());
        assert!(validated_resume_path(path, &session_root, a, Some(&identity)).is_err());
        let altered = super::ResumeIdentity {
            cwd: format!("{}/", alias.display()),
            ..identity
        };
        assert!(validated_resume_path(path, &session_root, b, Some(&altered)).is_err());
        let resumed = validated_resume_path(path, &session_root, b, None);
        assert!(
            resumed.is_ok(),
            "ordinary resume should follow the current literal cwd: {resumed:?}"
        );
        assert!(validated_resume_path(path, &session_root, a, None).is_err());
        assert_eq!(fs::read(&internal).unwrap(), original.as_bytes());
        let unchanged = fs::metadata(&internal).unwrap();
        assert_eq!(unchanged.modified().unwrap(), stamp.modified().unwrap());
        assert_eq!(unchanged.len(), stamp.len());
    }

    #[cfg(unix)]
    fn replace_resume_fixture_with_same_stamp(path: &Path, replacement: &[u8]) {
        let before = fs::metadata(path).unwrap();
        assert_eq!(before.len(), replacement.len() as u64);
        let stage = path.with_extension("replacement");
        fs::write(&stage, replacement).unwrap();
        fs::File::options()
            .write(true)
            .open(&stage)
            .unwrap()
            .set_times(fs::FileTimes::new().set_modified(before.modified().unwrap()))
            .unwrap();
        fs::rename(&stage, path).unwrap();
        let now = fs::metadata(path).unwrap();
        assert_eq!(now.modified().unwrap(), before.modified().unwrap());
        assert_eq!(now.len(), before.len());
        assert_eq!(fs::read(path).unwrap(), replacement);
    }

    #[cfg(unix)]
    #[test]
    fn ordinary_resume_rejects_same_stamp_replacement_after_alias_retarget() {
        use std::os::unix::fs::symlink;

        let _guard = crate::sessions::lock_session_cache_for_test();
        let _names = crate::sessions::IsolatedCodexThreadNames::new();
        let root = tempfile::tempdir().unwrap();
        let session_root = root.path().join("sessions");
        let project_a = root.path().join("alpha");
        let project_b = root.path().join("bravo");
        let project_c = root.path().join("wrong");
        let alias = root.path().join("alias");
        for directory in [&session_root, &project_a, &project_b, &project_c] {
            fs::create_dir(directory).unwrap();
        }
        symlink(&project_a, &alias).unwrap();
        let path = session_root.join("session.jsonl");
        let timestamp = "2026-11-29T15:00:00.000Z";
        let record = |id: &str, cwd: &Path| {
            let header = serde_json::json!({
                "type":"session", "version":3, "id":id, "timestamp":timestamp, "cwd":cwd
            });
            format!("{header}\n")
        };
        let original = record("old", &alias);
        let replacement = record("new", &project_c);
        fs::write(&path, &original).unwrap();
        let stamp = fs::metadata(&path).unwrap();
        let p = path.to_str().unwrap();
        let a = project_a.to_str().unwrap();
        let b = project_b.to_str().unwrap();
        let c = project_c.to_str().unwrap();
        assert!(validated_resume_path(p, &session_root, a, None).is_ok());
        // Ensure the same parsed header remains in the summary cache even
        // after R2 moves the ordinary resume guard off the cache.
        let warm = super::parse_session(&path).unwrap().unwrap();
        assert_eq!(warm.id, "old");
        assert_eq!(warm.project_key, super::path_key(a));
        fs::remove_file(&alias).unwrap();
        symlink(&project_b, &alias).unwrap();
        replace_resume_fixture_with_same_stamp(&path, replacement.as_bytes());
        let stale = super::parse_session(&path).unwrap().unwrap();
        assert_eq!(stale.id, "old");
        assert_eq!(stale.project_key, super::path_key(b));
        let identity = super::ResumeIdentity {
            id: "old".to_owned(),
            cwd: alias.to_str().unwrap().to_owned(),
            created_at: timestamp.to_owned(),
            copy_write_nonce: None,
            file_stamp: None,
        };
        assert!(validated_resume_path(p, &session_root, b, Some(&identity)).is_err());
        let resumed = validated_resume_path(p, &session_root, b, None);
        assert!(
            resumed.is_err(),
            "cached alias must not authorize the replacement journal: {resumed:?}"
        );
        assert!(validated_resume_path(p, &session_root, a, None).is_err());
        assert!(validated_resume_path(p, &session_root, c, None).is_ok());
        assert_eq!(fs::read(&path).unwrap(), replacement.as_bytes());
        let now = fs::metadata(&path).unwrap();
        assert_eq!(now.modified().unwrap(), stamp.modified().unwrap());
        assert_eq!(now.len(), stamp.len());
    }

    #[cfg(unix)]
    #[test]
    fn ordinary_resume_rejects_same_stamp_replacement_under_lease_before_pty() {
        let _guard = crate::sessions::lock_session_cache_for_test();
        let _names = crate::sessions::IsolatedCodexThreadNames::new();
        let root = tempfile::tempdir().unwrap();
        let session_root = root.path().join("sessions");
        let project_b = root.path().join("bravo");
        let project_c = root.path().join("wrong");
        for directory in [&session_root, &project_b, &project_c] {
            fs::create_dir(directory).unwrap();
        }
        let path = session_root.join("session.jsonl");
        let record = |id: &str, cwd: &Path| {
            let header = serde_json::json!({
                "type":"session", "version":3, "id":id,
                "timestamp":"2026-11-29T15:00:00.000Z", "cwd":cwd
            });
            format!("{header}\n")
        };
        let original = record("old", &project_b);
        let replacement = record("new", &project_c);
        fs::write(&path, &original).unwrap();
        let stamp = fs::metadata(&path).unwrap();
        let b = project_b.to_str().unwrap();
        let c = project_c.to_str().unwrap();
        let resolved =
            validated_resume_path(path.to_str().unwrap(), &session_root, b, None).unwrap();
        // Replacement occurs after the first validated project check and
        // before acquisition of the exact Resume sidecar lease.
        replace_resume_fixture_with_same_stamp(&path, replacement.as_bytes());
        let lease = SessionLease::acquire(Path::new(&resolved), SessionLeasePurpose::Resume, false)
            .unwrap();
        assert!(lease.owns_path(Path::new(&resolved)));
        let prepared =
            super::resume_origin_after_lease(Some(&resolved), &session_root, None, b, Some(&lease));
        assert!(
            prepared.is_err(),
            "owned lease alone cannot authorize the replacement before PTY: {prepared:?}"
        );
        assert!(super::resume_origin_after_lease(
            Some(&resolved),
            &session_root,
            None,
            c,
            Some(&lease)
        )
        .is_ok());
        drop(lease);
        assert!(
            SessionLease::acquire(Path::new(&resolved), SessionLeasePurpose::Resume, false).is_ok()
        );
        assert_eq!(fs::read(&path).unwrap(), replacement.as_bytes());
        let now = fs::metadata(&path).unwrap();
        assert_eq!(now.modified().unwrap(), stamp.modified().unwrap());
        assert_eq!(now.len(), stamp.len());
    }

    #[test]
    fn ordinary_resume_legacy_header_under_lease_preserves_optional_stamp() {
        let root = tempfile::tempdir().unwrap();
        let session_root = root.path().join("sessions");
        let project = root.path().join("project");
        fs::create_dir(&session_root).unwrap();
        fs::create_dir(&project).unwrap();
        let path = session_root.join("session.jsonl");
        let other = session_root.join("other.jsonl");
        let header = serde_json::json!({"type":"session","id":"legacy","cwd":project});
        // Existing ordinary summary parsing admits this legacy prelude and
        // missing timestamp; exact ResumeIdentity must not be required here.
        let original = format!("{{\"type\":\"title\",\"title\":\"legacy\"}}\n{header}\n");
        fs::write(&path, &original).unwrap();
        fs::write(&other, &original).unwrap();
        let cwd = project.to_str().unwrap();
        let resolved =
            validated_resume_path(path.to_str().unwrap(), &session_root, cwd, None).unwrap();
        let lease = SessionLease::acquire(Path::new(&resolved), SessionLeasePurpose::Resume, false)
            .unwrap();
        let other_lease =
            SessionLease::acquire(&other, SessionLeasePurpose::Resume, false).unwrap();
        let expected = super::read_saved_work_file_stamp(Path::new(&resolved));
        assert_eq!(
            super::resume_origin_after_lease(
                Some(&resolved),
                &session_root,
                None,
                cwd,
                Some(&lease)
            )
            .unwrap(),
            expected
        );
        assert!(super::resume_origin_after_lease(
            Some(&resolved),
            &session_root,
            None,
            cwd,
            Some(&other_lease)
        )
        .is_err());
        assert!(super::resume_origin_after_lease(
            Some(&resolved),
            &project,
            None,
            cwd,
            Some(&lease)
        )
        .is_err());
        assert_eq!(
            super::resume_origin_after_lease(None, &session_root, None, cwd, None).unwrap(),
            None
        );
        drop(other_lease);
        drop(lease);
        assert!(
            SessionLease::acquire(Path::new(&resolved), SessionLeasePurpose::Resume, false).is_ok()
        );
        assert_eq!(fs::read(&path).unwrap(), original.as_bytes());
        assert_eq!(fs::read(&other).unwrap(), original.as_bytes());
    }

    #[cfg(unix)]
    #[test]
    fn ordinary_resume_under_lease_refuses_retargeted_canonical_path() {
        use std::os::unix::fs::symlink;

        let root = tempfile::tempdir().unwrap();
        let session_root = root.path().join("sessions");
        let project = root.path().join("project");
        fs::create_dir(&session_root).unwrap();
        fs::create_dir(&project).unwrap();
        let path = session_root.join("session.jsonl");
        let other = session_root.join("other.jsonl");
        let outside = root.path().join("outside.jsonl");
        let header = serde_json::json!({
            "type":"session","id":"fixture","timestamp":"2026-11-29T15:00:00.000Z","cwd":project
        });
        let original = format!("{header}\n");
        for file in [&path, &other, &outside] {
            fs::write(file, &original).unwrap();
        }
        let cwd = project.to_str().unwrap();
        let resolved =
            validated_resume_path(path.to_str().unwrap(), &session_root, cwd, None).unwrap();
        let lease = SessionLease::acquire(Path::new(&resolved), SessionLeasePurpose::Resume, false)
            .unwrap();
        assert!(super::resume_origin_after_lease(
            Some(&resolved),
            &session_root,
            None,
            cwd,
            Some(&lease)
        )
        .is_ok());
        for target in [&other, &outside] {
            fs::remove_file(&path).unwrap();
            symlink(target, &path).unwrap();
            assert!(super::resume_origin_after_lease(
                Some(&resolved),
                &session_root,
                None,
                cwd,
                Some(&lease)
            )
            .is_err());
        }
        drop(lease);
        fs::remove_file(&path).unwrap();
        fs::write(&path, &original).unwrap();
        assert!(
            SessionLease::acquire(Path::new(&resolved), SessionLeasePurpose::Resume, false).is_ok()
        );
        assert_eq!(fs::read(&other).unwrap(), original.as_bytes());
        assert_eq!(fs::read(&outside).unwrap(), original.as_bytes());
    }

    #[test]
    fn resume_path_must_be_internal_and_match_the_project() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "omp-desktop-resume-guard-{}-{nonce}",
            std::process::id()
        ));
        let session_root = root.join("sessions");
        let project = root.join("project");
        let other_project = root.join("other-project");
        fs::create_dir_all(&session_root).expect("session root should be writable");
        fs::create_dir_all(&project).expect("project should be writable");
        fs::create_dir_all(&other_project).expect("other project should be writable");
        let project_path = project.to_string_lossy().into_owned();
        let body = format!(
            "{{\"type\":\"session\",\"id\":\"resume-test\",\"timestamp\":\"2026-11-29T15:00:00.000Z\",\"cwd\":{}}}\n",
            serde_json::to_string(&project_path).expect("project path should serialize")
        );
        let internal = session_root.join("session.jsonl");
        let external = root.join("external.jsonl");
        fs::write(&internal, &body).expect("internal fixture should be writable");
        fs::write(&external, &body).expect("external fixture should be writable");

        assert!(validated_resume_path(
            internal.to_string_lossy().as_ref(),
            &session_root,
            &project_path,
            None,
        )
        .is_ok());
        assert!(validated_resume_path(
            external.to_string_lossy().as_ref(),
            &session_root,
            &project_path,
            None,
        )
        .is_err());
        assert!(validated_resume_path(
            internal.to_string_lossy().as_ref(),
            &session_root,
            other_project.to_string_lossy().as_ref(),
            None,
        )
        .is_err());

        let expected = super::ResumeIdentity {
            id: "resume-test".to_owned(),
            cwd: project_path.clone(),
            created_at: "2026-11-29T15:00:00.000Z".to_owned(),
            copy_write_nonce: None,
            file_stamp: None,
        };
        let path = internal.to_str().expect("test path should be Unicode");
        assert!(validated_resume_path(path, &session_root, &project_path, Some(&expected)).is_ok());
        let altered_spelling = super::ResumeIdentity {
            cwd: format!("{project_path}/"),
            ..expected
        };
        assert!(
            validated_resume_path(path, &session_root, &project_path, Some(&altered_spelling))
                .is_err()
        );
        let expected = super::ResumeIdentity {
            cwd: project_path.clone(),
            ..altered_spelling
        };
        let before = fs::metadata(&internal).unwrap();
        fs::write(
            &internal,
            body.replace("2026-11-29T15:00:00.000Z", "2026-11-29T16:00:00.000Z"),
        )
        .expect("replacement fixture should be writable");
        fs::File::options()
            .write(true)
            .open(&internal)
            .unwrap()
            .set_times(fs::FileTimes::new().set_modified(before.modified().unwrap()))
            .unwrap();
        let after = fs::metadata(&internal).unwrap();
        assert_eq!(before.len(), after.len());
        assert_eq!(before.modified().unwrap(), after.modified().unwrap());
        assert!(
            validated_resume_path(path, &session_root, &project_path, Some(&expected)).is_err()
        );
        assert!(validated_resume_path(path, &session_root, &project_path, None).is_ok());

        let oversized_header = body.replace(
            "resume-test",
            &"x".repeat(super::MAX_REOPEN_HEADER_BYTES + 1),
        );
        fs::write(&internal, oversized_header).unwrap();
        assert!(
            validated_resume_path(path, &session_root, &project_path, Some(&expected)).is_err()
        );

        fs::remove_dir_all(root).expect("fixture should be removable");
    }
    #[test]
    fn exact_resume_accepts_the_fixed_title_slot_but_not_other_preludes() {
        let root = std::env::temp_dir().join(format!(
            "omp-reopen-title-slot-{}-{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("saved.jsonl");
        let cwd = root.to_str().unwrap();
        let created_at = "2026-11-29T15:00:00.000Z";
        let identity = super::ResumeIdentity {
            id: "slot-id".to_owned(),
            cwd: cwd.to_owned(),
            created_at: created_at.to_owned(),
            copy_write_nonce: None,
            file_stamp: None,
        };
        let header = |id: &str| {
            format!(
                "{}\n",
                serde_json::json!({
                    "type": "session",
                    "id": id,
                    "cwd": cwd,
                    "timestamp": created_at,
                })
            )
        };
        let slot = |kind: &str| {
            let mut value = serde_json::json!({
                "type": kind,
                "v": 1,
                "title": "Имя",
                "updatedAt": created_at,
                "source": "user",
                "pad": "",
            });
            let bytes = crate::sessions::TITLE_SLOT_BYTES - value.to_string().len() - 1;
            value["pad"] = serde_json::Value::String(" ".repeat(bytes));
            format!("{value}\n")
        };
        let valid_slot = slot("title");
        let correct_header = header("slot-id");
        fs::write(&path, format!("{valid_slot}{correct_header}")).unwrap();
        assert!(super::check_reopen_header(&path, &identity, cwd).is_ok());

        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        fs::write(&path, format!("{valid_slot}{}", header("fake-id"))).unwrap();
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_times(fs::FileTimes::new().set_modified(modified))
            .unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().len() as usize,
            valid_slot.len() + correct_header.len()
        );
        assert!(super::check_reopen_header(&path, &identity, cwd).is_err());

        for preceding in [
            slot("custom"),
            format!("{valid_slot}{valid_slot}"),
            "{\"type\":\"title\"}\n".to_owned(),
        ] {
            fs::write(&path, format!("{preceding}{correct_header}")).unwrap();
            assert!(super::check_reopen_header(&path, &identity, cwd).is_err());
        }

        let excessive = " ".repeat(super::MAX_REOPEN_HEADER_BYTES - valid_slot.len());
        fs::write(&path, format!("{valid_slot}{excessive}{correct_header}")).unwrap();
        assert!(super::check_reopen_header(&path, &identity, cwd).is_err());

        let identity = super::ResumeIdentity {
            copy_write_nonce: Some("original-copy-write".to_string()),
            ..identity
        };
        let mut saved: serde_json::Value = serde_json::from_str(&correct_header).unwrap();
        fs::write(&path, format!("{valid_slot}{saved}\n")).unwrap();
        assert!(super::check_reopen_header(&path, &identity, cwd).is_err());
        saved["importSource"] = serde_json::json!({ "copyWriteNonce": "original-copy-write" });
        fs::write(&path, format!("{valid_slot}{saved}\n")).unwrap();
        assert!(super::check_reopen_header(&path, &identity, cwd).is_ok());
        let scheduled = serde_json::json!({ "type": "custom", "customType": "scheduled_prompts", "data": {"prompts": []}});
        fs::write(&path, format!("{valid_slot}{saved}\n{scheduled}\n")).unwrap();
        assert!(super::check_reopen_header(&path, &identity, cwd).is_err());
        fs::write(&path, format!("{valid_slot}{saved}\ninvalid-line\n")).unwrap();
        assert!(super::check_reopen_header(&path, &identity, cwd).is_err());
        saved["importSource"]["copyWriteNonce"] = serde_json::json!("recreated-copy-write");
        fs::write(&path, format!("{valid_slot}{saved}\n")).unwrap();
        assert!(super::check_reopen_header(&path, &identity, cwd).is_err());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn work_tab_stamp_keeps_append_but_rejects_same_header_replacement() {
        let root = std::env::temp_dir().join(format!(
            "omp-saved-work-tabs-{}-{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        fs::create_dir_all(&root).unwrap();
        let cwd = root.to_str().unwrap();
        let path = root.join("imported-omp-0000000000000001-copy-1.jsonl");
        let replacement = root.join("replacement.jsonl");
        let created_at = "2026-11-29T15:00:00.000Z";
        let body = format!(
            "{}\n",
            serde_json::json!({
                "type": "session", "id": "imported-omp-0000000000000001-copy-1",
                "cwd": cwd, "timestamp": created_at
            })
        );
        let mut identity = super::ResumeIdentity {
            id: "imported-omp-0000000000000001-copy-1".to_owned(),
            cwd: cwd.to_owned(),
            created_at: created_at.to_owned(),
            file_stamp: None,
            copy_write_nonce: None,
        };
        fs::write(&path, &body).unwrap();
        let file = fs::File::open(&path).unwrap();
        let metadata = file.metadata().unwrap();
        let Some(stamp) = super::saved_work_file_stamp(&file, &metadata) else {
            assert!(super::checked_reopen_header_stamp(&path, &identity, cwd, true).is_err());
            drop(file);
            fs::remove_dir_all(&root).unwrap();
            return;
        };
        drop(file);
        assert_eq!(
            super::checked_reopen_header_stamp(&path, &identity, cwd, true).unwrap(),
            Some(stamp.clone())
        );
        identity.file_stamp = Some(stamp);
        use std::io::Write as _;
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(file, r#"{{"type":"message"}}"#).unwrap();
        let modified = file.metadata().unwrap().modified().unwrap();
        drop(file);
        assert!(super::check_reopen_header(&path, &identity, cwd).is_ok());
        fs::write(&replacement, fs::read(&path).unwrap()).unwrap();
        fs::File::options()
            .write(true)
            .open(&replacement)
            .unwrap()
            .set_times(fs::FileTimes::new().set_modified(modified))
            .unwrap();
        fs::remove_file(&path).unwrap();
        fs::rename(&replacement, &path).unwrap();
        assert!(super::check_reopen_header(&path, &identity, cwd).is_err());
        identity.file_stamp = None;
        assert!(super::check_reopen_header(&path, &identity, cwd).is_ok());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn update_notice_detection_handles_ansi_and_split_chunks() {
        use super::detect_update_notice;

        let mut buffer = Vec::new();
        assert!(!detect_update_notice(
            &mut buffer,
            b"\x1b[32mNew version 17.1.0 is available.\x1b[0m"
        ));
        assert!(detect_update_notice(&mut buffer, b" Run: omp update\n"));

        let mut unrelated = Vec::new();
        assert!(!detect_update_notice(
            &mut unrelated,
            b"compiling crate omp_desktop_lib v0.1.8\n"
        ));

        let mut localized = Vec::new();
        assert!(detect_update_notice(
            &mut localized,
            "Доступна новая версия OMP 17.2.0. Запустите omp update\n".as_bytes()
        ));

        let mut missing_version = Vec::new();
        assert!(!detect_update_notice(
            &mut missing_version,
            b"New version is available. Run: omp update\n"
        ));
    }

    #[test]
    fn update_detector_preserves_split_notice_across_throttled_scans() {
        use super::{UpdateDetector, UPDATE_DETECTOR_VOLUME_THRESHOLD};

        let mut detector = UpdateDetector::new();
        let prefix = b"\x1b[32mNew vers";
        let filler = vec![b'x'; UPDATE_DETECTOR_VOLUME_THRESHOLD - prefix.len()];
        assert!(!detector.observe(&filler));
        assert!(!detector.observe(prefix));
        assert!(!detector.observe(b"ion 17.1.0 is available.\x1b[0m Run: omp update\n"));
        assert!(detector.flush());
        assert!(!detector.flush(), "one notice must emit only once");

        let mut localized = "Доступна новая версия OMP 17.2.0. Запустите omp update\n"
            .as_bytes()
            .to_vec();
        localized.resize(UPDATE_DETECTOR_VOLUME_THRESHOLD, b' ');
        let mut localized_detector = UpdateDetector::new();
        assert!(localized_detector.observe(&localized));
        assert!(!localized_detector.observe(&localized));
    }

    #[test]
    fn transient_backend_detector_handles_split_output_and_deduplicates_categories() {
        use super::TransientBackendErrorDetector;

        let mut detector = TransientBackendErrorDetector::default();
        assert!(detector
            .observe(b"Previous response owner account is unavail")
            .into_iter()
            .flatten()
            .next()
            .is_none());
        assert_eq!(
            detector
                .observe(b"able; retry later. (code=upstream_unavailable)")
                .into_iter()
                .flatten()
                .collect::<Vec<_>>(),
            vec!["stale_response_owner"]
        );
        assert!(detector
            .observe(b"PREVIOUS RESPONSE OWNER ACCOUNT IS UNAVAILABLE")
            .into_iter()
            .flatten()
            .next()
            .is_none());

        assert_eq!(
            detector
                .observe(b"transport failed: EHOSTUNREACH; EAI_AGAIN")
                .into_iter()
                .flatten()
                .collect::<Vec<_>>(),
            vec!["network_unavailable"]
        );
    }

    include!("terminal_lifecycle_tests.rs");
}
