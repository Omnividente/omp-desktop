"""Fail-closed, read-only inspection and CANCEL of one owned synthetic native dialog.
Uses the same UIA / EWMH + AT-SPI transports as production-native-ui.py.
Only synthetic dialog screenshots and compact geometry are returned; no UI dump.
"""
import ctypes
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import hashlib

TITLE = "Delete session"

def check(ok, code):
    if not ok:
        raise RuntimeError(code)

TRACE_FLAGS=(
    "admitted","mainOwned","foregroundOwned","clientGeometry","pointerOwned","prepared","goReceived",
    "clickAttempted","clickReturned","dialogSeen","dialogDistinct","dialogVisible","dialogTitleMatched",
    "dialogPidMatched","dialogClassMatched","dialogOwnerMatched","dialogModalAccessible","dialogForegroundOwned",
    "exactLabel","fitVerified","captureVerified","cancelValidated","cancelAttempted","cancelReturned","cancelClosed","pngWritten",
)

class Trace:
    def __init__(self,emit=None):
        self._stage="admit"
        self._emit=emit
        self.flags=dict.fromkeys(TRACE_FLAGS,False)
    @property
    def stage(self):
        return self._stage
    @stage.setter
    def stage(self,value):
        self._stage=value
        self.progress()
    def mark(self, **flags):
        check(all(k in self.flags and type(v) is bool for k,v in flags.items()),"trace-contract")
        self.flags.update(flags)
        # Decisive action transitions survive an invocation/closure timeout.
        # Polling readiness itself never streams arbitrary data or repeated flags.
        if any(flags.get(k) is True for k in ("clickAttempted","clickReturned","cancelAttempted","cancelReturned","cancelClosed")):
            self.progress()
    def snapshot(self):
        return {"stage":self.stage,"flags":dict(self.flags)}
    def progress(self):
        if self._emit is not None:self._emit({"kind":"progress","diagnostics":self.snapshot()})

def wait(probe, code):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        result = probe()
        if result:
            return result
        time.sleep(.08)
    raise RuntimeError(code)

def run(*args):
    return subprocess.check_output(args, stderr=subprocess.DEVNULL, timeout=5).decode("utf-8").strip()

def norm(text):
    return text.replace("\r\n", "\n")

def inside(inner, outer):
    a,b,c,d = inner
    x,y,z,w = outer
    return a >= x and b >= y and c <= z and d <= w and c > a and d > b

def wrapping_static(style):
    # SS_TYPEMASK = 0x1f. Only the three wrapping text types; the
    # SS_SIMPLE and SS_LEFTNOWORDWRAP controls cannot use a hypothetical wrap.
    # SS_CENTERIMAGE and any ellipsis style also need an actual visible range.
    return (style & 0x1f) in (0x0, 0x1, 0x2) and not (style & (0xc000 | 0x0200))

def overlaps(first, second):
    a,b,c,d=first
    x,y,z,w=second
    return max(a,x)<min(c,z) and max(b,y)<min(d,w)

def dimensions(bounds):
    a,b,c,d=bounds
    width,height=c-a,d-b
    check(120<=width<=2500 and 80<=height<=2000,"dialog-image-size")
    return width,height

def png_bytes(image, capture_bounds, label_bounds):
    from PIL import Image
    width,height=dimensions(capture_bounds)
    check(image.size==(width,height),"dialog-image-size-mismatch")
    check(inside(label_bounds,capture_bounds),"label-off-screen")
    image=image.convert("RGB")
    a,b,_,_=capture_bounds
    x,y,z,w=label_bounds
    label=image.crop((x-a,y-b,z-a,w-b))
    lo,hi=label.convert("L").getextrema()
    # Pixel checks are only blank/failed-capture guards. The actual path and
    # ellipsis placement must be inspected on the owned dialog PNG by a reviewer.
    check(hi-lo>=32,"dialog-label-image-empty")
    reduced=image.resize((64,48))
    check(len(reduced.getcolors(3072) or [])>=8,"dialog-image-empty")
    out=io.BytesIO()
    image.save(out,format="PNG")
    return out.getvalue(),[width,height]

def windows_owned_image(handle, bounds):
    # PrintWindow renders this HWND into a private, pre-cleared DIB. No screen
    # DC pixels, ImageGrab bbox, desktop corners, BitBlt or clipboard capture.
    from ctypes import wintypes
    from PIL import Image
    import win32gui
    width,height=dimensions(bounds)
    u=ctypes.WinDLL("user32",use_last_error=True)
    g=ctypes.WinDLL("gdi32",use_last_error=True)
    class BitmapHeader(ctypes.Structure):
        _fields_=[("size",wintypes.DWORD),("width",wintypes.LONG),("height",wintypes.LONG),
                  ("planes",wintypes.WORD),("bits",wintypes.WORD),("compression",wintypes.DWORD),
                  ("size_image",wintypes.DWORD),("x_ppm",wintypes.LONG),("y_ppm",wintypes.LONG),
                  ("used",wintypes.DWORD),("important",wintypes.DWORD)]
    class BitmapInfo(ctypes.Structure):
        _fields_=[("header",BitmapHeader),("colors",wintypes.DWORD*1)]
    u.PrintWindow.argtypes=[wintypes.HWND,wintypes.HDC,wintypes.UINT]
    u.PrintWindow.restype=wintypes.BOOL
    g.CreateCompatibleDC.argtypes=[wintypes.HDC]
    g.CreateCompatibleDC.restype=wintypes.HDC
    g.CreateDIBSection.argtypes=[wintypes.HDC,ctypes.POINTER(BitmapInfo),wintypes.UINT,
                                  ctypes.POINTER(ctypes.c_void_p),wintypes.HANDLE,wintypes.DWORD]
    g.CreateDIBSection.restype=wintypes.HANDLE
    g.SelectObject.argtypes=[wintypes.HDC,wintypes.HANDLE]
    g.SelectObject.restype=wintypes.HANDLE
    g.DeleteObject.argtypes=[wintypes.HANDLE]
    g.DeleteObject.restype=wintypes.BOOL
    g.DeleteDC.argtypes=[wintypes.HDC]
    g.DeleteDC.restype=wintypes.BOOL
    g.GdiFlush.argtypes=[]
    g.GdiFlush.restype=wintypes.BOOL
    # A compatible memory DC can use the screen format without copying pixels
    # from any displayed window. The actual render source is only handle.
    dc=g.CreateCompatibleDC(None)
    check(dc,"capture-memory-dc")
    bitmap=old=None
    try:
        info=BitmapInfo()
        info.header=BitmapHeader(ctypes.sizeof(BitmapHeader),width,-height,1,32,0,width*height*4,0,0,0,0)
        bits=ctypes.c_void_p()
        bitmap=g.CreateDIBSection(dc,ctypes.byref(info),0,ctypes.byref(bits),None,0)
        check(bitmap and bits.value,"capture-memory-bitmap")
        old=g.SelectObject(dc,bitmap)
        check(old not in (None,0,ctypes.c_void_p(-1).value),"capture-select-bitmap")
        # A failed/partially painted corner reveals only this neutral fill.
        ctypes.memset(bits,0xCC,width*height*4)
        check(win32gui.GetWindowRect(handle)==bounds,"dialog-geometry-changed")
        check(u.PrintWindow(handle,dc,2),"printwindow-unsupported")
        check(g.GdiFlush(),"capture-gdi-flush")
        check(win32gui.GetWindowRect(handle)==bounds,"dialog-geometry-changed")
        pixels=ctypes.string_at(bits,width*height*4)
        return Image.frombytes("RGB",(width,height),pixels,"raw","BGRX",width*4,1)
    finally:
        if old not in (None,0,ctypes.c_void_p(-1).value):g.SelectObject(dc,old)
        if bitmap:g.DeleteObject(bitmap)
        g.DeleteDC(dc)

def decode_x11_pixels(data, width, height, depth, label_relative):
    from PIL import Image
    check(depth in (24,32) and len(data)==width*height*4,"x11-image-format")
    if depth==24:
        return Image.frombytes("RGB",(width,height),data,"raw","BGRX",width*4,1)
    # ARGB backing surfaces may contain arbitrary RGB in transparent corners.
    # Require opaque text area, replace transparent pixels with neutral fill.
    rgba=Image.frombytes("RGBA",(width,height),data,"raw","BGRA",width*4,1)
    check(rgba.getchannel("A").crop(label_relative).getextrema()==(255,255),"x11-label-translucent")
    base=Image.new("RGBA",(width,height),(204,204,204,255))
    return Image.alpha_composite(base,rgba).convert("RGB")

def linux_owned_image(handle, label_bounds, cancel_bounds, guard):
    # Use a named Composite backing pixmap of the already verified dialog, not
    # XGetImage(root), ImageMagick screen import or a crop of the desktop.
    from Xlib import X, display
    from Xlib.ext import composite
    conn=display.Display()
    try:
        check(conn.has_extension("Composite"),"x11-composite-unavailable")
        version=conn.composite_query_version()
        check((version.major_version,version.minor_version)>=(0,2),"x11-composite-unavailable")
        screen=conn.screen()
        root=screen.root
        win=conn.create_resource_object("window",handle)
        def rect(window,include_border=False):
            geo=window.get_geometry()
            pos=root.translate_coords(window,0,0)
            check(pos.same_screen,"x11-window-screen")
            edge=geo.border_width if include_border else 0
            return (pos.x-edge,pos.y-edge,pos.x+geo.width+edge,pos.y+geo.height+edge)
        def unoccluded(target):
            # XQueryTree lists bottom-to-top siblings; include override-redirect
            # windows and every ancestor of the reparented GTK client.
            current=win
            for _ in range(8):
                if current.id==root.id:return
                parent=current.query_tree().parent
                check(hasattr(parent,"id"),"x11-window-ancestry")
                siblings=parent.query_tree().children
                check(len(siblings)<=256,"x11-window-count")
                indexes=[i for i,sibling in enumerate(siblings) if sibling.id==current.id]
                check(len(indexes)==1,"x11-window-ancestry")
                for sibling in siblings[indexes[0]+1:]:
                    a=sibling.get_attributes()
                    if a.win_class==X.InputOutput and a.map_state==X.IsViewable:
                        check(not overlaps(rect(sibling,True),target),"x11-dialog-occluded")
                current=parent
            raise RuntimeError("x11-window-ancestry")
        attrs=win.get_attributes()
        geo=win.get_geometry()
        check(attrs.win_class==X.InputOutput and attrs.map_state==X.IsViewable and geo.border_width==0,
              "x11-dialog-not-viewable")
        bounds=rect(win)
        width,height=dimensions(bounds)
        check((width,height)==(geo.width,geo.height) and inside(label_bounds,bounds) and
              inside(cancel_bounds,bounds) and inside(bounds,(0,0,screen.width_in_pixels,screen.height_in_pixels)),
              "x11-dialog-geometry")
        unoccluded(bounds)
        # Accept only the standard 32bpp, little-endian Xvfb pixmap format and
        # exact TrueColor channel masks; otherwise fail instead of guessing.
        formats=[p for p in conn.display.info.pixmap_formats if p.depth==geo.depth]
        visuals=[v for d in screen.allowed_depths if d.depth==geo.depth for v in d.visuals
                 if v.visual_id==attrs.visual]
        check(len(formats)==len(visuals)==1 and formats[0].bits_per_pixel==32 and formats[0].scanline_pad==32
              and conn.display.info.image_byte_order==X.LSBFirst and geo.depth in (24,32),
              "x11-image-format")
        v=visuals[0]
        check((v.red_mask,v.green_mask,v.blue_mask)==(0xff0000,0xff00,0xff),"x11-image-format")
        guard()
        errors=[]
        win.composite_redirect_window(composite.RedirectAutomatic,onerror=lambda *args:errors.append(True))
        conn.sync()
        check(not errors,"x11-redirect-failed")
        pixmap=None
        try:
            # Give the mapped dialog a bounded paint opportunity. Do not retry
            # a failed/blank screenshot from another capture method.
            time.sleep(.15)
            guard()
            check(rect(win)==bounds and win.get_attributes().map_state==X.IsViewable,"dialog-geometry-changed")
            unoccluded(bounds)
            pixmap=win.composite_name_window_pixmap(onerror=lambda *args:errors.append(True))
            conn.sync()
            check(not errors,"x11-pixmap-unavailable")
            pgeo=pixmap.get_geometry()
            check((pgeo.width,pgeo.height,pgeo.depth)==(width,height,geo.depth),"dialog-image-size-mismatch")
            raw=pixmap.get_image(0,0,width,height,X.ZPixmap,0xffffffff)
            check(raw is not None and raw.depth==geo.depth,"x11-pixmap-unavailable")
            check(rect(win)==bounds and win.get_attributes().map_state==X.IsViewable,"dialog-geometry-changed")
            unoccluded(bounds)
            guard()
            a,b,_,_=bounds
            x,y,z,w=label_bounds
            image=decode_x11_pixels(raw.data,width,height,geo.depth,(x-a,y-b,z-a,w-b))
        finally:
            try:
                if pixmap is not None:pixmap.free()
            finally:
                win.composite_unredirect_window(composite.RedirectAutomatic,onerror=lambda *args:errors.append(True))
                conn.sync()
        check(not errors,"x11-capture-cleanup")
        guard()
        return image,bounds
    finally:
        conn.close()

def verified_point(point):
    check(type(point) is dict and set(point)=={"x","y","w","h","dpr"} and
          all(type(point[k]) is int for k in ("x","y","w","h","dpr")) and point["dpr"]==1 and
          400<=point["w"]<=3000 and 300<=point["h"]<=2500 and
          0<point["x"]<point["w"]-1 and 0<point["y"]<point["h"]-1,"opener-point")
    return point

def bounded_geometry(values):
    check(all(type(n) is int and -20000<=n<=20000 for n in values),"opener-geometry-bound")
    return list(values)


def viewport_dimensions(q):
    check(type(q) is dict and set(q)=={"w","h","dpr"} and
          all(type(q[k]) is int for k in q) and q["dpr"]==1 and
          400<=q["w"]<=3000 and 300<=q["h"]<=2500,"opener-point")
    return q


def fit_rectangle(outer, work):
    # Fit the already owned normal window into the actual primary work area.
    # No inferred titlebar/frame offset, display resolution change or forced focus.
    if inside(outer,work):return None
    x,y,z,w=work
    width=min(outer[2]-outer[0],z-x)
    height=min(outer[3]-outer[1],w-y)
    check(width>=1000 and height>=650,"opener-work-area")
    left=x+(z-x-width)//2
    top=y+(w-y-height)//2
    return (left,top,width,height)


FIT_PHASES=("admit","imports","process","api-bind","dpi-awareness","main-owner","webview-owner",
            "identity-main","identity-foreground","identity-window-state","identity-webview","identity-dpi",
            "snapshot-main","snapshot-webview","snapshot-outer","snapshot-primary-work","fit-plan","fit-invoke","fit-settle","complete")


def windows_user32():
    from ctypes import wintypes
    u=ctypes.WinDLL("user32",use_last_error=True)
    u.SetThreadDpiAwarenessContext.argtypes=[ctypes.c_void_p]
    u.SetThreadDpiAwarenessContext.restype=ctypes.c_void_p
    u.GetThreadDpiAwarenessContext.argtypes=[]
    u.GetThreadDpiAwarenessContext.restype=ctypes.c_void_p
    u.AreDpiAwarenessContextsEqual.argtypes=[ctypes.c_void_p,ctypes.c_void_p]
    u.AreDpiAwarenessContextsEqual.restype=wintypes.BOOL
    u.GetDpiForWindow.argtypes=[wintypes.HWND]
    u.GetDpiForWindow.restype=wintypes.UINT
    # pywin32 b312 (actual Wd4 installed wheel) exposes win32gui.IsIconic
    # but not IsZoomed. Use the documented User32 BOOL(HWND) API directly.
    u.IsZoomed.argtypes=[wintypes.HWND]
    u.IsZoomed.restype=wintypes.BOOL
    return u


def windows_physical_dpi(u):
    check(u.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4)) and
          u.AreDpiAwarenessContextsEqual(u.GetThreadDpiAwarenessContext(),ctypes.c_void_p(-4)),
          "opener-dpi-context")


def windows_primary_work(api,con):
    primary=bounded_geometry((0,0,api.GetSystemMetrics(0),api.GetSystemMetrics(1)))
    monitor=api.GetMonitorInfo(api.MonitorFromPoint((0,0),con.MONITOR_DEFAULTTOPRIMARY))
    work=bounded_geometry(monitor["Work"])
    check(tuple(monitor["Monitor"])==tuple(primary) and monitor["Flags"]&1 and inside(work,primary),
          "opener-work-area")
    return primary,work


class WindowsOpener:
    def __init__(self,pid,exe,trace=None,fit_report=None):
        self.fit_report=fit_report
        self.phase("imports")
        import psutil
        import win32gui,win32api,win32con,win32process
        self.psutil=psutil
        self.gui=win32gui
        self.api=win32api
        self.con=win32con
        self.process=win32process
        self.pid,self.exe,self.trace=pid,exe,trace
        self.phase("process")
        self.started=psutil.Process(pid).create_time()
        self.phase("api-bind")
        self.u=windows_user32()
        # Win32 client-to-screen, pointer and monitor coordinates must share a
        # physical coordinate space, not another process's virtualized DPI.
        self.phase("dpi-awareness")
        windows_physical_dpi(self.u)
        self.phase("main-owner")
        self.main=self.exact_main()
        if trace:trace.mark(mainOwned=True)
        self.phase("webview-owner")
        self.webview=self.exact_webview()
        self.identity()

    def phase(self,value):
        check(value in FIT_PHASES,"trace-contract")
        if self.fit_report is not None:self.fit_report["phase"]=value

    def exact_main(self):
        p=self.psutil.Process(self.pid)
        check(Path(p.exe()).resolve()==self.exe and p.create_time()==self.started,"desktop-executable")
        rows=[]
        def collect(h,_):
            if self.gui.IsWindowVisible(h) and self.process.GetWindowThreadProcessId(h)[1]==self.pid and self.gui.GetWindowText(h)=="OMP Desktop":
                rows.append(h)
            return True
        self.gui.EnumWindows(collect,None)
        check(len(rows)==1 and self.gui.GetAncestor(rows[0],self.con.GA_ROOT)==rows[0],"desktop-window")
        return rows[0]

    def exact_webview(self):
        # Locked wry 0.58.2 webview2/mod.rs:229,273-313 creates a WRY_WEBVIEW
        # WS_CHILD container, :129/150 passes it to the controller and
        # :1383-1407 resizes both. Do not select an arbitrary Chrome_* child.
        rows=[]
        count=0
        def collect(h,_):
            nonlocal count
            count+=1
            if count>128:return False
            if self.gui.GetClassName(h)=="WRY_WEBVIEW":rows.append(h)
            return True
        self.gui.EnumChildWindows(self.main,collect,None)
        check(count<=128 and len(rows)==1,"opener-webview-owner")
        h=rows[0]
        check(self.gui.IsWindowVisible(h) and self.gui.GetParent(h)==self.main and
              self.gui.GetAncestor(h,self.con.GA_ROOT)==self.main and
              self.process.GetWindowThreadProcessId(h)[1]==self.pid and
              self.gui.GetWindowLong(h,self.con.GWL_STYLE)&self.con.WS_CHILD,
              "opener-webview-owner")
        return h

    def identity(self):
        self.phase("identity-main")
        check(self.exact_main()==self.main,"desktop-owner-changed")
        self.phase("identity-foreground")
        focused=self.gui.GetForegroundWindow()==self.main
        if self.trace:self.trace.mark(foregroundOwned=focused)
        check(focused,"opener-foreground")
        self.phase("identity-window-state")
        check(not self.gui.IsIconic(self.main) and not self.u.IsZoomed(self.main),"opener-window-state")
        self.phase("identity-webview")
        check(self.exact_webview()==self.webview,"opener-webview-owner")
        self.phase("identity-dpi")
        check(self.u.GetDpiForWindow(self.main)==self.u.GetDpiForWindow(self.webview)==96,"opener-dpi")
        check(self.u.AreDpiAwarenessContextsEqual(self.u.GetThreadDpiAwarenessContext(),ctypes.c_void_p(-4)),
              "opener-dpi-context")

    def snapshot(self,viewport):
        self.identity()
        v=viewport_dimensions(viewport)
        width,height=v["w"],v["h"]
        def client(h):
            local=tuple(self.gui.GetClientRect(h))
            a,b=self.gui.ClientToScreen(h,(local[0],local[1]))
            c,d=self.gui.ClientToScreen(h,(local[2],local[3]))
            x,y=self.gui.ClientToScreen(h,(width,height))
            return bounded_geometry(local),bounded_geometry((a,b,c,d)),bounded_geometry((x-a,y-b))
        self.phase("snapshot-main")
        main,main_screen,main_delta=client(self.main)
        self.phase("snapshot-webview")
        web,web_screen,web_delta=client(self.webview)
        self.phase("snapshot-outer")
        outer=bounded_geometry(self.gui.GetWindowRect(self.main))
        self.phase("snapshot-primary-work")
        primary,work=windows_primary_work(self.api,self.con)
        # Individual conjuncts of the failed Wd3 gate, plus the measured
        # physical WebView client and work-area containment. Never leak HWNDs.
        result={"viewport":[width,height],"mainClient":main,"mainPhysical":main_screen,"mainViewportDelta":main_delta,
                "webviewClient":web,"webviewPhysical":web_screen,"webviewViewportDelta":web_delta,
                "outer":outer,"primary":primary,"work":work,
                "mainSizeMatches":main==[0,0,width,height],"mainDeltaMatches":main_delta==[width,height],
                "mainScreenContained":inside((main_screen[0],main_screen[1],main_screen[0]+main_delta[0],main_screen[1]+main_delta[1]),primary),
                "mainPhysicalExact":main[:2]==[0,0] and main[2:]==[main_screen[2]-main_screen[0],main_screen[3]-main_screen[1]],
                "webviewSizeMatches":web==[0,0,width,height],"webviewDeltaMatches":web_delta==[width,height],
                "webviewPhysicalExact":web[:2]==[0,0] and web[2:]==[web_screen[2]-web_screen[0],web_screen[3]-web_screen[1]],
                "webviewInsideMain":inside(web_screen,main_screen),"webviewScreenContained":inside(web_screen,primary),
                "outerInWork":inside(outer,work),"mainInsideOuter":inside(main_screen,outer),
                "webviewInWork":inside(web_screen,work)}
        return result

    def point(self,point,snapshot):
        self.identity()
        a,b,_,_=snapshot["webviewPhysical"]
        screen_point=tuple(self.gui.ClientToScreen(self.webview,(point["x"],point["y"])))
        check(screen_point==(a+point["x"],b+point["y"]),"opener-point-mapping")
        return screen_point

    def owned_hit(self,screen_point):
        self.identity()
        hit=self.gui.WindowFromPoint(screen_point)
        return bool(hit and self.gui.GetAncestor(hit,self.con.GA_ROOT)==self.main and
                    (hit==self.webview or self.gui.IsChild(self.webview,hit)))


def click_geometry(g):
    return all(g[k] for k in ("mainPhysicalExact","mainInsideOuter","webviewSizeMatches","webviewDeltaMatches",
                    "webviewPhysicalExact","webviewInsideMain","webviewScreenContained","outerInWork","webviewInWork"))


def fit_physical(g):
    return all(g[k] for k in ("mainPhysicalExact","mainInsideOuter","webviewPhysicalExact","webviewInsideMain",
                    "webviewScreenContained","outerInWork","webviewInWork"))


def windows_fit(opener,viewport,report):
    before=opener.snapshot(viewport)
    report["before"]=before
    report["phase"]="fit-plan"
    requested=fit_rectangle(before["outer"],before["work"])
    if requested is not None:
        # The same exact owner/geometry must still be true immediately before
        # this sole synthetic window fit; never write a foreign HWND.
        check(opener.snapshot(viewport)==before,"opener-geometry-changed")
        opener.identity()
        report["phase"]="fit-invoke"
        report["fitAttempted"]=True
        opener.gui.SetWindowPos(opener.main,0,*requested,opener.con.SWP_NOZORDER|opener.con.SWP_NOACTIVATE|opener.con.SWP_NOOWNERZORDER)
        report["fitReturned"]=True
    # Native resize/controller propagation is asynchronous. Observe only, no
    # further relocation. JS will independently re-read its actual viewport.
    deadline=time.monotonic()+3
    previous=None
    while time.monotonic()<deadline:
        current=opener.snapshot(viewport)
        report["after"]=current
        if fit_physical(current) and current==previous:return
        previous=current
        time.sleep(.12)
    report["phase"]="fit-settle"
    raise RuntimeError("opener-fit-window")


def windows_prepare(pid,exe,point,trace):
    trace.stage="preopen-main"
    opener=WindowsOpener(pid,exe,trace)
    viewport={k:point[k] for k in ("w","h","dpr")}
    trace.stage="preopen-pointer"
    calibrated=opener.snapshot(viewport)
    # One bounded geometry record before any pointer movement, even if the
    # actual viewport size/delta or work-area assertion fails.
    if trace._emit is not None:trace._emit({"kind":"geometry","geometry":calibrated})
    matched=click_geometry(calibrated)
    trace.mark(clientGeometry=matched)
    check(matched,"opener-client-geometry")
    screen_point=opener.point(point,calibrated)
    def verify_geometry():
        check(opener.snapshot(viewport)==calibrated and opener.point(point,calibrated)==screen_point,
              "opener-geometry-changed")
        owned=opener.owned_hit(screen_point)
        trace.mark(pointerOwned=owned)
        check(owned,"opener-hit-owner")
    verify_geometry()
    opener.api.SetCursorPos(screen_point)
    time.sleep(.15)
    def verify():
        verify_geometry()
        check(opener.api.GetCursorPos()==screen_point,"opener-pointer-moved")
    verify()
    def click():
        verify()
        trace.mark(clickAttempted=True)
        try:
            opener.api.mouse_event(opener.con.MOUSEEVENTF_LEFTDOWN,0,0,0,0)
        finally:
            opener.api.mouse_event(opener.con.MOUSEEVENTF_LEFTUP,0,0,0,0)
        trace.mark(clickReturned=True)
    return opener.main,click


def linux_clients(pid,title):
    rows=[]
    for line in run("wmctrl","-lp").splitlines():
        p=line.split(None,4)
        if len(p)==5 and p[4]==title and int(p[2])==pid:
            rows.append(int(p[0],16))
    check(len(rows)<=1,"window-not-unique")
    return rows[0] if rows else None

def linux_prepare(pid,exe,point,trace):
    from Xlib import X,display
    trace.stage="preopen-main"
    check(Path(f"/proc/{pid}/exe").resolve()==exe,"desktop-executable")
    main=linux_clients(pid,"OMP Desktop")
    check(main is not None,"desktop-window")
    trace.mark(mainOwned=True)
    def origin(conn):
        check(Path(f"/proc/{pid}/exe").resolve()==exe and linux_clients(pid,"OMP Desktop")==main,"desktop-owner-changed")
        focused=int(run("xdotool","getactivewindow"))==main and int(run("xdotool","getwindowfocus"))==main
        trace.mark(foregroundOwned=focused)
        check(focused,"opener-foreground")
        root=conn.screen().root
        window=conn.create_resource_object("window",main)
        geo=window.get_geometry()
        attrs=window.get_attributes()
        pos=root.translate_coords(window,0,0)
        matched=bool(pos.same_screen and geo.border_width==0 and attrs.win_class==X.InputOutput and attrs.map_state==X.IsViewable and
            (geo.width,geo.height)==(point["w"],point["h"]) and inside((pos.x,pos.y,pos.x+geo.width,pos.y+geo.height),(0,0,conn.screen().width_in_pixels,conn.screen().height_in_pixels)))
        trace.mark(clientGeometry=matched)
        check(matched,"opener-client-geometry")
        return pos.x+point["x"],pos.y+point["y"]
    trace.stage="preopen-pointer"
    conn=display.Display()
    try:screen_point=origin(conn)
    finally:conn.close()
    run("xdotool","mousemove",str(screen_point[0]),str(screen_point[1]))
    time.sleep(.15)
    def verify():
        conn=display.Display()
        try:
            check(origin(conn)==screen_point,"opener-pointer-moved")
            current=conn.screen().root
            seen=False
            for _ in range(12):
                if current.id==main:seen=True
                pointer=current.query_pointer()
                check(pointer.same_screen and (pointer.root_x,pointer.root_y)==screen_point,"opener-pointer-moved")
                child=pointer.child
                if not hasattr(child,"id") or not child.id:break
                current=child
            else:raise RuntimeError("opener-pointer-ancestry")
            trace.mark(pointerOwned=seen)
            check(seen,"opener-hit-owner")
        finally:conn.close()
    verify()
    def click():
        verify()
        trace.mark(clickAttempted=True)
        # One physical left click in the verified owned Xvfb client. No W3C
        # element click, key, second click or retry if command result is unclear.
        run("xdotool","click","1")
        trace.mark(clickReturned=True)
    return main,click

CANCEL_FLAGS=("ownerGuarded","itemFound","idMatches","uniqueNativeChild","directParent","rootMatches","pidMatches",
              "buttonClass","visible","enabled","pushStyle","captionMatches","boundsInside","hitButton","uiaQueried","uiaConflict")
CANCEL_COUNTS=("nativeChildren","id2Children","uiaButtons","uiaNamedCancel","uiaVisibleEnabled",
               "uiaAutomation2","uiaLegacyMatches","uiaHandleMatches")


def windows_cancel_user32():
    from ctypes import wintypes
    u=ctypes.WinDLL("user32",use_last_error=True)
    u.GetDlgItem.argtypes=[wintypes.HWND,ctypes.c_int]
    u.GetDlgItem.restype=wintypes.HWND
    u.GetDlgCtrlID.argtypes=[wintypes.HWND]
    u.GetDlgCtrlID.restype=ctypes.c_int
    u.SendMessageTimeoutW.argtypes=[wintypes.HWND,wintypes.UINT,ctypes.c_size_t,ctypes.c_ssize_t,
                                   wintypes.UINT,wintypes.UINT,ctypes.POINTER(ctypes.c_size_t)]
    u.SendMessageTimeoutW.restype=ctypes.c_ssize_t
    return u


def windows_cancel_identity(h,pid,bounds,guard,u,gui,con,process,phase,emit,dialog=None):
    """Prove exactly one direct, enabled, visible native IDCANCEL Button.
    UIA is a diagnostic/correlation source, not a substitute for the HWND ID.
    No handles, process IDs, raw labels or other UI text enter the record.
    """
    check(phase in ("discover","revalidate"),"trace-contract")
    record={"phase":phase,"flags":dict.fromkeys(CANCEL_FLAGS,False),"counts":dict.fromkeys(CANCEL_COUNTS,0)}
    f=record["flags"];c=record["counts"]
    try:
        guard();f["ownerGuarded"]=True
        check(tuple(gui.GetWindowRect(h))==tuple(bounds),"dialog-geometry-changed")
        item=u.GetDlgItem(h,2)
        f["itemFound"]=bool(item)
        rows=[]
        def collect(child,_):
            if len(rows)>=128:
                raise RuntimeError("cancel-tree-bound")
            rows.append(child);c["nativeChildren"]=len(rows)
            return True
        gui.EnumChildWindows(h,collect,None)
        matches=[child for child in rows if u.GetDlgCtrlID(child)==2]
        c["id2Children"]=len(matches)
        f["uniqueNativeChild"]=bool(item and matches==[item])
        check(f["itemFound"] and f["uniqueNativeChild"],"cancel-native-cardinality")
        f["idMatches"]=u.GetDlgCtrlID(item)==2
        f["directParent"]=gui.GetParent(item)==h
        f["rootMatches"]=gui.GetAncestor(item,con.GA_ROOT)==h
        f["pidMatches"]=process.GetWindowThreadProcessId(item)[1]==pid
        f["buttonClass"]=gui.GetClassName(item)=="Button"
        f["visible"]=bool(gui.IsWindowVisible(item))
        f["enabled"]=bool(gui.IsWindowEnabled(item))
        style=gui.GetWindowLong(item,con.GWL_STYLE)
        f["pushStyle"]=bool(style&con.WS_CHILD and (style&0xf) in (0,1))
        check(all(f[k] for k in ("idMatches","directParent","rootMatches","pidMatches","buttonClass",
                  "visible","enabled","pushStyle")),"cancel-native-owner")
        # GetWindowText cannot retrieve arbitrary cross-process control text.
        # The bounded system WM_GETTEXT read is only against the verified ID2
        # Button. Require literal standard English caption, not a fuzzy match.
        buffer=ctypes.create_unicode_buffer(32);result=ctypes.c_size_t()
        delivered=u.SendMessageTimeoutW(item,con.WM_GETTEXT,len(buffer),ctypes.addressof(buffer),2,1000,ctypes.byref(result))
        f["captionMatches"]=bool(delivered and result.value==6 and buffer.value=="Cancel")
        check(f["captionMatches"],"cancel-native-caption")
        rect=tuple(gui.GetWindowRect(item))
        f["boundsInside"]=inside(rect,bounds)
        check(f["boundsInside"],"cancel-off-screen")
        a,b,d,e=rect
        f["hitButton"]=gui.WindowFromPoint(((a+d)//2,(b+e)//2))==item
        check(f["hitButton"],"cancel-native-hit")
        # Keep the old UIA predicate's individual counts for diagnosis. A
        # provider can omit or misrepresent AutomationId; the native ID and
        # exact caption above remain mandatory. A contradictory nonzero HWND
        # claiming the legacy Cancel identity is a safety conflict.
        if dialog is not None:
            try:
                buttons=dialog.descendants(control_type="Button")
                check(len(buttons)<=128,"cancel-tree-bound")
                c["uiaButtons"]=len(buttons)
                for n in buttons:
                    named=n.element_info.name=="Cancel"
                    active=bool(n.is_visible() and n.is_enabled())
                    automated=n.element_info.automation_id=="2"
                    handle=n.element_info.handle
                    legacy=named and active and automated
                    c["uiaNamedCancel"]+=int(named);c["uiaVisibleEnabled"]+=int(active)
                    c["uiaAutomation2"]+=int(automated);c["uiaLegacyMatches"]+=int(legacy)
                    c["uiaHandleMatches"]+=int(bool(handle and handle==item))
                    if legacy and handle and handle!=item:f["uiaConflict"]=True
                f["uiaQueried"]=True
            except RuntimeError as error:
                if str(error)=="cancel-tree-bound":raise
            except Exception:
                # UIA may not expose all properties even though the direct
                # native control is valid. Retain only bounded observed counts.
                pass
            check(not f["uiaConflict"],"cancel-uia-conflict")
        f["ownerGuarded"]=False
        guard();f["ownerGuarded"]=True
        check(tuple(gui.GetWindowRect(h))==tuple(bounds),"dialog-geometry-changed")
        return item,rect
    finally:
        emit(record)


def windows_cancel_button(h,pid,bounds,guard,u,gui,con,process,identity):
    # No progress IO or UIA work between final native recheck and BM_CLICK.
    check(windows_cancel_identity(h,pid,bounds,guard,u,gui,con,process,"revalidate",lambda _:None)==identity,
          "cancel-identity-changed")
    item,_=identity
    result=ctypes.c_size_t()
    check(u.SendMessageTimeoutW(item,0x00f5,0,0,2,2000,ctypes.byref(result)),"cancel-action")



def windows_probe(pid, exe, expected, main, trace):
    trace.stage="dialog-discovery"
    import psutil
    import win32gui, win32api, win32con, win32process
    from pywinauto import Desktop
    from ctypes import wintypes
    check(Path(psutil.Process(pid).exe()).resolve() == exe, "desktop-executable")
    visible_main = [w for w in Desktop(backend="uia").windows(title="OMP Desktop", visible_only=True)
            if w.process_id() == pid]
    check(len(visible_main) == 1 and visible_main[0].handle==main, "desktop-window")
    def owned():
        h = win32gui.GetForegroundWindow()
        distinct=bool(h and h!=main)
        visible=distinct and bool(win32gui.IsWindowVisible(h))
        title=visible and win32gui.GetWindowText(h)==TITLE
        pid_match=title and win32process.GetWindowThreadProcessId(h)[1]==pid
        class_match=pid_match and win32gui.GetClassName(h)=="#32770"
        owner_match=class_match and win32gui.GetAncestor(h,win32con.GA_ROOTOWNER)==main
        trace.mark(dialogSeen=bool(pid_match),dialogDistinct=distinct,dialogVisible=visible,dialogTitleMatched=title,
                   dialogPidMatched=pid_match,dialogClassMatched=class_match,dialogOwnerMatched=owner_match,
                   dialogForegroundOwned=owner_match)
        if pid_match:
            check(owner_match,"dialog-owner")
            return h
        return None
    h = wait(owned,"dialog-discovery-timeout")
    def guard():
        check(owned() == h and Path(psutil.Process(pid).exe()).resolve() == exe, "dialog-owner-changed")
    guard()
    bounds = win32gui.GetWindowRect(h)
    screen = (0,0,win32api.GetSystemMetrics(0),win32api.GetSystemMetrics(1))
    check(inside(bounds, screen), "dialog-off-screen")
    trace.stage="dialog-accessibility"
    dialog = Desktop(backend="uia").window(handle=h).wrapper_object()
    u = windows_cancel_user32()
    emit_cancel=lambda record:trace._emit({"kind":"cancel-identity","identity":record}) if trace._emit is not None else None
    cancel,cancel_bounds=windows_cancel_identity(h,pid,bounds,guard,u,win32gui,win32con,win32process,
                                                "discover",emit_cancel,dialog)

    # Native dialog labels can expose no UIA TextPattern. Read only visible
    # Static children owned by this exact dialog, then measure its actual font
    # and word wrapping rather than considering raw accessibility text proof of fit.
    g = ctypes.WinDLL("gdi32", use_last_error=True)
    u.DrawTextW.argtypes = [wintypes.HDC,wintypes.LPCWSTR,ctypes.c_int,ctypes.POINTER(wintypes.RECT),wintypes.UINT]
    u.DrawTextW.restype = ctypes.c_int
    g.SelectObject.argtypes = [wintypes.HDC,wintypes.HANDLE]
    g.SelectObject.restype = wintypes.HANDLE
    def native_static_text(child):
        buffer = ctypes.create_unicode_buffer(1801)
        result = ctypes.c_size_t()
        if not u.SendMessageTimeoutW(child, win32con.WM_GETTEXT, len(buffer), ctypes.addressof(buffer),
                                     2, 1000, ctypes.byref(result)):
            return None
        return norm(buffer.value)
    children = []
    win32gui.EnumChildWindows(h, lambda child, _: children.append(child) or True, None)
    trace.stage="dialog-label"
    matching = [c for c in children if win32gui.GetClassName(c)=="Static" and win32gui.IsWindowVisible(c)
                and win32process.GetWindowThreadProcessId(c)[1]==pid and native_static_text(c)==expected]
    check(len(matching)<=1, "duplicate-native-label")
    style=win32gui.GetWindowLong(matching[0],win32con.GWL_STYLE) if matching else 0
    if matching and wrapping_static(style):
        trace.mark(exactLabel=True)
        trace.stage="dialog-fit"
        label = matching[0]
        label_bounds = win32gui.GetWindowRect(label)
        check(inside(label_bounds,bounds), "label-off-screen")
        left,top,right,bottom = win32gui.GetClientRect(label)
        width,height = right-left,bottom-top
        font = win32gui.SendMessage(label,win32con.WM_GETFONT,0,0)
        check(font and width>0 and height>0, "label-font-or-size")
        dc=win32gui.GetDC(label)
        check(dc,"label-device-context")
        old=g.SelectObject(dc,font)
        check(old,"label-font")
        try:
            rect=wintypes.RECT(0,0,width,0)
            # DT_CALCRECT|DT_WORDBREAK, actual alignment, prefix and edit-control semantics.
            flags=0x400|0x10|(style&0x1f)|(0x800 if style&0x80 else 0)|(0x2000 if style&0x2000 else 0)
            check("&" not in expected or style&0x80,"label-prefix-style")
            measured=u.DrawTextW(dc,expected,len(expected.encode("utf-16-le"))//2,ctypes.byref(rect),flags)
            check(measured>0 and rect.bottom<=height and rect.right<=width, "dialog-text-clipped")
        finally:
            g.SelectObject(dc,old)
            win32gui.ReleaseDC(label,dc)
        geometry="win32-static/full-text/actual-font-fit"
    else:
        # Non-wrapping Static types, unsupported styles and newer task dialogs
        # need an actual UIA visible range, not a hypothetical DrawText wrap.
        texts=[n for n in dialog.descendants(control_type="Text") if n.is_visible()
               and norm(n.element_info.name or "")==expected]
        check(len(texts)==1, "native-label-unavailable")
        n=texts[0]
        rect=n.rectangle()
        label_bounds=(rect.left,rect.top,rect.right,rect.bottom)
        check(inside(label_bounds,bounds),"label-off-screen")
        txt=n.iface_text
        full=txt.DocumentRange
        check(norm(full.GetText(-1))==expected,"native-text-range")
        trace.mark(exactLabel=True)
        trace.stage="dialog-fit"
        visible_ranges=txt.GetVisibleRanges()
        check(visible_ranges.Length==1,"native-text-range-visible")
        visible=visible_ranges.GetElement(0)
        check(norm(visible.GetText(-1))==expected,"dialog-text-clipped")
        rectangles=list(visible.GetBoundingRectangles())
        check(rectangles and len(rectangles)%4==0,"native-text-range-bounds")
        for i in range(0,len(rectangles),4):
            x,y,w,rh=rectangles[i:i+4]
            check(w>0 and rh>0 and inside((x,y,x+w,y+rh),bounds),"dialog-text-clipped")
        geometry="uia-text/full-visible-range"
    trace.mark(fitVerified=True)
    trace.stage="dialog-capture"
    for r in [label_bounds,cancel_bounds]:
        a,b,c,d=r
        hit=win32gui.WindowFromPoint(((a+c)//2,(b+d)//2))
        check(hit and win32gui.GetAncestor(hit,win32con.GA_ROOT)==h,"dialog-hit-owner")
    guard()
    png,size=png_bytes(windows_owned_image(h,bounds),bounds,label_bounds)
    guard()
    check(win32gui.GetWindowRect(h)==bounds,"dialog-geometry-changed")
    trace.mark(captureVerified=True)
    # Invoke exactly the validated native IDCANCEL button. Never click OK,
    # press Enter, issue a keyboard shortcut or call the product deletion IPC.
    trace.stage="cancel-validate"
    check(windows_cancel_identity(h,pid,bounds,guard,u,win32gui,win32con,win32process,
                                  "revalidate",emit_cancel)==(cancel,cancel_bounds),"cancel-identity-changed")
    trace.mark(cancelValidated=True)
    guard()
    trace.stage="cancel-invoke"
    trace.mark(cancelAttempted=True)
    windows_cancel_button(h,pid,bounds,guard,u,win32gui,win32con,win32process,(cancel,cancel_bounds))
    trace.mark(cancelReturned=True)
    trace.stage="dialog-close"
    wait(lambda: not win32gui.IsWindow(h) or not win32gui.IsWindowVisible(h),"dialog-close-timeout")
    trace.mark(cancelClosed=True)
    return png,{"backend":"Windows UIA / Win32","geometry":geometry,"size":size,
                "cancel":"IDCANCEL","exactText":True,"labelBounds":list(label_bounds),
                "capture":"win32-printwindow-owned-dib","captureBounds":list(bounds),"visualReviewRequired":True}

def linux_probe(pid,exe,expected,main,trace):
    trace.stage="dialog-discovery"
    import pyatspi
    from gi.repository import GLib
    check(Path(f"/proc/{pid}/exe").resolve()==exe,"desktop-executable")
    def clients(title):return linux_clients(pid,title)
    check(clients("OMP Desktop")==main,"desktop-owner-changed")
    def discover_xid():
        handle=clients(TITLE)
        found=handle is not None
        trace.mark(dialogSeen=found,dialogDistinct=found and handle!=main,dialogTitleMatched=found,dialogPidMatched=found)
        return handle
    handle=wait(discover_xid,"dialog-discovery-timeout")
    check(handle!=main,"dialog-owner")
    trace.stage="dialog-accessibility"
    desktop=pyatspi.Registry.getDesktop(0)
    apps=[a for a in desktop if a.get_process_id()==pid]
    check(len(apps)==1,"desktop-application")
    app=apps[0]
    state=lambda n,flag:n.getState().contains(flag)
    visible=lambda n:state(n,pyatspi.STATE_SHOWING) and state(n,pyatspi.STATE_VISIBLE)
    def nodes(root):
        result,pending=[],[root]
        while pending:
            n=pending.pop()
            result.append(n)
            check(len(result)<500,"native-tree-bound")
            pending.extend(list(n))
        return result
    def discover():
        try:
            app.clear_cache()
            alerts=[]
            for n in app:
                if n.getRoleName() in ("alert","dialog") and visible(n) and state(n,pyatspi.STATE_MODAL):
                    descendants=nodes(n)
                    if any(c.getRoleName()=="label" and c.name==TITLE and visible(c) for c in descendants):
                        alerts.append((n,descendants))
            check(len(alerts)<=1,"dialog-accessibility-count")
            if not alerts:return None
            return alerts[0]
        except (GLib.Error,ValueError):
            return None
    alert,desc=wait(discover,"dialog-accessibility-timeout")
    trace.mark(dialogModalAccessible=True,dialogVisible=True,dialogOwnerMatched=True)
    trace.stage="dialog-label"
    def text(node):
        try:
            txt=node.queryText()
            check(txt.characterCount<=1800,"native-label-bound")
            return norm(txt.getText(0,txt.characterCount)),txt
        except NotImplementedError:return None,None
    labels=[]
    for n in desc:
        if n.getRoleName()=="label" and visible(n):
            value,txt=text(n)
            if value==expected: labels.append((n,txt))
    check(len(labels)==1,"native-label-unavailable")
    label,txt=labels[0]
    trace.mark(exactLabel=True)
    buttons=[n for n in desc if n.getRoleName()=="push button" and n.name=="Cancel" and
             visible(n) and state(n,pyatspi.STATE_SENSITIVE) and state(n,pyatspi.STATE_ENABLED)]
    check(len(buttons)==1,"cancel-not-unique")
    cancel=buttons[0]
    def edges(node):
        r=node.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)
        return (r.x,r.y,r.x+r.width,r.y+r.height)
    bounds=edges(alert)
    label_bounds=edges(label)
    width,height=map(int,run("xdotool","getdisplaygeometry").split())
    check(inside(bounds,(0,0,width,height)) and inside(label_bounds,bounds) and
          inside(edges(cancel),bounds),"dialog-off-screen")
    trace.stage="dialog-fit"
    # Verify the actual text layout, including wraps of the complete first path
    # line. Visible AT-SPI character extents must lie inside the shown label.
    # Fixture message is BMP-only, so Python and AT-SPI offsets agree.
    for offset,character in enumerate(expected):
        if character.isspace():continue
        x,y,w,h=txt.getCharacterExtents(offset,pyatspi.DESKTOP_COORDS)
        check(w>0 and h>0 and inside((x,y,x+w,y+h),label_bounds),"dialog-text-clipped")
    trace.mark(fitVerified=True)
    trace.stage="dialog-foreground"
    def foreground():
        return int(run("xdotool","getactivewindow"))
    if foreground()==main:
        # Same parentless rfd GTK behavior as production-native-ui.py; activate
        # only a dialog already matched by PID, distinct XID and modal AT-SPI.
        run("wmctrl","-ia",hex(handle))
    wait(lambda:foreground()==handle,"dialog-foreground-timeout")
    trace.mark(dialogForegroundOwned=True)
    trace.stage="dialog-capture"
    def guard():
        check(clients(TITLE)==handle and foreground()==handle and Path(f"/proc/{pid}/exe").resolve()==exe,
              "dialog-owner-changed")
    guard()
    image,capture_bounds=linux_owned_image(handle,label_bounds,edges(cancel),guard)
    png,size=png_bytes(image,capture_bounds,label_bounds)
    guard()
    check(edges(label)==label_bounds,"dialog-geometry-changed")
    trace.mark(captureVerified=True)
    trace.stage="cancel-validate"
    check(cancel.name=="Cancel" and visible(cancel) and state(cancel,pyatspi.STATE_SENSITIVE) and state(cancel,pyatspi.STATE_ENABLED),"cancel-not-unique")
    action=cancel.queryAction()
    check(action.nActions==1 and action.getName(0)=="click","cancel-action")
    trace.mark(cancelValidated=True)
    guard()
    trace.stage="cancel-invoke"
    trace.mark(cancelAttempted=True)
    check(action.doAction(0),"cancel-action")
    trace.mark(cancelReturned=True)
    trace.stage="dialog-close"
    wait(lambda:clients(TITLE) is None,"dialog-close-timeout")
    trace.mark(cancelClosed=True)
    return png,{"backend":"AT-SPI2 / X11","geometry":"full-label/per-character-extents","size":size,
                "cancel":"Cancel","exactText":True,"labelBounds":list(label_bounds),
                "capture":"x11-composite-owned-pixmap","captureBounds":list(capture_bounds),"visualReviewRequired":True}

def main(q,emit=None,read_token=None,trace=None):
    if trace is None:trace=Trace()
    check(os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("RUNNER_ENVIRONMENT")=="github-hosted","hosted-only")
    temp=Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
    evidence=Path(q["evidence"]).resolve(strict=True)
    check(evidence==temp/"native-evidence","evidence-boundary")
    exe=Path(q["executable"]).resolve(strict=True)
    check(exe.name in ("omp-desktop","omp-desktop.exe") and exe.parent.name=="debug","executable-boundary")
    expected=q["message"]
    check(isinstance(expected,str) and 0<len(expected)<1700 and
          expected.startswith(("History file: ","History file (escaped): ")),"fixture-message")
    name=q["name"]
    check(name in ("regular","escaped") and isinstance(q["pid"],int) and q["pid"]>0,"fixture-case")
    point=verified_point(q.get("point"))
    check(callable(emit) and callable(read_token),"handoff-contract")
    trace.mark(admitted=True)
    main,click=(windows_prepare if sys.platform=="win32" else linux_prepare)(q["pid"],exe,point,trace)
    trace.stage="ready"
    trace.mark(prepared=True)
    emit({"kind":"ready","ok":True,"diagnostics":trace.snapshot()})
    check(read_token()==b"open\n","open-token")
    trace.mark(goReceived=True)
    trace.stage="open"
    click()
    png,receipt=(windows_probe if sys.platform=="win32" else linux_probe)(q["pid"],exe,expected,main,trace)
    trace.stage="evidence-write"
    path=evidence/("deletion-dialog-"+name+".png")
    with path.open("xb") as f:f.write(png)
    receipt.update(sha256=hashlib.sha256(png).hexdigest(),messageSha256=hashlib.sha256(expected.encode("utf-8")).hexdigest())
    trace.mark(pngWritten=True)
    trace.stage="complete"
    return receipt

def serve_fit(stream,emit):
    report={"ok":False,"before":None,"after":None,"fitAttempted":False,"fitReturned":False,"failure":None,"phase":"admit"}
    try:
        check(sys.platform=="win32" and os.environ.get("GITHUB_ACTIONS")=="true" and
              os.environ.get("RUNNER_ENVIRONMENT")=="github-hosted","hosted-only")
        line=stream.readline(16385)
        check(0<len(line)<=16384 and line.endswith(b"\n"),"request-bound")
        q=json.loads(line.decode("utf-8"))
        check(type(q) is dict and set(q)=={"pid","executable","viewport"} and
              type(q["pid"]) is int and q["pid"]>0,"handoff-contract")
        exe=Path(q["executable"]).resolve(strict=True)
        check(exe.name=="omp-desktop.exe" and exe.parent.name=="debug","executable-boundary")
        viewport=viewport_dimensions(q["viewport"])
        windows_fit(WindowsOpener(q["pid"],exe,fit_report=report),viewport,report)
        report["phase"]="complete"
        report["ok"]=True
    except Exception as error:
        report["failure"]=str(error) if isinstance(error,RuntimeError) and str(error) in SAFE_FAILURES else "native-api"
    emit(report)
    return 0 if report["ok"] else 1


def serve_windows_api_smoke(emit):
    report={"ok":False,"phase":"admit","failure":None,"pywin32Pinned":False,"hiddenOwned":False,
            "windowStateChecked":False,"clientMappingChecked":False,"primaryWorkChecked":False,"cleanupChecked":False}
    parent=child=None
    try:
        check(sys.platform=="win32" and os.environ.get("GITHUB_ACTIONS")=="true" and
              os.environ.get("RUNNER_ENVIRONMENT")=="github-hosted","hosted-only")
        report["phase"]="imports"
        from importlib.metadata import version
        import win32gui,win32api,win32con,win32process
        check(version("pywin32")=="312","api-smoke-version")
        report["pywin32Pinned"]=True
        report["phase"]="api-bind"
        u=windows_user32()
        windows_physical_dpi(u)
        # No visible surface, cursor action, focus activation, product or
        # desktop screenshot. Actual API execution on two owned hidden HWNDs.
        report["phase"]="hidden-create"
        parent=win32gui.CreateWindowEx(0,"STATIC","",win32con.WS_POPUP,0,0,160,120,0,0,0,None)
        child=win32gui.CreateWindowEx(0,"STATIC","",win32con.WS_CHILD,8,12,100,80,parent,0,0,None)
        check(parent and child and all(win32process.GetWindowThreadProcessId(h)[1]==os.getpid() and
              not win32gui.IsWindowVisible(h) for h in (parent,child)) and win32gui.GetParent(child)==parent and
              win32gui.GetAncestor(child,win32con.GA_ROOT)==parent and win32gui.IsChild(parent,child) and
              win32gui.GetWindowLong(child,win32con.GWL_STYLE)&win32con.WS_CHILD,"api-smoke-ownership")
        owned=[]
        def collect(h,_):
            if h==child:owned.append(h)
            return True
        win32gui.EnumChildWindows(parent,collect,None)
        check(owned==[child],"api-smoke-ownership")
        report["hiddenOwned"]=True
        report["phase"]="window-state"
        check(not win32gui.IsIconic(parent) and not u.IsZoomed(parent) and
              u.GetDpiForWindow(parent)==u.GetDpiForWindow(child)==96,"api-smoke-window-state")
        report["windowStateChecked"]=True
        report["phase"]="client-mapping"
        rect=win32gui.GetClientRect(child)
        a,b=win32gui.ClientToScreen(child,(0,0))
        c,d=win32gui.ClientToScreen(child,(100,80))
        check(rect==(0,0,100,80) and (c-a,d-b)==(100,80),"api-smoke-client-mapping")
        report["clientMappingChecked"]=True
        report["phase"]="primary-work"
        windows_primary_work(win32api,win32con)
        report["primaryWorkChecked"]=True
    except Exception as error:
        report["failure"]=str(error) if isinstance(error,RuntimeError) and str(error) in SAFE_FAILURES else "native-api"
    finally:
        try:
            if child:win32gui.DestroyWindow(child)
            if parent:win32gui.DestroyWindow(parent)
            if child or parent:
                check(not any(win32gui.IsWindow(h) for h in (child,parent) if h),"api-smoke-cleanup")
                report["cleanupChecked"]=True
        except Exception:
            report["failure"]="api-smoke-cleanup"
            report["phase"]="cleanup"
        if report["failure"] is None and all(report[k] for k in ("pywin32Pinned","hiddenOwned","windowStateChecked",
                "clientMappingChecked","primaryWorkChecked","cleanupChecked")):
            report["phase"]="complete"
            report["ok"]=True
        emit(report)
    return 0 if report["ok"] else 1


# Locked windows-sys 0.61.2 TASKDIALOGCONFIG is repr(C, packed(1)).
# All union members are one pointer. X64 layout independently asserted.
class TaskDialogConfig(ctypes.Structure):
    _pack_=1
    _fields_=[("cbSize",ctypes.c_uint32),("hwndParent",ctypes.c_void_p),("hInstance",ctypes.c_void_p),
              ("dwFlags",ctypes.c_int32),("dwCommonButtons",ctypes.c_int32),("pszWindowTitle",ctypes.c_void_p),
              ("mainIcon",ctypes.c_void_p),("pszMainInstruction",ctypes.c_void_p),("pszContent",ctypes.c_void_p),
              ("cButtons",ctypes.c_uint32),("pButtons",ctypes.c_void_p),("nDefaultButton",ctypes.c_int32),
              ("cRadioButtons",ctypes.c_uint32),("pRadioButtons",ctypes.c_void_p),("nDefaultRadioButton",ctypes.c_int32),
              ("pszVerificationText",ctypes.c_void_p),("pszExpandedInformation",ctypes.c_void_p),
              ("pszExpandedControlText",ctypes.c_void_p),("pszCollapsedControlText",ctypes.c_void_p),
              ("footerIcon",ctypes.c_void_p),("pszFooter",ctypes.c_void_p),("pfCallback",ctypes.c_void_p),
              ("lpCallbackData",ctypes.c_ssize_t),("cxWidth",ctypes.c_uint32)]


class ActivationContext(ctypes.Structure):
    _fields_=[("cbSize",ctypes.c_uint32),("dwFlags",ctypes.c_uint32),("lpSource",ctypes.c_wchar_p),
              ("wProcessorArchitecture",ctypes.c_uint16),("wLangId",ctypes.c_uint16),
              ("lpAssemblyDirectory",ctypes.c_wchar_p),("lpResourceName",ctypes.c_wchar_p),
              ("lpApplicationName",ctypes.c_wchar_p),("hModule",ctypes.c_void_p)]


SMOKE_OWNER="OMP synthetic Cancel proof owner"
SMOKE_TITLE="OMP synthetic Cancel proof dialog"
SMOKE_TEXT="Synthetic native TaskDialog. Only Cancel may be invoked. No history or product exists in this process."
SMOKE_CHILD_PHASES=("admit","abi","activation","comctl-v6","owner-create","task-dialog","owner-cleanup","complete")


def check_task_dialog_abi():
    check(ctypes.sizeof(ctypes.c_void_p)==8 and ctypes.sizeof(TaskDialogConfig)==160 and
          TaskDialogConfig.hwndParent.offset==4 and TaskDialogConfig.pszContent.offset==52 and
          TaskDialogConfig.pfCallback.offset==140 and TaskDialogConfig.cxWidth.offset==156 and
          ctypes.sizeof(ActivationContext)==56 and ActivationContext.lpSource.offset==8 and
          ActivationContext.hModule.offset==48,"cancel-smoke-abi")


def task_dialog_child(emit):
    """Hosted synthetic child only. Activate Windows Common Controls v6,
    create our own visible owner, and use the exact locked RFD native API.
    No mouse/key, no product, no history, no external process access.
    """
    import tempfile
    report={"ok":False,"phase":"admit","v6":False,"returnedIdCancel":False,"ownerCleaned":False,"failure":None}
    owner=None
    try:
        check(sys.platform=="win32" and os.environ.get("GITHUB_ACTIONS")=="true" and
              os.environ.get("RUNNER_ENVIRONMENT")=="github-hosted","hosted-only")
        report["phase"]="abi"
        check_task_dialog_abi()
        from ctypes import wintypes
        k=ctypes.WinDLL("kernel32",use_last_error=True)
        k.CreateActCtxW.argtypes=[ctypes.POINTER(ActivationContext)]
        k.CreateActCtxW.restype=wintypes.HANDLE
        k.ActivateActCtx.argtypes=[wintypes.HANDLE,ctypes.POINTER(ctypes.c_size_t)]
        k.ActivateActCtx.restype=wintypes.BOOL
        k.DeactivateActCtx.argtypes=[wintypes.DWORD,ctypes.c_size_t]
        k.DeactivateActCtx.restype=wintypes.BOOL
        k.ReleaseActCtx.argtypes=[wintypes.HANDLE]
        k.ReleaseActCtx.restype=None
        report["phase"]="activation"
        temp=Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
        with tempfile.TemporaryDirectory(prefix="native-cancel-v6-",dir=temp) as td:
            manifest=Path(td)/"test.manifest"
            manifest.write_text('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">'
                '<assemblyIdentity version="1.0.0.0" processorArchitecture="amd64" name="OMP.Cancel.Proof" type="win32"/>'
                '<dependency><dependentAssembly><assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" '
                'version="6.0.0.0" processorArchitecture="amd64" publicKeyToken="6595b64144ccf1df" language="*"/>'
                '</dependentAssembly></dependency></assembly>',encoding="utf-8")
            act=ActivationContext();act.cbSize=ctypes.sizeof(act);act.lpSource=str(manifest)
            handle=k.CreateActCtxW(ctypes.byref(act))
            check(handle not in (0,None,ctypes.c_void_p(-1).value),"cancel-smoke-activation")
            cookie=ctypes.c_size_t()
            active=False
            try:
                check(k.ActivateActCtx(handle,ctypes.byref(cookie)),"cancel-smoke-activation")
                active=True
                report["phase"]="comctl-v6"
                com=ctypes.WinDLL("comctl32.dll",use_last_error=True)
                class Version(ctypes.Structure):
                    _fields_=[(name,ctypes.c_uint32) for name in ("cbSize","major","minor","build","platform")]
                info=Version();info.cbSize=ctypes.sizeof(info)
                com.DllGetVersion.argtypes=[ctypes.POINTER(Version)];com.DllGetVersion.restype=ctypes.c_int32
                check(com.DllGetVersion(ctypes.byref(info))==0 and info.major==6,"cancel-smoke-comctl-v6")
                report["v6"]=True
                com.TaskDialogIndirect.argtypes=[ctypes.POINTER(TaskDialogConfig),ctypes.POINTER(ctypes.c_int32),
                                                 ctypes.POINTER(ctypes.c_int32),ctypes.POINTER(wintypes.BOOL)]
                com.TaskDialogIndirect.restype=ctypes.c_int32
                # Import the GUI bindings after the explicit v6 activation.
                import win32gui,win32api,win32con,win32process
                u=windows_user32();windows_physical_dpi(u)
                _,work=windows_primary_work(win32api,win32con)
                report["phase"]="owner-create"
                owner=win32gui.CreateWindowEx(0,"STATIC",SMOKE_OWNER,win32con.WS_OVERLAPPEDWINDOW|win32con.WS_VISIBLE,
                    work[0]+30,work[1]+30,400,250,0,0,0,None)
                check(owner and win32process.GetWindowThreadProcessId(owner)[1]==os.getpid() and
                      win32gui.IsWindowVisible(owner) and win32gui.GetAncestor(owner,win32con.GA_ROOT)==owner,
                      "cancel-smoke-owner")
                # TaskDialogIndirect's normal activation is used, exactly as
                # in RFD. The inspecting process requires actual foreground;
                # no forced focus or input to compensate if this is denied.
                # Same RFD 0.18 feature-selected TaskDialogIndirect flags,
                # common buttons and warning icon. No custom button IDs.
                config=TaskDialogConfig();config.cbSize=ctypes.sizeof(config)
                config.hwndParent=owner;config.dwFlags=0x01000008;config.dwCommonButtons=0x9
                title=ctypes.create_unicode_buffer(SMOKE_TITLE);content=ctypes.create_unicode_buffer(SMOKE_TEXT)
                config.pszWindowTitle=ctypes.addressof(title);config.pszContent=ctypes.addressof(content)
                config.mainIcon=65535
                button=ctypes.c_int32();radio=ctypes.c_int32();verification=wintypes.BOOL()
                report["phase"]="task-dialog"
                hr=com.TaskDialogIndirect(ctypes.byref(config),ctypes.byref(button),ctypes.byref(radio),ctypes.byref(verification))
                check(hr==0 and button.value==2,"cancel-smoke-return")
                report["returnedIdCancel"]=True
            finally:
                try:
                    if owner:
                        if sys.exc_info()[0] is None:report["phase"]="owner-cleanup"
                        win32gui.DestroyWindow(owner)
                        check(not win32gui.IsWindow(owner),"cancel-smoke-cleanup")
                        report["ownerCleaned"]=True
                finally:
                    try:
                        if active:check(k.DeactivateActCtx(0,cookie.value),"cancel-smoke-activation")
                    finally:k.ReleaseActCtx(handle)
        report["phase"]="complete"
        report["ok"]=True
    except Exception as error:
        report["failure"]=str(error) if isinstance(error,RuntimeError) and str(error) in SAFE_FAILURES else "native-api"
    emit(report)
    return 0 if report["ok"] else 1


def serve_windows_cancel_smoke(emit):
    """Actually exercise the production witness's ID2/BM_CLICK against a
    separate hosted synthetic TaskDialogIndirect process before product build.
    """
    report={"ok":False,"phase":"admit","failure":None,"identities":[],"attempted":False,
            "returned":False,"closed":False,"childExited":False,"cleanupConfirmed":False,"child":None}
    proc=None
    try:
        check(sys.platform=="win32" and os.environ.get("GITHUB_ACTIONS")=="true" and
              os.environ.get("RUNNER_ENVIRONMENT")=="github-hosted","hosted-only")
        import psutil
        import win32gui,win32api,win32con,win32process
        physical=windows_user32();windows_physical_dpi(physical)
        u=windows_cancel_user32()
        report["phase"]="child-launch"
        proc=subprocess.Popen([sys.executable,str(Path(__file__).resolve()),"--cancel-smoke-child"],
                              stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                              creationflags=subprocess.CREATE_NO_WINDOW)
        pid=proc.pid;child_exe=Path(sys.executable).resolve()
        started=psutil.Process(pid).create_time()
        def result():
            out,_=proc.communicate(timeout=5)
            check(len(out)<=1024,"cancel-smoke-child")
            q=json.loads(out)
            flags=("ok","v6","returnedIdCancel","ownerCleaned")
            check(type(q) is dict and set(q)==set(flags)|{"phase","failure"} and
                  all(type(q[k]) is bool for k in flags) and q["phase"] in SMOKE_CHILD_PHASES and
                  (q["failure"] is None or q["failure"] in SAFE_FAILURES),"cancel-smoke-child")
            report["child"]=q
            return q
        def exact_process():
            if proc.poll() is not None:
                result()
                raise RuntimeError("cancel-smoke-child")
            p=psutil.Process(pid)
            check(Path(p.exe()).resolve()==child_exe and p.create_time()==started,"cancel-smoke-owner")
        def exact_owner():
            exact_process()
            rows=[]
            def collect(h,_):
                if win32process.GetWindowThreadProcessId(h)[1]==pid and win32gui.GetWindowText(h)==SMOKE_OWNER:
                    rows.append(h)
                return True
            win32gui.EnumWindows(collect,None)
            check(len(rows)<=1,"cancel-smoke-owner")
            if not rows:return None
            h=rows[0]
            check(win32gui.IsWindowVisible(h) and win32gui.GetAncestor(h,win32con.GA_ROOT)==h,"cancel-smoke-owner")
            return h
        report["phase"]="dialog-discovery"
        parent=wait(exact_owner,"cancel-smoke-owner")
        def owned():
            check(exact_owner()==parent,"cancel-smoke-owner")
            h=win32gui.GetForegroundWindow()
            if not h or h==parent or win32process.GetWindowThreadProcessId(h)[1]!=pid:return None
            check(win32gui.GetWindowText(h)==SMOKE_TITLE and win32gui.GetClassName(h)=="#32770" and
                  win32gui.IsWindowVisible(h) and win32gui.GetAncestor(h,win32con.GA_ROOTOWNER)==parent,
                  "cancel-smoke-owner")
            return h
        h=wait(owned,"cancel-smoke-owner")
        def guard():check(owned()==h,"cancel-smoke-owner")
        bounds=tuple(win32gui.GetWindowRect(h))
        check(inside(bounds,(0,0,win32api.GetSystemMetrics(0),win32api.GetSystemMetrics(1))),"dialog-off-screen")
        report["phase"]="cancel-identity"
        # This cheap independent API gate deliberately uses only bounded
        # Win32 calls, not COM/UIA provider enumeration. Product witness still
        # correlates UIA when available, and retains exact label/capture proof.
        identity=windows_cancel_identity(h,pid,bounds,guard,u,win32gui,win32con,win32process,
                                        "discover",report["identities"].append)
        check(windows_cancel_identity(h,pid,bounds,guard,u,win32gui,win32con,win32process,
                                      "revalidate",report["identities"].append)==identity,"cancel-identity-changed")
        report["phase"]="cancel-invoke"
        report["attempted"]=True
        windows_cancel_button(h,pid,bounds,guard,u,win32gui,win32con,win32process,identity)
        report["returned"]=True
        report["phase"]="dialog-close"
        wait(lambda:not win32gui.IsWindow(h) or not win32gui.IsWindowVisible(h),"dialog-close-timeout")
        report["closed"]=True
        report["phase"]="child-result"
        q=result()
        report["childExited"]=proc.returncode==0
        check(report["childExited"] and q["ok"] and q["phase"]=="complete" and q["v6"] and
              q["returnedIdCancel"] and q["ownerCleaned"] and q["failure"] is None,"cancel-smoke-return")
        report["phase"]="complete";report["ok"]=True
    except Exception as error:
        report["failure"]=str(error) if isinstance(error,RuntimeError) and str(error) in SAFE_FAILURES else "native-api"
    finally:
        if proc is not None:
            try:
                if proc.poll() is None:proc.kill();proc.communicate(timeout=3)
                report["cleanupConfirmed"]=proc.poll() is not None
                check(report["cleanupConfirmed"],"cancel-smoke-cleanup")
            except Exception:
                report["failure"]="cancel-smoke-cleanup"
                report["ok"]=False
        emit(report)
    return 0 if report["ok"] else 1



SAFE_FAILURES=frozenset(["cancel-smoke-abi","cancel-smoke-activation","cancel-smoke-comctl-v6","cancel-smoke-owner","cancel-smoke-return","cancel-smoke-cleanup","cancel-smoke-child"]+["cancel-tree-bound","cancel-native-cardinality","cancel-native-owner","cancel-native-caption","cancel-native-hit","cancel-uia-conflict","cancel-identity-changed"]+["api-smoke-version","api-smoke-ownership","api-smoke-window-state","api-smoke-client-mapping","api-smoke-cleanup"]+['opener-dpi-context', 'opener-webview-owner', 'opener-work-area', 'opener-geometry-bound', 'opener-point-mapping', 'opener-fit-window', 'opener-window-state', 'opener-geometry-changed']+['cancel-action', 'cancel-not-unique', 'cancel-off-screen', 'capture-gdi-flush', 'capture-memory-bitmap', 'capture-memory-dc', 'capture-select-bitmap', 'desktop-application', 'desktop-executable', 'desktop-owner-changed', 'desktop-window', 'dialog-accessibility-count', 'dialog-accessibility-timeout', 'dialog-close-timeout', 'dialog-discovery-timeout', 'dialog-foreground-timeout', 'dialog-geometry-changed', 'dialog-hit-owner', 'dialog-image-empty', 'dialog-image-size', 'dialog-image-size-mismatch', 'dialog-label-image-empty', 'dialog-off-screen', 'dialog-owner', 'dialog-owner-changed', 'dialog-text-clipped', 'duplicate-native-label', 'evidence-boundary', 'executable-boundary', 'fixture-case', 'fixture-message', 'handoff-contract', 'hosted-only', 'label-device-context', 'label-font', 'label-font-or-size', 'label-off-screen', 'label-prefix-style', 'native-label-bound', 'native-label-unavailable', 'native-text-range', 'native-text-range-bounds', 'native-text-range-visible', 'native-tree-bound', 'open-token', 'opener-client-geometry', 'opener-dpi', 'opener-foreground', 'opener-hit-owner', 'opener-point', 'opener-pointer-ancestry', 'opener-pointer-moved', 'printwindow-unsupported', 'request-bound', 'trace-contract', 'window-not-unique', 'x11-capture-cleanup', 'x11-composite-unavailable', 'x11-dialog-geometry', 'x11-dialog-not-viewable', 'x11-dialog-occluded', 'x11-image-format', 'x11-label-translucent', 'x11-pixmap-unavailable', 'x11-redirect-failed', 'x11-window-ancestry', 'x11-window-count', 'x11-window-screen'])

def serve(stream,emit,probe=main):
    trace=Trace(emit)
    try:
        line=stream.readline(16385)
        check(0<len(line)<=16384 and line.endswith(b"\n"),"request-bound")
        request=json.loads(line.decode("utf-8"))
        trace.progress()
        receipt=probe(request,emit,lambda:stream.readline(16),trace)
        emit({"kind":"result","ok":True,"receipt":receipt,"diagnostics":trace.snapshot()})
        return 0
    except Exception as error:
        code=str(error) if isinstance(error,RuntimeError) and str(error) in SAFE_FAILURES else "native-api"
        emit({"kind":"result","ok":False,"failure":code,"diagnostics":trace.snapshot()})
        return 1

if __name__=="__main__":
    emit=lambda record:print(json.dumps(record),flush=True)
    if sys.argv[1:]==["--api-smoke"]:
        sys.exit(serve_windows_api_smoke(emit))
    if sys.argv[1:]==["--cancel-smoke"]:
        sys.exit(serve_windows_cancel_smoke(emit))
    if sys.argv[1:]==["--cancel-smoke-child"]:
        sys.exit(task_dialog_child(emit))
    if sys.argv[1:]==["--fit-window"]:
        sys.exit(serve_fit(sys.stdin.buffer,emit))
    if len(sys.argv)!=1:sys.exit(1)
    sys.exit(serve(sys.stdin.buffer,emit))
