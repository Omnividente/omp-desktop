"""Win32 Unicode clipboard comparison and kill-on-close Job; only on hosted Windows."""
import ctypes as C
from ctypes import wintypes as W
from contextlib import contextmanager
import time

from native_common import require

def fn(lib, name, result, *argtypes):
    call = getattr(lib, name)
    call.restype, call.argtypes = result, argtypes
    return call

CF_UNICODETEXT = 13

class WinClipboard:
    encoding = "utf-16-le"

    def __init__(self, owned_pids):
        self.owned_pids = owned_pids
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
        # Read Win32 metadata only; no extra clipboard lock and no external PID, title or path recorded.
        return (int(self.seq()), self.classify_window(self.clip_owner()),
                self.classify_window(self.clip_open()), bool(self.unicode_available(CF_UNICODETEXT)))

    def __enter__(self):
        return self

    def __exit__(self, *_):
        # The runner clipboard was seeded by this probe; never read/save/restore pre-test contents.
        try:
            with self.opened() as ok:
                require(ok and self.empty(),"clipboard-cleanup-failed")
        finally:
            self.destroy(self.owner)

    @contextmanager
    def opened(self):
        for _ in range(10):
            if self.open(self.owner):
                try:
                    yield True
                finally:
                    self.close()
                return
            time.sleep(.025)
        yield False

    def seed(self, text):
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
                require(ok and self.empty(),"clipboard-sentinel-open")
                require(self.set(CF_UNICODETEXT, handle),"clipboard-sentinel-write")
                handle = None  # Ownership transfers to the clipboard.
        finally:
            if handle:
                self.free(handle)

    def read(self):
        with self.opened() as ok:
            handle = self.get(CF_UNICODETEXT) if ok else None
            if not handle:
                return None
            count = self.size(handle)
            require(2 <= count <= 16384,"clipboard-unicode-size-out-of-bounds")
            ptr = self.lock(handle)
            require(ptr,"clipboard-unicode-lock")
            try:
                data = C.string_at(ptr,count)
            finally:
                self.unlock(handle)
        for i in range(0,len(data)-1,2):
            if data[i:i+2] == b"\x00\x00":
                return data[:i]
        return None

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
