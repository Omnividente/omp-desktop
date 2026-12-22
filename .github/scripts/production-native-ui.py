"""One bounded OS-accessibility operation on an owned production window.
No WebDriver, injected JavaScript, CDP, target features, or success markers.
stdin/stdout: one JSON request/result. Failure never includes an accessibility dump.
"""
import json
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import re
import tempfile
import time


class NativeContractError(RuntimeError):
    pass


def require(value, code="native-contract"):
    if not value:
        raise NativeContractError(code)


def windows_terminal_runtime(desktop_pid, runtime, project):
    import psutil

    # portable-pty calls CreateProcessW from Desktop. OMP can spawn its own
    # same-executable workers in the workspace, but they do not own the tab.
    matches = []
    for child in psutil.Process(desktop_pid).children(recursive=False):
        try:
            if (Path(child.exe()).resolve() == runtime
                    and Path(child.cwd()).resolve() == project and child.is_running()):
                matches.append((child.pid, child.create_time()))
        except psutil.NoSuchProcess:
            continue
    require(len(matches) == 1, "native-conpty-match-count")
    return matches[0]


def run(*args):
    return subprocess.check_output(args, stderr=subprocess.DEVNULL, timeout=15).decode().strip()


def file_hash(path):
    digest = hashlib.sha256()
    with path.open("rb") as file:
        while True:
            chunk = file.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def within(root, path):
    return path != root and root in path.parents


def wait_for(read, seconds=5):
    """Poll native readiness only, never an input action."""
    deadline = time.monotonic() + seconds
    while True:
        result = read()
        if result or time.monotonic() >= deadline:
            return result
        time.sleep(.05)


def atspi_snapshot(read, clear_cache, transient_errors, ready=None):
    """Share one deadline for stale tree reads and the expected UI state."""
    def snapshot():
        try:
            value = read()
        except transient_errors:
            clear_cache()
            return None
        # An empty list can be evidence that the notice closed.
        return (value,) if ready is None or ready(value) else None

    result = wait_for(snapshot)
    require(result is not None, "native-atspi-tree-unavailable")
    return result[0]


def copy_selection(anchor, select_all, copy, deselect, clear, read):
    selection_started = False
    try:
        clear()
        anchor()
        selection_started = True
        select_all()
        copy()
        text = wait_for(read, seconds=2)
        require(text, "native-copy-empty")
        require(len(text) < 65536, "native-copy-too-large")
        return text
    finally:
        try:
            if selection_started:
                deselect()
        finally:
            clear()


def literal(text):
    require(isinstance(text, str) and len(text) <= 4096 and not re.search(r"[\x00-\x1f\x7f]", text),
            "native-invalid-literal")
    return text


VERSION = r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?"
HEADER_BRAND = re.compile(r"\bOMP\s*Desktop(?=\b|v[0-9])")
HEADER_VERSION = re.compile(r"\bOMP\s*Desktop\s*v?(" + VERSION + r")(?![\w.+-])")


def match_terminal_pixels(image_path, patterns, tesseract):
    from PIL import Image, ImageOps

    with Image.open(image_path) as image:
        width, height = image.size
        # Keep the last terminal row even when expanding an answer moves the prompt down.
        crop = image.convert("RGB").crop((int(width * .25), int(height * .12), width, height))
    for contrast in (False, True):
        # Contrast changes how OCR segments glyphs next to the caret. The same
        # capture and complete pattern are required in either pass.
        pixels = (ImageOps.autocontrast(ImageOps.invert(ImageOps.grayscale(crop))) if contrast else crop)
        pixels.resize((crop.width * 2, crop.height * 2), Image.LANCZOS).save(image_path)
        text = run(tesseract, str(image_path), "stdout", "--psm", "11")
        if any(re.search(pattern, text, re.IGNORECASE) for pattern in patterns):
            return "inverted grayscale contrast" if contrast else "original colors"
    raise NativeContractError("native-terminal-text-missing")


def main(q):
    require(os.environ.get("GITHUB_ACTIONS") == "true")
    require(os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted")
    root = Path(q["root"]).resolve(strict=True)
    require(within(Path(os.environ["RUNNER_TEMP"]).resolve(strict=True), root))
    executable = Path(q["executable"]).resolve(strict=True)
    require(within(root, executable))
    windows = sys.platform == "win32"
    operation = q["operation"]
    expected_version = q.get("expectedVersion") if operation == "observe" else None
    copy_text = q.get("copyText", False) if operation == "observe" else False
    require(isinstance(copy_text, bool), "native-invalid-copy-option")
    require(expected_version is None or (isinstance(expected_version, str)
            and re.fullmatch(VERSION, expected_version)), "native-invalid-expected-version")
    copying = copy_text or expected_version is not None
    version_labels = q.get("versionLabels") if copying else None
    if copying:
        require(isinstance(version_labels, list) and version_labels
                and all(isinstance(s, str) and s for s in version_labels), "native-invalid-version-labels")
    label = q.get("name")
    control_id = q.get("controlId")
    require(control_id is None or (isinstance(control_id, str) and 0 < len(control_id) <= 256),
            "native-invalid-control-id")
    if windows:
        import psutil
        import pywintypes
        import win32api
        import win32clipboard
        import win32con
        import win32gui
        import win32process
        from pywinauto import Desktop, mouse
        from pywinauto.keyboard import send_keys
        desktop = Desktop(backend="uia")
        expected_pid = q.get("pid")
        excluded_pids = set(q.get("excludePids", []))

        def owned_window():
            candidates = []
            for candidate in desktop.windows(title="OMP Desktop", visible_only=True):
                candidate_pid = candidate.process_id()
                if candidate_pid in excluded_pids or (expected_pid and candidate_pid != expected_pid):
                    continue
                try:
                    if Path(psutil.Process(candidate_pid).exe()).resolve() == executable:
                        candidates.append((candidate, candidate_pid))
                except psutil.NoSuchProcess:
                    # A window can disappear between enumeration and the identity check.
                    continue
            require(len(candidates) <= 1, "native-window-ambiguous")
            return candidates[0] if candidates else None

        found = wait_for(owned_window)
        require(found, "native-window-unavailable")
        window, pid = found
        if copying and not q.get("pid"):
            area = win32api.GetMonitorInfo(win32api.MonitorFromWindow(
                window.handle, win32con.MONITOR_DEFAULTTONEAREST))["Work"]
            window.restore()
            win32gui.SetWindowPos(window.handle, 0, area[0], area[1], area[2] - area[0], area[3] - area[1],
                                 win32con.SWP_NOZORDER | win32con.SWP_NOACTIVATE)
            window.set_focus()

        def window_bounds():
            if window.is_visible() and not window.is_minimized():
                rect = window.rectangle()
                if rect.width() >= 800 and rect.height() >= 500:
                    return rect
            return None

        bounds = wait_for(window_bounds)
        require(bounds, "native-window-bounds-unavailable")

        def nodes():
            return [window] + window.descendants()

        def name(n):
            return n.element_info.name or ""

        def visible(n):
            return n.is_visible()

        def is_foreground(handle):
            return (win32gui.GetForegroundWindow() == handle and win32gui.IsWindowVisible(handle)
                    and not win32gui.IsIconic(handle) and win32process.GetWindowThreadProcessId(handle)[1] == pid)

        def guard(handle=window.handle):
            require(is_foreground(handle), "native-foreground-owner")

        def labelled(n, text):
            if control_id is not None:
                return n.element_info.automation_id == control_id
            if name(n) == text:
                return True
            related = n.element_info.element.CurrentLabeledBy
            return bool(related) and related.CurrentName == text

        def control(text, kind):
            types = {"button": "Button", "tab": "TabItem", "combo": "ComboBox", "edit": "Edit"}
            require(control_id or isinstance(text, str), "native-control-selector")
            found = wait_for(lambda: [n for n in nodes() if n.element_info.control_type == types[kind]
                                     and labelled(n, text)])
            require(len(found) == 1, "native-control-count")
            node = found[0]
            require(node.is_enabled(), "native-control-disabled")
            if not visible(node):
                guard()
                node.iface_scroll_item.ScrollIntoView()
                require(wait_for(lambda: visible(node)), "native-control-hidden")
            return node

        def click_point(x, y):
            require(bounds.left <= x < bounds.right and bounds.top <= y < bounds.bottom,
                    "native-click-outside-window")
            guard()
            hit = win32gui.WindowFromPoint((x, y))
            require(hit and win32gui.GetAncestor(hit, win32con.GA_ROOT) == window.handle,
                    "native-click-window-owner")
            mouse.click(coords=(x, y))

        def click(n):
            require(n.is_enabled() and visible(n), "native-control-not-actionable")
            rect = n.rectangle()
            require(rect.width() > 0 and rect.height() > 0, "native-click-empty-bounds")
            target = rect.mid_point()
            click_point(target.x, target.y)

        def focused(n):
            return n.element_info.element.CurrentHasKeyboardFocus

        def focus(n):
            guard()
            require(n.is_enabled() and visible(n), "native-control-not-actionable")
            n.element_info.element.SetFocus()
            require(wait_for(lambda: focused(n)), "native-control-focus")

        def select(n, index):
            focus(n)
            keys("%{DOWN}{HOME}" + "{DOWN}" * index + "{ENTER}")

        def value(n, kind):
            if kind == "edit":
                return n.iface_value.CurrentValue
            return n.legacy_properties()["Value"]

        def keys(sequence, handle=window.handle, packet=False):
            guard(handle)
            send_keys(sequence, with_spaces=True, vk_packet=packet, pause=.02)

        def quote(text):
            return re.sub(r"[+^%~{}()]", lambda m: "{" + m.group() + "}", literal(text))

        def edit(n, text):
            sequence = "^a" + (quote(text) if text else "{BACKSPACE}")
            click(n)
            require(wait_for(lambda: focused(n) and n.is_enabled() and visible(n)), "native-edit-focus")
            keys(sequence, packet=True)

        def terminal_focus():
            guard()
            inputs = wait_for(lambda: [n for n in nodes() if name(n) == "Terminal input"
                                       and n.element_info.control_type == "Edit" and n.is_enabled()
                                       and n.element_info.element.CurrentIsKeyboardFocusable])
            require(len(inputs) == 1, "native-terminal-input-count")
            field = inputs[0]
            if not focused(field):
                field.element_info.element.SetFocus()
            require(wait_for(lambda: focused(field)), "native-terminal-input-focus")

        def terminal_type(text):
            keys(quote(text), packet=True)

        def rendered_text(labels):
            guard()

            def anchor():
                current = [n for n in nodes() if visible(n)]
                # UIA_AriaRolePropertyId exposes this dialog via native accessibility.
                dialogs = [n for n in current if n.element_info.element.GetCurrentPropertyValue(30101) == "dialog"]
                require(len(dialogs) <= 1 and not (dialogs and expected_version), "native-copy-dialog")
                if dialogs:
                    rect = dialogs[0].rectangle()
                    require(rect.width() > 32 and rect.height() > 32, "native-copy-bounds")
                    click_point(rect.left + 32, rect.top + 32)
                else:
                    buttons = [n for n in current if n.element_info.control_type == "Button" and name(n) in labels]
                    require(len(buttons) == 1, "native-copy-version-control")
                    rect = buttons[0].rectangle()
                    require(rect.width() > 0 and rect.height() > 0, "native-copy-bounds")
                    click_point(rect.left - 3, (rect.top + rect.bottom) // 2)

            def try_open():
                try:
                    win32clipboard.OpenClipboard(window.handle)
                except pywintypes.error:
                    return False
                return True

            def clear():
                require(wait_for(try_open, seconds=2), "native-clipboard-busy")
                try:
                    win32clipboard.EmptyClipboard()
                finally:
                    win32clipboard.CloseClipboard()

            def read():
                guard()
                if not try_open():
                    return ""
                try:
                    fmt = win32con.CF_UNICODETEXT
                    return win32clipboard.GetClipboardData(fmt) if win32clipboard.IsClipboardFormatAvailable(fmt) else ""
                finally:
                    win32clipboard.CloseClipboard()

            return copy_selection(anchor, lambda: keys("^a"), lambda: keys("^c"), lambda: keys("{RIGHT}"), clear, read)

        def folder(path):
            def chooser():
                handle = win32gui.GetForegroundWindow()
                if handle and handle != window.handle and is_foreground(handle):
                    require(win32gui.GetClassName(handle) == "#32770"
                            and win32gui.GetAncestor(handle, win32con.GA_ROOTOWNER) == window.handle,
                            "native-folder-dialog-owner")
                    return handle
                return None

            handle = wait_for(chooser)
            require(handle, "native-folder-dialog-unavailable")
            dialog = Desktop(backend="uia").window(handle=handle).wrapper_object()

            def closed():
                return not win32gui.IsWindow(handle) or not win32gui.IsWindowVisible(handle)

            def focused_edit():
                guard(handle)
                fields = [n for n in dialog.descendants(control_type="Edit")
                          if n.is_enabled() and visible(n) and focused(n)]
                require(len(fields) <= 1, "native-folder-location-count")
                return fields[0] if fields else None

            path_text = str(path)
            keys("^l", handle)
            address = wait_for(focused_edit)
            address_id = tuple(address.element_info.element.GetRuntimeId()) if address is not None else None
            require(address, "native-folder-location-unavailable")
            keys("^a" + quote(path_text), handle, packet=True)
            require(wait_for(lambda: focused(address) and value(address, "edit") == path_text),
                    "native-folder-location-mismatch")
            keys("{ENTER}", handle)

            def accept_ready():
                if closed():
                    return (None,)
                guard(handle)
                field = focused_edit()
                if field is not None and tuple(field.element_info.element.GetRuntimeId()) == address_id:
                    return None  # Explorer is still in address-edit mode.
                buttons = [n for n in dialog.descendants(control_type="Button") if visible(n)
                           and n.element_info.automation_id == str(win32con.IDOK)]
                require(len(buttons) <= 1, "native-folder-accept-count")
                return (buttons[0],) if buttons and buttons[0].is_enabled() else None

            ready = wait_for(accept_ready)
            require(ready, "native-folder-accept-unavailable")
            button, = ready
            if button is not None and not closed():
                invoke = button.iface_invoke
                require(button.is_enabled() and visible(button), "native-folder-accept-disabled")
                guard(handle)
                invoke.Invoke()  # The real IDOK, once; never click its logical owner or retry a response.
            require(wait_for(closed), "native-folder-dialog-not-closed")

        def terminal_close_dialog(action):
            def owned_dialog():
                handle = win32gui.GetForegroundWindow()
                if (not handle or handle == window.handle or not is_foreground(handle)
                        or win32gui.GetWindowText(handle) != "Close OMP Desktop?"):
                    return None
                require(win32gui.GetClassName(handle) == "#32770"
                        and win32gui.GetAncestor(handle, win32con.GA_ROOTOWNER) == window.handle,
                        "native-terminal-close-dialog-owner")
                return handle

            handle = wait_for(owned_dialog)
            require(handle, "native-terminal-close-dialog-unavailable")
            dialog = Desktop(backend="uia").window(handle=handle).wrapper_object()
            buttons = [n for n in dialog.descendants(control_type="Button")
                       if name(n) == action and visible(n) and n.is_enabled()]
            require(len(buttons) == 1, "native-terminal-close-button-count")
            target = buttons[0].rectangle().mid_point()
            guard(handle)
            hit = win32gui.WindowFromPoint((target.x, target.y))
            require(hit and win32gui.GetAncestor(hit, win32con.GA_ROOT) == handle,
                    "native-terminal-close-click-owner")
            mouse.click(coords=(target.x, target.y))
            require(wait_for(lambda: not win32gui.IsWindow(handle) or not win32gui.IsWindowVisible(handle)),
                    "native-terminal-close-dialog-still-open")

        def capture(path):
            from PIL import ImageGrab
            guard()
            image = ImageGrab.grab(bbox=(bounds.left, bounds.top, bounds.right, bounds.bottom))
            require(len(image.resize((64, 48)).getcolors(3072) or []) >= 9)
            image.save(path)

        def close():
            guard()
            win32gui.PostMessage(window.handle, win32con.WM_CLOSE, 0, 0)

        identity = {"pid": pid, "path": str(executable), "hwnd": window.handle,
                    "backend": "Windows UI Automation", "visible": True,
                    "bounds": [bounds.left, bounds.top, bounds.right, bounds.bottom]}
    else:
        import pyatspi
        from gi.repository import GLib
        # Match an actual mapped X11 window, not a headless accessibility tree.
        candidates = []
        for line in run("wmctrl", "-lp").splitlines():
            parts = line.split(None, 4)
            if len(parts) != 5 or parts[4] != "OMP Desktop":
                continue
            pid = int(parts[2])
            try:
                fields = Path(f"/proc/{pid}/environ").read_bytes().split(b"\0")
                appimage = next(f[9:].decode() for f in fields if f.startswith(b"APPIMAGE="))
                if Path(appimage).resolve() == executable:
                    candidates.append((parts[0], pid))
            except (OSError, StopIteration):
                continue
        require(len(candidates) == 1)
        xid, pid = candidates[0]
        require(pid not in q.get("excludePids", []))
        if q.get("pid"):
            require(pid == q["pid"])
        if copying and not q.get("pid"):
            run("wmctrl", "-ia", xid)
            run("wmctrl", "-ir", xid, "-b", "remove,maximized_vert,maximized_horz")
            run("wmctrl", "-ir", xid, "-e", "0,16,16,1400,900")
        desktop = pyatspi.Registry.getDesktop(0)
        apps = [a for a in desktop if a.get_process_id() == pid]
        require(len(apps) == 1)
        app = apps[0]
        frames = [n for n in app if n.name == "OMP Desktop"
                  and n.getState().contains(pyatspi.STATE_SHOWING)]
        require(len(frames) == 1)
        window = frames[0]

        def nodes(root=window):
            result, pending = [], [root]
            while pending:
                n = pending.pop()
                result.append(n)
                require(len(result) < 12000)
                pending.extend(list(n))
            return result

        def name(n):
            return n.name or ""

        def visible(n):
            return n.getState().contains(pyatspi.STATE_SHOWING)

        def state(n, flag):
            return n.getState().contains(flag)

        def enabled(n):
            return state(n, pyatspi.STATE_ENABLED) and state(n, pyatspi.STATE_SENSITIVE)

        def foreground(handle):
            active = run("xdotool", "getactivewindow")
            return int(active, 0) == int(handle, 0) and int(run("xdotool", "getwindowpid", active)) == pid

        def guard(handle=xid):
            require((handle != xid or visible(window)) and foreground(handle), "native-foreground-owner")

        def labelled(n, text):
            if control_id is not None:
                attrs = n.get_attributes()
                return control_id in (attrs.get("id"), attrs.get("html-id"))
            if name(n) == text:
                return True
            return any(name(relation.getTarget(i)) == text for relation in n.getRelationSet()
                       if relation.getRelationType() == pyatspi.RELATION_LABELLED_BY
                       for i in range(relation.getNTargets()))

        def control(text, kind):
            roles = {"button": "push button", "tab": "page tab", "combo": "combo box"}
            require(control_id or isinstance(text, str), "native-control-selector")

            def find():
                try:
                    return [n for n in nodes()
                            if (state(n, pyatspi.STATE_EDITABLE) if kind == "edit" else n.getRoleName() == roles[kind])
                            and labelled(n, text)]
                except (GLib.Error, ValueError):
                    app.clear_cache()
                    return []

            found = wait_for(find)
            require(len(found) == 1, "native-control-count")
            node = found[0]
            require(enabled(node), "native-control-disabled")
            if not visible(node):
                guard()
                require(node.queryComponent().scrollTo(pyatspi.SCROLL_ANYWHERE), "native-control-scroll")
                require(wait_for(lambda: visible(node)), "native-control-hidden")
            return node

        def extents(n):
            return n.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)

        def click_point(x, y):
            frame = extents(window)
            require(frame.x <= x < frame.x + frame.width and frame.y <= y < frame.y + frame.height,
                    "native-click-outside-window")
            guard()
            run("xdotool", "mousemove", str(x), str(y), "click", "1")

        def click(n):
            require(enabled(n) and visible(n), "native-control-not-actionable")
            rect = extents(n)
            require(rect.width > 0 and rect.height > 0, "native-click-empty-bounds")
            click_point(rect.x + rect.width // 2, rect.y + rect.height // 2)

        def focus(n):
            guard()
            require(enabled(n) and visible(n), "native-control-not-actionable")
            require(n.queryComponent().grabFocus(), "native-control-focus")

        def select(n, index):
            focus(n)
            # Tab commits and leaves the WebKit/GTK combo popup before the next action.
            keys(["alt+Down", "Home", *(["Down"] * index), "Return", "Tab"])
            require(wait_for(lambda: not state(n, pyatspi.STATE_EXPANDED)), "native-combo-expanded")

        def read_text(n):
            text = n.queryText()
            return text.getText(0, text.characterCount)

        def value(n, kind):
            if kind == "edit":
                try:
                    return read_text(n)
                except NotImplementedError:
                    fields = [child for child in n if visible(child) and enabled(child)
                              and state(child, pyatspi.STATE_EDITABLE) and "Text" in child.get_interfaces()]
                    require(len(fields) == 1, "native-edit-text-interface")
                    return read_text(fields[0])
            selected = [child for child in nodes(n)[1:] if state(child, pyatspi.STATE_SELECTED)]
            require(len(selected) == 1, "native-combo-selected-count")
            return name(selected[0])

        def edit(n, text):
            text = literal(text)
            click(n)

            def field_focused():
                return (visible(n) and enabled(n) and state(n, pyatspi.STATE_EDITABLE)
                        and state(n, pyatspi.STATE_FOCUSED))

            require(wait_for(field_focused), "native-edit-focus")
            keys(["ctrl+a", "BackSpace"])
            if text:
                require(field_focused(), "native-edit-focus")
                type_text(text)

        def keys(sequence, handle=xid):
            guard(handle)
            run("xdotool", "key", "--clearmodifiers", *sequence)

        def type_text(text, handle=xid):
            guard(handle)
            run("xdotool", "type", "--clearmodifiers", "--delay", "0", "--", text)

        def snapshot(read, ready=None):
            return atspi_snapshot(read, app.clear_cache, (GLib.Error, ValueError), ready)

        def terminal_focus():
            guard()

            def inputs_now():
                return [n for n in nodes() if name(n) == "Terminal input"
                        and enabled(n) and state(n, pyatspi.STATE_EDITABLE)
                        and state(n, pyatspi.STATE_FOCUSABLE)]

            inputs = snapshot(inputs_now, bool)
            require(len(inputs) == 1, "native-terminal-input-count")
            field = inputs[0]
            if not state(field, pyatspi.STATE_FOCUSED):
                require(field.queryComponent().grabFocus(), "native-terminal-input-focus")
            require(wait_for(lambda: state(field, pyatspi.STATE_FOCUSED)),
                    "native-terminal-input-focus")

        def terminal_type(text):
            # X11/WebKit may drop synthetic keys at zero inter-key delay.
            # Keep exact native terminal input, with pacing to deliver it.
            guard()
            run("xdotool", "type", "--clearmodifiers", "--delay", "30", "--", literal(text))

        def rendered_text(labels):
            require(wait_for(lambda: foreground(xid)), "native-foreground-owner")
            guard()

            def anchor():
                current = snapshot(lambda: [n for n in nodes() if visible(n)])
                dialogs = [n for n in current if n.getRoleName() == "dialog"]
                require(len(dialogs) <= 1 and not (dialogs and expected_version), "native-copy-dialog")
                if dialogs:
                    rect = extents(dialogs[0])
                    require(rect.width > 32 and rect.height > 32, "native-copy-bounds")
                    click_point(rect.x + 32, rect.y + 32)
                else:
                    buttons = [n for n in current if n.getRoleName() == "push button" and name(n) in labels]
                    require(len(buttons) == 1, "native-copy-version-control")
                    rect = extents(buttons[0])
                    require(rect.width > 0 and rect.height > 0, "native-copy-bounds")
                    click_point(rect.x - 3, rect.y + rect.height // 2)

            def clear():
                subprocess.run(["xclip", "-selection", "clipboard", "-in"], input=b"", stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, timeout=5, check=True)

            def read():
                guard()
                try:
                    return run("xclip", "-selection", "clipboard", "-out")
                except subprocess.CalledProcessError:
                    return ""

            return copy_selection(anchor, lambda: keys(["ctrl+a"]), lambda: keys(["ctrl+c"]),
                                  lambda: keys(["Right"]), clear, read)

        def folder(path):
            def chooser():
                active = run("xdotool", "getactivewindow")
                return active if int(active, 0) != int(xid, 0) and foreground(active) else None

            handle = wait_for(chooser)
            require(handle, "native-folder-dialog-unavailable")
            title = run("xdotool", "getwindowname", handle)

            def dialog():
                candidates = [n for n in app if visible(n) and n != window and name(n) == title
                              and n.getRoleName() in {"file chooser", "dialog", "frame"}]
                require(len(candidates) <= 1, "native-folder-dialog-count")
                if candidates and any(n.getRoleName() == "file chooser" for n in nodes(candidates[0])):
                    return candidates[0]
                return None

            picker = wait_for(dialog)
            require(picker, "native-folder-dialog-unavailable")

            def location():
                guard(handle)
                fields = [n for n in nodes(picker) if visible(n) and enabled(n)
                          and state(n, pyatspi.STATE_EDITABLE) and state(n, pyatspi.STATE_FOCUSED)
                          and "Text" in n.get_interfaces()]
                require(len(fields) <= 1, "native-folder-location-count")
                return fields[0] if fields else None

            path_text = literal(str(path))
            # A fresh picker starts in Recent, where Select stays disabled. Enter browse mode first.
            keys(["alt+Home", "ctrl+l"], handle)
            entry = wait_for(location)
            require(entry, "native-folder-location-unavailable")
            keys(["ctrl+a"], handle)
            type_text(path_text, handle)

            # GTK publishes the edited value asynchronously. Verify it while the
            # owned location entry still has focus, before Return can accept it.
            def location_matches():
                current = location()
                # GTK autocompletes an existing directory with a trailing slash.
                return current == entry and read_text(current) in (path_text, f"{path_text}/")

            require(wait_for(location_matches), "native-folder-location-mismatch")

            def closed():
                return not any(int(line.split()[0], 16) == int(handle, 0)
                               for line in run("wmctrl", "-l").splitlines() if line.split())

            keys(["Return"], handle)
            # If Return does not close the picker, do not accept another selection.
            require(wait_for(closed), "native-folder-dialog-not-closed")

        def terminal_close_dialog(action):
            title = "Close OMP Desktop?"

            def managed_dialog():
                # rfd's GTK message dialog has no WM_TRANSIENT_FOR. Pin the
                # distinct EWMH client by both its actual title and Desktop PID.
                handles = []
                for line in run("wmctrl", "-lp").splitlines():
                    parts = line.split(None, 4)
                    if (len(parts) == 5 and parts[4] == title and int(parts[2]) == pid
                            and int(parts[0], 16) != int(xid, 16)):
                        handles.append(parts[0])
                require(len(handles) <= 1, "native-terminal-close-window-count")
                return handles[0] if handles else None

            handle = wait_for(managed_dialog)
            require(handle, "native-terminal-close-window-unavailable")

            def close_buttons():
                try:
                    # GtkMessageDialog names this AT-SPI alert after its type
                    # (e.g. "Warning"); the real title is a child label.
                    app.clear_cache()
                    dialogs = []
                    for alert in app:
                        if (alert.getRoleName() == "alert" and visible(alert)
                                and state(alert, pyatspi.STATE_MODAL)):
                            children = nodes(alert)
                            if any(n.getRoleName() == "label" and name(n) == title and visible(n)
                                   for n in children):
                                dialogs.append(children)
                    require(len(dialogs) <= 1, "native-terminal-close-dialog-count")
                    if not dialogs:
                        return None
                    buttons = {}
                    for n in dialogs[0]:
                        if n.getRoleName() == "push button" and visible(n) and enabled(n):
                            text = name(n)
                            if text in {"Keep open", "Close and stop"}:
                                require(text not in buttons, "native-terminal-close-button-count")
                                buttons[text] = n
                    return buttons if len(buttons) == 2 else None
                except (GLib.Error, ValueError):
                    return None

            buttons = wait_for(close_buttons)
            require(buttons, "native-terminal-close-confirmation-unavailable")
            require(managed_dialog() == handle, "native-terminal-close-window-changed")
            if foreground(xid):
                # A parentless GTK dialog can map without receiving WM focus.
                # Activate only this verified dialog, and only from our main window.
                run("wmctrl", "-ia", handle)
            require(wait_for(lambda: foreground(handle)), "native-terminal-close-window-not-focused")
            button = buttons[action].queryAction()
            require(button.nActions == 1 and button.getName(0) == "click",
                    "native-terminal-close-button-action")
            guard(handle)
            require(button.doAction(0), "native-terminal-close-button-action")
            require(wait_for(lambda: not any(int(line.split()[0], 16) == int(handle, 0)
                                              for line in run("wmctrl", "-l").splitlines() if line.split())),
                    "native-terminal-close-dialog-still-open")

        def capture(path):
            guard()
            run("import", "-window", xid, str(path))
            from PIL import Image
            with Image.open(path) as image:
                require(image.width >= 800 and image.height >= 500)
                require(len(image.convert("RGB").resize((64, 48)).getcolors(3072) or []) >= 9)

        def close():
            run("wmctrl", "-ic", xid)

        identity = {"pid": pid, "path": str(executable), "xid": xid,
                    "nativeExecutable": os.readlink(f"/proc/{pid}/exe"),
                    "nativeExecutableSha256": file_hash(Path(f"/proc/{pid}/exe")),
                    "backend": "AT-SPI2 / X11", "visible": True}

    if operation == "observe":
        wanted = q["texts"]
        absent = q.get("absentTexts", [])
        require(all(isinstance(items, list) and all(isinstance(item, str) for item in items)
                    for items in (wanted, absent)), "native-invalid-text-probes")
        if copying:
            text = rendered_text(version_labels)
            texts = [text]
            identity["textObservation"] = "owned native selection/copy; clipboard cleared; raw text not retained"
            if expected_version is not None:
                # The update button's accessible name is an action, not its visible version.
                # Parse the first brand, not a later transcript or notice mentioning a version.
                brand = HEADER_BRAND.search(text)
                version = HEADER_VERSION.match(text, brand.start()) if brand else None
                require(version, "native-header-version-unselected")
                require(version.group(1) == expected_version, "native-header-version-mismatch")
                identity["observedVersion"] = version.group(1)
                identity["versionObservation"] = identity["textObservation"]
        else:
            # PTY-sensitive reads never click, copy, refocus or resize the app.
            texts = []
            for n in (nodes() if wanted or absent else []):
                if not visible(n):
                    continue
                texts.append(name(n))
                if not windows:
                    try:
                        t = n.queryText()
                        texts.append(t.getText(0, min(t.characterCount, 4096)))
                    except NotImplementedError:
                        pass
        require(all(any(needle in text for text in texts) for needle in wanted), "expected-text-missing")
        require(not any(any(needle in text for text in texts) for needle in absent), "unexpected-text-present")
        identity["observedTexts"] = wanted  # Request probes only, not native or clipboard data.
    elif operation == "click":
        click(control(label, q["kind"]))
    elif operation == "select":
        index = q["index"]
        require(type(index) is int and 0 <= index <= 100, "native-invalid-combo-index")
        select(control(label, "combo"), index)
    elif operation == "focus":
        focus(control(label, q["kind"]))
    elif operation == "value":
        kind = q.get("kind", "combo")
        require(isinstance(q["expected"], str), "native-invalid-expected-value")
        require(value(control(label, kind), kind) == q["expected"], "native-control-value-mismatch")
    elif operation == "edit":
        edit(control(label, "edit"), q["text"])
    elif operation == "shortcut":
        shortcuts = {
            "open-folder": ("^+o", ["ctrl+shift+o"]),
            "new-session": ("^n", ["ctrl+n"]),
        }
        require(label in shortcuts, "native-unsupported-shortcut")
        keys(shortcuts[label][0 if windows else 1])
    elif operation == "folder":
        path = Path(q["path"]).resolve(strict=True)
        require(within(root, path) and path.is_dir())
        folder(path)
    elif operation == "terminal-text":
        text = q["text"]
        require(isinstance(text, str) and 0 < len(text) <= 128 and re.fullmatch(r"[a-z0-9]+", text),
                "native-invalid-terminal-text")
        # Only close the session-scoped OMP toast, if it is covering this fixture.
        # Do not dismiss the Desktop updater or change notification settings.
        def read_notice_buttons():
            return [n for n in nodes() if visible(n) and name(n) == "Do not remind me in this session"
                    and (n.element_info.control_type == "Button" if windows else n.getRoleName() == "push button")]

        guard()
        buttons = read_notice_buttons() if windows else snapshot(read_notice_buttons)
        require(len(buttons) <= 1, "native-runtime-notice-count")
        if buttons:
            click(buttons[0])
            if windows:
                require(wait_for(lambda: not read_notice_buttons()), "native-runtime-notice-not-closed")
            else:
                snapshot(read_notice_buttons, lambda rows: not rows)
        identity["runtimeSessionNoticeDismissed"] = bool(buttons)
        terminal_focus()
        terminal_type(text)
    elif operation == "dismiss-runtime-update-notice":
        require(windows and q.get("pid") == pid, "native-runtime-notice-owner")
        title = "A new OMP version is available"

        def titles():
            return [n for n in nodes() if visible(n) and name(n) == title]

        guard()
        notices = titles()
        require(len(notices) <= 1, "native-runtime-notice-count")
        identity["runtimeNoticeDismissed"] = False
        if notices:
            def buttons(container):
                return [n for n in container.descendants(control_type="Button") if visible(n)]

            update = [n for n in buttons(window) if name(n) == "Update OMP"]
            require(len(update) == 1, "native-runtime-notice-action")
            container = update[0].parent()
            for _ in range(4):
                require(container.element_info.control_type not in {"Document", "Window"},
                        "native-runtime-notice-group")
                if name(container) == title or any(name(n) == title and visible(n)
                                                    for n in container.descendants()):
                    break
                container = container.parent()
            else:
                raise NativeContractError("native-runtime-notice-group")
            actions = buttons(container)
            label = "Do not remind me in this session"
            dismissal = [n for n in actions if name(n) == label]
            if not dismissal:
                # Only in the fresh test profile and inside the identified OMP notice.
                label = "Remind me in 5 hours"
                primary = update[0].rectangle()
                dismissal = [n for n in actions if name(n) == label
                             and n.rectangle().left >= primary.right
                             and primary.top <= n.rectangle().top < primary.bottom]
            require(len(dismissal) == 1, "native-runtime-notice-dismissal")
            require(len(titles()) == 1, "native-runtime-notice-changed")
            click(dismissal[0])
            require(wait_for(lambda: not titles()), "native-runtime-notice-not-closed")
            identity.update(runtimeNoticeDismissed=True, runtimeNoticeDismissal=label)
    elif operation == "terminal-keys":
        # Space skips the splash; it never confirms provider setup.
        require(q["keys"] == "space", "native-unsupported-terminal-key")
        terminal_focus()
        keys("{SPACE}" if windows else ["space"])
    elif operation == "terminal-ocr":
        # Canvas TUI is read from the real mapped surface, never DOM/testhook output.
        with tempfile.TemporaryDirectory(prefix="native-ocr-", dir=root) as temp:
            image_path = Path(temp) / "surface.png"
            capture(image_path)
            pass_name = match_terminal_pixels(image_path, q["patterns"], q["tesseract"])
            identity["terminalObservation"] = q["label"]
        identity["method"] = f"native-window crop, 2x LANCZOS screenshot OCR ({pass_name}); raw text not retained"
    elif operation == "runtime-process":
        runtime = Path(q["runtime"]).resolve(strict=True)
        project = Path(q["project"]).resolve(strict=True)
        require(within(root, project))
        if windows:
            child_pid, create_time = windows_terminal_runtime(pid, runtime, project)
            pty = "Windows native child in Desktop terminal (ConPTY launcher)"
        else:
            import termios

            parents, matches = {pid}, []
            for _ in range(8):
                previous = set(parents)
                for entry in Path("/proc").iterdir():
                    if not entry.name.isdigit():
                        continue
                    try:
                        status = (entry / "status").read_text()
                        parent = int(re.search(r"^PPid:\s+(\d+)", status, re.MULTILINE).group(1))
                        if parent in parents:
                            parents.add(int(entry.name))
                    except (OSError, AttributeError):
                        continue
                if parents == previous:
                    break
            for child in parents - {pid}:
                try:
                    proc = Path(f"/proc/{child}")
                    if (proc / "exe").resolve() == runtime and (proc / "cwd").resolve() == project:
                        # The runtime also launches same-executable workers without a PTY.
                        if not os.readlink(proc / "fd/0").startswith("/dev/pts/"):
                            continue
                        fd = os.open(proc / "fd/0", os.O_RDONLY | os.O_NOCTTY | os.O_NONBLOCK)
                        try:
                            input_flags = termios.tcgetattr(fd)[3]
                        finally:
                            os.close(fd)
                        require(not input_flags & termios.ICANON, "native-pty-input-not-ready")
                        matches.append(child)
                except OSError:
                    continue
            require(len(matches) == 1, "native-pty-match-count")
            child_pid, pty = matches[0], "Linux /dev/pts stdin, noncanonical input and owned Desktop ancestry"
        identity["runtime"] = {"pid": child_pid, "path": str(runtime),
                               "sha256": file_hash(runtime), "cwd": str(project), "pty": pty}
        if windows:
            identity["runtime"]["createTime"] = create_time
    elif operation == "terminal-close-dialog":
        require(q.get("pid") == pid and label in {"Keep open", "Close and stop"},
                "native-terminal-close-dialog-request")
        terminal_close_dialog(label)
        identity["terminalCloseAction"] = label
    elif operation == "escape":
        keys("{ESC}" if windows else ["Escape"])
    elif operation == "close":
        close()
    else:
        raise NativeContractError("native-unsupported-operation")
    if q.get("screenshot"):
        path = Path(q["screenshot"])
        evidence = Path(q["evidence"]).resolve(strict=True)
        require(within(Path(os.environ["RUNNER_TEMP"]).resolve(strict=True), evidence))
        require(path.parent.resolve() == evidence and not path.exists() and path.suffix == ".png")
        capture(path)
        if q.get("theme"):
            from PIL import Image, ImageStat
            require(q["theme"] in {"dark", "light"})
            with Image.open(path) as image:
                width, height = image.size
                surface = image.convert("L").crop((int(width * .45), int(height * .4),
                                                    int(width * .9), int(height * .75)))
                luminance = ImageStat.Stat(surface).mean[0]
            require((luminance > 128) == (q["theme"] == "light"))
            identity["themeSurface"] = {"expected": q["theme"], "meanLuminance": luminance}
    return identity


if __name__ == "__main__":
    try:
        request = json.loads(sys.stdin.buffer.read().decode("utf-8"))
        print(json.dumps(main(request)))
    except Exception as error:
        # Only bounded static codes. Never expose OS exceptions, values, or native text.
        print(json.dumps({"error": "Owned native UI operation unavailable or assertion failed",
                          "code": error.args[0] if isinstance(error, NativeContractError) else "native-api"}))
        sys.exit(1)
