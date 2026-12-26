#!/usr/bin/env python3
"""Read-only server identity/geometry probe plus explicitly owned synthetic Xlib controls."""
import ctypes as C
import math
import re
import os

W=C.c_ulong;I=C.c_int;L=C.c_long;P=C.c_void_p;PI=C.POINTER(I);PW=C.POINTER(W);U=C.c_uint
class Resource(C.Structure): _fields_=[("base",W),("mask",W)]
class Spec(C.Structure): _fields_=[("client",W),("mask",U)]
class Value(C.Structure): _fields_=[("spec",Spec),("length",L),("value",P)]
class Attr(C.Structure):
    _fields_=[("background_pixmap",W),("background_pixel",W),("border_pixmap",W),("border_pixel",W),("bit_gravity",I),("win_gravity",I),("backing_store",I),("backing_planes",W),("backing_pixel",W),("save_under",I),("event_mask",L),("do_not_propagate_mask",L),("override_redirect",I),("colormap",W),("cursor",W)]
RPtr=C.POINTER(Resource);VPtr=C.POINTER(Value)
def need(ok,code):
    if not ok:raise RuntimeError(code)
def bind(library,name,ret,*args):
    f=getattr(library,name);f.restype=ret;f.argtypes=args;return f

def old_predicates(client_info,pointer_info,x,y,expected_window):
    def read(raw,regex):
        a=re.search(regex,raw,re.M)
        return int(a.group(1)) if a else None
    ox=read(client_info,r"^\s*Absolute upper-left X:\s*(-?\d+)\s*$");oy=read(client_info,r"^\s*Absolute upper-left Y:\s*(-?\d+)\s*$")
    w=read(client_info,r"^\s*Width:\s*(\d+)\s*$");h=read(client_info,r"^\s*Height:\s*(\d+)\s*$")
    px=read(pointer_info,r"^X=(-?\d+)$");py=read(pointer_info,r"^Y=(-?\d+)$");screen=read(pointer_info,r"^SCREEN=(\d+)$");window=read(pointer_info,r"^WINDOW=(\d+)$")
    fields=[ox,oy,w,h,px,py,screen,window]
    parsed=all(type(n) is int and -(2**53-1)<=n<=2**53-1 for n in fields)
    if not parsed:return {"parsed":False,"accepted":False}
    predicates={"screenZero":screen==0,"windowPositive":window>0,"windowExact":window==expected_window,
                "localFinite":math.isfinite(x) and math.isfinite(y),"sizePositive":w>0 and h>0,
                "insideLocal":0<=x<w and 0<=y<h,"rootInsideOuter":ox<=px<ox+w and oy<=py<oy+h,
                "rootXWithinOne":abs(px-(ox+math.floor(x+.5)))<=1,"rootYWithinOne":abs(py-(oy+math.floor(y+.5)))<=1}
    return {"parsed":True,"accepted":all(predicates.values()),"predicates":predicates,"origin":[ox,oy],"size":[w,h],"rootPoint":[px,py],"screen":screen,"window":window}

class X11:
    def __init__(self):
        self.err=[];self.x=C.CDLL("libX11.so.6");self.xr=C.CDLL("libXRes.so.1")
        self.open=bind(self.x,"XOpenDisplay",P,C.c_char_p)
        self.close_display=bind(self.x,"XCloseDisplay",I,P)
        self.root_window=bind(self.x,"XDefaultRootWindow",W,P)
        self.free=bind(self.x,"XFree",I,P)
        self.sync=bind(self.x,"XSync",I,P,I)
        self.tree=bind(self.x,"XQueryTree",I,P,W,PW,PW,C.POINTER(PW),C.POINTER(U))
        self.query=bind(self.x,"XQueryPointer",I,P,W,PW,PW,PI,PI,PI,PI,C.POINTER(U))
        self.translate=bind(self.x,"XTranslateCoordinates",I,P,W,W,I,I,PI,PI,PW)
        self.geometry=bind(self.x,"XGetGeometry",I,P,W,PW,PI,PI,C.POINTER(U),C.POINTER(U),C.POINTER(U),C.POINTER(U))
        self.focus=bind(self.x,"XGetInputFocus",I,P,PW,PI)
        self.create=bind(self.x,"XCreateSimpleWindow",W,P,W,I,I,U,U,U,W,W)
        self.change=bind(self.x,"XChangeWindowAttributes",I,P,W,W,C.POINTER(Attr))
        self.map=bind(self.x,"XMapWindow",I,P,W);self.raise_map=bind(self.x,"XMapRaised",I,P,W)
        self.unmap=bind(self.x,"XUnmapWindow",I,P,W);self.destroy=bind(self.x,"XDestroyWindow",I,P,W)
        self.set_focus=bind(self.x,"XSetInputFocus",I,P,W,I,W)
        self.atom=bind(self.x,"XInternAtom",W,P,C.c_char_p,I)
        self.property=bind(self.x,"XChangeProperty",I,P,W,W,W,I,I,C.POINTER(C.c_ubyte),I)
        error_type=C.CFUNCTYPE(I,P,P)
        @error_type
        def handler(_d,_e):self.err.append(True);return 0
        self.handler=handler
        bind(self.x,"XSetErrorHandler",P,error_type)(handler)
        self.d=self.open(None);need(self.d,"display")
        self.root=self.root_window(self.d);need(0<self.root<=0xffffffff,"display-root")
        ext=bind(self.xr,"XResQueryExtension",I,P,PI,PI);ver=bind(self.xr,"XResQueryVersion",I,P,PI,PI)
        a,b,c,d=I(),I(),I(),I();need(ext(self.d,C.byref(a),C.byref(b)) and ver(self.d,C.byref(c),C.byref(d)) and (c.value,d.value)>=(1,2),"xres-unavailable")
        self.version=[c.value,d.value]
        self.clients=bind(self.xr,"XResQueryClients",I,P,PI,C.POINTER(RPtr))
        self.client_ids=bind(self.xr,"XResQueryClientIds",I,P,L,C.POINTER(Spec),C.POINTER(L),C.POINTER(VPtr))
        self.client_pid=bind(self.xr,"XResGetClientPid",I,C.POINTER(Value))
        self.destroy_ids=bind(self.xr,"XResClientIdsDestroy",None,L,VPtr)
    def ensure(self):
        self.sync(self.d,0);need(not self.err,"x11-error")
    def close(self):
        if self.d:self.close_display(self.d);self.d=None
    def parent_children(self,w):
        root,parent,children,n=W(),W(),PW(),U()
        ok=self.tree(self.d,w,C.byref(root),C.byref(parent),C.byref(children),C.byref(n))
        try: need(ok and root.value==self.root and n.value<=256,"query-tree");return parent.value,[children[i] for i in range(n.value)]
        finally:
            if children:self.free(C.cast(children,P))
    def chain(self,w):
        found=[]
        for _ in range(16):
            need(0<w<=0xffffffff and w not in found,"tree-identity");found.append(w)
            if w==self.root:return found
            w=self.parent_children(w)[0]
        raise RuntimeError("tree-depth")
    def sizes(self,w):
        root=W();x,y=I(),I();width,height,border,depth=U(),U(),U(),U()
        need(self.geometry(self.d,w,C.byref(root),C.byref(x),C.byref(y),C.byref(width),C.byref(height),C.byref(border),C.byref(depth)) and root.value==self.root,"geometry")
        return [width.value,height.value,border.value]
    def translated(self,w,x,y):
        a,b,child=I(),I(),W()
        need(self.translate(self.d,w,self.root,x,y,C.byref(a),C.byref(b),C.byref(child)),"translate")
        return [a.value,b.value]
    def pointer(self):
        path=[self.root];point=None
        for _ in range(15):
            root,child,rx,ry,wx,wy,mask=W(),W(),I(),I(),I(),I(),U()
            need(self.query(self.d,path[-1],C.byref(root),C.byref(child),C.byref(rx),C.byref(ry),C.byref(wx),C.byref(wy),C.byref(mask)) and root.value==self.root,"query-pointer")
            now=[rx.value,ry.value];need(point is None or point==now,"pointer-moved");point=now
            if not child.value:break
            need(child.value not in path and self.parent_children(child.value)[0]==path[-1],"pointer-tree");path.append(child.value)
        else:raise RuntimeError("pointer-depth")
        need(self.chain(path[-1])==list(reversed(path)),"pointer-chain-changed")
        return point,path
    def ranges(self):
        n,res=I(),RPtr();need(self.clients(self.d,C.byref(n),C.byref(res)),"xres-clients")
        try:
            need(res and 1<=n.value<=256,"xres-client-count");r=[(res[i].base,res[i].mask) for i in range(n.value)]
            need(all(0<=a<=0xffffffff and 0<=b<=0xffffffff and a&b==0 for a,b in r),"xres-client-range")
            return r
        finally:
            if res:self.free(C.cast(res,P))
    @staticmethod
    def resource(w,ranges):
        matches=[(a,b) for a,b in ranges if (w&~b)==a];need(len(matches)<=1,"xres-client-ambiguous");return matches[0] if matches else None
    def pid(self,w,ranges):
        selected,n,values=Spec(w,2),L(),VPtr();status=self.client_ids(self.d,1,C.byref(selected),C.byref(n),C.byref(values))
        need(status==0,"xres-client-id")
        try:
            need(n.value in (0,1),"xres-client-id-count")
            if n.value==0:return None
            need(values and values[0].spec.mask==2 and self.resource(values[0].spec.client,ranges)==self.resource(w,ranges) and values[0].length>=4 and values[0].value,"xres-client-id-shape")
            found=self.client_pid(C.byref(values[0]));return found if found>0 else None
        finally:
            if values:self.destroy_ids(n,values)
    def observe(self,owner,expected_pid,x,y):
        need(owner!=self.root and 0<expected_pid<=0x7fffffff and math.isfinite(x) and math.isfinite(y),"observer-arguments")
        ix,iy=math.floor(x+.5),math.floor(y+.5)
        owner_chain=self.chain(owner);ranges=self.ranges();resource=self.resource(owner,ranges);pid=self.pid(owner,ranges)
        need(resource is not None,"owner-resource")
        w,h,border=self.sizes(owner);origin=self.translated(owner,0,0);expected=self.translated(owner,ix,iy)
        actual,chain=self.pointer();focus,revert=W(),I();self.focus(self.d,C.byref(focus),C.byref(revert))
        def assess(path):
            if not path:return {"relation":"none","chain":[],"sameClient":False,"pidClass":"none","owned":False}
            child=path[0]
            if child==self.root:return {"relation":"root","chain":path,"sameClient":False,"pidClass":"root","owned":False}
            client=self.resource(child,ranges);cpid=self.pid(child,ranges) if client is not None else None
            same=client==resource;pidclass="owner" if cpid==expected_pid else "foreign" if cpid is not None else "unknown"
            inside=child==owner or owner in path
            relation="client" if child==owner else "child" if inside else "ancestor-frame" if child in owner_chain else "same-client-outside" if same or pidclass=="owner" else "foreign"
            return {"relation":relation,"chain":path,"sameClient":same,"pidClass":pidclass,"owned":inside and (same or pidclass=="owner")}
        tip=assess(list(reversed(chain)));foc=assess(self.chain(focus.value) if focus.value>1 else [])
        self.ensure()
        predicates={"ownerPid":pid==expected_pid,"localInside":0<=x<w and 0<=y<h and 0<=ix<w and 0<=iy<h,
                    "translated":expected==[origin[0]+ix,origin[1]+iy],"rootPointExact":actual==expected,
                    "pointerOwned":tip["owned"],"focusOwned":foc["owned"]}
        return {"accepted":all(predicates.values()),"predicates":predicates,"owner":owner,"root":self.root,
                "size":[w,h],"border":border,"origin":origin,"local":[x,y],"roundedLocal":[ix,iy],"expectedRoot":expected,"actualRoot":actual,
                "ownerChain":owner_chain,"xresVersion":self.version,"pointer":tip,"focus":foc}
    # The following constructors affect ONLY new, explicitly owned synthetic
    # windows in the diagnostic display. No mutation to real app or WM windows.
    def owned_window(self,parent,x,y,w,h,override=False):
        xid=self.create(self.d,parent,x,y,w,h,0,0,0x345634);need(xid,"create-window")
        if override:
            attr=Attr();attr.override_redirect=1;self.change(self.d,xid,1<<9,C.byref(attr))
        return xid
    def mark_client(self,w):
        atom=self.atom(self.d,b"WM_STATE",0);values=(W*2)(1,0)
        self.property(self.d,w,atom,atom,32,0,C.cast(values,C.POINTER(C.c_ubyte)),2)
    def set_owner_focus(self,w):
        self.set_focus(self.d,w,2,0);self.ensure()

# Native witness read-only entry point; no diagnostic window constructors called.
if __name__=="__main__":
    import json,sys
    codes={"observer-arguments","display","display-root","xres-unavailable","x11-error","query-tree","tree-identity","tree-depth","geometry","translate","query-pointer","pointer-moved","pointer-tree","pointer-depth","pointer-chain-changed","xres-clients","xres-client-count","xres-client-range","xres-client-ambiguous","xres-client-id","xres-client-id-count","xres-client-id-shape","owner-resource"}
    server=None
    try:
        need(len(sys.argv)==5 and all(re.fullmatch(r"[1-9][0-9]{0,9}",s) for s in sys.argv[1:3]),"observer-arguments")
        owner,pid=map(int,sys.argv[1:3]);x,y=map(float,sys.argv[3:5])
        need(owner<=0xffffffff and 0<=x<=4096 and 0<=y<=4096,"observer-arguments")
        server=X11();observation=server.observe(owner,pid,x,y)
        print(json.dumps({"status":"observed","observation":observation},separators=(",",":"),allow_nan=False))
    except Exception as e:
        code=str(e) if isinstance(e,RuntimeError) and str(e) in codes else "observer-error"
        print(json.dumps({"status":"error","code":code},separators=(",",":")))
    finally:
        if server:server.close()
