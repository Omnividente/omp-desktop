import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { access, copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { dirname, join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

assert.equal(process.platform, "win32")
assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted")
assert.equal(process.env.GITHUB_ACTIONS, "true")
const host = "127.0.0.1"
const runner = process.env.RUNNER_TEMP
const evidence = join(runner, "omp-516-windows-evidence")
const root = await mkdtemp(join(runner, "omp-516-windows-profile-"))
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
let app, socket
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
  stage = "one real managed Windows PTY"
  await click("button", "New session")
  await until("synthetic terminal started", () => observe(() =>
    document.querySelector(".terminal-view.is-active .xterm-rows")?.textContent.includes("memory-proof-ready")))
  const cli = await until("one CLI process", () => {
    const found = cliChildren()
    assert.ok(found.length <= 1, "Duplicate synthetic PTY")
    return found[0]
  })
  const terminalId = await until("one registered terminal", () => observe(async () => {
    const sample = await window.__TAURI_INTERNALS__.invoke("sample_resource_health", { workspacePath: null })
    const found = sample.processes.filter(item => item.source === "omp")
    if (found.length !== 1) return null
    return { pid: found[0].processId, id: found[0].terminalId }
  }))
  assert.equal(terminalId.pid, cli.pid)
  assert.ok(terminalId.id)
  await click(".resource-health-trigger")
  const memoryButton = 'button[aria-label^="Process memory:"]'
  const refresh = () => click(".resource-panel button", "Refresh measurements")
  const oldDetail = () => observe(() => {
    return Boolean(document.querySelector(".resource-working-set"))
  })
  stage = "refresh the application snapshot after the PTY starts"
  await refresh()
  const resourcesState = (selector, id) => observe((choice, terminal) => {
    const rows = [...document.querySelectorAll(".resource-panel .resource-process")]
    const target = rows.find(row => row.querySelector(".resource-process-identity")?.textContent.includes(terminal))
    return {
      lang: document.documentElement.lang,
      rowCount: rows.length,
      knownTerminalRow: Boolean(target),
      liveTab: Boolean(target?.querySelector(".resource-process-tab")),
      button: Boolean(target?.querySelector(choice)),
      resourceTitle: document.querySelector("#resource-health-title")?.textContent,
      resourceStatus: document.querySelector(".resource-summary")?.textContent.trim(),
    }
  }, selector, id)
  try {
    await until("Resources PID available after refresh", async () =>
      (await resourcesState(memoryButton, terminalId.id)).button)
  } catch (error) {
    report.checks.admission = await resourcesState(memoryButton, terminalId.id)
    console.error("Resources diagnostic: " + JSON.stringify(report.checks.admission))
    throw error
  }
  report.checks.admission = await resourcesState(memoryButton, terminalId.id)

  // Pass through to the real Rust command. Hold only its second completed response.
  await observe(() => {
    const core = window.__TAURI_INTERNALS__
    const target = new URL(core.convertFileSrc("sample_terminal_working_set", "ipc")).href
    const fetchOriginal = window.fetch
    const resourceTarget = new URL(core.convertFileSrc("sample_resource_health", "ipc")).href
    const state = { count: 0, resources: 0, release: null }
    window.__proofMemory = state
    window.fetch = function(input, options) {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url
      if (url === resourceTarget && options?.method === "POST") {
        return Reflect.apply(fetchOriginal, this, [input, options]).then(response => {
          if (response.headers.get("Tauri-Response") === "ok") state.resources += 1
          return response
        })
      }
      if (url !== target || options?.method !== "POST") return Reflect.apply(fetchOriginal, this, [input, options])
      const count = ++state.count
      const request = Reflect.apply(fetchOriginal, this, [input, options])
      if (count !== 2) return request
      return request.then(response => new Promise(resolve => {
        state.realResponseSucceeded = response.headers.get("Tauri-Response") === "ok"
        state.release = () => resolve(response)
      }))
    }
    state.restore = () => { window.fetch = fetchOriginal }
    return true
  })
  const manualRequests = () => observe(() => window.__proofMemory.count)
  const realReading = () => observe((pid) =>
    [...document.querySelectorAll(".resource-working-set li")].some(row => row.textContent.includes("PID " + pid)), cli.pid)
  const newSnapshot = (count) => until("fresh Resources row", () => observe((selector, expected) =>
    window.__proofMemory.resources >= expected && Boolean(document.querySelector(selector)), memoryButton, count))
  stage = "refresh clears completed manual memory"
  await click(memoryButton)
  await until("native working set visible", realReading)
  assert.equal(await manualRequests(), 1)
  await refresh()
  await newSnapshot(1)
  assert.equal(await oldDetail(), false, "Old reading reappeared after refresh")
  assert.equal(await manualRequests(), 1, "Refresh requested terminal memory automatically")

  stage = "refresh invalidates an in-flight reply for the same PID"
  await click(memoryButton)
  await until("real reply held", () => observe(() => Boolean(window.__proofMemory.release)))
  assert.equal(await observe(() => window.__proofMemory.realResponseSucceeded), true)
  assert.equal(await manualRequests(), 2)
  await refresh()
  await newSnapshot(2)
  assert.equal(await oldDetail(), false, "Invalidated in-flight lookup displayed")
  assert.equal(await observe(selector => document.querySelector(selector).disabled, memoryButton), true)
  await observe(selector => { document.querySelector(selector).click(); return true }, memoryButton)
  assert.equal(await manualRequests(), 2, "Duplicate memory call while earlier reading still pending")
  await observe(() => { window.__proofMemory.release(); return true })
  await until("manual button usable again", () => observe(selector => !document.querySelector(selector)?.disabled, memoryButton))
  assert.equal(await oldDetail(), false, "Late old reply repopulated terminal memory")
  assert.deepEqual(cliChildren().map(item => item.pid), [cli.pid], "Terminal PID changed during Resources refresh")
  await click(memoryButton)
  await until("new explicit native sample", realReading)
  assert.equal(await manualRequests(), 3)
  await observe(() => { window.__proofMemory.restore(); return true })
  report.checks.memory = { samePid: true, completedSampleCleared: true, heldNativeResponseDiscarded: true,
    explicitFreshNativeSample: true, manualRequests: 3, automaticRequests: 0 }
  console.log("PASS native WebView2 Windows memory refresh with real working-set queries and the same PTY")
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
