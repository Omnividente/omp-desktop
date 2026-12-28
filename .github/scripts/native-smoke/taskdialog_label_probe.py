"""Diagnostic only: inspect one owned synthetic Common Controls v6 TaskDialog.
Use the R1 native fixture and semantic Cancel worker; never product data.
No Name/Value or screenshot check is a proof of text fit.
"""
import ctypes
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys

HELPER_SHA = "9a5f3950135f6a4021eb404484c5e734acc0a97536b6bff6df142758fbe4f6bf"
TAIL = "END-OF-SYNTHETIC-LABEL-5837"
EXPECTED = (
    r'History file (escaped): "X:\\synthetic\\archive\\known-history-from-more-than-one-project-and-longer-path-for-ordinary-daily-use\\copy\u{200b}.jsonl"'
    "\n\nDelete session “Twin descriptive synthetic history witness”? Its JSONL file and related "
    "artifacts will be permanently removed.\n\nProject folder: X:\\synthetic\\workspace\n"
    "Created: 2026-12-01T08:30:00Z\n" + TAIL
)
MAX_TEXT = 1800
MAX_NODES = 32
ERROR_TYPES = frozenset(("NoPatternInterfaceError", "COMError", "error", "ArgumentError",
    "AttributeError", "TypeError", "ValueError", "OSError", "RuntimeError", "OverflowError"))


def check(ok, code):
    if not ok:
        raise RuntimeError(code)


def hosted():
    check(sys.platform == "win32" and os.environ.get("GITHUB_ACTIONS") == "true" and
          os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted" and os.environ.get("RUNNER_OS") == "Windows" and
          os.environ.get("RUNNER_ARCH") == "X64" and os.environ.get("GITHUB_REPOSITORY") == "Omnividente/omp-desktop" and
          os.environ.get("GITHUB_RUN_ATTEMPT") == "1", "hosted-only")


def summary(value):
    # Same normalization as Wd7. No trim, fuzzy search, prefix or OCR matching.
    check(isinstance(value, str) and len(value) <= MAX_TEXT, "text-bound")
    value = value.replace("\r\n", "\n")
    return {"exact": value == EXPECTED,
            "changedTailRejected": value != EXPECTED[:-1] + "X",
            "missingTailRejected": value != EXPECTED[:-len(TAIL)],
            "length": len(value)}


def stage(record, key, read):
    entry = {"stage": key, "errorType": None, "errorCode": None, "hresult": None, "booleanResult": None}
    record.append(entry)
    try:
        value = read()
        if type(value) is bool:
            entry["booleanResult"] = value
        return value
    except Exception as exc:
        name = type(exc).__name__
        entry["errorType"] = name if name in ERROR_TYPES else "OtherException"
        if isinstance(exc, RuntimeError) and str(exc) in (
                "text-bound","rect-type","rect-outside","visible-range-count","visible-range-rectangles",
                "pattern-value-type","child-bound","get-text-timeout","get-text-bound","uia-root-owner",
                "uia-text-bound","png-bound"):
            entry["errorCode"] = str(exc)
        # Numeric HRESULT only, including the original cause of pywinauto's
        # normalized NoPatternInterfaceError; never exception messages.
        for cause in (exc,exc.__cause__,exc.__context__):
            code = getattr(cause,"hresult",None)
            if type(code) is int and -(2**31)<=code<2**32:
                entry["hresult"] = code
                break
        # No raw message, traceback, handle, process ID or accessible text.
        return None


def geometry(rect, outer):
    check(len(rect) == 4 and all(type(x) is int for x in rect), "rect-type")
    x, y, z, w = rect
    a, b, c, d = outer
    check(a <= x < z <= c and b <= y < w <= d, "rect-outside")
    return list(rect)


def visible_range(pattern):
    ranges = pattern.GetVisibleRanges()
    count = int(ranges.Length)
    check(0 <= count <= 64, "visible-range-count")
    return ranges, count


def visible_rectangles(rng, bounds, label):
    raw = list(rng.GetBoundingRectangles())
    check(0 < len(raw) <= 1024 and len(raw) % 4 == 0, "visible-range-rectangles")
    ok = True
    for i in range(0, len(raw), 4):
        x, y, w, h = raw[i:i+4]
        ok = ok and w > 0 and h > 0 and bounds[0] <= x < x+w <= bounds[2] and bounds[1] <= y < y+h <= bounds[3]
        ok = ok and label[0] <= x < x+w <= label[2] and label[1] <= y < y+h <= label[3]
    return {"count": len(raw)//4, "allInsideDialogAndLabel": bool(ok)}


def available(n, prop):
    from pywinauto.uia_defines import IUIA
    value = n.element_info.element.GetCurrentPropertyValue(getattr(IUIA().UIA_dll, prop))
    check(type(value) is bool or type(value) is int and value in (-1,0,1), "pattern-value-type")
    return bool(value)


def match_count(rows, field):
    return sum(1 for row in rows if isinstance(row.get(field), dict) and row[field]["exact"])


def accepted(rows, field):
    if match_count(rows, field) != 1:
        return False
    row = next(r for r in rows if isinstance(r.get(field), dict) and r[field]["exact"])
    evidence = row[field]
    return bool(row.get("bounds") and evidence["changedTailRejected"] and evidence["missingTailRejected"])


def inspect(native, h, pid, bounds, guard, desktop, gui, con, process, u, proof, belongs):
    hosted()
    root = Path(os.environ["RUNNER_TEMP"]).resolve(strict=True) / "td-label-r2"
    check(root.is_dir() and not root.is_symlink(), "evidence-boundary")
    stages = []
    report = {"syntheticOnly": True, "expectedSha256": hashlib.sha256(EXPECTED.encode()).hexdigest(),
              "expectedLength": len(EXPECTED), "stages": stages, "nativeChildCount": None, "staticRows": [],
              "uiaTextCount": None, "uiaRows": [], "staticExact": False, "nameExact": False,
              "documentExact": False, "visibleRangeExact": False, "valueExact": False,
              "capture": None, "fitVerified": False, "visualReviewRequired": True, "diagnosticComplete": False}
    try:
        guard()
        def enum_children():
            rows = []
            gui.EnumChildWindows(h, lambda child, _: rows.append(child) or True, None)
            check(len(rows) <= MAX_NODES and len(set(rows)) == len(rows), "child-bound")
            return rows
        children = stage(stages, "static-enum", enum_children)
        if children is not None:
            report["nativeChildCount"] = len(children)
            for i, child in enumerate(children):
                prefix = "static."+str(i)+"."
                cls = stage(stages, prefix+"class", lambda: gui.GetClassName(child))
                if cls != "Static":
                    continue
                def owned():
                    return bool(gui.IsWindowVisible(child) and gui.IsChild(h,child) and
                        gui.GetAncestor(child,con.GA_ROOT)==h and process.GetWindowThreadProcessId(child)[1]==pid)
                if stage(stages, prefix+"ownership", owned) is not True:
                    continue
                guard()
                row = {"bounds": None, "wrapping": None, "text": None}
                report["staticRows"].append(row)
                row["bounds"] = stage(stages, prefix+"rect", lambda: geometry(gui.GetWindowRect(child), bounds))
                def gettext():
                    buf = ctypes.create_unicode_buffer(MAX_TEXT+1)
                    result = ctypes.c_size_t()
                    check(u.SendMessageTimeoutW(child,con.WM_GETTEXT,len(buf),ctypes.addressof(buf),2,1000,ctypes.byref(result)),
                          "get-text-timeout")
                    check(result.value < MAX_TEXT, "get-text-bound")
                    return summary(buf.value)
                row["text"] = stage(stages, prefix+"wm-gettext", gettext)
                row["wrapping"] = stage(stages, prefix+"style", lambda: native.wrapping_static(gui.GetWindowLong(child,con.GWL_STYLE)))
                guard()
        guard()
        dialog = stage(stages, "uia-root", lambda: desktop.window(handle=h).wrapper_object())
        def enum_text():
            info = dialog.element_info
            check(info.handle==h and info.process_id==pid and belongs(info,proof.root,pid),"uia-root-owner")
            rows = dialog.descendants(control_type="Text")
            check(len(rows) <= MAX_NODES,"uia-text-bound")
            return rows
        texts = stage(stages, "uia-text-enum", enum_text) if dialog is not None else None
        if texts is not None:
            report["uiaTextCount"] = len(texts)
            for i, n in enumerate(texts):
                prefix = "uia."+str(i)+"."
                def owned():
                    info = n.element_info
                    handle = info.handle
                    return bool(info.control_type=="Text" and info.process_id==pid and belongs(info,proof.root,pid)
                        and n.is_visible() and (not handle or (gui.IsWindow(handle) and
                        gui.GetAncestor(handle,con.GA_ROOT)==h and process.GetWindowThreadProcessId(handle)[1]==pid)))
                if stage(stages,prefix+"ownership",owned) is not True:
                    continue
                guard()
                row = {"bounds": None, "name": None, "valuePatternAvailable": None, "value": None,
                       "textPatternAvailable": None, "document": None, "visibleRangeCount": None,
                       "visibleText": None, "visibleRectangles": None}
                report["uiaRows"].append(row)
                def rect():
                    r = n.rectangle()
                    return geometry((r.left,r.top,r.right,r.bottom),bounds)
                row["bounds"] = stage(stages,prefix+"rect",rect)
                row["name"] = stage(stages,prefix+"name",lambda: summary(n.element_info.name or ""))
                row["textPatternAvailable"] = stage(stages,prefix+"text-available",
                    lambda: available(n,"UIA_IsTextPatternAvailablePropertyId"))
                row["valuePatternAvailable"] = stage(stages,prefix+"value-available",
                    lambda: available(n,"UIA_IsValuePatternAvailablePropertyId"))
                if row["valuePatternAvailable"] is True:
                    row["value"] = stage(stages,prefix+"value",lambda: summary(n.iface_value.CurrentValue))
                # Deliberately test the *same* accessor Wd7 called, even if false.
                pattern = stage(stages,prefix+"iface-text",lambda: n.iface_text)
                if pattern is not None:
                    document = stage(stages,prefix+"document-range",lambda: pattern.DocumentRange)
                    if document is not None:
                        row["document"] = stage(stages,prefix+"document-gettext",lambda: summary(document.GetText(-1)))
                    ranges_count = stage(stages,prefix+"visible-ranges",lambda: visible_range(pattern))
                    if ranges_count is not None:
                        ranges,count = ranges_count
                        row["visibleRangeCount"] = count
                        if count == 1:
                            visible = stage(stages,prefix+"visible-range-zero",lambda: ranges.GetElement(0))
                            if visible is not None:
                                row["visibleText"] = stage(stages,prefix+"visible-gettext",lambda: summary(visible.GetText(-1)))
                                if row["bounds"] is not None:
                                    row["visibleRectangles"] = stage(stages,prefix+"visible-rects",
                                        lambda: visible_rectangles(visible,bounds,row["bounds"]))
                guard()
        for key,rows,field in (("staticExact",report["staticRows"],"text"),("nameExact",report["uiaRows"],"name"),
                                ("documentExact",report["uiaRows"],"document"),("visibleRangeExact",report["uiaRows"],"visibleText"),
                                ("valueExact",report["uiaRows"],"value")):
            report[key] = accepted(rows,field)
        # Exact equality does NOT establish screen fit. A whole owned-dialog PNG
        # can diagnose layout even if no exact label or TextPattern was observed.
        guard()
        def capture():
            guard()
            image = native.windows_owned_image(h,bounds)
            guard()
            png, size = native.png_bytes(image,bounds,bounds)
            check(len(png) <= 2_000_000,"png-bound")
            guard()
            path = root/"synthetic-taskdialog.png"
            with path.open("xb") as f:
                f.write(png)
            return {"method":"win32-printwindow-owned-dib","bounds":list(bounds),"size":size,
                    "bytes":len(png),"sha256":hashlib.sha256(png).hexdigest()}
        report["capture"] = stage(stages,"owned-printwindow",capture)
        guard()
        report["diagnosticComplete"] = bool(children is not None and texts is not None and report["capture"] is not None)
    finally:
        # Only bounded, literal-enum metadata survives; no arbitrary UI dump.
        data = (json.dumps(report,indent=2)+"\n").encode()
        check(len(data) <= 128000,"report-bound")
        with (root/"synthetic-label.json").open("xb") as f:
            f.write(data)
    # Do not gate semantic Cancel on label support: this is an isolated fixture.
    # R1 separately revalidates the exact owner and sole IDCANCEL dispatch.
    guard()


def self_test():
    assert "\\u{200b}" in EXPECTED and "\u200b" not in EXPECTED and EXPECTED.endswith(TAIL)
    assert summary(EXPECTED)["exact"]
    assert summary(EXPECTED.replace("\n","\r\n"))["exact"]
    assert not summary(EXPECTED[:-1]+"X")["exact"]
    assert not summary(EXPECTED[:-len(TAIL)])["exact"]
    assert not summary(EXPECTED+" ")["exact"]
    assert not summary(EXPECTED.replace("\\u{200b}","\u200b"))["exact"]
    one = {"bounds":[1,1,100,100],"name":summary(EXPECTED)}
    assert accepted([one],"name") and not accepted([one,one],"name")
    assert not accepted([{"bounds":None,"name":summary(EXPECTED)}],"name")
    assert not accepted([{"bounds":[1,1,100,100],"name":summary(EXPECTED[:-1])}],"name")
    class NoPatternInterfaceError(Exception):
        pass
    def unavailable():
        raise NoPatternInterfaceError("secret not emitted")
    rows = []
    assert stage(rows,"uia.0.iface-text",unavailable) is None
    assert rows == [{"stage":"uia.0.iface-text","errorType":"NoPatternInterfaceError","errorCode":None,"hresult":None,"booleanResult":None}]
    print("synthetic equality/ambiguity/exception contract checks passed")


def child_environment():
    # Keep only OS paths and admission markers; no GitHub tokens, credentials,
    # product variables, user-controlled Python import overrides or proxy vars.
    keys = ("SystemRoot","WINDIR","COMSPEC","SYSTEMDRIVE","ProgramFiles","ProgramFiles(x86)",
            "ProgramW6432","PATHEXT","USERNAME","USERPROFILE","APPDATA","LOCALAPPDATA",
            "HOMEDRIVE","HOMEPATH","GITHUB_ACTIONS","RUNNER_ENVIRONMENT","RUNNER_OS",
            "RUNNER_ARCH","RUNNER_TEMP","GITHUB_REPOSITORY","GITHUB_RUN_ATTEMPT")
    env = {k:os.environ[k] for k in keys if k in os.environ}
    system = env["SystemRoot"]
    evidence = str(Path(env["RUNNER_TEMP"]).resolve(strict=True)/"td-label-r2")
    env.update(PATH=system+"\\System32;"+system,TEMP=evidence,TMP=evidence,
               PYTHONDONTWRITEBYTECODE="1",PYTHONUTF8="1")
    return env


def verify():
    hosted()
    root = Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)/"td-label-r2"
    data = (root/"synthetic-label.json").read_bytes()
    check(len(data)<=128000,"report-bound")
    report = json.loads(data)
    check(report["syntheticOnly"] is True and report["expectedSha256"]==hashlib.sha256(EXPECTED.encode()).hexdigest()
          and report["expectedLength"]==len(EXPECTED) and report["fitVerified"] is False
          and report["visualReviewRequired"] is True and report["diagnosticComplete"] is True,"diagnostic-incomplete")
    cap = report["capture"]
    png = (root/"synthetic-taskdialog.png").read_bytes()
    check(cap["method"]=="win32-printwindow-owned-dib" and 0<len(png)<=2_000_000 and len(png)==cap["bytes"]
          and hashlib.sha256(png).hexdigest()==cap["sha256"],"capture-integrity")
    from PIL import Image
    import io
    with Image.open(io.BytesIO(png)) as image:
        check(image.format=="PNG" and list(image.size)==cap["size"]
              and 120<=image.width<=2500 and 80<=image.height<=2000,"capture-format")
        image.verify()
    semantic = json.loads((root/"windows-semantic.json").read_bytes())
    check(semantic["ok"] is True and semantic["childReturnedIdCancel"] is True and
          semantic["childCleanup"] is True and semantic["worker"]["dispatchCount"]==1 and
          all(v is True for v in semantic["worker"]["flags"].values()),"cancel-proof")
    print("Synthetic diagnostic collected; independent visual review required; no product/fit pass.")


def child(path):
    hosted()
    path = Path(path).resolve(strict=True)
    check(hashlib.sha256(path.read_bytes()).hexdigest()==HELPER_SHA,"helper-sha")
    spec = importlib.util.spec_from_file_location("verified_wd6_child",path)
    native = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(native)
    # Inject only fixed synthetic literal into the proven native fixture in memory;
    # all TaskDialog flags, ABI, child lifecycle and return-code checks unchanged.
    native.SMOKE_TEXT = EXPECTED
    return native.task_dialog_child(lambda row: print(json.dumps(row),flush=True))


if __name__=="__main__":
    if sys.argv[1:]==["--self-test"]:
        self_test()
        sys.exit(0)
    if sys.argv[1:]==["--verify"]:
        verify()
        sys.exit(0)
    if len(sys.argv)==3 and sys.argv[1]=="--child":
        sys.exit(child(sys.argv[2]))
    sys.exit(1)
