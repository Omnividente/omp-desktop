"""Deterministic capture guards only; these tests do not claim native OS proof."""
import importlib.util
import io
import json
import os
import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch
from PIL import Image, ImageDraw

SPEC=importlib.util.spec_from_file_location("dialog_probe",Path(__file__).with_name("deletion-dialog-native.py"))
PROBE=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PROBE)

class CaptureGuardTests(unittest.TestCase):
    def test_only_real_wrapping_styles_use_font_fit(self):
        for style in (0x0,0x1,0x2,0x80,0x2001):
            self.assertTrue(PROBE.wrapping_static(style))
        for style in (0xb,0xc,0x4000,0x8001,0xc002,0x200,0x3,0x11):
            self.assertFalse(PROBE.wrapping_static(style))

    def test_nonempty_size_and_label_fit_are_required(self):
        bounds=(10,20,170,140)
        label=(15,25,155,100)
        frame=Image.new("RGB",(160,120),"white")
        draw=ImageDraw.Draw(frame)
        for i in range(15):
            draw.rectangle((8*i,5,8*i+5,70),fill=(i*17,255-i*17,i*7))
        png,size=PROBE.png_bytes(frame,bounds,label)
        self.assertEqual(size,[160,120])
        self.assertTrue(png.startswith(b"\x89PNG\r\n\x1a\n"))
        with self.assertRaisesRegex(RuntimeError,"dialog-image-size-mismatch"):
            PROBE.png_bytes(frame.resize((159,120)),bounds,label)
        with self.assertRaisesRegex(RuntimeError,"label-off-screen"):
            PROBE.png_bytes(frame,bounds,(9,25,155,100))
        with self.assertRaisesRegex(RuntimeError,"dialog-label-image-empty"):
            PROBE.png_bytes(Image.new("RGB",(160,120),"white"),bounds,label)
        with self.assertRaisesRegex(RuntimeError,"dialog-label-image-empty"):
            PROBE.png_bytes(frame,bounds,(135,105,155,130))

    def test_overlay_intersection(self):
        r=(10,10,110,110)
        self.assertTrue(PROBE.overlaps(r,(100,99,120,120)))
        self.assertTrue(PROBE.overlaps(r,(0,0,200,200)))
        self.assertFalse(PROBE.overlaps(r,(110,10,210,110)))
        self.assertFalse(PROBE.overlaps(r,(0,0,9,9)))

    def test_x11_pixel_format_and_transparent_label_fail_closed(self):
        # Known little-endian BGRX and BGRA inputs. A transparent corner must
        # not expose its original RGB; nonopaque label would invalidate proof.
        bgrx=bytes([0,5,250,0])*4
        image=PROBE.decode_x11_pixels(bgrx,2,2,24,(0,0,2,2))
        self.assertEqual(image.getpixel((0,0)),(250,5,0))
        data=bytes([0,5,250,0])+bytes([0,5,250,255])*3
        image=PROBE.decode_x11_pixels(data,2,2,32,(1,0,2,2))
        self.assertEqual(image.getpixel((0,0)),(204,204,204))
        self.assertEqual(image.getpixel((1,0)),(250,5,0))
        with self.assertRaisesRegex(RuntimeError,"x11-label-translucent"):
            PROBE.decode_x11_pixels(data,2,2,32,(0,0,2,2))
        with self.assertRaisesRegex(RuntimeError,"x11-image-format"):
            PROBE.decode_x11_pixels(data[:-1],2,2,32,(1,0,2,2))

    def test_admission_rejects_non_hosted(self):
        with patch.dict(os.environ,{"GITHUB_ACTIONS":"false","RUNNER_ENVIRONMENT":"local"}):
            with self.assertRaisesRegex(RuntimeError,"hosted-only"):
                PROBE.main({})

class HandoffGuardTests(unittest.TestCase):
    def request(self,temp):
        evidence=temp/"native-evidence"
        evidence.mkdir()
        exe=temp/"debug"/"omp-desktop"
        exe.parent.mkdir()
        exe.write_bytes(b"synthetic mock, never executed")
        return {"pid":17,"executable":str(exe),"evidence":str(evidence),
                "name":"escaped","message":"History file (escaped): mock synthetic",
                "point":{"x":200,"y":150,"w":1200,"h":820,"dpr":1}}

    def exercise(self,token,fail=None):
        with tempfile.TemporaryDirectory() as td:
            temp=Path(td)
            q=self.request(temp)
            frames,actions=[],[]
            def emit(frame):
                frames.append(frame)
                if frame["kind"]=="ready":actions.append("ready")
            def prepare(pid,exe,point,trace):
                actions.append("prepare")
                if fail=="ownership":raise RuntimeError("opener-hit-owner")
                trace.mark(mainOwned=True,foregroundOwned=True,clientGeometry=True,pointerOwned=True)
                def click():
                    actions.append("click")
                    trace.mark(clickAttempted=True)
                    if fail=="click":raise RuntimeError("opener-hit-owner")
                    trace.mark(clickReturned=True)
                return "mock-main",click
            def probe(pid,exe,expected,main,trace):
                actions.append("probe")
                self.assertEqual(main,"mock-main")
                trace.stage="cancel-invoke"
                trace.mark(dialogSeen=True,dialogDistinct=True,dialogVisible=True,dialogTitleMatched=True,
                            dialogPidMatched=True,dialogOwnerMatched=True,dialogModalAccessible=True,
                            dialogForegroundOwned=True,exactLabel=True,fitVerified=True,captureVerified=True,
                            cancelValidated=True,cancelAttempted=True,cancelReturned=True)
                trace.stage="dialog-close"
                if fail=="close":raise RuntimeError("dialog-close-timeout")
                trace.mark(cancelClosed=True)
                # Mock bytes in isolated temp only; never native screenshot evidence.
                return b"mock test bytes",{"exactText":True}
            line=(json.dumps(q)+"\n").encode()
            with patch.dict(os.environ,{"GITHUB_ACTIONS":"true","RUNNER_ENVIRONMENT":"github-hosted","RUNNER_TEMP":str(temp)}), \
                 patch.object(PROBE.sys,"platform","linux"), \
                 patch.object(PROBE,"linux_prepare",prepare),patch.object(PROBE,"linux_probe",probe):
                code=PROBE.serve(io.BytesIO(line+token),emit)
            exists=(temp/"native-evidence/deletion-dialog-escaped.png").exists()
            return code,frames,actions,exists

    def test_exact_ready_precedes_single_open_token(self):
        code,frames,actions,exists=self.exercise(b"open\n")
        self.assertEqual(code,0)
        self.assertEqual(actions,["prepare","ready","click","probe"])
        self.assertTrue(exists)
        self.assertEqual([x["kind"] for x in frames].count("ready"),1)
        self.assertTrue(frames[-1]["diagnostics"]["flags"]["cancelClosed"])

    def test_missing_or_invalid_token_never_clicks(self):
        for token in (b"",b"OPEN\n",b"again\n"):
            code,frames,actions,exists=self.exercise(token)
            self.assertEqual(code,1)
            self.assertEqual(actions,["prepare","ready"])
            self.assertEqual(frames[-1]["failure"],"open-token")
            self.assertFalse(frames[-1]["diagnostics"]["flags"]["clickAttempted"])
            self.assertFalse(exists)

    def test_failed_ownership_does_not_send_ready_or_open(self):
        code,frames,actions,exists=self.exercise(b"open\n","ownership")
        self.assertEqual(code,1);self.assertEqual(actions,["prepare"])
        self.assertEqual(frames[-1]["failure"],"opener-hit-owner")
        self.assertFalse(exists)

    def test_open_uncertainty_and_close_timeout_never_recick_or_write_image(self):
        code,frames,actions,exists=self.exercise(b"open\n","click")
        self.assertEqual(code,1);self.assertEqual(actions,["prepare","ready","click"])
        self.assertTrue(frames[-1]["diagnostics"]["flags"]["clickAttempted"])
        self.assertFalse(frames[-1]["diagnostics"]["flags"]["clickReturned"])
        self.assertFalse(exists)
        code,frames,actions,exists=self.exercise(b"open\n","close")
        self.assertEqual(code,1);self.assertEqual(actions,["prepare","ready","click","probe"])
        self.assertEqual(frames[-1]["failure"],"dialog-close-timeout")
        self.assertTrue(frames[-1]["diagnostics"]["flags"]["cancelReturned"])
        self.assertFalse(frames[-1]["diagnostics"]["flags"]["cancelClosed"])
        self.assertFalse(exists)

    def test_bad_client_point_and_bounded_request_fail_closed(self):
        for point in (None,{"x":200,"y":150,"w":1200,"h":820,"dpr":2},
                      {"x":0,"y":150,"w":1200,"h":820,"dpr":1},
                      {"x":200.25,"y":150,"w":1200,"h":820,"dpr":1}):
            with self.assertRaisesRegex(RuntimeError,"opener-point"):PROBE.verified_point(point)
        frames=[]
        code=PROBE.serve(io.BytesIO(b"x"*16385),frames.append,lambda *a: self.fail("overlong request entered probe"))
        self.assertEqual(code,1);self.assertEqual(frames[-1]["failure"],"request-bound")

class WinCall:
    def __init__(self,fn):self.fn=fn
    def __call__(self,*args):return self.fn(*args)


class MockWin:
    """Synthetic Win32 transport, not actual Windows evidence."""
    def __init__(self,outer=(20,30,1220,850),work=(0,0,1680,1010)):
        from types import SimpleNamespace
        self.outer=outer
        self.work=work
        self.primary=(0,0,work[2],work[3]+40)
        self.offset=(0,0)
        self.children=[2,3]
        self.classes={1:"main",2:"WRY_WEBVIEW",3:"render"}
        self.parents={2:1,3:2}
        self.pids={1:17,2:17,3:19}
        self.dpis={1:96,2:96}
        self.foreground=1
        self.hit=3
        self.cursor=None
        self.moves=[]
        self.clicks=[]
        self.fits=[]
        self.bad_delta=False
        self.bad_point=False
        self.zoomed=False
        self.exe=Path("/isolated/debug/omp-desktop.exe").resolve()
        self.con=SimpleNamespace(GA_ROOT=2,GWL_STYLE=-16,WS_CHILD=0x40000000,MONITOR_DEFAULTTOPRIMARY=1,
          SWP_NOZORDER=4,SWP_NOACTIVATE=16,SWP_NOOWNERZORDER=512,MOUSEEVENTF_LEFTDOWN=2,MOUSEEVENTF_LEFTUP=4)
        self.u=SimpleNamespace(SetThreadDpiAwarenessContext=WinCall(lambda _:1),
          GetThreadDpiAwarenessContext=WinCall(lambda:-4),AreDpiAwarenessContextsEqual=WinCall(lambda a,b:True),
          GetDpiForWindow=WinCall(lambda h:self.dpis[h]),IsZoomed=WinCall(lambda h:self.zoomed))
        self.modules={"psutil":SimpleNamespace(Process=lambda pid:SimpleNamespace(exe=lambda:str(self.exe),create_time=lambda:44)),
          "win32gui":self,"win32api":self,"win32con":self.con,
          "win32process":SimpleNamespace(GetWindowThreadProcessId=lambda h:(100,self.pids[h]))}

    def EnumWindows(self,callback,data):callback(1,data)
    def EnumChildWindows(self,h,callback,data):
        for c in self.children:
            if not callback(c,data):break
    def IsWindowVisible(self,h):return True
    def GetWindowText(self,h):return "OMP Desktop"
    def GetAncestor(self,h,flag):return 1 if h in self.classes else h
    def GetClassName(self,h):return self.classes[h]
    def GetParent(self,h):return self.parents[h]
    def GetWindowLong(self,h,flag):return self.con.WS_CHILD
    def GetForegroundWindow(self):return self.foreground
    def IsIconic(self,h):return False
    def GetWindowRect(self,h):return self.outer
    def GetClientRect(self,h):
        a,b,c,d=self.outer
        size=(c-a-16,d-b-39)
        if h==2:size=(size[0]-self.offset[0],size[1]-self.offset[1])
        return (0,0,*size)
    def ClientToScreen(self,h,p):
        a,b,_,_=self.outer
        x,y=p
        ox,oy=self.offset if h==2 else (0,0)
        if h==2 and self.bad_delta and x>1000:x+=1
        if h==2 and self.bad_point and 0<x<1000:x+=1
        return (a+8+ox+x,b+31+oy+y)
    def GetSystemMetrics(self,i):return self.primary[i+2]
    def MonitorFromPoint(self,p,flag):return 99
    def GetMonitorInfo(self,h):return {"Monitor":self.primary,"Work":self.work,"Flags":1}
    def WindowFromPoint(self,p):return self.hit
    def IsChild(self,h,child):return h==2 and child==3
    def SetCursorPos(self,p):self.cursor=p;self.moves.append(p)
    def GetCursorPos(self):return self.cursor
    def mouse_event(self,event,*args):self.clicks.append(event)
    def SetWindowPos(self,h,z,x,y,w,height,flags):
        self.fits.append((h,x,y,w,height,flags))
        self.outer=(x,y,x+w,y+height)
    def viewport(self):
        _,_,w,h=self.GetClientRect(2)
        return {"w":w,"h":h,"dpr":1}
    def context(self):
        from contextlib import ExitStack
        stack=ExitStack()
        stack.enter_context(patch.dict(PROBE.sys.modules,self.modules))
        stack.enter_context(patch.object(PROBE.ctypes,"WinDLL",lambda *a,**kw:self.u,create=True))
        stack.enter_context(patch.object(PROBE.time,"sleep",lambda s:None))
        return stack


class WindowsGeometryTests(unittest.TestCase):
    def make_point(self,win):return dict(win.viewport(),x=100,y=120)

    def test_api_smoke_refuses_non_hosted_before_native_imports(self):
        frames=[]
        with patch.dict(os.environ,{"GITHUB_ACTIONS":"false","RUNNER_ENVIRONMENT":"local"}):
            self.assertEqual(PROBE.serve_windows_api_smoke(frames.append),1)
        self.assertEqual(frames[0]["phase"],"admit")
        self.assertEqual(frames[0]["failure"],"hosted-only")
        self.assertFalse(frames[0]["hiddenOwned"])

    def test_actual_pywin32_surface_has_no_gui_iszoomed_and_user32_state_guard(self):
        w=MockWin()
        self.assertFalse(hasattr(w,"IsZoomed")) # exact b312 module surface
        report={"phase":"admit"}
        with w.context():
            opener=PROBE.WindowsOpener(17,w.exe,fit_report=report)
            self.assertEqual(report["phase"],"identity-dpi")
            self.assertTrue(PROBE.click_geometry(opener.snapshot(w.viewport())))
            w.zoomed=True
            with self.assertRaisesRegex(RuntimeError,"opener-window-state"):
                opener.snapshot(w.viewport())
            self.assertEqual(report["phase"],"identity-window-state")
        self.assertEqual(w.moves,[]);self.assertEqual(w.fits,[]);self.assertEqual(w.clicks,[])

    def test_wd3_primary_containment_failure_fits_once_and_reobserves_dimensions(self):
        w=MockWin(outer=(0,0,1200,820),work=(0,0,1024,728))
        old=w.viewport()
        report={"before":None,"after":None,"fitAttempted":False,"fitReturned":False}
        with w.context():
            opener=PROBE.WindowsOpener(17,w.exe)
            PROBE.windows_fit(opener,old,report)
            self.assertTrue(report["before"]["mainSizeMatches"])
            self.assertTrue(report["before"]["mainDeltaMatches"])
            self.assertFalse(report["before"]["mainScreenContained"])
            self.assertTrue(report["fitAttempted"] and report["fitReturned"])
            self.assertEqual(len(w.fits),1)
            self.assertEqual(w.fits[0][:5],(1,0,0,1024,728))
            self.assertEqual(w.moves,[]);self.assertEqual(w.clicks,[])
            self.assertFalse(PROBE.click_geometry(report["after"])) # stale CSS dimensions
            frames=[]
            with self.assertRaisesRegex(RuntimeError,"opener-client-geometry"):
                PROBE.windows_prepare(17,w.exe,dict(old,x=100,y=120),PROBE.Trace(frames.append))
            self.assertEqual(w.moves,[]);self.assertEqual(w.clicks,[])
            self.assertFalse(next(f for f in frames if f["kind"]=="geometry")["geometry"]["webviewSizeMatches"])
            frames=[]
            main,click=PROBE.windows_prepare(17,w.exe,self.make_point(w),PROBE.Trace(frames.append))
            self.assertEqual(main,1);self.assertEqual(len(w.moves),1);self.assertEqual(w.clicks,[])
            self.assertTrue(PROBE.click_geometry(next(f for f in frames if f["kind"]=="geometry")["geometry"]))
            click();self.assertEqual(w.clicks,[2,4])

    def test_owned_offset_child_exact_client_mapping_no_fit_or_guess(self):
        w=MockWin();w.offset=(12,20)
        report={"before":None,"after":None,"fitAttempted":False,"fitReturned":False}
        with w.context():
            opener=PROBE.WindowsOpener(17,w.exe)
            PROBE.windows_fit(opener,w.viewport(),report)
            self.assertFalse(report["after"]["mainSizeMatches"])
            self.assertTrue(PROBE.click_geometry(report["after"]))
            self.assertFalse(report["fitAttempted"]);self.assertEqual(w.fits,[])
            _,click=PROBE.windows_prepare(17,w.exe,self.make_point(w),PROBE.Trace())
            self.assertEqual(w.moves,[(20+8+12+100,30+31+20+120)])
            click();self.assertEqual(w.clicks,[2,4])

    def test_bad_client_delta_or_point_mapping_never_moves(self):
        for field in ("bad_delta","bad_point"):
            w=MockWin();setattr(w,field,True)
            with w.context(),self.assertRaisesRegex(RuntimeError,"opener-client-geometry|opener-point-mapping"):
                PROBE.windows_prepare(17,w.exe,self.make_point(w),PROBE.Trace())
            self.assertEqual(w.moves,[]);self.assertEqual(w.clicks,[])

    def test_foreign_or_multiple_webview_hidden_not_owned_and_no_pointer(self):
        variants=[lambda w:w.pids.update({2:44}),lambda w:w.parents.update({2:3}),
                  lambda w:(w.classes.update({3:"WRY_WEBVIEW"})),lambda w:w.dpis.update({2:120}),
                  lambda w:setattr(w,"foreground",99)]
        for change in variants:
            w=MockWin();change(w)
            with w.context(),self.assertRaisesRegex(RuntimeError,"opener-webview-owner|opener-dpi|opener-foreground"):
                PROBE.windows_prepare(17,w.exe,self.make_point(w),PROBE.Trace())
            self.assertEqual(w.moves,[]);self.assertEqual(w.clicks,[]);self.assertEqual(w.fits,[])

    def test_same_root_non_webview_hit_refused_before_move(self):
        for hit in (1,99):
            w=MockWin();w.hit=hit
            with w.context(),self.assertRaisesRegex(RuntimeError,"opener-hit-owner"):
                PROBE.windows_prepare(17,w.exe,self.make_point(w),PROBE.Trace())
            self.assertEqual(w.moves,[]);self.assertEqual(w.clicks,[])

    def test_after_ready_resize_move_overlay_changed_child_or_focus_never_clicks(self):
        variants=[lambda w:setattr(w,"outer",(30,40,1230,860)),lambda w:setattr(w,"hit",1),
                  lambda w:setattr(w,"cursor",(20,20)),lambda w:setattr(w,"foreground",99),
                  lambda w:(w.classes.update({4:"WRY_WEBVIEW"}),w.parents.update({4:1}),w.pids.update({4:17}),w.children.__setitem__(0,4)),
                  lambda w:setattr(w,"offset",(0,1))]
        for change in variants:
            w=MockWin()
            with w.context():
                _,click=PROBE.windows_prepare(17,w.exe,self.make_point(w),PROBE.Trace())
                self.assertEqual(len(w.moves),1)
                change(w)
                with self.assertRaisesRegex(RuntimeError,"opener-geometry-changed|opener-hit-owner|opener-pointer-moved|opener-foreground|opener-webview-owner"):
                    click()
            self.assertEqual(w.clicks,[])

    def test_fit_foreground_change_never_repositions_and_tiny_area_refuses(self):
        self.assertIsNone(PROBE.fit_rectangle((10,20,1100,750),(0,0,1200,820)))
        with self.assertRaisesRegex(RuntimeError,"opener-work-area"):
            PROBE.fit_rectangle((0,0,1200,820),(0,0,800,600))
        w=MockWin(outer=(0,0,1200,820),work=(0,0,1024,728))
        with w.context():
            opener=PROBE.WindowsOpener(17,w.exe)
            w.foreground=99
            with self.assertRaisesRegex(RuntimeError,"opener-foreground"):
                PROBE.windows_fit(opener,w.viewport(),{})
        self.assertEqual(w.fits,[]);self.assertEqual(w.moves,[])


class MockCancel:
    def __init__(self):
        from types import SimpleNamespace
        self.dialog=10;self.item=20;self.bounds=(10,20,410,320)
        self.children=[20,21,22]
        self.ids={20:2,21:1,22:100}
        self.pids={20:17,21:17,22:17}
        self.parents={20:10,21:10,22:10}
        self.roots={20:10,21:10,22:10}
        self.classes={20:"Button",21:"Button",22:"Static"}
        self.styles={20:0x40000000,21:0x40000001,22:0x40000000}
        self.rects={10:self.bounds,20:(260,260,350,300),21:(160,260,250,300)}
        self.visible=True;self.enabled=True;self.text="Cancel";self.hit=20;self.owner=True;self.timeout=False
        self.clicks=[];self.records=[]
        self.con=SimpleNamespace(GA_ROOT=2,GWL_STYLE=-16,WS_CHILD=0x40000000,WM_GETTEXT=13)
        self.process=SimpleNamespace(GetWindowThreadProcessId=lambda h:(100,self.pids[h]))
        self.u=SimpleNamespace(GetDlgItem=lambda h,i:self.item,GetDlgCtrlID=lambda h:self.ids[h],
                               SendMessageTimeoutW=self.send)
    def guard(self):PROBE.check(self.owner,"dialog-owner-changed")
    def EnumChildWindows(self,h,fn,unused):
        for c in self.children:fn(c,unused)
    def GetParent(self,h):return self.parents[h]
    def GetAncestor(self,h,flag):return self.roots[h]
    def GetClassName(self,h):return self.classes[h]
    def IsWindowVisible(self,h):return self.visible
    def IsWindowEnabled(self,h):return self.enabled
    def GetWindowLong(self,h,flag):return self.styles[h]
    def GetWindowRect(self,h):return self.rects[h]
    def WindowFromPoint(self,p):return self.hit
    def send(self,h,msg,wparam,lparam,flags,ms,result):
        if msg==13:
            if self.timeout:return 0
            chars=PROBE.ctypes.cast(lparam,PROBE.ctypes.POINTER(PROBE.ctypes.c_wchar))
            for i,ch in enumerate(self.text+"\0"):chars[i]=ch
            PROBE.ctypes.cast(result,PROBE.ctypes.POINTER(PROBE.ctypes.c_size_t))[0]=len(self.text)
            return 1
        self.clicks.append((h,msg,wparam,lparam))
        return 1
    def identity(self,phase="discover",dialog=None):
        return PROBE.windows_cancel_identity(self.dialog,17,self.bounds,self.guard,self.u,self,self.con,self.process,
                                              phase,self.records.append,dialog)
    def click(self,identity):
        PROBE.windows_cancel_button(self.dialog,17,self.bounds,self.guard,self.u,self,self.con,self.process,identity)

class CancelIdentityTests(unittest.TestCase):
    def uia(self,handle=20,automation="",name="Cancel"):
        from types import SimpleNamespace
        button=SimpleNamespace(element_info=SimpleNamespace(name=name,automation_id=automation,handle=handle),
                               is_visible=lambda:True,is_enabled=lambda:True)
        return SimpleNamespace(descendants=lambda **kw:[button])

    def test_exact_native_cancel_accepts_missing_uia_id_and_records_old_predicate(self):
        w=MockCancel()
        identity=w.identity(dialog=self.uia())
        self.assertEqual(identity,(20,w.rects[20]))
        flags=w.records[0]["flags"];counts=w.records[0]["counts"]
        self.assertTrue(flags["uiaQueried"]);self.assertEqual(counts["uiaLegacyMatches"],0)
        self.assertEqual(counts["uiaHandleMatches"],1)
        self.assertEqual(counts["id2Children"],1);self.assertEqual(w.clicks,[])
        self.assertEqual(w.identity("revalidate"),identity)
        w.click(identity)
        self.assertEqual(w.clicks,[(20,0xf5,0,0)])
        self.assertNotIn((21,0xf5,0,0),w.clicks)

    def test_conflicting_uia_handle_fails_closed_even_when_native_identity_valid(self):
        w=MockCancel()
        with self.assertRaisesRegex(RuntimeError,"cancel-uia-conflict"):
            w.identity(dialog=self.uia(handle=21,automation="2"))
        self.assertTrue(w.records[0]["flags"]["uiaConflict"])
        self.assertEqual(w.clicks,[])

    def test_cardinality_parent_pid_class_state_caption_bounds_and_hit_refuse(self):
        variants=[lambda w:setattr(w,"item",21),lambda w:w.ids.update({21:2}),
          lambda w:w.parents.update({20:21}),lambda w:w.roots.update({20:99}),lambda w:w.pids.update({20:99}),
          lambda w:w.classes.update({20:"Static"}),lambda w:setattr(w,"visible",False),
          lambda w:setattr(w,"enabled",False),lambda w:w.styles.update({20:0x40000004}),
          lambda w:setattr(w,"text","OK"),lambda w:setattr(w,"text","&Cancel"),
          lambda w:setattr(w,"timeout",True),lambda w:w.rects.update({20:(0,0,5,5)}),
          lambda w:setattr(w,"hit",21),lambda w:setattr(w,"owner",False)]
        for change in variants:
            w=MockCancel();change(w)
            with self.assertRaisesRegex(RuntimeError,"cancel-native-cardinality|cancel-native-owner|cancel-native-caption|cancel-off-screen|cancel-native-hit|dialog-owner-changed"):
                w.identity()
            self.assertEqual(w.clicks,[])
            self.assertEqual(len(w.records),1)
            self.assertEqual(set(w.records[0]["flags"]),set(PROBE.CANCEL_FLAGS))

    def test_exact_same_handle_rect_and_owner_rechecked_immediately_before_action(self):
        variants=[lambda w:setattr(w,"item",21),lambda w:w.rects.update({20:(265,260,350,300)}),
                  lambda w:setattr(w,"owner",False),lambda w:setattr(w,"text","OK"),lambda w:setattr(w,"hit",21),
                  lambda w:w.rects.update({10:(11,20,410,320)})]
        for change in variants:
            w=MockCancel();identity=w.identity();self.assertEqual(w.identity("revalidate"),identity)
            change(w)
            with self.assertRaisesRegex(RuntimeError,"cancel-native-cardinality|cancel-identity-changed|dialog-owner-changed|cancel-native-caption|cancel-native-hit|dialog-geometry-changed"):
                w.click(identity)
            self.assertEqual(w.clicks,[])

    def test_taskdialog_x64_abi_and_nonhosted_smoke_never_creates_window(self):
        PROBE.check_task_dialog_abi()
        self.assertEqual(PROBE.ctypes.sizeof(PROBE.TaskDialogConfig),160)
        for probe in (PROBE.task_dialog_child,PROBE.serve_windows_cancel_smoke):
            frames=[]
            with patch.dict(os.environ,{"GITHUB_ACTIONS":"false","RUNNER_ENVIRONMENT":"local"}):
                self.assertEqual(probe(frames.append),1)
            self.assertFalse(frames[0]["ok"]);self.assertEqual(frames[0]["failure"],"hosted-only")


if __name__ == "__main__":
    unittest.main()
