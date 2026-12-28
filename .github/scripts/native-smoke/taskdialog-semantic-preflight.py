"""Standalone, hosted-only synthetic TaskDialog label and semantic Cancel preflight.

Uses the exact previously exercised Wd6 synthetic child. No product build,
history, product process, pointer, key, desktop capture, or external call.
A separate module records only owned synthetic label diagnostics and PNG.
"""
import ctypes
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from dataclasses import dataclass
import taskdialog_label_probe as label_probe

HELPER_SHA = "9a5f3950135f6a4021eb404484c5e734acc0a97536b6bff6df142758fbe4f6bf"
IDCANCEL = 2
IDOK = 1
TDM_CLICK_BUTTON = 1126
PHASES = ("admit", "child-launch", "owner-discovery", "uia-enumeration", "uia-identity",
          "uia-hit", "negative-controls", "revalidate", "semantic-send", "dialog-close",
          "child-result", "complete")
FAILURES = frozenset(("hosted-only", "helper-sha", "dependency-pin", "child-identity",
    "owner-cardinality", "dialog-owner", "dialog-geometry", "uia-cardinality", "uia-runtime-id",
    "uia-owner", "uia-ancestry", "uia-rect", "uia-hit", "semantic-target", "semantic-id",
    "semantic-role", "semantic-stale", "negative-control", "semantic-send", "dialog-close",
    "child-result", "worker-timeout", "worker-protocol", "cleanup", "native-api"))
COUNT_KEYS = ("buttonCount", "cancelNameCount", "okNameCount", "cancelEligibleCount",
              "okEligibleCount", "legacyId2Count")
FLAG_KEYS = ("dialogOwned", "rootUiaOwned", "cancelUiaOwned", "okUiaOwned", "distinctRuntime",
             "rectsInside", "cancelNativeHit", "okNativeHit", "cancelUiaHit", "okUiaHit",
             "wrongTargetRejected", "okIdRejected", "okRoleRejected", "revalidated",
             "sendAttempted", "sendReturned", "dialogClosed")


def check(ok, code):
    if not ok:
        raise RuntimeError(code)


def fail_code(error):
    return str(error) if isinstance(error, RuntimeError) and str(error) in FAILURES else "native-api"


def hosted():
    check(sys.platform == "win32" and os.environ.get("GITHUB_ACTIONS") == "true" and
          os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted" and os.environ.get("RUNNER_OS") == "Windows" and
          os.environ.get("RUNNER_ARCH") == "X64" and os.environ.get("GITHUB_REPOSITORY") == "Omnividente/omp-desktop",
          "hosted-only")


def load_helper(path):
    path = Path(path).resolve(strict=True)
    check(hashlib.sha256(path.read_bytes()).hexdigest() == HELPER_SHA, "helper-sha")
    spec = importlib.util.spec_from_file_location("verified_wd6_child", path)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return path, m


@dataclass(frozen=True)
class Proof:
    hwnd: int
    root: tuple
    cancel: tuple
    ok: tuple
    cancel_rect: tuple
    ok_rect: tuple


def runtime(info):
    ids = info.runtime_id
    check(isinstance(ids, (tuple, list)) and 0 < len(ids) <= 64 and
          all(type(v) is int for v in ids), "uia-runtime-id")
    return tuple(ids)


def belongs(info, wanted, pid):
    seen = set()
    for _ in range(16):
        if info is None or info.process_id != pid:
            return False
        key = runtime(info)
        if key == wanted:
            return True
        if key in seen:
            return False
        seen.add(key)
        info = info.parent
    return False


def inside(a, b):
    return a[0] >= b[0] and a[1] >= b[1] and a[2] <= b[2] and a[3] <= b[3] and a[2] > a[0] and a[3] > a[1]


def overlaps(a, b):
    return max(a[0], b[0]) < min(a[2], b[2]) and max(a[1], b[1]) < min(a[3], b[3])


def center(r):
    return ((r[0] + r[2]) // 2, (r[1] + r[3]) // 2)


def proof_from_uia(h, pid, bounds, guard, desktop, gui, con, process, counts, flags, phase):
    for key in FLAG_KEYS[:10]:
        flags[key] = False
    counts.update(dict.fromkeys(COUNT_KEYS, 0))
    guard()
    flags["dialogOwned"] = True
    phase("uia-enumeration")
    dialog = desktop.window(handle=h).wrapper_object()
    root = dialog.element_info
    check(root.handle == h and root.process_id == pid, "uia-owner")
    root_id = runtime(root)
    flags["rootUiaOwned"] = True
    buttons = dialog.descendants(control_type="Button")
    check(len(buttons) <= 64, "uia-cardinality")
    counts.update(dict.fromkeys(COUNT_KEYS, 0))
    counts["buttonCount"] = len(buttons)
    cancels, oks = [], []
    for button in buttons:
        info = button.element_info
        name = info.name
        counts["legacyId2Count"] += int(info.automation_id == "2")
        if name not in ("Cancel", "OK"):
            continue
        key = "cancel" if name == "Cancel" else "ok"
        counts[key + "NameCount"] += 1
        if button.is_visible() and button.is_enabled():
            counts[key + "EligibleCount"] += 1
            (cancels if key == "cancel" else oks).append(button)
    # No ambiguous duplicate, hidden twin or case-insensitive/fuzzy match.
    check(counts["cancelNameCount"] == counts["okNameCount"] == 1 and
          len(cancels) == len(oks) == 1, "uia-cardinality")
    phase("uia-identity")
    identities, rects = [], []
    for key, button in (("cancel", cancels[0]), ("ok", oks[0])):
        info = button.element_info
        ident = runtime(info)
        check(info.control_type == "Button" and info.process_id == pid and ident != root_id, "uia-owner")
        check(belongs(info, root_id, pid), "uia-ancestry")
        # A virtual UIA node may legitimately expose HWND=0 or its provider
        # host HWND. If nonzero, it must belong to this exact dialog and pid.
        handle = info.handle
        check(not handle or gui.IsWindow(handle) and gui.GetAncestor(handle, con.GA_ROOT) == h and
              process.GetWindowThreadProcessId(handle)[1] == pid, "uia-owner")
        flags[key + "UiaOwned"] = True
        r = button.rectangle()
        rect = (r.left, r.top, r.right, r.bottom)
        check(all(type(v) is int for v in rect) and inside(rect, bounds), "uia-rect")
        identities.append(ident);rects.append(rect)
    check(identities[0] != identities[1], "uia-runtime-id")
    flags["distinctRuntime"] = True
    check(not overlaps(rects[0], rects[1]), "uia-rect")
    flags["rectsInside"] = True
    phase("uia-hit")
    for key, ident, rect in zip(("cancel", "ok"), identities, rects):
        pt = center(rect)
        hit = gui.WindowFromPoint(pt)
        check(hit and gui.GetAncestor(hit, con.GA_ROOT) == h and
              process.GetWindowThreadProcessId(hit)[1] == pid, "uia-hit")
        flags[key + "NativeHit"] = True
        hit_info = desktop.from_point(*pt).element_info
        check(belongs(hit_info, ident, pid), "uia-hit")
        flags[key + "UiaHit"] = True
    guard()
    return Proof(h, root_id, identities[0], identities[1], rects[0], rects[1])


def checked_semantic_cancel(proof, target, button_id, runtime_id, refresh, guard, dispatch):
    # Negative cases are rejected BEFORE refreshing, selecting or messaging
    # any other window/control. Only the exact current Cancel proof can send.
    check(target == proof.hwnd, "semantic-target")
    check(type(button_id) is int and button_id == IDCANCEL, "semantic-id")
    check(runtime_id == proof.cancel and proof.cancel != proof.ok, "semantic-role")
    check(refresh() == proof, "semantic-stale")
    guard()
    return dispatch(target, TDM_CLICK_BUTTON, IDCANCEL, 0)


def worker(helper, request, emit):
    report = {"kind": "result", "ok": False, "phase": "admit", "failure": None,
              "counts": dict.fromkeys(COUNT_KEYS, 0), "flags": dict.fromkeys(FLAG_KEYS, False),
              "dispatchCount": 0}
    def phase(value):
        report["phase"] = value
        emit({"kind": "phase", "phase": value})
    try:
        hosted()
        _, native = load_helper(helper)
        from importlib.metadata import version
        check(version("pywin32") == "312" and version("pywinauto") == "0.6.9", "dependency-pin")
        check(type(request) is dict and set(request) == {"pid", "started"} and
              type(request["pid"]) is int and request["pid"] > 0 and
              type(request["started"]) in (int, float), "child-identity")
        pid = request["pid"]
        import psutil
        import win32gui as gui, win32api, win32con as con, win32process as process
        physical = native.windows_user32()
        native.windows_physical_dpi(physical)
        # Bind the existing exact User32 function signature. No GetDlgItem
        # invocation: TDM_CLICK_BUTTON addresses the dialog semantically.
        u = native.windows_cancel_user32()
        from pywinauto import Desktop
        desktop = Desktop(backend="uia")
        def exact_process():
            p = psutil.Process(pid)
            check(p.ppid() == os.getppid() and Path(p.exe()).resolve() == Path(sys.executable).resolve() and
                  p.create_time() == request["started"], "child-identity")
        def exact_owner():
            exact_process()
            rows = []
            def collect(h, _):
                if process.GetWindowThreadProcessId(h)[1] == pid and gui.GetWindowText(h) == native.SMOKE_OWNER:
                    rows.append(h)
                return True
            gui.EnumWindows(collect, None)
            check(len(rows) <= 1, "owner-cardinality")
            if not rows:
                return None
            h = rows[0]
            check(gui.IsWindowVisible(h) and gui.GetAncestor(h, con.GA_ROOT) == h, "dialog-owner")
            return h
        phase("owner-discovery")
        parent = native.wait(exact_owner, "dialog-owner")
        def current_dialog():
            check(exact_owner() == parent, "dialog-owner")
            h = gui.GetForegroundWindow()
            if not h or h == parent or process.GetWindowThreadProcessId(h)[1] != pid:
                return None
            check(gui.GetWindowText(h) == native.SMOKE_TITLE and gui.GetClassName(h) == "#32770" and
                  gui.IsWindowVisible(h) and gui.GetAncestor(h, con.GA_ROOTOWNER) == parent, "dialog-owner")
            return h
        h = native.wait(current_dialog, "dialog-owner")
        bounds = tuple(gui.GetWindowRect(h))
        check(inside(bounds, (0, 0, win32api.GetSystemMetrics(0), win32api.GetSystemMetrics(1))), "dialog-geometry")
        def guard():
            check(current_dialog() == h and tuple(gui.GetWindowRect(h)) == bounds, "dialog-owner")
        def refresh():
            return proof_from_uia(h, pid, bounds, guard, desktop, gui, con, process,
                                  report["counts"], report["flags"], phase)
        proof = refresh()
        label_probe.inspect(native,h,pid,bounds,guard,desktop,gui,con,process,u,proof,belongs)
        # The only sender is hard-coded to the documented pointer-free task
        # dialog message and correct ID; the guard receives no arbitrary command.
        def dispatch(target, msg, wparam, lparam):
            check(target == h and msg == TDM_CLICK_BUTTON and wparam == IDCANCEL and lparam == 0 and
                  report["dispatchCount"] == 0, "semantic-send")
            guard()
            report["phase"] = "semantic-send"
            report["dispatchCount"] += 1
            report["flags"]["sendAttempted"] = True
            result = ctypes.c_size_t()
            check(u.SendMessageTimeoutW(h, TDM_CLICK_BUTTON, IDCANCEL, 0, 2, 2000, ctypes.byref(result)),
                  "semantic-send")
            report["flags"]["sendReturned"] = True
        phase("negative-controls")
        for target, button, ident, expected, flag in (
            (parent, IDCANCEL, proof.cancel, "semantic-target", "wrongTargetRejected"),
            (h, IDOK, proof.cancel, "semantic-id", "okIdRejected"),
            (h, IDCANCEL, proof.ok, "semantic-role", "okRoleRejected")):
            try:
                checked_semantic_cancel(proof, target, button, ident, refresh, guard, dispatch)
                raise RuntimeError("negative-control")
            except RuntimeError as err:
                check(str(err) == expected and report["dispatchCount"] == 0, "negative-control")
                report["flags"][flag] = True
                guard()
        phase("revalidate")
        # No additional UIA query or progress write between the final proof,
        # exact foreground check and the sole semantic dispatch.
        def refresh_final():
            result = proof_from_uia(h, pid, bounds, guard, desktop, gui, con, process,
                                    report["counts"], report["flags"], lambda p: report.__setitem__("phase", p))
            report["flags"]["revalidated"] = result == proof
            return result
        checked_semantic_cancel(proof, h, IDCANCEL, proof.cancel, refresh_final, guard, dispatch)
        phase("dialog-close")
        native.wait(lambda: not gui.IsWindow(h) or not gui.IsWindowVisible(h), "dialog-close")
        report["flags"]["dialogClosed"] = True
        report["phase"] = "complete"
        report["ok"] = True
    except Exception as error:
        report["failure"] = fail_code(error)
    emit(report)
    return 0 if report["ok"] else 1


def worker_output(value):
    """No arbitrary Windows/UIA strings or raw handles reach final receipt."""
    r = value
    check(type(r) is dict and set(r) == {"kind", "ok", "phase", "failure", "counts", "flags", "dispatchCount"} and
          r["kind"] == "result" and type(r["ok"]) is bool and r["phase"] in PHASES and
          (r["failure"] is None or r["failure"] in FAILURES) and type(r["dispatchCount"]) is int and
          r["dispatchCount"] in (0, 1) and type(r["counts"]) is dict and set(r["counts"]) == set(COUNT_KEYS) and
          all(type(v) is int and 0 <= v <= 64 for v in r["counts"].values()) and
          type(r["flags"]) is dict and set(r["flags"]) == set(FLAG_KEYS) and all(type(v) is bool for v in r["flags"].values()),
          "worker-protocol")
    if r["ok"]:
        check(r["phase"] == "complete" and r["failure"] is None and r["dispatchCount"] == 1 and
              all(r["flags"].values()) and all(r["counts"][k] == 1 for k in
                ("cancelNameCount", "okNameCount", "cancelEligibleCount", "okEligibleCount")), "worker-protocol")
    return r


def parse_worker(raw, allow_partial=False):
    check(len(raw) <= 16384, "worker-protocol")
    phase, result = "admit", None
    for line in raw.splitlines():
        try:
            q = json.loads(line)
        except (ValueError, UnicodeError):
            if allow_partial:
                break
            raise RuntimeError("worker-protocol")
        check(type(q) is dict, "worker-protocol")
        if q.get("kind") == "phase" and set(q) == {"kind", "phase"} and q["phase"] in PHASES and result is None:
            phase = q["phase"]
        elif q.get("kind") == "result" and result is None:
            result = worker_output(q)
        else:
            raise RuntimeError("worker-protocol")
    check(result is not None or allow_partial, "worker-protocol")
    return phase, result


def preflight(helper):
    report = {"ok": False, "phase": "admit", "failure": None, "workerPhase": None, "worker": None,
              "childReturnedIdCancel": False, "childCleanup": False}
    child = None
    try:
        hosted()
        helper, native = load_helper(helper)
        from importlib.metadata import version
        check(version("pywin32") == "312" and version("pywinauto") == "0.6.9", "dependency-pin")
        import psutil
        report["phase"] = "child-launch"
        child = subprocess.Popen([sys.executable, str(Path(label_probe.__file__).resolve()), "--child", str(helper)],
            env=label_probe.child_environment(), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
        request = json.dumps({"pid": child.pid, "started": psutil.Process(child.pid).create_time()}).encode()
        # Own worker is process-bounded. If a UIA COM call hangs, subprocess.run
        # kills and waits for that worker; finally kills only the synthetic child.
        report["phase"] = "owner-discovery"
        try:
            reply = subprocess.run([sys.executable, str(Path(__file__).resolve()), "--worker", str(helper)],
                input=request, env=label_probe.child_environment(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=50,
                creationflags=subprocess.CREATE_NO_WINDOW)
        except subprocess.TimeoutExpired as e:
            if e.output:
                try:
                    report["workerPhase"], report["worker"] = parse_worker(e.output, True)
                except Exception:
                    pass
            raise RuntimeError("worker-timeout")
        report["workerPhase"], report["worker"] = parse_worker(reply.stdout)
        w = report["worker"]
        check(reply.returncode in (0, 1) and w["ok"] == (reply.returncode == 0), "worker-protocol")
        if not w["ok"]:
            report["phase"] = w["phase"]
            raise RuntimeError(w["failure"] or "worker-protocol")
        report["phase"] = "child-result"
        out, _ = child.communicate(timeout=5)
        check(len(out) <= 1024, "child-result")
        q = json.loads(out)
        keys = {"ok", "phase", "v6", "returnedIdCancel", "ownerCleaned", "failure"}
        check(type(q) is dict and set(q) == keys and child.returncode == 0 and q["phase"] == "complete" and
              q["failure"] is None and all(q[k] is True for k in ("ok", "v6", "returnedIdCancel", "ownerCleaned")),
              "child-result")
        report["childReturnedIdCancel"] = True
        report["phase"] = "complete"
        report["ok"] = True
    except Exception as error:
        report["failure"] = fail_code(error)
    finally:
        if child is not None:
            try:
                if child.poll() is None:
                    child.kill(); child.communicate(timeout=3)
                report["childCleanup"] = child.poll() is not None
                check(report["childCleanup"], "cleanup")
            except Exception:
                report["failure"] = "cleanup"; report["ok"] = False
        print(json.dumps(report), flush=True)
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--worker":
        # Internal hosted worker reads only fixed synthetic child identity.
        try:
            raw = sys.stdin.buffer.read(1025)
            check(len(raw) <= 1024, "child-identity")
            request = json.loads(raw)
        except Exception:
            sys.exit(1)
        sys.exit(worker(sys.argv[2], request, lambda r: print(json.dumps(r), flush=True)))
    if len(sys.argv) != 2:
        sys.exit(1)
    sys.exit(preflight(sys.argv[1]))
