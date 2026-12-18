"""Owned Microsoft WebDriver and KnownFolder witness, based on the verified #542 harness."""
import ctypes as C
from ctypes import wintypes as W
from contextlib import contextmanager
import ipaddress
import re
import socket
import struct
import subprocess as sp
from pathlib import Path

from native_common import actual_file_hash, directory_identity, emit, process, require, w3c, wait_for

EDGE = "131.0.2903.86"
EDGE_SHA = "c34a6b22814a18599f2a67bef922ba879ae44158f216d4d2df797d293f545665"
def bind(dll, name, result, *args):
    method = getattr(dll, name)
    method.restype, method.argtypes = result, args
    return method

def listeners_from_table(data, family):
    fmt = struct.Struct("<IIIIII" if family == 2 else "<16sII16sIIII")
    n, = struct.unpack_from("<I", data)
    require(4 + n * fmt.size <= len(data), "tcp-listener-table-malformed")
    rows = []
    for i in range(n):
        row = fmt.unpack_from(data, 4 + i * fmt.size)
        if family == 2:
            state, addr, port, _, _, pid = row
            addr = addr.to_bytes(4,"little")
        else:
            addr, _, port, _, _, _, state, pid = row
        if state == 2:
            rows.append((ipaddress.ip_address(addr),socket.ntohs(port & 65535),pid))
    return rows

def owns_local_listener(rows, port, pid):
    def local(addr):
        return addr.is_loopback or (getattr(addr,"ipv4_mapped",None) is not None and addr.ipv4_mapped.is_loopback)
    ours = [(addr,n) for addr,n,owner in rows if owner == pid]
    require(all(local(addr) for addr,_ in ours), "driver-listening-outside-loopback")
    require(all(owner == pid for addr,n,owner in rows if n == port and (addr.is_unspecified or local(addr))),
            "driver-loopback-owner-mismatch")
    return (ipaddress.ip_address("127.0.0.1"),port) in ours

class ProcessEntry(C.Structure):
    _fields_ = [
        ("size",W.DWORD),("usage",W.DWORD),("pid",W.DWORD),("heap",C.c_size_t),
        ("module",W.DWORD),("threads",W.DWORD),("parent",W.DWORD),
        ("base_priority",W.LONG),("flags",W.DWORD),("name",W.WCHAR * 260),
    ]

class Native:
    def __init__(self):
        k = C.WinDLL("kernel32",use_last_error=True)
        self.snapshot = bind(k,"CreateToolhelp32Snapshot",W.HANDLE,W.DWORD,W.DWORD)
        self.first = bind(k,"Process32FirstW",W.BOOL,W.HANDLE,C.POINTER(ProcessEntry))
        self.next = bind(k,"Process32NextW",W.BOOL,W.HANDLE,C.POINTER(ProcessEntry))
        self.close = bind(k,"CloseHandle",W.BOOL,W.HANDLE)
        self.open = bind(k,"OpenProcess",W.HANDLE,W.DWORD,W.BOOL,W.DWORD)
        self.image = bind(k,"QueryFullProcessImageNameW",W.BOOL,W.HANDLE,W.DWORD,W.LPWSTR,C.POINTER(W.DWORD))
        self.times = bind(k,"GetProcessTimes",W.BOOL,W.HANDLE,*([C.POINTER(W.FILETIME)]*4))
        self.alive = bind(k,"WaitForSingleObject",W.DWORD,W.HANDLE,W.DWORD)
        ip = C.WinDLL("iphlpapi",use_last_error=True)
        self.tcp = bind(ip,"GetExtendedTcpTable",W.DWORD,C.c_void_p,C.POINTER(W.DWORD),W.BOOL,W.DWORD,C.c_int,W.DWORD)
        v = C.WinDLL("version",use_last_error=True)
        self.vsize = bind(v,"GetFileVersionInfoSizeW",W.DWORD,W.LPCWSTR,C.POINTER(W.DWORD))
        self.vread = bind(v,"GetFileVersionInfoW",W.BOOL,W.LPCWSTR,W.DWORD,W.DWORD,C.c_void_p)
        self.vquery = bind(v,"VerQueryValueW",W.BOOL,C.c_void_p,W.LPCWSTR,C.POINTER(C.c_void_p),C.POINTER(W.UINT))

    def processes(self):
        handle=self.snapshot(2,0)
        require(handle not in (None,C.c_void_p(-1).value),"process-snapshot-unavailable")
        try:
            row=ProcessEntry()
            row.size=C.sizeof(row)
            found={}
            require(self.first(handle,C.byref(row)),"process-snapshot-empty")
            while True:
                found[row.pid]=(row.parent,row.name.casefold())
                if not self.next(handle,C.byref(row)):
                    break
            require(C.get_last_error()==18,"process-snapshot-incomplete")
            return found
        finally:
            self.close(handle)

    def anchor(self,pid,parent,role,expected=None):
        require(type(pid) is int and pid>0,"invalid-"+role+"-pid")
        before=self.processes().get(pid)
        require(before and before[0]==parent,role+"-parent-mismatch")
        handle=self.open(0x00101000,False,pid)
        require(handle and handle!=C.c_void_p(-1).value,role+"-process-unavailable")
        try:
            require(self.alive(handle,0)==258,role+"-process-not-live")
            cap=W.DWORD(32768)
            name=C.create_unicode_buffer(cap.value)
            require(self.image(handle,0,name,C.byref(cap)),role+"-image-unavailable")
            image=Path(name.value)
            if expected is not None:
                require(image.samefile(expected),role+"-exact-image-mismatch")
            times=[W.FILETIME() for _ in range(4)]
            require(self.times(handle,*(C.byref(t) for t in times)),role+"-creation-time-unavailable")
            creation=times[0].dwHighDateTime<<32 | times[0].dwLowDateTime
            require(creation>0 and self.alive(handle,0)==258 and self.processes().get(pid)==before,
                    role+"-process-changed")
            return (pid,creation,image)
        finally:
            self.close(handle)

    def webview_product_version(self, module):
        size=self.vsize(str(module),None)
        require(0<size<=65536,"webview-version-resource-missing")
        data=C.create_string_buffer(size)
        require(self.vread(str(module),0,size,data),"webview-version-resource-unreadable")
        dest=C.c_void_p()
        length=W.UINT()
        require(self.vquery(data,"\\",C.byref(dest),C.byref(length)) and dest.value and length.value>=52,
                "webview-fixed-version-unreadable")
        sig,_,_,_,ms,ls=struct.unpack_from("<IIIIII",C.string_at(dest.value,24))
        require(sig==0xfeef04bd,"webview-fixed-version-invalid")
        return ".".join(map(str,(ms>>16,ms&65535,ls>>16,ls&65535)))

    def listeners(self):
        rows=[]
        for family in (2,23):
            size=W.DWORD()
            require(self.tcp(None,C.byref(size),False,family,3,0)==122,"tcp-listener-size-unavailable")
            for _ in range(4):
                require(4<=size.value<=1048576,"tcp-listener-table-too-large")
                data=C.create_string_buffer(size.value)
                status=self.tcp(data,C.byref(size),False,family,3,0)
                if status==0:
                    rows.extend(listeners_from_table(data.raw[:size.value],family))
                    break
                require(status==122,"tcp-listener-table-unavailable")
            else:
                raise ValueError("tcp-listener-table-changing")
        return rows

    def owned_app(self,driver,expected):
        pids=[pid for pid,(parent,name) in self.processes().items()
              if parent==driver and name==expected.name.casefold()]
        require(len(pids)<=1,"driver-launched-ambiguous-app")
        return self.anchor(pids[0],driver,"app",expected) if pids else None

    def owned_browser(self,app,precise_pid=None):
        pids=[pid for pid,(parent,name) in self.processes().items()
              if parent==app and name=="msedgewebview2.exe" and (precise_pid is None or pid==precise_pid)]
        for pid in sorted(pids):
            row=self.anchor(pid,app,"webview")
            if row[2].name.casefold()=="msedgewebview2.exe" and self.webview_product_version(row[2])==EDGE:
                return row
        return None

def caps_for(exe,udf):
    # Same direct Windows capabilities used by upstream tauri-driver; no attach or debugger address.
    return {"browserName":"webview2","ms:edgeChromium":True,"ms:edgeOptions":{
        "binary":str(exe),"args":[],"webviewOptions":{"userDataFolder":str(udf)}}}

@contextmanager
def webview_session(native, driver, app, root, env, mode):
    require(actual_file_hash(driver)==EDGE_SHA and driver.stat().st_size==17870408,"driver-recheck-failed")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        port=sock.getsockname()[1]
    udf=Path(env["WEBVIEW2_USER_DATA_FOLDER"])
    require(udf.parent==root and udf.name in ("webview2","webview2-discover","webview2-verify"),
            "unexpected-owned-webview-data-directory")
    directory_identity(udf)
    with (root/("driver-"+mode+".private.log")).open("xb") as log, process(
            [driver,f"--port={port}"],cwd=root,env=env,stdin=sp.DEVNULL,stdout=log,stderr=sp.STDOUT,
            creationflags=sp.CREATE_NO_WINDOW) as child:
        def ready():
            require(child.poll() is None,"driver-exited-before-ready")
            if not owns_local_listener(native.listeners(),port,child.pid):
                return False
            try:
                status=w3c(port,"GET","/status",timeout=1)
                return isinstance(status,dict) and status.get("ready") is True
            except OSError:
                return False
        wait_for("owned-driver-not-ready",ready,12)
        emit("WIN547_DRIVER_LISTENER_OWNED",mode=mode,driverPid=child.pid,loopbackOnly=True)
        val=w3c(port,"POST","/session",
                {"capabilities":{"alwaysMatch":caps_for(app,udf)}},timeout=30)
        require(isinstance(val,dict),"driver-session-response-invalid")
        sid=val.get("sessionId")
        require(isinstance(sid,str) and re.fullmatch(r"[a-zA-Z0-9-]{1,128}",sid),"driver-session-id-unavailable")
        try:
            caps=val.get("capabilities")
            require(isinstance(caps,dict) and caps.get("browserVersion")==EDGE and
                    str(caps.get("browserName","")).casefold() in ("webview2","microsoftedge"),
                    "driver-session-runtime-capability-mismatch")
            snapshot=wait_for("driver-did-not-launch-exact-app",lambda:native.owned_app(child.pid,app),8)
            emit("WIN547_DRIVER_DIRECT_WEBVIEW_SESSION",mode=mode,driverPid=child.pid,appPid=snapshot[0],
                 runtime=EDGE,productProof=False)
            yield port,sid,child.pid,snapshot
        finally:
            try: w3c(port,"DELETE",f"/session/{sid}",timeout=4)
            except (OSError,ValueError): pass
