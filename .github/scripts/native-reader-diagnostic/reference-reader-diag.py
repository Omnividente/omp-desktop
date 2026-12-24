"""One disposable Gtk/WebKit engine diagnosis; not a native Desktop acceptance."""
import hashlib
import http.server
import json
import os
import pathlib
import re
import stat
import subprocess
import sys
import threading
import time
from urllib.parse import urlsplit

H = "fe7708d29a37ec41443ce9d749ed457c34164563"
TREE = "59b948bfe3b17841e721b2219110d37c43ce7df0"
BRANCH = "dot/proof-reference-pin-reader-diagnostic"
ENGINE = "2.52.6-0ubuntu0.24.04.2"
TITLE = "OMP Reader Diagnostic"
EXPECTED = ["Synthetic first reference Alpha", "Synthetic second reference Beta",
            "Synthetic legacy bookmark Gamma", "Synthetic unrelated reference Delta"]
MEMBERS = ["documentFocused", "homeReady", "zeroTerminals", "activeProjectExact",
           "projectPathsExact", "modalOpen", "modalValid", "titleExact", "pathExact",
           "rowsNonempty", "rowsExactInnerText", "row0", "row1", "starCountExact"]
STAGES = {"admission", "bundle", "gtk", "window", "ready", "seed", "click", "sample",
          "controls", "cleanup", "complete", "receipt"}
HASHES = {"index.html": "d35e452ea780c7cb1fd93f4046ab4262f65791a7c7a049ca1f43b57df3f07c33",
          "assets/index-Cmzdt4AE.js": "5e682a3bdce0609c4cb9e9879cc2abbcd39032f56866d7281126c0237ec64a56",
          "assets/index-B5rrlsOG.css": "da1171111ea09e087e3d0f303b61afe73fe46fe4a8fd47d8241856792a0bdec5",
          "assets/react-C3O7rfQF.js": "73d454ae1fd6702356230c1bc29f8187cf861e07232db8056d6eb3eb04fa920d",
          "assets/rolldown-runtime-Dl_DZoUm.js": "7a1c0346b11423c38dcbc809c9d58e8fe4ec9729b5485a68ba43b83bcbff0a89",
          "assets/xterm-Bm9LAKtH.js": "e23bb81c5ed31360806dd4ca76c8768bb4445d760fabfb2a61e1e54ab03a1e13",
          "assets/xterm-BrP-ENHg.css": "0e5386f16cb4be78a2fe911e014a810da76ea2db47d8c8b2a966516b2fd5270b"}

def ck(b):
    if not b:
        raise ValueError("diagnostic invariant")

def ident():
    e = os.environ
    ck(e.get("GITHUB_ACTIONS") == "true" and e.get("RUNNER_ENVIRONMENT") == "github-hosted"
       and e.get("RUNNER_OS") == "Linux" and e.get("RUNNER_ARCH") == "X64"
       and e.get("GITHUB_REPOSITORY") == "Omnividente/omp-desktop"
       and e.get("GITHUB_EVENT_NAME") == "push" and e.get("GITHUB_RUN_ATTEMPT") == "1"
       and e.get("GITHUB_REF") == "refs/heads/" + BRANCH and e.get("SOURCE_SHA") == H
       and re.fullmatch(r"[a-f0-9]{40}", e.get("GITHUB_SHA", ""))
       and re.fullmatch(r"[0-9]{1,20}", e.get("GITHUB_RUN_ID", "")))
    return {"schema": 1, "requested": "ReferencePinsReaderDiagnosis",
            "source": H, "sourceTree": TREE, "witness": e["GITHUB_SHA"], "branch": BRANCH,
            "run": e["GITHUB_RUN_ID"], "attempt": "1", "platform": "Linux",
            "engine": "WebKitGTK", "expectedEngineVersion": ENGINE, "mockedRust": True,
            "nativeDesktop": False}

def data_bytes(p, limit):
    st = os.lstat(p)
    ck(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and 0 <= st.st_size <= limit)
    fd = os.open(p, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as f:
        opened = os.fstat(f.fileno())
        ck((opened.st_dev, opened.st_ino, opened.st_size, opened.st_nlink) ==
           (st.st_dev, st.st_ino, st.st_size, st.st_nlink))
        b = f.read(limit + 1)
    ck(len(b) == st.st_size)
    return b

def emit(p, value):
    b = json.dumps(value, ensure_ascii=True, indent=2).encode("utf-8")
    ck(len(b) <= 32768 and p.parent.resolve() == p.parent)
    fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "wb") as file:
        file.write(b)

def keys(v, exact):
    ck(isinstance(v, dict) and set(v) == set(exact))

def boolean(v):
    ck(type(v) is bool)

def integer(v, lo=0, hi=100000):
    ck(type(v) is int and lo <= v <= hi)

def safe_text(v):
    ck(v is None or (type(v) is str and len(v) <= 128 and re.fullmatch(r"[\x20-\x7e\n\t]*", v)))

def classify(s, controls):
    keys(s, ["members", "composite", "rows", "starCount", "titleTextContentExact",
             "pathTextContentExact", "pathTitleExact", "viewport", "scroll", "trace"])
    mm = s["members"]
    keys(mm, MEMBERS)
    for v in mm.values():
        boolean(v)
    for k in ["composite", "titleTextContentExact", "pathTextContentExact", "pathTitleExact"]:
        boolean(s[k])
    ck(s["composite"] == all(mm.values()))
    integer(s["starCount"], hi=100)
    ck(mm["starCountExact"] == (s["starCount"] == 4))
    vv = s["viewport"]
    keys(vv, ["width", "height"])
    integer(vv["width"], 1, 2000)
    integer(vv["height"], 1, 2000)
    if s["scroll"] is not None:
        keys(s["scroll"], ["height", "top", "total"])
        for x in s["scroll"].values():
            integer(x, -100, 100000)

    rows = s["rows"]
    ck(type(rows) is list and len(rows) <= 8)
    for r in rows:
        keys(r, ["index", "expectedSourceId", "hasVirtualIndex", "role", "category", "innerText", "textContent",
                 "paragraphInnerText", "singleParagraph", "exactInnerText", "exactTextContent",
                 "ownedStarCount", "ownedUnpressedStar", "glyph"])
        integer(r["index"], 0, 100)
        ck(r["expectedSourceId"] == (["pin-a","pin-b","pin-c","pin-d"][r["index"]] if r["index"] < 4 else None))
        boolean(r["hasVirtualIndex"])
        ck(r["role"] in (None, "user", "assistant", "system", "tool", "toolResult"))
        ck(r["category"] in (None, "dialogue", "service", "compaction"))
        for k in ["innerText", "textContent", "paragraphInnerText"]:
            safe_text(r[k])
        for k in ["singleParagraph", "exactInnerText", "exactTextContent", "ownedUnpressedStar", "glyph"]:
            boolean(r[k])
        integer(r["ownedStarCount"], hi=10)
        ex = EXPECTED[r["index"]] if r["index"] < len(EXPECTED) else None
        ck(r["exactInnerText"] == (ex is not None and r["innerText"] == ex))
        ck(r["exactTextContent"] == (ex is not None and r["textContent"] == ex))
        ck(not r["ownedUnpressedStar"] or r["ownedStarCount"] == 1)
    ck(mm["rowsNonempty"] == bool(rows))
    ck(mm["rowsExactInnerText"] == all(r["exactInnerText"] for r in rows))
    ck(mm["row0"] == any(r["index"] == 0 for r in rows))
    ck(mm["row1"] == any(r["index"] == 1 for r in rows))

    tr = s["trace"]
    keys(tr, ["readCalls", "bootCalls", "configCalls", "bad", "clicks", "trust",
              "seeded", "legacyUnchanged", "pinsAbsent"])
    for k in ["readCalls", "bootCalls", "configCalls", "bad", "clicks"]:
        integer(tr[k], hi=100)
    for k in ["trust", "seeded", "legacyUnchanged", "pinsAbsent"]:
        boolean(tr[k])
    ck(tr == {"readCalls": 1, "bootCalls": 1, "configCalls": 1, "bad": 0, "clicks": 1,
              "trust": True, "seeded": True, "legacyUnchanged": True, "pinsAbsent": True})

    ck(type(controls) is list and len(controls) == 4)
    for i, c in enumerate(controls):
        keys(c, ["case", "innerText", "textContent", "exactTextContent", "glyph"])
        ck(c["case"] == ["plain-p", "wrong-text", "internal-lf", "hidden-text"][i])
        safe_text(c["innerText"])
        safe_text(c["textContent"])
        boolean(c["exactTextContent"])
        boolean(c["glyph"])
        ck(c["exactTextContent"] == (c["textContent"] == "Diagnostic paragraph"))
    controls_exact = [c["textContent"] for c in controls] == [
        "Diagnostic paragraph", "Different paragraph", "Diagnostic\nparagraph", "Diagnostic paragraph"]
    controls_valid = controls_exact and [c["glyph"] for c in controls] == [True, True, True, False]
    if not controls_valid:
        return "other-or-inconclusive"
    if s["composite"]:
        return "reader-composite-true"
    prefix_lf = all(mm[k] for k in MEMBERS if k != "rowsExactInnerText")
    if prefix_lf and not mm["rowsExactInnerText"] and sorted(r["index"] for r in rows) == [0,1,2,3]:
        signature = all(r["hasVirtualIndex"] and r["role"] == ("user" if r["index"]%2==0 else "assistant")
                        and r["category"]=="dialogue" and r["singleParagraph"] and r["exactTextContent"]
                        and r["innerText"] in (EXPECTED[r["index"]], EXPECTED[r["index"]] + "\n",
                                               EXPECTED[r["index"]] + "\n\n")
                        and r["ownedUnpressedStar"] for r in rows)
        plain = controls[0]["innerText"]
        if signature and plain in ("Diagnostic paragraph\n", "Diagnostic paragraph\n\n"):
            return "single-paragraph-terminal-lf-signature"
    return "other-or-inconclusive"

def fixture_assets(dist):
    assets = {}
    for p in dist.rglob("*"):
        ck(not p.is_symlink())
        if p.is_file():
            rel = p.relative_to(dist).as_posix()
            ck(re.fullmatch(r"[A-Za-z0-9_.\-/]+", rel))
            assets["/" + rel] = data_bytes(p, 8_000_000)
    ck(set(assets)=={"/"+name for name in HASHES})
    for name, h in HASHES.items():
        ck(hashlib.sha256(assets["/" + name]).hexdigest() == h)
    ck(sum(map(len, assets.values())) <= 64_000_000 and len(assets) <= 512)
    assets["/"] = assets["/index.html"]
    return assets

def observe(product, injector, raw):
    id0 = ident(); phase = "admission"
    result = {**id0, "status": "inconclusive", "lastStage": phase}
    window = webview = server = worker = None
    good_cleanup = True
    try:
        # The shell already dpkg-pins the package and isolated netns.
        phase = "bundle"; assets = fixture_assets(product / "dist")
        injection = data_bytes(injector, 65536).decode("utf-8")
        phase = "gtk"
        import gi
        gi.require_version("Gtk", "3.0")
        gi.require_version("WebKit2", "4.1")
        from gi.repository import Gtk, WebKit2, GLib
        ck((WebKit2.get_major_version(), WebKit2.get_minor_version(), WebKit2.get_micro_version()) == (2,52,6))

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass
            def do_GET(self):
                u = urlsplit(self.path)
                if u.scheme or u.netloc or u.query or u.fragment or u.path not in assets:
                    self.send_error(404)
                    return
                ext = pathlib.PurePosixPath(u.path).suffix
                mime = {".html":"text/html", ".js":"application/javascript", ".css":"text/css",
                        ".woff2":"font/woff2", ".svg":"image/svg+xml", ".png":"image/png",
                        ".ico":"image/x-icon"}.get(ext, "text/html" if u.path == "/" else "application/octet-stream")
                b = assets[u.path]
                self.send_response(200)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(len(b)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers(); self.wfile.write(b)

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        worker = threading.Thread(target=server.serve_forever, daemon=True); worker.start()
        origin = "http://127.0.0.1:" + str(server.server_address[1])
        context = WebKit2.WebContext.new_ephemeral()
        webview = WebKit2.WebView.new_with_context(context)
        manager = webview.get_user_content_manager()
        manager.add_script(WebKit2.UserScript.new(injection, WebKit2.UserContentInjectedFrames.TOP_FRAME,
                                                  WebKit2.UserScriptInjectionTime.START, None, None))
        def policy(_view, decision, kind):
            if kind in (WebKit2.PolicyDecisionType.NAVIGATION_ACTION, WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION):
                uri = decision.get_navigation_action().get_request().get_uri()
                if uri not in (origin + "/", origin + "/index.html"):
                    decision.ignore()
                    return True
            return False
        webview.connect("decide-policy", policy)
        window = Gtk.Window(title=TITLE)
        window.set_default_size(1200, 940); window.move(30, 30)
        window.add(webview); window.show_all(); window.present()
        webview.load_uri(origin + "/")
        loop = GLib.MainContext.default()
        def pump(end):
            while time.monotonic() < end:
                while loop.pending() and time.monotonic()<end: loop.iteration(False)
                time.sleep(.01)
        def x(*a):
            r = subprocess.run(["/usr/bin/xdotool", *map(str,a)], text=True,
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=5)
            ck(r.returncode == 0 and len(r.stdout) <= 128)
            return r.stdout.strip()
        def js(script):
            done = []
            def finished(view, answer, *args):
                try:
                    val = view.run_javascript_finish(answer).get_js_value().to_string()
                    ck(isinstance(val,str) and len(val)<=16384)
                    done.append(json.loads(val))
                except Exception:
                    done.append(None)
            webview.run_javascript("JSON.stringify(" + script + ")", None, finished, None)
            end=time.monotonic()+3
            while not done and time.monotonic()<end:
                pump(time.monotonic()+.02)
            ck(bool(done))
            return done[0]
        phase = "window"
        pump(time.monotonic()+.2)
        wid = x("search", "--sync", "--onlyvisible", "--pid", os.getpid(), "--name", "^"+TITLE+"$")
        ck(re.fullmatch(r"[0-9]{1,16}",wid) and x("getwindowpid",wid)==str(os.getpid()))
        x("windowactivate","--sync",wid); ck(x("getwindowfocus")==wid)
        webview.grab_focus()
        phase = "ready"
        end=time.monotonic()+15
        while time.monotonic()<end:
            if js("window.__readerDiag?.ready()===true") is True: break
            pump(time.monotonic()+.1)
        else: raise ValueError("ready")
        phase = "seed"; ck(js("window.__readerDiag.seed()") is True)
        phase = "click"; point=js("window.__readerDiag.point()")
        keys(point,["x","y"]); integer(point["x"],0,2000); integer(point["y"],0,2000)
        a=webview.get_allocation()
        ck(a.x==0 and a.y==0 and 0<=point["x"]<a.width and 0<=point["y"]<a.height
           and x("getwindowpid",wid)==str(os.getpid()) and x("getwindowfocus")==wid)
        x("mousemove","--window",wid,point["x"],point["y"]);x("click",1)
        phase = "sample"
        # Capture the actual composite result after stable rendered state, not
        # only a successful mock return. Preserve nonmatching rows/flags.
        end=time.monotonic()+20
        previous=None; sample=None; repeat=0
        while time.monotonic()<end:
            pump(time.monotonic()+.12)
            candidate=js("window.__readerDiag.snapshot()")
            ck(isinstance(candidate,dict))
            if not (candidate["trace"]["readCalls"]==1 and candidate["members"]["modalOpen"] and candidate["rows"]):
                previous=None; repeat=0
                continue
            repeat=repeat+1 if candidate==previous else 0
            previous=candidate
            if repeat>=3:
                sample=candidate
                break
        ck(sample is not None and repeat>=3)
        phase = "controls"; controls=js("window.__readerDiag.controls()")
        diagnosis=classify(sample,controls)
        result={**id0,"status":"observed","lastStage":"complete","engineVersion":ENGINE,"diagnosis":diagnosis,
                "sample":sample,"controls":controls}
    except Exception:
        result={**id0,"status":"inconclusive","lastStage":phase if phase in STAGES else "admission"}
    finally:
        try:
            if webview is not None: webview.stop_loading()
            if window is not None: window.destroy()
            if worker is not None and server is not None:
                server.shutdown();worker.join(timeout=3);ck(not worker.is_alive())
            if server is not None: server.server_close()
        except Exception:
            good_cleanup=False
    if not good_cleanup: result={**id0,"status":"inconclusive","lastStage":"cleanup"}
    emit(raw,result)
    return 0 if result["status"]=="observed" else 1

def admit(raw, staged):
    id0=ident()
    try:
        r=json.loads(data_bytes(raw,32768))
        ck(all(r.get(k)==v for k,v in id0.items()))
        if r.get("status")=="observed":
            keys(r,[*id0,"status","lastStage","engineVersion","diagnosis","sample","controls"])
            ck(r["engineVersion"]==ENGINE)
            ck(r["lastStage"]=="complete")
            ck(r["diagnosis"]==classify(r["sample"],r["controls"]))
        else:
            keys(r,[*id0,"status","lastStage"])
            ck(r["status"]=="inconclusive" and r["lastStage"] in STAGES)
    except Exception:
        r={**id0,"status":"inconclusive","lastStage":"receipt"}
    staged.mkdir(mode=0o700)
    ck(staged.resolve()==staged)
    emit(staged/"result.json",r)
    with open(os.environ["GITHUB_OUTPUT"],"a",encoding="utf-8") as f:
        f.write("safe=true\n")
    return 0 if r["status"]=="observed" else 1

if __name__=="__main__":
    try:
        kind=sys.argv[1]
        if kind=="run":
            sys.exit(observe(pathlib.Path(sys.argv[2]).resolve(),pathlib.Path(sys.argv[3]).resolve(),pathlib.Path(sys.argv[4])))
        if kind=="admit":
            sys.exit(admit(pathlib.Path(sys.argv[2]),pathlib.Path(sys.argv[3])))
        raise ValueError("mode")
    except Exception:
        print("bounded reader diagnostic failed")
        sys.exit(1)
