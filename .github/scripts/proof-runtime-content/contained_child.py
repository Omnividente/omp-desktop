"""Proof-only owned process containment on disposable Linux/Windows runners."""
import ctypes
import os
from pathlib import Path
import signal
import subprocess as sp
import time

_active=set()

def prepare():
    if os.name!="nt":
        # Reparent orphaned descendants to this proof controller instead of init.
        libc=ctypes.CDLL(None,use_errno=True)
        if libc.prctl(36,1,0,0,0)!=0: # PR_SET_CHILD_SUBREAPER
            raise OSError(ctypes.get_errno(),"cannot own orphan descendants")

def children():
    # /proc/<pid>/task/<tid>/children is optional kernel configuration.
    # Enumerate only metadata needed to establish direct child ownership.
    out=set()
    for entry in Path("/proc").iterdir():
        if not entry.name.isdecimal():continue
        try:
            fields=(entry/"stat").read_text().rsplit(")",1)[1].split()
            if int(fields[1])==os.getpid():out.add(int(entry.name))
        except (FileNotFoundError,ProcessLookupError,PermissionError):continue
    return out

def verify_cleanup(*,final=True):
    if os.name=="nt":
        if final and _active:raise RuntimeError("unclosed isolated jobs")
        return
    if final and _active:raise RuntimeError("unclosed isolated children")
    unexpected=False
    limit=time.monotonic()+3
    while True:
        orphans=children()-_active
        if not orphans:break
        unexpected=True
        for pid in orphans:
            try:
                # Direct child ownership is established before kill; an
                # unreaped child PID cannot be reused.
                got,_=os.waitpid(pid,os.WNOHANG)
                if got==0:os.kill(pid,signal.SIGKILL)
            except (ChildProcessError,ProcessLookupError):pass
        if time.monotonic()>=limit:raise RuntimeError("isolated child cleanup timed out")
        time.sleep(.025)
    if unexpected:raise RuntimeError("unexpected orphan descendant cleaned; proof refused")

if os.name=="nt":
    from ctypes import wintypes as w
    import msvcrt
    k=ctypes.WinDLL("kernel32",use_last_error=True)
    SIZE=ctypes.c_size_t
    class Startup(ctypes.Structure):
        _fields_=[("cb",w.DWORD),("lpReserved",w.LPWSTR),("lpDesktop",w.LPWSTR),("lpTitle",w.LPWSTR),
                  ("dwX",w.DWORD),("dwY",w.DWORD),("dwXSize",w.DWORD),("dwYSize",w.DWORD),
                  ("dwXCountChars",w.DWORD),("dwYCountChars",w.DWORD),("dwFillAttribute",w.DWORD),
                  ("dwFlags",w.DWORD),("wShowWindow",w.WORD),("cbReserved2",w.WORD),
                  ("lpReserved2",ctypes.c_void_p),("hStdInput",w.HANDLE),("hStdOutput",w.HANDLE),("hStdError",w.HANDLE)]
    class Info(ctypes.Structure):
        _fields_=[("hProcess",w.HANDLE),("hThread",w.HANDLE),("dwProcessId",w.DWORD),("dwThreadId",w.DWORD)]
    class Basic(ctypes.Structure):
        _fields_=[("PerProcessUserTimeLimit",ctypes.c_longlong),("PerJobUserTimeLimit",ctypes.c_longlong),
                  ("LimitFlags",w.DWORD),("MinimumWorkingSetSize",SIZE),("MaximumWorkingSetSize",SIZE),
                  ("ActiveProcessLimit",w.DWORD),("Affinity",SIZE),("PriorityClass",w.DWORD),("SchedulingClass",w.DWORD)]
    class Extended(ctypes.Structure):
        _fields_=[("BasicLimitInformation",Basic),("IoInfo",ctypes.c_ulonglong*6),
                  ("ProcessMemoryLimit",SIZE),("JobMemoryLimit",SIZE),
                  ("PeakProcessMemoryUsed",SIZE),("PeakJobMemoryUsed",SIZE)]
    class Accounting(ctypes.Structure):
        _fields_=[("TotalUserTime",ctypes.c_longlong),("TotalKernelTime",ctypes.c_longlong),
                  ("ThisPeriodTotalUserTime",ctypes.c_longlong),("ThisPeriodTotalKernelTime",ctypes.c_longlong),
                  ("TotalPageFaultCount",w.DWORD),("TotalProcesses",w.DWORD),
                  ("ActiveProcesses",w.DWORD),("TotalTerminatedProcesses",w.DWORD)]
    # JOBOBJECT_BASIC_PROCESS_ID_LIST is variable-sized. A bounded proof job
    # never needs a larger list; incomplete/oversized snapshots are refused.
    PID_LIMIT=64
    class ProcessIds(ctypes.Structure):
        _fields_=[("NumberOfAssignedProcesses",w.DWORD),("NumberOfProcessIdsInList",w.DWORD),("ProcessIdList",SIZE*PID_LIMIT)]
    def signature(name,restype,*argtypes):
        f=getattr(k,name);f.restype=restype;f.argtypes=list(argtypes)
    signature("CreateJobObjectW",w.HANDLE,ctypes.c_void_p,w.LPCWSTR)
    signature("SetInformationJobObject",w.BOOL,w.HANDLE,ctypes.c_int,ctypes.c_void_p,w.DWORD)
    signature("AssignProcessToJobObject",w.BOOL,w.HANDLE,w.HANDLE)
    signature("CreateProcessW",w.BOOL,w.LPCWSTR,w.LPWSTR,ctypes.c_void_p,ctypes.c_void_p,w.BOOL,w.DWORD,
              ctypes.c_void_p,w.LPCWSTR,ctypes.POINTER(Startup),ctypes.POINTER(Info))
    signature("ResumeThread",w.DWORD,w.HANDLE)
    signature("WaitForSingleObject",w.DWORD,w.HANDLE,w.DWORD)
    signature("GetExitCodeProcess",w.BOOL,w.HANDLE,ctypes.POINTER(w.DWORD))
    signature("TerminateJobObject",w.BOOL,w.HANDLE,w.UINT)
    signature("TerminateProcess",w.BOOL,w.HANDLE,w.UINT)
    signature("QueryInformationJobObject",w.BOOL,w.HANDLE,ctypes.c_int,ctypes.c_void_p,w.DWORD,ctypes.POINTER(w.DWORD))
    signature("CloseHandle",w.BOOL,w.HANDLE)

    def check(ok,message):
        if not ok:raise OSError(ctypes.get_last_error(),message)

    class WinProcess:
        """CreateProcessW suspended, assign non-breakaway job, then resume."""
        def __init__(self,argv,cwd,env,log):
            self.job=k.CreateJobObjectW(None,None);check(self.job,"create owned job")
            self.info=Info();self.returncode=None
            try:
                limit=Extended();limit.BasicLimitInformation.LimitFlags=0x2000 # KILL_ON_JOB_CLOSE
                check(k.SetInformationJobObject(self.job,9,ctypes.byref(limit),ctypes.sizeof(limit)),"set owned job limits")
                with open(os.devnull,"rb") as null:
                    inputs=[msvcrt.get_osfhandle(null.fileno()),msvcrt.get_osfhandle(log.fileno())]
                    # Python-created handles are noninheritable; no unrelated
                    # runner credentials/profile handles are intentionally passed.
                    for h in inputs:os.set_handle_inheritable(h,True)
                    try:
                        si=Startup();si.cb=ctypes.sizeof(si);si.dwFlags=0x100
                        si.hStdInput,si.hStdOutput,si.hStdError=inputs[0],inputs[1],inputs[1]
                        block=ctypes.create_unicode_buffer("\0".join(f"{key}={value}" for key,value in sorted(env.items(),key=lambda x:x[0].upper()))+"\0\0")
                        cmd=ctypes.create_unicode_buffer(sp.list2cmdline([str(x) for x in argv]))
                        check(k.CreateProcessW(str(argv[0]),cmd,None,None,True,0x4|0x400|0x08000000,
                            ctypes.cast(block,ctypes.c_void_p),str(cwd),ctypes.byref(si),ctypes.byref(self.info)),"create suspended isolated child")
                    finally:
                        for h in inputs:os.set_handle_inheritable(h,False)
                check(k.AssignProcessToJobObject(self.job,self.info.hProcess),"assign suspended child to owned job")
                check(k.ResumeThread(self.info.hThread)==1,"resume isolated primary thread")
                self.pid=int(self.info.dwProcessId)
                check(k.CloseHandle(self.info.hThread),"close primary thread")
                self.info.hThread=None
            except BaseException:
                if self.info.hProcess:
                    k.TerminateProcess(self.info.hProcess,1);k.WaitForSingleObject(self.info.hProcess,3000)
                for h in (self.info.hThread,self.info.hProcess,self.job):
                    if h:k.CloseHandle(h)
                raise
        def poll(self):
            if self.returncode is not None:return self.returncode
            state=k.WaitForSingleObject(self.info.hProcess,0)
            if state==0x102:return None
            check(state==0,"wait isolated child")
            code=w.DWORD();check(k.GetExitCodeProcess(self.info.hProcess,ctypes.byref(code)),"get isolated exit code")
            self.returncode=code.value;return self.returncode
        def wait(self,timeout):
            state=k.WaitForSingleObject(self.info.hProcess,max(1,int(timeout*1000)))
            if state==0x102:raise sp.TimeoutExpired("isolated child",timeout)
            check(state==0,"wait isolated child")
            return self.poll()
        def shutdown(self):
            # A signaled primary can still be counted while its process
            # object is retained. Identify actual job members, not just sums.
            self.cleanup_stats={"samples":0,"maxActive":0,"maxListed":0,"nonprimarySeen":False,
                                "rootGraceUsed":False,"cleanupVerified":False,"reason":"unverified"}
            stats=self.cleanup_stats
            status=Accounting()
            def active():
                check(k.QueryInformationJobObject(self.job,1,ctypes.byref(status),ctypes.sizeof(status),None),"query owned job")
                n=int(status.ActiveProcesses)
                stats["maxActive"]=max(stats["maxActive"],min(n,PID_LIMIT+1))
                return n
            def owned_ids():
                info=ProcessIds()
                check(k.QueryInformationJobObject(self.job,3,ctypes.byref(info),ctypes.sizeof(info),None),"query exact owned process list")
                n=int(info.NumberOfProcessIdsInList)
                assigned=int(info.NumberOfAssignedProcesses)
                if assigned!=n or n>PID_LIMIT:
                    raise RuntimeError("owned process list incomplete or oversized")
                pids=[int(info.ProcessIdList[i]) for i in range(n)]
                if any(pid<=0 or pid>0xffffffff for pid in pids) or len(set(pids))!=n:
                    raise RuntimeError("owned process list malformed")
                return pids
            failure=None
            try:
                try:
                    code=self.poll()
                    if code==0:
                        deadline=time.monotonic()+1
                        root_only_seen=False
                        while True:
                            stats["samples"]+=1
                            before=active()
                            pids=owned_ids()
                            stats["maxListed"]=max(stats["maxListed"],len(pids))
                            stats["nonprimarySeen"]=any(pid!=self.pid for pid in pids)
                            after=active()
                            # No success if there is another live/member PID,
                            # an impossible count, or any unobserved positive
                            # count. Only an observed sole PRIMARY may settle.
                            if before>1 or after>1 or stats["nonprimarySeen"]:
                                stats["reason"]="nonprimary-member"
                                raise RuntimeError("successful child left nonprimary job members; proof refused")
                            if before==after==len(pids)==0:
                                stats["reason"]="empty-job"
                                stats["cleanupVerified"]=True
                                return
                            if not (after<=len(pids)<=before<=1) or not (pids or root_only_seen):
                                stats["reason"]="inconsistent-accounting"
                                raise RuntimeError("owned process accounting inconsistent; proof refused")
                            if pids:
                                root_only_seen=True
                                stats["rootGraceUsed"]=True
                                # The process handle was already signaled
                                # with exit code zero; release it while the
                                # PRIVATE job handle/kill-on-close stays live.
                                if self.info.hProcess:
                                    check(k.WaitForSingleObject(self.info.hProcess,0)==0,"confirm signaled primary")
                                    check(k.CloseHandle(self.info.hProcess),"close signaled primary")
                                    self.info.hProcess=None
                            if time.monotonic()>=deadline:
                                stats["reason"]="primary-accounting-timeout"
                                raise RuntimeError("primary job accounting did not settle; proof refused")
                            time.sleep(.02)
                    # Non-success path must clean the private job, but the
                    # caller's nonzero exit/timeout remains a failed proof.
                    stats["reason"]="primary-not-successful"
                except BaseException as e:
                    failure=e
                    if stats["reason"]=="unverified":
                        stats["reason"]="owned-list-or-accounting-unverified"
                # Clean and drain on every error (including list/API failure),
                # never treat termination as positive cleanup proof.
                if failure is not None or active():
                    check(k.TerminateJobObject(self.job,1),"terminate owned job")
                limit=time.monotonic()+5
                while active():
                    if time.monotonic()>=limit:raise RuntimeError("owned job cleanup timed out")
                    time.sleep(.02)
                if self.info.hProcess:
                    self.wait(5)
                if failure is not None:raise failure
            finally:
                if self.info.hProcess:k.CloseHandle(self.info.hProcess)
                k.CloseHandle(self.job)

class Child:
    def __init__(self,argv,cwd,env,log):
        self.log=log.open("xb")
        try:
            self.p=(WinProcess(argv,cwd,env,self.log) if os.name=="nt" else
                sp.Popen(argv,cwd=cwd,env=env,stdin=sp.DEVNULL,stdout=self.log,stderr=sp.STDOUT,start_new_session=True))
            _active.add(self.p.pid)
        except BaseException:self.log.close();raise
    def alive(self):return self.p.poll() is None
    def close(self):
        try:
            if os.name=="nt":self.p.shutdown()
            else:
                # Even if the direct child has exited, its group may survive.
                # Subreaper handles any escaped/detached group members.
                if self.p.poll() is None:
                    try:os.killpg(self.p.pid,signal.SIGKILL)
                    except ProcessLookupError:pass
                self.p.wait(timeout=5)
        finally:
            _active.discard(self.p.pid);self.log.close()
        verify_cleanup(final=False)
    def __enter__(self):return self
    def __exit__(self,*_):self.close()
