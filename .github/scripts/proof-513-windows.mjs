import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { dirname, join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

assert.equal(process.platform, "win32")
assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted")
assert.equal(process.env.GITHUB_ACTIONS, "true")
const host = "127.0.0.1"
const runner = process.env.RUNNER_TEMP
const evidence = join(runner, "omp-513-windows-evidence")
const root = await mkdtemp(join(runner, "omp-513-windows-profile-"))
await mkdir(evidence)
const report = {
  status: "FAIL",
  application: { commit: process.env.PROOF_APP_SHA, tree: process.env.PROOF_APP_TREE },
  harness: process.env.GITHUB_SHA,
  platform: "Windows Server 2022 / WebView2",
  checks: {},
}
const allowedEnvironment = /^(SystemRoot|WINDIR|SystemDrive|COMSPEC|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|HOMEDRIVE|HOMEPATH|ProgramFiles(?:\(x86\))?|ProgramW6432|ProgramData|PUBLIC|USERNAME|USERDOMAIN|COMPUTERNAME|OS|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|PATH|PATHEXT)$/i
const env = Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => allowedEnvironment.test(key))
  .map(([key, value]) => [key.toUpperCase(), value]))
const fixture = resolve(process.env.PROOF_CLI)
const agent = join(env.USERPROFILE, ".omp", "agent")
const exe = join(root, "omp-desktop.exe")
const project = join(root, "Synthetic project")
const sessions = join(root, "sessions")
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex")
const proof = (name, data) => writeFile(join(evidence, name), JSON.stringify(data, null, 2) + "\n", { flag: "wx" })
let app, socket, fixtureHistory
let stage = "profile isolation"

async function until(description, read, timeout = 20_000) {
  const deadline = Date.now() + timeout
  do {
    assert(!app || (app.exitCode === null && app.signalCode === null), `Desktop exited while waiting for ${description}`)
    const value = await read()
    if (value) return value
    await sleep(120)
  } while (Date.now() < deadline)
  throw Error(`Timed out awaiting ${description}`)
}

const same = (left, right) => left && right && resolve(left).toLowerCase() === resolve(right).toLowerCase()

async function prepareFixture() {
  const { PROOF_ROAMING, PROOF_LOCAL, PROOF_HOME } = process.env
  assert(same(PROOF_ROAMING, env.APPDATA) && same(PROOF_LOCAL, env.LOCALAPPDATA) &&
    same(PROOF_HOME, env.USERPROFILE), "Interactive VM profile required")
  const config = join(PROOF_ROAMING, "com.ompdesk.desktop")
  const omp = join(PROOF_HOME, ".omp")
  for (const directory of [config, join(PROOF_LOCAL, "com.ompdesk.desktop"), omp]) {
    await assert.rejects(access(directory), { code: "ENOENT" }, "Test account already has app or runtime data")
  }
  await Promise.all([project, sessions, config, agent].map((directory) => mkdir(directory, { recursive: true })))
  assert.equal(hash(await readFile(fixture)), process.env.PROOF_CLI_SHA)
  report.cliFixture = { sha256: process.env.PROOF_CLI_SHA, synthetic: true }
  await writeFile(join(config, "settings.json"), JSON.stringify({
    ompExecutable: fixture, sessionRoot: sessions, language: "en", lastWorkspace: project,
    recentWorkspaces: [project], railMode: "expanded",
  }), { flag: "wx" })
  const id = "918bfbb5-dc8a-4643-8efc-346e4b46ae05"
  const title = "Synthetic history-size proof"
  const time = new Date().toISOString()
  const file = join(sessions, `${time.replaceAll(":", "-").replace(".", "-")}_${id}.jsonl`)
  const header = [
    { type: "session", version: 3, id, timestamp: time, cwd: project },
    { type: "title", v: 1, title, updatedAt: time },
    { type: "message", id: "00000001", parentId: null, timestamp: time,
      message: { role: "user", content: [{ type: "text", text: "Synthetic proof question" }], timestamp: Date.now() } }
  ].map(item => JSON.stringify(item)).join("\n") + "\n"
  const row = JSON.stringify({ type: "custom", customType: "test-padding", data: "x".repeat(16384) }) + "\n"
  const content = Buffer.from(header + row.repeat(1089), "utf-8")
  assert.ok(content.length > 16 * 1024 * 1024)
  await writeFile(file, content, { flag: "wx" })
  const expectedSize = `${(content.length / (1024 * 1024)).toFixed(1)} MiB`
  fixtureHistory = { file, expectedSize, digest: hash(content), title, bytes: content.length }
  await copyFile(resolve(process.argv[2]), exe)
  report.application.executableSha256 = hash(await readFile(exe))
}

async function launch() {
  const server = createServer()
  await new Promise((ok, fail) => { server.once("error", fail); server.listen(0, host, ok) })
  const port = server.address().port
  await new Promise((ok, fail) => { server.close((error) => error ? fail(error) : ok()) })
  app = spawn(exe, [], {
    cwd: root, windowsHide: false, stdio: "ignore",
    env: {
      ...env,
      PI_CODING_AGENT_DIR: agent, OMP_OFFLINE: "1", OMP_AUTH_ENCRYPT: "0",
      NO_UPDATE_NOTIFIER: "1", PI_NO_TITLE: "1",
      WEBVIEW2_USER_DATA_FOLDER: join(root, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    },
  })
  assert(app.pid, "Desktop process did not start")
  report.application.pid = app.pid
  const listener = await until("owned WebView2 listener", () => observeProcess("listener", port), 45_000)
  assert.equal(listener.loopback, true)
  report.application.listener = "owned loopback WebView2"
  const page = await until("bundled Desktop page", async () => {
    const response = await fetch(`http://${host}:${port}/json/list`, { signal: AbortSignal.timeout(4_000) })
    assert(response.ok, "WebView2 target inventory failed")
    const pages = (await response.json()).filter((item) => item.type === "page")
    assert(pages.length <= 1, "Expected one Desktop WebView2")
    return pages[0]?.title === "OMP Desktop" && pages[0]
  })
  const url = new URL(page.url)
  const endpoint = new URL(page.webSocketDebuggerUrl)
  assert.equal(url.origin, "http://tauri.localhost")
  assert(["/", "/index.html"].includes(url.pathname) && !url.search && !url.hash)
  assert(endpoint.protocol === "ws:" && [host, "localhost", "[::1]"].includes(endpoint.hostname) && Number(endpoint.port) === port)
  socket = new WebSocket(endpoint)
  await new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(Error("WebView2 WebSocket did not open")), 6_000)
    socket.addEventListener("open", () => { clearTimeout(timer); ok() }, { once: true })
    socket.addEventListener("error", () => { clearTimeout(timer); fail(Error("WebView2 WebSocket failed")) }, { once: true })
  })
  let serial = 0
  const pending = new Map()
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data))
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id)
    clearTimeout(request.timer)
    if (message.error) request.fail(Error("WebView2 evaluation command failed"))
    else request.ok(message.result)
  })
  return async (fn, ...args) => {
    const answer = await new Promise((ok, fail) => {
      const id = ++serial
      const timer = setTimeout(() => { pending.delete(id); fail(Error("WebView2 observation timed out")) }, 6_000)
      pending.set(id, { ok, fail, timer })
      socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: {
        expression: `(${fn})(${args.map((item) => JSON.stringify(item)).join(",")})`,
        returnByValue: true, awaitPromise: true,
      } }))
    })
    assert(!answer.exceptionDetails, "WebView2 observation failed")
    return answer.result.value
  }
}


const processProbe = `
import json
import os
import sys
import psutil

operation, root_pid, target = sys.argv[1:]
root_pid = int(root_pid)
root = psutil.Process(root_pid)
if operation == "listener":
    matches = [item for item in psutil.net_connections(kind="tcp")
               if item.status == psutil.CONN_LISTEN and item.laddr.port == int(target)]
    for item in matches:
        assert item.laddr.ip in ("127.0.0.1", "::1") and item.pid, "Invalid WebView2 bind"
        peer = psutil.Process(item.pid)
        assert peer.name().casefold() == "msedgewebview2.exe", "Unexpected listener process"
        assert any(p.pid == root_pid for p in peer.parents()), "Listener outside app tree"
    print(json.dumps({"loopback": True} if matches else None))
elif operation == "cli":
    found = []
    for child in root.children(recursive=True):
        try:
            if os.path.normcase(child.exe()) != os.path.normcase(target):
                continue
            args = child.cmdline()[1:]
            if "--session-dir" in args:
                found.append({"pid": child.pid, "args": args,
                              "ancestorPids": [p.pid for p in child.parents()]})
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue
    print(json.dumps(found))
else:
    raise ValueError("Invalid probe")
`
function observeProcess(operation, target) {
  const result = execFileSync("python", ["-c", processProbe, operation, String(app.pid), String(target)],
    { encoding: "utf8", env, timeout: 12_000 })
  return JSON.parse(result)
}
const cliChildren = () => observeProcess("cli", fixture)

try {
  await prepareFixture()
  stage = "isolated native WebView2 startup"
  const observe = await launch()
  const bootstrap = await until("app mounted", () => observe(async () => {
    if (!document.querySelector(".app-shell") || !window.__TAURI_INTERNALS__?.invoke) return null
    const info = await window.__TAURI_INTERNALS__.invoke("bootstrap", {})
    return { bin: info.settings?.ompExecutable, sessions: info.settings?.sessionRoot,
      platform: info.runtime?.platform, ua: navigator.userAgent }
  }))
  assert.equal(bootstrap.platform, "windows")
  assert.match(bootstrap.ua, /Windows NT/)
  assert(same(bootstrap.bin, fixture) && same(bootstrap.sessions, sessions), "Unexpected fixture paths")
  const click = async (target, label = null) => until(label ?? target, () => observe((selector, text) => {
    const found = [...document.querySelectorAll(selector)].find(e =>
      !e.disabled && e.getClientRects().length && (!text || e.textContent.trim() === text))
    if (!found) return false
    found.click()
    return true
  }, target, label))
  stage = "bounded transcript and full size"
  await click(".session-transcript")
  await until("bounded transcript", () => observe(() => !!document.querySelector(".transcript-panel .transcript-page-launch")))
  await click(".transcript-panel details.session-details:not(.transcript-resume-model) > summary")
  const size = await until("file size in Session Details", () => observe(() => {
    const label = [...document.querySelectorAll(".transcript-panel .session-details[open] dt")]
      .find(node => node.textContent.trim() === "History file size at load")
    return label?.nextElementSibling?.textContent.trim()
  }))
  assert.equal(size, fixtureHistory.expectedSize)
  await click('.transcript-panel button[title="Close"],.transcript-panel button[aria-label="Close"]')
  await until("transcript closed", () => observe(() => !document.querySelector(".transcript-panel")))
  report.checks.transcript = { fullBytes: fixtureHistory.bytes, displayed: size, clipped: true }
  stage = "resource history disclosure stays expanded"
  await click(".resource-health-trigger")
  await until("system sample and inventory loaded", () => observe(() =>
    Boolean(document.querySelector(".resource-panel .resource-session-storage") &&
      document.querySelector(".resource-panel meter"))))
  await click(".resource-session-storage > summary")
  const inventory = await until("expanded history size", () => observe(() => {
    const d = document.querySelector(".resource-session-storage[open]")
    if (!d) return null
    window.__proofInventory = d
    return d.textContent
  }))
  assert.ok(inventory.includes(fixtureHistory.expectedSize))
  // Hold just this one application measurement fetch, then return a synthetic native-contract error.
  await observe(() => {
    const core = window.__TAURI_INTERNALS__
    const target = new URL(core.convertFileSrc("sample_resource_health", "ipc")).href
    const fetchOriginal = window.fetch
    const proof = { count: 0 }
    window.__proofResource = proof
    window.fetch = function(input, options) {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url
      if (url !== target || options?.method !== "POST") return Reflect.apply(fetchOriginal, this, [input, options])
      proof.count += 1
      return new Promise(resolve => {
        proof.fail = () => resolve(new Response(JSON.stringify("Synthetic resource measurement failure"), {
          headers: { "Content-Type": "application/json", "Tauri-Response": "error" },
        }))
      })
    }
    proof.restore = () => { window.fetch = fetchOriginal }
    return true
  })
  await click(".resource-panel button", "Refresh measurements")
  const loading = await until("refresh in flight", () => observe(() => {
    const d = document.querySelector(".resource-session-storage")
    if (!window.__proofResource?.fail) return null
    return { retained: d === window.__proofInventory && d.open,
      oldMeter: Boolean(document.querySelector(".resource-panel meter")), requests: window.__proofResource.count }
  }))
  assert.deepEqual(loading, { retained: true, oldMeter: false, requests: 1 })
  await observe(() => { window.__proofResource.fail(); return true })
  const failure = await until("resource error rendered", () => observe(() => {
    const error = document.querySelector(".resource-panel .resource-error")
    if (!error) return null
    const d = document.querySelector(".resource-session-storage")
    return { retained: d === window.__proofInventory && d.open,
      oldMeter: Boolean(document.querySelector(".resource-panel meter")), message: error.textContent.trim() }
  }))
  assert.deepEqual(failure, { retained: true, oldMeter: false, message: "Synthetic resource measurement failure" })
  await observe(() => { window.__proofResource.restore(); return true })
  await click(".resource-panel button", "Refresh measurements")
  await until("fresh real resource measurement", () => observe(() => {
    const d = document.querySelector(".resource-session-storage")
    return d === window.__proofInventory && d.open && Boolean(document.querySelector(".resource-panel meter"))
  }))
  assert.equal(cliChildren().length, 0)
  await assert.rejects(access(join(dirname(fixture), "unexpected-513-terminal.txt")), { code: "ENOENT" })
  assert.equal(hash(await readFile(fixtureHistory.file)), fixtureHistory.digest, "Test history changed")
  const histories = (await readdir(sessions, { recursive: true })).filter(file => file.endsWith(".jsonl"))
  assert.equal(histories.length, 1, "Test unexpectedly created additional history")
  report.checks.resources = { nativeSnapshot: true, mockRefreshRequests: loading.requests, mockedMeasurementFailure: true,
    recoveryNative: true, disclosureRetained: true, oldMetricsHidden: true, noPty: true, historyUnchanged: true }
  console.log("PASS native WebView2 clipped transcript size and Resources refresh/error/recovery")
  report.status = "PASS"
  stage = "complete"
} catch (error) {
  report.error = error.message.replaceAll(root, "<profile>").replaceAll(fixture, "<cli>")
  console.error(stage + ": " + report.error)
  process.exitCode = 1
} finally {
  report.stage = stage
  socket?.close()
  if (app?.pid && app.exitCode === null) {
    try { execFileSync("taskkill.exe", ["/PID", String(app.pid), "/T", "/F"], { env, stdio: "ignore", timeout: 5000 }) }
    catch { app.kill() }
  }
  await proof("result.json", report)
}
