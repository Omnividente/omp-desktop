"""Guarded input for the disposable Windows witness. No window hooks or foreground bypass."""
import ctypes as C
import os
import secrets
import threading
import time
import uuid
from contextlib import contextmanager

U, I, P, Z, S = C.c_uint32, C.c_int32, C.c_void_p, C.c_size_t, C.c_ssize_t
STR, WORD = C.c_wchar_p, C.c_uint16
CALL = getattr(C, "WINFUNCTYPE", C.CFUNCTYPE)
PROC = CALL(S, P, U, Z, S)


class Point(C.Structure):
    _fields_ = [("x", I), ("y", I)]


class Rect(C.Structure):
    _fields_ = [("left", I), ("top", I), ("right", I), ("bottom", I)]


class Gui(C.Structure):
    _fields_ = [("size", U), ("flags", U), ("active", P), ("focus", P), ("capture", P),
                ("menu", P), ("move", P), ("caret", P), ("rect", Rect)]


class Message(C.Structure):
    _fields_ = [("window", P), ("message", U), ("w", Z), ("l", S), ("time", U),
                ("point", Point), ("private", U)]


class Class(C.Structure):
    _fields_ = [("style", U), ("proc", PROC), ("cls", I), ("win", I), ("instance", P),
                ("icon", P), ("cursor", P), ("brush", P), ("menu", STR), ("name", STR)]


class Keyboard(C.Structure):
    _fields_ = [("vk", WORD), ("scan", WORD), ("flags", U), ("time", U), ("extra", Z)]


class Mouse(C.Structure):
    _fields_ = [("x", I), ("y", I), ("data", U), ("flags", U), ("time", U), ("extra", Z)]


class Data(C.Union):
    _fields_ = [("key", Keyboard), ("mouse", Mouse)]


class Input(C.Structure):
    _fields_ = [("kind", U), ("data", Data)]


def require(ok, code):
    if not ok:
        raise ValueError(code)


def wait(code, fn, seconds=2):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if result := fn():
            return result
        time.sleep(0.016)
    raise ValueError(code)


class Win:
    def __init__(self, bind):
        require((C.sizeof(Input), C.sizeof(Gui), C.sizeof(Message), C.sizeof(Class)) == (40, 72, 48, 72),
                "win32-x64-layout")
        dll = C.WinDLL("user32", use_last_error=True)
        for name, result, *args in [
            ("GetForegroundWindow", P), ("SetForegroundWindow", I, P), ("GetFocus", P), ("SetFocus", P, P),
            ("GetWindowThreadProcessId", U, P, C.POINTER(U)), ("GetGUIThreadInfo", I, U, C.POINTER(Gui)),
            ("GetAncestor", P, P, U), ("GetAsyncKeyState", C.c_short, I), ("GetSystemMetrics", I, I),
            ("GetClientRect", I, P, C.POINTER(Rect)), ("ClientToScreen", I, P, C.POINTER(Point)),
            ("GetCursorPos", I, C.POINTER(Point)), ("WindowFromPoint", P, Point),
            ("SetWindowPos", I, P, P, I, I, I, I, U), ("IsWindowVisible", I, P),
            ("GetWindowTextW", I, P, STR, I), ("EnumWindows", I, CALL(I, P, S), S),
            ("SendInput", U, U, C.POINTER(Input), I), ("GetMessageExtraInfo", S),
            ("CreateWindowExW", P, U, STR, STR, U, I, I, I, I, P, P, P, P),
            ("RegisterClassW", WORD, C.POINTER(Class)), ("UnregisterClassW", I, STR, P),
            ("ShowWindow", I, P, I), ("DestroyWindow", I, P), ("DefWindowProcW", S, P, U, Z, S),
            ("GetMessageW", I, C.POINTER(Message), P, U, U), ("DispatchMessageW", S, C.POINTER(Message)),
            ("PostMessageW", I, P, U, Z, S), ("PostQuitMessage", None, I),
        ]:
            setattr(self, name, bind(dll, name, result, *args))
        k = C.WinDLL("kernel32", use_last_error=True)
        self.module = bind(k, "GetModuleHandleW", P, STR)(None)
        self.width, self.height = self.GetSystemMetrics(0), self.GetSystemMetrics(1)
        require(self.module and self.GetSystemMetrics(80) == 1 and self.width >= 780 and self.height >= 410, "primary-screen-too-small")

    def owner(self, hwnd):
        pid = U()
        thread = self.GetWindowThreadProcessId(hwnd, C.byref(pid)) if hwnd else 0
        return (hwnd, pid.value, thread)

    def form(self, pid, title):
        found = []

        @CALL(I, P, S)
        def visit(hwnd, _):
            first = self.owner(hwnd)
            if first[1] == pid and self.IsWindowVisible(hwnd):
                name = C.create_unicode_buffer(128)
                if self.GetWindowTextW(hwnd, name, len(name)) and name.value == title:
                    found.append((first, self.owner(hwnd)))
            return 1

        require(self.EnumWindows(visit, 0) and len(found) <= 1, "ambiguous-host-form")
        if not found:
            return None
        first, second = found[0]
        require(first == second and first[0] and first[1] == pid and first[2], "host-hwnd-reused")
        return first

    def pressed(self, vk):
        return bool(self.GetAsyncKeyState(vk) & 0x8000)

    def root(self, hwnd):
        return self.GetAncestor(hwnd, 2) if hwnd else None

    def sample(self):
        fg = self.GetForegroundWindow()
        gui = Gui(size=C.sizeof(Gui))
        require(fg and self.GetGUIThreadInfo(0, C.byref(gui)), "foreground-gui-unavailable")
        return dict(owner=self.owner(fg), active=gui.active, focus=self.owner(gui.focus),
                    root=self.root(gui.focus), blocked=bool(gui.move or gui.menu or gui.flags & 30),
                    capture=(self.root(gui.capture), self.owner(gui.capture)) if gui.capture else None,
                    held=self.pressed(13), pointer=self.pressed(1),
                    modifiers=any(self.pressed(k) for k in (2, 4, 16, 17, 18, 91, 92)),
                    stable=self.GetForegroundWindow() == fg)


class Sink:
    """A second, inert top-level HWND on our own thread. Never observe another process's queue."""
    def __init__(self, win, *, floating=False):
        self.w, self.hwnd, self.events = win, None, []
        self.floating = floating
        self.ready, self.failed = threading.Event(), False
        self.thread = threading.Thread(target=self.run, name="owned-sink", daemon=True)

    def run(self):
        w = self.w

        @PROC
        def proc(h, msg, wp, lp):
            if msg == 0x201:  # WM_LBUTTONDOWN on this window, not a global listener
                w.SetFocus(h)
            if msg == 2:
                w.PostQuitMessage(0)
            return w.DefWindowProcW(h, msg, wp, lp)

        name = "OwnSink" + uuid.uuid4().hex
        cls = Class(proc=proc, instance=w.module, brush=6, name=name)
        try:
            require(w.RegisterClassW(C.byref(cls)), "sink-class")
            box = (w.width - 130, 12, 118, 132) if self.floating else (540, 52, 200, 190)
            self.hwnd = w.CreateWindowExW(0x80, name, "Inert", 0x00C80000, *box, None, None, w.module, None)
            require(self.hwnd, "sink-hwnd")
            if self.floating:
                require(w.SetWindowPos(self.hwnd, P(-1), 0, 0, 0, 0, 0x13), "sink-topmost")
            w.ShowWindow(self.hwnd, 4)  # SW_SHOWNOACTIVATE
            self.ready.set()
            msg = Message()
            while True:
                result = w.GetMessageW(C.byref(msg), None, 0, 0)
                require(result >= 0, "sink-queue")
                if not result:
                    break
                if msg.message in (0x100, 0x101, 0x104, 0x105):
                    self.events.append(dict(owner=w.owner(msg.window), foreground=w.GetForegroundWindow(),
                                            focus=w.GetFocus(), message=msg.message, key=msg.w,
                                            bits=msg.l & 0xffffffff, marker=w.GetMessageExtraInfo()))
                w.DispatchMessageW(C.byref(msg))
        except Exception:
            self.failed = True
        finally:
            self.ready.set()
            w.UnregisterClassW(name, w.module)

    def __enter__(self):
        self.thread.start()
        require(self.ready.wait(3) and not self.failed and self.hwnd, "sink-start")
        self.owner = self.w.owner(self.hwnd)
        require(self.owner == (self.hwnd, os.getpid(), self.thread.native_id), "sink-owner")
        return self

    def check_alive(self):
        require(not self.failed and self.thread.is_alive() and self.w.IsWindowVisible(self.hwnd) and
                self.w.owner(self.hwnd) == self.owner == (self.hwnd, os.getpid(), self.thread.native_id),
                "sink-owner-lost")

    def __exit__(self, *_):
        if self.thread.is_alive() and self.w.owner(self.hwnd) == self.owner:
            self.w.PostMessageW(self.hwnd, 0x10, 0, 0)  # WM_CLOSE, not input
        self.thread.join(2)
        require(not self.failed and not self.thread.is_alive(), "sink-exit")


def verify_focus(owners, side, row, held, *, unwind_click=False):
    window, pid, _ = owners[side]
    focus, focus_pid, thread = row["focus"]
    require(row["owner"] == owners[side] and row["active"] == window and row["stable"], "foreground-owner")
    allowed = (pid, owners["browser"]) if side == "web" else (pid,)
    require(focus and thread and row["root"] == window and focus_pid in allowed,
            "focus-owner")
    if side == "sink":
        require(row["focus"] == owners["sink"], "sink-focus")
    require(row["held"] is held and not (row["modifiers"] or row["blocked"]) and row["pointer"] is unwind_click,
            "key-state-or-capture")
    if row["capture"] is not None:
        require(unwind_click, "unexpected-capture")
        root, owner = row["capture"]
        require(owner[0] and owner[2] and
                ((root == owners["web"][0] and owner[1] in (owners["web"][1], owners["browser"])) or
                 (root == owners["sink"][0] and owner == owners["sink"])), "unverified-capture")


def verify_sink(owners, records, marker):
    require(len(records) == 1, "sink-key-count")
    up = records[0]
    require(up["owner"] == owners["sink"] and up["foreground"] == up["focus"] == owners["sink"][0], "sink-receiver")
    require(up["message"] == 0x101 and up["key"] == 13 and up["marker"] == marker and
            up["bits"] & 0xE1FFFFFF == 0xC01C0001, "sink-not-main-enter-up")


class InputGuard:
    def __init__(self, win, owners, anchors, sink_anchor):
        self.w, self.owners, self.anchors = win, owners, anchors
        self.sink_anchor = sink_anchor
        self.pending = self.partial_click = self.queued_up = self.queued_pair = False

    def current(self, side, held):
        self.anchors()
        row = self.w.sample()
        verify_focus(self.owners, side, row, held)
        return row

    def settled(self, side, held):
        deadline = time.monotonic() + 2
        while True:
            try:
                return self.current(side, held)
            except ValueError as ex:
                if time.monotonic() >= deadline:
                    raise ValueError("unsettled-" + side + "-" + str(ex)) from None
                time.sleep(0.016)

    def start(self):
        w = self.w
        host = self.owners["web"][0]
        self.anchors()
        require(w.SetWindowPos(host, None, 12, 24, 500, 340, 0x10), "place-host")  # SWP_NOACTIVATE
        w.SetForegroundWindow(host)
        # A foreground restriction is not bypassed. A verified owned sink is the only alternate source.
        if w.GetForegroundWindow() != host:
            w.SetForegroundWindow(self.owners["sink"][0])
        source = "web" if w.GetForegroundWindow() == host else "sink"
        self.settled(source, False)
        self.click(source, "web", False)

    def key(self, side, kind):
        require(kind in ("down", "repeat", "up") and (kind != "down") == self.pending and
                (side == "web" or (side == "sink" and kind == "up")), "input-order")
        held, after = kind != "down", kind != "up"
        marker = 0x54000000 | secrets.randbits(24)
        flags = 0x8 if after else 0xA  # KEYEVENTF_SCANCODE, optionally KEYEVENTF_KEYUP
        event = Input(1, Data(key=Keyboard(0, 0x1C, flags, 0, marker)))
        before = self.current(side, held)
        sent = self.w.SendInput(1, C.byref(event), C.sizeof(Input))
        require(sent == 1, "send-enter-count")
        self.pending, self.queued_up = after, not after
        end = self.settled(side, after)
        self.queued_up = False
        return dict(kind=kind, before=before, after=end, sent=sent, marker=marker,
                    scan=event.data.key.scan, flags=event.data.key.flags)

    def hit(self, side, point):
        w = self.w
        child = w.WindowFromPoint(point)
        root, pid, _ = self.owners[side]
        owner = w.owner(child)
        require(child and owner[2] and w.root(child) == root and
                (owner == self.owners["sink"] if side == "sink" else owner[1] in (pid, self.owners["browser"])),
                "pointer-not-owned")

    def click(self, source, target, held, *, client=None):
        w, r = self.w, Rect()
        window = self.owners[target][0]
        require(w.GetClientRect(window, C.byref(r)) and r.right > 80 and r.bottom > 60, "client-rect")
        if client is None:
            p = Point(r.right // 2, r.bottom // 2)
        else:
            require(isinstance(client, list) and len(client) == 4 and all(type(i) is int for i in client), "client-point-shape")
            x, y, width, height = client
            require(target == "web" and abs(r.right - width) <= 2 and abs(r.bottom - height) <= 2 and
                    2 <= x < r.right - 2 and 2 <= y < r.bottom - 2, "client-view-mismatch")
            p = Point(x, y)
        require(w.ClientToScreen(window, C.byref(p)) and 2 <= p.x < w.width - 2 and
                2 <= p.y < w.height - 2, "client-point")
        self.hit(target, p)
        move = Input(0, Data(mouse=Mouse((2*p.x+1)*32768//w.width, (2*p.y+1)*32768//w.height,
                                        0, 0x8001, 0, 0)))
        self.current(source, held)
        require(w.SendInput(1, C.byref(move), C.sizeof(Input)) == 1, "send-move-count")
        here = Point()
        wait("pointer-arrival", lambda: w.GetCursorPos(C.byref(here)) and
             abs(here.x-p.x) <= 1 and abs(here.y-p.y) <= 1)
        pair = (Input * 2)(*[Input(0, Data(mouse=Mouse(flags=f))) for f in (2, 4)])
        before = self.current(source, held)
        require(w.GetCursorPos(C.byref(here)) and abs(here.x-p.x) <= 1 and abs(here.y-p.y) <= 1,
                "pointer-left-approved-point")
        self.hit(target, here)
        sent = w.SendInput(2, pair, C.sizeof(Input))
        self.partial_click, self.queued_pair = sent == 1, sent == 2
        require(sent == 2, "send-click-count")
        end = self.settled(target, held)
        self.queued_pair = False
        return dict(before=before, after=end, sent=sent)

    def unwind(self, vk):
        # The down was admitted by SendInput; GetAsyncKeyState may lag the queue.
        w = self.w
        wait("unwind-down-not-visible", lambda: w.pressed(vk))
        sink = self.owners["sink"][0]
        side = "web" if w.GetForegroundWindow() == self.owners["web"][0] else "sink"
        if side == "web":
            try:
                self.anchors()
            except ValueError:
                side = "sink"
        check = self.sink_anchor if side == "sink" else self.anchors
        check()
        if side == "sink" and w.GetForegroundWindow() != sink:
            w.SetForegroundWindow(sink)  # Only our verified thread; recheck or refuse.

        def ready():
            check()
            try:
                row = w.sample()
                verify_focus(self.owners, side, row, self.pending,
                             unwind_click=vk == 1 or (self.partial_click and row["pointer"]))
                return True
            except ValueError:
                return False
        wait("unwind-foreground-or-state", ready, 0.75)
        if vk == 1:
            # With partial input, the cursor can be over the other owned window.
            # Validate the actual destination and the foreground separately, including capture.
            pos = Point()
            require(w.GetCursorPos(C.byref(pos)), "unwind-cursor")
            target = "sink" if w.root(w.WindowFromPoint(pos)) == sink else "web"
            (self.sink_anchor if target == "sink" else self.anchors)()
            self.hit(target, pos)
            up = Input(0, Data(mouse=Mouse(flags=4)))
        else:
            up = Input(1, Data(key=Keyboard(0, 0x1C, 0xA, 0, 0x53000000)))
        check()
        row = w.sample()
        verify_focus(self.owners, side, row, self.pending, unwind_click=vk == 1 or (self.partial_click and row["pointer"]))
        if row["capture"] is not None:
            (self.sink_anchor if row["capture"][0] == sink else self.anchors)()
        if vk == 1:
            require(w.GetCursorPos(C.byref(pos)), "unwind-cursor")
            self.hit(target, pos)
        require(w.SendInput(1, C.byref(up), C.sizeof(Input)) == 1, "unwind-send-count")
        if vk == 1:
            self.partial_click, self.queued_pair = False, True
        else:
            self.pending, self.queued_up = False, True
        wait("unwind-up-not-visible", lambda: not w.pressed(vk))

    def cleanup(self):
        # Never send a second up for an accepted keyup or complete button pair.
        try:
            if self.queued_pair:
                wait("queued-pair-not-cleared", lambda: not self.w.pressed(1))
            elif self.partial_click:
                self.unwind(1)
        finally:
            # A denied mouse-up must not prevent a safe keyboard release.
            if self.queued_up:
                wait("queued-key-not-cleared", lambda: not self.w.pressed(13))
            elif self.pending:
                self.unwind(13)


@contextmanager
def process_pins(native, driver, driver_path, app, host, browser):
    """Keep process handles alive to prevent PID reuse from weakening the HWND checks."""
    handles = []
    try:
        for pid in (driver, app[0], browser[0]):
            h = native.open(0x00101000, False, pid)
            require(h and h != C.c_void_p(-1).value, "pin-process")
            handles.append(h)
        native.anchor(driver, os.getpid(), "driver", driver_path)
        require(native.anchor(app[0], driver, "host", host) == app, "host-replaced")
        require(native.owned_browser(app[0], browser[0]) == browser, "webview-replaced")

        def alive():
            require(all(native.alive(h, 0) == 258 for h in handles), "owned-process-exited")

        alive()
        yield alive
        alive()
    finally:
        for h in handles:
            native.close(h)
