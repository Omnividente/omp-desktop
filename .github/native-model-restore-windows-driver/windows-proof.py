#!/usr/bin/env python3
"""Windows-specific WebView2 launch and owned-process checks; the DOM and CLI witnesses are shared."""
import argparse
import ctypes as C
from ctypes import wintypes as W
from contextlib import contextmanager, nullcontext
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import stat
import struct
import tempfile
import subprocess as sp
import sys
import time
import urllib.error
import urllib.request as ur
import uuid

REF = "refs/heads/dot/proof-541-windows-driver"
EDGE = "131.0.2903.86"
EDGE_SHA = "c34a6b22814a18599f2a67bef922ba879ae44158f216d4d2df797d293f545665"
APP_TREE = "98259a349d7cc460d99614931582d0933f366bc2"

def require(ok, code):
    if not ok:
        raise ValueError(code)

def emit(result, **fields):
    print(json.dumps({"result":result, **fields}, separators=(",",":")), flush=True)

def wait_for(code, fn, seconds):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        v = fn()
        if v:
            return v
        time.sleep(0.12)
    raise ValueError(code)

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

class NoRedirect(ur.HTTPRedirectHandler):
    def redirect_request(self,*_args,**_kwargs):
        return None

OPENER=ur.build_opener(ur.ProxyHandler({}),NoRedirect())

def w3c(port,method,path,body=None,timeout=4):
    data=None if body is None else json.dumps(body,separators=(",",":")).encode()
    req=ur.Request(f"http://127.0.0.1:{port}"+path,method=method,data=data,headers={"Content-Type":"application/json"})
    try:
        with OPENER.open(req,timeout=timeout) as response:
            payload=response.read(65537)
        require(len(payload)<=65536,"driver-response-too-large")
        val=json.loads(payload).get("value")
        require(not (isinstance(val,dict) and val.get("error")),"driver-response-error")
        return val
    except urllib.error.HTTPError as ex:
        try:
            body=ex.read(4096).lower()
            family=next((x for x in ("devtoolsactiveport","session not created","user data","disconnected","version",
                                   "binary","cannot find","timeout") if x.encode() in body),"unknown")
        except OSError:
            family="unknown"
        emit("WIN541_DRIVER_HTTP_INCOMPLETE",httpStatus=ex.code,category=family)
        raise ValueError("driver-http-status") from None

def caps_for(exe,udf):
    # Same direct Windows capabilities used by upstream tauri-driver; no attach or debugger address.
    return {"browserName":"webview2","ms:edgeChromium":True,"ms:edgeOptions":{
        "binary":str(exe),"args":[],"webviewOptions":{"userDataFolder":str(udf)}}}

@contextmanager
def webview_session(native,driver,app,root,env,mode,shared):
    require(shared.actual_file_hash(driver)==EDGE_SHA and driver.stat().st_size==17870408,"driver-recheck-failed")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        port=sock.getsockname()[1]
    udf=Path(env["WEBVIEW2_USER_DATA_FOLDER"])
    require(udf.parent==root and udf.name in ("webview2","webview2-discover","webview2-verify"),
            "unexpected-owned-webview-data-directory")
    directory_identity(udf)
    with (root/("driver-"+mode+".private.log")).open("xb") as log, shared.process(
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
        emit("WIN541_DRIVER_LISTENER_OWNED",mode=mode,driverPid=child.pid,loopbackOnly=True)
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
            emit("WIN541_DRIVER_DIRECT_WEBVIEW_SESSION",mode=mode,driverPid=child.pid,appPid=snapshot[0],
                 runtime=EDGE,productProof=False)
            yield port,sid,child.pid,snapshot
        finally:
            try: w3c(port,"DELETE",f"/session/{sid}",timeout=4)
            except (OSError,ValueError): pass

def allowed_host():
    env=os.environ
    require(sys.platform=="win32" and struct.calcsize("P")==8 and sys.version_info>=(3,11)
            and {key:env.get(key) for key in ("GITHUB_ACTIONS","RUNNER_ENVIRONMENT","RUNNER_OS","RUNNER_ARCH",
                   "GITHUB_REPOSITORY","GITHUB_REF","GITHUB_EVENT_NAME","GITHUB_RUN_ATTEMPT")}=={
             "GITHUB_ACTIONS":"true","RUNNER_ENVIRONMENT":"github-hosted","RUNNER_OS":"Windows","RUNNER_ARCH":"X64",
             "GITHUB_REPOSITORY":"Omnividente/omp-desktop","GITHUB_REF":REF,"GITHUB_EVENT_NAME":"push","GITHUB_RUN_ATTEMPT":"1"},
            "windows-disposable-host-required")
    p=Path(env["RUNNER_TEMP"]).resolve(strict=True)
    require(p.is_dir() and re.fullmatch(r"[a-zA-Z]:",p.drive),"runner-temp-not-local-directory")
    return p

def clean_test_env(root,fixture,cli,guard,shared):
    # Only operating-system names are inherited; no GitHub tokens, credentials or user provider settings.
    env=shared.clean_env(root,fixture,cli,guard)
    for k in ("PATH","DISPLAY","XAUTHORITY"):
        env.pop(k,None)
    system=Path(env["SystemRoot"]).resolve(strict=True)
    env.update(PATH=f"{system / 'System32'};{system}",MSEDGEDRIVER_TELEMETRY_OPTOUT="1",
               TAURI_AUTOMATION="true",TAURI_WEBVIEW_AUTOMATION="true",
               OMP_541_OWNED_WEBVIEW=str(root/"webview2"))
    return env

PROFILE_FIELDS=("roamingMatchesSeeder","localMatchesSeeder","tokenProfileMatchesSeeder",
                "syntheticUserProfileObserved","appDataNotInherited","localAppDataNotInherited",
                "syntheticSeedReadable")
ROUTE_SHAPES={"none","data-url","about-url","other-positional","explicit-workspace"}

def fixture_layout(root,fixture,shared):
    workspace=Path(fixture["workspace"]).resolve(strict=True)
    history=Path(fixture["path"]).resolve(strict=True)
    sessions=Path(fixture["sessionRoot"]).resolve(strict=True)
    require(workspace.is_dir() and sessions.is_dir() and history.is_file() and
            workspace!=root and sessions!=root and workspace.is_relative_to(root) and
            sessions.is_relative_to(root) and history.parent.samefile(sessions),
            "windows-fixture-layout-invalid")
    with history.open("rb") as f:
        title=json.loads(f.readline(257)); head=json.loads(f.readline(8192))
    require(title.get("title")==shared.TITLE and head.get("version")==3 and head.get("id")==fixture["sessionId"] and
            Path(head.get("cwd","")).samefile(workspace) and shared.actual_file_hash(history)==fixture["sha256"],
            "windows-fixture-header-or-path-invalid")
    return workspace,sessions,history

@contextmanager
def profile_seed_probe(root,fixture,env,host,shared):
    # Reproduce the old seeder's plain runner PowerShell query. Do not write to the real app namespace.
    powershell=("[Console]::OutputEncoding=[Text.Encoding]::UTF8; "
                "@([Environment]::GetFolderPath('ApplicationData'),[Environment]::GetFolderPath('LocalApplicationData'),"
                "[Environment]::GetFolderPath('UserProfile')) | ConvertTo-Json -Compress")
    got=sp.run(["pwsh","-NoProfile","-NonInteractive","-Command",powershell],
               text=True,encoding="utf-8-sig",capture_output=True,timeout=8,check=True)
    parsed=json.loads(got.stdout)
    require(isinstance(parsed,list) and len(parsed)==3 and all(isinstance(v,str) and v for v in parsed),
            "legacy-seeder-known-folders-invalid")
    roaming,local,profile=(Path(v).resolve(strict=True) for v in parsed)
    require(all(v.is_dir() and re.fullmatch(r"[a-zA-Z]:",v.drive) for v in (roaming,local,profile))
            and roaming.is_relative_to(profile) and roaming!=profile,
            "legacy-seeder-known-folders-outside-disposable-profile")
    workspace,sessions,history=fixture_layout(root,fixture,shared)
    namespace_absent=all(not v.exists() for v in (roaming/"com.ompdesk.desktop",local/"com.ompdesk.desktop",profile/".omp"))
    drive_qualified=all(re.fullmatch(r"[a-zA-Z]:",v.drive) is not None for v in (workspace,sessions,history))
    emit("WIN541_SYNTHETIC_WINDOWS_FIXTURE_METADATA",fixturePrefixHashVerified=True,headerWorkspaceSameFile=True,
         discoverableJsonlAtSeedRoot=True,driveQualifiedPaths=drive_qualified,
         appNamespacesAndDefaultAgentAbsent=namespace_absent,productProof=False,nativePty=False)
    require(namespace_absent and drive_qualified,"legacy-seed-profile-or-fixture-not-fresh-local")
    with tempfile.TemporaryDirectory(prefix="omp541-profile-",dir=roaming) as scratch:
        owned=Path(scratch)
        test_settings=owned/"settings.json"
        # This is the original seeder's exact settings shape with an owned, never-launched CLI stand-in.
        shared.exact_json(test_settings,{"ompExecutable":str(host),"sessionRoot":fixture["sessionRoot"],
            "lastWorkspace":fixture["workspace"],"recentWorkspaces":[fixture["workspace"]],"language":"en",
            "railMode":"expanded","desktopTheme":"dark","providerEnv":{}})
        read_back=json.loads(test_settings.read_bytes())
        require(Path(read_back["sessionRoot"]).samefile(sessions) and Path(read_back["lastWorkspace"]).samefile(workspace)
                and Path(read_back["ompExecutable"]).samefile(host) and read_back["providerEnv"]=={},
                "windows-fixture-settings-roundtrip-invalid")
        env.update(OMP_541_PROFILE_PROBE_NONCE=owned.name,OMP_541_PROFILE_PROBE_SEED_SHA=shared.actual_file_hash(test_settings),
                   OMP_541_SEED_ROAMING=str(roaming),OMP_541_SEED_LOCAL=str(local),
                   OMP_541_SEED_TOKEN_PROFILE=str(profile),OMP_541_SEED_SYNTHETIC_HOME=str(root/"home"))
        yield

def profile_observations(bits,route):
    require(isinstance(bits,str) and re.fullmatch(r"[01]{7}",bits) and route in ROUTE_SHAPES,
            "known-folder-profile-sample-invalid")
    values=dict(zip(PROFILE_FIELDS,[v=="1" for v in bits]))
    values["syntheticSeedReadable"]=values.pop("syntheticSeedReadable")
    return {**values,"driverHostStartupRouteShape":route}

def checked_host(temp, digest, shared):
    host=(temp/"omp541-wv2-smoke"/"OwnedWebView.exe").resolve(strict=True)
    require(host.is_relative_to(temp) and host.is_file() and
            shared.actual_file_hash(host)==digest,"wrong-small-host")
    return host

def owned_webview_sample(native,driver,host,root,env,mode,shared):
    with webview_session(native,driver,host,root,env,mode,shared) as (port,sid,_,app):
        script=("const p=document.querySelector('#dot-proof'); return p ? "
                "[p.textContent,p.dataset.engine,Number(p.dataset.browserPid),p.dataset.profileBits,"
                "p.dataset.routeShape,p.dataset.effectiveProfile] : null")
        row=wait_for("owned-webview-sentinel-missing",
                     lambda:w3c(port,"POST",f"/session/{sid}/execute/sync",{"script":script,"args":[]}),8)
        require(isinstance(row,list) and len(row)==6 and row[:2]==["owned-webview-sentinel",EDGE] and
                type(row[2]) is int and row[2]>0,"owned-webview-sentinel-invalid")
        browser=wait_for("owned-webview-browser-pid-unavailable",lambda:native.owned_browser(app[0],row[2]),8)
        emit("WIN541_WEBVIEW2_PREFLIGHT_PASS",mode=mode,runtime=EDGE,appPid=app[0],webviewPid=browser[0],
             directLaunch=True,nativeDom=True,productProof=False,manualInput=False)
        return row

def smoke(temp,a,native,shared):
    root=temp/("win541-smoke-"+uuid.uuid4().hex)
    root.mkdir()
    host=checked_host(temp,a.application_sha,shared)
    driver=(temp/"omp541-reviewed-driver"/"msedgedriver.exe").resolve(strict=True)
    with shared.Trap() as local, shared.Trap() as proxy:
        fixture=shared.generate(root,local.port,witness=False)
        env=clean_test_env(root,fixture,host,proxy,shared)
        env["OMP_541_DRIVER_SMOKE"]="1"
        parity=profile_seed_probe(root,fixture,env,host,shared) if a.profile_parity else nullcontext()
        with parity:
            row=owned_webview_sample(native,driver,host,root,env,"smoke",shared)
            if a.profile_parity:
                obs=profile_observations(row[3],row[4])
                emit("WIN541_PROFILE_PARITY_OBSERVED",**obs,productProof=False,cargoBuilt=False)
                require(obs["roamingMatchesSeeder"] and obs["syntheticSeedReadable"],"profile-seed-path-parity-unconfirmed")
                require(obs["driverHostStartupRouteShape"]=="none","driver-host-has-startup-route")
                emit("WIN541_PRE_CARGO_SEED_READABILITY_PASS",productProof=False,cargoBuilt=False)

PROFILE_RESULTS={"roaming-owned-default","roaming-nonstandard-owned","roaming-outside-owned-home","roaming-unavailable",
    "profile-isolation-mismatch","profile-witness-mode-invalid","verified-roaming-reparse-or-missing",
    "settings-missing-or-reparse","seed-size-invalid","seed-digest-mismatch","seed-read-io","seed-read-permission","seed-readable"}

def plain_item(info, kind):
    return kind(info.st_mode) and not (getattr(info,"st_file_attributes",0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)

def directory_identity(path):
    info=path.lstat()
    require(plain_item(info,stat.S_ISDIR) and path.resolve(strict=True)==path and info.st_ino>0,
            "seed-directory-reparse-or-noncanonical")
    return (info.st_dev,info.st_ino)

def profile_result(row, expected):
    result=row[5]
    require(type(result) is str and result in PROFILE_RESULTS and row[4] in ROUTE_SHAPES,
            "effective-profile-sample-invalid")
    require(row[4]=="none","driver-host-has-startup-route")
    require(result==expected,"effective-"+result)

def verify_directory_anchors(anchors):
    require(all(directory_identity(p)==before for p,before in anchors.items()),"seed-directory-identity-changed")

def verify_seed_file(settings, anchors, digest, shared):
    verify_directory_anchors(anchors)
    item=settings.lstat()
    require(plain_item(item,stat.S_ISREG) and item.st_nlink==1 and settings.resolve(strict=True)==settings
            and 0<item.st_size<=8192 and shared.actual_file_hash(settings)==digest,"synthetic-seed-identity-changed")

def write_effective_seed(root, fixture, cli, discovered, shared):
    # This status already compared the actual Win32 result in the driver-launched process to this exact synthetic suffix.
    profile_result(discovered,"roaming-owned-default")
    fixture_layout(root,fixture,shared)
    home=root/"home"
    roaming=home/"AppData"/"Roaming"
    config=roaming/"com.ompdesk.desktop"
    anchors={root:directory_identity(root),home:directory_identity(home)}
    for directory in (home/"AppData",roaming):
        try:
            anchors[directory]=directory_identity(directory)
        except FileNotFoundError:
            verify_directory_anchors(anchors)
            directory.mkdir(exist_ok=False)
            anchors[directory]=directory_identity(directory)
    # Never inspect or reuse a pre-existing application namespace or follow any reparse point.
    verify_directory_anchors(anchors)
    try:
        config.mkdir(exist_ok=False)
    except FileExistsError:
        raise ValueError("synthetic-app-namespace-already-exists") from None
    anchors[config]=directory_identity(config)
    settings=config/"settings.json"
    row={"ompExecutable":str(cli),"sessionRoot":fixture["sessionRoot"],
         "lastWorkspace":fixture["workspace"],"recentWorkspaces":[fixture["workspace"]],"language":"en",
         "railMode":"expanded","desktopTheme":"dark","providerEnv":{}}
    data=(json.dumps(row,ensure_ascii=False,separators=(",",":"))+"\n").encode("utf-8")
    require(0<len(data)<=8192,"synthetic-seed-size-invalid")
    verify_directory_anchors(anchors)
    with settings.open("xb") as file:
        file.write(data)
    digest=hashlib.sha256(data).hexdigest()
    verify_seed_file(settings,anchors,digest,shared)
    return settings,anchors,digest

def effective_profile(temp,native,driver,root,env,fixture,cli,host_digest,shared):
    host=checked_host(temp,host_digest,shared)
    def sample(mode, digest=None):
        udf=root/("webview2-"+mode)
        udf.mkdir(exist_ok=False)
        # Keep the actual product HOME, USERPROFILE, cwd, token and allowlist. Only the small witness
        # flags and per-window browser data dir differ. Do not introduce APPDATA/LOCALAPPDATA overrides.
        test_env={**env,"OMP_541_DRIVER_SMOKE":"1","OMP_541_EFFECTIVE_PROFILE_MODE":mode,
                  "OMP_541_OWNED_WEBVIEW":str(udf),"WEBVIEW2_USER_DATA_FOLDER":str(udf)}
        if digest is not None:
            test_env["OMP_541_EFFECTIVE_SEED_SHA"]=digest
        return owned_webview_sample(native,driver,host,root,test_env,"roaming-"+mode,shared)
    found=sample("discover")
    settings,anchors,digest=write_effective_seed(root,fixture,cli,found,shared)
    checked=sample("verify",digest)
    profile_result(checked,"seed-readable")
    verify_seed_file(settings,anchors,digest,shared)
    emit("WIN541_EFFECTIVE_PROFILE_SEED_VERIFIED",sameDriverContext=True,normalKnownFolderLookup=True,
         canonicalSyntheticHome=True,exactSeedHash=True,freshNamespace=True,manualInput=False,productProof=False)

def seed_preflight(temp,a,native,shared):
    root=temp/("win541-seed-"+uuid.uuid4().hex)
    root.mkdir()
    host=checked_host(temp,a.application_sha,shared)
    driver=(temp/"omp541-reviewed-driver"/"msedgedriver.exe").resolve(strict=True)
    with shared.Trap() as provider,shared.Trap() as proxy:
        fixture=shared.generate(root,provider.port,witness=False)
        env=clean_test_env(root,fixture,host,proxy,shared)
        effective_profile(temp,native,driver,root,env,fixture,host,a.application_sha,shared)
        require(provider.connections==0,"unexpected-synthetic-provider-contact")
        emit("WIN541_PRE_CARGO_EFFECTIVE_SEED_PASS",productProof=False,cargoBuilt=False,nativePty=False)

def check_windows_cli(cli, fixture, env, shared):
    digest=shared.validate_cli(cli)
    out,status=shared.exec_captured([str(cli),"--version"],fixture,env,12,8192)
    exact=status["stdoutBytes"]==len(out) and out in (b"omp/19.7.0\n",b"omp/19.7.0\r\n")
    emit("WIN541_OFFICIAL_CLI_VERSION_OBSERVATION",**status,exactVersion=exact,cliSha256=digest)
    require(status["execStatus"]=="exit" and status["exitCode"]==0 and exact,
            "exact-windows-cli-version-not-observed")
    return digest

def cli_preflight(temp,a,_native,shared):
    require(a.cli is not None,"native-cli-missing")
    cli=Path(a.cli).resolve(strict=True)
    require(cli.is_relative_to(temp),"native-cli-unowned")
    root=temp/("win541-cli-"+uuid.uuid4().hex)
    root.mkdir()
    with shared.Trap() as provider,shared.Trap() as proxy:
        fixture=shared.generate(root,provider.port,witness=False)
        env=clean_test_env(root,fixture,cli,proxy,shared)
        digest=check_windows_cli(cli,fixture,env,shared)
        shared.get_catalog(cli,fixture,env)
        require(provider.connections==0,"unexpected-synthetic-provider-contact")
        emit("WIN541_OFFICIAL_CLI_PREFLIGHT_PASS",cli="19.7.0",cliSha256=digest,
             syntheticSelectors=2,productProof=False,nativePty=False,osWideEgressProven=False)

def supervised_cli_anchors(native, runtime_pid, app, official_cli):
    # The pinned 19.7.0 Windows TUI/TTY path uses Bun.spawn with inherited
    # stdio: Desktop owns the exact CLI supervisor, which owns the exact TUI.
    require(type(runtime_pid) is int and runtime_pid>0,"invalid-cli-runtime-pid")
    runtime_process=native.processes().get(runtime_pid)
    require(runtime_process is not None,"cli-runtime-process-unavailable")
    launcher_pid=runtime_process[0]
    require(type(launcher_pid) is int and launcher_pid>0 and
            len({app[0],launcher_pid,runtime_pid})==3,"cli-supervised-chain-required")
    launcher=native.anchor(launcher_pid,app[0],"cli-launcher",official_cli)
    runtime=native.anchor(runtime_pid,launcher_pid,"cli-runtime",official_cli)
    require(app[1]<=launcher[1]<=runtime[1],"cli-supervised-creation-order-invalid")
    require(native.anchor(launcher_pid,app[0],"cli-launcher",official_cli)==launcher,
            "cli-launcher-identity-changed-during-read")
    return launcher,runtime

def desktop_not_ready(port,sid,native,app,shared):
    script=(Path(__file__).with_name("desktop-dom-diagnostic.js")).read_text(encoding="utf-8")
    known={"blank","tauri","other","loading","interactive","complete"}
    def bounded(value):
        if type(value) is bool: return True
        if type(value) is int: return 0<=value<=100000
        return type(value) is str and value in known
    try:
        tab=w3c(port,"GET",f"/session/{sid}/window/handles",timeout=3)
        count=min(len(tab),100000) if isinstance(tab,list) else 0
        browser_owned=native.owned_browser(app[0]) is not None
        row=w3c(port,"POST",f"/session/{sid}/execute/sync",{"script":script,"args":[shared.TITLE]},timeout=4)
        require(isinstance(row,dict) and len(row)<=35 and
                all(re.fullmatch(r"[a-zA-Z][a-zA-Z0-9]{0,49}",k) and bounded(v) for k,v in row.items()),
                "startup-diagnostic-response-not-sanitized")
        emit("WIN541_PRODUCT_DOM_BEFORE_RESUME",**row,windowCount=count,ownedWebViewProcess=browser_owned,
             productProof=False,nativePty=False)
    except Exception as exc:
        # Supplemental telemetry must not suppress or convert the original failure.
        emit("WIN541_PRODUCT_DIAGNOSTIC_INCOMPLETE",category=type(exc).__name__,productProof=False)

def native_product(temp,a,native,shared):
    root=temp/("win541-product-"+uuid.uuid4().hex)
    root.mkdir()
    require(a.cli is not None and a.application is not None and a.app_tree==APP_TREE,"native-inputs-missing")
    cli=Path(a.cli).resolve(strict=True)
    app=Path(a.application).resolve(strict=True)
    require(cli.is_relative_to(temp) and app.is_relative_to(temp) and app.name=="omp-desktop.exe" and
            shared.actual_file_hash(app)==a.application_sha,"wrong-exact-native-app")
    driver=(temp/"omp541-reviewed-driver"/"msedgedriver.exe").resolve(strict=True)
    with shared.Trap() as provider, shared.Trap() as proxy:
        fixture=shared.generate(root,provider.port,witness=True)
        env=clean_test_env(root,fixture,cli,proxy,shared)
        cli_sha=check_windows_cli(cli,fixture,env,shared)
        effective_profile(temp,native,driver,root,env,fixture,cli,a.small_host_sha,shared)
        with webview_session(native,driver,app,root,env,"desktop",shared) as (port,sid,driver_pid,first_app):
            js=(Path(a.shared)/"dom-witness.js").read_text(encoding="utf-8")
            def dom(phase):
                v=w3c(port,"POST",f"/session/{sid}/execute/sync",{"script":js,"args":[phase,shared.TITLE]})
                require(isinstance(v,dict) and not v.get("error"),"desktop-dom-"+phase)
                return v
            try:
                ready=wait_for("exact-desktop-resume-row-unavailable",lambda:(v if (v:=dom("ready")).get("ready") else None),18)
            except Exception:
                desktop_not_ready(port,sid,native,first_app,shared)
                raise
            require(ready.get("expectedOrigin") and "AppleWebKit/" in ready.get("ua","") and
                    "Chrome/" in ready.get("ua",""),"desktop-webview2-origin-or-ua-mismatch")
            browser=wait_for("desktop-webview2-runtime-image-missing",lambda:native.owned_browser(first_app[0]),8)
            emit("WIN541_DESKTOP_RESUME_READY",appTree=APP_TREE,appSha256=a.application_sha,
                 appPid=first_app[0],webviewPid=browser[0],runtime=EDGE)
            require(dom("resume").get("clicked")==1,"resume-click-not-once")
            cli_row=wait_for("native-startup-witness-missing",lambda:shared.cli_receipt(root,fixture,cli,app),45)
            require(cli_row["appPid"]==first_app[0],"desktop-witness-app-mismatch")
            launcher,runtime=supervised_cli_anchors(native,cli_row["pid"],first_app,cli)
            emit("WIN541_OWNED_CONPTY_ANCHOR",driverPid=driver_pid,appPid=first_app[0],
                 cliLauncherPid=launcher[0],cliRuntimePid=runtime[0],appCreation=first_app[1],
                 cliLauncherCreation=launcher[1],cliRuntimeCreation=runtime[1],
                 ttyStdin=True,ttyStdout=True,exactVendoredConPty=True,normalWindowsSupervisor=True)
            act=wait_for("native-activation-append-missing",lambda:shared.read_suffix(fixture),12)
            require(cli_row["leaf"] in (fixture["originalLeaf"],act["activationId"]),"witness-unexpected-branch-leaf")
            def saved():
                v=dom("observe")
                require(v.get("clickCount")==1,"multiple-resume-clicks")
                return v["snapshot"] if shared.judge_display(v.get("snapshot"),v.get("states",[]),"candidate") else None
            first=wait_for("native-saved-view-not-observed",saved,15)
            time.sleep(0.35)
            require(saved()==first and shared.cli_receipt(root,fixture,cli,app)==cli_row and
                    shared.read_suffix(fixture)==act,"startup-state-did-not-stabilize")
            require(native.anchor(first_app[0],driver_pid,"app",app)==first_app and
                    supervised_cli_anchors(native,runtime[0],first_app,cli)==(launcher,runtime) and
                    native.owned_browser(first_app[0],browser[0])==browser,"native-process-identity-did-not-stabilize")
            require(provider.connections==0,"unexpected-synthetic-provider-contact")
            emit("WIN541_WINDOWS_RESTORE_PASS",appTree=APP_TREE,appSha256=a.application_sha,cliSha256=cli_sha,
                 runtime=EDGE,cli="19.7.0",realConPty=True,realWebView2=True,ownedProcesses=True,normalWindowsSupervisor=True,
                 sameSessionFile=True,oneResumeClick=True,syntheticHistoryBytes=fixture["historyLen"],
                 model=shared.NEW,effort="high",appHintSavedNotLive=True,sidebarSavedMarker=True,
                 modelChoiceEnabled=True,providerPinDisabled=True,effortControlDisabled=True,
                 activationAppended=True,liveSelectorRecords=0,explicitLaunchOverride=False,
                 syntheticProviderConnections=0,localProxyConnectionAttempts=proxy.connections,
                 osWideEgressProven=False,manualInput=False)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--phase",choices=("smoke","seed","cli","product"),required=True)
    parser.add_argument("--shared",type=Path,required=True)
    parser.add_argument("--cli",type=Path)
    parser.add_argument("--application",type=Path)
    parser.add_argument("--application-sha")
    parser.add_argument("--small-host-sha")
    parser.add_argument("--profile-parity",action="store_true")
    parser.add_argument("--app-tree")
    a=parser.parse_args()
    stage="host"
    try:
        temp=allowed_host()
        stage="checked-fixture"
        require(a.shared.resolve(strict=True)==temp/"omp541-linux-witness","unexpected-shared-witness-root")
        sys.path.insert(0,str(a.shared))
        import probe as shared
        stage=a.phase
        require(a.phase=="cli" or (isinstance(a.application_sha,str) and re.fullmatch(r"[0-9a-f]{64}",a.application_sha)),
                "invalid-executable-digest")
        require(not a.profile_parity or a.phase=="smoke","profile-parity-requires-smoke-phase")
        require(a.phase!="product" or (isinstance(a.small_host_sha,str) and re.fullmatch(r"[a-f0-9]{64}",a.small_host_sha)),
                "missing-exact-small-host-digest")
        native=Native() if a.phase!="cli" else None
        {"smoke":smoke,"seed":seed_preflight,"cli":cli_preflight,"product":native_product}[a.phase](temp,a,native,shared)
        return 0
    except Exception as ex:
        msg=str(ex)
        code=msg if re.fullmatch(r"[a-z0-9-]{1,72}",msg) else type(ex).__name__
        emit("WIN541_NATIVE_INCOMPLETE",stage=stage,code=code,productProof=False)
        return 24

if __name__=="__main__":
    raise SystemExit(main())
