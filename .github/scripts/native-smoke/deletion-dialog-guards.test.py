"""Deterministic capture guards only; these tests do not claim native OS proof."""
import importlib.util
import os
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

if __name__=="__main__":
    unittest.main()
