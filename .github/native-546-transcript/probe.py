#!/usr/bin/env python3
"""One native saved-reader route, strictly limited to a disposable hosted job."""
import argparse
from contextlib import contextmanager
import os
from pathlib import Path
import re
import socket
import subprocess as sp
import sys
import uuid

from native_common import (
    HEAD, TREE, UI, RejectingProxy, accept_transcript, actual_file_hash, clean_env,
    directory_identity, emit, fixture, no_cli, process, require, retained_file, seed,
    verify_seed, w3c, wait_for,
)
REF = "refs/heads/dot/proof-546-transcript"
MINI = Path("/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser")

def hosted():
    win = sys.platform == "win32"
    e = os.environ
    require(sys.platform in ("win32","linux") and sys.version_info >= (3,11)
            and tuple(e.get(k) for k in ("GITHUB_ACTIONS","RUNNER_ENVIRONMENT","RUNNER_ARCH",
                 "RUNNER_OS","GITHUB_REPOSITORY","GITHUB_REF","GITHUB_EVENT_NAME","GITHUB_RUN_ATTEMPT")) ==
                ("true","github-hosted","X64","Windows" if win else "Linux",
                 "Omnividente/omp-desktop",REF,"push","1"),"hosted-proof-only")
    if not win:
        require(os.geteuid() != 0 and {name for _,name in socket.if_nameindex()} == {"lo"}
                and e.get("OMP_546_OFFLINE") == "1"
                and not (set(Path("/proc/net/route").read_text().splitlines()[1:])),
                "isolated-linux-namespace-required")
    p = Path(e["RUNNER_TEMP"]).resolve(strict=True)
    directory_identity(p)
    return p, win

@contextmanager
def linux_session(exe, root, env, mini=False):
    from linux_identity import linux_owned_listener, linux_process_anchor, linux_process_stat
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        port = sock.getsockname()[1]
    command = ["/usr/bin/WebKitWebDriver","--host=127.0.0.1",f"--port={port}"]
    with (root/"driver.private.log").open("xb") as log, process(
        command,cwd=root,env=env,stdin=sp.DEVNULL,stdout=log,stderr=sp.STDOUT) as driver:
        def ready():
            state, _, _, _ = linux_process_stat(Path(f"/proc/{driver.pid}"),driver.pid)
            require(state not in ("Z","X","x"),"webkitgtk-driver-exited")
            if not linux_owned_listener(driver.pid,port):
                return False
            try:
                row = w3c(port,"GET","/status",timeout=1)
                return isinstance(row,dict) and row.get("ready") is True
            except OSError:
                return False
        wait_for("webkitgtk-driver-not-ready",ready,12)
        response = w3c(port,"POST","/session",{"capabilities":{"alwaysMatch":{
            "webkitgtk:browserOptions":{"binary":str(exe),"args":["--automation","about:blank"] if mini else []}
        }}},timeout=25)
        require(isinstance(response,dict),"invalid-webkitgtk-session-response")
        sid = response.get("sessionId")
        require(isinstance(sid,str) and re.fullmatch(r"[a-zA-Z0-9-]{1,128}",sid),"invalid-webkitgtk-session")
        try:
            if mini:
                v = w3c(port,"POST",f"/session/{sid}/execute/sync",
                        {"script":"return [6*7,navigator.userAgent]","args":[]})
                require(isinstance(v,list) and len(v)==2 and v[0]==42 and valid_ua(v[1],False),
                        "minibrowser-native-automation-unavailable")
                yield None, None
            else:
                caps = response.get("capabilities",{})
                require(caps.get("browserName") == "wry" and caps.get("browserVersion") == "0.58.2",
                        "product-not-owned-wry")
                children = Path(f"/proc/{driver.pid}/task/{driver.pid}/children")
                def product():
                    matches = []
                    for pid in map(int,children.read_text().split()):
                        try:
                            if os.path.samefile(f"/proc/{pid}/exe",exe):
                                matches.append(pid)
                        except FileNotFoundError:
                            pass
                    require(len(matches)<=1,"ambiguous-webkitgtk-process-owner")
                    return linux_process_anchor(matches[0],exe,driver.pid,"app") if matches else None
                ident = wait_for("exact-webkitgtk-desktop-process-not-found",product,8)
                def recheck():
                    require(product()==ident,"owned-webkitgtk-identity-changed")
                yield UI(port,sid), recheck
        finally:
            try: w3c(port,"DELETE",f"/session/{sid}")
            except (OSError,ValueError): pass

class XClipboard:
    encoding = "utf-8"
    def __init__(self, root, env):
        self.root, self.env = root, env
        self.owner = None

    def __enter__(self): return self

    def __exit__(self,*_):
        self.close()

    def close(self):
        if self.owner:
            context, _ = self.owner
            self.owner = None
            context.__exit__(None,None,None)

    def seed(self,text):
        self.close()
        cm = process(["/usr/bin/xclip","-selection","clipboard","-in","-quiet","-target","UTF8_STRING"],
                     cwd=self.root,env=self.env,stdin=sp.PIPE,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
        child = cm.__enter__()
        self.owner = cm, child
        child.stdin.write(text.encode(self.encoding))
        child.stdin.close()

    def read(self):
        try:
            got = sp.run(["/usr/bin/xclip","-selection","clipboard","-out","-target","UTF8_STRING"],
                         cwd=self.root,env=self.env,stdin=sp.DEVNULL,stdout=sp.PIPE,stderr=sp.DEVNULL,
                         timeout=1,check=False)
        except sp.TimeoutExpired:
            return None
        require(len(got.stdout)<=16384,"x11-clipboard-read-too-large")
        return got.stdout if got.returncode == 0 else None

def valid_ua(ua, win):
    return isinstance(ua,str) and "AppleWebKit/" in ua and ("Chrome/" in ua) == win

def windows_profile(temp,root,env,driver,native,host_digest):
    from windows_native import EDGE, webview_session
    host = (temp/"omp541-wv2-smoke"/"OwnedWebView.exe").resolve(strict=True)
    require(host.is_relative_to(temp) and host.is_file() and actual_file_hash(host)==host_digest,
            "knownfolder-witness-binary-mismatch")
    def sample(mode, digest=None):
        udf = root/("webview2-"+mode)
        udf.mkdir(mode=0o700)
        same_env = {**env,"OMP_541_DRIVER_SMOKE":"1","OMP_541_EFFECTIVE_PROFILE_MODE":mode,
                    "OMP_541_OWNED_WEBVIEW":str(udf),"WEBVIEW2_USER_DATA_FOLDER":str(udf)}
        if digest:
            same_env["OMP_541_EFFECTIVE_SEED_SHA"] = digest
        with webview_session(native,driver,host,root,same_env,mode) as (port,sid,_,app):
            script = """const p=document.querySelector('#dot-proof'); return p ?
                 [p.textContent,p.dataset.engine,Number(p.dataset.browserPid),p.dataset.routeShape,
                  p.dataset.effectiveProfile] : null"""
            row = wait_for("owned-knownfolder-sentinel-not-visible",
                lambda:w3c(port,"POST",f"/session/{sid}/execute/sync",{"script":script,"args":[]}),8)
            require(isinstance(row,list) and len(row)==5 and row[:2]==["owned-webview-sentinel",EDGE]
                    and type(row[2]) is int and row[3]=="none","knownfolder-witness-sentinel-invalid")
            wait_for("owned-knownfolder-browser-image",lambda:native.owned_browser(app[0],row[2]),8)
            return row[4]
    require(sample("discover") == "roaming-owned-default","effective-roaming-is-not-owned")
    state = seed(root,True)
    require(sample("verify",state[2]) == "seed-readable","synthetic-seed-not-readable-in-owned-context")
    verify_seed(*state)
    emit("WIN546_EFFECTIVE_PROFILE_VERIFIED",sameDriverContext=True,exactSeedHash=True,productProof=False)
    return state

@contextmanager
def windows_session(root, env, driver, native, exe):
    from windows_native import webview_session
    with webview_session(native,driver,exe,root,env,"desktop") as (port,sid,pid,app):
        browser = wait_for("owned-product-webview2-image",lambda:native.owned_browser(app[0]),8)
        def recheck():
            require(native.anchor(app[0],pid,"app",exe)==app and native.owned_browser(app[0],browser[0])==browser,
                    "owned-webview2-identity-changed")
        ui = UI(port,sid)
        ui.owned_pids = (app[0],browser[0])
        yield ui, recheck

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--application",type=Path)
    parser.add_argument("--application-sha")
    parser.add_argument("--archive-sha")
    parser.add_argument("--small-host-sha")
    parser.add_argument("--preflight",action="store_true")
    a = parser.parse_args()
    stage = "host"
    try:
        temp, win = hosted()
        stage = "profile-fixture"
        root = temp/(("win541-" if win else "linux546-")+("seed-" if a.preflight else "product-")+uuid.uuid4().hex)
        root.mkdir(mode=0o700)
        history, digest = fixture(root)
        file_before = retained_file(history,digest)
        with RejectingProxy() as proxy:
            env = clean_env(root,proxy)
            stage = "native-runtime-preflight"
            if win:
                from windows_native import Native
                from win_clipboard import WinClipboard
                native = Native()
                driver = (temp/"omp541-reviewed-driver"/"msedgedriver.exe").resolve(strict=True)
                require(driver.is_relative_to(temp),"driver-not-owned")
                state = windows_profile(temp,root,env,driver,native,a.small_host_sha)
            else:
                require(MINI.is_file() and Path("/usr/bin/xclip").is_file(),"signed-runtime-tools-missing")
                if a.preflight:
                    with linux_session(MINI,root,env,mini=True): pass
                else:
                    state = seed(root,False)
            if a.preflight:
                emit("NATIVE_TRANSCRIPT_PREFLIGHT",renderer="WebView2" if win else "WebKitGTK",
                     productProof=False,manualInput=False)
                return 0
            stage = "app-and-fallback-admission"
            app = a.application.resolve(strict=True)
            require(app.is_relative_to(temp) and app.name == ("omp-desktop.exe" if win else "omp-desktop")
                    and not a.application.is_symlink() and app.is_file() and actual_file_hash(app)==a.application_sha
                    and re.fullmatch(r"[a-f0-9]{64}",a.archive_sha or ""),"artifact-identity-mismatch")
            no_cli(root,app,env)
            stage = "owned-product"
            session = windows_session(root,env,driver,native,app) if win else linux_session(app,root,env)
            with session as (ui,recheck):
                ready = wait_for("product-history-row-not-ready",lambda:ui.query("ready"),20)
                require(isinstance(ready,dict) and valid_ua(ready.get("ua"),win),"native-renderer-not-observed")
                recheck()
                stage = "saved-transcript-oracles"
                with (WinClipboard(ui.owned_pids) if win else XClipboard(root,env)) as clipboard:
                    accept_transcript(ui,clipboard)
                recheck()
                no_cli(root,app,env)
            stage = "final-file-continuity"
            require(retained_file(history,digest)==file_before,"synthetic-jsonl-identity-or-mtime-changed")
            require(actual_file_hash(app)==a.application_sha,"application-changed-during-run")
            require(all(directory_identity(p)==before for p,before in state[1].items()),"profile-anchors-changed")
            emit("NATIVE_SAVED_TRANSCRIPT_PASS",head=HEAD,tree=TREE,appSha256=a.application_sha,
                 sourceArchiveSha256=a.archive_sha,renderer="WebView2" if win else "WebKitGTK",
                 noCliFallback=True,cliInvoked=False,resumeClicks=0,historyUnchanged=True,
                 historyBytes=file_before[2],ownedProcesses=True,productProof=True,manualInput=False,
                 localRejectingProxy=True,localProxyConnects=proxy.connections,
                 osWideEgressProven=not win,loopbackOnlyNamespace=not win)
            return 0
    except Exception as exc:
        # Keep paths, raw driver responses, and clipboard contents out of the workflow receipts.
        code = str(exc)
        safe = type(exc) is ValueError and re.fullmatch(r"[a-z0-9-]{3,110}",code)
        emit("NATIVE_SAVED_TRANSCRIPT_NOT_ESTABLISHED",stage=stage,
             reason=code if safe else type(exc).__name__,productProof=False)
        return 2

if __name__ == "__main__":
    raise SystemExit(main())
