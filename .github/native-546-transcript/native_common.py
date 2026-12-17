"""Private hosted fixture, bounded native helpers, and saved-transcript acceptance oracle."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import signal
import socket
import stat
import subprocess as sp
import sys
import threading
import time
import urllib.request as ur

HERE = Path(__file__).resolve().parent
HEAD = "a40fb7c6cdd81894cff8f9ea1a165b554eefc658"
TREE = "ba96883080e42969fea64385c1b28b6d65def092"
TITLE = "Native saved transcript 546"
SESSION = "83cde746-ef76-4fdb-884d-f3e18d082940"
CREATED = "2026-12-17T14:00:00.000Z"
TAILS = ["TAIL after tabs", "FOLLOWING line separator", "AFTER paragraph separator"]
NEEDLES = ["left-line\u2028  right-line", "left-paragraph\u2029  right-paragraph"]
BODIES = ["  alpha\n\tsecond\n", NEEDLES[0] + "\n\nkept\n  \tindented\n", NEEDLES[1] + "\n"]
LINES = [
    "```text", "  alpha", "\tsecond", "```\t", "", TAILS[0], "",
    "  ~~~text", "  " + NEEDLES[0], "", " kept", "    \tindented", "  ~~~~ \t ", "", TAILS[1], "",
    "  ```text", "  " + NEEDLES[1], "  ``` \t", "", TAILS[2],
]
SOURCE = "\r\n".join(LINES)
RENDERED = "\n\n".join(x for p in zip(BODIES, TAILS) for x in p)
W3C_ELEMENT = "element-6066-11e4-a52e-4f735466cecf"

def require(ok, code):
    if not ok:
        raise ValueError(code)

def emit(result, **fields):
    print(json.dumps({"result": result, **fields}, separators=(",", ":")), flush=True)

def wait_for(code, fn, seconds):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        v = fn()
        if v:
            return v
        time.sleep(0.10)
    raise ValueError(code)

def actual_file_hash(p):
    with p.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()

def ordinary(info, what):
    return what(info.st_mode) and not getattr(info, "st_file_attributes", 0) & 0x400

def directory_identity(p):
    info = p.lstat()
    require(ordinary(info, stat.S_ISDIR) and p.resolve(strict=True) == p and info.st_ino > 0,
            "owned-directory-not-canonical")
    return info.st_dev, info.st_ino

def retained_file(p, expected):
    info = p.lstat()
    require(ordinary(info, stat.S_ISREG) and info.st_nlink == 1 and p.resolve(strict=True) == p
            and 0 < info.st_size <= 8192 and actual_file_hash(p) == expected, "synthetic-file-digest-changed")
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns

def jline(row):
    return (json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n").encode()

def fixture(root):
    for name in ("home", "workspace", "sessions", "agent", "xdg", "run", "tmp", "webview2"):
        (root/name).mkdir(mode=0o700)
    history = root/"sessions"/f"2026-12-17T14-00-00-000Z_{SESSION}.jsonl"
    initial = {"type":"title", "v":1, "title":TITLE, "source":"user", "updatedAt":CREATED, "pad":""}
    initial["pad"] = " " * (256 - len(jline(initial)))
    require(len(jline(initial)) == 256, "fixture-title-slot")
    data = b"".join(map(jline, [initial,
        {"type":"session", "version":3, "id":SESSION, "timestamp":CREATED, "cwd":str(root/"workspace"),
         "title":TITLE,"titleSource":"user"},
        {"type":"message", "id":"a5460001", "parentId":None, "timestamp":CREATED,
         "message":{"role":"user", "content":[{"type":"text","text":SOURCE}],"timestamp":1797516000000}},
        ]))
    history.write_bytes(data)
    require(json.loads(data.split(b"\n")[2])["message"]["content"][0]["text"] == SOURCE,
            "fixture-raw-json-not-exact")
    return history, hashlib.sha256(data).hexdigest()

def seed(root, windows):
    home = root/"home"
    base = home/"AppData"/"Roaming" if windows else root/"xdg"
    anchors = {p: directory_identity(p) for p in (root, home)}
    for p in ([home/"AppData", base] if windows else [base]):
        if not p.exists():
            p.mkdir(mode=0o700)
        anchors[p] = directory_identity(p)
    config = base/"com.ompdesk.desktop"
    config.mkdir(mode=0o700)  # Existing namespace is always a hard stop, never selected or reused.
    anchors[config] = directory_identity(config)
    settings = config/"settings.json"
    data = jline({"sessionRoot":str(root/"sessions"), "lastWorkspace":str(root/"workspace"),
                  "recentWorkspaces":[str(root/"workspace")],"language":"en","railMode":"expanded",
                  "desktopTheme":"dark","providerEnv":{}})
    with settings.open("xb") as file:
        file.write(data)
    digest = hashlib.sha256(data).hexdigest()
    verify_seed(settings, anchors, digest)
    return settings, anchors, digest

def verify_seed(settings, anchors, digest):
    require(all(directory_identity(p) == identity for p, identity in anchors.items()), "seed-directory-changed")
    retained_file(settings, digest)

class RejectingProxy:
    def __init__(self):
        self.socket = socket.socket()
        self.socket.bind(("127.0.0.1", 0))
        self.port = self.socket.getsockname()[1]
        self.socket.listen(16)
        self.socket.settimeout(0.10)
        self.connections = 0
        self.stop = threading.Event()
        self.worker = threading.Thread(target=self.serve, daemon=True)

    def serve(self):
        while not self.stop.is_set():
            try:
                connection, _ = self.socket.accept()
            except TimeoutError:
                continue
            except OSError:
                break
            self.connections += 1
            connection.close()

    def __enter__(self):
        self.worker.start()
        return self

    def __exit__(self, *_):
        self.stop.set()
        self.socket.close()
        self.worker.join(1)
        require(not self.worker.is_alive(), "proxy-cleanup-timeout")

def clean_env(root, proxy):
    windows = sys.platform == "win32"
    osvars = ("SystemRoot","WINDIR","SystemDrive","ComSpec","PATHEXT","ProgramFiles","ProgramFiles(x86)",
              "ProgramW6432","NUMBER_OF_PROCESSORS") if windows else ("DISPLAY","XAUTHORITY","DBUS_SESSION_BUS_ADDRESS")
    env = {k: os.environ[k] for k in osvars if k in os.environ}
    url = f"http://127.0.0.1:{proxy.port}"
    env.update(HOME=str(root/"home"), USERPROFILE=str(root/"home"), TEMP=str(root/"tmp"), TMP=str(root/"tmp"),
               TMPDIR=str(root/"tmp"), XDG_CONFIG_HOME=str(root/"xdg"), XDG_DATA_HOME=str(root/"xdg"),
               XDG_CACHE_HOME=str(root/"xdg"), XDG_RUNTIME_DIR=str(root/"run"),
               PI_CODING_AGENT_DIR=str(root/"agent"), CODEX_HOME=str(root/"home"/"no-codex"),
               HTTP_PROXY=url, HTTPS_PROXY=url, ALL_PROXY=url, NO_PROXY="127.0.0.1,localhost,::1,tauri.localhost",
               TAURI_AUTOMATION="true", TAURI_WEBVIEW_AUTOMATION="true", LANG="C.UTF-8")
    if windows:
        system = Path(env["SystemRoot"]).resolve(strict=True)
        env.update(PATH=f"{system / 'System32'};{system}", MSEDGEDRIVER_TELEMETRY_OPTOUT="1",
                   WEBVIEW2_USER_DATA_FOLDER=str(root/"webview2"), OMP_541_OWNED_WEBVIEW=str(root/"webview2"),
                   OMP_RESTORE_ROOT=str(root), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=
                   f"--proxy-server={url} --proxy-bypass-list=localhost;127.0.0.1;tauri.localhost")
    else:
        env.update(PATH="/usr/bin:/bin", GDK_BACKEND="x11", NO_AT_BRIDGE="1", LIBGL_ALWAYS_SOFTWARE="1")
    return env

def no_cli(root, app, env):
    require("OMP_EXECUTABLE" not in env and "LOCALAPPDATA" not in env, "unexpected-omp-override")
    dirs = [root, root/"workspace", app.parent] + [Path(path) for path in env["PATH"].split(os.pathsep)]
    if sys.platform == "win32":
        win = Path(env["SystemRoot"])
        dirs += [win/"System", root/"home"/"AppData"/"Local"/"omp"]
        names = ["omp", "omp.exe", "omp.com", "omp.cmd", "omp.bat"]
        names += ["omp"+suffix.lower() for suffix in env.get("PATHEXT","").split(";") if suffix.startswith(".")]
    else:
        dirs += [root/"home"/".local"/"bin", root/"home"/".npm-global"/"bin", Path("/usr/local/bin")]
        names = ["omp"]
    require(all(not os.path.lexists(p/name) for p in dirs for name in names), "unexpected-omp-cli-fallback")

@contextmanager
def process(args, *, cwd, env, **kwargs):
    windows = sys.platform == "win32"
    if windows:
        from win_clipboard import WinJob
        job = WinJob()
    else:
        job = None
        kwargs["start_new_session"] = True
    p = None
    try:
        p = sp.Popen([str(x) for x in args], cwd=cwd, env=env, **kwargs)
        if job:
            job.add(p.pid)
        yield p
    finally:
        if job:
            job.close()
        if p is not None and windows:
            if p.poll() is None:
                p.terminate()
                try: p.wait(timeout=3)
                except sp.TimeoutExpired:
                    p.kill()
                    p.wait(timeout=3)
        elif p is not None:
            # Do not reap or poll the session leader before the final group signal:
            # the reserved PID keeps the group ID from being recycled under us.
            try: os.killpg(p.pid, signal.SIGTERM)
            except ProcessLookupError: pass
            until = time.monotonic() + 2
            while time.monotonic() < until:
                if os.waitid(os.P_PID,p.pid,os.WEXITED|os.WNOHANG|os.WNOWAIT) is not None:
                    break
                time.sleep(0.05)
            try: os.killpg(p.pid, signal.SIGKILL)
            except ProcessLookupError: pass
            p.wait(timeout=3)

class NoRedirect(ur.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None

OPENER = ur.build_opener(ur.ProxyHandler({}), NoRedirect())

def w3c(port, method, path, body=None, timeout=4):
    data = None if body is None else json.dumps(body, separators=(",", ":")).encode()
    req = ur.Request(f"http://127.0.0.1:{port}"+path, method=method, data=data,
                     headers={"Content-Type":"application/json"})
    try:
        with OPENER.open(req, timeout=timeout) as response:
            payload = response.read(65537)
        require(len(payload) <= 65536, "bounded-webdriver-response")
        response = json.loads(payload)
        require(isinstance(response,dict) and "value" in response, "invalid-webdriver-response")
        result = response["value"]
        require(not (isinstance(result,dict) and "error" in result), "webdriver-command-rejected")
        return result
    except ur.HTTPError as error:
        # Fixed stage and numeric code only; response body can contain local paths.
        status = error.code
        error.close()
        emit("NATIVE_WEBDRIVER_HTTP_STOP", status=status, operation=method)
        raise ValueError("webdriver-http-status") from None

class UI:
    def __init__(self, port, session):
        self.port, self.path = port, f"/session/{session}"
        self.script = HERE.joinpath("dom.js").read_text(encoding="utf-8")

    def query(self, phase, *args):
        return w3c(self.port, "POST", self.path+"/execute/sync",
                   {"script":self.script,"args":[phase,TITLE,*args]})

    def click(self, phase, *args):
        el = self.query(phase, *args)
        require(isinstance(el,dict) and isinstance(el.get(W3C_ELEMENT),str)
                and re.fullmatch(r"[a-zA-Z0-9._:-]{1,256}",el[W3C_ELEMENT]), "missing-click-target-"+phase)
        w3c(self.port,"POST",self.path+"/element/"+el[W3C_ELEMENT]+"/click",{})

def clipboard_matches(observed, expected, encoding):
    return type(observed) is bytes and observed == expected.encode(encoding)

def clipboard_copy(ui, clipboard, phase, index, expect, prior_exact_copies=0):
    sentinel = "Synthetic clipboard sentinel " + secrets.token_hex(16)
    require(sentinel != expect, "clipboard-sentinel-not-distinct")
    if hasattr(clipboard,"diagnostic_state"):
        from clipboard_diagnostic import observe_once
        observe_once(ui,clipboard,phase,index,expect,sentinel,prior_exact_copies)
    else:
        clipboard.seed(sentinel)
        wait_for("clipboard-sentinel-not-readable",
                 lambda:clipboard_matches(clipboard.read(), sentinel, clipboard.encoding), 3)
        ui.click(phase,index)
        wait_for("clipboard-exact-bytes-not-observed-"+phase+"-"+str(index),
                 lambda:clipboard_matches(clipboard.read(), expect, clipboard.encoding), 5)
    return len(expect.encode(clipboard.encoding))

def accept_transcript(ui, clipboard):
    ui.click("history-button")
    wait_for("transcript-not-ready", lambda:ui.query("layout") == {"body":BODIES,"tail":TAILS}, 12)
    lengths = []
    for index, expected in enumerate(BODIES):
        query, tag = (TAILS[0], "P") if index == 0 else (NEEDLES[index-1], "CODE")
        require(ui.query("search", query) is True, "search-control-unavailable")
        wait_for("exact-search-not-highlighted-"+str(index),
                 lambda:ui.query("search-result") == [query, tag, "1 / 1"], 6)
        lengths.append(clipboard_copy(ui,clipboard,"copy-block",index,expected,len(lengths)))
    for phase, expected in (("copy-rendered",RENDERED),("copy-markdown",SOURCE)):
        lengths.append(clipboard_copy(ui,clipboard,phase,0,expected,len(lengths)))
    ui.click("source-button")
    wait_for("source-view-not-byte-exact", lambda:ui.query("source-value") == SOURCE, 6)
    require(ui.query("runtime") is True,"runtime-no-longer-unavailable")
    emit("NATIVE_TRANSCRIPT_ORACLES",exactOSClipboardBytes=lengths,clipboardEncoding=clipboard.encoding,
         differingSentinels=5,exactFormattedCopy=True,exactMarkdownCRLF=True,exactSourceCRLF=True,
         followingParagraphSearch=True,lineAndParagraphSeparatorCodeSearch=True,ompAvailable=False,resumeClicks=0)
