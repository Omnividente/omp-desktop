"""Pure tests for the actual prepress gate and bounded pair; no X connection."""
import copy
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
         "height": 850, "xdotoolWindow": frame, "rootX": 1274, "rootY": 572, "screen": 0}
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
            "focus": window, "buttonMap": {"count": 10, "first": 1},
            "xtest": {"major": 2, "minor": 2}}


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
    n.tree = lambda w, _child: {k: rows[w][k] for k in ("parent", "treeRoot", "childListed")}
    n.geometry = lambda _: p["geometry"]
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


class Pair(unittest.TestCase):
    def test_real_gate_orders_pair_and_cleanup(self):
        for bad in (None, "focus", "up"):
            with self.subTest(bad=bad):
                p = fixture()
                if bad == "focus":
                    p["focus"] = 900
                n, trace = fake(p, fail_up=bad == "up")
                r = {"events": {"down": 0, "up": 0, "synced": False}}
                try:
                    if bad:
                        with self.assertRaises(probe.Refused):
                            n.press(p["expected"], r)
                    else:
                        n.press(p["expected"], r)
                finally:
                    n.close()
                events = [i for i in trace if isinstance(i, tuple)]
                self.assertEqual(events, [] if bad == "focus" else
                                 [("xtest", 1, 1, 0), ("xtest", 1, 0, 0)])
                if events:
                    self.assertLess(trace.index("grab"), trace.index(events[0]))
                    self.assertEqual(trace.index(events[0]) + 1, trace.index(events[1]))
                    self.assertLess(trace.index(events[1]), trace.index("ungrab"))
                self.assertEqual(trace[-4:], ["ungrab", "xsync", "flush", "close"])


if __name__ == "__main__":
    unittest.main()
