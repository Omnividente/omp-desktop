#!/usr/bin/env python3
"""Read-only W3C proof over real Windows Tauri/ConPTY and two inert journals."""
import argparse
import ctypes as C
from ctypes import wintypes as W
import importlib.util
import json
import os
from pathlib import Path
import re
import struct
import sys
import time
import uuid

HERE = Path(__file__).resolve().parent
HELPERS = HERE.parent / "native-model-restore-windows-driver"
sys.path.insert(0, str(HELPERS))
import tauri_fixture as files
from owned_input import process_pins, require, wait

spec = importlib.util.spec_from_file_location("tiny540", HELPERS / "enter-preflight.py")
helper = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = helper
spec.loader.exec_module(helper)
base = helper.base
TREE = "2e92de0000b3d7dc72e8272146216b796ba96247"
HEAD = "96be2a86a172668092cced1b01669d3d0cc4b012"
PATCH = "11fe665c0bc391532232ded54fc229d891a882a397f8731e9d863cda0a27a076"
REF = "refs/heads/dot/proof-544-windows-desktop"
A_ID = "019b2467-5e00-7000-8000-000000000544"
B_ID = "019b2467-5e00-7000-8000-000000000545"
A_TIME = "2026-12-15T19:00:00.000Z"
B_TIME = "2026-12-15T19:01:00.000Z"
TITLE = "OMP 544 synthetic resume"
COMMON = "OMP-544-A-shared-turn-9e2d"
CONTINUED = "OMP-544-B-only-turn-7cb1"
FORKED = "OMP-544-fork-only-turn-f371"
stage, active_case = "admission", "setup"


def runner():
    expected = {"GITHUB_ACTIONS":"true", "RUNNER_ENVIRONMENT":"github-hosted", "RUNNER_OS":"Windows",
                "RUNNER_ARCH":"X64", "GITHUB_REPOSITORY":"Omnividente/omp-desktop", "GITHUB_REF":REF,
                "GITHUB_EVENT_NAME":"push", "GITHUB_RUN_ATTEMPT":"1", "OMP_544_SOURCE_ADMITTED":TREE}
    require(sys.platform == "win32" and struct.calcsize("P") == 8 and
            sys.getwindowsversion().build == 20348 and sys.version_info >= (3, 11) and
            {k:os.environ.get(k) for k in expected} == expected, "disposable-windows-2022-required")
    p = Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
    require(re.fullmatch(r"[a-zA-Z]:", p.drive), "runner-temp-not-local")
    base.directory_identity(p)
    return p


def layout(root, case):
    work, sessions = root / "Project space", root / "Sessions"
    a, b = [sessions / (re.sub(r"[:.]", "-", stamp) + "_" + id + ".jsonl")
            for stamp, id in ((A_TIME, A_ID), (B_TIME, B_ID))]
    entries = []
    def add(kind, stamp, **props):
        i = len(entries) + 1
        entries.append(dict(type=kind, id=f"{i:08x}", parentId=f"{i-1:08x}" if i > 1 else None,
                            timestamp=stamp, **props))
    def messages(stamp, marker, provider, model):
        add("message", stamp, message=dict(role="user", content=[dict(type="text",text=marker)]))
        add("message", stamp, message=dict(role="assistant", provider=provider, model=model,
                                          content=[dict(type="text",text="Synthetic reply")]))
    def transcript(header):
        title = dict(type="title", v=1, title=TITLE, source="user", updatedAt=header["timestamp"], pad="")
        title["pad"] = " " * (256 - len(files.encode(title)))
        require(len(files.encode(title)) == 256, "invalid-fixture-title-slot")
        return b"".join(files.encode(row) for row in [title, header, *entries])
    header_a = dict(type="session", version=3, id=A_ID, timestamp=A_TIME, cwd=str(work),
                    title=TITLE, titleSource="user")
    header_b = dict(header_a, id=B_ID, timestamp=B_TIME, parentSession=A_ID)
    continuation = case == "continuation"
    header_b.update({"continuationOf":A_ID} if continuation else {"forkTrigger":"fork"})
    add("model_change", A_TIME, model="fixture-a/model-a", role="default")
    add("thinking_level_change", A_TIME, thinkingLevel="max", configured="max")
    messages(A_TIME, COMMON, "fixture-a", "model-a")
    original = transcript(header_a)
    add("model_change", B_TIME, model="fixture-b/model-b", role="default")
    add("thinking_level_change", B_TIME, thinkingLevel="high", configured="high")
    messages(B_TIME, CONTINUED if continuation else FORKED, "fixture-b", "model-b")
    sibling = transcript(header_b)
    for path, data in ((a, original), (b, sibling)):
        files.new_file(path, data)
    return work, {a:original, b:sibling}, b if continuation else a


def unchanged(sessions, ledger):
    require(set(sessions.glob("*.jsonl")) == set(ledger), "unexpected-session-set")
    require(all(files.read_owned(p, 65536) == expected for p, expected in ledger.items()),
            "synthetic-journal-changed")


def admit_app(temp, args):
    app = files.exe_under(temp, args.app, "omp-desktop.exe", args.app_sha)
    owned = app.parent.parent
    require(app.parent.name == "witness" and owned.parent == temp and
            re.fullmatch(r"omp544-w-source\.[A-Za-z0-9]+", owned.name), "unsealed-app-location")
    base.directory_identity(owned)
    base.directory_identity(app.parent)
    require(files.parsed(owned / "identity.private.json", 2048) ==
            {"head":HEAD, "tree":TREE, "patchSha":PATCH}, "unadmitted-product-tree")
    return app


def profile(temp, native, driver, host, receiver_source, receiver_sha, case):
    # The unchanged #541 effective-profile witness admits only this owned prefix.
    root = temp / ("win541-product-" + uuid.uuid4().hex)
    root.mkdir(exist_ok=False)
    dirs = ("home", "tmp", "Sessions", "Project space", "agent", "agent/terminal-sessions", "receiver",
            "webview2", "webview2-discover", "webview2-verify")
    for d in dirs:
        (root / d).mkdir(exist_ok=False)
    anchors = {p:base.directory_identity(p) for p in (temp, root, *(root / d for d in dirs))}
    receiver = root / "omp-receiver.exe"
    files.new_file(receiver, files.read_owned(receiver_source, 128 * 1024))
    files.plain(receiver, 128 * 1024, receiver_sha)
    work, ledger, selected = layout(root, case)
    env = files.env_for(root, temp)
    env.pop("OMP540_RECEIVER_ROOT")
    env.update(GITHUB_REF=REF, OMP_EXECUTABLE=str(receiver), OMP_544_ROOT=str(root), OMP_544_CASE=case)
    # No tokens or provider definitions. The exact app's proxy routes to a refused
    # loopback address, and the fixture does not have any networking code.
    # This is not a claim of OS-wide egress isolation or an official runtime test.
    def witness(mode, digest=None):
        data = str(root / ("webview2-" + mode))
        e = {**env, "OMP_541_DRIVER_SMOKE":"1", "OMP_541_EFFECTIVE_PROFILE_MODE":mode,
             "OMP_RESTORE_ROOT":str(root), "OMP_541_OWNED_WEBVIEW":data, "WEBVIEW2_USER_DATA_FOLDER":data}
        if digest:
            e["OMP_541_EFFECTIVE_SEED_SHA"] = digest
        return base.owned_webview_sample(native, driver, host, root, e, "win544-" + mode, helper)
    base.profile_result(witness("discover"), "roaming-owned-default")
    settings = files.settings_at(root)
    for p in (settings.parents[2], settings.parents[1]):
        base.verify_directory_anchors(anchors)
        require(p.parent in anchors, "unanchored-known-folder-parent")
        try:
            anchors[p] = base.directory_identity(p)
        except FileNotFoundError:
            p.mkdir(exist_ok=False)
            anchors[p] = base.directory_identity(p)
    base.verify_directory_anchors(anchors)
    require(settings.parent.parent in anchors, "unanchored-application-namespace")
    settings.parent.mkdir(exist_ok=False)
    anchors[settings.parent] = base.directory_identity(settings.parent)
    seed = {"ompExecutable":str(receiver), "sessionRoot":str(root / "Sessions"), "lastWorkspace":str(work),
            "recentWorkspaces":[str(work)], "language":"en", "railMode":"expanded", "desktopTheme":"dark",
            "providerEnv":{}, "providerEnvKeys":[]}
    base.verify_directory_anchors(anchors)
    files.new_file(settings, files.encode(seed))
    seed_sha = files.sha(settings)
    base.profile_result(witness("verify", seed_sha), "seed-readable")
    base.verify_seed_file(settings, anchors, seed_sha, helper)
    require(not any((root / "receiver").iterdir()) and not any((root / "webview2").iterdir()) and
            not any((root / "agent" / "terminal-sessions").iterdir()), "nonfresh-owned-fixture")
    unchanged(root / "Sessions", ledger)
    return root, work, ledger, selected, receiver, anchors, env


def session_id(pid):
    k = C.WinDLL("kernel32", use_last_error=True)
    view = base.bind(k, "ProcessIdToSessionId", W.BOOL, W.DWORD, C.POINTER(W.DWORD))
    n = W.DWORD()
    require(view(pid, C.byref(n)) and n.value > 0, "noninteractive-session")
    return n.value


def assert_receipt(entry, app_pid, case):
    require(isinstance(entry, dict) and set(entry) == {"pid","terminalId","case","allConsoleModes","exactResumeA"} and
            type(entry["pid"]) is int and entry["pid"] > 0 and entry["case"] == case and
            entry["allConsoleModes"] is True and entry["exactResumeA"] is True and
            type(entry["terminalId"]) is str and
            re.fullmatch(rf"terminal-{app_pid}-[0-9]+", entry["terminalId"]), "wrong-receiver-receipt")
    return entry["pid"]


def verify_breadcrumb(directory, terminal_id, work, selected):
    target = directory / ("apple-" + terminal_id)
    if not target.exists():
        return False
    require(list(directory.iterdir()) == [target], "nonexclusive-windows-breadcrumb")
    require(files.read_owned(target, 4096) == f"{work}\n{selected}\n".encode(), "wrong-windows-breadcrumb")
    return True


def assert_read(result, continuation):
    require(all(result.get(k) is True for k in ("sameFile","commonMarker","selectedMarker","excludesFork")) and
            result.get("continuationMarker") is continuation, "toolbar-read-wrong-file-or-messages")
    return result


# Distinguish an actual unconfirmed model widget from an absent/empty catalog.
# Only booleans cross WebDriver. Both options are catalog entries, not live proof.
CONTROL_SHAPE = """
const visible = el => el.getClientRects().length > 0
const one = (selector, root) => {
  const values = [...root.querySelectorAll(selector)].filter(visible)
  return values.length === 1 ? values[0] : null
}
const c = one(".terminal-meta .session-controls", document)
if (!c) return null
const model = one("select.session-model-select", c)
const effort = one("select.session-thinking-select", c)
if (!model || !effort) return null
const options = [...model.querySelectorAll("optgroup > option")]
const matched = (provider, id) => options.filter(o =>
  o.parentElement.label === provider && o.value === provider + "/" + id && !o.disabled).length === 1
return {
  catalog: options.length === 2 && matched("fixture-a", "model-a") && matched("fixture-b", "model-b"),
  unconfirmed: model.value === "" && model.selectedOptions.length === 1 && model.selectedOptions[0].disabled &&
    ["Model not confirmed", "model-b (saved)"].includes(model.selectedOptions[0].textContent.trim()) &&
    effort.value === "" && effort.disabled,
}
"""


def assert_controls(controls, continuation):
    require(isinstance(controls, dict) and controls.get("catalog") is True,
            "two-synthetic-catalog-options-not-rendered")
    require(not continuation or controls.get("unconfirmed") is True,
            "handoff-did-not-render-unconfirmed-model")
    return controls


class Receiver:
    def __init__(self, native, owner, root, work, selected, receiver, case):
        self.native, self.owner, self.root, self.program = native, owner, root, receiver
        self.work, self.selected, self.case = work, selected, case
        self.log = root / "receiver"
        self.crumbs = root / "agent" / "terminal-sessions"
        def ready():
            paths = [p for p in self.log.iterdir() if re.fullmatch(r"[0-9]+\.json", p.name)]
            require(len(paths) <= 1, "two-conpty-receipts")
            if not paths:
                return None
            try:
                entry = files.parsed(paths[0], 1024)
            except json.JSONDecodeError:
                return None
            pid = assert_receipt(entry, owner[0], case)
            require(paths[0].name == f"{pid}.json", "wrong-pid-receipt-file")
            return entry
        self.entry = wait("no-real-conpty-receipt", ready, 14)
        self.pid = self.entry["pid"]
        self.id = self.entry["terminalId"]
        self.anchor = native.anchor(self.pid, owner[0], "conpty-receiver", receiver)
        self.handle = native.open(0x00101000, False, self.pid)
        require(self.handle and self.handle != C.c_void_p(-1).value, "conpty-handle-unavailable")
        try:
            require(session_id(self.pid) == session_id(owner[0]), "foreign-receiver-session")
            self.check()
        except BaseException:
            native.close(self.handle)
            self.handle = None
            raise

    def check(self):
        require(self.native.alive(self.handle,0) == 258 and
                self.native.anchor(self.pid,self.owner[0],"conpty-receiver",self.program) == self.anchor,
                "changed-real-conpty-process")
        v = list(self.log.iterdir())
        require([p.name for p in v if p.name.startswith("attempt-")] == [f"attempt-{self.pid}"] and
                [p.name for p in v if p.suffix == ".json"] == [f"{self.pid}.json"] and
                [p.name for p in v if p.suffix == ".bin"] == [f"{self.pid}.bin"] and
                files.parsed(self.log / f"{self.pid}.json",1024) == self.entry and
                files.read_owned(self.log / f"attempt-{self.pid}",64) == (self.id + "\n").encode(),
                "changed-or-duplicate-conpty-receipt")
        require(verify_breadcrumb(self.crumbs,self.id,self.work,self.selected), "missing-exact-windows-breadcrumb")

    def fence(self, index):
        self.check()
        files.new_file(self.log / f"fence-{index}", b"")
        ack = self.log / f"ack-{index}"
        seen = wait("conpty-fence-timeout", lambda: files.read_owned(ack,8) if ack.exists() else None, 3)
        require(seen == b"0" and files.read_owned(self.log / f"{self.pid}.bin",4096) == b"",
                "unexpected-conpty-input")
        self.check()

    def close(self):
        try:
            # Release only this owned network-free receiver by its private stop leaf.
            files.new_file(self.log / "stop",b"")
            wait("conpty-receiver-did-not-exit",lambda:self.native.alive(self.handle,0) == 0,4)
            kernel = C.WinDLL("kernel32",use_last_error=True)
            get_status = base.bind(kernel,"GetExitCodeProcess",W.BOOL,W.HANDLE,C.POINTER(W.DWORD))
            code = W.DWORD()
            require(get_status(self.handle,C.byref(code)) and code.value == 0, "conpty-receiver-nonzero-exit")
        finally:
            self.native.close(self.handle)


def exercise(args, temp, native, app, driver, host, receiver_source, case):
    global stage, active_case
    active_case, stage = case, "known-folders"
    root, work, ledger, selected, receiver, anchors, env = profile(
        temp, native, driver, host, receiver_source, args.receiver_sha, case)
    continuation = case == "continuation"
    stage = "exact-tauri-origin"
    with base.webview_session(native,driver,app,root,env,"win544-desktop",helper) as (port,sid,driver_pid,owner):
        def execute(js, params):
            require(base.owns_local_listener(native.listeners(),port,driver_pid), "lost-owned-loopback-driver")
            return base.w3c(port,"POST",f"/session/{sid}/execute/sync",
                            {"script":js,"args":params},timeout=3)
        wait("no-exact-tauri-origin-or-renderer", lambda: execute(
            'return location.origin==="http://tauri.localhost" && document.title==="OMP Desktop" && '
            '!!document.querySelector(".project-switcher-trigger") && /Chrome\\//.test(navigator.userAgent);', []), 18)
        browser = wait("no-exact-owned-webview-runtime", lambda:native.owned_browser(owner[0]),8)
        require(all(session_id(pid) == session_id(os.getpid()) for pid in (driver_pid,owner[0],browser[0])),
                "foreign-windows-session")
        require(not any(pid == browser[0] and not ip.is_loopback for ip,_,pid in native.listeners()),
                "browser-nonlocal-listener")
        with process_pins(native,driver_pid,driver,owner,app,browser) as alive:
            script = (HERE / "dom-witness.js").read_text(encoding="utf-8")
            data = dict(title=TITLE,selectedFile=str(selected),common=COMMON,continuation=CONTINUED,fork=FORKED,
                        mustReadB=continuation)
            def view(phase):
                alive()
                row = execute(script,[phase,data])
                require(isinstance(row,dict) and not row.get("error"), "native-dom-" + phase)
                return row
            stage = "archive-row"
            base.verify_directory_anchors(anchors)
            wait("no-unique-archived-a",lambda:view("ready").get("ready") is True,15)
            stage = "resume"
            require(view("resume").get("resumeClicks") == 1, "resume-not-once")
            child = Receiver(native,owner,root,work,selected,receiver,case)
            try:
                wait("initial-native-terminal-not-bound",lambda:
                     view("terminal").get("ready") is True and
                     execute('return document.querySelectorAll(".terminal-pane.is-active .xterm").length===1;',[]),16)
                child.fence(1)
                stage = "toolbar-read"
                require(view("read").get("readClicks") == 1, "toolbar-read-not-once")
                def transcript():
                    r = view("transcript")
                    return assert_read(r,continuation) if r.get("ready") is True else None
                wait("toolbar-transcript-not-loaded",transcript,14)
                stage = "repeat-resume"
                wait("transcript-not-closed",lambda:view("close-transcript").get("closed") is True,6)
                wait("overview-not-shown",lambda:view("overview").get("shown") is True,6)
                wait("original-open-row-not-found",lambda:view("open-row").get("ready") is True,12)
                require(view("refocus").get("resumeClicks") == 2, "repeat-resume-not-once")
                wait("same-active-tab-not-refocused",lambda:view("terminal").get("ready") is True,12)
                time.sleep(0.35)  # Bound the ordinary duplicate-launch observation window.
                child.fence(2)
                stage = "final-identities"
                base.verify_directory_anchors(anchors)
                unchanged(root / "Sessions",ledger)
                def rendered_catalog():
                    row = execute(CONTROL_SHAPE,[])
                    return row if isinstance(row,dict) and row.get("catalog") is True else None
                controls = wait("two-synthetic-catalog-options-not-rendered",rendered_catalog,8)
                assert_controls(controls,continuation)
                ui = view("selection")
                require(ui.get("unexpectedOldLive") is False and
                        ui.get("selection") in ("displayed-expected-pair","partial-or-other","not-asserted-live"),
                        "unexpected-old-live-model")
            finally:
                child.close()
        base.verify_directory_anchors(anchors)
        files.plain(receiver,128 * 1024,args.receiver_sha)
        files.plain(app,768 * 1024 * 1024,args.app_sha)
    unchanged(root / "Sessions",ledger)
    require([p.name for p in (root / "receiver").iterdir() if p.name.startswith("attempt-")] ==
            [f"attempt-{child.pid}"], "late-or-duplicate-conpty-attempt")
    base.emit("WIN544_SYNTHETIC_DESKTOP_PASS", case=case, selected="B" if continuation else "A",
              appTree=TREE,appSha256=args.app_sha,renderer="WebView2",engineVersion=base.EDGE,realConPty=True,
              exactResumeA=True,exactWindowsBreadcrumb=True,samePtyAndTabOnRefocus=True,noExtraReceiver=True,
              toolbarReadFileAndMarker=True,continuationMarker=continuation,journalsByteExact=True,
              selectedUiState=ui["selection"],noObsoleteLiveSelector=True,syntheticCatalogRendered=True,
              continuationUnconfirmedModel=controls["unconfirmed"] if continuation else None,bytesReceived=0,
              scriptedDomClicks=True,forcedAckOrdering=False,receiverExitedCleanly=True,
              synthetic=True,officialCli=False,releaseInstaller=False)


def main():
    parser = argparse.ArgumentParser()
    for name in ("app","receiver"):
        parser.add_argument("--"+name,type=Path,required=True)
    for name in ("app-sha","receiver-sha","host-sha"):
        parser.add_argument("--"+name,required=True)
    args = parser.parse_args()
    temp = runner()
    app = admit_app(temp,args)
    native = base.Native()
    driver = files.exe_under(temp,temp / "omp541-reviewed-driver" / "msedgedriver.exe",
                             "msedgedriver.exe",base.EDGE_SHA)
    host = files.exe_under(temp,base.checked_host(temp,args.host_sha,helper),"OwnedWebView.exe",args.host_sha)
    source = files.exe_under(temp,args.receiver,"omp-receiver.exe",args.receiver_sha)
    for case in ("continuation","parent-only-fork"):
        exercise(args,temp,native,app,driver,host,source,case)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        reason = str(e) if isinstance(e,ValueError) and re.fullmatch("[a-z0-9-]{1,72}",str(e)) else type(e).__name__
        base.emit("WIN544_SYNTHETIC_DESKTOP_INCOMPLETE",stage=stage,case=active_case,reason=reason,
                  synthetic=True,officialCli=False)
        sys.exit(1)
