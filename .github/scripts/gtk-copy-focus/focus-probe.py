#!/usr/bin/env python3
"""Read-only stock WebKitGTK focus probe. No Desktop build, profile, or network."""
import ctypes as C
import json
import math
import os
import sys
from pathlib import Path

P=C.c_void_p
I=C.c_int
U=C.c_uint
S=C.c_char_p
Z=C.c_size_t
gtk=C.CDLL("libgtk-3.so.0")
web=C.CDLL("libwebkit2gtk-4.1.so.0")
jsc=C.CDLL("libjavascriptcoregtk-4.1.so.0")
glib=C.CDLL("libglib-2.0.so.0")
gobj=C.CDLL("libgobject-2.0.so.0")
MAX_FRAME=32768
VARIANTS={"reverse-implicit-dynamic","reverse-explicit-dynamic","reverse-implicit-group-plain","reverse-implicit-static","forward-implicit-dynamic","forward-explicit-dynamic"}
MILESTONES={"ready","copy-inserted","click-settled","keydown-settled","keyup-settled"}

class TransportError(Exception):
    pass

def need(condition,code):
    if not condition: raise TransportError(code)

def bind(lib,name,args,result):
    fn=getattr(lib,name)
    fn.argtypes=args
    fn.restype=result
    return fn

major=bind(web,"webkit_get_major_version",[],U)
minor=bind(web,"webkit_get_minor_version",[],U)
micro=bind(web,"webkit_get_micro_version",[],U)
version=f"{major()}.{minor()}.{micro()}"

# JavascriptResult owns the borrowed JSCValue. to_string_as_bytes returns a
# separately owned GBytes with exact UTF-8 length (including any embedded NUL).
# Unlike a title/C-string channel, neither title limits nor NUL truncation can
# silently change the received frame.
is_string=bind(jsc,"jsc_value_is_string",[P],I)
to_bytes=bind(jsc,"jsc_value_to_string_as_bytes",[P],P)
bytes_size=bind(glib,"g_bytes_get_size",[P],Z)
bytes_data=bind(glib,"g_bytes_get_data",[P,C.POINTER(Z)],P)
bytes_unref=bind(glib,"g_bytes_unref",[P],None)

def read_jsc(value):
    need(value and is_string(value),"non-string")
    owned=to_bytes(value)
    need(owned,"missing-bytes")
    try:
        size=bytes_size(owned)
        need(0<size<=MAX_FRAME,"frame-size")
        reported=Z()
        data=bytes_data(owned,C.byref(reported))
        need(data and reported.value==size,"frame-length")
        return C.string_at(data,size)
    finally:
        bytes_unref(owned)

def strict_pairs(pairs):
    out={}
    for key,value in pairs:
        need(key not in out,"duplicate-key")
        out[key]=value
    return out

def reject_constant(_):
    raise TransportError("nonfinite")

def keys(value,expected):
    return type(value) is dict and set(value)==set(expected)

def text(value):
    return value is None or (type(value) is str and len(value)<=64 and all(32<=ord(c)<=126 for c in value))

def numeric(value):
    return type(value) in (int,float) and -1e9<=value<=1e9 and math.isfinite(value)

def geometry(value):
    return value is None or (
        keys(value,("x","y","w","h","tabIndex","tabAttr","connected","hit"))
        and all(numeric(value[k]) for k in ("x","y","w","h","tabIndex"))
        and text(value["tabAttr"]) and type(value["connected"]) is bool and type(value["hit"]) is bool
    )

def event_shape(ev):
    if type(ev) is not dict:
        return False
    kind=ev.get("type")
    if kind in ("keydown-settled","keyup-settled"):
        return (keys(ev,("type","key","prevented","active","time"))
                and text(ev["key"]) and text(ev["active"]) and type(ev["prevented"]) is bool
                and numeric(ev["time"]))
    required={"type","target","related","trusted","time"}
    optional={"key","code","shift","alt","ctrl","meta","repeat"}
    return (kind in ("focusin","focusout","keydown","keyup","scroll","pointerdown","click")
            and required<=set(ev)<=required|optional
            and text(ev["target"]) and text(ev["related"]) and type(ev["trusted"]) is bool
            and numeric(ev["time"])
            and all(text(ev[k]) for k in ("key","code") if k in ev)
            and all(type(ev[k]) is bool for k in ("shift","alt","ctrl","meta","repeat") if k in ev))

def decode_frame(raw,variant,serial):
    need(0<len(raw)<=MAX_FRAME,"frame-size")
    try:
        record=json.loads(raw.decode("utf-8","strict"),object_pairs_hook=strict_pairs,parse_constant=reject_constant)
    except (UnicodeError,ValueError,RecursionError) as error:
        # Never retain arbitrary failed bytes, JSON fragments or exception text.
        raise TransportError("invalid-json") from error
    need(keys(record,("serial","milestone","variant","focus","active","uri","dpr","hoverTrusted",
                      "armTarget","armedAt","hoverAt","insertAt","copy","mark","prior","group","screen","events")),"frame-shape")
    need(type(record["serial"]) is int and record["serial"]==serial,"serial")
    need(record["variant"]==variant and record["milestone"] in MILESTONES,"variant-milestone")
    need(type(record["focus"]) is bool and text(record["active"]) and record["uri"]=="about:blank"
         and numeric(record["dpr"]),"document-shape")
    need(record["hoverTrusted"] is None or type(record["hoverTrusted"]) is bool,"hover-shape")
    need(text(record["armTarget"]) and all(record[k] is None or numeric(record[k])
         for k in ("armedAt","hoverAt","insertAt")),"timing-shape")
    need(all(geometry(record[k]) for k in ("copy","mark","prior","group","screen")),"geometry-shape")
    need(type(record["events"]) is list and len(record["events"])<=40
         and all(event_shape(ev) for ev in record["events"]),"events-shape")
    return record

def controls():
    variant="reverse-implicit-dynamic"
    rect={"x":1,"y":1,"w":30,"h":20,"tabIndex":0,"tabAttr":None,"connected":True,"hit":True}
    event={"type":"keydown","target":"mark","related":None,"trusted":True,"key":"Tab","code":"Tab",
           "shift":True,"alt":False,"ctrl":False,"meta":False,"repeat":False,"time":100}
    record={"serial":1,"milestone":"keyup-settled","variant":variant,"focus":True,"active":"copy",
            "uri":"about:blank","dpr":1,"hoverTrusted":True,"armTarget":"mark","armedAt":1,"hoverAt":2,
            "insertAt":222,"copy":rect,"mark":rect,"prior":rect,"group":rect,"screen":rect,
            "events":[event]*20}
    raw=json.dumps(record,separators=(",",":")).encode()
    need(1024<len(raw)<MAX_FRAME,"control-long-frame")

    # Actual stock JSC/GLib string conversion, independent of display. Exact
    # roundtrip with >1KiB frame and embedded NUL proves no terminal truncation.
    context_new=bind(jsc,"jsc_context_new",[],P)
    string_from_bytes=bind(jsc,"jsc_value_new_string_from_bytes",[P,P],P)
    number_value=bind(jsc,"jsc_value_new_number",[P,C.c_double],P)
    bytes_new=bind(glib,"g_bytes_new",[P,Z],P)
    unref=bind(gobj,"g_object_unref",[P],None)
    context=context_new()
    need(context,"control-context")
    def roundtrip(data):
        buf=C.create_string_buffer(data)
        owned=bytes_new(C.cast(buf,P),len(data))
        need(owned,"control-bytes")
        try:
            value=string_from_bytes(context,owned)
            need(value,"control-value")
            try:return read_jsc(value)
            finally:unref(value)
        finally:bytes_unref(owned)
    def denied(name,call):
        try:call()
        except TransportError:return name
        raise TransportError("control-accepted-"+name)
    try:
        need(roundtrip(raw)==raw and decode_frame(raw,variant,1)==record,"control-roundtrip")
        need(roundtrip(raw+b"\0")==raw+b"\0","control-nul-roundtrip")
        rejected=[
            denied("nul",lambda:decode_frame(roundtrip(raw+b"\0"),variant,1)),
            denied("oversize",lambda:roundtrip(b"x"*(MAX_FRAME+1))),
            denied("truncated",lambda:decode_frame(raw[:-1],variant,1)),
            denied("duplicate",lambda:decode_frame(raw.replace(b'"serial":1',b'"serial":1,"serial":1',1),variant,1)),
            denied("serial",lambda:decode_frame(raw,variant,2)),
            denied("variant",lambda:decode_frame(raw,"forward-implicit-dynamic",1)),
            denied("invalid-utf8",lambda:decode_frame(b'\xff',variant,1)),
            denied("unexpected-field",lambda:decode_frame(json.dumps({**record,"foreign":"not allowed"}).encode(),variant,1)),
            denied("nonfinite",lambda:decode_frame(raw.replace(b'"dpr":1',b'"dpr":NaN',1),variant,1)),
        ]
        value=number_value(context,1.0)
        need(value,"control-number")
        try:rejected.append(denied("non-string",lambda:read_jsc(value)))
        finally:unref(value)
    finally:unref(context)
    print(json.dumps({"status":"transport-controls","longFrameBytes":len(raw),"rejected":rejected}),flush=True)

if sys.argv[1:]==["--version"]:
    print(version)
    raise SystemExit(0)
if sys.argv[1:]==["--transport-controls"]:
    controls()
    raise SystemExit(0)

assert len(sys.argv)==2
variant=sys.argv[1]
assert variant in VARIANTS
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
get_manager=bind(web,"webkit_web_view_get_user_content_manager",[P],P)
register_handler=bind(web,"webkit_user_content_manager_register_script_message_handler",[P,S],I)
get_value=bind(web,"webkit_javascript_result_get_js_value",[P],P)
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
print(json.dumps({"status":"engine","variant":variant,"engine":version,
                  "enableTabsToLinks":bool(get_tabs(settings)),"pid":os.getpid(),
                  "ephemeral":True,"transport":"script-message-gbytes"}),flush=True)

manager=get_manager(view)
assert manager
serial=1
failed=False

@C.CFUNCTYPE(None,P,P,P)
def message_received(_manager,result,_data):
    global serial,failed
    if failed:return
    try:
        record=decode_frame(read_jsc(get_value(result) if result else None),variant,serial)
        line=json.dumps(record,ensure_ascii=True,separators=(",",":"),allow_nan=False)
        need(len(line)<=65536,"output-size")
        serial+=1
        print(line,flush=True)
    except TransportError as error:
        failed=True
        print(json.dumps({"status":"transport-error","code":str(error)}),flush=True)
    except Exception:
        failed=True
        print(json.dumps({"status":"transport-error","code":"callback"}),flush=True)

# Connect before registration and before loading the exact local fixture.
assert connect(manager,b"script-message-received::probe",C.cast(message_received,P),None,None,0)
assert register_handler(manager,b"probe")
html=(Path(__file__).with_name("focus-probe.html").read_text(encoding="utf-8").replace("__VARIANT__",variant)).encode("utf-8")
load_html(view,html,b"about:blank")
show(window)
main()
