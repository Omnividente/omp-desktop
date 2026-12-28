"""Pure tests for the actual prepress gate and bounded pair; no X connection."""
import copy
import ctypes as C
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("next_steps_x11_press", Path(__file__).with_name("next-steps-x11-press.py"))
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


def fixture():
    # W4 dimensions/cursor observation, HYPOTHETICAL tree for pure tests only.
    root, frame, window, leaf = 1293, 2097525, 4194307, 4194309
    e = {"window": window, "pid": 12375, "x": 1243, "y": 522, "width": 1400,
         "height": 850, "xdotoolWindow": frame, "rootX": 1274, "rootY": 572, "screen": 0,
         "xdotoolFocus": window, "xdotoolRawFocus": window, "xdotoolOwner": 12375}
    def row(w, parent, child, x, y):
        return {"window": w, "root": root, "child": child, "sameScreen": True,
                "rootX": 1274, "rootY": 572, "x": x, "y": y, "mask": 0,
                "parent": parent, "treeRoot": root, "childListed": True}
    chain = [row(root, 0, frame, 1274, 572), row(frame, root, window, 1250, 545),
             row(window, frame, leaf, 1243, 522), row(leaf, window, 0, 1230, 511)]
    return {"expected": e, "root": root, "screen": 0, "screens": 1, "chain": chain,
            "client": {k: chain[2][k] for k in probe.POINTER_KEYS},
            "geometry": {"root": root, "width": 1400, "height": 850, "border": 0, "depth": 24},
            "origin": {"sameScreen": True, "x": 31, "y": 50, "child": frame},
            "point": {"sameScreen": True, "x": 1274, "y": 572, "child": frame},
            "reverse": {"sameScreen": True, "x": 1243, "y": 522, "child": leaf},
            "owner": {"value": 12375, "type": 6, "format": 32, "items": 1, "remaining": 0},
            "focus": window, "focusChild": None, "buttonMap": {"count": 10, "first": 1},
            "xtest": {"major": 2, "minor": 2}}


def focus_fixture(raw=4199999):
    # HYPOTHETICAL GTK focus-child readings, not an accepted native W5 result.
    p = fixture()
    e, root = p["expected"], p["root"]
    p["focus"] = e["xdotoolRawFocus"] = raw
    p["focusChild"] = {
        "tree": {"treeRoot": root, "parent": e["window"]},
        "clientTree": {"treeRoot": root, "parent": 2097525, "childListed": True},
        "property": {"value": raw, "type": 33, "format": 32, "items": 1, "remaining": 0},
        "geometry": {"root": root, "x": -1, "y": -1, "width": 1, "height": 1,
                     "border": 0, "depth": 0},
    }
    return p


def replace(p, path, value):
    obj = p
    for part in path[:-1]:
        obj = obj[part]
    obj[path[-1]] = value


class Gate(unittest.TestCase):
    def test_only_exact_path(self):
        p = fixture()
        probe.validate_prepress(p, p["expected"])
        # Client itself may be the leaf; a WM frame still must be in the actual path.
        p["chain"] = p["chain"][:3]
        p["chain"][-1]["child"] = p["client"]["child"] = p["reverse"]["child"] = 0
        probe.validate_prepress(p, p["expected"])

    def test_negative_mutations(self):
        cases = [
            (("chain", 0, "window"), 0), (("chain", 1, "treeRoot"), 9),
            (("chain", 1, "parent"), 7), (("chain", 1, "childListed"), False),
            (("chain", 1, "child"), 999), (("chain", 1, "rootX"), 1273),
            (("chain", 2, "root"), 999), (("chain", 3, "window"), 4194307),
            (("chain", 3, "child"), 1293), (("chain", 2, "sameScreen"), False),
            (("client", "rootY"), 571), (("client", "x"), 1242),
            (("client", "mask"), 1), (("chain", 3, "mask"), 256),
            (("geometry", "width"), 1399), (("geometry", "root"), 9),
            (("origin", "x"), 30), (("point", "child"), 7),
            (("reverse", "child"), 7),
            (("focus",), 2097525), (("owner", "value"), 12376),
            (("owner", "type"), 31), (("owner", "format"), 8),
            (("owner", "items"), 2), (("owner", "remaining"), 4),
            (("screen",), 1), (("screens",), 2), (("buttonMap", "first"), 2),
            (("xtest", "major"), 1), (("client", "mask"), False),
            (("client", "sameScreen"), 1), (("chain", 2, "window"), "4194307"),
            (("chain", 2, "childListed"), 1), (("geometry", "depth"), None),
        ]
        for path, value in cases:
            with self.subTest(path=path, value=value):
                p = fixture()
                e = copy.deepcopy(p["expected"])
                replace(p, path, value)
                with self.assertRaises(probe.Refused):
                    probe.validate_prepress(p, e)

    def test_gtk_focus_child_only_when_all_independent_evidence_matches(self):
        for raw in (4194308, 4199999):
            p = focus_fixture(raw)
            probe.validate_prepress(p, p["expected"])
        # The observed adjacent ID from W5 alone is still a refusal.
        p = focus_fixture(4194308)
        p["focusChild"] = None
        with self.assertRaises(probe.Refused):
            probe.validate_prepress(p, p["expected"])
        cases = [
            (("focus",), 0), (("focus",), 1), (("focus",), 1293),
            (("focus",), 2097525), (("focus",), 4194307), (("focus",), 900),
            (("expected", "xdotoolFocus"), 900), (("expected", "xdotoolOwner"), 12376),
            (("expected", "xdotoolRawFocus"), 900),
            (("focusChild", "tree", "treeRoot"), 999),
            (("focusChild", "tree", "parent"), 2097525),
            (("focusChild", "tree", "parent"), 4198000),  # deeper descendant
            (("focusChild", "clientTree", "treeRoot"), 999),
            (("focusChild", "clientTree", "parent"), 999),
            (("focusChild", "clientTree", "childListed"), False),
            (("focusChild", "property", "value"), 4194307),
            (("focusChild", "property", "type"), 6),
            (("focusChild", "property", "format"), 8),
            (("focusChild", "property", "items"), 2),
            (("focusChild", "property", "remaining"), 4),
            (("focusChild", "geometry", "root"), 999),
            (("focusChild", "geometry", "x"), 0),
            (("focusChild", "geometry", "y"), 0),
            (("focusChild", "geometry", "width"), 2),
            (("focusChild", "geometry", "height"), 2),
            (("focusChild", "geometry", "border"), 1),
            (("focusChild", "geometry", "depth"), 24),
            (("focusChild", "geometry", "depth"), False),
        ]
        for path, value in cases:
            with self.subTest(path=path,value=value):
                p = focus_fixture()
                replace(p, path, value)
                with self.assertRaises(probe.Refused):
                    probe.validate_prepress(p, p["expected"])
        for raw in (0, 1, 1293, 2097525, 4194309):
            with self.subTest(raw=raw):
                p = focus_fixture(raw)
                with self.assertRaises(probe.Refused):
                    probe.validate_prepress(p, p["expected"])

    def test_foreign_sibling_overlay_unknown_and_depth(self):
        for kind in ("sibling", "stops-before-client", "unknown-xdotool", "too-deep", "malformed"):
            with self.subTest(kind=kind):
                p = fixture()
                if kind == "sibling":
                    p["chain"] = p["chain"][:2]
                    p["chain"][1]["child"] = 900
                    row = copy.deepcopy(p["client"])
                    row.update({"window": 900, "parent": 2097525, "treeRoot": p["root"],
                                "childListed": True, "child": 0})
                    p["chain"].append(row)
                elif kind == "stops-before-client":
                    p["chain"] = p["chain"][:2]
                    p["chain"][-1]["child"] = 0
                elif kind == "unknown-xdotool":
                    p["expected"]["xdotoolWindow"] = 900
                elif kind == "too-deep":
                    p["chain"] *= 5
                else:
                    p["chain"][1]["unverified"] = True
                with self.assertRaises(probe.Refused):
                    probe.validate_prepress(p, p["expected"])


class StubX:
    def __init__(self, trace, p):
        self.trace, self.p = trace, p
    def XDefaultRootWindow(self, _): return self.p["root"]
    def XDefaultScreen(self, _): return 0
    def XScreenCount(self, _): return 1
    def XGrabServer(self, _): self.trace.append("grab")
    def XUngrabServer(self, _): self.trace.append("ungrab")
    def XSync(self, *_): self.trace.append("xsync")
    def XFlush(self, _): self.trace.append("flush")
    def XCloseDisplay(self, _): self.trace.append("close")


class StubT:
    def __init__(self, trace, fail_up):
        self.trace, self.fail_up = trace, fail_up
    def XTestFakeButtonEvent(self, _, button, down, delay):
        self.trace.append(("xtest", button, down, delay))
        return 0 if self.fail_up and not down else 1


def fake(p, fail_up=False):
    """Actual Native.press implementation driven with pure readback stubs."""
    n = object.__new__(probe.Native)
    trace = []
    n.x, n.t, n.d, n.errors = StubX(trace, p), StubT(trace, fail_up), 1, []
    rows = {r["window"]: r for r in p["chain"]}
    n.query = lambda w: {k: rows[w][k] for k in probe.POINTER_KEYS}
    def tree(w, child):
        fc = p["focusChild"]
        if fc is not None and w == p["focus"] and child == 0:
            return {**fc["tree"], "childListed": True}
        if fc is not None and w == p["expected"]["window"] and child == p["focus"]:
            return fc["clientTree"]
        return {k: rows[w][k] for k in ("parent", "treeRoot", "childListed")}
    n.tree = tree
    n.geometry = lambda _w, focus_offset=False: p["focusChild"]["geometry"] if focus_offset else p["geometry"]
    n.single_property = lambda _w, name, kind, _code, _diagnostic=None: p["focusChild"]["property"] if name == b"_NET_WM_USER_TIME_WINDOW" and kind == 33 else p["owner"]
    n.xtest = lambda: p["xtest"]
    n.owner = lambda _: p["owner"]
    n.focus = lambda: p["focus"]
    n.button_map = lambda: p["buttonMap"]
    n.sync = lambda: trace.append("sync")
    def translate(src, _dst, x, y):
        if src == p["root"]:
            return p["reverse"]
        return p["origin"] if (x, y) == (0, 0) else p["point"]
    n.translate = translate
    return n, trace


class PropertyABI(unittest.TestCase):
    def test_typed_single_window_property_and_free_on_malformed(self):
        for kind, width, count, remainder in ((33,32,1,0),(6,32,1,0),(33,8,1,0),
                                              (33,32,2,0),(33,32,1,4)):
            with self.subTest(kind=kind,width=width,count=count,remainder=remainder):
                trace = []
                backing = (C.c_ulong * 1)(4194308)
                class X:
                    def XInternAtom(self,d,name,only):
                        trace.append(("atom",name,only));return 99
                    def XGetWindowProperty(self,d,w,a,offset,length,delete,requested,typ,fmt,items,left,out):
                        trace.append(("property",w,a,offset,length,delete,requested))
                        C.cast(typ,C.POINTER(C.c_ulong))[0] = kind
                        C.cast(fmt,C.POINTER(C.c_int))[0] = width
                        C.cast(items,C.POINTER(C.c_ulong))[0] = count
                        C.cast(left,C.POINTER(C.c_ulong))[0] = remainder
                        C.cast(out,C.POINTER(C.POINTER(C.c_ubyte)))[0] = C.cast(backing,C.POINTER(C.c_ubyte))
                        return 0
                    def XFree(self,ptr): trace.append("free")
                n=object.__new__(probe.Native);n.x=X();n.errors=[];n.d=1
                detail={}
                if (kind,width,count,remainder)==(33,32,1,0):
                    result=n.single_property(4194307,b"_NET_WM_USER_TIME_WINDOW",33,"focus",detail)
                    self.assertEqual(result,{"value":4194308,"type":33,"format":32,"items":1,"remaining":0})
                    self.assertEqual(detail,{})
                else:
                    with self.assertRaises(probe.Refused):
                        n.single_property(4194307,b"_NET_WM_USER_TIME_WINDOW",33,"focus",detail)
                    self.assertEqual(detail["propertyShape"],{"status":0,"type":kind,"format":width,"items":count,"remaining":remainder})
                self.assertEqual(trace,[("atom",b"_NET_WM_USER_TIME_WINDOW",1),
                                        ("property",4194307,99,0,1,0,33),"free"])


class Pair(unittest.TestCase):
    def test_real_gate_orders_pair_and_cleanup(self):
        for bad in (None, "focus", "up", "child-good", "child-bad-property"):
            with self.subTest(bad=bad):
                p = focus_fixture() if bad in ("child-good", "child-bad-property") else fixture()
                if bad == "child-bad-property":
                    p["focusChild"]["property"]["value"] = 900
                if bad == "focus":
                    p["focus"] = 900
                n, trace = fake(p, fail_up=bad == "up")
                r = {"events": {"down": 0, "up": 0, "synced": False}}
                try:
                    if bad in ("focus", "up", "child-bad-property"):
                        with self.assertRaises(probe.Refused):
                            n.press(p["expected"], r)
                    else:
                        n.press(p["expected"], r)
                finally:
                    n.close()
                events = [i for i in trace if isinstance(i, tuple)]
                self.assertEqual(events, [] if bad in ("focus", "child-bad-property") else
                                 [("xtest", 1, 1, 0), ("xtest", 1, 0, 0)])
                if events:
                    self.assertLess(trace.index("grab"), trace.index(events[0]))
                    self.assertEqual(trace.index(events[0]) + 1, trace.index(events[1]))
                    self.assertLess(trace.index(events[1]), trace.index("ungrab"))
                self.assertEqual(trace[-4:], ["ungrab", "xsync", "flush", "close"])


class Drain(unittest.TestCase):
    def run_scenario(self, mode):
        p = focus_fixture()
        n, trace = fake(p)
        original = n.transition
        clock = [0.0]
        sample_count = [0]
        def now():
            return clock[0]
        def pause(seconds):
            self.assertEqual(trace.count("grab"), trace.count("ungrab"))
            trace.append("outside-pause")
            clock[0] += seconds
        original_settle = n.settle
        n.settle = lambda pre, report: original_settle(pre, report, now=now, pause=pause)

        def sample(pre):
            s = original(pre)
            # The actual transition function returns fresh objects; the stub's
            # owner dict refers to its fixture, so clone before mutation.
            s = copy.deepcopy(s)
            if trace.count("grab") > trace.count("ungrab"):
                trace.append("under-grab-read")
                s["client"]["mask"] = s["root"]["mask"] = 256
                if mode == "under-grab-other-mask":
                    s["client"]["mask"] = 4
                return s
            trace.append("outside-read")
            sample_count[0] += 1
            if mode == "never-released" or (mode == "drain" and sample_count[0] == 1):
                s["client"]["mask"] = s["root"]["mask"] = 256
            elif mode == "drain" and sample_count[0] == 2:
                s["client"]["mask"] = 256
            elif mode == "mixed-reverse" and sample_count[0] == 1:
                s["root"]["mask"] = 256
            elif mode == "outside-other-mask":
                s["root"]["mask"] = 512
            elif mode == "outside-drift":
                s["root"]["rootX"] += 1
            elif mode == "outside-owner":
                s["owner"]["value"] += 1
            elif mode == "outside-focus":
                s["focus"] = 900
            elif mode == "deadline":
                clock[0] += 0.501
            return s
        n.transition = sample
        original_geometry = n.geometry
        if mode == "final-drift":
            def geometry(w, focus_offset=False):
                g = copy.deepcopy(original_geometry(w, focus_offset=focus_offset))
                if trace.count("grab") == 2 and not focus_offset:
                    g["height"] -= 1
                return g
            n.geometry = geometry
        report = {"events": {"down": 0, "up": 0, "synced": False}}
        try:
            if mode not in ("drain", "mixed-reverse", "clear"):
                with self.assertRaises(probe.Refused):
                    n.press(p["expected"], report)
            else:
                n.press(p["expected"], report)
        finally:
            n.close()
        events = [i for i in trace if isinstance(i, tuple)]
        self.assertEqual(events, [("xtest", 1, 1, 0), ("xtest", 1, 0, 0)])
        self.assertLess(trace.index(events[1]), trace.index("ungrab"))
        for i, stage in enumerate(trace):
            if isinstance(stage,str) and stage.startswith("outside-"):
                self.assertEqual(trace[:i].count("grab"), trace[:i].count("ungrab"))
            if stage == "ungrab":
                self.assertEqual(trace[i:i+3], ["ungrab", "xsync", "flush"])
        self.assertEqual(trace[-1], "close")
        self.assertEqual(trace.count("grab"), trace.count("ungrab"))
        self.assertEqual(trace.count("grab"), 2 if mode in ("drain", "mixed-reverse", "clear", "final-drift") else 1)
        if mode in ("drain", "mixed-reverse", "clear"):
            self.assertEqual(report["final"], report["prepress"])
            self.assertTrue(report["settle"]["finalUngrabbed"])
            self.assertEqual(report["settle"]["samples"][-1]["client"]["mask"], 0)
            self.assertEqual(report["settle"]["samples"][-1]["root"]["mask"], 0)
        elif mode == "never-released":
            self.assertEqual(len(report["settle"]["samples"]), probe.SETTLE_SAMPLES)
            self.assertNotIn("final", report)
        elif mode == "under-grab-other-mask":
            self.assertNotIn("settle", report)
        elif mode == "final-drift":
            self.assertNotEqual(report["final"], report["prepress"])
        else:
            self.assertNotIn("final", report)

    def test_actual_press_with_read_only_drain_and_strict_final_identity(self):
        for mode in ("drain", "mixed-reverse", "clear", "never-released", "under-grab-other-mask",
                     "outside-other-mask", "outside-drift", "outside-owner", "outside-focus",
                     "deadline", "final-drift"):
            with self.subTest(mode=mode):
                self.run_scenario(mode)


if __name__ == "__main__":
    unittest.main()
