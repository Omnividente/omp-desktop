import ctypes
import json
import os
import sys
import time
from pathlib import Path

ctypes.windll.user32.SetProcessDPIAware()

import psutil
import pywintypes
import win32api
import win32clipboard
import win32con
import win32gui
import win32process
from PIL import ImageGrab
from pywinauto import Desktop
from pywinauto.keyboard import send_keys

pid = int(sys.argv[1])
exe = Path(sys.argv[2]).resolve(strict=True)
root = Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
evidence = root / "terminal-514-evidence"
assert os.environ["GITHUB_ACTIONS"] == "true"
assert os.environ["RUNNER_ENVIRONMENT"] == "github-hosted"
assert exe.is_relative_to(root) and Path(psutil.Process(pid).exe()).resolve() == exe

def wait_for(operation, label, seconds=12):
    until = time.monotonic() + seconds
    while True:
        value = operation()
        if value:
            return value
        if time.monotonic() >= until:
            raise AssertionError(label)
        time.sleep(.05)


def owner(hwnd):
    return win32process.GetWindowThreadProcessId(hwnd)[1]


def visible_window(process, title=None):
    matches = []

    def collect(hwnd, _):
        if (win32gui.IsWindowVisible(hwnd) and owner(hwnd) == process
                and (title is None or win32gui.GetWindowText(hwnd) == title)):
            if win32gui.GetWindowText(hwnd) and not win32gui.GetWindow(hwnd, win32con.GW_OWNER):
                matches.append(hwnd)
        return True

    win32gui.EnumWindows(collect, None)
    assert len(matches) <= 1, "Ambiguous owned window"
    return matches[0] if matches else None


window = wait_for(lambda: visible_window(pid, "OMP Desktop"), "No visible application window", 40)
desktop = Desktop(backend="uia")


def foreground(expected):
    assert win32gui.GetForegroundWindow() == expected, "Unexpected foreground window"


def focus(hwnd):
    desktop.window(handle=hwnd).wrapper_object().set_focus()
    wait_for(lambda: win32gui.GetForegroundWindow() == hwnd, "Window did not take focus")


def point(coords, ratio):
    x, y = (round(value * ratio) for value in coords)
    _, _, width, height = win32gui.GetClientRect(window)
    assert 0 <= x < width and 0 <= y < height, "Point outside application client area"
    screen = win32gui.ClientToScreen(window, (x, y))
    hit = win32gui.WindowFromPoint(screen)
    assert hit and win32gui.GetAncestor(hit, win32con.GA_ROOT) == window, "Point covered by another window"
    return screen


def move(coords, ratio):
    foreground(window)
    win32api.SetCursorPos(point(coords, ratio))


def left(down):
    win32api.mouse_event(win32con.MOUSEEVENTF_LEFTDOWN if down else win32con.MOUSEEVENTF_LEFTUP, 0, 0)


def clipboard(value=None):
    def opened():
        try:
            win32clipboard.OpenClipboard(window)
            return True
        except pywintypes.error:
            return False

    wait_for(opened, "Clipboard unavailable")
    try:
        if value is not None:
            win32clipboard.EmptyClipboard()
            win32clipboard.SetClipboardText(value, win32con.CF_UNICODETEXT)
            return None
        if win32clipboard.IsClipboardFormatAvailable(win32con.CF_UNICODETEXT):
            return win32clipboard.GetClipboardData(win32con.CF_UNICODETEXT)
        return None
    finally:
        win32clipboard.CloseClipboard()


def choose_folder(path):
    folder = Path(path).resolve(strict=True)
    assert folder.is_relative_to(root) and folder.is_dir()

    def owned_dialog():
        handle = win32gui.GetForegroundWindow()
        if (handle == window or owner(handle) != pid or win32gui.GetClassName(handle) != "#32770"
                or win32gui.GetAncestor(handle, win32con.GA_ROOTOWNER) != window):
            return None
        return handle

    handle = wait_for(owned_dialog, "Owned system folder dialog did not open")
    title = win32gui.GetWindowText(handle)
    assert title == "Choose a folder for the terminal scroll log", "Unexpected folder dialog title"
    dialog = desktop.window(handle=handle).wrapper_object()

    def keys(sequence):
        foreground(handle)
        send_keys(sequence, pause=.02, with_spaces=True, vk_packet=True)

    def focused_edit():
        fields = [item for item in dialog.descendants(control_type="Edit") if item.is_visible()
                  and item.is_enabled() and item.element_info.element.CurrentHasKeyboardFocus]
        assert len(fields) <= 1, "Ambiguous focused Edit in folder dialog"
        return fields[0] if fields else None

    def closed():
        return not win32gui.IsWindow(handle) or not win32gui.IsWindowVisible(handle)

    keys("^l")
    address = wait_for(focused_edit, "Folder dialog address not focused")
    address_id = tuple(address.element_info.element.GetRuntimeId())
    keys("^a" + str(folder))
    wait_for(lambda: address.iface_value.CurrentValue == str(folder), "Folder dialog address mismatch")
    keys("{ENTER}")

    def accept_ready():
        if closed():
            return (None,)
        foreground(handle)
        field = focused_edit()
        if field is not None and tuple(field.element_info.element.GetRuntimeId()) == address_id:
            return None
        buttons = [item for item in dialog.descendants(control_type="Button") if item.is_visible()
                   and item.is_enabled() and item.element_info.automation_id == str(win32con.IDOK)]
        assert len(buttons) <= 1, "Ambiguous folder confirmation"
        return (buttons[0],) if buttons else None

    (button,) = wait_for(accept_ready, "Folder confirmation unavailable")
    if button is not None and not closed():
        foreground(handle)
        button.iface_invoke.Invoke()
    wait_for(closed, "Folder dialog did not close")
    return {"class": "#32770", "ownerPid": pid, "title": title}


def perform(q):
    operation = q["op"]
    if operation == "prepare":
        focus(window)
        info = win32api.GetMonitorInfo(win32api.MonitorFromWindow(window, win32con.MONITOR_DEFAULTTONEAREST))
        left_x, top_y, right_x, bottom_y = info["Work"]
        width, height = min(1440, right_x - left_x - 8), min(900, bottom_y - top_y - 8)
        assert width >= 1000 and height >= 650, "VM work area too small for the terminal"
        win32gui.MoveWindow(window, left_x + 4, top_y + 4, width, height, True)
        _, _, width, height = win32gui.GetClientRect(window)
        return {"hwnd": window, "pid": pid, "width": width, "height": height}
    if operation == "listener":
        listeners = [conn for conn in psutil.net_connections(kind="tcp") if conn.status == psutil.CONN_LISTEN
                     and conn.laddr.port == q["port"]]
        if not listeners:
            return None
        processes = []
        for conn in listeners:
            assert conn.laddr.ip in ("127.0.0.1", "::1"), "Non-loopback listener"
            assert conn.pid, "Listener PID unavailable"
            process = psutil.Process(conn.pid)
            assert process.name().lower() == "msedgewebview2.exe", "Listener is not WebView2"
            assert any(parent.pid == pid for parent in process.parents()), "Listener outside application process tree"
            processes.append(process.pid)
        return {"pids": sorted(set(processes)), "loopback": True}
    if operation == "focus":
        target = q.get("pid", pid)
        handle = window if target == pid else wait_for(lambda: visible_window(target), "Peer window missing")
        focus(handle)
        return {"hwnd": handle, "pid": target}
    if operation in ("click", "move", "press", "release", "wheel"):
        move(q["point"], q["ratio"])
        if operation in ("press", "click"):
            left(True)
        if operation in ("release", "click"):
            left(False)
        if operation == "wheel":
            win32api.mouse_event(win32con.MOUSEEVENTF_WHEEL, 0, 0, q["delta"])
        return True
    if operation == "switch":
        source, target = q["from"], q["to"]
        foreground(source)
        held = bool(win32api.GetAsyncKeyState(win32con.VK_LBUTTON) & 0x8000)
        assert held == q["held"], "Unexpected mouse button state when switching"
        send_keys("%{TAB}", pause=.07)
        wait_for(lambda: win32gui.GetForegroundWindow() == target, "Alt+Tab did not switch to the expected window")
        return {"foregroundPid": owner(target), "buttonHeld": held}
    if operation == "release-peer":
        foreground(q["hwnd"])
        left(False)
        return True
    if operation == "release-held":
        left(False)
        return True
    if operation == "alt-release":
        move(q["start"], q["ratio"])
        win32api.keybd_event(win32con.VK_MENU, 0, 0)
        try:
            left(True)
            try:
                time.sleep(.05)
                move(q["end"], q["ratio"])
                time.sleep(.08)
            finally:
                left(False)
                time.sleep(.04)
        finally:
            win32api.keybd_event(win32con.VK_MENU, 0, win32con.KEYEVENTF_KEYUP)
        return True
    if operation == "key":
        foreground(window)
        assert q["key"] in ("^c", "k"), "Unexpected test key"
        send_keys(q["key"], pause=.02, vk_packet=False)
        return True
    if operation == "clipboard":
        foreground(window)
        return clipboard(q.get("value"))
    if operation == "folder":
        return choose_folder(q["dir"])
    if operation == "screenshot":
        foreground(window)
        name = q["name"]
        assert name.isascii() and name.replace("-", "").isalnum()
        ImageGrab.grab(bbox=win32gui.GetWindowRect(window)).save(evidence / (name + ".png"))
        return True
    raise AssertionError("Unknown native operation")


for line in sys.stdin:
    try:
        request = json.loads(line)
        value = perform(request)
        print(json.dumps({"ok": True, "value": value}), flush=True)
    except Exception as error:
        print(json.dumps({"ok": False, "error": f"{type(error).__name__}: {error}"}), flush=True)
