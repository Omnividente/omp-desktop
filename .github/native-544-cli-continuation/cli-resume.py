#!/usr/bin/env python3
"""Read-only RPC input against two exact public Oh My Pi binaries, not a Desktop test."""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import pathlib
import platform
import queue
import re
import shutil
import socket
import subprocess as sp
import sys
import tempfile
import threading
import time
from dataclasses import dataclass

HERE = pathlib.Path(__file__).resolve().parent
RELEASES = json.loads((HERE / "releases.json").read_bytes())
REPOSITORY = "can1357/oh-my-pi"
SIGNER_FILE_HASH = "15973b78998a4e396bbccacba313f1124653a9772b909eec53e67d745ef6c749"
SIGNER_DER_HASH = "5e1dd80cfe02f02e35e0c0270ba40c8c8bcc4e51e9a966d0fb3d109fe1c31a6e"
OLD = "fixture-a/model-a"
NEW = "fixture-b/model-b"
COMMON = "OMP-544-A-shared-turn-9e2d"
CONTINUED = "OMP-544-B-only-turn-7cb1"
FORKED = "OMP-544-fork-only-turn-f371"
A_ID = "019b2467-5e00-7000-8000-000000000544"
B_ID = "019b2467-5e00-7000-8000-000000000545"
A_TIME = "2026-12-15T19:00:00.000Z"
B_TIME = "2026-12-15T19:01:00.000Z"
TITLE = "OMP 544 synthetic resume"
TERMINAL_ID = "terminal-544-proof"
MAX_BIN_BYTES = 380_000_000
RUN_LABELS = {"Linux": "linux", "Windows": "win32"}


class Rejected(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise Rejected(reason)


def emit(result, **fields):
    print(json.dumps({"result": result, **fields}, separators=(",", ":"), sort_keys=True), flush=True)


def jline(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=True).encode("ascii") + b"\n"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def file_digest(path):
    with path.open("rb") as src:
        return hashlib.file_digest(src, "sha256").hexdigest()


def new_file(path, data):
    with path.open("xb") as file:
        file.write(data)


def new_json(path, obj):
    new_file(path, jline(obj))


def verify_file(path, sha256, *, max_bytes, exact_bytes=None):
    require(not path.is_symlink() and path.is_file(), "not-a-regular-fixture-asset")
    size = path.stat().st_size
    require(0 < size <= max_bytes and (exact_bytes is None or size == exact_bytes), "asset-size")
    require(file_digest(path) == sha256, "asset-sha256")
    return size


def version_asset(version, host):
    require(host in ("linux", "win32"), "unsupported-host")
    info = RELEASES[version]
    return info, info["assets"][host]


def trusted_release_metadata(data, version, host):
    info, asset = version_asset(version, host)
    expected_url = f"https://github.com/{REPOSITORY}/releases/download/v{version}/{asset['name']}"
    expected_release = f"https://github.com/{REPOSITORY}/releases/tag/v{version}"
    require(
        data.get("id") == info["releaseId"]
        and data.get("tag_name") == "v" + version
        and data.get("html_url") == expected_release
        and data.get("draft") is False
        and data.get("prerelease") is False
        and data.get("published_at") == info["publishedAt"],
        "release-id-tag-or-date",
    )
    assets = data.get("assets")
    require(isinstance(assets, list), "release-assets-array")
    chosen = None
    for name, sha256, cap in (
        (asset["name"], asset["sha256"], MAX_BIN_BYTES),
        ("SHA256SUMS.txt", info["checksums"], 2048),
        ("SHA256SUMS.txt.p7s", info["cms"], 32_768),
    ):
        rows = [item for item in assets if item.get("name") == name]
        require(len(rows) == 1, "release-asset-name-missing-or-ambiguous")
        row = rows[0]
        require(
            type(row.get("id")) is int
            and type(row.get("size")) is int
            and 0 < row["size"] <= cap
            and row.get("state") == "uploaded"
            and row.get("digest") == "sha256:" + sha256
            and row.get("browser_download_url")
            == f"https://github.com/{REPOSITORY}/releases/download/v{version}/{name}",
            "release-asset-metadata",
        )
        if name == asset["name"]:
            require(row["browser_download_url"] == expected_url, "binary-url")
            require(row["size"] == asset.get("bytes", row["size"]), "release-size-drift")
            chosen = row
    require(chosen is not None, "release-binary-missing")
    return chosen


def check_manifest(content, asset_name, asset_digest):
    rows = {}
    for line in content.decode("ascii").splitlines():
        m = re.fullmatch(r"([0-9a-f]{64})  ([A-Za-z0-9._-]+)", line)
        require(m and m[2] not in rows, "malformed-or-duplicate-checksum-row")
        rows[m[2]] = m[1]
    require(rows.get(asset_name) == asset_digest, "signed-manifest-asset-mismatch")


def verify_cms(content, signature, cert, openssl):
    public_leaf = sp.run(
        [openssl, "x509", "-in", str(cert), "-outform", "DER"],
        stdin=sp.DEVNULL, capture_output=True, timeout=10,
    )
    require(
        public_leaf.returncode == 0 and digest(public_leaf.stdout) == SIGNER_DER_HASH,
        "public-signer-pin-mismatch",
    )
    verified = sp.run(
        [openssl, "cms", "-verify", "-binary", "-inform", "DER", "-in", str(signature),
         "-content", str(content), "-certfile", str(cert), "-nointern", "-noverify"],
        stdin=sp.DEVNULL, capture_output=True, timeout=12,
    )
    # -nointern means only the independently pinned public leaf can be the
    # signer, not a certificate from the untrusted envelope. -noverify skips
    # PKI chain/expiry/revocation; signed attributes and content are verified.
    # This proves the content signature under that exact tag-pinned leaf only.
    require(verified.returncode == 0 and verified.stdout == content.read_bytes(),
            "upstream-detached-signature-invalid")


def curl_download(url, target, maximum):
    require(not target.exists(), "target-already-exists")
    curl = shutil.which("curl.exe" if os.name == "nt" else "curl")
    require(curl is not None, "curl-missing")
    result = sp.run(
        [curl, "--disable", "--proto", "=https", "--proto-redir", "=https",
         "--tlsv1.2", "--fail", "--location", "--max-redirs", "4", "--silent",
         "--show-error", "--connect-timeout", "10", "--max-time", "135",
         "--max-filesize", str(maximum), "--output", str(target), url],
        stdin=sp.DEVNULL, capture_output=True, timeout=140,
    )
    require(result.returncode == 0, "upstream-download-failed-" + str(result.returncode))


def acquire(version, folder):
    info, asset = version_asset(version, sys.platform)
    require(not folder.is_symlink() and folder.is_dir() and not any(folder.iterdir()),
            "fresh-download-directory-required")
    api = folder / "release.json"
    manifest = folder / "SHA256SUMS.txt"
    cms = folder / "SHA256SUMS.txt.p7s"
    cert = HERE / "stencil-signer.pem"
    binary = folder / asset["name"]
    src = f"https://github.com/{REPOSITORY}/releases/download/v{version}/"
    curl_download(f"https://api.github.com/repos/{REPOSITORY}/releases/tags/v{version}", api, 262_144)
    meta = trusted_release_metadata(json.loads(api.read_bytes()), version, sys.platform)
    curl_download(src + manifest.name, manifest, 2048)
    curl_download(src + cms.name, cms, 32_768)
    verify_file(cert, SIGNER_FILE_HASH, max_bytes=4096)
    verify_file(manifest, info["checksums"], max_bytes=2048, exact_bytes=844)
    verify_file(cms, info["cms"], max_bytes=32_768)
    openssl = shutil.which("openssl.exe" if os.name == "nt" else "openssl")
    require(openssl is not None, "openssl-missing")
    verify_cms(manifest, cms, cert, openssl)
    check_manifest(manifest.read_bytes(), asset["name"], asset["sha256"])
    emit("UPSTREAM_CMS_MANIFEST_VERIFIED", version=version, releaseId=info["releaseId"],
         sourceCommit=info["sourceCommit"], manifestSha256=info["checksums"],
         signerDerSha256=SIGNER_DER_HASH)
    curl_download(src + asset["name"], binary, meta["size"])
    size = verify_file(binary, asset["sha256"], max_bytes=MAX_BIN_BYTES, exact_bytes=meta["size"])
    if os.name != "nt":
        binary.chmod(0o700)
    emit("OFFICIAL_CLI_ASSET_VERIFIED", version=version, releaseId=info["releaseId"],
         tag="v" + version, assetId=meta["id"], asset=asset["name"],
         bytes=size, sha256=asset["sha256"])


@dataclass(frozen=True)
class Fixture:
    root: pathlib.Path
    workspace: pathlib.Path
    sessions: pathlib.Path
    agent: pathlib.Path
    daemon: pathlib.Path
    original: pathlib.Path
    sibling: pathlib.Path
    original_bytes: bytes
    sibling_bytes: bytes
    continuation: bool


def generated_file(directory, timestamp, identity):
    return directory / (re.sub(r"[:.]", "-", timestamp) + "_" + identity + ".jsonl")


def epoch_ms(iso):
    return int(dt.datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000)


def model_config(selector, preferred, port):
    provider, model = selector.split("/")
    return provider, {
        "type": "vllm", "api": "openai-completions",
        "baseUrl": f"http://127.0.0.1:{port}/v1", "apiKey": "synthetic-only-not-a-credential",
        "models": [{
            "id": model, "name": model, "reasoning": True, "input": ["text"],
            "contextWindow": 262144, "maxTokens": 4096,
            "cost": dict(input=0, output=0, cacheRead=0, cacheWrite=0),
            "thinking": {"mode": "effort", "efforts": ["low", "medium", "high", "max"],
                         "defaultLevel": preferred},
        }],
    }


def message(role, text, timestamp, selector):
    msg = dict(role=role, timestamp=epoch_ms(timestamp), content=[dict(type="text", text=text)])
    if role == "assistant":
        provider, model = selector.split("/")
        msg.update(api="openai-completions", provider=provider, model=model, stopReason="stop",
                   usage=dict(input=1, output=1, cacheRead=0, cacheWrite=0, totalTokens=2,
                              cost=dict(input=0, output=0, cacheRead=0, cacheWrite=0, total=0)))
    return msg


def title_slot(timestamp):
    row = dict(type="title", v=1, title=TITLE, source="user", updatedAt=timestamp, pad="")
    row["pad"] = " " * (256 - len(jline(row)))
    value = jline(row)
    require(len(value) == 256, "invalid-v3-title-slot")
    return value


def transcript(header, entries):
    return title_slot(header["timestamp"]) + jline(header) + b"".join(jline(r) for r in entries)


def rows(data):
    return [json.loads(line) for line in data.splitlines()]


def journal_header(data):
    journal_rows = rows(data)
    require(journal_rows[0].get("type") == "title" and journal_rows[1].get("type") == "session",
            "expected-v3-title-and-header")
    return journal_rows[1]


def mkdir_owned(path):
    if os.name == "nt":
        path.mkdir()
    else:
        path.mkdir(mode=0o700)


def fixture(root, port, continuation):
    require(root.is_dir() and not root.is_symlink() and not any(root.iterdir()), "fresh-case-root-only")
    require(1024 <= port <= 65535, "bad-loopback-port")
    root = root.resolve(strict=True)
    workspace = root / "Project space"
    sessions = root / "Sessions"
    agent = root / "a"
    daemon = root / "d"
    for p in (workspace, sessions, agent, daemon, root / "h", root / "t", root / "xdg",
              root / "appdata", root / "appdata-local", agent / "terminal-sessions"):
        mkdir_owned(p)
    new_json(agent / "models.yml", {"providers": dict([
        model_config(OLD, "max", port), model_config(NEW, "medium", port)
    ])})
    new_json(agent / "config.yml", {
        "enabledModels": [OLD, NEW], "modelRoles": {"default": OLD}, "defaultThinkingLevel": "max",
        "models": {"offline": True},
        "startup": {"checkUpdate": False, "quiet": True},
        "update": {"auto": False}, "marketplace": {"autoUpdate": "off"},
        "compaction": {"enabled": False}, "autoResume": False,
    })
    header_a = dict(type="session", version=3, id=A_ID, timestamp=A_TIME, cwd=str(workspace),
                    title=TITLE, titleSource="user")
    header_b = dict(header_a, id=B_ID, timestamp=B_TIME, parentSession=A_ID)
    if continuation:
        header_b["continuationOf"] = A_ID
    else:
        header_b["forkTrigger"] = "fork"
    parent = None
    entries = []
    def add(kind, timestamp, **fields):
        nonlocal parent
        key = f"{len(entries) + 1:08x}"
        entries.append(dict(type=kind, id=key, parentId=parent, timestamp=timestamp, **fields))
        parent = key
    add("model_change", A_TIME, model=OLD, role="default")
    add("thinking_level_change", A_TIME, thinkingLevel="max", configured="max")
    add("message", A_TIME, message=message("user", COMMON, A_TIME, OLD))
    add("message", A_TIME, message=message("assistant", "OMP-544-A-shared-reply", A_TIME, OLD))
    original = generated_file(sessions, A_TIME, A_ID)
    original_bytes = transcript(header_a, entries)
    add("model_change", B_TIME, model=NEW, role="default")
    add("thinking_level_change", B_TIME, thinkingLevel="high", configured="high")
    add("message", B_TIME, message=message("user", CONTINUED if continuation else FORKED, B_TIME, NEW))
    add("message", B_TIME, message=message("assistant", "OMP-544-sibling-reply", B_TIME, NEW))
    sibling = generated_file(sessions, B_TIME, B_ID)
    sibling_bytes = transcript(header_b, entries)
    new_file(original, original_bytes)
    new_file(sibling, sibling_bytes)
    f = Fixture(root, workspace, sessions, agent, daemon, original, sibling,
                original_bytes, sibling_bytes, continuation)
    validate_fixture(f)
    return f


def validate_fixture(f):
    ha, hb = journal_header(f.original_bytes), journal_header(f.sibling_bytes)
    require(f.original.parent == f.sibling.parent == f.sessions and f.original != f.sibling,
            "non-sibling-journal")
    require(ha["cwd"] == hb["cwd"] == str(f.workspace) and hb["parentSession"] == ha["id"] == A_ID,
            "different-project-or-parent")
    require(hb["id"] == B_ID and hb["timestamp"] > ha["timestamp"], "continuation-not-later")
    require(hb.get("continuationOf") == (A_ID if f.continuation else None), "continuation-link")
    require(all(generated_file(f.sessions, h["timestamp"], h["id"]) == p
                for h, p in ((ha, f.original), (hb, f.sibling))), "invalid-generated-filename")
    a, b = rows(f.original_bytes)[2:], rows(f.sibling_bytes)[2:]
    require(b[:len(a)] == a and b[-1]["timestamp"] > a[-1]["timestamp"], "shared-latest-turn")
    for branch in (a, b):
        for i, row in enumerate(branch):
            require(row["id"] == f"{i + 1:08x}" and
                    row["parentId"] == (None if i == 0 else f"{i:08x}"), "branch-entry-chain")
    require(COMMON.encode() in f.original_bytes and CONTINUED.encode() not in f.original_bytes and
            FORKED.encode() not in f.original_bytes, "mutated-original-fixture")
    require((CONTINUED if f.continuation else FORKED).encode() in f.sibling_bytes,
            "missing-sibling-sentinel")


def assert_final_journals(f):
    unchanged = f.original if f.continuation else f.sibling
    unchanged_before = f.original_bytes if f.continuation else f.sibling_bytes
    chosen = f.sibling if f.continuation else f.original
    chosen_before = f.sibling_bytes if f.continuation else f.original_bytes
    require(unchanged.read_bytes() == unchanged_before, "unopened-journal-changed")
    current = chosen.read_bytes()
    require(current.startswith(chosen_before), "chosen-journal-rewritten")
    require(journal_header(current) == journal_header(chosen_before), "chosen-identity-changed")
    suffix = current[len(chosen_before):]
    require(0 < len(suffix) <= 65_536 and suffix.endswith(b"\n"), "bounded-activation-suffix")
    appended = rows(suffix)
    require(not any(row.get("type") == "message" for row in appended), "unexpected-new-prompt")
    acts = [r for r in appended if r.get("type") == "custom" and
            r.get("customType") == "session_activation"]
    require(len(acts) == 1 and acts[0].get("parentId") == rows(chosen_before)[-1]["id"],
            "activation-not-on-selected-journal")
    require(set(f.sessions.glob("*.jsonl")) == {f.original, f.sibling}, "unexpected-third-session")
    return len(appended)


def clean_env(f, proxy):
    # Build a new env rather than filtering a cloned env for secret names.
    env = {k: os.environ[k] for k in ("PATH", "SystemRoot", "WINDIR", "ComSpec", "PATHEXT",
                                      "SystemDrive", "NUMBER_OF_PROCESSORS") if k in os.environ}
    env.update(HOME=str(f.root / "h"), USERPROFILE=str(f.root / "h"),
               APPDATA=str(f.root / "appdata"), LOCALAPPDATA=str(f.root / "appdata-local"),
               TMP=str(f.root / "t"), TEMP=str(f.root / "t"), TMPDIR=str(f.root / "t"),
               XDG_CONFIG_HOME=str(f.root / "xdg"), XDG_DATA_HOME=str(f.root / "xdg"),
               XDG_CACHE_HOME=str(f.root / "xdg"), XDG_STATE_HOME=str(f.root / "xdg"),
               XDG_RUNTIME_DIR=str(f.root / "xdg"), PI_CODING_AGENT_DIR=str(f.agent),
               OMP_DAEMON_DIR=str(f.daemon), OMP_DAEMON_IDLE_GRACE_MS="1000",
               CODEX_HOME=str(f.root / "h" / "no-codex"), OMP_SKIP_SETUP="1",
               PI_NO_TITLE="1", NO_COLOR="1", OMP_NO_COLOR="1", TERM="dumb",
               TERM_SESSION_ID=TERMINAL_ID, OTEL_SDK_DISABLED="true",
               AWS_EC2_METADATA_DISABLED="true", GIT_CONFIG_GLOBAL=os.devnull,
               GIT_CONFIG_NOSYSTEM="1", GIT_TERMINAL_PROMPT="0", HTTP_PROXY=proxy,
               HTTPS_PROXY=proxy, ALL_PROXY=proxy, NO_PROXY="localhost,127.0.0.1,::1")
    return env


PROXY_LINE_LIMIT = 256
PROXY_LINE_SECONDS = 0.20
MAX_OBSERVED_CONNECTIONS = 32
CATALOG_CONNECT = re.compile(rb"CONNECT catalog\.stencil\.so:443 HTTP/1\.[01]\r\n")


def proxy_denial_kind(connection):
    # The listener is never a forwarder. Read at most the first bounded
    # request line, do not respond, and retain only a closed outcome enum.
    deadline = time.monotonic() + PROXY_LINE_SECONDS
    line = bytearray()
    while len(line) < PROXY_LINE_LIMIT:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return "proxy-line-timeout"
        try:
            connection.settimeout(remaining)
            byte = connection.recv(1)
        except TimeoutError:
            return "proxy-line-timeout"
        except OSError:
            return "proxy-line-read-error"
        if not byte:
            return "proxy-line-missing-or-truncated"
        line.extend(byte)
        if byte == b"\n":
            if CATALOG_CONNECT.fullmatch(line):
                return "catalog-connect-denied"
            if re.fullmatch(rb"CONNECT [!-~]+ HTTP/1\.[01]\r\n", line):
                return "other-connect-denied"
            return "unexpected-proxy-request-denied"
    return "proxy-line-overlong"


class Trap:
    """Loopback deny sink; never connects out or writes data to its clients."""
    def __init__(self, *, proxy=False):
        self.socket = socket.socket()
        self.socket.bind(("127.0.0.1", 0))
        self.port = self.socket.getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}"
        self.socket.listen(16)
        self.socket.settimeout(0.10)
        self.proxy = proxy
        self.stop = threading.Event()
        self.hit_count = 0
        self.phase = "fixture"
        self.observed = {}
        self.lock = threading.Lock()
        self.drained = False
        self.finished = False
        self.thread = threading.Thread(target=self._serve, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def mark_phase(self, phase):
        with self.lock:
            self.phase = phase

    def snapshot(self):
        with self.lock:
            return dict(self.observed)

    def _serve(self):
        try:
            while self.hit_count < MAX_OBSERVED_CONNECTIONS:
                # A healthy stop requires a full quiet accept window begun
                # after the stop signal, not just observing the signal.
                draining = self.stop.is_set()
                try:
                    connection, _ = self.socket.accept()
                except TimeoutError:
                    if draining:
                        self.drained = True
                        return
                    continue
                except OSError:
                    return
                with self.lock:
                    phase = self.phase
                    self.hit_count += 1
                with connection:
                    kind = proxy_denial_kind(connection) if self.proxy else "synthetic-provider-denied"
                with self.lock:
                    key = (phase, kind)
                    self.observed[key] = self.observed.get(key, 0) + 1
        finally:
            self.socket.close()

    def __exit__(self, *_):
        self.stop.set()
        self.thread.join(1)
        # An accept/parse still pending, a listener failure, or hitting the
        # connection budget must not become a clean zero-observation result.
        self.finished = not self.thread.is_alive() and self.drained
        if not self.finished:
            self.socket.close()


def network_observation(provider, proxy):
    provider_rows, proxy_rows = provider.snapshot(), proxy.snapshot()
    detail = [dict(phase=phase, outcome=kind, count=count)
              for rows in (provider_rows, proxy_rows)
              for (phase, kind), count in sorted(rows.items())]
    return dict(observersDrained=provider.finished and proxy.finished,
                syntheticProviderDenied=sum(provider_rows.values()),
                publicCatalogConnectDenied=sum(n for (phase, kind), n in proxy_rows.items()
                                               if kind == "catalog-connect-denied" and phase == "rpc"),
                unexpectedProxyDenied=sum(n for (phase, kind), n in proxy_rows.items()
                                         if kind != "catalog-connect-denied" or phase != "rpc"),
                denials=detail)


def verify_network_observation(observation):
    require(observation["observersDrained"], "network-observation-incomplete")
    require(observation["syntheticProviderDenied"] == 0, "synthetic-provider-contact")
    require(observation["unexpectedProxyDenied"] == 0, "unexpected-proxy-contact")


def same_file(value, expected):
    return isinstance(value, str) and os.path.samefile(value, expected)


def verify_state(state, f):
    target = f.sibling if f.continuation else f.original
    identity = B_ID if f.continuation else A_ID
    model = NEW if f.continuation else OLD
    level = "high" if f.continuation else "max"
    require(state.get("sessionId") == identity and same_file(state.get("sessionFile"), target),
            "rpc-picked-wrong-session-file-or-id")
    row = state.get("model")
    require(isinstance(row, dict) and (row.get("provider"), row.get("id")) == tuple(model.split("/")),
            "rpc-restored-wrong-model")
    require(state.get("thinkingLevel") == level and state.get("configuredThinkingLevel") == level,
            "rpc-restored-wrong-thinking")
    require(state.get("isStreaming") is False and state.get("isCompacting") is False,
            "unexpected-rpc-generation-or-compaction")
    return model, level


def verify_messages(data, f):
    expected_marker = CONTINUED if f.continuation else None
    user = [m.get("content") for m in data["messages"] if m.get("role") == "user"]
    actual = ["".join(item.get("text", "") for item in value if item.get("type") == "text")
              if isinstance(value, list) else value for value in user]
    require(actual == ([COMMON, expected_marker] if expected_marker else [COMMON]),
            "rpc-read-wrong-message-branch")
    return len(actual)


def run_rpc(cli, f, env):
    args = [cli, "--mode", "rpc", "--no-ui", "--offline", "--no-tools", "--no-lsp", "--no-skills",
            "--no-rules", "--no-context-files", "--no-title", "--cwd", f.workspace.as_posix(),
            "--resume", f.original.as_posix()]
    # Absolute --cwd/--resume and Windows forward slashes match Desktop's
    # resume route. RPC and offline switches isolate the witness, not TUI timing.
    q: queue.Queue = queue.Queue(maxsize=256)
    with sp.Popen(args, cwd=f.workspace, env=env, stdin=sp.PIPE, stdout=sp.PIPE,
                  stderr=sp.DEVNULL, creationflags=sp.CREATE_NO_WINDOW if os.name == "nt" else 0) as child:
        def reader():
            try:
                while row := child.stdout.readline(2_000_001):
                    if len(row) > 2_000_000 or not row.endswith(b"\n"):
                        q.put(False, timeout=2)
                        return
                    q.put(json.loads(row), timeout=2)
            except (ValueError, queue.Full, OSError):
                try:
                    q.put(False, timeout=1)
                except queue.Full:
                    pass
            finally:
                try:
                    q.put(None, timeout=1)
                except queue.Full:
                    pass
        threading.Thread(target=reader, daemon=True).start()
        ready = False
        frames = {}
        deadline = time.monotonic() + 38
        try:
            while len(frames) < 2:
                left = deadline - time.monotonic()
                require(left > 0, "rpc-startup-deadline")
                try:
                    row = q.get(timeout=left)
                except queue.Empty:
                    raise Rejected("rpc-startup-deadline") from None
                require(isinstance(row, dict), "rpc-ended-or-malformed-before-state")
                kind = row.get("type")
                require(not (kind == "notice" and row.get("source") == "session-model-restore"),
                        "rpc-session-model-restore-refused")
                if kind == "ready":
                    require(not ready and row.get("protocolVersion") == 1, "unrecognized-rpc-ready")
                    ready = True
                    child.stdin.write(jline({"id": "state-only", "type": "get_state"}) +
                                      jline({"id": "messages-only", "type": "get_messages"}))
                    child.stdin.flush()
                if row.get("id") in ("state-only", "messages-only"):
                    key = row["id"]
                    require(ready and kind == "response" and key not in frames and
                            row.get("success") is True and isinstance(row.get("data"), dict) and
                            row.get("command") == {"state-only":"get_state", "messages-only":"get_messages"}[key],
                            "unexpected-rpc-response")
                    frames[key] = row["data"]
            state = verify_state(frames["state-only"], f)
            count = verify_messages(frames["messages-only"], f)
            child.stdin.close()
            require(child.wait(timeout=15) == 0, "rpc-eof-ungraceful")
            return state, count
        except sp.TimeoutExpired:
            raise Rejected("rpc-eof-deadline") from None
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=4)


def verify_breadcrumb(f):
    path = f.agent / "terminal-sessions" / f"apple-{TERMINAL_ID}"
    require(path.is_file() and path.stat().st_size <= 4096, "missing-owned-terminal-breadcrumb")
    lines = path.read_text(encoding="utf-8").splitlines()
    target = f.sibling if f.continuation else f.original
    require(len(lines) >= 2 and same_file(lines[0], f.workspace) and same_file(lines[1], target) and
            "fresh" not in lines[2:], "wrong-terminal-breadcrumb")


def assert_runner():
    require(os.environ.get("GITHUB_ACTIONS") == "true" and
            os.environ.get("GITHUB_EVENT_NAME") == "push" and
            os.environ.get("GITHUB_REF") == "refs/heads/dot/proof-544-cli-continuation" and
            os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted" and
            os.environ.get("RUNNER_ARCH") == "X64" and
            RUN_LABELS.get(os.environ.get("RUNNER_OS")) == sys.platform and
            platform.machine().lower() in ("amd64", "x86_64") and
            os.environ.get("GITHUB_REPOSITORY") == "Omnividente/omp-desktop" and
            os.environ.get("GITHUB_RUN_ATTEMPT") == "1", "not-admitted-disposable-runner")
    return pathlib.Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)


VERSION_OUTPUT_LIMIT = 8192
VERSION_DEADLINE = 15


def version_shape(raw, byte_count, version, windows):
    if byte_count > len(raw):
        return "too-large", "unexamined"
    try:
        raw.decode("utf-8")
    except UnicodeDecodeError:
        encoding = "utf16-le-bom" if raw.startswith(b"\xff\xfe") else (
            "utf16-be-bom" if raw.startswith(b"\xfe\xff") else "not-utf8")
        return "encoding-mismatch", encoding
    if raw.startswith(b"\xef\xbb\xbf"):
        return "encoding-mismatch", "utf8-bom"
    if b"\0" in raw:
        return "encoding-mismatch", "nul-containing"
    if not raw:
        return "empty", "no-output"
    required = ("omp/" + version).encode("ascii")
    if raw == required + b"\n" or windows and raw == required + b"\r\n":
        return "exact-tagged-line", "utf8"
    if re.fullmatch(rb"omp/\d+\.\d+\.\d+[-+.A-Za-z0-9]*\r?\n", raw):
        if raw.rstrip(b"\r\n") == required:
            return "unexpected-line-ending", "utf8"
        return "other-tagged-version", "utf8"
    if re.fullmatch(rb"\d+\.\d+\.\d+\r?\n", raw):
        return "bare-version-line", "utf8"
    if required in raw:
        return "extra-output-with-expected-version", "utf8"
    return "unexpected-shape", "utf8"


def version_stderr_shape(sample, byte_count):
    if byte_count == 0:
        return "empty"
    if byte_count > len(sample):
        return "too-large"
    sample = sample.lower()
    kinds = (
        ("loader-or-runtime", rb"glibc_|ld-linux|cannot open shared object|bun runtime|bun has crashed"),
        ("sandbox-or-path", rb"permission denied|access is denied|enoent|eacces|not a directory"),
        ("offline-or-network", rb"network is unreachable|enetunreach|connection refused|econnrefused"),
        ("synthetic-profile-config", rb"models\.ya?ml|config\.ya?ml|validation failed"),
    )
    return next((kind for kind, pattern in kinds if re.search(pattern, sample)), "other-diagnostic")


def check_version(cli, f, env, version):
    # The earlier working native proof used binary capture, not a decoded
    # whitespace token. Only publish counts, closed categories, and status.
    start = time.monotonic()
    with tempfile.TemporaryFile(dir=f.root / "t") as stdout, tempfile.TemporaryFile(dir=f.root / "t") as stderr:
        code = errno = None
        try:
            code = sp.run([cli, "--version"], cwd=f.workspace, env=env, stdin=sp.DEVNULL,
                          stdout=stdout, stderr=stderr, timeout=VERSION_DEADLINE, check=False,
                          creationflags=sp.CREATE_NO_WINDOW if os.name == "nt" else 0).returncode
            status = "signal" if code < 0 else "exit"
        except sp.TimeoutExpired:
            status = "timeout"
        except OSError as e:
            status, errno = "spawn-error", e.errno
        stdout_size = os.fstat(stdout.fileno()).st_size
        stderr_size = os.fstat(stderr.fileno()).st_size
        stdout.seek(0)
        stderr.seek(0)
        shape, encoding = version_shape(stdout.read(VERSION_OUTPUT_LIMIT), stdout_size, version, os.name == "nt")
        error_shape = version_stderr_shape(stderr.read(VERSION_OUTPUT_LIMIT), stderr_size)
    emit("OFFICIAL_CLI_VERSION_OBSERVATION", expectedVersion=version,
         case="continuation" if f.continuation else "fork", execStatus=status,
         exitCode=code if code is not None and code >= 0 else None,
         signal=-code if code is not None and code < 0 else None,
         spawnErrno=errno, elapsedMs=int(1000 * (time.monotonic() - start)),
         stdoutBytes=stdout_size, stdoutShape=shape, stdoutEncoding=encoding,
         stderrBytes=stderr_size, stderrShape=error_shape)
    require(status == "exit", "cli-version-" + status)
    require(code == 0, "cli-version-exit-nonzero")
    require(shape == "exact-tagged-line", "cli-version-" + shape)


def run_native(version, cli, parent):
    info, asset = version_asset(version, sys.platform)
    host = assert_runner()
    require(cli.name == asset["name"] and cli.resolve().is_relative_to(host) and
            parent.resolve().is_relative_to(host), "fixture-or-asset-not-runner-owned")
    size = verify_file(cli, asset["sha256"], max_bytes=MAX_BIN_BYTES, exact_bytes=asset.get("bytes"))
    require(parent.is_dir() and not parent.is_symlink() and not any(parent.iterdir()),
            "fresh-runtime-parent-only")
    for label in ("continuation", "fork"):
        provider, proxy = Trap(), Trap(proxy=True)
        phase = "fixture"
        try:
            with provider, proxy:
                case = parent / label[0]
                mkdir_owned(case)
                # Model URLs can reach only the provider deny sink. The child
                # proxy variables refer to a different sink for background traffic.
                f = fixture(case, provider.port, continuation=label == "continuation")
                if sys.platform == "linux":
                    require(len(os.fsencode(str(f.daemon / "daemon.sock"))) <= 99, "daemon-unix-path-too-long")
                env = clean_env(f, proxy.url)
                phase = "version"
                provider.mark_phase(phase)
                proxy.mark_phase(phase)
                check_version(cli, f, env, version)
                phase = "rpc"
                provider.mark_phase(phase)
                proxy.mark_phase(phase)
                (model, level), user_turns = run_rpc(cli, f, env)
        finally:
            observation = network_observation(provider, proxy)
            emit("CLI_DENY_SINK_OBSERVATION", case=label, throughPhase=phase, **observation)
        verify_network_observation(observation)
        verify_breadcrumb(f)
        append_count = assert_final_journals(f)
        emit("OFFICIAL_CLI_RESUME_PASS", version=version, platform=sys.platform,
             case=label, releaseId=info["releaseId"], assetSha256=asset["sha256"], bytes=size,
             selected="B" if f.continuation else "A", selectedSessionId=B_ID if f.continuation else A_ID,
             originalSha256Before=digest(f.original_bytes),
             originalSha256After=file_digest(f.original),
             originalUnchanged=f.original.read_bytes() == f.original_bytes,
             unopenedUnchanged=True, expectedBreadcrumb=True, preservedPrefixes=True,
             userTurns=user_turns, continuationMarkerRead=f.continuation, model=model, effort=level,
             appendRecords=append_count, syntheticProviderDenied=observation["syntheticProviderDenied"],
             publicCatalogConnectDenied=observation["publicCatalogConnectDenied"],
             unexpectedProxyDenied=observation["unexpectedProxyDenied"],
             promptsSent=0, nativeCli=True, desktopIpc=False)


def expect_rejected(callback, reason):
    try:
        callback()
    except Rejected as e:
        require(str(e) == reason, "unexpected-test-rejection")
    else:
        raise Rejected("accepted-invalid-self-test-control")


def self_test():
    with tempfile.TemporaryDirectory(prefix="omp544-fixture-") as work:
        for label in ("continuation", "fork"):
            case = pathlib.Path(work) / label[0]
            case.mkdir()
            f = fixture(case, 38137, label == "continuation")
            chosen = f.sibling if f.continuation else f.original
            before = f.sibling_bytes if f.continuation else f.original_bytes
            state = dict(sessionId=journal_header(before)["id"], sessionFile=str(chosen),
                         model=dict(provider="fixture-b", id="model-b") if f.continuation
                         else dict(provider="fixture-a", id="model-a"),
                         thinkingLevel="high" if f.continuation else "max",
                         configuredThinkingLevel="high" if f.continuation else "max",
                         isStreaming=False, isCompacting=False)
            verify_state(state, f)
            expect_rejected(lambda: verify_state(dict(state, sessionFile=str(f.original)
                            if f.continuation else str(f.sibling)), f),
                            "rpc-picked-wrong-session-file-or-id")
            imported = [r["message"] for r in rows(before) if r.get("type") == "message"]
            verify_messages({"messages": imported}, f)
            expect_rejected(lambda: verify_messages({"messages": imported + [{
                "role":"user", "content":"spurious prompt"}]}, f), "rpc-read-wrong-message-branch")
            expect_rejected(lambda: assert_final_journals(f), "bounded-activation-suffix")
            with chosen.open("ab") as out:
                out.write(jline(dict(type="custom", id="abcd1234", timestamp=B_TIME,
                                     customType="session_activation", parentId=rows(before)[-1]["id"])))
            require(assert_final_journals(f) == 1, "valid-append-refused")
            wrong = f.original if f.continuation else f.sibling
            with wrong.open("ab") as out:
                out.write(b"unexpected A or fork mutation\n")
            expect_rejected(lambda: assert_final_journals(f), "unopened-journal-changed")
            emit("FIXTURE_AND_ORACLE_SELF_TEST_PASS", case=label, desktopIpc=False, nativeCli=False)
    for version in RELEASES:
        info, asset = version_asset(version, sys.platform)
        src = f"https://github.com/{REPOSITORY}/releases/download/v{version}/"
        release = dict(id=info["releaseId"], draft=False, prerelease=False, tag_name="v"+version,
                       html_url=f"https://github.com/{REPOSITORY}/releases/tag/v{version}",
                       published_at=info["publishedAt"],
                       assets=[dict(id=i, name=n, size=size, digest="sha256:"+h, state="uploaded",
                                    browser_download_url=src+n)
                               for i, (n,size,h) in enumerate((
                                   (asset["name"], asset.get("bytes", 330_000_000), asset["sha256"]),
                                   ("SHA256SUMS.txt", 844, info["checksums"]),
                                   ("SHA256SUMS.txt.p7s", 10_889, info["cms"]),
                               ), start=1)])
        trusted_release_metadata(release, version, sys.platform)
        expect_rejected(lambda: trusted_release_metadata(dict(release, draft=True), version,
                        sys.platform), "release-id-tag-or-date")
        expect_rejected(lambda: trusted_release_metadata(dict(release, assets=release["assets"] +
                        [release["assets"][0]]), version, sys.platform),
                        "release-asset-name-missing-or-ambiguous")
        manifest = (asset["sha256"] + "  " + asset["name"] + "\n").encode()
        check_manifest(manifest, asset["name"], asset["sha256"])
        expect_rejected(lambda: check_manifest(manifest*2, asset["name"], asset["sha256"]),
                        "malformed-or-duplicate-checksum-row")
        expect_rejected(lambda: check_manifest(manifest, asset["name"], "0"*64),
                        "signed-manifest-asset-mismatch")
        emit("ASSET_ADMISSION_SELF_TEST_PASS", version=version, nativeCli=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    sub.add_parser("self-test")
    download = sub.add_parser("download")
    download.add_argument("version", choices=RELEASES)
    download.add_argument("parent", type=pathlib.Path)
    native = sub.add_parser("run")
    native.add_argument("version", choices=RELEASES)
    native.add_argument("binary", type=pathlib.Path)
    native.add_argument("parent", type=pathlib.Path)
    args = parser.parse_args()
    if args.action == "self-test":
        self_test()
    elif args.action == "download":
        host = assert_runner()
        require(args.parent.resolve().is_relative_to(host), "downloads-must-stay-in-runner-temp")
        acquire(args.version, args.parent.resolve(strict=True))
    else:
        run_native(args.version, args.binary.resolve(strict=True), args.parent.resolve(strict=True))


if __name__ == "__main__":
    try:
        main()
    except Rejected as e:
        emit("REJECTED", reason=str(e))
        sys.exit(1)
    except (OSError, KeyError, ValueError, sp.SubprocessError) as e:
        # Never echo command environment, server replies, paths or stdout.
        emit("FAILED", kind=type(e).__name__)
        sys.exit(2)
