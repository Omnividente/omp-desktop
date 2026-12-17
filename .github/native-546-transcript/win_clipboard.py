"""Win32 Unicode clipboard comparison and kill-on-close Job; only on hosted Windows."""
import ctypes as C
from ctypes import wintypes as W
from contextlib import contextmanager
import time
from threading import Event, Thread

from native_common import emit, require
from passive_clipboard import NativeRead

def fn(lib, name, result, *argtypes):
    call = getattr(lib, name)
    call.restype, call.argtypes = result, argtypes
    return call

CF_UNICODETEXT = 13

class WinClipboard:
    encoding = "utf-16-le"

    def __init__(self, owned_pids):
        self.owned_pids = owned_pids
        self.reader_abandoned = False
        self.last_seed_io = None
        u, k = C.WinDLL("user32", use_last_error=True), C.WinDLL("kernel32", use_last_error=True)
        create = fn(u,"CreateWindowExW",W.HWND,W.DWORD,W.LPCWSTR,W.LPCWSTR,W.DWORD,
                    C.c_int,C.c_int,C.c_int,C.c_int,W.HWND,W.HMENU,W.HINSTANCE,C.c_void_p)
        self.owner = create(0,"STATIC","Synthetic clipboard 546",0,0,0,0,0,W.HWND(-3),None,None,None)
        require(self.owner,"owned-clipboard-window-unavailable")
        self.destroy = fn(u,"DestroyWindow",W.BOOL,W.HWND)
        self.open = fn(u,"OpenClipboard",W.BOOL,W.HWND)
        self.close = fn(u,"CloseClipboard",W.BOOL)
        self.empty = fn(u,"EmptyClipboard",W.BOOL)
        self.get = fn(u,"GetClipboardData",W.HANDLE,W.UINT)
        self.set = fn(u,"SetClipboardData",W.HANDLE,W.UINT,W.HANDLE)
        self.alloc = fn(k,"GlobalAlloc",W.HGLOBAL,W.UINT,C.c_size_t)
        self.free = fn(k,"GlobalFree",W.HGLOBAL,W.HGLOBAL)
        self.lock = fn(k,"GlobalLock",C.c_void_p,W.HGLOBAL)
        self.unlock = fn(k,"GlobalUnlock",W.BOOL,W.HGLOBAL)
        self.size = fn(k,"GlobalSize",C.c_size_t,W.HGLOBAL)

        self.seq = fn(u,"GetClipboardSequenceNumber",W.DWORD)
        self.clip_owner = fn(u,"GetClipboardOwner",W.HWND)
        self.clip_open = fn(u,"GetOpenClipboardWindow",W.HWND)
        self.unicode_available = fn(u,"IsClipboardFormatAvailable",W.BOOL,W.UINT)
        self.window_pid = fn(u,"GetWindowThreadProcessId",W.DWORD,W.HWND,C.POINTER(W.DWORD))

    def classify_window(self, window):
        if not window:
            return "none"
        if window == self.owner:
            return "probe"
        pid = W.DWORD()
        if not self.window_pid(window,C.byref(pid)):
            return "unknown"
        if pid.value == self.owned_pids[0]:
            return "desktop"
        if pid.value == self.owned_pids[1]:
            return "webview"
        return "other"

    def diagnostic_state(self):
        require(not self.reader_abandoned,"clipboard-reader-abandoned")
        # Read Win32 metadata only; no extra clipboard lock and no external PID, title or path recorded.
        return (int(self.seq()), self.classify_window(self.clip_owner()),
                self.classify_window(self.clip_open()), bool(self.unicode_available(CF_UNICODETEXT)))

    def __enter__(self):
        return self

    def _checked_bool(self, call, *args):
        C.set_last_error(0)
        return None if call(*args) else C.get_last_error()

    def _close_or_quarantine(self):
        try:
            error=self._checked_bool(self.close)
        except Exception as exc:
            value=getattr(exc,"winerror",None)
            error=value if type(value) is int else 0
        if error is not None:
            self.reader_abandoned=True
        return error

    def __exit__(self, exc_type, *_):
        # Never race a stuck read or an unresolved failed close with a new open, empty
        # or HWND destroy. Leave the owned process/window to its bounded hosted teardown.
        if self.reader_abandoned:
            return
        try:
            with self.opened() as ok:
                require(ok and self.empty(),"clipboard-cleanup-failed")
        except Exception:
            emit("WIN546_CLIPBOARD_CLEANUP_INCOMPLETE",productProof=False,
                 closeFailure=self.last_seed_io)
            if exc_type is None:
                raise
        finally:
            if not self.reader_abandoned:
                self.destroy(self.owner)

    @contextmanager
    def opened(self):
        require(not self.reader_abandoned,"clipboard-reader-abandoned")
        for _ in range(10):
            error=self._checked_bool(self.open,self.owner)
            if error is None:
                try:
                    yield True
                finally:
                    error=self._close_or_quarantine()
                    if error is not None:
                        self.last_seed_io={"stage":"close","winError":error}
                        raise ValueError("clipboard-close-failed")
                return
            time.sleep(.025)
        self.last_seed_io={"stage":"open","winError":error}
        yield False

    def seed(self, text):
        require(not self.reader_abandoned,"clipboard-reader-abandoned")
        self.last_seed_io=None
        data = text.encode(self.encoding) + b"\x00\x00"
        handle = self.alloc(2, len(data))
        require(handle,"clipboard-sentinel-allocate")
        try:
            ptr = self.lock(handle)
            require(ptr,"clipboard-sentinel-lock")
            try:
                C.memmove(ptr,data,len(data))
            finally:
                self.unlock(handle)
            with self.opened() as ok:
                require(ok,"clipboard-sentinel-open")
                error=self._checked_bool(self.empty)
                if error is not None:
                    self.last_seed_io={"stage":"empty","winError":error}
                    raise ValueError("clipboard-sentinel-empty")
                error=self._checked_bool(self.set,CF_UNICODETEXT,handle)
                if error is not None:
                    self.last_seed_io={"stage":"set","winError":error}
                    raise ValueError("clipboard-sentinel-write")
                handle = None  # Ownership transfers to the clipboard.
        finally:
            if handle:
                self.free(handle)

    def _unicode_payload(self):
        C.set_last_error(0)
        handle=self.get(CF_UNICODETEXT)
        if not handle:
            return "get-null",None,C.get_last_error()
        count=self.size(handle)
        if not 2 <= count <= 16384:
            return "size-invalid",None,None
        C.set_last_error(0)
        ptr=self.lock(handle)
        if not ptr:
            return "global-lock-failed",None,C.get_last_error()
        try:
            data=C.string_at(ptr,count)
        finally:
            self.unlock(handle)
        for i in range(0,len(data)-1,2):
            if data[i:i+2]==b"\x00\x00":
                return "bytes",data[:i],None
        return "terminator-missing",None,None

    def _read_single(self):
        started=time.monotonic()
        opened=self._checked_bool(self.open,self.owner)
        if opened is not None:
            return NativeRead("open-failed",error=opened,elapsed_ms=round((time.monotonic()-started)*1000))
        try:
            status,data,error=self._unicode_payload()
        except Exception:
            status,data,error="reader-exception",None,None
        finally:
            close_error=self._close_or_quarantine()
        return NativeRead(status,data,error,close_error,round((time.monotonic()-started)*1000))

    def observe_read(self, budget):
        # The same operation verifies the sentinel and reads the product result.
        # Both Win32 open and close are performed by its own single thread.
        if self.reader_abandoned:
            return NativeRead("read-abandoned")
        result=[]
        done=Event()
        def run():
            try: result.append(self._read_single())
            except Exception: result.append(NativeRead("reader-exception"))
            finally: done.set()
        worker=Thread(target=run,daemon=True)
        started=time.monotonic()
        worker.start()
        if not done.wait(max(0,budget-(time.monotonic()-started))):
            self.reader_abandoned=True
            return NativeRead("read-timeout",elapsed_ms=round((time.monotonic()-started)*1000))
        if result[0].close_error is not None:
            self.reader_abandoned=True
        return result[0]

class _Basic(C.Structure):
    _fields_ = [("processTime",C.c_int64),("jobTime",C.c_int64),("flags",W.DWORD),
                ("minWS",C.c_size_t),("maxWS",C.c_size_t),("active",W.DWORD),
                ("affinity",C.c_size_t),("priority",W.DWORD),("schedule",W.DWORD)]

class _Extended(C.Structure):
    _fields_ = [("basic",_Basic),("io",C.c_uint64*6),("processMemory",C.c_size_t),
                ("jobMemory",C.c_size_t),("peakProcess",C.c_size_t),("peakJob",C.c_size_t)]

class WinJob:
    def __init__(self):
        k = C.WinDLL("kernel32",use_last_error=True)
        create = fn(k,"CreateJobObjectW",W.HANDLE,C.c_void_p,W.LPCWSTR)
        self.set = fn(k,"SetInformationJobObject",W.BOOL,W.HANDLE,C.c_int,C.c_void_p,W.DWORD)
        self.open = fn(k,"OpenProcess",W.HANDLE,W.DWORD,W.BOOL,W.DWORD)
        self.assign = fn(k,"AssignProcessToJobObject",W.BOOL,W.HANDLE,W.HANDLE)
        self.close_handle = fn(k,"CloseHandle",W.BOOL,W.HANDLE)
        self.handle = create(None,None)
        require(self.handle,"owned-process-job-create")
        info = _Extended()
        info.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not self.set(self.handle,9,C.byref(info),C.sizeof(info)):
            self.close()
            raise ValueError("owned-process-job-limit-unavailable")

    def add(self,pid):
        handle = self.open(0x101,False,pid) # PROCESS_TERMINATE | PROCESS_SET_QUOTA
        require(handle,"owned-process-job-open")
        try:
            require(self.assign(self.handle,handle),"owned-process-job-admission")
        finally:
            self.close_handle(handle)

    def close(self):
        if self.handle:
            self.close_handle(self.handle)
            self.handle = None
