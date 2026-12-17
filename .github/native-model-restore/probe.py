#!/usr/bin/env python3
"""Read-only proof of a real OMP Desktop Resume. Use only a disposable GitHub runner."""
import argparse
import ctypes
import errno
import os
import pathlib
import queue
import re
import socket
import subprocess as sp
import sys
import threading
import tempfile
import time
import urllib.request
import uuid
import json
import hashlib
from contextlib import contextmanager
from fixture import (CLI_ASSETS, CLI_VERSION, NEW, NEW_NAME, OLD, OLD_NAME, TITLE, generate, read_suffix, exact_json, require)

HERE = pathlib.Path(__file__).resolve().parent
ENC = "utf-8"
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

def emit(result, **fields):
    print(json.dumps({"result":result, **fields},separators=(",",":")), flush=True)

def until(tag, f, seconds=30):
    end = time.monotonic()+seconds
    while time.monotonic()<end:
        result=f()
        if result is not None and result is not False:
            return result
        time.sleep(0.08)
    raise ValueError(tag)

@contextmanager
def process(args, *, cwd, env, **kwargs):
    p=sp.Popen([str(x) for x in args],cwd=cwd,env=env,**kwargs)
    try:
        yield p
    finally:
        if p.poll() is None:
            p.terminate()
            try: p.wait(timeout=4)
            except sp.TimeoutExpired:
                p.kill()
                p.wait(timeout=4)

class Trap:
    def __init__(self):
        self.socket=socket.socket()
        self.socket.bind(("127.0.0.1",0)); self.port=self.socket.getsockname()[1]
        self.socket.listen(16); self.socket.settimeout(0.1)
        self.connections=0
        self.stop=threading.Event()
        self.thread=threading.Thread(target=self._serve,daemon=True)
    def __enter__(self):
        self.thread.start(); return self
    def _serve(self):
        while not self.stop.is_set():
            try:
                conn,_ = self.socket.accept()
            except TimeoutError:
                continue
            except OSError:
                return
            self.connections+=1
            conn.close()
    def __exit__(self, *_):
        self.stop.set(); self.thread.join(1)
        self.socket.close()

def actual_file_hash(p):
    with p.open("rb") as f: return hashlib.file_digest(f,"sha256").hexdigest()

def validate_cli(cli):
    filename,digest=CLI_ASSETS[sys.platform]
    require(cli.name==filename and not cli.is_symlink() and cli.is_file() and actual_file_hash(cli)==digest,
            "wrong-official-cli-release-asset")
    return digest

def clean_env(root, proof, cli, guard):
    allowed=("PATH","SystemRoot","WINDIR","SystemDrive","ComSpec","PATHEXT","ProgramFiles","ProgramFiles(x86)",
             "ProgramW6432","NUMBER_OF_PROCESSORS","DISPLAY","XAUTHORITY")
    env={k:os.environ[k] for k in allowed if k in os.environ}
    proxy=f"http://127.0.0.1:{guard.port}"
    env.update(HOME=str(root/"home"),USERPROFILE=str(root/"home"),TEMP=str(root/"tmp"),TMP=str(root/"tmp"),
        XDG_CONFIG_HOME=str(root/"xdg-control"),XDG_DATA_HOME=str(root/"xdg-control"),XDG_CACHE_HOME=str(root/"xdg-control"),
        PI_CODING_AGENT_DIR=proof["agent"],CODEX_HOME=str(root/"home"/"no-codex"),
        OMP_SKIP_SETUP="1",PI_NO_TITLE="1",TERM="xterm-256color",
        WEBVIEW2_USER_DATA_FOLDER=str(root/"webview2"),
        HTTP_PROXY=proxy,HTTPS_PROXY=proxy,ALL_PROXY=proxy,NO_PROXY="127.0.0.1,localhost,::1",
        OMP_RESTORE_PROOF="1",OMP_RESTORE_ROOT=str(root),OMP_RESTORE_FILE=proof["path"],OMP_RESTORE_CLI=str(cli))
    return env

VERSION_STDOUT = f"omp/{CLI_VERSION}\n".encode("ascii")
VERSION_LIMIT = 8192
CATALOG_LIMIT = 1048576

def temp_dir(proof):
    return pathlib.Path(proof["workspace"]).parent / "tmp"

def describe_stderr(data, total):
    if total==0: return "empty"
    if total>len(data): return "too-large"
    sample=data.lower()
    patterns=[
        ("glibc-version", rb"glibc_[0-9.]+|requires glibc"),
        ("dynamic-loader", rb"error while loading shared libraries|ld-linux|cannot open shared object"),
        ("bun-runtime", rb"bun runtime must be|bun has crashed|bun panic"),
        ("cpu-instruction", rb"illegal instruction|unsupported cpu|requires avx"),
        ("signal-or-crash", rb"segmentation fault|fatal error|stack overflow"),
        ("network-unavailable", rb"network is unreachable|enetunreach|connection refused|econnrefused"),
        ("profile-config", rb"models\.ya?ml|config\.ya?ml|validation failed"),
        ("path-or-permission", rb"enoent|eacces|permission denied|not a directory"),
        ("out-of-memory", rb"out of memory|allocation failed|cannot allocate memory"),
        ("terminal-availability", rb"not a tty|inappropriate ioctl|stty"),
    ]
    return next((kind for kind,rx in patterns if re.search(rx,sample)), "other-diagnostic")

def shape_version(data,total):
    if total>len(data): return "too-large"
    if data==VERSION_STDOUT: return "exact-tagged-omp-line"
    if data==CLI_VERSION.encode()+b"\n": return "bare-version-line"
    if not data: return "empty"
    if re.fullmatch(rb"omp/\d+\.\d+\.\d+[-+A-Za-z0-9.]*\n",data): return "other-tagged-version"
    if VERSION_STDOUT in data: return "extra-output-with-version"
    return "unexpected-shape"

def held_output(file,limit):
    total=os.fstat(file.fileno()).st_size
    file.seek(0)
    return file.read(limit),total

def exec_captured(args,proof,env,seconds,limit):
    started=time.monotonic()
    with tempfile.TemporaryFile(dir=temp_dir(proof)) as stdout,tempfile.TemporaryFile(dir=temp_dir(proof)) as stderr:
        code=None; failure=None; err=None
        try:
            result=sp.run(args,cwd=proof["workspace"],env=env,stdin=sp.DEVNULL,
                          stdout=stdout,stderr=stderr,timeout=seconds,check=False)
            code=result.returncode
        except sp.TimeoutExpired:
            failure="timeout"
        except OSError as ex:
            failure="spawn-error"
            err=ex.errno if ex.errno in (errno.ENOENT,errno.ENOEXEC,errno.EACCES,errno.ETXTBSY,errno.ENOMEM,errno.EPERM) else None
        raw,raw_size=held_output(stdout,limit)
        diagnostic,stderr_size=held_output(stderr,VERSION_LIMIT)
    result={"exitCode":code if code is not None and code>=0 else None,
            "signal":-code if code is not None and code<0 else None,
            "execStatus":failure or ("exit" if code is not None and code>=0 else "signal"),
            "spawnErrno":err,"elapsedMs":int((time.monotonic()-started)*1000),
            "stdoutBytes":raw_size,"stderrBytes":stderr_size,"stderrCategory":describe_stderr(diagnostic,stderr_size)}
    return raw,result

def check_version(cli,proof,env):
    data,status=exec_captured([cli,"--version"],proof,env,25,VERSION_LIMIT)
    shape=shape_version(data,status["stdoutBytes"])
    digest=None if shape=="too-large" else hashlib.sha256(data).hexdigest()
    emit("OMP_541_CLI_VERSION_OBSERVATION",**status,stdoutShape=shape,stdoutSha256=digest,
         exactExpectedSha256=hashlib.sha256(VERSION_STDOUT).hexdigest())
    require(status["execStatus"]=="exit" and status["exitCode"]==0 and shape=="exact-tagged-omp-line",
            "wrong-exact-cli-version-line")

def get_catalog(cli, proof, env):
    data,status=exec_captured([cli,"models","--json","--kind","all"],proof,env,30,CATALOG_LIMIT)
    catalog=None
    if status["stdoutBytes"]<=len(data):
        try:
            parsed=json.loads(data)
            if isinstance(parsed,dict) and isinstance(parsed.get("models"),list) and all(isinstance(m,dict) for m in parsed["models"]):
                catalog=parsed["models"]
        except (ValueError,TypeError):
            pass
    emit("OMP_541_CLI_CATALOG_OBSERVATION",**status,
         stdoutShape="available-models-array" if catalog is not None else "unavailable-models-array",
         modelCount=len(catalog) if catalog is not None else None)
    require(status["execStatus"]=="exit" and status["exitCode"]==0,"cli-catalog-request-failed")
    require(catalog is not None,"cli-catalog-shape-invalid")
    for sel in (OLD,NEW):
        provider,id_=sel.split("/")
        matches=[m for m in catalog if (m.get("provider"),m.get("id"))==(provider,id_)]
        # Tagged 19.7.0 emits only getAvailable(kind) rows, no separate available flag.
        effort="high" if sel==NEW else "max"
        name=NEW_NAME if sel==NEW else OLD_NAME
        require(len(matches)==1 and matches[0].get("selector")==sel and matches[0].get("kind")=="chat" and
                matches[0].get("name")==name and
                isinstance(matches[0].get("thinking"),list) and effort in matches[0]["thinking"],
                "fixture-selector-or-effort-not-available")
    emit("EXACT_CLI_CATALOG_READY",cli=CLI_VERSION,syntheticSelectors=2,profile="temporary")

def rpc_state(cli, proof, env):
    rows=queue.Queue(128)
    ready=False; sent=False; response=False; matching=False; frame_count=0; observed_code=None
    notice="none"; failure="none"
    with tempfile.TemporaryFile(dir=temp_dir(proof)) as stderr:
        try:
            with process([cli,"--mode","rpc","--no-ui","--resume",proof["path"]],cwd=proof["workspace"],env=env,
                         stdin=sp.PIPE,stdout=sp.PIPE,stderr=stderr) as p:
                def reader():
                    try:
                        while raw:=p.stdout.readline(65537):
                            require(len(raw)<=65536 and raw.endswith(b"\n"),"rpc-frame-too-large-or-truncated")
                            row=json.loads(raw)
                            require(isinstance(row,dict),"rpc-frame-not-object")
                            rows.put(("data",row),timeout=1)
                    except (ValueError,TypeError):
                        rows.put(("malformed",None),timeout=1)
                    finally:
                        try: rows.put(("eof",None),timeout=1)
                        except queue.Full: pass
                threading.Thread(target=reader,daemon=True).start()
                try:
                    end=time.monotonic()+35
                    while time.monotonic()<end:
                        try: kind,row=rows.get(timeout=max(0.1,end-time.monotonic()))
                        except queue.Empty: raise ValueError("rpc-startup-deadline") from None
                        require(kind!="malformed","rpc-malformed-frame")
                        require(kind!="eof","rpc-ended-before-activation-evidence")
                        frame_count+=1
                        if row.get("type") == "notice":
                            notice="session-model-restore" if row.get("source")=="session-model-restore" else "other-notice"
                            require(notice!="session-model-restore","rpc-refused-model-restore")
                        if row.get("type")=="ready" and not sent:
                            ready=True
                            p.stdin.write(b'{"type":"get_state","id":"read-state-only"}\n');p.stdin.flush();sent=True
                        if row.get("id")=="read-state-only":
                            response=True
                            require(sent and row.get("success") is True and row.get("command")=="get_state","rpc-get-state-refused")
                            d=row.get("data");m=d.get("model") if isinstance(d,dict) else None
                            require(isinstance(m,dict),"rpc-state-missing-model")
                            require(f'{m.get("provider")}/{m.get("id")}'==NEW and d.get("thinkingLevel")=="high" and
                                    d.get("configuredThinkingLevel")=="high" and same_path(d.get("sessionFile"),proof["path"]) and
                                    d.get("sessionId")==proof["sessionId"] and d.get("isStreaming") is False,
                                    "rpc-restored-other-selection")
                            matching=True
                            return until("rpc-activation-append-missing",lambda:read_suffix(proof),8)
                    raise ValueError("rpc-startup-deadline")
                finally:
                    observed_code=p.poll()
        except ValueError as ex:
            code=str(ex)
            failure=code if re.fullmatch(r"[a-z0-9-]{1,60}",code) else "unclassified-rpc-validation"
            raise
        except OSError:
            failure="rpc-process-io-or-spawn"
            raise
        finally:
            diagnostic,size=held_output(stderr,VERSION_LIMIT)
            emit("OMP_541_CLI_RPC_OBSERVATION",ready=ready,readStateSent=sent,response=response,matchedSelection=matching,
                 frames=frame_count,notice=notice,exitedBeforeCleanup=observed_code,code=failure,
                 stderrBytes=size,stderrCategory=describe_stderr(diagnostic,size))

def same_path(a,b,*,strict=False):
    if not all(isinstance(value,(str,os.PathLike)) for value in (a,b)): return False
    try: return os.path.samefile(a,b)
    except OSError:
        if strict: raise
        return False

def desktop_profile(root, proof, cli):
    if sys.platform=="win32":
        # Get the real Tauri KnownFolder path; APPDATA substitution is not proof.
        cmd=("[Console]::OutputEncoding=[Text.Encoding]::UTF8; "
             "@([Environment]::GetFolderPath('ApplicationData'),[Environment]::GetFolderPath('LocalApplicationData'),"
             "[Environment]::GetFolderPath('UserProfile')) | ConvertTo-Json -Compress")
        got=sp.run(["pwsh","-NoProfile","-NonInteractive","-Command",cmd],
                   text=True,encoding="utf-8-sig",capture_output=True,timeout=8,check=True)
        a,b,h=map(pathlib.Path,json.loads(got.stdout))
        require(all(p.is_absolute() and p.is_dir() for p in (a,b,h)),"invalid-windows-known-folders")
        config=a/"com.ompdesk.desktop"
        require(not (b/"com.ompdesk.desktop").exists() and not (h/".omp").exists(),"unowned-windows-profile")
    else:
        config=root/"xdg-control"/"com.ompdesk.desktop"
    config.mkdir(exist_ok=False)
    exact_json(config/"settings.json",{"ompExecutable":str(cli),"sessionRoot":proof["sessionRoot"],
        "lastWorkspace":proof["workspace"],"recentWorkspaces":[proof["workspace"]],"language":"en",
        "railMode":"expanded","desktopTheme":"dark","providerEnv":{}})

def exe_path(pid):
    require(type(pid) is int and pid>0,"invalid-pid")
    from ctypes import wintypes
    kernel=ctypes.WinDLL("kernel32",use_last_error=True)
    query=kernel.QueryFullProcessImageNameW
    query.argtypes=(wintypes.HANDLE,wintypes.DWORD,wintypes.LPWSTR,ctypes.POINTER(wintypes.DWORD))
    query.restype=wintypes.BOOL
    handle=kernel.OpenProcess
    handle.argtypes=(wintypes.DWORD,wintypes.BOOL,wintypes.DWORD)
    handle.restype=wintypes.HANDLE
    close=kernel.CloseHandle
    close.argtypes=(wintypes.HANDLE,);close.restype=wintypes.BOOL
    h=handle(0x1000,False,pid)
    require(bool(h),"native-child-no-longer-running")
    try:
        cap=wintypes.DWORD(32768)
        path=ctypes.create_unicode_buffer(cap.value)
        require(query(h,0,path,ctypes.byref(cap)),"native-child-image-unavailable")
        return path.value
    finally:
        close(h)

def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0));return sock.getsockname()[1]

def webdriver(port, method, path, body=None, seconds=4):
    data=None if body is None else json.dumps(body,separators=(",",":")).encode()
    req=urllib.request.Request(f"http://127.0.0.1:{port}"+path,method=method,data=data,headers={"Content-Type":"application/json"})
    with OPENER.open(req,timeout=seconds) as response:
        payload=response.read(65537)
        require(len(payload)<=65536,"driver-response-too-large")
        val=json.loads(payload).get("value")
        require(not (isinstance(val,dict) and val.get("error")),"driver-response-error")
        return val

def view(port, session, phase):
    row=webdriver(port,"POST",f"/session/{session}/execute/sync",
                  {"script":(HERE/"dom-witness.js").read_text(encoding=ENC),"args":[phase,TITLE]})
    require(isinstance(row,dict) and not row.get("error"),"webview-dom-"+phase)
    return row

def cli_receipt(root, proof, cli, app):
    f=root/"cli-start.private.json"
    if not f.exists():return None
    try: row=json.loads(f.read_text(encoding=ENC))
    except json.JSONDecodeError: return None
    require(row.get("role")=="official-cli-in-desktop-pty" and row.get("sessionId")==proof["sessionId"] and
            row.get("runtime")=="tui" and row.get("effort")=="high" and
            f'{row.get("provider")}/{row.get("id")}'==NEW,"native-startup-wrong-model-effort")
    require(all(row.get(k) is True for k in ("matchedResumeArg","noOverrides","sameFile","exactExecutable","tty","idle")),
            "native-startup-wrong-file-or-mode")
    terminal=row.get("terminal")
    owner=re.fullmatch(r"terminal-([1-9][0-9]*)-([1-9][0-9]*)",terminal) if isinstance(terminal,str) else None
    require(owner is not None and type(row.get("appPid")) is int and owner[1]==str(row["appPid"]),
            "native-terminal-owner-mismatch")
    if sys.platform=="win32":
        require(same_path(exe_path(row["pid"]),cli),"native-cli-executable-mismatch")
        require(same_path(exe_path(row["appPid"]),app),"native-app-executable-mismatch")
    return row

def judge_display(snapshot, states, kind):
    if not snapshot or not snapshot.get("catalogHasFixtureAstra"): return False
    if kind=="baseline":
        return snapshot.get("modelValue")==OLD and snapshot.get("effortValue")=="max"
    require(all(not s.get("modelValue") and not s.get("effortValue") for s in states), "saved-hint-used-as-live-selector")
    return (snapshot.get("modelValue")=="" and snapshot.get("modelText")==NEW_NAME+" (saved)" and
            snapshot.get("modelTitle")=="Saved model" and snapshot.get("effortValue")=="" and
            snapshot.get("effortText")=="High" and snapshot.get("effortTitle")=="Recorded setting" and
            snapshot.get("sidebarText")==NEW.split("/",1)[1]+" (saved)" and
            snapshot.get("modelDisabled") is False and snapshot.get("pinDisabled") is True and
            snapshot.get("effortDisabled") is True)

def linux_owned_listener(pid, port):
    # The fresh namespace already isolates loopback; additionally attribute the listener to our driver.
    sockets=set()
    fd_dir=pathlib.Path(f"/proc/{pid}/fd")
    for fd in fd_dir.iterdir():
        try: sockets.add(os.readlink(fd))
        except FileNotFoundError: pass
    addr=f"0100007F:{port:04X}"
    for line in pathlib.Path("/proc/net/tcp").read_text().splitlines()[1:]:
        data=line.split()
        if data[1]==addr and data[3]=="0A" and f"socket:[{data[9]}]" in sockets:
            return True
    return False

@contextmanager
def local_webdriver(a, root, proof, env, application, *, mini=False):
    real_driver=a.native_driver.resolve(strict=True)
    require(real_driver.is_file(),"wrong-native-driver-input")
    port=free_port()
    binary_location=root/"driver.private.log"
    if sys.platform=="linux":
        require(str(real_driver)=="/usr/bin/WebKitWebDriver","ubuntu-native-driver-required")
        command=[real_driver,f"--host=127.0.0.1",f"--port={port}"]
        cap={"webkitgtk:browserOptions":{"binary":str(application),"args":["--automation","about:blank"] if mini else []}}
        env={**env,"TAURI_AUTOMATION":"true","TAURI_WEBVIEW_AUTOMATION":"true"}
    else:
        require(not mini and a.driver is not None,"windows-tauri-driver-required")
        driver=a.driver.resolve(strict=True)
        nport=free_port()
        require(driver.is_file() and nport!=port,"wrong-tauri-driver-or-port")
        command=[driver,"--port",str(port),"--native-port",str(nport),"--native-driver",real_driver]
        cap={"browserName":"wry","tauri:options":{"application":str(application)}}
    with binary_location.open("xb") as log, process(
        command,cwd=proof["workspace"],env=env,stdout=log,stderr=sp.STDOUT) as p:
        def ready():
            require(p.poll() is None,"webdriver-exited")
            if sys.platform=="linux" and not linux_owned_listener(p.pid,port):
                return False
            try:
                status=webdriver(port,"GET","/status",seconds=0.8)
                return isinstance(status,dict) and status.get("ready") is True
            except OSError:return False
        until("owned-native-webdriver-not-ready",ready,12)
        response=webdriver(port,"POST","/session",{"capabilities":{"alwaysMatch":cap}},seconds=25)
        session=response.get("sessionId") if isinstance(response,dict) else None
        require(isinstance(session,str) and re.fullmatch(r"[A-Za-z0-9-]{1,128}",session),"native-webdriver-session-unavailable")
        try:
            caps=response.get("capabilities",{})
            if sys.platform=="linux" and not mini:
                require(caps.get("browserName")=="wry" and caps.get("browserVersion")=="0.58.2",
                        "wrong-wry-automation-capabilities")
            yield port,session,p.pid
        finally:
            try: webdriver(port,"DELETE",f"/session/{session}")
            except OSError: pass

def mini_browser_ready(a, root, proof, env):
    app=a.mini_browser.resolve(strict=True)
    require(sys.platform=="linux" and str(app)=="/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser",
            "canonical-ubuntu-minibrowser-required")
    with local_webdriver(a,root,proof,env,app,mini=True) as (port,session,_):
        ret=webdriver(port,"POST",f"/session/{session}/execute/sync",
                      {"script":"return [6*7,navigator.userAgent]","args":[]})
        require(isinstance(ret,list) and len(ret)==2 and ret[0]==42 and
                "AppleWebKit/" in ret[1] and "Chrome/" not in ret[1],"minibrowser-dom-execution-unavailable")
    emit("UBUNTU_NATIVE_WEBKIT_SMOKE",nativeDom=True,product=False,paidBuild=False)

def linux_process_stat(proc, pid):
    # The comm field can contain spaces or parentheses. Following it, field 3 is state.
    prefix,end,tail=(proc/"stat").read_text(encoding=ENC,errors="replace").rpartition(")")
    parts=tail.split()
    require(bool(end) and prefix.startswith(f"{pid} (") and len(parts)>19,"native-proc-stat-invalid")
    return parts[0],int(parts[1]),int(parts[4]),int(parts[19])

def linux_process_anchor(pid, executable, parent, role):
    require(type(pid) is int and pid>0,f"native-{role}-invalid-pid")
    proc=pathlib.Path(f"/proc/{pid}")
    operation="stat"
    try:
        state,ppid,tty,start=linux_process_stat(proc,pid)
        require(state not in ("Z","X","x") and start>0,f"native-{role}-not-alive")
        require(ppid==parent,f"native-{role}-wrong-parent")
        operation="exe"
        # Stat the kernel's executing file itself, not a basename, command line or
        # potentially ambiguous text target (including deleted/replaced executables).
        require(same_path(proc/"exe",executable,strict=True),f"native-{role}-executable-mismatch")
        operation="netns"
        require(os.readlink(proc/"ns/net")==os.readlink("/proc/self/ns/net"),f"native-{role}-wrong-netns")
        if role=="app":
            operation="maps"
            maps=(proc/"maps").read_text(encoding=ENC,errors="replace").splitlines()
            require(any("libwebkit2gtk-4.1.so." in line for line in maps),"product-did-not-load-webkitgtk")
        else:
            require(tty!=0,"native-cli-no-controlling-pty")
        operation="stat-recheck"
        state,ppid2,tty2,start2=linux_process_stat(proc,pid)
        require(state not in ("Z","X","x") and (ppid2,tty2,start2)==(ppid,tty,start),
                f"native-{role}-identity-changed-during-read")
        return pid,start,tty
    except OSError as exc:
        reason=("permission" if exc.errno in (errno.EACCES,errno.EPERM) else
                "missing" if exc.errno in (errno.ENOENT,errno.ESRCH) else "unavailable")
        raise ValueError(f"native-{role}-{operation}-{reason}") from None

def linux_resume_anchors(row, cli, app, driver_pid):
    app_identity=linux_process_anchor(row["appPid"],app,driver_pid,"app")
    cli_identity=linux_process_anchor(row.get("pid"),cli,app_identity[0],"cli")
    return app_identity,cli_identity

def native_desktop(a, root, proof, env, cli):
    app=a.desktop.resolve(strict=True)
    require(not a.desktop.is_symlink() and app.is_file() and actual_file_hash(app)==a.desktop_sha,
            "wrong-exact-native-app")
    expected_tree="98259a349d7cc460d99614931582d0933f366bc2" if a.expect=="candidate" else "779a53c06006fb495f90ba00b34be0b9bb828a27"
    require(a.app_tree==expected_tree,"wrong-native-product-tree")
    desktop_profile(root,proof,cli)
    with local_webdriver(a,root,proof,env,app) as (port,session,driver_pid):
        def fixture_ready():
            row=view(port,session,"ready")
            return row if row.get("ready") else None
        document=until("exact-desktop-resume-row-unavailable",fixture_ready)
        ua=document.get("ua","")
        engine="WebView2" if sys.platform=="win32" else "WebKitGTK"
        require(("AppleWebKit/" in ua and "Chrome/" in ua) if engine=="WebView2" else
                ("AppleWebKit/" in ua and "Chrome/" not in ua),"wrong-webview-renderer")
        emit("NATIVE_RESUME_READY",renderer=engine,appTree=a.app_tree)
        require(view(port,session,"resume").get("clicked")==1,"resume-click-not-once")
        cli_row=until("native-startup-witness-missing",lambda:cli_receipt(root,proof,cli,app),45)
        anchors=linux_resume_anchors(cli_row,cli,app,driver_pid) if sys.platform=="linux" else None
        if anchors is not None:
            emit("OMP_541_NATIVE_PROCESS_ANCHORS",appPid=anchors[0][0],cliPid=anchors[1][0],
                 appStartTicks=anchors[0][1],cliStartTicks=anchors[1][1],
                 exactImages=True,ownedParentChain=True,cliControllingPty=True,webKitMapped=True)
        act=until("native-activation-append-missing",lambda:read_suffix(proof),12)
        require(cli_row["leaf"] in (proof["originalLeaf"],act["activationId"]),"witness-unexpected-branch-leaf")
        def verdict():
            row=view(port,session,"observe")
            require(row.get("clickCount")==1,"multiple-resume-clicks")
            return row if judge_display(row.get("snapshot"),row.get("states",[]),a.expect) else None
        stable=until("native-saved-view-or-baseline-not-reproduced",verdict,15)
        time.sleep(0.35)
        confirm=verdict()
        settled_cli=cli_receipt(root,proof,cli,app)
        require(confirm is not None and confirm["snapshot"]==stable["snapshot"] and settled_cli==cli_row and
                read_suffix(proof)==act,"startup-state-did-not-stabilize")
        if anchors is not None:
            require(linux_resume_anchors(settled_cli,cli,app,driver_pid)==anchors,
                    "native-resume-anchors-changed-after-display")
        return dict(renderer=engine,appTree=a.app_tree,appSha256=a.desktop_sha,cli=CLI_VERSION,
                    model=NEW,effort="high",sessionFileMatched=True,tty=True,activation=True,
                    explicitLaunchOverride=False,liveSelectorRecords=0,
                    ui="saved-not-live" if a.expect=="candidate" else "baseline-stale-old-max",
                    sidebarSaved=confirm["snapshot"]["sidebarText"]==NEW.split("/",1)[1]+" (saved)",
                    modelChoiceEnabled=confirm["snapshot"]["modelDisabled"] is False,
                    providerPinDisabled=confirm["snapshot"]["pinDisabled"] is True,
                    effortControlDisabled=confirm["snapshot"]["effortDisabled"] is True,
                    realProvider=False,syntheticHistoryBytes=proof["historyLen"])

def allowed_host():
    env=os.environ
    require(sys.platform in CLI_ASSETS and env.get("GITHUB_ACTIONS")=="true" and
            env.get("RUNNER_ENVIRONMENT")=="github-hosted" and env.get("RUNNER_ARCH")=="X64" and
            env.get("GITHUB_REPOSITORY")=="Omnividente/omp-desktop" and
            env.get("GITHUB_REF")=="refs/heads/dot/proof-541-model-resume" and
            env.get("GITHUB_EVENT_NAME")=="push" and env.get("GITHUB_RUN_ATTEMPT")=="1","hosted-proof-ref-required")
    if sys.platform=="linux":
        require(os.geteuid()!=0 and {name for _,name in socket.if_nameindex()}=={"lo"} and
                env.get("OMP_541_OFFLINE")=="1","isolated-loopback-only-required")
    p=pathlib.Path(env["RUNNER_TEMP"]).resolve(strict=True)
    require(p.is_dir(),"runner-temp-missing")
    return p

def args():
    p=argparse.ArgumentParser()
    p.add_argument("--cli",type=pathlib.Path,required=True)
    p.add_argument("--catalog-rpc-only",action="store_true")
    p.add_argument("--desktop",type=pathlib.Path)
    p.add_argument("--desktop-sha")
    p.add_argument("--app-tree")
    p.add_argument("--driver",type=pathlib.Path)
    p.add_argument("--native-driver",type=pathlib.Path)
    p.add_argument("--mini-browser",type=pathlib.Path)
    p.add_argument("--expect",choices=("candidate","baseline"),default="candidate")
    return p.parse_args()

def main():
    a=args()
    stage="host"
    try:
        temp=allowed_host()
        stage="cli-asset"
        require(a.cli.is_absolute() and not a.cli.is_symlink(),"cli-path-unowned")
        cli=a.cli.resolve(strict=True)
        digest=validate_cli(cli)
        stage="fixture"
        root=temp/("omp-restore-"+uuid.uuid4().hex)
        root.mkdir()
        with Trap() as provider, Trap() as proxy:
            proof=generate(root,provider.port,witness=not a.catalog_rpc_only)
            env=clean_env(root,proof,cli,proxy)
            stage="cli-version"
            check_version(cli,proof,env)
            stage="cli-catalog"
            get_catalog(cli,proof,env)
            if a.catalog_rpc_only:
                stage="cli-rpc"
                act=rpc_state(cli,proof,env)
                require(provider.connections==0,"unexpected-provider-connection")
                emit("EXACT_CLI_RPC_ONLY",cli=CLI_VERSION,cliSha256=digest,model=NEW,effort="high",
                     activation=act["activation"],providerConnections=0,egressProxyConnections=proxy.connections,
                     desktop=False,pty=False)
                if a.mini_browser is not None:
                    stage="exact-ubuntu-browser-smoke"
                    require(a.native_driver is not None,"native-driver-missing")
                    mini_browser_ready(a,root,proof,env)
            else:
                stage="desktop-native"
                require(all(x is not None for x in (a.desktop,a.desktop_sha,a.app_tree,a.native_driver)),
                        "native-inputs-missing")
                receipt=native_desktop(a,root,proof,env,cli)
                require(provider.connections==0,"unexpected-provider-connection")
                emit("NATIVE_RESTORE_SAVED_VIEW" if a.expect=="candidate" else "NATIVE_BASELINE_STALE_DISPLAY",
                     **receipt, cliSha256=digest,providerConnections=0,egressProxyConnections=proxy.connections)
        return 0
    except Exception as exc:
        # Never publish a tool's stderr, browser log, absolute paths or unexpected payloads.
        code=str(exc)
        safe_code=code if re.fullmatch(r"[a-z0-9-]{1,68}",code) else type(exc).__name__
        emit("MODEL_RESTORE_INCOMPLETE",stage=stage,code=safe_code,desktopPass=False)
        return 1

if __name__=="__main__":
    raise SystemExit(main())
