#!/usr/bin/env python3
"""Stock WebKitGTK diagnostic only: six controlled, owned X11 keyboard cases."""
import json
import os
import selectors
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
H = "e3c99ba25f8bf8e506f641147bbbdd30b834e23e"
T = "c05ef9355966a756a9482a17951fef7da13b518f"
REF = "refs/heads/dot/proof-terminal-copy-gtk-keyboard-r4-once"
ENGINE = "2.52.6"
PACKAGE = "2.52.6-0ubuntu0.24.04.2"
VARIANTS = [
    "reverse-implicit-dynamic",
    "reverse-explicit-dynamic",
    "reverse-implicit-group-plain",
    "reverse-implicit-static",
    "forward-implicit-dynamic",
    "forward-explicit-dynamic",
]


class ProbeError(Exception):
    pass


def require(condition, code):
    if not condition:
        raise ProbeError(code)


def cmd(*args):
    return subprocess.check_output(args, text=True, timeout=5,
                                   stderr=subprocess.DEVNULL).strip()


def x(*args):
    return cmd("/usr/bin/xdotool", *map(str, args))


def image():
    pkg = cmd("dpkg-query", "-W", "-f=${Version}", "libwebkit2gtk-4.1-0")
    gtk = cmd("dpkg-query", "-W", "-f=${Version}", "libgtk-3-0t64")
    require(pkg == PACKAGE, "webkit-package-version")
    return {"webkitPackage": pkg, "gtkPackage": gtk}


def keyboard_route(events, forward, starting):
    """Prove delivered physical keys independently of their DOM key mapping."""
    keys = [ev for ev in events if ev["type"] in ("keydown", "keyup")]
    expected = ([("keydown", "Tab"), ("keyup", "Tab")] if forward else
                [("keydown", "ShiftLeft"), ("keydown", "Tab"),
                 ("keyup", "Tab"), ("keyup", "ShiftLeft")])
    require([(ev["type"], ev.get("code")) for ev in keys] == expected,
            "trusted-balanced-key-order")
    require(all(ev["trusted"] is True and ev["repeat"] is False
                and all(ev[modifier] is False for modifier in ("alt", "ctrl", "meta"))
                for ev in keys), "trusted-balanced-key-modifiers")
    require(all(a["time"] <= b["time"] for a, b in zip(keys, keys[1:])),
            "trusted-balanced-key-time")
    if forward:
        require(all(ev["key"] == "Tab" and ev["shift"] is False for ev in keys)
                and keys[0]["target"] == starting, "trusted-forward-route")
        tab_down, tab_up = keys
    else:
        shift_down, tab_down, tab_up, shift_up = keys
        require(shift_down["key"] == shift_up["key"] == "Shift"
                and shift_down["target"] == tab_down["target"] == starting
                and shift_down["shift"] is True
                and tab_down["shift"] is tab_up["shift"] is True,
                "trusted-reverse-held-shift")
        # A non-Tab semantic key is evidence, not a transport failure. Require
        # real Tab physical code, trusted events, balanced order and modifier
        # state, then report the engine's exact semantic mapping separately.
        require(all(isinstance(ev["key"], str) and ev["key"] for ev in (tab_down, tab_up)),
                "trusted-reverse-semantic-key")
    return {"physicalSequence": [[ev["type"], ev["code"]] for ev in keys],
            "semanticTabDown": tab_down["key"], "semanticTabUp": tab_up["key"],
            "trustedBalanced": True, "startingTarget": starting,
            "shiftHeldThroughTabUp": tab_up["shift"]}


def run(variant):
    child = subprocess.Popen(
        [sys.executable, str(HERE / "focus-probe.py"), variant],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        bufsize=0,
    )
    sel = selectors.DefaultSelector()
    sel.register(child.stdout, selectors.EVENT_READ)
    buf = b""
    receipts = []
    serial = 1
    result = {"variant": variant, "status": "incomplete", "diagnosticOnly": True}

    def await_record(predicate, seconds=8):
        nonlocal buf, serial
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            while b"\n" in buf:
                line, buf = buf.split(b"\n", 1)
                require(len(line) <= 65536, "receipt-line-size")
                if not line:
                    continue
                record = json.loads(line)
                require(isinstance(record, dict), "receipt-shape")
                receipts.append(record)
                require(len(receipts) <= 50, "receipt-count")
                if record.get("status") == "transport-error":
                    raise ProbeError("transport-error")
                if "milestone" in record:
                    require(type(record.get("serial")) is int and record["serial"] == serial
                            and record.get("variant") == variant, "receipt-sequence")
                    serial += 1
                if predicate(record):
                    return record
            for _key, _events in sel.select(max(0, deadline - time.monotonic())):
                raw = os.read(child.stdout.fileno(), 65536)
                require(raw, "child-closed")
                buf += raw
                require(len(buf) <= 131072, "receipt-buffer-size")
        raise ProbeError("bounded-receipt-timeout")

    try:
        engine = await_record(lambda value: value.get("status") == "engine")
        require(engine == {"status": "engine", "variant": variant, "engine": ENGINE,
                           "enableTabsToLinks": engine.get("enableTabsToLinks"),
                           "pid": child.pid, "ephemeral": True, "transport": "script-message-gbytes"}
                and type(engine["enableTabsToLinks"]) is bool, "engine-receipt")
        result["engine"] = engine
        ready = await_record(lambda value: value.get("milestone") == "ready")
        require(ready["dpr"] == 1 and ready["uri"] == "about:blank", "stock-view-identity")

        # Verify the exact owned stock Python process, loaded GUI libraries,
        # and visible X11 window. Never send input to an arbitrary focus owner.
        proc = Path("/proc") / str(child.pid)
        require((proc / "exe").resolve() == Path(sys.executable).resolve(), "process-exe")
        argv = (proc / "cmdline").read_bytes().split(b"\0")
        require(argv[:3] == [os.fsencode(sys.executable), os.fsencode(HERE / "focus-probe.py"),
                             os.fsencode(variant)], "process-command")
        maps = (proc / "maps").read_text()
        require("libwebkit2gtk-4.1.so." in maps and "libgtk-3.so." in maps, "gui-library")
        window = x("search", "--onlyvisible", "--pid", child.pid, "--name", "^OMP Copy Focus Probe$")
        require(window.isdecimal() and x("getwindowpid", window) == str(child.pid), "window-owner")
        result["owner"] = {"pid": child.pid, "xid": window, "python": True,
                           "command": True, "gtkWebKit": True}
        x("windowactivate", "--sync", window)

        def own_focus():
            require(x("getwindowpid", window) == str(child.pid)
                    and x("getwindowfocus") == window, "window-focus-owner")

        own_focus()
        forward = variant.startswith("forward")
        starting = "prior" if forward else "mark"
        rect = ready[starting]
        require(rect["w"] > 0 and rect["h"] > 0 and rect["hit"], "starting-geometry")
        x("mousemove", "--window", window, round(rect["x"] + rect["w"] / 2),
          round(rect["y"] + rect["h"] / 2), "click", 1)
        clicked = await_record(lambda value: value.get("milestone") == "click-settled")
        clicks = [ev for ev in clicked["events"] if ev["type"] == "click"]
        require(clicks and clicks[-1]["trusted"] and clicks[-1]["target"] == starting,
                "trusted-starting-click")
        result["clicked"] = clicked
        if clicked["active"] != starting or not clicked["focus"]:
            # Genuine stock click-policy evidence, but no traversal claimed.
            result["startingFocusEstablished"] = False
            raise ProbeError("starting-focus-not-established")
        result["startingFocusEstablished"] = True
        if "static" in variant:
            require(clicked["copy"] is not None and clicked["armTarget"] is None
                    and clicked["insertAt"] <= clicks[-1]["time"], "static-before-click")
            pre = clicked
        else:
            require(clicked["copy"] is None and clicked["armTarget"] == starting
                    and type(clicked["armedAt"]) in (int, float)
                    and clicked["insertAt"] is None and clicked["hoverAt"] is None,
                    "dynamic-absent-after-trusted-click")
            own_focus()
            screen = clicked["screen"]
            x("mousemove", "--window", window, round(screen["x"] + 100),
              round(screen["y"] + 130))
            pre = await_record(lambda value: value.get("milestone") == "copy-inserted")
            require(pre["hoverTrusted"] is True and pre["armTarget"] == starting
                    and pre["armedAt"] == clicked["armedAt"]
                    and pre["hoverAt"] >= pre["armedAt"]
                    and pre["insertAt"] - pre["hoverAt"] >= 180,
                    "trusted-post-click-dwell")
        result["pre"] = pre
        require(pre["active"] == starting and pre["focus"] and pre["copy"]["connected"]
                and pre["copy"]["hit"] and pre["copy"]["w"] == 30
                and pre["copy"]["h"] == 20 and pre["copy"]["tabIndex"] == 0,
                "pre-key-focus-geometry")
        require(pre["copy"]["tabAttr"] == ("0" if "explicit" in variant else None)
                and pre["group"]["tabAttr"] == (None if "group-plain" in variant else "-1"),
                "variant-attributes")
        own_focus()
        if forward:
            x("key", "Tab")
        else:
            # One X11 chain from the verified owned window. Unlike the prior
            # chord helper, release Tab while Shift is still physically held;
            # only then release Shift. The DOM trace must independently prove it.
            x("keydown", "Shift_L", "sleep", "0.08", "keydown", "Tab",
              "sleep", "0.08", "keyup", "Tab", "sleep", "0.08", "keyup", "Shift_L")
        last_key = "Tab" if forward else "Shift"
        final = await_record(lambda value: value.get("milestone") == "keyup-settled"
                             and value["events"]
                             and value["events"][-1].get("type") == "keyup-settled"
                             and value["events"][-1].get("key") == last_key)
        result["final"] = final
        events = final["events"]
        result["keyboard"] = keyboard_route(events, forward, starting)
        result["copyFocusBriefly"] = any(ev["type"] == "focusin" and ev["target"] == "copy"
                                        for ev in events)
        result["domCopyFocusRetained"] = (final["active"] == "copy"
                                          and final["copy"]["connected"])
        result["windowFocusRetained"] = x("getwindowfocus") == window
        result["copyFocusRetained"] = (result["domCopyFocusRetained"]
                                      and final["focus"] is True
                                      and result["windowFocusRetained"])
        result["status"] = "observed"
    except ProbeError as error:
        result["code"] = str(error)
        result["recentReceipts"] = receipts[-2:]
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        result["code"] = type(error).__name__
        result["recentReceipts"] = receipts[-2:]
    finally:
        sel.close()
        child.terminate()
        try:
            child.wait(timeout=3)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait(timeout=3)
    return result


def checkpoint(path, receipt):
    raw = json.dumps(receipt, ensure_ascii=False, indent=2) + "\n"
    require(len(raw.encode()) <= 500000, "receipt-size")
    partial = path.with_suffix(".new")
    partial.write_text(raw, encoding="utf-8")
    partial.replace(path)


if __name__ == "__main__":
    env = os.environ
    require(len(sys.argv) == 1 and not sys.flags.optimize, "probe-arguments")
    require(env.get("GITHUB_REPOSITORY") == "Omnividente/omp-desktop"
            and env.get("GITHUB_EVENT_NAME") == "push" and env.get("GITHUB_REF") == REF
            and env.get("GITHUB_RUN_ATTEMPT") == "1"
            and env.get("RUNNER_ENVIRONMENT") == "github-hosted"
            and env.get("RUNNER_ARCH") == "X64" and env.get("RUNNER_OS") == "Linux"
            and env.get("SOURCE_SHA") == H and env.get("SOURCE_TREE") == T,
            "hosted-one-shot")
    temp = Path(env["RUNNER_TEMP"]).resolve()
    path = temp / "gtk-copy-focus-evidence" / "gtk-copy-focus.json"
    require(path.parent.is_dir() and not path.exists(), "receipt-destination")
    receipt = {"source": H, "tree": T, "witness": env["GITHUB_SHA"],
               "run": env["GITHUB_RUN_ID"], "attempt": 1, "os": "Linux",
               "diagnosticOnly": True, "productTest": False, "status": "running",
               "stock": image(), "variants": []}
    checkpoint(path, receipt)
    for variant in VARIANTS:
        receipt["variants"].append(run(variant))
        checkpoint(path, receipt)
    complete = all(value["status"] == "observed" for value in receipt["variants"])
    receipt["status"] = "diagnostic-complete" if complete else "diagnostic-incomplete"
    checkpoint(path, receipt)
    print(json.dumps({"status": receipt["status"],
                      "outcomes": [{"variant": value["variant"], "status": value["status"],
                                    "copyFocusRetained": value.get("copyFocusRetained"),
                                    "semanticTabDown": value.get("keyboard", {}).get("semanticTabDown"),
                                    "semanticTabUp": value.get("keyboard", {}).get("semanticTabUp"),
                                    "code": value.get("code")}
                                   for value in receipt["variants"]]}, indent=2))
    raise SystemExit(0 if complete else 1)
