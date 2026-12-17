"""Disposable Windows profile and real ConPTY receipt. Never import or execute a user profile."""
import hashlib
import json
import os
import re
import stat
import uuid
from pathlib import Path
from owned_input import require, wait

TREE = "ae1cb99170733fea4258e696a8d11794f3416452"
REF = "refs/heads/dot/proof-540-tauri-owned"
RECEIPT = "omp540-tauri-preparation.private.json"
APP_NAME = "omp-desktop.exe"
RECEIVER_NAME = "omp-receiver.exe"
NS = "com.ompdesk.desktop"


def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def plain(path, limit, exact=None):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and not getattr(info, "st_file_attributes", 0) & 0x400
            and info.st_nlink == 1 and path.resolve(strict=True) == path and 0 <= info.st_size <= limit,
            "unsafe-owned-file")
    if exact is not None:
        require(re.fullmatch("[a-f0-9]{64}", exact) and sha(path) == exact, "owned-file-digest")
    return info


def new_file(path, data):
    with path.open("xb") as f:
        f.write(data)
    plain(path, len(data))


def encode(v):
    return (json.dumps(v, separators=(",", ":"), ensure_ascii=False) + "\n").encode()


def read_owned(path, limit):
    plain(path, limit)
    with path.open("rb") as f:
        data = f.read(limit + 1)
    require(len(data) <= limit, "owned-file-grew")
    return data


def parsed(path, limit):
    return json.loads(read_owned(path, limit))


def exe_under(temp, path, name, digest):
    require(path.is_absolute() and path.is_relative_to(temp) and path.name == name and not path.is_symlink(),
            "binary-not-owned")
    require(path.resolve(strict=True) == path, "binary-escaped-owner")
    plain(path, 768 * 1024 * 1024, digest)
    return path


def dirs(root):
    return {k: root / v for k, v in (("A", "Alpha"), ("B", "B/Twin"), ("C", "C/Quartz"))}


def env_for(root, temp, proxy_port=9):
    names = ("SystemRoot", "WINDIR", "SystemDrive", "ComSpec", "PATHEXT", "ProgramFiles",
             "ProgramFiles(x86)", "ProgramW6432", "NUMBER_OF_PROCESSORS")
    env = {k: os.environ[k] for k in names if k in os.environ}
    system = Path(env["SystemRoot"]).resolve(strict=True)
    proxy = "http://127.0.0.1:" + str(proxy_port)
    env.update(PATH=f"{system / 'System32'};{system}", HOME=str(root / "home"), USERPROFILE=str(root / "home"),
               TEMP=str(root / "tmp"), TMP=str(root / "tmp"), MSEDGEDRIVER_TELEMETRY_OPTOUT="1",
               WEBVIEW2_USER_DATA_FOLDER=str(root / "webview2"), OMP_541_OWNED_WEBVIEW=str(root / "webview2"),
               TAURI_AUTOMATION="true", TAURI_WEBVIEW_AUTOMATION="true", HTTP_PROXY=proxy, HTTPS_PROXY=proxy,
               ALL_PROXY=proxy, NO_PROXY="127.0.0.1,localhost,::1,tauri.localhost,ipc.localhost",
               OMP540_RECEIVER_ROOT=str(root), HF_HUB_OFFLINE="1",
               PI_CODING_AGENT_DIR=str(root / "agent"), CODEX_HOME=str(root / "no-codex"),
               RUNNER_TEMP=str(temp), RUNNER_ENVIRONMENT="github-hosted", GITHUB_ACTIONS="true",
               GITHUB_REF=REF, GITHUB_REPOSITORY="Omnividente/omp-desktop", GITHUB_EVENT_NAME="push",
               GITHUB_RUN_ATTEMPT="1", OMP_SKIP_SETUP="1")
    return env


def freeze_directories(root, base):
    home = root / "home"
    selections = dirs(root)
    return {p.relative_to(root).as_posix(): list(base.directory_identity(p)) for p in
            (root, home, home / "AppData", home / "AppData" / "Roaming",
             home / "AppData" / "Roaming" / NS, root / "webview2", root / "receiver", root / "history",
             root / "tmp", root / "agent", selections["A"], selections["B"].parent, selections["B"],
             selections["C"].parent, selections["C"])}


def check_directories(root, frozen, base):
    require(freeze_directories(root, base) == frozen, "changed-fixture-directories")


def settings_at(root):
    return root / "home" / "AppData" / "Roaming" / NS / "settings.json"


def record_windows_profile(temp, args, base, shared, native, driver):
    """Probe the driver's actual Known Folder, then verify the exact synthetic settings by reopening."""
    source = exe_under(temp, args.receiver, RECEIVER_NAME, args.receiver_sha)
    host = base.checked_host(temp, args.small_host_sha, shared)
    root = temp / ("win541-product-" + uuid.uuid4().hex)
    root.mkdir(exist_ok=False)
    projects = dirs(root)
    require([key for key, path in projects.items() if "q" in str(path).lower()] == ["C"], "nonunique-physical-q")
    for p in [root / n for n in ("home", "tmp", "history", "receiver", "agent", "webview2",
                                 "webview2-discover", "webview2-verify")] + list(projects.values()):
        p.mkdir(parents=True, exist_ok=False)
    receiver = root / RECEIVER_NAME
    new_file(receiver, read_owned(source, 128 * 1024))
    plain(receiver, 128 * 1024, args.receiver_sha)
    sessions = {}
    stamp = "2026-10-01T00:00:00Z"
    for tag, path in projects.items():
        name = f"synthetic-{tag}.jsonl"
        rows = ({"type":"session","version":3,"id":f"owned540-{tag}","timestamp":stamp,"cwd":str(path),
                 "title":f"Owned fixture history {tag}"},
                {"type":"message","id":"u","parentId":None,"timestamp":stamp,
                 "message":{"role":"user","content":[{"type":"text","text":"Owned byte ledger fixture"}]}},
                {"type":"message","id":"a","parentId":"u","timestamp":stamp,
                 "message":{"role":"assistant","content":[{"type":"text","text":"Synthetic history unchanged"}]}})
        body = b"".join(map(encode, rows))
        path = root / "history" / name
        new_file(path, body)
        sessions[name] = sha(path)
    env = env_for(root, temp)

    def witness(mode, digest=None):
        data = str(root / ("webview2-" + mode))
        e = {**env, "OMP_541_DRIVER_SMOKE":"1", "OMP_541_EFFECTIVE_PROFILE_MODE":mode,
             "OMP_RESTORE_ROOT":str(root), "OMP_541_OWNED_WEBVIEW":data, "WEBVIEW2_USER_DATA_FOLDER":data}
        if digest:
            e["OMP_541_EFFECTIVE_SEED_SHA"] = digest
        return base.owned_webview_sample(native, driver, host, root, e, "tauri-" + mode, shared)

    pinned = {p: base.directory_identity(p) for p in (root, root / "home")}
    base.profile_result(witness("discover"), "roaming-owned-default")
    settings = settings_at(root)
    existing_parents = 0
    for p in (settings.parents[2], settings.parents[1]):
        base.verify_directory_anchors(pinned)
        require(p.parent in pinned, "unanchored-known-folder-parent")
        # A driver-launched WebView may already have created its own AppData/Roaming.
        # As in the native #542 seed, admit only canonical ordinary parents.
        try:
            pinned[p] = base.directory_identity(p)
        except FileNotFoundError:
            base.verify_directory_anchors(pinned)
            p.mkdir(exist_ok=False)
            pinned[p] = base.directory_identity(p)
        else:
            existing_parents += 1
    base.verify_directory_anchors(pinned)
    require(settings.parent.parent in pinned, "unanchored-application-namespace")
    try:
        settings.parent.mkdir(exist_ok=False)
    except FileExistsError:
        raise ValueError("synthetic-app-namespace-already-exists") from None
    pinned[settings.parent] = base.directory_identity(settings.parent)
    seed = {"ompExecutable":str(receiver), "sessionRoot":str(root / "history"), "lastWorkspace":str(projects["B"]),
            "recentWorkspaces":[str(p) for p in projects.values()], "language":"en", "desktopTheme":"dark",
            "railMode":"expanded", "providerEnv":{}, "providerEnvKeys":[], "appFontSize":16, "terminalFontSize":12}
    base.verify_directory_anchors(pinned)
    new_file(settings, encode(seed))
    anchors = freeze_directories(root, base)
    seed_sha = sha(settings)
    base.profile_result(witness("verify", seed_sha), "seed-readable")
    check_directories(root, anchors, base)
    plain(settings, 8192, seed_sha)
    receipt = {"tree":TREE, "root":root.name, "settingsSha":seed_sha, "receiverSha":args.receiver_sha,
               "directories":anchors, "history":sessions, "hostSha":args.small_host_sha}
    new_file(temp / RECEIPT, encode(receipt))
    base.emit("WIN540_TAURI_PROFILE_VERIFIED", tree=TREE, syntheticProjects=3, normalKnownFolderLookup=True,
              sameDriverContext=True, exactSeedHash=True, reparsePoints=False, freshNamespace=True,
              existingOrdinaryProfileParents=existing_parents, productProof=False)


def read_preparation(temp, base, app):
    receipt = parsed(temp / RECEIPT, 16384)
    require(receipt.get("tree") == TREE and re.fullmatch("win541-product-[a-f0-9]{32}", receipt.get("root", "")),
            "wrong-preparation")
    root = temp / receipt["root"]
    check_directories(root, receipt["directories"], base)
    settings = settings_at(root)
    plain(settings, 8192, receipt["settingsSha"])
    receiver = exe_under(temp, root / RECEIVER_NAME, RECEIVER_NAME, receipt["receiverSha"])
    require(not any((root / "receiver").iterdir()) and
            not any((root / "webview2").iterdir()), "nonfresh-owned-fixture")
    require(Path(parsed(settings, 8192)["ompExecutable"]).samefile(receiver), "receiver-profile-mismatch")
    require(app.parent.name == "witness" and app.parent.parent.parent == temp and
            re.fullmatch(r"omp540-tauri-source\.[A-Za-z0-9]+", app.parent.parent.name), "unsealed-app-location")
    base.directory_identity(app.parent.parent)
    base.directory_identity(app.parent)
    native_product_source = read_owned(app.parent.parent / "win540-exact-app.private.json", 2048)
    require(json.loads(native_product_source) ==
            {"tree": TREE, "head": "96429db73d9868aafca92358fab9510cc9d35c51",
             "patchSha": "e1bc4ca685ce3c03c94f3449de5b910834017ccba4fcda6a88a14090c2d8603c"},
            "source-receipt-not-bound")
    return root, receipt, receiver

def stable_receipt(v, owner):
    return (isinstance(v, dict) and set(v) == {"pid", "terminalId", "project", "allConsoleModes"}
            and type(v["pid"]) is int and v["pid"] > 0 and v["project"] == "B" and v["allConsoleModes"] is True
            and isinstance(v["terminalId"], str)
            and re.fullmatch(rf"terminal-{owner}-[0-9]+", v["terminalId"]) is not None)


def judge_bytes(data, expected):
    require(type(data) is bytes and data == expected and expected in (b"", b"\r"), "unexpected-conpty-input")


class Ledger:
    def __init__(self, root, native, app, receiver, fs_anchor):
        self.items = root / "receiver"
        self.native, self.app, self.receiver, self.fs_anchor = native, app, receiver, fs_anchor
        self.fence_id = 0

        def ready():
            paths = [p for p in self.items.iterdir() if re.fullmatch(r"\d+\.json", p.name)]
            require(len(paths) <= 1, "two-conpty-receipts")
            if not paths:
                return False
            try:
                entry = parsed(paths[0], 1024)
            except json.JSONDecodeError:
                return False
            require(stable_receipt(entry, app[0]) and paths[0].name == f"{entry['pid']}.json", "wrong-conpty-receipt")
            return entry

        self.receipt = wait("no-real-conpty-receipt", ready, 9)
        self.pid = self.receipt["pid"]
        self.anchor = native.anchor(self.pid, app[0], "conpty-receiver", receiver)
        self.handle = native.open(0x00101000, False, self.pid)
        require(self.handle and native.alive(self.handle, 0) == 258, "conpty-handle-unavailable")
        try:
            self.identity()
        except BaseException:
            native.close(self.handle)
            self.handle = None
            raise

    def identity(self):
        self.fs_anchor()
        require(self.native.alive(self.handle, 0) == 258 and
                self.native.anchor(self.pid, self.app[0], "conpty-receiver", self.receiver) == self.anchor,
                "changed-conpty-process")
        v = list(self.items.iterdir())
        require([p.name for p in v if p.name.startswith("attempt-")] == [f"attempt-{self.pid}"] and
                [p.name for p in v if p.suffix == ".json"] == [f"{self.pid}.json"] and
                [p.name for p in v if p.suffix == ".bin"] == [f"{self.pid}.bin"] and
                parsed(self.items / f"{self.pid}.json", 1024) == self.receipt and
                read_owned(self.items / f"attempt-{self.pid}", 4) == b"B", "changed-conpty-receipts")

    def get(self):
        return read_owned(self.items / f"{self.pid}.bin", 4096)

    def verify(self, expected):
        self.identity()
        self.fence_id += 1
        require(self.fence_id <= 32, "conpty-fence-limit")
        f = str(self.fence_id)
        new_file(self.items / ("fence-" + f), b"")

        def acked():
            path = self.items / ("ack-" + f)
            if not path.exists():
                return False
            data = read_owned(path, 8)
            return data or False

        ack = wait("conpty-fence-timeout", acked, 2)
        require(re.fullmatch(rb"[0-9]{1,4}", ack) and int(ack) == len(expected), "conpty-fence-count")
        judge_bytes(self.get(), expected)
        self.identity()

    def close(self):
        if not self.handle:
            return
        try:
            self.identity()
            new_file(self.items / "stop", b"")
            wait("conpty-receiver-did-not-exit", lambda: self.native.alive(self.handle, 0) == 0, 3)
        finally:
            self.native.close(self.handle)
            self.handle = None


def history_intact(root, receipt):
    for name, digest in receipt["history"].items():
        require(re.fullmatch(r"synthetic-[ABC]\.jsonl", name), "unexpected-history-name")
        plain(root / "history" / name, 65536, digest)
