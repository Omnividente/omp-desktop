import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { basename, dirname, join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"

assert.equal(process.platform, "win32")
assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted")
assert.equal(process.env.GITHUB_ACTIONS, "true")
const host = "127.0.0.1"
const runner = process.env.RUNNER_TEMP
const evidence = join(runner, "terminal-514-evidence")
const root = await mkdtemp(join(runner, "terminal-514-profile-"))
await mkdir(evidence)
const report = {
  status: "FAIL",
  application: { commit: process.env.PROOF_APP_SHA, tree: process.env.PROOF_APP_TREE },
  harness: process.env.GITHUB_SHA,
  platform: "Windows Server 2022 / WebView2",
  gestures: {},
}
const allowedEnvironment = /^(SystemRoot|WINDIR|SystemDrive|COMSPEC|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|HOMEDRIVE|HOMEPATH|ProgramFiles(?:\(x86\))?|ProgramW6432|ProgramData|PUBLIC|USERNAME|USERDOMAIN|COMPUTERNAME|OS|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|PATH|PATHEXT)$/i
const env = Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => allowedEnvironment.test(key))
  .map(([key, value]) => [key.toUpperCase(), value]))
const powershell = join(env.SYSTEMROOT, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
const ps = (body, extra = {}) => execFileSync(powershell, [
  "-NoProfile", "-NonInteractive", "-STA", "-Command",
  "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); " + body,
], { encoding: "utf8", env: { ...env, ...extra }, timeout: 15_000 }).trim()
const fixture = join(root, "omp-fixture.exe")
const received = join(root, "stdin.bin")
const exe = join(root, "omp-desktop.exe")
const project = join(root, "Synthetic project")
const sessions = join(root, "sessions")
const exportsDir = join(root, "exports")
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex")
const proof = (name, data) => writeFile(join(evidence, name), JSON.stringify(data, null, 2) + "\n", { flag: "wx" })
let app, driver, peer, socket, native
let mouseHeld = false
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
  const folders = JSON.parse(ps(`[pscustomobject]@{
    roaming=[Environment]::GetFolderPath('ApplicationData'); local=[Environment]::GetFolderPath('LocalApplicationData');
    home=[Environment]::GetFolderPath('UserProfile'); interactive=[Environment]::UserInteractive;
    session=(Get-Process -Id $PID).SessionId
  } | ConvertTo-Json -Compress`))
  assert(folders.interactive && folders.session > 0 && same(folders.roaming, env.APPDATA) &&
    same(folders.local, env.LOCALAPPDATA) && same(folders.home, env.USERPROFILE), "Interactive VM profile required")
  const config = join(folders.roaming, "com.ompdesk.desktop")
  const omp = join(folders.home, ".omp")
  for (const directory of [config, join(folders.local, "com.ompdesk.desktop"), omp]) {
    await assert.rejects(access(directory), { code: "ENOENT" }, "Test account already has app or runtime data")
  }
  await Promise.all([project, sessions, exportsDir, config, join(omp, "agent")].map((directory) => mkdir(directory, { recursive: true })))
  const fixtureSource = join(root, "Fixture.cs")
  await writeFile(fixtureSource, `
using System;
using System.IO;
using System.Runtime.InteropServices;
class Fixture {
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetConsoleMode(IntPtr handle, out uint mode);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetConsoleMode(IntPtr handle, uint mode);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool ReadFile(IntPtr handle, byte[] bytes, uint length, out uint read, IntPtr overlapped);
  static int Main(string[] args) {
    if (args.Length == 1 && (args[0] == "--version" || args[0] == "-v")) { Console.WriteLine("19.5.1"); return 0; }
    if (String.IsNullOrEmpty(Environment.GetEnvironmentVariable("TERM_SESSION_ID"))) { Console.WriteLine("[]"); return 0; }
    IntPtr input = GetStdHandle(-10);
    uint mode;
    if (!GetConsoleMode(input, out mode) || !SetConsoleMode(input, (mode & ~7u) | 0x0200u)) return 45;
    string path = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "stdin.bin");
    using (var sink = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.Read)) {
      for (int i = 0; i < 4200; i++) Console.WriteLine("TerminalSmoke-" + i.ToString("D4") + " abcdefghijklmnopqrstuvwxyz");
      Console.Write("TerminalReady> ");
      var bytes = new byte[512];
      uint read;
      while (ReadFile(input, bytes, (uint)bytes.Length, out read, IntPtr.Zero) && read > 0) {
        sink.Write(bytes, 0, (int)read);
        sink.Flush();
      }
    }
    return 0;
  }
}
`, { flag: "wx" })
  const csc = join(env.SYSTEMROOT, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe")
  execFileSync(csc, ["/nologo", "/target:exe", "/out:" + fixture, fixtureSource], { env, stdio: "inherit" })
  assert.equal(execFileSync(fixture, ["--version"], { env, encoding: "utf8" }).trim(), "19.5.1")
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
      PI_CODING_AGENT_DIR: join(env.USERPROFILE, ".omp", "agent"),
      WEBVIEW2_USER_DATA_FOLDER: join(root, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    },
  })
  assert(app.pid, "Desktop process did not start")
  report.application.pid = app.pid
  await until("owned WebView2 listener", () => ps(`
    $listeners=@(Get-NetTCPConnection -State Listen -LocalPort ([int]$env:PROOF_PORT) -ErrorAction SilentlyContinue)
    if (!$listeners.Count) {return}
    foreach ($row in $listeners) {
      if ($row.LocalAddress -notin @('127.0.0.1','::1')) {throw 'Debugger not loopback'}
      $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$row.OwningProcess)
      if ($p.Name -ne 'msedgewebview2.exe') {throw 'Listener is not WebView2'}
      for ($n=0; $p -and $p.ProcessId -ne [int]$env:PROOF_PID -and $n -lt 20; $n++) {
        $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$p.ParentProcessId)
      }
      if (!$p -or $p.ProcessId -ne [int]$env:PROOF_PID) {throw 'Listener outside owned process tree'}
    }
    'owned'
  `, { PROOF_PORT: String(port), PROOF_PID: String(app.pid) }) === "owned", 90_000)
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

function nativeDriver() {
  const helper = join(dirname(fileURLToPath(import.meta.url)), "proof-514-windows.py")
  driver = spawn("python", ["-u", helper, String(app.pid), exe], { stdio: ["pipe", "pipe", "inherit"] })
  const lines = createInterface({ input: driver.stdout })[Symbol.asyncIterator]()
  return async (op, args = {}) => {
    driver.stdin.write(JSON.stringify({ op, ...args }) + "\n")
    let timer
    try {
      const item = await Promise.race([lines.next(), new Promise((_, fail) => {
        timer = setTimeout(() => fail(Error(`Native operation timed out: ${op}`)), 48_000)
      })])
      assert(!item.done, "Native input driver exited")
      const response = JSON.parse(item.value)
      assert(response.ok, `${op}: ${response.error}`)
      return response.value
    } finally { clearTimeout(timer) }
  }
}

try {
  await prepareFixture()
  stage = "native WebView2 and profile admission"
  const observe = await launch()
  native = nativeDriver()
  const nativeWindow = await native("prepare")
  assert.equal(nativeWindow.pid, app.pid)
  const bridge = await until("mounted native Desktop", () => observe(() => {
    if (!document.querySelector(".app-shell") || typeof window.__TAURI_INTERNALS__?.invoke !== "function") return null
    return { width: innerWidth, height: innerHeight, ratio: devicePixelRatio, ua: navigator.userAgent }
  }))
  assert.match(bridge.ua, /Windows NT/)
  const { ratio } = bridge
  assert(Math.abs(bridge.width * ratio - nativeWindow.width) <= 4 && Math.abs(bridge.height * ratio - nativeWindow.height) <= 4, "WebView and Win32 coordinates disagree")
  report.application.hwnd = nativeWindow.hwnd
  report.application.profileIsolated = true
  console.log("Windows stand ready: owned WebView2, native HWND and synthetic profile")

  const pointFor = (selector, disabled, text) => observe((s, d, t) => {
    const option = [...document.querySelectorAll(s)].find((element) => {
      if (Boolean(element.disabled) !== d || (t && element.textContent.trim() !== t)) return false
      const { x, y, width, height } = element.getBoundingClientRect()
      return width > 0 && height > 0 && element.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    })
    if (!option) return null
    const { x, y, width, height } = option.getBoundingClientRect()
    return { point: [x + width / 2, y + height / 2], label: option.getAttribute("aria-label") || option.title || option.textContent.trim() }
  }, selector, disabled, text)
  const click = async (target, text = null) => {
    const { point } = await until(target, () => pointFor(target, false, text))
    await native("click", { point, ratio })
  }
  const move = (point) => native("move", { point, ratio })
  const press = async (point) => { await native("press", { point, ratio }); mouseHeld = true }
  const release = async (point) => { await native("release", { point, ratio }); mouseHeld = false }
  const screen = ".terminal-view.is-active .xterm-screen"
  const readRows = () => observe((selector) => {
    const box = document.querySelector(selector)?.getBoundingClientRect()
    if (!box || box.width <= 100 || box.height <= 120) return null
    const [left, top, right, bottom] = [box.left, box.top, box.right, box.bottom]
    const rows = [...document.querySelectorAll(`${selector} .xterm-rows > div`)].map((row) => {
      const bounds = row.getBoundingClientRect()
      return { text: row.textContent.trimEnd(), y: bounds.top + bounds.height / 2 }
    })
    const outside = document.querySelector(".terminal-view.is-active .terminal-host")?.getBoundingClientRect()
    return { left, top, right, bottom, rows, host: { top: outside.top, bottom: outside.bottom } }
  }, screen)
  const top = async () => Number((await readRows())?.rows[0]?.text.match(/^TerminalSmoke-(\d{4})/)?.[1] ?? NaN)
  const steady = async (label) => {
    const samples = []
    for (let n = 0; n < 5; n++) {
      samples.push(await top())
      await sleep(160)
    }
    assert(samples.every(Number.isFinite) && samples.every((value) => value === samples[0]), `${label}: viewport kept scrolling: ${samples}`)
    return samples[0]
  }
  const interpolate = async (from, to) => {
    for (let n = 1; n <= 8; n++) {
      await move(from.map((coordinate, axis) => coordinate + (to[axis] - coordinate) * n / 8))
      await sleep(24)
    }
  }
  const focusInTerminal = () => observe(() => document.hasFocus() && document.activeElement?.matches(".xterm-helper-textarea"))

  stage = "synthetic PTY"
  // Own both windows before testing Alt+Tab, then restore the app as foreground.
  peer = spawn(join(env.SYSTEMROOT, "System32", "notepad.exe"), [], { env, stdio: "ignore", windowsHide: false })
  assert(peer.pid, "Auxiliary Notepad did not start")
  const peerWindow = await native("focus", { pid: peer.pid })
  await native("focus")
  await click("button:enabled", "New session")
  await until("rendered 4,200 rows and live prompt", async () => (await readRows())?.rows.some((row) => row.text.startsWith("TerminalReady>")), 30_000)
  await access(received)
  assert.equal((await readFile(received)).length, 0)

  stage = "release over a disabled real button"
  const initial = await readRows()
  const bottomRow = await top()
  assert(Number.isFinite(bottomRow), "Initial terminal row is unknown")
  await native("wheel", { point: [initial.left + 110, initial.top + 140], ratio, delta: 720 })
  await until("history above the bottom", async () => (await top()) <= bottomRow - 5)
  const anchor = await steady("initial scrollback")
  const disabled = await until("visible disabled toolbar button", () => pointFor(".close-successful-tabs:disabled, .terminal-tabs-arrow:disabled", true, null))
  let layout = await readRows()
  assert(disabled.point[1] < layout.host.top, "Disabled control is not above the terminal")
  const dragStart = [layout.left + 80, layout.top + 125]
  await press(dragStart)
  await interpolate(dragStart, disabled.point)
  const whileHeld = await until("intentional scroll during a held selection", async () => {
    const row = await top()
    return Number.isFinite(row) && row < anchor ? row : null
  }, 4_000)
  await release(disabled.point)
  const released = await steady("disabled control release")
  await move([layout.left + 100, layout.bottom - 5])
  assert.equal(await steady("pointer motion after disabled control release"), released)
  report.gestures.disabledRelease = { button: disabled.label, before: anchor, whileHeld, after: released, motionAfterRelease: 0 }
  await native("screenshot", { name: "01-disabled-release" })
  console.log("PASS release over disabled toolbar button")

  stage = "Alt+Tab while dragging"
  layout = await readRows()
  const altTabStart = [layout.left + 90, layout.top + 150]
  await press(altTabStart)
  await interpolate(altTabStart, [layout.left + 120, layout.top - 13])
  await until("active selection scrolling before Alt+Tab", async () => {
    const row = await top()
    return Number.isFinite(row) && row < released ? row : null
  }, 4_000)
  const out = await native("switch", { from: nativeWindow.hwnd, to: peerWindow.hwnd, held: true })
  await until("WebView focus lost", async () => !(await observe(() => document.hasFocus())))
  await native("release-peer", { hwnd: peerWindow.hwnd })
  mouseHeld = false
  const back = await native("switch", { from: peerWindow.hwnd, to: nativeWindow.hwnd, held: false })
  await until("WebView focus restored", () => observe(() => document.hasFocus()))
  const returned = await steady("after Alt+Tab")
  await move([layout.left + 100, layout.bottom - 6])
  assert.equal(await steady("pointer motion after Alt+Tab"), returned)
  report.gestures.altTab = { awayPid: out.foregroundPid, appPid: back.foregroundPid, buttonHeld: out.buttonHeld, rowAfterReturn: returned, motionAfterReturn: 0 }
  await native("screenshot", { name: "02-alt-tab-return" })
  console.log("PASS Alt+Tab with mouse held")

  stage = "copy selected terminal text"
  layout = await readRows()
  const row = layout.rows.slice(3).find(({ text }) => /^TerminalSmoke-\d{4} abcdefghijklmnopqrstuvwxyz$/.test(text))
  assert(row, "Full synthetic line not visible for copying")
  const copyFrom = [layout.left + 2, row.y]
  const copyTo = [layout.right - 45, row.y]
  await native("clipboard", { value: "terminal-proof-before-copy" })
  await press(copyFrom)
  await interpolate(copyFrom, copyTo)
  await release(copyTo)
  await until("terminal keyboard focus", focusInTerminal)
  await native("key", { key: "^c" })
  const copied = await until("native clipboard to contain the selection", async () => {
    const data = await native("clipboard")
    return data && data !== "terminal-proof-before-copy" && data
  })
  assert.equal(copied, row.text, "Ordinary copy did not contain the selected line")
  assert.equal((await readFile(received)).length, 0, "Copy sent terminal input")
  report.gestures.copy = { exactSelection: true, characters: copied.length, ptyBytes: 0 }
  await native("screenshot", { name: "03-selection-copy" })
  console.log("PASS native Ctrl+C clipboard")

  stage = "Alt gesture released outside the terminal"
  await click(".terminal-view.is-active .terminal-scroll-bottom")
  await until("live prompt in the viewport", async () => (await readRows())?.rows.some((item) => item.text.startsWith("TerminalReady>")))
  layout = await readRows()
  const prompt = layout.rows.find((item) => item.text.startsWith("TerminalReady>"))
  const gestureFrom = [layout.left + 36, prompt.y]
  const outside = [gestureFrom[0], layout.host.top - 7]
  assert(outside[1] < layout.host.top && outside[1] > 0)
  // Validate that the PTY recorder sees real keyboard input before testing silence.
  await native("click", { point: [layout.left + 180, prompt.y], ratio })
  await until("live PTY keyboard focus", focusInTerminal)
  await native("key", { key: "k" })
  await until("positive PTY input recording", async () => (await readFile(received)).length > 0)
  const priorInput = await readFile(received)
  assert.deepEqual(priorInput, Buffer.from("k"))
  await native("alt-release", { start: gestureFrom, end: outside, ratio })
  await sleep(700)
  assert.deepEqual(await readFile(received), priorInput, "Alt release outside produced PTY input")
  const menuOpen = await observe(() => Boolean(document.querySelector(".content-action-menu")))
  assert.equal(menuOpen, false, "Alt release opened the terminal selection menu outside the terminal")
  report.gestures.altOutside = { positiveControlBytes: priorInput.length, additionalPtyBytes: 0 }
  await native("screenshot", { name: "04-alt-outside" })
  console.log("PASS Alt release outside: PTY received no bytes")

  stage = "native folder dialog and scroll log"
  await click(".terminal-view.is-active .terminal-trace-save")
  const dialog = await native("folder", { dir: exportsDir })
  assert.equal(dialog.ownerPid, app.pid)
  const file = await until("one exported log file", async () => {
    const files = await readdir(exportsDir)
    return files.length === 1 && /^omp-terminal-scroll.*\.json$/.test(files[0]) && files[0]
  })
  const contents = await readFile(join(exportsDir, file))
  const trace = JSON.parse(contents)
  assert.deepEqual(Object.keys(trace).sort(), ["intervalMs", "samples", "version"])
  assert.equal(trace.version, 1)
  assert.equal(trace.intervalMs, 250)
  assert(Array.isArray(trace.samples) && trace.samples.length > 0 && trace.samples.length <= 240)
  const numbers = ["ageMs", "press", "release", "cancel", "focus", "blur", "wheelUp", "wheelDown", "scrolls", "resizes", "jumps", "writes", "outputBytes", "viewport", "base", "minViewport", "maxViewport", "rows", "cols"]
  const flags = ["alternate", "following"]
  const keys = [...numbers, ...flags].sort()
  for (const sample of trace.samples) {
    assert.deepEqual(Object.keys(sample).sort(), keys)
    for (const key of numbers) assert(Number.isSafeInteger(sample[key]) && sample[key] >= 0)
    for (const key of flags) assert.equal(typeof sample[key], "boolean")
    assert(sample.ageMs < 60_000)
  }
  const total = (key) => trace.samples.reduce((sum, item) => sum + item[key], 0)
  assert(total("press") >= 4 && total("release") >= 1 && total("cancel") >= 2, "Gesture events missing from the exported log")
  report.gestures.export = { dialog, file: basename(file), version: trace.version, intervalMs: trace.intervalMs,
    samples: trace.samples.length, sha256: hash(contents), numericAndBooleanOnly: true,
    press: total("press"), release: total("release"), cancel: total("cancel") }
  await proof("exported-scroll-log.json", trace)
  await native("screenshot", { name: "05-exported-scroll-log" })
  console.log("PASS native folder dialog and numeric scroll log")
  report.status = "PASS"
  stage = "complete"
} catch (error) {
  report.error = error.message
  console.error(stage + ": " + error.message)
  process.exitCode = 1
} finally {
  report.stage = stage
  if (mouseHeld && native && driver.exitCode === null) await native("release-held").catch(() => {})
  socket?.close()
  driver?.kill()
  app?.kill()
  peer?.kill()
  await proof("result.json", report)
}
