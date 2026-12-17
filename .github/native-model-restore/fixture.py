#!/usr/bin/env python3
"""Build a synthetic v3 resume session in an already-empty, owned scratch directory."""
import hashlib
import json
import pathlib
import re
import shutil
import sys
import tempfile

MIB = 1024 * 1024
REGION = 2 * MIB
CREATED = "2026-12-15T19:00:00.000Z"
TITLE = "OMP restore fixture 6 MiB"
SESSION_ID = "019b2467-5e00-7000-8000-000000005401"
OLD = "fixture-sol/gpt-6.2-sol"
NEW = "fixture-astra/gpt-6.3-astra"
OLD_NAME, NEW_NAME = "Fixture Sol", "Fixture Astra"
PADDING_BYTES = 32768
ROWS_PER_SIDE = 96
CLI_ASSETS = {
    "linux": ("omp-linux-x64", "105989583211dddb13a9c56c0e671f380e33f15ab7f7e4a04250e7eaa441a216"),
    "win32": ("omp-windows-x64.exe", "43ab1df0c9280f422036f88ac43d76f5c7e6117727ecc543a2d26c5496907e61"),
}
CLI_VERSION = "19.7.0"

def require(ok, code):
    if not ok:
        raise ValueError(code)

def jline(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode() + b"\n"

def exact_json(path, obj):
    with path.open("xb") as file:
        file.write(jline(obj))

def sha256(data):
    return hashlib.sha256(data).hexdigest()

def shamodel(selector, name, default, port):
    provider, model = selector.split("/")
    return provider, {
        "type": "vllm", "api": "openai-completions",
        "baseUrl": f"http://127.0.0.1:{port}/v1", "apiKey": "synthetic-only-not-a-credential",
        "models": [{
            "id": model, "name": name, "reasoning": True, "input": ["text"],
            "contextWindow": 262144, "maxTokens": 4096,
            "cost": dict(input=0, output=0, cacheRead=0, cacheWrite=0),
            "thinking": {"mode": "effort", "efforts": ["low","medium","high","max"], "defaultLevel": default},
        }],
    }

def generate(root, port, branch=False, witness=True):
    root = root.resolve(strict=True)
    require(root.is_dir() and not any(root.iterdir()), "fresh-fixture-root-required")
    require(1024 <= port <= 65535, "bounded-loopback-port")
    workspace = root / "Project"
    sources = root / "Sessions"
    agent = root / "agent"
    for folder in (workspace, sources, agent, root / "home", root / "tmp", root / "webview2", root/"xdg-control"):
        folder.mkdir()
    ext = agent / "extensions"
    ext.mkdir()
    if witness:
        shutil.copyfile(pathlib.Path(__file__).with_name("startup-witness.mjs"), ext / "observe-startup.js")
    exact_json(agent/"models.yml", {"providers": dict([
        shamodel(OLD, OLD_NAME, "max", port), shamodel(NEW, NEW_NAME, "medium", port)
    ])})
    exact_json(agent/"config.yml", {
        "enabledModels": [OLD, NEW], "modelRoles": {"default": OLD}, "defaultThinkingLevel": "max",
        "models": {"offline": True},
        "startup": {"checkUpdate": False, "quiet": True},
        "update": {"auto": False}, "marketplace": {"autoUpdate": "off"},
        "compaction": {"enabled": False}, "autoResume": False,
    })
    log = sources / f"2026-12-15T19-00-00-000Z_{SESSION_ID}.jsonl"
    record_id = 0
    leaf = None
    offsets = []
    with log.open("xb") as file:
        slot = {"type":"title","v":1,"title":TITLE,"source":"user","updatedAt":CREATED,"pad":""}
        slot["pad"] = " "*(256-len(jline(slot)))
        require(len(jline(slot)) == 256, "bad-title-slot")
        file.write(jline(slot))
        file.write(jline({"type":"session","version":3,"id":SESSION_ID,"timestamp":CREATED,"cwd":str(workspace),"title":TITLE,"titleSource":"user"}))
        def add(kind, **fields):
            nonlocal leaf, record_id
            record_id += 1
            id_ = f"{record_id:08x}"
            start = file.tell()
            file.write(jline(dict(type=kind,id=id_,parentId=leaf,timestamp=CREATED,**fields)))
            leaf = id_
            return (start, file.tell())
        def filler():
            for _ in range(ROWS_PER_SIDE):
                add("custom", customType="proof.restore.synthetic-padding", data={"text":"x"*PADDING_BYTES})
        def say(text):
            add("message",message={"role":"user","content":[{"type":"text","text":text}],"timestamp":1797361200000})
        add("model_change",model=OLD,role="default")
        add("thinking_level_change",thinkingLevel="max",configured="max")
        say("Synthetic saved introduction, not a submitted prompt.")
        if branch: branch_base = leaf
        filler()
        offsets.append(add("model_change",model=NEW,role="default"))
        offsets.append(add("thinking_level_change",thinkingLevel="high",configured="high"))
        filler()
        say("Synthetic active leaf, not a new prompt.")
        if branch:
            live_leaf = leaf
            leaf = branch_base
            add("model_change",model=OLD,role="default")
            add("thinking_level_change",thinkingLevel="max",configured="max")
            leaf = live_leaf
            add("custom",customType="proof.restore.actual-branch-leaf")
    saved = log.read_bytes()
    proof = dict(sessionId=SESSION_ID,title=TITLE,created=CREATED,historyLen=len(saved),sha256=sha256(saved),
                 middleOffsets=offsets,originalLeaf=leaf,branch=branch,path=str(log),
                 workspace=str(workspace),sessionRoot=str(sources),agent=str(agent))
    validate_generated(saved, proof)
    exact_json(root/"fixture.private.json",proof)
    return proof

def validate_generated(saved, proof):
    n = len(saved)
    require(4*MIB < n < 10*MIB, "fixture-not-long")
    require(sha256(saved) == proof["sha256"], "fixture-hash")
    require(all(end <= n-REGION and start >= REGION for start,end in proof["middleOffsets"]), "selector-in-sampled-region")
    for marker in (jline(NEW).strip(), b'"thinkingLevel":"high"'):
        require(marker in saved[REGION:-REGION] and marker not in saved[:REGION] and marker not in saved[-REGION:], "sampled-selector-leak")
    require(b'"model":"' + OLD.encode() + b'"' in saved[:REGION] and b'"thinkingLevel":"max"' in saved[:REGION],"missing-baseline")
    rows = list(map(json.loads, saved.splitlines()))
    require(len(saved.splitlines(keepends=True)[0]) == 256 and rows[0]["v"] == 1, "invalid-v3-title-slot")
    require(rows[1]["version"] == 3 and rows[1]["id"] == proof["sessionId"],"missing-header")
    known = set()
    for row in rows[2:]:
        require(re.fullmatch(r"[0-9a-f]{8}",row["id"]) and row["id"] not in known, "invalid-id")
        require(row["parentId"] in known or (row["parentId"] is None and not known), "invalid-parent")
        known.add(row["id"])
    by_id = {row["id"]:row for row in rows[2:]}
    leaf = proof["originalLeaf"]
    selectors = {}
    while leaf is not None:
        row = by_id[leaf]
        if row["type"] == "model_change":
            selectors.setdefault("model",row["model"])
        if row["type"] == "thinking_level_change":
            selectors.setdefault("effort",row["thinkingLevel"])
        leaf = row["parentId"]
    require(selectors == {"model":NEW,"effort":"high"}, "unexpected-active-leaf")

def read_suffix(proof):
    log = pathlib.Path(proof["path"])
    with log.open("rb") as f:
        prefix = f.read(proof["historyLen"])
        suffix = f.read(65537)
    require(len(suffix) <= 65536,"large-startup-append")
    require(sha256(prefix) == proof["sha256"],"fixture-prefix-rewritten")
    if not suffix or not suffix.endswith(b"\n"):
        return None
    rows = list(map(json.loads,suffix.splitlines()))
    require(not any(r.get("type") == "message" for r in rows),"unexpected-startup-message")
    require(not any(r.get("type") in ("model_change","thinking_level_change") for r in rows),"unexpected-live-selector")
    acts = [r for r in rows if r.get("type")=="custom" and r.get("customType")=="session_activation"]
    if not acts:
        return None
    require(len(acts)==1,"activation-count")
    activation=acts[0]
    require(isinstance(activation.get("timestamp"),str) and isinstance(activation.get("id"),str) and
            activation.get("parentId")==proof["originalLeaf"], "activation-not-on-original-leaf")
    return dict(activation=True, activationId=activation["id"], otherAppends=len(rows)-1, liveSelectorRecords=0)

def smoke():
    for branched in (False,True):
        with tempfile.TemporaryDirectory() as d:
            proof=generate(pathlib.Path(d),38137,branch=branched)
            require(read_suffix(proof) is None,"empty-suffix-admitted")
            path=pathlib.Path(proof["path"])
            with path.open("ab") as f:
                f.write(jline({"type":"custom","customType":"session_activation","id":"a1b2c3d4","parentId":proof["originalLeaf"],"timestamp":CREATED}))
            require(read_suffix(proof)["activationId"]=="a1b2c3d4","valid-activation-not-admitted")
            with path.open("ab") as f:
                f.write(jline({"type":"thinking_level_change","id":"a1b2c3d5","parentId":"a1b2c3d4","thinkingLevel":"high","timestamp":CREATED}))
            try:
                read_suffix(proof)
            except ValueError as exc:
                require(str(exc) == "unexpected-live-selector","invalid-negative-control")
            else:
                raise ValueError("append-selector-false-green")
            print(json.dumps({"result":"FIXTURE_STATIC_PASS","branch":branched,"bytes":proof["historyLen"],
                              "middleOffsets":proof["middleOffsets"],"native":False}))

if __name__=="__main__":
    require(sys.argv[1:] == ["--self-test"],"run-native-through-host-only")
    smoke()
