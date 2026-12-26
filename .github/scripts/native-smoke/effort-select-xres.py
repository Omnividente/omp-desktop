#!/usr/bin/env python3
"""Read-only local X11 ownership witness for an isolated hosted Xvfb."""
import ctypes as C
import json
import sys

W = C.c_ulong
I = C.c_int
L = C.c_long
P = C.c_void_p
PI = C.POINTER(I)
PW = C.POINTER(W)


class Resource(C.Structure):
    _fields_ = [("base", W), ("mask", W)]


class Spec(C.Structure):
    _fields_ = [("client", W), ("mask", C.c_uint)]


class Value(C.Structure):
    _fields_ = [("spec", Spec), ("length", L), ("value", P)]


RPtr = C.POINTER(Resource)
VPtr = C.POINTER(Value)
Result = {"status": "failed", "stage": "arguments"}
display = None
xlib = None
errors = []


def require(condition, code):
    if not condition:
        raise RuntimeError(code)


def bind(library, name, returns, *args):
    f = getattr(library, name)
    f.restype = returns
    f.argtypes = args
    return f


def xid(text):
    n = int(text, 10)
    require(0 < n <= 0xffffffff, "argument-range")
    return n


try:
    require(len(sys.argv) in (5, 7), "argument-count")
    mode = sys.argv[1]
    require((mode == "focus" and len(sys.argv) == 5) or
            (mode == "pointer" and len(sys.argv) == 7), "argument-mode")
    root, owner, expected_pid = map(xid, sys.argv[2:5])
    require(owner != root and expected_pid <= 0x7fffffff, "argument-owner")
    expected = None
    if mode == "pointer":
        expected = tuple(map(int, sys.argv[5:7]))
        require(0 <= expected[0] < 1680 and 0 <= expected[1] < 1050, "argument-point")
    Result.update(mode=mode, root=root, owner=owner, point=expected)

    Result["stage"] = "load-libraries"
    xlib = C.CDLL("libX11.so.6")
    xres = C.CDLL("libXRes.so.1")
    open_display = bind(xlib, "XOpenDisplay", P, C.c_char_p)
    close_display = bind(xlib, "XCloseDisplay", I, P)
    root_window = bind(xlib, "XDefaultRootWindow", W, P)
    free = bind(xlib, "XFree", I, P)
    sync = bind(xlib, "XSync", I, P, I)
    query_tree = bind(xlib, "XQueryTree", I, P, W, PW, PW, C.POINTER(PW), C.POINTER(C.c_uint))
    query_pointer = bind(xlib, "XQueryPointer", I, P, W, PW, PW, PI, PI, PI, PI, C.POINTER(C.c_uint))
    get_focus = bind(xlib, "XGetInputFocus", I, P, PW, PI)
    error_type = C.CFUNCTYPE(I, P, P)

    @error_type
    def error_handler(_display, _event):
        errors.append(True)
        return 0

    set_error = bind(xlib, "XSetErrorHandler", P, error_type)
    ext = bind(xres, "XResQueryExtension", I, P, PI, PI)
    version = bind(xres, "XResQueryVersion", I, P, PI, PI)
    clients = bind(xres, "XResQueryClients", I, P, PI, C.POINTER(RPtr))
    client_ids = bind(xres, "XResQueryClientIds", I, P, L, C.POINTER(Spec), C.POINTER(L), C.POINTER(VPtr))
    client_pid = bind(xres, "XResGetClientPid", I, C.POINTER(Value))
    destroy_ids = bind(xres, "XResClientIdsDestroy", None, L, VPtr)

    Result["stage"] = "open-display"
    display = open_display(None)
    require(display and root_window(display) == root, "display-root")
    set_error(error_handler)

    Result["stage"] = "xres-version"
    event_base, error_base, major, minor = I(), I(), I(), I()
    require(ext(display, C.byref(event_base), C.byref(error_base)) and
            version(display, C.byref(major), C.byref(minor)), "xres-unavailable")
    Result["version"] = [major.value, minor.value]
    require((major.value, minor.value) >= (1, 2), "xres-version")

    def parent(window):
        actual_root, p, children, count = W(), W(), PW(), C.c_uint()
        ok = query_tree(display, window, C.byref(actual_root), C.byref(p),
                        C.byref(children), C.byref(count))
        if children:
            free(C.cast(children, P))
        require(ok and actual_root.value == root, "query-tree")
        return p.value

    def chain(window):
        found = []
        for _ in range(16):
            require(0 < window <= 0xffffffff and window not in found, "tree-identity")
            found.append(window)
            if window == root:
                return found
            window = parent(window)
        raise RuntimeError("tree-depth")

    Result["stage"] = "xres-clients"
    count, resources = I(), RPtr()
    require(clients(display, C.byref(count), C.byref(resources)), "xres-clients")
    try:
        require(resources and 1 <= count.value <= 256, "xres-client-count")
        ranges = [(resources[i].base, resources[i].mask) for i in range(count.value)]
        require(all(0 <= a <= 0xffffffff and 0 <= b <= 0xffffffff and a & b == 0
                    for a, b in ranges), "xres-client-range")
    finally:
        if resources:
            free(C.cast(resources, P))

    def resource(window):
        matches = [(a, b) for a, b in ranges if (window & ~b) == a]
        require(len(matches) <= 1, "xres-client-ambiguous")
        return matches[0] if matches else None

    def server_pid(window):
        selected, n, values = Spec(window, 2), L(), VPtr()
        status = client_ids(display, 1, C.byref(selected), C.byref(n), C.byref(values))
        # libXRes XResQueryClientIds uses Success=0 (unlike the older Bool calls).
        require(status == 0, "xres-client-id")
        try:
            require(n.value in (0, 1), "xres-client-id-count")
            if n.value == 0:
                return None
            require(values and values[0].spec.mask == 2 and
                    resource(values[0].spec.client) == resource(window) and
                    values[0].length >= 4 and values[0].value, "xres-client-id-shape")
            found = client_pid(C.byref(values[0]))
            return found if found > 0 else None
        finally:
            if values:
                destroy_ids(n, values)

    Result["stage"] = "browser-client"
    owner_chain = chain(owner)
    owner_resource = resource(owner)
    require(owner_resource is not None, "browser-xres-resource")
    owner_pid = server_pid(owner)
    Result["ownerChain"] = owner_chain
    Result["ownerPidMatches"] = owner_pid == expected_pid
    require(owner_pid == expected_pid, "browser-xres-pid")

    def describe(window):
        if window == root:
            return {"id": window, "sameClient": False, "localPid": "root"}
        actual = resource(window)
        same = actual is not None and actual == owner_resource
        found = owner_pid if same else server_pid(window) if actual is not None else None
        return {"id": window, "sameClient": same,
                "localPid": "browser" if found == expected_pid else
                            "unknown" if found is None else "foreign"}

    def assess(actual_chain, allow_frame):
        nodes = [describe(w) for w in actual_chain]
        target = nodes[0]
        id_ = target["id"]
        owned = target["sameClient"] or target["localPid"] == "browser"
        if id_ == owner and owned:
            relation = "client"
        elif owner in actual_chain and owned:
            relation = "child"
        elif allow_frame and id_ != root and id_ in owner_chain:
            relation = "frame"
        elif target["sameClient"]:
            relation = "xres-client"
        elif target["localPid"] == "browser":
            relation = "xres-pid"
        else:
            relation = "foreign"
        return {"window": id_, "chain": nodes, "relation": relation}

    Result["stage"] = "focus-chain"
    focus, revert = W(), I()
    get_focus(display, C.byref(focus), C.byref(revert))
    # None and PointerRoot are not concrete windows, and cannot authorize input.
    Result["focus"] = assess(chain(focus.value), True) if focus.value > 1 else {
        "window": focus.value, "chain": [], "relation": "foreign"}

    if mode == "pointer":
        Result["stage"] = "query-pointer"
        descending = [root]
        for _ in range(15):
            actual_root, child, rx, ry, wx, wy, mask = W(), W(), I(), I(), I(), I(), C.c_uint()
            require(query_pointer(display, descending[-1], C.byref(actual_root), C.byref(child),
                                  C.byref(rx), C.byref(ry), C.byref(wx), C.byref(wy), C.byref(mask))
                    and actual_root.value == root, "query-pointer")
            Result["actualPoint"] = [rx.value, ry.value]
            require((rx.value, ry.value) == expected, "pointer-coordinate")
            if not child.value:
                break
            require(child.value not in descending and parent(child.value) == descending[-1],
                    "pointer-tree")
            descending.append(child.value)
        else:
            raise RuntimeError("pointer-depth")
        Result["stage"] = "pointer-client"
        actual_chain = chain(descending[-1])
        require(actual_chain == list(reversed(descending)), "pointer-chain-changed")
        Result["pointer"] = assess(actual_chain, False)

    Result["stage"] = "sync"
    sync(display, 0)
    require(not errors, "x11-error")
    Result["stage"] = "complete"
    Result["status"] = "observed"
except RuntimeError as err:
    code = str(err)
    Result["code"] = code if len(code) < 64 and all(c.isascii() and (c.islower() or c.isdigit() or c == "-") for c in code) else "native-error"
except (OSError, ValueError, TypeError, AttributeError):
    Result["code"] = "native-library-or-argument"
except Exception:
    Result["code"] = "native-error"
finally:
    if display:
        close_display(display)
    print(json.dumps(Result, separators=(",", ":"), ensure_ascii=True))
