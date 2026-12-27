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


from types import SimpleNamespace
import sys

class Info:
    def __init__(self, rid, parent=None, name="", handle=0, pid=17, type="Button"):
        self.runtime_id=rid;self.parent=parent;self.name=name;self.handle=handle
        self.process_id=pid;self.control_type=type;self.automation_id=""

class Button:
    def __init__(self,info,rect,visible=True,enabled=True):
        self.element_info=info;self.rect=rect;self.visible=visible;self.enabled=enabled
    def is_visible(self):return self.visible
    def is_enabled(self):return self.enabled
    def rectangle(self):return SimpleNamespace(**dict(zip(["left","top","right","bottom"],self.rect)))

class Fixture:
    def __init__(self):
        self.root=Info((1,10),handle=10,type="Window")
        self.cancel=Button(Info((1,20),self.root,"Cancel"),(200,100,260,125))
        self.ok=Button(Info((1,30),self.root,"OK"),(100,100,160,125))
        self.buttons=[self.ok,self.cancel]
        self.hwnd=10;self.bounds=(10,20,400,300);self.pid=17;self.owner=True
        self.hit_wrong=False;self.foreign=False
        self.gui=SimpleNamespace(IsWindow=lambda h:True,GetAncestor=lambda h,flag:99 if self.foreign else 10,
            WindowFromPoint=lambda p:99 if self.foreign else 10)
        self.process=SimpleNamespace(GetWindowThreadProcessId=lambda h:(22,17))
        self.con=SimpleNamespace(GA_ROOT=2)
        self.flags=dict.fromkeys(PROBE.FLAG_KEYS,False);self.counts=dict.fromkeys(PROBE.COUNT_KEYS,0)
        self.sent=[]
    def guard(self):PROBE.check(self.owner,"dialog-owner")
    def window(self,handle):
        assert handle==self.hwnd
        return SimpleNamespace(wrapper_object=lambda:SimpleNamespace(element_info=self.root,
            descendants=lambda **kw:self.buttons))
    def from_point(self,x,y):
        return self.ok if self.hit_wrong or x<180 else self.cancel
    def proof(self):
        return PROBE.proof_from_uia(self.hwnd,self.pid,self.bounds,self.guard,self,self.gui,self.con,self.process,
                                self.counts,self.flags,lambda _:None)
    def dispatch(self,*args):self.sent.append(args)

class SemanticTests(unittest.TestCase):
    def test_virtual_button_has_no_native_handle_or_automation_id_and_proof_is_semantic(self):
        f=Fixture();p=f.proof()
        self.assertEqual(p.cancel,(1,20));self.assertEqual(p.ok,(1,30))
        self.assertEqual(f.counts["legacyId2Count"],0)
        self.assertTrue(all(f.flags[k] for k in PROBE.FLAG_KEYS[:10]))
        for target,button,rid,error in [(11,2,p.cancel,"semantic-target"),(10,1,p.cancel,"semantic-id"),
                                        (10,2,p.ok,"semantic-role")]:
            with self.assertRaisesRegex(RuntimeError,error):
                PROBE.checked_semantic_cancel(p,target,button,rid,lambda:self.fail("Must not requery"),f.guard,f.dispatch)
            self.assertEqual(f.sent,[])
        PROBE.checked_semantic_cancel(p,10,2,p.cancel,f.proof,f.guard,f.dispatch)
        self.assertEqual(f.sent,[(10,1126,2,0)])

    def test_ambiguous_disabled_foreign_or_mismatched_ui_hit_is_no_proof(self):
        variants=[lambda f:f.buttons.append(Button(Info((1,40),f.root,"Cancel"),f.cancel.rect,False)),
                  lambda f:setattr(f.cancel,"enabled",False),lambda f:setattr(f.cancel.element_info,"process_id",99),
                  lambda f:setattr(f.cancel.element_info,"parent",Info((9,9),pid=17)),
                  lambda f:setattr(f.cancel.element_info,"runtime_id",f.ok.element_info.runtime_id),
                  lambda f:setattr(f.cancel,"rect",f.ok.rect),lambda f:setattr(f,"hit_wrong",True),
                  lambda f:setattr(f,"foreign",True)]
        for change in variants:
            f=Fixture();change(f)
            with self.assertRaisesRegex(RuntimeError,"uia-cardinality|uia-owner|uia-ancestry|uia-runtime-id|uia-rect|uia-hit"):
                f.proof()
            self.assertEqual(f.sent,[])

    def test_stale_runtime_or_geometry_after_selection_refuses_without_send(self):
        for change in (lambda f:setattr(f.cancel.element_info,"runtime_id",(1,21)),
                       lambda f:setattr(f.cancel,"rect",(210,100,260,125))):
            f=Fixture();p=f.proof();change(f)
            with self.assertRaisesRegex(RuntimeError,"semantic-stale"):
                PROBE.checked_semantic_cancel(p,10,2,p.cancel,f.proof,f.guard,f.dispatch)
            self.assertEqual(f.sent,[])
        f=Fixture();p=f.proof();f.owner=False
        with self.assertRaisesRegex(RuntimeError,"dialog-owner"):
            PROBE.checked_semantic_cancel(p,10,2,p.cancel,f.proof,f.guard,f.dispatch)
        self.assertEqual(f.sent,[])



class ProductDialogFixture(Fixture):
    """Mock actual windows_probe entrypoint with virtual UIA buttons and
    a synthetic Static full-label route. Never real native windows or PNG."""
    def __init__(self):
        super().__init__()
        self.main=1;self.expected="History file (escaped): mock entire synthetic path"
        self.label=22;self.exe=Path("/isolated/debug/omp-desktop.exe").resolve()
        self.closed=False;self.bad_label=False;self.stale_final=False
        self.window_reads=0;self.events=[];self.records=[]
        self.label_bounds=(20,40,370,90)
        self.con=SimpleNamespace(GA_ROOT=2,GA_ROOTOWNER=3,GWL_STYLE=-16,WM_GETTEXT=13,WM_GETFONT=49)
        self.gui=SimpleNamespace(GetForegroundWindow=lambda:10 if not self.closed else 1,
            GetWindowText=lambda h:"Delete session" if h==10 else "OMP Desktop",
            IsWindowVisible=lambda h:not self.closed or h==1,IsWindow=lambda h:not self.closed or h==1,
            GetClassName=lambda h:"#32770" if h==10 else "Static" if h==22 else "Main",
            GetAncestor=lambda h,flag:1 if flag==self.con.GA_ROOTOWNER else 10,
            GetWindowRect=lambda h:self.bounds if h==10 else self.label_bounds,
            GetWindowLong=lambda h,flag:0,GetClientRect=lambda h:(0,0,350,50),
            EnumChildWindows=lambda h,fn,x:fn(22,x),
            SendMessage=lambda *a:7,GetDC=lambda h:1,ReleaseDC=lambda h,dc:None,
            WindowFromPoint=lambda p:10)
        C=PROBE.ctypes
        def native_message(h,msg,wparam,lparam,flags,ms,result):
            if msg==13:
                text="wrong synthetic label" if self.bad_label else self.expected
                ptr=C.cast(lparam,C.POINTER(C.c_wchar))
                for i,ch in enumerate(text+"\0"):ptr[i]=ch
                C.cast(result,C.POINTER(C.c_size_t))[0]=len(text)
                return 1
            if (h,msg,wparam,lparam)!=(10,1126,2,0):raise AssertionError("Unexpected action")
            self.events.append("cancel")
            self.sent.append((h,msg,wparam,lparam));self.closed=True
            return 1
        def draw(dc,text,count,rect,flags):
            from ctypes import wintypes
            C.cast(rect,C.POINTER(wintypes.RECT))[0].bottom=20
            self.events.append("fit")
            return 20
        self.u=SimpleNamespace(SendMessageTimeoutW=WinCall(native_message),DrawTextW=WinCall(draw))
        self.g=SimpleNamespace(SelectObject=WinCall(lambda dc,font:9))

    def windows(self,**kw):
        return [SimpleNamespace(process_id=lambda:17,handle=1)]

    def window(self,handle):
        assert handle==10
        self.window_reads+=1
        if self.stale_final and self.window_reads==4:
            self.cancel.element_info.runtime_id=(1,99)
        return SimpleNamespace(wrapper_object=lambda:SimpleNamespace(element_info=self.root,
            descendants=lambda **kw:self.buttons if kw.get("control_type")=="Button" else []))

    def run_probe(self):
        def capture(h,bounds):
            self.events.append("capture");return "owned mock image"
        def png(image,bounds,label):
            self.events.append("png-fit");return b"mock PNG",[390,280]
        modules={"psutil":SimpleNamespace(Process=lambda pid:SimpleNamespace(exe=lambda:str(self.exe))),
            "win32gui":self.gui,"win32api":SimpleNamespace(GetSystemMetrics=lambda i:(1024,768)[i]),
            "win32con":self.con,"win32process":self.process,"pywinauto":SimpleNamespace(Desktop=lambda **kw:self)}
        trace=PROBE.Trace(self.records.append)
        self.trace=trace
        with patch.dict(PROBE.sys.modules,modules),patch.object(PROBE,"windows_message_user32",lambda:self.u),              patch.object(PROBE.ctypes,"WinDLL",lambda *a,**kw:self.g,create=True),              patch.object(PROBE,"windows_owned_image",capture),patch.object(PROBE,"png_bytes",png):
            return PROBE.windows_probe(17,self.exe,self.expected,1,trace)

class ProductSemanticIntegrationTests(unittest.TestCase):
    def test_exact_product_route_capture_before_single_semantic_cancel(self):
        f=ProductDialogFixture()
        png,receipt=f.run_probe()
        self.assertEqual(png,b"mock PNG")
        self.assertEqual(receipt["cancelMethod"],"win32-tdm-click-button")
        self.assertEqual(receipt["cancelDispatchCount"],1)
        self.assertEqual(receipt["cancel"],"IDCANCEL")
        self.assertEqual(f.events,["fit","capture","png-fit","cancel"])
        self.assertEqual(f.sent,[(10,1126,2,0)])
        self.assertTrue(f.trace.flags["cancelClosed"])
        records=[r["identity"] for r in f.records if r["kind"]=="cancel-identity"]
        self.assertEqual([x["phase"] for x in records],["discover","revalidate","invoke"])
        self.assertEqual([x["sameIdentity"] for x in records],[None,True,True])
        self.assertTrue(all(x["substage"]=="complete" and all(x["flags"].values()) for x in records))

    def test_changed_virtual_runtime_at_final_reproof_no_cancel_send(self):
        f=ProductDialogFixture();f.stale_final=True
        with self.assertRaisesRegex(RuntimeError,"semantic-stale"):
            f.run_probe()
        self.assertEqual(f.sent,[])
        self.assertEqual(f.events,["fit","capture","png-fit"])
        self.assertTrue(f.trace.flags["cancelValidated"])
        self.assertFalse(f.trace.flags["cancelAttempted"])
        records=[r["identity"] for r in f.records if r["kind"]=="cancel-identity"]
        self.assertEqual([x["sameIdentity"] for x in records],[None,True,False])

    def test_failed_exact_label_refuses_before_owned_capture_or_cancel(self):
        f=ProductDialogFixture();f.bad_label=True
        with self.assertRaisesRegex(RuntimeError,"native-label-unavailable"):
            f.run_probe()
        self.assertEqual(f.sent,[]);self.assertEqual(f.events,[])
        self.assertFalse(f.trace.flags["cancelAttempted"])
        self.assertFalse(f.trace.flags["captureVerified"])


if __name__ == "__main__":
    unittest.main()
