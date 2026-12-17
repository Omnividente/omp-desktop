#!/usr/bin/env python3
"""Read only real Desktop UI and CLI startup in an owned offline Linux runner."""
import argparse
import errno
import hashlib
import importlib.util
import json
import os
import pathlib
import re
import shutil
import socket
import stat
import subprocess as sp
import sys
import tempfile
import time
import urllib.request
from contextlib import contextmanager

HERE = pathlib.Path(__file__).resolve().parent
ENC = "utf-8"
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
PRODUCT_TREE = "2e92de0000b3d7dc72e8272146216b796ba96247"
VERSION = "19.7.1"
BRANCH = "refs/heads/dot/proof-544-linux-desktop"
SHARED_HASH = "9671e947e319e3542d9f4d5889599ca372df3211a6169f4c73c81fa002853c8a"
PROJECTION_SHA = "80c059e598805a5249e76c0ddfee1d6dc7752218caddb0cbf114c9460f81928b"
DOWNLOADS = {
    "SHA256SUMS.txt": ("checksums", f"https://github.com/can1357/oh-my-pi/releases/download/v{VERSION}/SHA256SUMS.txt"),
    "SHA256SUMS.txt.p7s": ("cms", f"https://github.com/can1357/oh-my-pi/releases/download/v{VERSION}/SHA256SUMS.txt.p7s"),
    "omp-linux-x64": ("binary", f"https://github.com/can1357/oh-my-pi/releases/download/v{VERSION}/omp-linux-x64"),
}
TRANSIENT_HTTP = {408, 429, 500, 502, 503, 504}
# Match curl's documented HTTP transient statuses and timeout only.
TRANSIENT_TRANSPORT = {28}
SHARE = None


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def get_shared(path):
    require(path.is_file() and actual_file_hash(path) == SHARED_HASH, "wrong-shared-proof-helper")
    spec = importlib.util.spec_from_file_location("omp544_fixture", path)
    require(spec and spec.loader, "shared-proof-helper-not-importable")
    shared = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = shared
    spec.loader.exec_module(shared)
    return shared


def owned_runner(*, offline):
    e = os.environ
    require(sys.platform == "linux" and os.geteuid() != 0 and
            e.get("RUNNER_ENVIRONMENT") == "github-hosted" and e.get("RUNNER_OS") == "Linux" and
            e.get("RUNNER_ARCH") == "X64" and e.get("GITHUB_ACTIONS") == "true" and
            e.get("GITHUB_REPOSITORY") == "Omnividente/omp-desktop" and e.get("GITHUB_REF") == BRANCH and
            e.get("GITHUB_EVENT_NAME") == "push" and e.get("GITHUB_RUN_ATTEMPT") == "1",
            "not-admitted-linux-runner")
    if offline:
        require(e.get("OMP_544_OFFLINE") == "1" and {n for _, n in socket.if_nameindex()} == {"lo"},
                "linux-netns-not-isolated")
    return pathlib.Path(e["RUNNER_TEMP"]).resolve(strict=True)


def transient_download(code, http):
    return code == 22 and http in TRANSIENT_HTTP or code in TRANSIENT_TRANSPORT


def bounded_download(deadline, url, target, maximum):
    expected = DOWNLOADS.get(target.name)
    require(expected and url == expected[1] and not target.exists(), "unexpected-official-download-input")
    stage = expected[0]
    for attempt in (1, 2):
        seconds = min(95 if stage == "binary" else 20, int(deadline - time.monotonic()) - 2)
        require(seconds > 0, "official-download-budget-exhausted")
        # Curl's stdout contains only the final HTTP status, never a URL,
        # response header or body. Stderr is deliberately not replayed.
        try:
            answer = sp.run(["/usr/bin/curl", "--disable", "--proto", "=https", "--proto-redir", "=https",
                             "--tlsv1.2", "--location", "--max-redirs", "4", "--fail", "--silent",
                             "--connect-timeout", "10", "--max-time", str(seconds), "--max-filesize", str(maximum),
                             "--write-out", "%{http_code}", "--output", str(target), url], stdin=sp.DEVNULL,
                            capture_output=True, timeout=seconds+1)
            code = answer.returncode
            http = int(answer.stdout) if re.fullmatch(rb"[0-9]{3}", answer.stdout) else None
        except sp.TimeoutExpired:
            code, http = 28, None
        emit("CLI_DOWNLOAD_STAGE", version=VERSION, stage=stage, attempt=attempt, httpStatus=http, curlExit=code)
        if code == 0:
            require(http == 200 and target.is_file() and not target.is_symlink(),
                    "official-download-not-complete-http-200")
            return
        require(attempt == 1 and transient_download(code, http) and time.monotonic()+3 < deadline,
                "official-download-" + stage + "-rejected")
        target.unlink(missing_ok=True)
        time.sleep(1)
    raise ValueError("official-download-attempts-exhausted")


def release_projection():
    path = HERE/"release-v19.7.1-linux.json"
    SHARE.verify_file(path, PROJECTION_SHA, max_bytes=2048)
    data = json.loads(path.read_bytes())
    require(set(data) == {"id", "tag_name", "html_url", "draft", "prerelease", "published_at", "assets"},
            "unexpected-release-projection-fields")
    rows = data["assets"]
    require(isinstance(rows, list) and len(rows) == len(DOWNLOADS) and
            all(isinstance(row, dict) and set(row) == {"name", "id", "size", "digest", "browser_download_url", "state"}
                for row in rows), "unexpected-asset-projection-fields")
    SHARE.trusted_release_metadata(data, VERSION, "linux")
    require({row["name"] for row in rows} == set(DOWNLOADS) and
            len({row["id"] for row in rows}) == len(rows) and all(row["id"] > 0 for row in rows),
            "projected-asset-identities")
    return data, {row["name"]: row for row in rows}


def acquire(args):
    host = owned_runner(offline=False)
    out = args.asset_root.resolve(strict=True)
    require(out.parent == host and out.name == "omp544d-bin" and not args.asset_root.is_symlink() and
            out.is_dir() and not any(out.iterdir()), "official-download-root-not-owned-or-fresh")
    require(not any(k in os.environ for k in ("GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN",
                                              "GITHUB_ENTERPRISE_TOKEN")), "download-inherited-token")
    # Fixed public release metadata was read separately before this workflow.
    # No release API request, authorization or credential transfer occurs here.
    release, rows = release_projection()
    pin, asset = SHARE.version_asset(VERSION, "linux")
    cert = SHARE.HERE/"stencil-signer.pem"
    SHARE.verify_file(cert, SHARE.SIGNER_FILE_HASH, max_bytes=4096)
    emit("UPSTREAM_PUBLIC_RELEASE_PROJECTION_VERIFIED", version=VERSION, releaseId=release["id"],
         publishedAt=release["published_at"], source="official-github-release-preflight",
         projectionSha256=PROJECTION_SHA, assetIds={name: row["id"] for name,row in rows.items()})
    deadline = time.monotonic()+145
    def obtain(name, expected_hash):
        row = rows[name]
        target = out/name
        bounded_download(deadline, row["browser_download_url"], target, row["size"])
        SHARE.verify_file(target, expected_hash, max_bytes=row["size"], exact_bytes=row["size"])
        return target
    manifest = obtain("SHA256SUMS.txt", pin["checksums"])
    cms = obtain("SHA256SUMS.txt.p7s", pin["cms"])
    SHARE.verify_cms(manifest, cms, cert, "/usr/bin/openssl")
    SHARE.check_manifest(manifest.read_bytes(), asset["name"], asset["sha256"])
    emit("UPSTREAM_CMS_MANIFEST_VERIFIED", version=VERSION, releaseId=release["id"],
         sourceCommit=pin["sourceCommit"], manifestSha256=pin["checksums"],
         signerDerSha256=SHARE.SIGNER_DER_HASH)
    binary = obtain(asset["name"], asset["sha256"])
    binary.chmod(0o700)
    emit("OFFICIAL_CLI_ASSET_VERIFIED", version=VERSION, releaseId=release["id"], tag=release["tag_name"],
         assetId=rows[asset["name"]]["id"], asset=asset["name"], bytes=rows[asset["name"]]["size"],
         sha256=asset["sha256"])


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


def actual_file_hash(p):
    with p.open("rb") as f: return hashlib.file_digest(f,"sha256").hexdigest()


def same_path(a,b,*,strict=False):
    if not all(isinstance(value,(str,os.PathLike)) for value in (a,b)): return False
    try: return os.path.samefile(a,b)
    except OSError:
        if strict: raise
        return False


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

def view(port, session, phase, f):
    selected = f.sibling if f.continuation else f.original
    data = dict(title=SHARE.TITLE, selectedFile=str(selected), common=SHARE.COMMON,
                continuation=SHARE.CONTINUED, fork=SHARE.FORKED, mustReadB=f.continuation)
    result = webdriver(port, "POST", f"/session/{session}/execute/sync",
                       {"script": (HERE/"dom-witness.js").read_text(encoding=ENC), "args": [phase, data]})
    require(isinstance(result, dict) and not result.get("error"), "native-dom-" + phase)
    return result


def seed_app(f, cli):
    config = f.root/"xdg"/"com.ompdesk.desktop"
    config.mkdir(mode=0o700)
    SHARE.new_json(config/"settings.json",
                   {"ompExecutable":str(cli), "sessionRoot":str(f.sessions), "lastWorkspace":str(f.workspace),
                    "recentWorkspaces":[str(f.workspace)], "language":"en", "railMode":"expanded",
                    "desktopTheme":"dark", "providerEnv":{}})
    ext = f.agent/"extensions"
    ext.mkdir(mode=0o700)
    shutil.copyfile(HERE/"startup-witness.mjs", ext/"observe-startup.js")


def app_env(f, cli, proxy):
    env = SHARE.clean_env(f, proxy.url)
    # Display variables point only to this owned Xvfb under the isolated network.
    env.update({k: os.environ[k] for k in ("DISPLAY","XAUTHORITY") if k in os.environ})
    env.update(TERM="xterm-256color", LANG="C.UTF-8", OMP_544_DESKTOP_WITNESS="1",
               OMP_544_DESKTOP_ROOT=str(f.root), OMP_544_DESKTOP_REQUESTED=str(f.original),
               OMP_544_DESKTOP_SELECTED=str(f.sibling if f.continuation else f.original),
               OMP_544_DESKTOP_CLI=str(cli))
    # Do not fake the TERM_SESSION_ID: the CLI must inherit the actual ID from Desktop.
    del env["TERM_SESSION_ID"]
    return env


def own_cli(f):
    matches = list(f.root.glob("cli-start-*.private.json"))
    require(len(matches) <= 1, "more-than-one-cli-witness")
    if not matches:
        return None
    try:
        row = json.loads(matches[0].read_bytes())
    except json.JSONDecodeError:
        return None
    require(row.get("sessionId") == (SHARE.B_ID if f.continuation else SHARE.A_ID) and
            row.get("model") == (SHARE.NEW if f.continuation else SHARE.OLD) and
            row.get("effort") == ("high" if f.continuation else "max") and row.get("runtime") == "tui",
            "wrong-native-cli-session-or-selection")
    require(all(row.get(k) is True for k in ("requestedA","selectedExpected","exactImage","noOverrides","tty","idle")),
            "native-cli-argv-selection-or-pty-not-proven")
    pid = row.get("pid")
    owner = re.fullmatch(r"terminal-([1-9][0-9]*)-([1-9][0-9]*)", str(row.get("terminal")))
    require(type(pid) is int and pid > 0 and matches[0].name == f"cli-start-{pid}.private.json" and owner and
            type(row.get("appPid")) is int and owner[1] == str(row["appPid"]), "native-cli-owner-unavailable")
    return row


def verify_live_cli(anchor, cli, app, driver_pid, f):
    now = own_cli(f)
    require(now is not None and linux_resume_anchors(now, cli, app, driver_pid) == anchor,
            "original-pty-no-longer-owned")
    app_pid = anchor[0][0]
    children = set()
    for task in pathlib.Path(f"/proc/{app_pid}/task").iterdir():
        try:
            children.update((task/"children").read_text().split())
        except FileNotFoundError:
            pass
    cli_children = {int(p) for p in children if same_path(pathlib.Path(f"/proc/{p}/exe"), cli)}
    require(cli_children == {now["pid"]}, "expected-exactly-one-owned-live-cli")


def anchored_pts(cli_anchor):
    pid, start, tty_nr = cli_anchor
    require(type(pid) is int and pid > 0 and type(start) is int and start > 0 and tty_nr != 0,
            "native-pty-anchor-invalid")
    proc = pathlib.Path(f"/proc/{pid}")
    before = linux_process_stat(proc, pid)
    require(before[0] not in ("Z", "X", "x") and before[2:] == (tty_nr, start),
            "native-pty-anchor-changed")
    fd = proc/"fd"/"0"
    target = os.readlink(fd)
    match = re.fullmatch(r"/dev/pts/(0|[1-9][0-9]*)", target)
    require(match is not None, "native-cli-stdin-not-pts")
    opened, named = fd.stat(), pathlib.Path(target).stat()
    device = tty_nr & 0xFFFFFFFF  # /proc stat tty_nr is a signed procfs int.
    require(stat.S_ISCHR(opened.st_mode) and stat.S_ISCHR(named.st_mode) and
            os.path.samestat(opened, named) and opened.st_rdev == named.st_rdev and
            (os.major(opened.st_rdev), os.minor(opened.st_rdev)) == (os.major(device), os.minor(device)),
            "native-cli-stdin-pts-device-mismatch")
    after = linux_process_stat(proc, pid)
    require(after[0] not in ("Z", "X", "x") and after[1:] == before[1:] and os.readlink(fd) == target,
            "native-pty-changed-during-read")
    return int(match[1])


def verify_breadcrumb(f, pts):
    # This PTY's actual stdin device wins over TERM_SESSION_ID on Linux.
    # No glob over neighboring terminals and no emulator fallback.
    require(type(pts) is int and pts >= 0, "native-pts-number-invalid")
    path = f.agent/"terminal-sessions"/f"pts-{pts}"
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None
    with os.fdopen(fd, "rb") as source:
        entry = os.fstat(source.fileno())
        require(stat.S_ISREG(entry.st_mode) and 0 < entry.st_size <= 4096,
                "native-pts-breadcrumb-not-small-regular-file")
        data = source.read(4097)
    require(len(data) <= 4096 and data.endswith(b"\n"), "native-pts-breadcrumb-not-bounded")
    lines = data.decode(ENC).splitlines()
    expected = f.sibling if f.continuation else f.original
    require(len(lines) >= 2 and same_path(lines[0], f.workspace) and same_path(lines[1], expected) and
            "fresh" not in lines[2:], "wrong-native-terminal-breadcrumb")
    return True


def stable_read(port, session, f):
    row = view(port, session, "transcript", f)
    if row.get("ready") is not True:
        return None
    require(all(row.get(k) is True for k in ("sameFile","commonMarker","selectedMarker","excludesFork")) and
            row.get("continuationMarker") is f.continuation, "toolbar-read-wrong-file-or-messages")
    return row


DENIED_FINGERPRINT = "other-connect-denied-sha256:"
DNS_LABEL = re.compile(rb"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
CONNECT_AUTHORITY = re.compile(rb"CONNECT ([A-Za-z0-9.-]{1,253}):([1-9][0-9]{0,4}) HTTP/1\.[01]\r\n")
NATIVE_DENY_PHASES = {"desktop-startup", "actual-resume"}


def connect_fingerprint(first_line):
    match = CONNECT_AUTHORITY.fullmatch(first_line)
    if not match:
        return None
    host = match[1].lower()
    parts = host.split(b".")
    if len(parts) < 2 or not all(DNS_LABEL.fullmatch(label) for label in parts) or int(match[2]) > 65535:
        return None
    return hashlib.sha256(host+b":"+match[2]).hexdigest()


def instrumented_proxy_parser(classify):
    # Reuse the exact existing bounded reader/closed-socket policy. This
    # adapter taps only its first-line reads, never accepts a new protocol.
    class Tap:
        def __init__(self, source):
            self.source = source
            self.first_line = bytearray()

        def settimeout(self, seconds):
            self.source.settimeout(seconds)

        def recv(self, size):
            data = self.source.recv(size)
            if len(self.first_line)+len(data) <= SHARE.PROXY_LINE_LIMIT:
                self.first_line.extend(data)
            return data

    def observe(source):
        tapped = Tap(source)
        kind = classify(tapped)
        if kind != "other-connect-denied":
            return kind
        fingerprint = connect_fingerprint(tapped.first_line)
        return DENIED_FINGERPRINT+fingerprint if fingerprint else kind

    return observe


def canonical_diagnostic_denials(observation):
    # These are still policy failures. They only permit the next independently
    # isolated fixture to run so the diagnostic does not discard its evidence.
    if not observation["observersDrained"] or observation["syntheticProviderDenied"] != 0:
        return False
    count = 0
    for row in observation["denials"]:
        kind = row["outcome"]
        if row["phase"] not in NATIVE_DENY_PHASES:
            return False
        if kind == "catalog-connect-denied":
            continue
        if not re.fullmatch(re.escape(DENIED_FINGERPRINT)+r"[0-9a-f]{64}", kind):
            return False
        count += row["count"]
    return count > 0 and count == observation["unexpectedProxyDenied"]


def native_deny_observation(provider, proxy):
    observation = SHARE.network_observation(provider, proxy)
    # Desktop's own startup may enumerate the local catalog before opening
    # the PTY. Keep the same strict destination and no forwarding in both
    # bounded native phases; no other category is acceptable.
    rows = proxy.snapshot()
    observation["publicCatalogConnectDenied"] = sum(
        n for (phase, kind), n in rows.items() if phase in NATIVE_DENY_PHASES and kind == "catalog-connect-denied")
    observation["unexpectedProxyDenied"] = sum(
        n for (phase, kind), n in rows.items() if phase not in NATIVE_DENY_PHASES or kind != "catalog-connect-denied")
    return observation


def desktop_case(a, case, cli, app, continuation):
    provider, proxy = SHARE.Trap(), SHARE.Trap(proxy=True)
    label = "continuation" if continuation else "parent-only-fork"
    phase = "profile"
    try:
        with provider, proxy:
            f = SHARE.fixture(case, provider.port, continuation=continuation)
            require(len(os.fsencode(str(f.daemon/"daemon.sock"))) <= 99, "daemon-unix-path-too-long")
            seed_app(f, cli)
            env = app_env(f, cli, proxy)
            phase = "ready"
            provider.mark_phase("desktop-startup")
            proxy.mark_phase("desktop-startup")
            with local_webdriver(a, f.root, {"workspace":f.workspace}, env, app) as (port, session, driver):
                def ready():
                    row = view(port, session, "ready", f)
                    return row if row.get("ready") else None
                document = until("owned-desktop-not-ready", ready, 24)
                require(document.get("realWebKit") is True, "non-webkit-native-document")
                phase = "resume"
                provider.mark_phase("actual-resume")
                proxy.mark_phase("actual-resume")
                require(view(port, session, "resume", f).get("resumeClicks") == 1, "resume-not-once")
                row = until("native-cli-start-witness-missing", lambda: own_cli(f), 40)
                anchor = linux_resume_anchors(row, cli, app, driver)
                pts = anchored_pts(anchor[1])
                until("native-breadcrumb-missing", lambda: verify_breadcrumb(f, pts), 12)
                until("terminal-ui-not-bound", lambda: view(port, session, "terminal", f).get("ready") or None, 18)
                phase = "toolbar-read"
                require(view(port, session, "read", f).get("readClicks") == 1, "toolbar-read-not-once")
                transcript = until("toolbar-transcript-not-loaded", lambda: stable_read(port, session, f), 16)
                verify_live_cli(anchor, cli, app, driver, f)
                phase = "refocus"
                until("transcript-not-closed", lambda: view(port, session, "close-transcript", f).get("closed") or None, 6)
                until("overview-not-shown", lambda: view(port, session, "overview", f).get("shown") or None, 6)
                until("open-session-row-not-discovered",
                      lambda: view(port, session, "open-row", f).get("ready") or None, 12)
                require(view(port, session, "refocus", f).get("resumeClicks") == 2, "repeat-resume-not-once")
                terminal = until("original-tab-not-refocused",
                                 lambda: view(port, session, "terminal", f).get("ready") or None, 12)
                time.sleep(0.35)
                verify_live_cli(anchor, cli, app, driver, f)
                require(anchored_pts(anchor[1]) == pts and verify_breadcrumb(f, pts),
                        "original-pty-breadcrumb-changed-after-refocus")
                ui = view(port, session, "selection", f)
                require(ui.get("unexpectedOldLive") is False, "old-model-or-effort-labelled-live-after-handoff")
                count = SHARE.assert_final_journals(f)
                require(count >= 1, "native-session-activation-missing")
        # Independent functional receipt only after WebDriver teardown
        # and a journal recheck. This is not a network pass.
        SHARE.assert_final_journals(f)
        emit("NATIVE_DESKTOP_FUNCTIONAL_ASSERTIONS_COMPLETE", case=label, renderer="WebKitGTK", appTree=a.app_tree,
             cliVersion=VERSION, model=row["model"], effort=row["effort"], selected="B" if continuation else "A",
             readSelectedFile=transcript["sameFile"], selectedMarker=transcript["selectedMarker"],
             continuationMarker=transcript["continuationMarker"], sameOwnedPtyAfterRefocus=True,
             actualTty=True, exactImages=True, originalBeforeSha=SHARE.digest(f.original_bytes),
             originalAfterSha=SHARE.file_digest(f.original), originalUnchanged=f.original.read_bytes() == f.original_bytes,
             unopenedUnchanged=True, noInsertedMessages=True, selectedUiState=ui["selection"], forcedAckOrdering=False,
             postDriverTeardownJournalsVerified=True, nativeAcceptance=False)
    finally:
        observation = native_deny_observation(provider, proxy)
        emit("NATIVE_DESKTOP_DENY_SINK_OBSERVATION", case=label, throughPhase=phase, **observation)
    try:
        SHARE.verify_network_observation(observation)
    except SHARE.Rejected as err:
        if str(err) != "unexpected-proxy-contact" or not canonical_diagnostic_denials(observation):
            raise
        emit("NATIVE_DESKTOP_CASE_NETWORK_REJECTED", case=label, reason="unexpected-proxy-contact",
             diagnosticCanContinue=True, nativeAcceptance=False)
        return False
    emit("NATIVE_DESKTOP_CASE_NETWORK_OBSERVED_CLEAN", case=label, nativeAcceptance=False)
    return True


def native(a):
    host = owned_runner(offline=True)
    root = a.root.resolve(strict=True)
    cli = a.cli.resolve(strict=True)
    app = a.desktop.resolve(strict=True)
    require(not a.root.is_symlink() and root.parent == host and root.name == "omp544d-native" and not any(root.iterdir()),
            "native-test-root-not-fresh-and-owned")
    require(not a.cli.is_symlink() and cli.parent.parent == host and cli.parent.name == "omp544d-bin" and
            cli.name == "omp-linux-x64",
            "native-cli-file-not-owned")
    require(not a.desktop.is_symlink() and app.is_relative_to(host) and app.name == "omp-desktop" and
            a.app_tree == PRODUCT_TREE and
            re.fullmatch(r"[a-f0-9]{64}", a.desktop_sha) and actual_file_hash(app) == a.desktop_sha,
            "wrong-native-desktop-image")
    _, release = SHARE.version_asset(VERSION, "linux")
    _, assets = release_projection()
    size = assets[release["name"]]["size"]
    SHARE.verify_file(cli, release["sha256"], max_bytes=SHARE.MAX_BIN_BYTES, exact_bytes=size)
    original_parser = SHARE.proxy_denial_kind
    SHARE.proxy_denial_kind = instrumented_proxy_parser(original_parser)
    outcomes = []
    try:
        for name in ("c", "f"):
            case = root/name
            case.mkdir(mode=0o700)
            outcomes.append(desktop_case(a, case, cli, app, continuation=name == "c"))
    finally:
        SHARE.proxy_denial_kind = original_parser
    require(actual_file_hash(app) == a.desktop_sha and actual_file_hash(cli) == release["sha256"],
            "native-executable-changed")
    emit("NATIVE_DESKTOP_DIAGNOSTIC_COMPLETE", testedCases=len(outcomes),
         networkGuardCleanInBoth=all(outcomes), nativeAcceptance=False)
    SHARE.require(all(outcomes), "unexpected-proxy-contact")


def mini(a):
    host = owned_runner(offline=True)
    app = pathlib.Path("/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser").resolve(strict=True)
    require(app == pathlib.Path("/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser"),
            "wrong-signed-minibrowser-location")
    with tempfile.TemporaryDirectory(prefix="omp544d-mini-",dir=host) as work:
        root = pathlib.Path(work)
        env = {k: os.environ[k] for k in ("PATH","DISPLAY","XAUTHORITY","LANG") if k in os.environ}
        env.update(HOME=str(root), XDG_CONFIG_HOME=str(root), XDG_DATA_HOME=str(root), XDG_CACHE_HOME=str(root))
        with local_webdriver(a, root, {"workspace":root}, env, app, mini=True) as (port, session, _):
            result = webdriver(port,"POST",f"/session/{session}/execute/sync",
                               {"script":"return [6*7,navigator.userAgent]","args":[]})
            require(isinstance(result,list) and len(result)==2 and result[0]==42 and
                    "AppleWebKit/" in result[1] and "Chrome/" not in result[1], "minibrowser-native-unavailable")
    emit("OMP_544_MINIBROWSER_NATIVE_READY", renderer="WebKitGTK", product=False)


def main():
    global SHARE
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--shared",type=pathlib.Path,required=True)
    cmd = parser.add_subparsers(dest="action",required=True)
    dl = cmd.add_parser("download")
    dl.add_argument("--asset-root",type=pathlib.Path,required=True)
    mb = cmd.add_parser("mini")
    mb.add_argument("--native-driver",type=pathlib.Path,required=True)
    run = cmd.add_parser("native")
    for option in ("root","cli","desktop","native-driver"):
        run.add_argument("--"+option,type=pathlib.Path,required=True)
    run.add_argument("--desktop-sha",required=True)
    run.add_argument("--app-tree",required=True)
    a = parser.parse_args()
    SHARE = get_shared(a.shared.resolve(strict=True))
    {"download":acquire,"mini":mini,"native":native}[a.action](a)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        # Only the finite reason forms (not paths, argv, DOM text or profile)
        # and public output stages may leave the witness.
        msg = str(e)
        safe = type(e).__name__ in ("ValueError","Rejected") and re.fullmatch(r"[a-z0-9-]{1,90}", msg)
        emit("NATIVE_DESKTOP_WITNESS_REJECTED", kind=type(e).__name__, reason=msg if safe else "bounded-or-unexpected-error")
        sys.exit(1)
