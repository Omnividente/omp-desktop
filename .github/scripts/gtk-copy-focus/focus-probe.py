#!/usr/bin/env python3
"""Read-only stock WebKitGTK focus probe. No Desktop build, profile, or network."""
import ctypes as C
import json
import os
import sys
from pathlib import Path

P=C.c_void_p
I=C.c_int
U=C.c_uint
S=C.c_char_p
gtk=C.CDLL("libgtk-3.so.0")
web=C.CDLL("libwebkit2gtk-4.1.so.0")
gobj=C.CDLL("libgobject-2.0.so.0")

def bind(lib,name,args,result):
    fn=getattr(lib,name)
    fn.argtypes=args
    fn.restype=result
    return fn

major=bind(web,"webkit_get_major_version",[],U)
minor=bind(web,"webkit_get_minor_version",[],U)
micro=bind(web,"webkit_get_micro_version",[],U)
version=f"{major()}.{minor()}.{micro()}"
if sys.argv[1:]==["--version"]:
    print(version)
    raise SystemExit(0)

assert len(sys.argv)==2
variant=sys.argv[1]
assert variant in {"reverse-implicit-dynamic","reverse-explicit-dynamic","reverse-implicit-group-plain","reverse-implicit-static","forward-implicit-dynamic","forward-explicit-dynamic"}
init=bind(gtk,"gtk_init_check",[P,P],I)
if not init(None,None):
    print(json.dumps({"status":"no-display","engine":version}),flush=True)
    raise SystemExit(2)

new_window=bind(gtk,"gtk_window_new",[I],P)
set_title=bind(gtk,"gtk_window_set_title",[P,S],None)
set_size=bind(gtk,"gtk_window_set_default_size",[P,I,I],None)
set_decorated=bind(gtk,"gtk_window_set_decorated",[P,I],None)
add=bind(gtk,"gtk_container_add",[P,P],None)
show=bind(gtk,"gtk_widget_show_all",[P],None)
main=bind(gtk,"gtk_main",[],None)
new_context=bind(web,"webkit_web_context_new_ephemeral",[],P)
is_ephemeral=bind(web,"webkit_web_context_is_ephemeral",[P],I)
new_view=bind(web,"webkit_web_view_new_with_context",[P],P)
get_settings=bind(web,"webkit_web_view_get_settings",[P],P)
get_tabs=bind(web,"webkit_settings_get_enable_tabs_to_links",[P],I)
load_html=bind(web,"webkit_web_view_load_html",[P,S,S],None)
get_title=bind(web,"webkit_web_view_get_title",[P],S)
connect=bind(gobj,"g_signal_connect_data",[P,S,P,P,P,I],C.c_ulong)

window=new_window(0)
context=new_context()
assert context and is_ephemeral(context)
view=new_view(context)
assert window and view
set_title(window,b"OMP Copy Focus Probe")
set_size(window,800,480)
set_decorated(window,0)
add(window,view)
settings=get_settings(view)
assert settings
print(json.dumps({"status":"engine","variant":variant,"engine":version,"enableTabsToLinks":bool(get_tabs(settings)),"pid":os.getpid(),"ephemeral":True}),flush=True)

@C.CFUNCTYPE(None,P,P,P)
def title_changed(obj,_spec,_data):
    raw=get_title(obj)
    if raw and raw.startswith(b"TRACE "):
        print(raw[6:].decode("utf-8"),flush=True)

connect(view,b"notify::title",C.cast(title_changed,P),None,None,0)
html=(Path(__file__).with_name("focus-probe.html").read_text(encoding="utf-8").replace("__VARIANT__",variant)).encode("utf-8")
load_html(view,html,b"about:blank")
show(window)
main()
