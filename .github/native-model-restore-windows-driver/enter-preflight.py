#!/usr/bin/env python3
"""Small-host-only ownership checkpoint. Not Desktop, ConPTY, an installer, or product proof."""
import hashlib
import importlib.util
import os
import re
import subprocess as sp
import sys
import time
import uuid
from contextlib import contextmanager
from copy import deepcopy
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from owned_input import InputGuard, Sink, Win, process_pins, require, verify_focus, verify_sink, wait

spec = importlib.util.spec_from_file_location("windows_proof", HERE / "windows-proof.py")
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
emit = base.emit
stage = "admission"
PRODUCT_TREE = "ae1cb99170733fea4258e696a8d11794f3416452"
HOLD = ("down", "repeat", "up")
KEY = {
    "down": ("keydown", False),
    "after-outside-down": ("keydown", None),  # Native new press, engine classification observed, not assumed.
    "repeat": ("keydown", True),
    "up": ("keyup", False),
}


def actual_file_hash(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


@contextmanager
def process(args, **kw):
    child = sp.Popen([str(x) for x in args], **kw)
    try:
        yield child
    finally:
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=3)
            except sp.TimeoutExpired:
                child.kill()
                child.wait(timeout=3)


def clean_env(root):
    for sub in ("webview2", "home", "tmp"):
        (root / sub).mkdir()
    names = ("SystemRoot", "WINDIR", "SystemDrive", "ComSpec", "PATHEXT", "ProgramFiles",
             "ProgramFiles(x86)", "ProgramW6432", "NUMBER_OF_PROCESSORS")
    env = {k: os.environ[k] for k in names if k in os.environ}
    system = Path(env["SystemRoot"]).resolve(strict=True)
    env.update(PATH=f"{system / 'System32'};{system}", HOME=str(root / "home"), USERPROFILE=str(root / "home"),
               TEMP=str(root / "tmp"), TMP=str(root / "tmp"), MSEDGEDRIVER_TELEMETRY_OPTOUT="1",
               WEBVIEW2_USER_DATA_FOLDER=str(root / "webview2"), OMP_541_OWNED_WEBVIEW=str(root / "webview2"),
               OMP_541_DRIVER_SMOKE="1", TAURI_AUTOMATION="true", TAURI_WEBVIEW_AUTOMATION="true",
               HTTP_PROXY="http://127.0.0.1:9", HTTPS_PROXY="http://127.0.0.1:9", NO_PROXY="127.0.0.1,localhost,::1")
    return env


def verify_keys(rows, kinds):
    keys = [r for r in rows if r["type"] in ("keydown", "keyup")]
    require(len(keys) == len(kinds), "dom-key-count")
    for row, kind in zip(keys, kinds):
        require(row["trusted"] is True, "dom-untrusted-key")
        name, repeat = KEY[kind]
        observed = row["repeat"]
        require(row["type"] == name and type(observed) is bool and (repeat is None or observed is repeat) and
                row["key"] == row["code"] == "Enter" and
                row["location"] == 0 and not row["composing"] and not row["modifiers"], "dom-wrong-enter")
        require(row["target"] == row["active"] == "entry" and row["focused"] and
                row["prevented"] is False, "dom-wrong-target-or-default")
    return keys


def verify_pointer(rows):
    pointer = [r for r in rows if r["type"] in ("pointerdown", "pointerup", "click")]
    require([r["type"] for r in pointer] == ["pointerdown", "pointerup", "click"], "pointer-dom-count")
    require(all(r["trusted"] and r["target"] == "entry" and r["button"] == 0 and not r["prevented"] for r in pointer)
            and all(r["mouse"] for r in pointer[:2]) and [r["buttons"] for r in pointer] == [1, 0, 0]
            and pointer[-1]["detail"] > 0 and pointer[-1]["active"] == "entry" and pointer[-1]["focused"],
            "pointer-dom-unverified")
    return pointer[-1]["seq"]


def verify_boundary(rows):
    windows = [r for r in rows if r["target"] == "window" and r["type"] in ("blur", "focus")]
    require(all(r["trusted"] for r in windows), "untrusted-focus-transition")
    blur = [r["seq"] for r in windows if r["type"] == "blur" and not r["focused"]]
    focus = [r["seq"] for r in windows if r["type"] == "focus" and r["focused"]]
    require(blur and focus and max(blur) < min(focus), "no-window-focus-transition")
    return min(blur), max(focus)


def verify_change(owners, click, source, target, held):
    require(click["sent"] == 2, "pointer-send-count")
    verify_focus(owners, source, click["before"], held)
    verify_focus(owners, target, click["after"], held)


def verify_case(owners, kind, trace):
    require(kind in ("hold", "return", "outside", "outside-reacquire", "fresh"), "unknown-case")
    outside = kind == "outside"
    crossing = outside or kind == "return"
    expected = HOLD if kind in ("hold", "return", "outside") else ("down", "up")
    require([s["kind"] for s in trace["sends"]] == list(expected), "physical-enter-order")
    for s in trace["sends"]:
        side = "sink" if outside and s["kind"] == "up" else "web"
        require(s["sent"] == 1 and s["scan"] == 0x1C and s["flags"] == (10 if s["kind"] == "up" else 8),
                "physical-enter-scan")
        verify_focus(owners, side, s["before"], s["kind"] != "down")
        verify_focus(owners, side, s["after"], s["kind"] != "up")
    rows = trace["rows"]
    dom_expected = ("after-outside-down", "up") if kind == "outside-reacquire" else expected[:-1] if outside else expected
    keys = verify_keys(rows, dom_expected)
    if crossing:
        verify_change(owners, trace["away"], "web", "sink", True)
        verify_change(owners, trace["back"], "sink", "web", not outside)
        blur, focus = verify_boundary(rows)
        click = verify_pointer(rows)
        require(keys[1]["seq"] < blur < focus <= click and (outside or click < keys[-1]["seq"]),
                "event-order")
    else:
        require(not any(r["type"] in ("blur", "focus", "pointerdown", "pointerup", "click") for r in rows),
                "unexpected-focus-during-hold")
    if outside:
        verify_sink(owners, trace["sink"], trace["sends"][-1]["marker"])
    else:
        require(not trace["sink"], "unexpected-sink-key")
    return keys


def verify_reacquisition(owners, outside, reacquire, fresh=None):
    """Distinguish OS release before a new press, engine's first label, and later observed release."""
    verify_case(owners, "outside", outside)
    first = verify_case(owners, "outside-reacquire", reacquire)
    require(outside["back"]["after"] == reacquire["sends"][0]["before"], "outside-reacquire-focus-changed")
    require(outside["rows"][-1]["seq"] + 1 == first[0]["seq"] and first[0]["seq"] + 1 == first[1]["seq"],
            "outside-reacquire-gap")
    if fresh is not None:
        second = verify_case(owners, "fresh", fresh)
        require(reacquire["sends"][-1]["after"] == fresh["sends"][0]["before"], "fresh-focus-changed")
        require(first[-1]["seq"] + 1 == second[0]["seq"] and second[0]["seq"] + 1 == second[1]["seq"],
                "fresh-not-after-observed-release")
    return first[0]["repeat"]


def challenge_reacquisition(owners, outside, reacquire, fresh):
    cases = (
        ("os-not-free-before-reacquire", "key-state-or-capture", 0, lambda x: x["sends"][0]["before"].update(held=True)),
        ("no-dom-keyup", "dom-key-count", 0, lambda x: x["rows"].pop()),
        ("untrusted-dom-keyup", "dom-untrusted-key", 0, lambda x: x["rows"][-1].update(trusted=False)),
        ("outside-again", "foreground-owner", 0, lambda x: x["sends"][-1]["before"].update(owner=owners["sink"])),
        ("not-same-dom-input", "dom-wrong-target-or-default", 0, lambda x: x["rows"][-1].update(target="neighbor")),
        ("unsupported-repeat-type", "dom-wrong-enter", 0, lambda x: x["rows"][0].update(repeat=1)),
        ("fresh-before-observed-keyup", "fresh-not-after-observed-release", 1, lambda x: x["rows"][0].update(seq=0)),
        ("fresh-still-labelled-repeat", "dom-wrong-enter", 1, lambda x: x["rows"][0].update(repeat=True)),
    )
    for _, code, phase, change in cases:
        trial = [deepcopy(reacquire), deepcopy(fresh)]
        change(trial[phase])
        refused(code, lambda: verify_reacquisition(owners, outside, *trial))
    return [row[0] for row in cases]


def refused(expected, fn):
    try:
        fn()
    except ValueError as ex:
        require(str(ex) == expected, "different-negative-reason")
    else:
        raise ValueError("accepted-invalid-witness")


def challenge(owners, trace):
    # Mutations only. No input to a foreign HWND, no posting fake keyboard messages.
    cases = (
        ("wrong-sink-owner", "foreground-owner", lambda x: x["away"]["after"].update(owner=(0, 0, 0))),
        ("foreign-focus", "focus-owner", lambda x: x["back"]["after"].update(focus=(1, -1, 1))),
        ("wrong-key-recipient", "sink-receiver", lambda x: x["sink"][0].update(owner=owners["web"])),
        ("no-wm-keyup", "sink-key-count", lambda x: x["sink"].clear()),
        ("other-key-marker", "sink-not-main-enter-up", lambda x: x["sink"][0].update(marker=0)),
        ("extended-scan", "sink-not-main-enter-up", lambda x: x["sink"][0].update(bits=0xC11C0001)),
        ("held-state-lost", "key-state-or-capture", lambda x: x["sends"][1]["before"].update(held=False)),
    )
    for _, code, change in cases:
        trial = deepcopy(trace)
        change(trial)
        refused(code, lambda: verify_case(owners, "outside", trial))
    return [label for label, _, _ in cases]

class Observer:
    def __init__(self, execute):
        self.execute, self.seen = execute, []

    def read(self):
        value = self.execute("return window.__enterTrace();")
        rows = value["rows"]
        require(not value["overflow"] and len(rows) <= 96 and rows[:len(self.seen)] == self.seen and
                all(i == r["seq"] for i, r in enumerate(rows)), "observer-reset-or-overflow")
        self.seen = rows
        return value

    def quiet(self):
        n = len(self.seen)
        require(len(self.read()["rows"]) == n, "unexpected-inter-route-event")
        return n

    def after(self, start, event):
        def available():
            v = self.read()
            return v["focused"] and v["active"] == "entry" and any(r["type"] == event for r in v["rows"][start:])
        wait("missing-dom-" + event, available)
        return self.seen[start:]


def negative_controls(guard, sink, dom):
    global stage
    stage = "negative-dispatch"
    start, count = dom.quiet(), len(sink.events)
    guard.key("web", "down")
    verify_keys(dom.after(start, "keydown"), ["down"])
    begin = guard.current("web", True)
    dom.execute("""
        const entry = document.querySelector('#entry');
        for (const type of ['keydown', 'keyup']) {
          entry.dispatchEvent(new KeyboardEvent(type, {key:'Enter', code:'Enter', location:0,
              bubbles:true, cancelable:true, repeat:type === 'keydown'}));
        }
    """)
    fake = dom.after(start + 1, "keyup")
    require(len(fake) == 2 and fake[0]["type"] == "keydown" and fake[0]["repeat"] and
            fake[1]["type"] == "keyup" and all(r["trusted"] is False for r in fake), "synthetic-control-shape")
    for row, kind in zip(fake, ("repeat", "up")):
        refused("dom-untrusted-key", lambda: verify_keys([row], [kind]))
    guard.current("web", True)

    stage = "negative-dom-focus"
    start = len(dom.seen)
    dom.execute("""
        document.querySelector('#neighbor').focus();
        document.querySelector('#entry').focus();
    """)
    local = dom.after(start, "focus")
    end = guard.current("web", True)
    require(begin["focus"] == end["focus"] and any(r["type"] == "blur" and r["target"] == "entry" for r in local)
            and any(r["type"] == "focus" and r["target"] == "entry" for r in local), "local-control-shape")
    refused("no-window-focus-transition", lambda: verify_boundary(local))
    refused("foreground-owner", lambda: verify_focus(guard.owners, "sink", end, True))
    start = len(dom.seen)
    guard.key("web", "repeat")
    verify_keys(dom.after(start, "keydown"), ["repeat"])
    guard.key("web", "up")
    verify_keys(dom.after(start, "keyup"), ["repeat", "up"])
    require(count == len(sink.events), "negative-sent-key-to-sink")
    emit("WIN540_INERT_NEGATIVES_REJECTED", syntheticRepeat=True, syntheticRelease=True,
         actualHoldPreserved=True, elementOnlyBlur=True, foreignInput=False)


def case(kind, guard, sink, dom):
    global stage
    stage = kind + "-observed-down"
    start = dom.quiet()
    count = len(sink.events)
    sends = [guard.key("web", "down")]
    trace = dict(sends=sends)
    dom_kind = "after-outside-down" if kind == "outside-reacquire" else "down"
    keys = verify_keys(dom.after(start, "keydown"), [dom_kind])
    if kind == "outside-reacquire":
        emit("WIN540_FIRST_POST_SINK_PRESS", osReleasedBefore=sends[0]["before"]["held"] is False,
             domRepeat=keys[0]["repeat"], trusted=True, seq=keys[0]["seq"], productProof=False)
    if kind in ("hold", "return", "outside"):
        stage = kind + "-held-repeat"
        offset = len(dom.seen)
        sends.append(guard.key("web", "repeat"))
        dom.after(offset, "keydown")
        verify_keys(dom.seen[start:], HOLD[:2])
    if kind in ("return", "outside"):
        stage = kind + "-focus-sink"
        trace["away"] = guard.click("web", "sink", True)
        # No WebDriver calls while the sink is active. Verify a settled native interval.
        time.sleep(0.18)
        guard.current("sink", True)
        if kind == "outside":
            stage = kind + "-sink-up"
            sends.append(guard.key("sink", "up"))
            wait("missing-sink-wm-keyup", lambda: len(sink.events) > count)
            verify_sink(guard.owners, sink.events[count:], sends[-1]["marker"])
        stage = kind + "-pointer-return"
        trace["back"] = guard.click("sink", "web", kind == "return")
        recovered = dom.after(start, "click")
        verify_keys(recovered, HOLD[:2])
        verify_boundary(recovered)
        verify_pointer(recovered)
    if kind != "outside":
        stage = kind + "-web-up"
        sends.append(guard.key("web", "up"))
        dom.after(start, "keyup")
    stage = kind + "-validate"
    guard.current("web", False)
    final = dom.read()
    require(final["focused"] and final["active"] == "entry", "lost-dom-target")
    trace.update(rows=final["rows"][start:], sink=sink.events[count:])
    verify_case(guard.owners, kind, trace)
    emit("WIN540_OWNED_INPUT_ROUTE", route=kind, nativeSends=[s["kind"] for s in sends],
         osHeldBefore=[s["before"]["held"] for s in sends], osHeldAfter=[s["after"]["held"] for s in sends],
         sinkWmKeyup=len(trace["sink"]), rows=trace["rows"], productProof=False)
    return trace


def exercise(native, app, browser, alive, execute, dom):
    global stage
    stage = "owned-foreground"
    win = Win(base.bind)
    web = wait("no-owned-form", lambda: win.form(app[0], "Synthetic WebView2 readiness"))
    with Sink(win) as sink:
        owners = dict(web=web, browser=browser[0], sink=sink.owner)

        def anchors():
            alive()
            sink.check_alive()
            require(win.owner(web[0]) == web and win.IsWindowVisible(web[0]), "window-replaced")

        guard = InputGuard(win, owners, anchors, sink.check_alive)
        try:
            require(execute((HERE / "enter-observer.js").read_text(encoding="utf-8")) is True, "observer-setup")
            guard.start()
            verify_pointer(dom.after(0, "click"))
            emit("WIN540_OWNED_FOREGROUND", ownedHost=True, ownedSink=True, pointerObserved=True, productProof=False)
            case("hold", guard, sink, dom)
            negative_controls(guard, sink, dom)
            case("return", guard, sink, dom)
            outside = case("outside", guard, sink, dom)
            denied = challenge(owners, outside)
            reacquire = case("outside-reacquire", guard, sink, dom)
            first_repeat = verify_reacquisition(owners, outside, reacquire)
            emit("WIN540_SAME_VIEW_KEYUP_OBSERVED", firstPostSinkDownDomRepeat=first_repeat,
                 trusted=True, seq=reacquire["rows"][-1]["seq"], productProof=False)
            fresh = case("fresh", guard, sink, dom)
            verify_reacquisition(owners, outside, reacquire, fresh)
            emit("WIN540_NEXT_PRESS_AFTER_OBSERVED_KEYUP", domRepeat=False, trusted=True,
                 seq=fresh["rows"][0]["seq"], productProof=False)
            denied += challenge_reacquisition(owners, outside, reacquire, fresh)
            dom.quiet()
            require(len(sink.events) == 1, "late-or-duplicate-sink-key")
            emit("WIN540_MUTATIONS_REJECTED", controls=denied)
        finally:
            guard.cleanup()
            if dom.seen:
                emit("WIN540_DOM_TAIL", stage=stage, rows=dom.seen[-12:], productProof=False)
        return first_repeat, len(denied)


def run():
    global stage
    temp = base.allowed_host()
    require(os.environ.get("OMP_540_ADMITTED") == PRODUCT_TREE and len(sys.argv) == 2
            and re.fullmatch("[a-f0-9]{64}", sys.argv[1]), "identity-admission")
    root = temp / ("win540-input-" + uuid.uuid4().hex)
    root.mkdir()
    shared = sys.modules[__name__]
    host = base.checked_host(temp, sys.argv[1], shared)
    driver = (temp / "omp541-reviewed-driver" / "msedgedriver.exe").resolve(strict=True)
    require(driver.is_relative_to(temp) and driver.is_file(), "not-reviewed-driver")
    env, native = clean_env(root), base.Native()
    stage = "direct-session"
    with base.webview_session(native, driver, host, root, env, "input", shared) as (port, sid, pid, app):
        def execute(script):
            require(base.owns_local_listener(native.listeners(), port, pid), "lost-loopback-driver")
            return base.w3c(port, "POST", f"/session/{sid}/execute/sync", {"script": script, "args": []}, timeout=3)

        stage = "browser-anchor"
        scene = wait("no-host-marker", lambda: execute("""
            const p = document.getElementById('dot-proof');
            return p ? [p.textContent, p.dataset.engine, Number(p.dataset.browserPid)] : null;
        """), 6)
        require(scene[:2] == ["owned-webview-sentinel", base.EDGE] and type(scene[2]) is int, "wrong-sentinel")
        browser = wait("no-matching-browser", lambda: native.owned_browser(app[0], scene[2]))
        require(not any(owner == browser[0] and not addr.is_loopback
                        for addr, _, owner in native.listeners()), "browser-nonlocal-listener")
        with process_pins(native, pid, driver, app, host, browser) as alive:
            first_repeat, denied = exercise(native, app, browser, alive, execute, Observer(execute))
        stage = "driver-shutdown"
    emit("WIN540_SMALL_INPUT_PREFLIGHT_PASS", realWebView2=True, runtime=base.EDGE, sameOwnedHost=True,
         releaseInSink=True, trustedRepeat=True, trustedPointerRecovery=True,
         firstPostSinkDownDomRepeat=first_repeat, sameViewKeyupObserved=True, nextAfterObservedKeyupDomRepeat=False,
         negativeControls=denied + 4,
         productProof=False, cargoBuilt=False, nativePty=False, manualInput=False)


if __name__ == "__main__":
    try:
        run()
    except Exception as error:
        code = str(error) if isinstance(error, ValueError) and re.fullmatch("[a-z0-9-]{1,72}", str(error)) else type(error).__name__
        emit("WIN540_PREFLIGHT_INCOMPLETE", stage=stage, code=code, productProof=False)
        raise SystemExit(24)
