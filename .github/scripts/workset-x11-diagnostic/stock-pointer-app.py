#!/usr/bin/env python3
"""Actual stock GTK3/WebKitGTK ephemeral synthetic window; no product/profile/network."""
import ctypes as C
import json
import math
import os
import sys

P=C.c_void_p
I=C.c_int
U=C.c_uint
S=C.c_char_p
Z=C.c_size_t
W=C.c_ulong
gtk=C.CDLL("libgtk-3.so.0")
gdk=C.CDLL("libgdk-3.so.0")
web=C.CDLL("libwebkit2gtk-4.1.so.0")
jsc=C.CDLL("libjavascriptcoregtk-4.1.so.0")
glib=C.CDLL("libglib-2.0.so.0")
gobj=C.CDLL("libgobject-2.0.so.0")

def bind(lib,name,args,result):
    f=getattr(lib,name);f.argtypes=args;f.restype=result;return f

def need(ok,code):
    if not ok: raise RuntimeError(code)

version=".".join(str(bind(web,"webkit_get_"+x+"_version",[],U)()) for x in ("major","minor","micro"))
if sys.argv[1:]==["--version"]:
    print(version);raise SystemExit(0)
need(len(sys.argv)==2 and sys.argv[1] in ("decorated","undecorated"),"arguments")
variant=sys.argv[1]
need(bind(gtk,"gtk_init_check",[P,P],I)(None,None),"display")
window=bind(gtk,"gtk_window_new",[I],P)(0)
context=bind(web,"webkit_web_context_new_ephemeral",[],P)()
need(context and bind(web,"webkit_web_context_is_ephemeral",[P],I)(context),"ephemeral")
view=bind(web,"webkit_web_view_new_with_context",[P],P)(context)
need(window and view,"window")
bind(gtk,"gtk_window_set_title",[P,S],None)(window,("OMP X11 Pointer "+variant).encode())
bind(gtk,"gtk_window_set_decorated",[P,I],None)(window,int(variant=="decorated"))
bind(gtk,"gtk_window_set_default_size",[P,I,I],None)(window,1400,880)
bind(gtk,"gtk_window_move",[P,I,I],None)(window,30,30)
bind(gtk,"gtk_container_add",[P,P],None)(window,view)
connect=bind(gobj,"g_signal_connect_data",[P,S,P,P,P,I],C.c_ulong)
manager=bind(web,"webkit_web_view_get_user_content_manager",[P],P)(view)
need(bind(web,"webkit_user_content_manager_register_script_message_handler",[P,S],I)(manager,b"observe"),"message")
get_value=bind(web,"webkit_javascript_result_get_js_value",[P],P)
is_string=bind(jsc,"jsc_value_is_string",[P],I)
to_bytes=bind(jsc,"jsc_value_to_string_as_bytes",[P],P)
size=bind(glib,"g_bytes_get_size",[P],Z)
data=bind(glib,"g_bytes_get_data",[P,C.POINTER(Z)],P)
unref=bind(glib,"g_bytes_unref",[P],None)
main_quit=bind(gtk,"gtk_main_quit",[],None)
errors=[];frames=0
def emit(record): print(json.dumps(record,separators=(",",":"),ensure_ascii=True),flush=True)

@C.CFUNCTYPE(None,P,P)
def destroy(_widget,_data):
    main_quit()

@C.CFUNCTYPE(None,P,P,P)
def message(_manager,result,_data):
    global frames
    try:
        v=get_value(result);need(v and is_string(v),"frame-type");b=to_bytes(v);need(b,"frame-bytes")
        try:
            n=size(b);length=Z();p=data(b,C.byref(length));need(p and 0<n<=4096 and length.value==n,"frame-size")
            r=json.loads(C.string_at(p,n).decode("utf-8","strict"))
        finally: unref(b)
        need(type(r) is dict and set(r)=={"viewport","focus","rects"} and type(r["focus"]) is bool,"frame-shape")
        need(type(r["viewport"]) is list and len(r["viewport"])==3 and all(type(x) in (int,float) and math.isfinite(x) for x in r["viewport"]),"viewport")
        need(type(r["rects"]) is list and len(r["rects"])==3,"rect-count")
        for idx,a in enumerate(r["rects"]):
            need(type(a) is dict and set(a)=={"id","x","y","w","h","disabled","opacity","hit"} and a["id"]==idx,"rect-shape")
            need(all(type(a[k]) in (int,float) and math.isfinite(a[k]) and -2000<=a[k]<=3000 for k in ("x","y","w","h","opacity")) and a["w"]>0 and a["h"]>0 and a["disabled"] is True and a["opacity"]==.48 and type(a["hit"]) is bool,"rect-data")
        frames+=1;need(frames<=12,"frame-bound");emit({"kind":"geometry","frame":r})
    except Exception: errors.append(True);emit({"kind":"error","code":"geometry-message"});main_quit()

connect(window,b"destroy",C.cast(destroy,P),None,None,0)
connect(manager,b"script-message-received::observe",C.cast(message,P),None,None,0)
bind(gtk,"gtk_widget_show_all",[P],None)(window)
bind(gtk,"gtk_widget_grab_focus",[P],None)(view)
gwindow=bind(gtk,"gtk_widget_get_window",[P],P)(window)
xid=bind(gdk,"gdk_x11_window_get_xid",[P],W)(gwindow)
need(0<xid<=0xffffffff,"xid")
emit({"kind":"owner","pid":os.getpid(),"xid":xid,"engine":version,"ephemeral":True,"variant":variant})
html=b'''<!doctype html><meta charset="utf-8"><title>Owned pointer diagnostic</title><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#182821;color:#eee;font:16px sans-serif}
button{position:absolute;height:48px;width:300px;display:grid;place-items:center;background:#38443a;color:white;border:1px solid #718478;border-radius:6px}
button:disabled{opacity:.48;cursor:not-allowed}
#a{left:36px;top:50px}#b{left:376px;top:738px;width:550px;height:53px}#c{right:45px;bottom:40px;width:274.5px}
</style><button id="a" disabled>Owned synthetic disabled A</button><button id="b" disabled>Owned synthetic disabled B</button><button id="c" disabled>Owned synthetic disabled C</button>
<script>
const report=()=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
 const rects=['a','b','c'].map((id,i)=>{const e=document.getElementById(id),r=e.getBoundingClientRect();return {id:i,x:r.x,y:r.y,w:r.width,h:r.height,disabled:e.disabled,opacity:Number(getComputedStyle(e).opacity),hit:e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}});
 window.webkit.messageHandlers.observe.postMessage(JSON.stringify({viewport:[innerWidth,innerHeight,devicePixelRatio],focus:document.hasFocus(),rects}));
}));
addEventListener('load',report);addEventListener('focus',report);addEventListener('resize',report);addEventListener('pointerdown',report);
</script>'''
bind(web,"webkit_web_view_load_html",[P,S,S],None)(view,html,b"about:blank")
bind(gtk,"gtk_main",[],None)()
raise SystemExit(1 if errors else 0)
