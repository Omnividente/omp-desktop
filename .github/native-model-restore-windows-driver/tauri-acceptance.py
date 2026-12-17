#!/usr/bin/env python3
"""Windows Desktop #540 product checkpoint: passive W3C, owned SendInput, real ConPTY."""
import argparse
import ctypes as C
import importlib.util
import os
import re
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import tauri_fixture as fixtures
from desktop_aux import aux_pair
from owned_input import InputGuard, Sink, Win, P, I, U, process_pins, require, verify_focus, verify_sink, wait

spec = importlib.util.spec_from_file_location("tiny540", HERE / "enter-preflight.py")
tiny = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = tiny
spec.loader.exec_module(tiny)
base = tiny.base
emit = base.emit
stage = "admission"
EMPTY = b""
ONE_CR = b"\r"


def key_rows(rows):
    return [r for r in rows if r["type"] in ("keydown", "keyup")]


def verify_dom_key(row, *, name, key, code, target, repeat, prevented=None):
    require(row["trusted"] is True and row["focused"] is True and row["type"] == name and
            row["key"] == key and row["code"] == code and row["location"] == 0 and
            all(row[k] is False for k in ("composing", "shift", "control", "alt", "meta")) and
            type(row["repeat"]) is bool and (repeat is None or row["repeat"] is repeat),
            "wrong-dom-key-evidence")
    require((row["target"] == row["active"] == target if target is not None else
             row["target"] != "pty" and row["active"] != "pty") and
            (prevented is None or row["prevented"] is prevented), "wrong-dom-focus-or-default")
    return row


def verify_native_enter(owners, receipt, kind, side="web"):
    require(receipt["kind"] == kind and receipt["sent"] == 1 and receipt["scan"] == 0x1C and
            receipt["flags"] == (10 if kind == "up" else 8), "wrong-native-return")
    verify_focus(owners, side, receipt["before"], kind != "down")
    verify_focus(owners, side, receipt["after"], kind != "up")


def verify_click(rows, target, project=None):
    p = [r for r in rows if r["type"] in ("pointerdown", "pointerup", "click")]
    require([r["type"] for r in p] == ["pointerdown","pointerup","click"] and
            all(r["trusted"] is True and r["focused"] is True and r["target"] == target and r["button"] == 0
                and (project is None or r["result"] == project) for r in p) and
            [r["buttons"] for r in p] == [1,0,0] and p[0]["mouse"] is True and p[1]["mouse"] is True and
            p[-1]["detail"] > 0, "wrong-native-pointer")
    return p[-1]["seq"]


def verify_window_return(rows, click_seq):
    focus = [r for r in rows if r["type"] in ("focus","blur") and r["target"] == "window"]
    require([r["type"] for r in focus] == ["blur","focus"] and
            [r["focused"] for r in focus] == [False, True] and
            all(r["trusted"] is True for r in focus) and focus[0]["seq"] < focus[1]["seq"] <= click_seq,
            "external-focus-not-proven")
    require(not key_rows(rows), "unexpected-key-in-web-during-outside-release")


def project_state(s, current, selections, focus=None, *, chooser=None, shown=None):
    require(s["selected"] == current and s["selections"] == selections and s["tabs"] == 1 and
            s["xtermRetained"] is True and s["focused"] is True and (focus is None or s["active"] == focus) and
            (shown is None or s["shownTab"] is shown), "unexpected-project-or-terminal-state")
    if chooser is None:
        require(s["dialog"] is None, "unexpected-open-chooser")
    else:
        results, query = chooser
        d = s["dialog"]
        require(d is not None and d["action"] == "B" and d["current"] == ("none" if current not in results else current)
                and sorted(d["results"]) == sorted(results) and d["filter"] == query, "unexpected-chooser-results")


def session_id(pid):
    k = C.WinDLL("kernel32", use_last_error=True)
    read = base.bind(k, "ProcessIdToSessionId", I, U, C.POINTER(U))
    saw = U()
    require(read(pid, C.byref(saw)) and saw.value > 0, "not-interactive-windows-session")
    return saw.value


def pid_same_session(*pids):
    require(all(session_id(pid) == session_id(os.getpid()) for pid in pids), "foreign-windows-session")


def activate(guard, dom):
    w = guard.w
    host = guard.owners["web"][0]
    guard.anchors()
    require(w.width >= 1024 and w.height >= 700, "screen-too-small-for-desktop")
    require(w.SetWindowPos(host, None, 6, 42, min(w.width - 12, 1140), min(w.height - 48, 740), 0x14),
            "could-not-place-owned-desktop")
    w.SetForegroundWindow(host)
    if w.GetForegroundWindow() == host:
        guard.settled("web", False)
    else:
        # Only from an already-verified owned sink. A real toolbar click, not a bypass.
        w.SetForegroundWindow(guard.owners["sink"][0])
        guard.settled("sink", False)
        point = dom.point("trigger")
        guard.click("sink", "web", False, client=point)
        # A trigger click opens a known synthetic chooser; close via the existing control.
        wait("activation-chooser-not-open", lambda: dom.state()["dialog"] is not None)
        dom.click("close")
    wait("desktop-renderer-not-focused", lambda: dom.state()["focused"] is True)


class Viewer:
    def __init__(self, execute, guard):
        self.exec, self.guard = execute, guard
        self.last = None

    def state(self, offset=None):
        v = self.exec("return window.__owned540.read(arguments[0]);", [384 if offset is None else offset])
        require(isinstance(v, dict) and not v["fault"] and type(v["cursor"]) is int and 0 <= v["cursor"] <= 384
                and len(v["selections"]) <= 24, "renderer-trace-invalid")
        n = v["cursor"]
        require(offset is None or 0 <= offset <= n and n - offset <= 40 and
                [r["seq"] for r in v["rows"]] == list(range(offset, n)), "renderer-trace-gap")
        if self.last is not None:
            require(v["cursor"] >= self.last["cursor"] and v["selections"][:len(self.last["selections"])] == self.last["selections"],
                    "renderer-ledger-reset")
        self.last = v
        return v

    def point(self, control, project=None):
        return wait("noninteractive-desktop-control-" + control, lambda:
                    self.exec("return window.__owned540.hit(arguments[0], arguments[1]);", [control, project]))

    def click(self, control, project=None, held=False):
        offset = self.state()["cursor"]
        point = self.point(control, project)
        self.guard.click("web", "web", held, client=point)
        trace = self.after(offset, lambda v: any(r["type"] == "click" for r in v["rows"]))
        verify_click(trace["rows"], control, project)
        return trace

    def after(self, offset, judge, seconds=2):
        return wait("renderer-observation-not-arrived", lambda:
                    v if judge(v := self.state(offset)) else False, seconds)

    def state_when(self, check, seconds=3):
        return wait("desktop-state-not-arrived", lambda: v if check(v := self.state()) else False, seconds)

    def aux(self, kind, before, after):
        offset = self.state()["cursor"]
        require(self.last["active"] == before and self.last["focused"] is True, "wrong-auxiliary-start")
        aux_pair(self.guard, kind)
        v = self.after(offset, lambda s: s["active"] == after and len(key_rows(s["rows"])) >= 2)
        keys = key_rows(v["rows"])
        require(len(keys) == 2, "wrong-auxiliary-event-count")
        key, code = ("Tab", "Tab") if kind == "tab" else ("q", "KeyQ")
        for r, verb, where in zip(keys, ("keydown","keyup"), (before,after)):
            verify_dom_key(r, name=verb,key=key,code=code,target=where,repeat=False)

    def enter(self, kind, target, *, repeat=None, prevented=None):
        offset = self.state()["cursor"]
        require(self.last["focused"] is True, "enter-document-not-focused")
        receipt = self.guard.key("web", kind)
        verify_native_enter(self.guard.owners, receipt, kind)
        v = self.after(offset, lambda s: bool(key_rows(s["rows"])))
        keys = key_rows(v["rows"])
        require(len(keys) == 1, "one-dom-event-per-native-return-required")
        row = verify_dom_key(keys[0], name="keyup" if kind == "up" else "keydown", key="Enter", code="Enter",
                             target=target, repeat=repeat, prevented=prevented)
        emit("WIN540_TAURI_ENTER_OBSERVED", stage=stage, nativeKind=kind, osHeldBefore=receipt["before"]["held"],
             osHeldAfter=receipt["after"]["held"], sameOwnedForeground=True, event=row)
        return row

    def tab_to_action(self, result_count):
        # Plain Tab cycles through results, wraps at the chooser edge and reaches its action.
        for before, after in zip(["search"] + ["result"] * result_count + ["close"],
                                 ["result"] * result_count + ["close", "action"]):
            self.aux("tab", before, after)

def wait_saved(settings, path):
    return wait("project-not-persisted", lambda: Path(fixtures.parsed(settings, 65536).get("lastWorkspace", "")).absolute()
                == path, 4)


def exercise(root, receipt, receiver, native, app, sink, dom, owners):
    global stage
    projects = fixtures.dirs(root)
    settings = fixtures.settings_at(root)
    empty_results = ("ABC", "empty")
    filtered = ("C", "q")
    selections = ["B"]

    def fs_anchor():
        fixtures.check_directories(root, receipt["directories"], base)

    def opened(results):
        s = dom.state_when(lambda v: v["dialog"] is not None and v["active"] == "search")
        require(s["dialog"]["filter"] == "empty" and sorted(s["dialog"]["results"]) == sorted(results),
                "ordinary-results-not-observed")
        return s

    def open_from_tab(results):
        dom.click("trigger")
        return opened(results)

    def select(tag):
        require(dom.state()["dialog"] is None, "ordinary-select-from-modal")
        dom.click("trigger")
        opened("ABC")
        dom.click("result", tag)
        chosen(tag)

    def chosen(tag):
        selections.append(tag)
        s = dom.state_when(lambda v: v["selected"] == tag and v["overview"] == tag and v["dialog"] is None)
        project_state(s, tag, selections, shown=False)
        wait_saved(settings, projects[tag])

    def tab():
        dom.click("tab")
        s = dom.state_when(lambda v: v["shownTab"] is True and v["xtermRetained"] is True)
        project_state(s, selections[-1], selections, shown=True)
        return s

    def stay(where, result=empty_results):
        project_state(dom.state(), "A", selections, where, chooser=result, shown=True)
        wait_saved(settings, projects["A"])

    def arm(target, result=empty_results):
        dom.enter("down", target, repeat=False, prevented=True)
        stay(target, result)
        ledger.verify(EMPTY)
        dom.enter("repeat", target, repeat=True, prevented=True)
        stay(target, result)
        ledger.verify(EMPTY)

    stage = "conpty-launch"
    dom.state_when(lambda v: v["overview"] == v["selected"] == "B" and v["launchReady"] and v["tabs"] == 0, 15)
    dom.click("launch")
    ledger = fixtures.Ledger(root, native, app, receiver, fs_anchor)
    try:
        pid_same_session(ledger.pid)
        wait("no-real-xterm-instance", lambda: dom.exec("return window.__owned540.bindTerminal();", []), 12)
        dom.state_when(lambda v: v["shownTab"] and v["prompt"] and v["xtermRetained"], 9)
        ledger.verify(EMPTY)
        fixtures.history_intact(root, receipt)
        emit("WIN540_TAURI_CONPTY_READY", pid=ledger.pid, consoleModes=True, oneAttempt=True, bytes=0,
             promptObserved=True, productProof=False)

        stage = "shortcut-before-release"
        select("A")
        tab()
        open_from_tab("ABC")
        dom.tab_to_action(3)
        arm("action")
        stage = "shortcut-on-release"
        dom.enter("up", "action", repeat=False, prevented=True)
        chosen("B")
        require(dom.state()["active"] == "overview", "shortcut-overview-focus")
        ledger.verify(EMPTY)
        emit("WIN540_TAURI_SHORTCUT_RELEASE", before="A", after="B", observedTransitions=1, childPid=ledger.pid,
             heldRepeatBlocked=True, chooserCommittedOnTrustedKeyup=True, bytes=0)

        stage = "retarget-filter"
        select("A")
        tab()
        open_from_tab("ABC")
        dom.aux("q", "search", "search")
        dom.state_when(lambda v: v["dialog"] and v["dialog"]["filter"] == "q" and v["dialog"]["results"] == ["C"])
        stay("search", filtered)
        dom.tab_to_action(1)
        arm("action", filtered)
        stage = "retarget-held-search"
        dom.click("search", held=True)
        stay("search", filtered)
        retarget = dom.enter("repeat", "search", repeat=True, prevented=True)
        stay("search", filtered)
        ledger.verify(EMPTY)
        dom.enter("up", "search", repeat=False, prevented=False)
        stay("search", filtered)
        ledger.verify(EMPTY)
        stage = "retarget-fresh-select-c"
        dom.enter("down", "search", repeat=False, prevented=True)
        chosen("C")
        dom.enter("up", None, repeat=False)
        ledger.verify(EMPTY)
        emit("WIN540_TAURI_RETARGETED_REPEAT", before="A", whileHeld="A", afterMatchingRelease="A", afterFresh="C",
             oneFilteredResult=True, defaultPrevented=retarget["prevented"], observedTransitions=1, childPid=ledger.pid, bytes=0)

        stage = "outside-armed"
        select("A")
        tab()
        open_from_tab("ABC")
        dom.tab_to_action(3)
        arm("action")
        point = dom.point("search")
        offset, sink_count = dom.state()["cursor"], len(sink.events)
        require(sink_count == 0, "unexpected-sink-key-before-route")
        stage = "outside-real-sink-release"
        away = dom.guard.click("web", "sink", True)
        verify_focus(owners, "web", away["before"], True)
        verify_focus(owners, "sink", away["after"], True)
        outside = dom.guard.key("sink", "up")
        verify_native_enter(owners, outside, "up", "sink")
        wait("owned-sink-did-not-report-keyup", lambda: len(sink.events) == sink_count + 1, 2)
        verify_sink(owners, sink.events[sink_count:], outside["marker"])
        stage = "outside-return-without-dom-release"
        back = dom.guard.click("sink", "web", False, client=point)
        verify_focus(owners, "sink", back["before"], False)
        verify_focus(owners, "web", back["after"], False)
        v = dom.after(offset, lambda s: any(row["type"] == "click" for row in s["rows"]))
        verify_window_return(v["rows"], verify_click(v["rows"], "search"))
        emit("WIN540_TAURI_OUTSIDE_OS_AND_RENDERER", sinkScan=0x1C, sinkHadKey=True, sinkReleased=True,
             returnBeforeHeld=back["before"]["held"], returnAfterHeld=back["after"]["held"], rows=v["rows"])
        stay("search")
        ledger.verify(EMPTY)
        emit("WIN540_TAURI_OUTSIDE_RELEASE", selected="A", matchingOwnedSinkWmKeyup=len(sink.events),
             webViewKeyupWhileAway=False, pointerRecovery=True, childPid=ledger.pid, bytes=0)

        stage = "outside-neutral-same-view-release"
        first = dom.enter("down", "search", repeat=None)
        require(first["prevented"] is first["repeat"], "neutral-outside-repeat-policy")
        stay("search")
        dom.enter("up", "search", repeat=False, prevented=False)
        stay("search")
        ledger.verify(EMPTY)
        stage = "outside-neutral-fresh-control"
        dom.enter("down", "search", repeat=False, prevented=False)
        stay("search")
        dom.enter("up", "search", repeat=False, prevented=False)
        stay("search")
        ledger.verify(EMPTY)
        emit("WIN540_TAURI_OUTSIDE_NEUTRAL_RECOVERY", firstPostSinkDownDomRepeat=first["repeat"],
             neutralSearchResults=3, sameViewKeyupObserved=True, nextAfterObservedKeyupDomRepeat=False,
             selected="A", childPid=ledger.pid, bytes=0)

        stage = "only-deliberate-terminal-enter"
        dom.click("result", "C")
        chosen("C")
        tab()
        dom.click("pty")
        dom.state_when(lambda v: v["active"] == "pty")
        ledger.verify(EMPTY)
        dom.enter("down", "pty", repeat=False)
        dom.enter("up", "pty", repeat=False)
        wait("one-cr-not-delivered-to-real-conpty", lambda: bool(ledger.get()), 3)
        ledger.verify(ONE_CR)
        require(len(sink.events) == 1, "late-or-extra-sink-events")
        final = dom.state()
        project_state(final, "C", ["B","A","B","A","C","A","C"], "pty", shown=True)
        require(dom.exec("return window.__owned540.bindTerminal();", []) is True, "replaced-xterm-object")
        fixtures.history_intact(root, receipt)
        wait_saved(settings, projects["C"])
        ledger.verify(ONE_CR)
        emit("WIN540_TAURI_BYTE_AND_PID_FINAL", childPid=ledger.pid, sameReceiver=True, sameXterm=True, extraBytes=0,
             deliberateBytes="0d", consoleModes=True, selectionTransitions=final["selections"], seedHistoryHashesUnchanged=True)
        return ledger.pid, first["repeat"]
    finally:
        try:
            dom.guard.cleanup()
        finally:
            ledger.close()

def native_product(temp, args, native, driver):
    global stage
    stage = "product-binary-and-profile"
    require(args.application and args.application_sha and args.preflight_host_sha, "missing-product-digests")
    app_file = fixtures.exe_under(temp, args.application, fixtures.APP_NAME, args.application_sha)
    root, receipt, receiver = fixtures.read_preparation(temp, base, app_file)
    require(receipt["hostSha"] == args.preflight_host_sha, "different-preflight-host")
    env = fixtures.env_for(root, temp)
    stage = "direct-exact-tauri-session"
    with base.webview_session(native, driver, app_file, root, env, "exact-tauri", tiny) as (port, sid, pid, app):
        def execute(script, arg):
            require(base.owns_local_listener(native.listeners(), port, pid), "lost-loopback-driver")
            return base.w3c(port, "POST", f"/session/{sid}/execute/sync", {"script":script,"args":arg}, timeout=3)

        def launched():
            v = execute('return [location.origin==="http://tauri.localhost",document.title==="OMP Desktop",'
                        '!!document.querySelector(".project-switcher-trigger")];', [])
            return v == [True, True, True]

        stage = "exact-tauri-origin-and-renderer"
        wait("no-real-tauri-origin-or-renderer", launched, 18)
        browser = wait("no-exact-owned-webview-runtime", lambda: native.owned_browser(app[0]), 8)
        pid_same_session(pid, app[0], browser[0])
        require(not any(owner == browser[0] and not addr.is_loopback
                        for addr, _, owner in native.listeners()), "browser-nonlocal-listener")
        with process_pins(native, pid, driver, app, app_file, browser) as alive:
            dll = C.WinDLL("user32", use_last_error=True)
            dpi = base.bind(dll, "SetProcessDPIAware", I)
            known_dpi = base.bind(dll, "IsProcessDPIAware", I)
            require(dpi() or known_dpi(), "windows-dpi-coordinates-unavailable")
            w = Win(base.bind)
            win = wait("no-exact-owned-tauri-hwnd", lambda: w.form(app[0], "OMP Desktop"), 6)
            stage = "owned-tauri-foreground"
            with Sink(w, floating=True) as sink:
                owners = dict(web=win, browser=browser[0], sink=sink.owner)

                def anchors():
                    alive()
                    sink.check_alive()
                    require(w.owner(win[0]) == win and w.IsWindowVisible(win[0]), "tauri-hwnd-replaced")

                guard = InputGuard(w, owners, anchors, sink.check_alive)
                dom = Viewer(execute, guard)
                require(execute((HERE / "tauri-observer.js").read_text(encoding="utf-8"),
                                [list(map(str, fixtures.dirs(root).values()))]) is True, "passive-tauri-observer-unavailable")
                try:
                    activate(guard, dom)
                    emit("WIN540_TAURI_OWNED_WINDOW_READY", appTree=fixtures.TREE, appSha256=args.application_sha,
                         signedDirectW3C=True, realWebView2=True, runtime=base.EDGE, appPid=app[0], browserPid=browser[0])
                    receiver_pid, first_repeat = exercise(root, receipt, receiver, native, app, sink, dom, owners)
                finally:
                    try:
                        guard.cleanup()
                    finally:
                        if dom.last is not None:
                            emit("WIN540_TAURI_DIAGNOSTIC", stage=stage, selected=dom.last["selected"],
                                 active=dom.last["active"], tabs=dom.last["tabs"], cursor=dom.last["cursor"],
                                 hasDialog=dom.last["dialog"] is not None, eventTail=dom.last["rows"][-8:])
    stage = "desktop-session-closed"
    emit("WIN540_TAURI_PROJECT_NAVIGATION_PASS", appTree=fixtures.TREE, appSha256=args.application_sha,
         runtime=base.EDGE, productProof=True, syntheticReceiver=True, officialCli=False, releaseInstaller=False,
         realWebView2=True, realConPty=True, sameReceiverPid=receiver_pid, sameXterm=True, releaseOnlyAtoB=True,
         retargetedRepeatBlocked=True, freshSearchSelectsCOnce=True, outsideSinkWmKeyup=True,
         firstPostSinkDownDomRepeat=first_repeat, trustedSameViewKeyup=True, nextAfterObservedKeyupDomRepeat=False,
         strayBytes=0, deliberateBytes="0d", actualInput="owned-Win32-SendInput", manualInput=False,
         osWideEgressProven=False)


def main():
    global stage
    args = argparse.ArgumentParser()
    args.add_argument("--phase", choices=("prepare","proof"), required=True)
    args.add_argument("--receiver", type=Path)
    args.add_argument("--receiver-sha")
    args.add_argument("--small-host-sha")
    args.add_argument("--application", type=Path)
    args.add_argument("--application-sha")
    args.add_argument("--preflight-host-sha")
    a = args.parse_args()
    temp = base.allowed_host()
    require(os.environ.get("OMP_540_ADMITTED") == fixtures.TREE, "exact-workflow-admission-required")
    native = base.Native()
    driver = (temp / "omp541-reviewed-driver" / "msedgedriver.exe").resolve(strict=True)
    fixtures.exe_under(temp, driver, "msedgedriver.exe", base.EDGE_SHA)
    if a.phase == "prepare":
        stage = "prepare-effective-profile"
        require(a.receiver and a.receiver_sha and a.small_host_sha and
                all(re.fullmatch(r"[a-f0-9]{64}", s) for s in (a.receiver_sha, a.small_host_sha)),
                "profile-preflight-inputs")
        fixtures.record_windows_profile(temp, a, base, tiny, native, driver)
    else:
        native_product(temp, a, native, driver)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        code = str(error) if isinstance(error, ValueError) and re.fullmatch(r"[a-z0-9-]{1,90}", str(error)) else type(error).__name__
        emit("WIN540_TAURI_INCOMPLETE", stage=stage, code=code, productProof=False)
        raise SystemExit(24)
