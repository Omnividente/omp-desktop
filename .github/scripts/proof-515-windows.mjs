import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

assert.equal(process.platform, "win32")
assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted")
assert.equal(process.env.GITHUB_ACTIONS, "true")
const host = "127.0.0.1"
const runner = process.env.RUNNER_TEMP
const evidence = join(runner, "omp-515-windows-evidence")
const root = await mkdtemp(join(runner, "omp-515-windows-profile-"))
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
  report.cli = { sha256: process.env.PROOF_CLI_SHA, version: "19.6.0" }
  await writeFile(join(agent, "models.yml"), `providers:
  openai-codex:
    baseUrl: http://127.0.0.1:1/v1
    api: openai-codex-responses
    auth: none
    models:
      - id: gpt-6.3-astra
        name: Amber
        contextWindow: 80000
        maxTokens: 5000
        reasoning: true
        thinking:
          mode: effort
          efforts: [low, medium, max, persistent]
          defaultLevel: medium
  fixture:
    baseUrl: http://127.0.0.1:1/v1
    api: openai-completions
    auth: none
    models:
      - id: blue
        name: Blue
        contextWindow: 80000
        maxTokens: 5000
        reasoning: true
        thinking:
          mode: effort
          efforts: [low, medium, max]
          defaultLevel: medium
        compat:
          thinkingFormat: openai
          supportsReasoningEffort: true
`, { flag: "wx" })
  await writeFile(join(agent, "config.yml"), `startup:
  setupWizard: false
  checkUpdate: false
auth:
  encrypt: false
compaction:
  enabled: false
offline: true
modelRoles:
  default: openai-codex/gpt-6.3-astra
defaultThinkingLevel: medium
`, { flag: "wx" })
  const cliEnv = { ...env, PI_CODING_AGENT_DIR: agent, OMP_OFFLINE: "1" }
  const version = execFileSync(fixture, ["--version"], { cwd: project, env: cliEnv, timeout: 15_000, encoding: "utf8" }).trim()
  assert.match(version, /\b19\.6\.0\b/)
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
const argValue = (args, name) => args[args.indexOf(name) + 1]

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
  const button = async (container, label, prefix = false) => until(label, () => observe((scope, name, starts) => {
    const target = [...document.querySelectorAll(scope + " button")].find((item) => {
      const current = item.textContent.trim()
      return !item.disabled && item.getClientRects().length && (starts ? current.startsWith(name) : current === name)
    })
    if (!target) return false
    target.click()
    return true
  }, container, label, prefix))
  const setField = async (scope, label, value, input) => until("editable " + label, () => observe((where, name, chosen, isInput) => {
    const root = document.querySelector(where)
    const field = [...(root?.querySelectorAll("label") ?? [])]
      .find((item) => item.querySelector("span")?.textContent.trim() === name)
      ?.querySelector(isInput ? "input" : "select")
    if (!field || field.disabled || (!isInput && ![...field.options].some(o => o.value === chosen && !o.disabled))) return false
    const proto = isInput ? HTMLInputElement.prototype : HTMLSelectElement.prototype
    Object.getOwnPropertyDescriptor(proto, "value").set.call(field, chosen)
    field.dispatchEvent(new Event(isInput ? "input" : "change", { bubbles: true }))
    return true
  }, scope, label, value, input))
  const managed = () => observe(async () => {
    const snapshot = await window.__TAURI_INTERNALS__.invoke("sample_resource_health", { workspacePath: null })
    return snapshot.processes.filter(p => p.source === "omp").map(p => ({
      terminalId: p.terminalId, processId: p.processId,
    }))
  })
  const form = ".project-preset-form"
  stage = "preset save and reopen"
  await button(".project-preset-actions", "Launch preset")
  await setField(form, "Name", "Windows synthetic preset", true)
  await setField(form, "Model", "fixture/blue", false)
  const unsupported = await observe((scope) => [...document.querySelectorAll(scope + " select option")]
    .some((option) => option.value === "persistent" && !option.disabled), form)
  assert.equal(unsupported, false, "Non-advertised level exposed on Blue")
  await setField(form, "Model", "openai-codex/gpt-6.3-astra", false)
  await setField(form, "Reasoning", "persistent", false)
  await button(form, "Save")
  await until("preset closed after save", () => observe((scope) => !document.querySelector(scope), form))
  assert.deepEqual(await managed(), [], "Saving unexpectedly registered a PTY")
  assert.equal(cliChildren().length, 0, "Saving unexpectedly launched a CLI")
  await button(".project-preset-actions", "Launch preset")
  const restored = await until("saved preset", () => observe((scope) => {
    const editor = document.querySelector(scope)
    if (!editor) return null
    const fields = Object.fromEntries([...editor.querySelectorAll("label")].map((label) => [
      label.querySelector("span")?.textContent.trim(), label.querySelector("input,select")?.value,
    ]))
    return fields.Name === "Windows synthetic preset" ? fields : null
  }, form))
  assert.equal(restored["Preset to edit"], "Windows synthetic preset")
  assert.equal(restored.Model, "openai-codex/gpt-6.3-astra")
  assert.equal(restored.Reasoning, "persistent")
  await button(form, "Cancel")
  report.checks.preset = { onlyAdvertised: true, persisted: true, noPtyOnSave: true }
  stage = "launch sole native PTY with requested reasoning"
  await button(".project-preset-actions", "Launch: Windows synthetic preset", true)
  const pty = await until("one official CLI PTY", () => {
    const list = cliChildren()
    return list.find(item => !list.some(other => item.ancestorPids.includes(other.pid)))
  }, 50_000)
  assert.ok(pty.args.includes("--model") && pty.args.includes("--thinking"))
  assert.equal(argValue(pty.args, "--model"), "openai-codex/gpt-6.3-astra")
  assert.equal(argValue(pty.args, "--thinking"), "persistent")
  const officialFooter = await until("real CLI reasoning footer", () => observe(() => {
    const rows = document.querySelector(".terminal-view.is-active .xterm-rows")
    return Boolean(rows && /∞[ \u00a0]*Amber|Amber[^\r\n]*persistent/i.test(rows.textContent ?? ""))
  }), 50_000)
  assert(officialFooter)
  const registered = await managed()
  const after = cliChildren()
  report.checks.processObservation = { registered, observed: after.map(candidate => ({
    pid: candidate.pid, ancestorPids: candidate.ancestorPids,
  })) }
  assert.equal(registered.length, 1, "Expected exactly one registered terminal")
  assert.ok(registered[0].terminalId)
  assert.equal(registered[0].processId, pty.pid, "Desktop terminal root changed")
  assert.ok(after.some(p => p.pid === pty.pid), "Terminal root exited unexpectedly")
  assert.ok(after.every(p => p.pid === pty.pid || p.ancestorPids.includes(pty.pid)),
    "OMP process outside the one registered terminal tree")
  const history = (await readdir(sessions, { recursive: true })).filter(file => file.endsWith(".jsonl"))
  assert(history.length <= 1, "Unexpected second history")
  for (const relativePath of history) {
    const records = (await readFile(join(sessions, relativePath), "utf8")).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)
    assert(records.every(record => ["session","title","title_change","model_change","thinking_level_change","custom"].includes(record.type)), "Read-only startup wrote conversation content")
  }
  report.checks.launch = { onePty: true, explicitModelWithoutSuffix: true, explicitThinking: "persistent",
    officialCliFooter: true, noConversationWritten: true }
  console.log("PASS native WebView2 create/reopen preset and exact official CLI isolated PTY")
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
