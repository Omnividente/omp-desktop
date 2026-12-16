#!/usr/bin/python3
# Fail closed: only used on a runner-owned virtual display.
import os
from pathlib import Path
import gi
gi.require_version("Gtk","3.0")
gi.require_version("GdkX11","3.0")
from gi.repository import Gtk, GdkX11
root=Path(os.environ["OMP_PROOF_ROOT"]).resolve(strict=True)
assert os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("RUNNER_ENVIRONMENT")=="github-hosted"
assert Path(os.environ["RUNNER_TEMP"]).resolve(strict=True) in root.parents
window=Gtk.Window(title="Owned OMP proof focus sink")
window.set_default_size(110,45)
window.move(1420,40)
window.connect("destroy", Gtk.main_quit)
window.show_all()
with (root/"inert-ready").open("x",encoding="ascii") as f:
    f.write(str(GdkX11.X11Window.get_xid(window.get_window())))
Gtk.main()
