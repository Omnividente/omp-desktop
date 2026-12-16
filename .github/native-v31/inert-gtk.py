#!/usr/bin/python3
# Fail closed: only used on a runner-owned virtual display.
import ctypes as C
import os
import re
import sys
from pathlib import Path

root=Path(os.environ["OMP_PROOF_ROOT"]).resolve(strict=True)
tmp=Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
display=os.environ.get("DISPLAY","")
private=Path(os.environ["OMP_PROOF_X11_DIR"])
auth=Path(os.environ["XAUTHORITY"])


def need(ok,reason):
    if not ok:
        raise RuntimeError(reason)


def argv(pid):
    return Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")


def admit_display():
    need(os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("RUNNER_ENVIRONMENT")=="github-hosted"
         and tmp in root.parents and tmp in private.parents and re.fullmatch(r":[0-9]{1,4}",display)
         and private.resolve(strict=True)==private and private.stat().st_uid==os.getuid()
         and (private.stat().st_mode & 0o777)==0o700 and auth.parent==private
         and auth.is_file() and auth.resolve(strict=True)==auth and auth.stat().st_uid==os.getuid()
         and not (auth.stat().st_mode & 0o077), "not an isolated X authority")
    pid=os.getppid()
    for _ in range(12):
        if pid<=1:
            break
        if b"/usr/bin/xvfb-run" in argv(pid):
            children=Path(f"/proc/{pid}/task/{pid}/children").read_text().split()
            own=[]
            for n in children:
                try:
                    if Path(f"/proc/{n}/exe").resolve(strict=True)!=Path("/usr/bin/Xvfb").resolve(strict=True):
                        continue
                    a=argv(n)
                    if (display.encode() in a and a[a.index(b"-auth")+1]==os.fsencode(auth)
                        and a[a.index(b"-nolisten")+1]==b"tcp"):
                        own.append(n)
                except (OSError,ValueError,IndexError):
                    continue
            need(len(own)==1,"not the owned no-TCP Xvfb")
            return
        status=Path(f"/proc/{pid}/status").read_text()
        pid=int(next(line.split()[1] for line in status.splitlines() if line.startswith("PPid:")))
    raise RuntimeError("no owned xvfb-run ancestor")


def input_state(client):
    # XGetInputFocus can name a child of the host window. Only the exact
    # already-owned client or its descendant is acceptable.
    X=C.CDLL("libX11.so.6")
    D,U,I,P=C.c_void_p,C.c_ulong,C.c_int,C.POINTER
    for name,result,args in (
        ("XOpenDisplay",D,[C.c_char_p]), ("XCloseDisplay",I,[D]),
        ("XGetInputFocus",I,[D,P(U),P(I)]),
        ("XQueryTree",I,[D,U,P(U),P(U),P(P(U)),P(C.c_uint)]),
        ("XKeysymToKeycode",C.c_ubyte,[D,U]), ("XQueryKeymap",I,[D,P(C.c_ubyte)]),
        ("XFree",I,[D]),
    ):
        f=getattr(X,name)
        f.restype,f.argtypes=result,args
    d=X.XOpenDisplay(None)
    need(d,"no owned display")
    try:
        win,revert=U(),I()
        need(X.XGetInputFocus(d,C.byref(win),C.byref(revert)),"no X11 input focus")
        focus=win.value
        for _ in range(24):
            if focus<=1 or focus==client:
                break
            root_xid,parent,kids,count=U(),U(),P(U)(),C.c_uint()
            ok=X.XQueryTree(d,focus,C.byref(root_xid),C.byref(parent),C.byref(kids),C.byref(count))
            if kids:
                X.XFree(kids)
            if not ok or focus==root_xid.value:
                break
            focus=parent.value
        if focus!=client:
            print("other")
            return
        code=X.XKeysymToKeycode(d,0xFF0D)  # XK_Return, not keypad Enter.
        keys=(C.c_ubyte*32)()
        need(code>=8 and X.XQueryKeymap(d,keys),"no main Return state")
        print(f"{code}:" + ("down" if keys[code>>3]&(1<<(code&7)) else "up"))
    finally:
        X.XCloseDisplay(d)


admit_display()
if sys.argv[1:]==["--check-display"]:
    print("owned")
    sys.exit(0)
if len(sys.argv)==3 and sys.argv[1]=="--input-state":
    wid=int(sys.argv[2])
    need(1<wid<=0xFFFFFFFF,"invalid owned XID")
    input_state(wid)
    sys.exit(0)
need(len(sys.argv)==1,"unexpected owned sink argument")

import gi
gi.require_version("Gtk","3.0")
gi.require_version("Gdk","3.0")
gi.require_version("GdkX11","3.0")
from gi.repository import Gdk, Gtk, GdkX11

window=Gtk.Window(title="Owned OMP proof focus sink")
window.set_default_size(110,45)
window.move(1420,40)
window.connect("destroy", Gtk.main_quit)
def xid(win):
    return GdkX11.X11Window.get_xid(win.get_window())
def released(win,event):
    if event.keyval==Gdk.KEY_Return and not event.send_event and win.is_active():
        with (root/"inert-release").open("x",encoding="ascii") as f:
            f.write(f"{os.getpid()}:{xid(win)}:{int(event.hardware_keycode)}")
    return False
window.connect("key-release-event", released)
window.show_all()
with (root/"inert-ready").open("x",encoding="ascii") as f:
    f.write(str(xid(window)))
Gtk.main()
