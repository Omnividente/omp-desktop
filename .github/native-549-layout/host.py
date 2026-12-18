#!/usr/bin/python3
# Only a new, private Xvfb display, never a user's desktop.
from pathlib import Path
import hashlib, json, os, sys
import gi
gi.require_version("Gtk","3.0")
gi.require_version("WebKit2","4.1")
from gi.repository import Gtk, WebKit2, GLib
page=Path("geometry.html").resolve(strict=True)
dest=Path("geometry-result.json")
width=int(os.environ["RATES_WIDTH"])
if width not in (340,780) or dest.exists() or os.environ.get("RUNNER_ENVIRONMENT")!="github-hosted" or os.environ.get("OMP_LAYOUT_XVFB")!="1":
    sys.exit("Fresh hosted width run required")
print("WEBKITGTK",WebKit2.get_major_version(),WebKit2.get_minor_version(),WebKit2.get_micro_version(),flush=True)
manager=WebKit2.UserContentManager()
window=Gtk.Window()
window.set_decorated(False)
window.set_default_size(width,650)
window.set_accept_focus(False)
window.set_resizable(False)
context=WebKit2.WebContext.new_ephemeral()
view=WebKit2.WebView(web_context=context,user_content_manager=manager)
view.set_size_request(width,650)
def received(_manager,value):
    raw=value.get_js_value().to_string()
    if view.get_uri()!=page.as_uri() or len(raw)>100000:
        Gtk.main_quit()
        return
    with dest.open("x",encoding="utf-8") as f:
        json.dump(json.loads(raw),f)
    Gtk.main_quit()
manager.connect("script-message-received::layout",received)
if not manager.register_script_message_handler("layout"):
    sys.exit("WebKit GTK reporting unavailable")
def timeout():
    Gtk.main_quit()
    return False
window.add(view)
window.show_all()
GLib.timeout_add_seconds(45,timeout)
view.load_uri(page.as_uri())
Gtk.main()
window.destroy()
if not dest.is_file():
    sys.exit("WebKitGTK did not produce a layout result")
