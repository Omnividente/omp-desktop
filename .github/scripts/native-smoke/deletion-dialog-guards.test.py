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

if __name__ == "__main__":
    unittest.main()
