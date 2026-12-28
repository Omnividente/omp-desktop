#!/usr/bin/env python3
"""One fail-closed X11 press/release in a disposable, owned native witness.

No DOM input, no arbitrary display/point search, no retries. Xlib/XTst are the
stock runtime libraries already needed by xdotool. The independent JS receipt
rechecks the bounded evidence; the helper also validates it BEFORE any input.
"""
import ctypes as C
import json
import math
import os
import re
import sys
import stat
import time

MAX_CHAIN = 16
GRAB_MS = 500
SETTLE_MS = 500
SETTLE_SAMPLES = 12
POLL_MS = 40
BUTTON1_MASK = 256
EXPECTED_KEYS = ("window", "pid", "x", "y", "width", "height",
                 "xdotoolWindow", "rootX", "rootY", "screen",
                 "xdotoolFocus", "xdotoolRawFocus", "xdotoolOwner")
POINTER_KEYS = ("window", "root", "child", "sameScreen", "rootX", "rootY",
                "x", "y", "mask")


class Refused(Exception):
    pass


def need(value, code):
    if not value:
        raise Refused(code)


def uint(value, maximum=0xffffffff):
    return type(value) is int and 0 <= value <= maximum


def xid(value):
    return uint(value) and value > 0


def sint(value):
    return type(value) is int and -32768 <= value <= 32767


def keys(value, names):
    return type(value) is dict and set(value) == set(names)


def validate_expected(e):
    need(keys(e, EXPECTED_KEYS), "expected-shape")
    need(xid(e["window"]) and xid(e["xdotoolWindow"]) and xid(e["pid"]),
         "expected-owner")
    need(all(uint(e[k], 8192) for k in ("x", "y", "width", "height",
                                        "rootX", "rootY", "screen")), "expected-coordinates")
    need(xid(e["xdotoolFocus"]) and xid(e["xdotoolRawFocus"]) and e["xdotoolRawFocus"] > 1
         and xid(e["xdotoolOwner"]) and e["xdotoolFocus"] == e["window"]
         and e["xdotoolOwner"] == e["pid"], "expected-focus-owner")
    need(e["screen"] == 0 and 0 <= e["x"] < e["width"] and
         0 <= e["y"] < e["height"], "expected-bounds")


def validate_pointer(p, e, root, pending=False):
    need(keys(p, POINTER_KEYS), "pointer-shape")
    need(xid(p["window"]) and uint(p["child"]) and xid(p["root"]) and p["root"] == root
         and p["sameScreen"] is True, "pointer-root")
    need(type(p["rootX"]) is int and type(p["rootY"]) is int
         and (p["rootX"], p["rootY"]) == (e["rootX"], e["rootY"]),
         "pointer-coordinates")
    need(sint(p["x"]) and sint(p["y"]) and type(p["mask"]) is int
         and p["mask"] in ((0, BUTTON1_MASK) if pending else (0,)), "pointer-mask")


def validate_transition(s, pre):
    """A phase sample may show ONLY the in-flight Button1, never any drift."""
    need(keys(s, ("client", "root", "focus", "owner")), "transition-shape")
    e, root = pre["expected"], pre["root"]
    for name, old in (("client", pre["client"]), ("root", pre["chain"][0])):
        point = s[name]
        validate_pointer(point, e, root, pending=True)
        need(all(point[k] == old[k] for k in POINTER_KEYS if k != "mask"),
             "transition-pointer")
    owner = s["owner"]
    need(keys(owner, ("value", "type", "format", "items", "remaining"))
         and all(uint(owner[k]) for k in owner) and owner == pre["owner"], "transition-owner")
    need(type(s["focus"]) is int and s["focus"] == pre["focus"], "transition-focus")
    return s["client"]["mask"] == 0 and s["root"]["mask"] == 0


def validate_focus(p, e, owner_row):
    """Only direct owned focus or the source-backed GTK3 focus child, not any descendant."""
    raw, child, root = p["focus"], p["focusChild"], p["root"]
    need(xid(raw) and raw > 1 and raw != root and raw == e["xdotoolRawFocus"],
         "client-focus")
    if raw == e["window"]:
        need(child is None, "focus-self-shape")
        return
    need(raw not in {row["window"] for row in p["chain"]}, "focus-child-pointer-overlap")
    need(keys(child, ("tree", "clientTree", "property", "geometry")), "focus-child-shape")
    tree, parent = child["tree"], child["clientTree"]
    need(keys(tree, ("treeRoot", "parent")) and type(tree["treeRoot"]) is int
         and type(tree["parent"]) is int and tree == {"treeRoot": root, "parent": e["window"]},
         "focus-child-parent")
    need(keys(parent, ("treeRoot", "parent", "childListed")) and
         type(parent["treeRoot"]) is int and type(parent["parent"]) is int
         and parent["treeRoot"] == root and parent["parent"] == owner_row["parent"]
         and parent["childListed"] is True, "focus-child-listed")
    prop, g = child["property"], child["geometry"]
    need(keys(prop, ("value", "type", "format", "items", "remaining"))
         and all(uint(prop[k]) for k in prop)
         and prop == {"value": raw, "type": 33, "format": 32, "items": 1, "remaining": 0},
         "focus-child-property")
    # GTK3 creates its mapped keyboard-focus InputOnly child at (-1,-1),
    # 1x1, border=depth=0. XGetGeometry supports InputOnly windows. An arbitrary
    # embedded child, input overlay, or a guessed adjacent XID is not accepted.
    need(keys(g, ("root", "x", "y", "width", "height", "border", "depth"))
         and all(type(g[k]) is int for k in g)
         and g == {"root": root, "x": -1, "y": -1, "width": 1, "height": 1,
                   "border": 0, "depth": 0}, "focus-child-geometry")


def validate_prepress(p, expected):
    """Pure fail-closed gate, used on the actual live readback before injection."""
    validate_expected(expected)
    need(keys(p, ("expected", "root", "screen", "screens", "chain", "client",
                  "geometry", "origin", "point", "reverse", "owner", "focus",
                  "buttonMap", "xtest", "focusChild")), "proof-shape")
    validate_expected(p["expected"])
    need(p["expected"] == expected and keys(p["expected"], EXPECTED_KEYS),
         "expected-mismatch")
    root, chain = p["root"], p["chain"]
    need(xid(root) and type(p["screen"]) is int and p["screen"] == 0 and
         type(p["screens"]) is int and p["screens"] == 1, "wrong-screen")
    need(type(chain) is list and 2 <= len(chain) <= MAX_CHAIN, "chain-depth")
    known = set()
    for i, row in enumerate(chain):
        need(keys(row, (*POINTER_KEYS, "parent", "treeRoot", "childListed")),
             "chain-shape")
        validate_pointer({k: row[k] for k in POINTER_KEYS}, expected, root)
        w = row["window"]
        need(w not in known, "chain-duplicate")
        known.add(w)
        need(type(row["parent"]) is int and type(row["treeRoot"]) is int
             and row["treeRoot"] == root and row["childListed"] is True
             and row["parent"] == (chain[i - 1]["window"] if i else 0),
             "chain-parent")
        if i:
            need(chain[i - 1]["child"] == w, "chain-edge")
        else:
            need(w == root and (row["x"], row["y"]) ==
                 (expected["rootX"], expected["rootY"]), "chain-root")
    need(chain[-1]["child"] == 0, "chain-not-leaf")
    need(expected["window"] != root and expected["xdotoolWindow"] != root
         and expected["window"] in known and expected["xdotoolWindow"] in known,
         "chain-owner-missing")
    owner_row = next(row for row in chain if row["window"] == expected["window"])
    c = p["client"]
    validate_pointer(c, expected, root)
    need(c == {k: owner_row[k] for k in POINTER_KEYS}
         and (c["x"], c["y"]) == (expected["x"], expected["y"]), "client-point")
    g = p["geometry"]
    need(keys(g, ("root", "width", "height", "border", "depth"))
         and all(uint(g[k]) for k in g)
         and (g["root"], g["width"], g["height"]) ==
         (root, expected["width"], expected["height"])
         and 0 <= g["border"] <= 128 and 1 <= g["depth"] <= 64,
         "client-geometry")
    for label in ("origin", "point", "reverse"):
        t = p[label]
        need(keys(t, ("sameScreen", "x", "y", "child")) and t["sameScreen"] is True
             and sint(t["x"]) and sint(t["y"]) and uint(t["child"]), "translation")
    o, at, rev = p["origin"], p["point"], p["reverse"]
    need((at["x"], at["y"]) == (expected["rootX"], expected["rootY"])
         and (o["x"] + expected["x"], o["y"] + expected["y"]) ==
         (at["x"], at["y"]) and at["child"] == chain[0]["child"]
         and (rev["x"], rev["y"], rev["child"]) ==
         (expected["x"], expected["y"], c["child"]), "translation-point")
    owner = p["owner"]
    need(keys(owner, ("value", "type", "format", "items", "remaining"))
         and all(uint(owner[k]) for k in owner)
         and owner == {"value": expected["pid"], "type": 6, "format": 32,
                       "items": 1, "remaining": 0}, "client-pid")
    validate_focus(p, expected, owner_row)
    m, t = p["buttonMap"], p["xtest"]
    need(keys(m, ("count", "first")) and uint(m["count"], 32) and m["count"] > 0
         and type(m["first"]) is int and m["first"] == 1, "button-mapping")
    need(keys(t, ("major", "minor")) and uint(t["major"], 255) and uint(t["minor"], 255)
         and t["major"] >= 2, "xtest-unavailable")


W, I, U, P = C.c_ulong, C.c_int, C.c_uint, C.c_void_p
WP, IP, UP = C.POINTER(W), C.POINTER(I), C.POINTER(U)


class XErrorEvent(C.Structure):
    _fields_ = [("type", I), ("display", P), ("resourceid", W), ("serial", W),
                ("error_code", C.c_ubyte), ("request_code", C.c_ubyte),
                ("minor_code", C.c_ubyte)]


ErrorHandler = C.CFUNCTYPE(I, P, C.POINTER(XErrorEvent))


class Native:
    def __init__(self):
        self.x = C.CDLL("libX11.so.6")
        self.t = C.CDLL("libXtst.so.6")
        self.errors = []
        self.d = None

        def bind(lib, name, args, rest=I):
            f = getattr(lib, name)
            f.argtypes, f.restype = args, rest

        for name, args, rest in (
            ("XOpenDisplay", [C.c_char_p], P),
            ("XDefaultScreen", [P], I), ("XScreenCount", [P], I),
            ("XDefaultRootWindow", [P], W),
            ("XQueryPointer", [P, W, WP, WP, IP, IP, IP, IP, UP], I),
            ("XQueryTree", [P, W, WP, WP, C.POINTER(WP), UP], I),
            ("XTranslateCoordinates", [P, W, W, I, I, IP, IP, WP], I),
            ("XGetGeometry", [P, W, WP, IP, IP, UP, UP, UP, UP], I),
            ("XGetInputFocus", [P, WP, IP], I),
            ("XInternAtom", [P, C.c_char_p, I], W),
            ("XGetWindowProperty", [P, W, W, C.c_long, C.c_long, I, W,
                                    WP, IP, WP, WP, C.POINTER(C.POINTER(C.c_ubyte))], I),
            ("XGetPointerMapping", [P, C.POINTER(C.c_ubyte), I], I),
            ("XSetErrorHandler", [ErrorHandler], P),
            ("XGrabServer", [P], I), ("XUngrabServer", [P], I),
            ("XSync", [P, I], I), ("XFlush", [P], I), ("XCloseDisplay", [P], I),
            ("XFree", [P], I),
        ):
            bind(self.x, name, args, rest)
        bind(self.t, "XTestQueryExtension", [P, IP, IP, IP, IP])
        bind(self.t, "XTestFakeButtonEvent", [P, U, I, W])
        self.error_handler = ErrorHandler(self.on_error)
        self.x.XSetErrorHandler(self.error_handler)
        self.d = self.x.XOpenDisplay(None)
        need(self.d, "display-open")

    def on_error(self, _display, event):
        if len(self.errors) < 8:
            ev = event.contents
            self.errors.append([int(ev.error_code), int(ev.request_code), int(ev.minor_code)])
        return 0

    def ok(self, status, code):
        need(bool(status) and not self.errors, code)

    def sync(self):
        self.x.XSync(self.d, 0)
        need(not self.errors, "x11-error")

    def query(self, window):
        root, child, rx, ry, x, y, mask = W(), W(), I(), I(), I(), I(), U()
        same = self.x.XQueryPointer(self.d, window, C.byref(root), C.byref(child),
                                    C.byref(rx), C.byref(ry), C.byref(x), C.byref(y),
                                    C.byref(mask))
        need(not self.errors, "query-pointer")
        return {"window": window, "root": root.value, "child": child.value,
                "sameScreen": bool(same), "rootX": rx.value, "rootY": ry.value,
                "x": x.value, "y": y.value, "mask": mask.value}

    def tree(self, window, child):
        root, parent, children, count = W(), W(), WP(), U()
        try:
            self.ok(self.x.XQueryTree(self.d, window, C.byref(root), C.byref(parent),
                                      C.byref(children), C.byref(count)), "query-tree")
            need(count.value <= 1024 and (not count.value or bool(children)), "children-bound")
            listed = child == 0 or any(children[i] == child for i in range(count.value))
            return {"treeRoot": root.value, "parent": parent.value, "childListed": listed}
        finally:
            if children:
                self.x.XFree(children)

    def translate(self, src, dest, x, y):
        dx, dy, child = I(), I(), W()
        same = self.x.XTranslateCoordinates(self.d, src, dest, x, y,
                                           C.byref(dx), C.byref(dy), C.byref(child))
        need(not self.errors, "translate-coordinates")
        return {"sameScreen": bool(same), "x": dx.value, "y": dy.value,
                "child": child.value}

    def geometry(self, window, focus_offset=False):
        root, x, y, width, height, border, depth = W(), I(), I(), U(), U(), U(), U()
        self.ok(self.x.XGetGeometry(self.d, window, C.byref(root), C.byref(x),
                                    C.byref(y), C.byref(width), C.byref(height),
                                    C.byref(border), C.byref(depth)), "get-geometry")
        geometry = {"root": root.value, "width": width.value, "height": height.value,
                    "border": border.value, "depth": depth.value}
        if focus_offset:
            geometry.update({"x": x.value, "y": y.value})
        return geometry

    def single_property(self, window, name, kind_expected, code, diagnostic=None):
        atom = self.x.XInternAtom(self.d, name, 1)
        need(atom and not self.errors, code + "-atom")
        kind, form, items, remaining, value = W(), I(), W(), W(), C.POINTER(C.c_ubyte)()
        try:
            status = self.x.XGetWindowProperty(self.d, window, atom, 0, 1, 0, kind_expected,
                                              C.byref(kind), C.byref(form), C.byref(items),
                                              C.byref(remaining), C.byref(value))
            if diagnostic is not None:
                diagnostic["propertyShape"] = {"status": status, "type": kind.value,
                    "format": form.value, "items": items.value, "remaining": remaining.value}
            need(status == 0 and not self.errors and bool(value) and kind.value == kind_expected
                 and form.value == 32 and items.value == 1 and remaining.value == 0,
                 code + "-property")
            if diagnostic is not None:
                diagnostic.pop("propertyShape")
            return {"value": C.cast(value, WP)[0], "type": kind.value,
                    "format": form.value, "items": items.value, "remaining": remaining.value}
        finally:
            if value:
                self.x.XFree(value)

    def owner(self, window):
        return self.single_property(window, b"_NET_WM_PID", 6, "pid")

    def focus_child(self, window, raw, root, detail):
        tree = self.tree(raw, 0)
        detail["tree"] = {"treeRoot": tree["treeRoot"], "parent": tree["parent"]}
        need(tree["treeRoot"] == root and tree["parent"] == window, "focus-child-parent")
        detail["clientTree"] = self.tree(window, raw)
        need(detail["clientTree"]["treeRoot"] == root and detail["clientTree"]["childListed"],
             "focus-child-listed")
        detail["property"] = self.single_property(window, b"_NET_WM_USER_TIME_WINDOW", 33, "focus", detail)
        detail["geometry"] = self.geometry(raw, focus_offset=True)

    def focus(self):
        value, revert = W(), I()
        self.x.XGetInputFocus(self.d, C.byref(value), C.byref(revert))
        need(not self.errors and revert.value in (0, 1, 2), "input-focus")
        return value.value

    def button_map(self):
        buttons = (C.c_ubyte * 32)()
        count = self.x.XGetPointerMapping(self.d, buttons, len(buttons))
        need(not self.errors and 1 <= count <= len(buttons), "pointer-mapping")
        return {"count": count, "first": buttons[0]}

    def xtest(self):
        event, error, major, minor = I(), I(), I(), I()
        self.ok(self.t.XTestQueryExtension(self.d, C.byref(event), C.byref(error),
                                            C.byref(major), C.byref(minor)), "xtest-unavailable")
        return {"major": major.value, "minor": minor.value}

    def snapshot_header(self, expected):
        return {"expected": expected, "root": self.x.XDefaultRootWindow(self.d),
                "screen": self.x.XDefaultScreen(self.d), "screens": self.x.XScreenCount(self.d),
                "xtest": self.xtest()}

    def capture_identity(self, p):
        expected = p["expected"]
        root, window = p["root"], expected["window"]
        chain, seen, current = [], set(), root
        p["chain"] = chain
        for _ in range(MAX_CHAIN):
            need(xid(current) and current not in seen, "chain-cycle")
            seen.add(current)
            row = self.query(current)
            row.update(self.tree(current, row["child"]))
            chain.append(row)
            validate_pointer({k: row[k] for k in POINTER_KEYS}, expected, root)
            if row["child"] == 0:
                break
            current = row["child"]
        p["client"] = self.query(window)
        p["geometry"] = self.geometry(window)
        p["origin"] = self.translate(window, root, 0, 0)
        p["point"] = self.translate(window, root, expected["x"], expected["y"])
        p["reverse"] = self.translate(root, window, expected["rootX"], expected["rootY"])
        p["owner"], p["focus"], p["buttonMap"] = self.owner(window), self.focus(), self.button_map()
        p["focusChild"] = None
        raw = p["focus"]
        need(xid(raw) and raw > 1 and raw != root and raw == expected["xdotoolRawFocus"],
             "client-focus")
        if raw != window:
            p["focusChild"] = {}
            self.focus_child(window, raw, root, p["focusChild"])
        self.sync()
        validate_prepress(p, expected)

    def press(self, expected, report):
        report["prepress"] = p = self.snapshot_header(expected)
        grabbed, start = False, time.monotonic()
        try:
            grabbed = True
            self.x.XGrabServer(self.d)
            self.sync()
            self.capture_identity(p)
            report["prepressMs"] = math.ceil((time.monotonic() - start) * 1000)
            need(report["prepressMs"] < GRAB_MS, "grab-deadline")
            # No blocking round trip, diagnostic readback, or release outside
            # this pair. Queue release exactly once whenever down was queued.
            events = report["events"]
            try:
                events["down"] = int(bool(self.t.XTestFakeButtonEvent(self.d, 1, 1, 0)))
                need(events["down"] == 1, "xtest-down")
            finally:
                if events["down"] == 1:
                    events["up"] = int(bool(self.t.XTestFakeButtonEvent(self.d, 1, 0, 0)))
            need(events["up"] == 1, "xtest-up")
            self.sync()
            events["synced"] = True
            # XQueryPointer reports logical state. A synchronous WM pointer
            # grab may delay the already-queued release while our server grab
            # blocks the WM's own replay request. This is diagnostic only.
            report["postGrab"] = self.transition(p)
            validate_transition(report["postGrab"], p)
            self.sync()
        finally:
            if grabbed:
                # The grab duration includes the actual synchronized ungrab.
                previous_errors = len(self.errors)
                self.x.XUngrabServer(self.d)
                self.x.XSync(self.d, 0)
                self.x.XFlush(self.d)
                report["ungrabbed"] = len(self.errors) == previous_errors
                report["grabMs"] = math.ceil((time.monotonic() - start) * 1000)
        need(report["ungrabbed"] and report["grabMs"] <= GRAB_MS, "grab-deadline")
        self.settle(p, report)

    def transition(self, pre):
        return {"client": self.query(pre["expected"]["window"]),
                "root": self.query(pre["root"]), "focus": self.focus(),
                "owner": self.owner(pre["expected"]["window"])}

    def final_identity(self, pre, report, settle, now):
        # Only AFTER drain: short second grab, READ-ONLY, never hold while
        # waiting for the WM. It prevents reparent/identity races in the final
        # exact full-tree snapshot. No second motion, press, release or
        # XAllowEvents is sent, even on failure.
        start, grabbed = now(), False
        try:
            grabbed = True
            self.x.XGrabServer(self.d)
            self.sync()
            report["final"] = final = self.snapshot_header(pre["expected"])
            self.capture_identity(final)
            need(final == pre, "final-identity-changed")
        finally:
            if grabbed:
                previous_errors = len(self.errors)
                self.x.XUngrabServer(self.d)
                self.x.XSync(self.d, 0)
                self.x.XFlush(self.d)
                settle["finalUngrabbed"] = len(self.errors) == previous_errors
                settle["finalGrabMs"] = math.ceil((now() - start) * 1000)
        need(settle["finalUngrabbed"] and settle["finalGrabMs"] <= GRAB_MS, "final-grab-deadline")

    def settle(self, pre, report, now=time.monotonic, pause=time.sleep):
        need(report["ungrabbed"] is True, "settle-before-ungrab")
        start = now()
        deadline = start + SETTLE_MS / 1000
        record = report["settle"] = {"deadlineMs": SETTLE_MS, "samples": []}
        try:
            for i in range(SETTLE_SAMPLES):
                need(now() < deadline, "settle-deadline")
                sample = self.transition(pre)
                elapsed = math.ceil((now() - start) * 1000)
                record["samples"].append({"elapsedMs": elapsed, **sample})
                cleared = validate_transition(sample, pre)
                need(elapsed <= SETTLE_MS, "settle-deadline")
                if cleared:
                    # Do not retry if the full final identity disagrees.
                    self.final_identity(pre, report, record, now)
                    break
                if i + 1 < SETTLE_SAMPLES:
                    remaining = deadline - now()
                    need(remaining > 0, "settle-deadline")
                    pause(min(POLL_MS / 1000, remaining))
            else:
                raise Refused("settle-not-released")
        finally:
            record["elapsedMs"] = math.ceil((now() - start) * 1000)
        need(record["elapsedMs"] <= SETTLE_MS, "settle-deadline")

    def close(self):
        if self.d:
            self.x.XCloseDisplay(self.d)
            self.d = None


def admitted():
    env = os.environ
    need(env.get("GITHUB_ACTIONS") == "true" and env.get("RUNNER_ENVIRONMENT") == "github-hosted"
         and env.get("RUNNER_OS") == "Linux" and env.get("RUNNER_ARCH") == "X64"
         and env.get("GITHUB_REPOSITORY") == "Omnividente/omp-desktop"
         and env.get("GITHUB_EVENT_NAME") == "push" and env.get("GITHUB_RUN_ATTEMPT") == "1"
         and re.fullmatch(r"refs/heads/dot/proof-next-steps-native-[a-z0-9-]+-once",
                          env.get("GITHUB_REF", ""))
         and re.fullmatch(r":[1-9]\d{0,3}(?:\.0)?", env.get("DISPLAY", ""))
         and os.path.isabs(env.get("XAUTHORITY", "")) and os.path.isfile(env["XAUTHORITY"]),
         "hosted-display-only")
    auth = os.lstat(env["XAUTHORITY"])
    with open("/proc/net/dev", encoding="ascii") as f:
        interfaces = [line.split(":", 1)[0].strip() for line in f if ":" in line]
    need(stat.S_ISREG(auth.st_mode) and auth.st_uid == os.getuid()
         and (auth.st_mode & 0o077) == 0 and interfaces == ["lo"], "isolated-display-only")


def main():
    report = {"schema": 3, "ok": False, "events": {"down": 0, "up": 0, "synced": False},
              "ungrabbed": False, "closed": False}
    native = None
    try:
        admitted()
        need(len(sys.argv) == len(EXPECTED_KEYS) + 1 and all(re.fullmatch(r"\d{1,10}", a)
             for a in sys.argv[1:]), "arguments")
        expected = dict(zip(EXPECTED_KEYS, map(int, sys.argv[1:])))
        validate_expected(expected)
        native = Native()
        native.press(expected, report)
        need(report["ungrabbed"], "ungrab-failed")
        report["ok"] = True
    except Refused as exc:
        report["code"] = str(exc)
    except Exception:
        report["code"] = "native-operation"
    finally:
        if native is not None:
            try:
                native.close()
                report["closed"] = True
            except Exception:
                report["ok"] = False
                report["code"] = "display-close"
            report["xErrors"] = native.errors
            if native.errors:
                report["ok"] = False
                report.setdefault("code", "x11-error")
    # Always bounded numeric/boolean diagnostics; never raw client data.
    print(json.dumps(report, separators=(",", ":")))


if __name__ == "__main__":
    main()
