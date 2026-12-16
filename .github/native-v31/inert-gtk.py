#!/usr/bin/python3
# Fail closed: only used on a runner-owned virtual display.
import os
import sys
from pathlib import Path
import gi
gi.require_version("Gtk","3.0")
gi.require_version("Gdk","3.0")
gi.require_version("GdkX11","3.0")
from gi.repository import Gdk, Gtk, GdkX11
root=Path(os.environ["OMP_PROOF_ROOT"]).resolve(strict=True)
assert os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("RUNNER_ENVIRONMENT")=="github-hosted"
assert Path(os.environ["RUNNER_TEMP"]).resolve(strict=True) in root.parents
if not os.environ.get("DISPLAY","").startswith(":") or not os.environ.get("XAUTHORITY"):
    raise RuntimeError("expected isolated local Xvfb")
# Only read the main Return bit on the isolated Xvfb display. Do not treat
# successful command invocation as proof that a physical release occurred.
if sys.argv[1:]==["--return-state"]:
    import ctypes as c
    x=c.CDLL("libX11.so.6")
    x.XOpenDisplay.argtypes=[c.c_char_p]
    x.XOpenDisplay.restype=c.c_void_p
    x.XKeysymToKeycode.argtypes=[c.c_void_p,c.c_ulong]
    x.XKeysymToKeycode.restype=c.c_ubyte
    x.XQueryKeymap.argtypes=[c.c_void_p,c.POINTER(c.c_ubyte)]
    x.XCloseDisplay.argtypes=[c.c_void_p]
    display=x.XOpenDisplay(None)
    if not display: raise RuntimeError("no owned display")
    try:
        code=x.XKeysymToKeycode(display,Gdk.KEY_Return)
        bits=(c.c_ubyte*32)()
        if code<8 or not x.XQueryKeymap(display,bits): raise RuntimeError("no main Return state")
        print("down" if bits[code>>3]&(1<<(code&7)) else "up")
    finally: x.XCloseDisplay(display)
    sys.exit(0)
window=Gtk.Window(title="Owned OMP proof focus sink")
window.set_default_size(110,45)
window.move(1420,40)
window.connect("destroy", Gtk.main_quit)
def released(win,event):
    if event.keyval==Gdk.KEY_Return and not event.send_event and win.is_active():
        with (root/"inert-release").open("x",encoding="ascii") as f:
            f.write(str(GdkX11.X11Window.get_xid(win.get_window())))
    return False
window.connect("key-release-event", released)
window.show_all()
with (root/"inert-ready").open("x",encoding="ascii") as f:
    f.write(str(GdkX11.X11Window.get_xid(window.get_window())))
Gtk.main()
