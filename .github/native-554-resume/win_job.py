"""Kill-on-close Win32 Job kept from the prior driver ownership harness."""
import ctypes as C
from ctypes import wintypes as W

from native_common import require

def fn(lib, name, result, *argtypes):
    call = getattr(lib, name)
    call.restype, call.argtypes = result, argtypes
    return call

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
