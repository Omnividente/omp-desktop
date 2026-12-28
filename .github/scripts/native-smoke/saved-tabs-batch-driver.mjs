import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { exactOneCallback, failureSnapshot } from "./saved-tabs-batch-callback.mjs"

const H = "ff5a67d6020ded25e6c49de127ac503c659fd9e2", T = "004c8a34a7f35d1ef035364d55397c47d751b101"
const BR = "refs/heads/dot/proof-saved-tabs-batch-r2-linux-once", e = process.env
const { launch, ps, until, windows } = await import(pathToFileURL(join(process.cwd(), "saved-tabs-proof-host.generated.mjs")).href)
assert.ok(e.GITHUB_REPOSITORY === "Omnividente/omp-desktop" && e.GITHUB_ACTIONS === "true" &&
  e.GITHUB_EVENT_NAME === "push" && e.GITHUB_REF === BR && e.GITHUB_RUN_ATTEMPT === "1" &&
  e.RUNNER_ENVIRONMENT === "github-hosted" && e.RUNNER_ARCH === "X64" &&
  !windows && process.platform === "linux" && e.RUNNER_OS === "Linux" && /^:\d+$/.test(e.DISPLAY || ""))
const temp = await realpath(e.RUNNER_TEMP)
const root = await mkdtemp(join(temp, "saved-tabs-batch-")), p = name => join(root, name)
const out = join(temp, "native-evidence"), report = join(out, "saved-tabs-native.json")
const exe = await realpath(join("product", "src-tauri", "target", "debug", windows ? "omp-desktop.exe" : "omp-desktop"))
const hash = data => createHash("sha256").update(data).digest("hex")
const hashFile = async path => {
  const h = createHash("sha256")
  for await (const chunk of createReadStream(path)) h.update(chunk)
  return h.digest("hex")
}
const overlay = JSON.parse(await readFile("saved-tabs-proof-overlay.json", "utf8"))
assert.equal(overlay.source, H)
assert.equal(overlay.tree, T)
assert.equal(overlay.proofOnly, true)
const result = {
  source: H, tree: T, witness: e.GITHUB_SHA, run: e.GITHUB_RUN_ID, attempt: e.GITHUB_RUN_ATTEMPT,
  platform: e.RUNNER_OS, fixture: "actual native embedded product components; restricted synthetic shell, no App, OMP or PTY",
  binarySha256: await hashFile(exe), overlay, status: "running", states: [], measurements: [], screenshots: [],
}
let host, stage = "setup", lastProbe = failureSnapshot(stage, false)
const save = () => writeFile(report, JSON.stringify(result, null, 2) + "\n")
await save()
for (const name of ["home", "tmp", "config", "cache", "data"]) await mkdir(p(name), { mode: 0o700 })
const absent = async path => {
  try { await lstat(path) } catch (error) { if (error.code === "ENOENT") return; throw error }
  throw Error("nonempty fixture location")
}
const pick = windows
  ? ["SystemRoot","WINDIR","COMSPEC","SYSTEMDRIVE","ProgramFiles","ProgramFiles(x86)","ProgramW6432","PATHEXT","PROCESSOR_ARCHITECTURE","USERNAME","USERPROFILE","APPDATA","LOCALAPPDATA","HOMEDRIVE","HOMEPATH"]
  : ["DISPLAY","XAUTHORITY","DBUS_SESSION_BUS_ADDRESS","USER","LOGNAME"]
const proxy = "http://127.0.0.1:1"
const appEnv = {
  ...Object.fromEntries(pick.filter(k => e[k]).map(k => [k, e[k]])),
  PATH: windows ? e.SystemRoot + "\\System32;" + e.SystemRoot : "/usr/bin:/bin",
  HOME: p("home"), TEMP: p("tmp"), TMP: p("tmp"), TMPDIR: p("tmp"),
  PI_CODING_AGENT_DIR: p("no-agent"), CODEX_HOME: p("no-codex"),
  HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, NO_PROXY: "127.0.0.1,localhost",
  OMP_OFFLINE: "1", NO_UPDATE_NOTIFIER: "1",
}
if (windows) {
  const folders = JSON.parse(ps(`
    if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) { throw 'not interactive' }
    [pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData'); Home=[Environment]::GetFolderPath('UserProfile'); Local=[Environment]::GetFolderPath('LocalApplicationData')} | ConvertTo-Json -Compress`))
  assert.equal(folders.Home, e.USERPROFILE)
  assert.equal(folders.Local, e.LOCALAPPDATA)
  assert.equal(folders.Roaming, e.APPDATA)
  // Unique fixture identifier and entirely fresh disposable Windows WebView folder.
  for (const dir of [folders.Roaming, folders.Local]) await absent(join(dir, "com.ompdesk.savedtabsproof"))
} else Object.assign(appEnv, {
  XDG_CONFIG_HOME: p("config"), XDG_DATA_HOME: p("data"), XDG_CACHE_HOME: p("cache"), XDG_RUNTIME_DIR: p("tmp"),
  GDK_BACKEND: "x11", GDK_SCALE: "1", GDK_DPI_SCALE: "1", LANG: "C.UTF-8",
  LIBGL_ALWAYS_SOFTWARE: "1", WEBKIT_DISABLE_DMABUF_RENDERER: "1",
})
const A = "Alpha first exact", L = "Alpha later exact", B = "Bravo same ID", C = "Charlie third", M = "The session history is unavailable or has changed."
const queryState = `(() => {
  const q = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)]
  const proof = window.__savedTabsProof, active = document.activeElement
  if (!proof || !q(".saved-work-tabs")) return false
  const ledger = proof.observe()
  return {
    phase: q("[data-proof-phase]").dataset.proofPhase,
    set: q(".named-work-sets-select").value,
    rows: all(".saved-work-tabs-resume").map(el => ({
      title: el.querySelector("strong").textContent, text: el.textContent, disabled: el.disabled,
    })),
    choices: all(".saved-work-tab-choice").map(el => {
      const input = el.querySelector("input")
      return { title: el.querySelector("strong").textContent, checked: input.checked, focused: active === input }
    }),
    dialog: !!q(".saved-work-chooser"),
    alert: q(".saved-work-chooser [role=alert]")?.textContent || "",
    focused: document.hasFocus() && (active?.id || active?.className || active?.tagName),
    visible: [...all(".saved-work-tabs-resume"), ...all(".saved-work-tab-choice")].every(el => el.getClientRects().length > 0),
    ledger: { writes: ledger.writes, captures: ledger.captures, resumed: ledger.resumed, sameStorage: ledger.sameStorage },
  }
})()`
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)
const rows = (state, expected) => same(state.rows.map(r => r.title), expected)
const choices = (state, expected) => same(state.choices.map(r => r.title), expected)
const focused = (state, name) => typeof state.focused === "string" && state.focused.split(" ").includes(name)
const clean = state => state.visible && state.ledger.writes === 0 && state.ledger.captures === 0 &&
  state.ledger.resumed.length === 0 && state.ledger.sameStorage
async function state(label, predicate, allowCallback = false) {
  stage = label
  lastProbe = failureSnapshot(label, false)
  const seen = await until(label, async () => {
    const s = await host.evaluate(queryState)
    lastProbe = failureSnapshot(label, s)
    return s && predicate(s) && s
  }, 12000)
  assert.ok(allowCallback ? seen.ledger.writes === 0 && seen.ledger.captures === 0 && seen.ledger.sameStorage : clean(seen), label + " ledger")
  result.states.push({ label, ...seen })
  await save()
  return seen
}
async function phase(name) {
  // Controllable synthetic metadata change only; no DOM mutation, storage or product IPC.
  assert.equal(await host.evaluate(`window.__savedTabsProof.change(${JSON.stringify(name)})`), true)
}
async function snap(name) {
  const bytes = await host.screenshot()
  assert.ok(bytes.length > 1024 && bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a")
  await writeFile(join(out, name + ".png"), bytes, { flag: "wx" })
  result.screenshots.push({ name: name + ".png", sha256: hash(bytes), bytes: bytes.length })
  await save()
}
const hideRow = r => r.disabled && r.title === M && !r.text.includes("/synthetic/") && !r.text.includes("Forbidden")
try {
  stage = "attach"
  host = await launch(root, appEnv, exe)
  result.engine = host.engine
  result.version = host.version
  assert.equal(host.engine, windows ? "WebView2" : "WebKitGTK")
  assert.ok(host.version)
  await state("initial", s => s.phase === "initial" && s.set === "" && rows(s, [A, B]) &&
    s.rows.every(r => !r.disabled && r.text.includes("Go to open tab")))
  await host.click(".saved-work-tabs-choose")
  await state("chooser", s => s.dialog && focused(s, "saved-work-chooser") && choices(s, [A, B, C]))
  await host.key("Tab")
  await state("keyboard-close", s => focused(s, "icon-button"))
  await host.key("Tab")
  await state("keyboard-choice", s => s.choices[0].focused && !s.choices[0].checked)
  await host.key("Space")
  await state("keyboard-selected", s => s.choices[0].focused && s.choices[0].checked && s.choices.slice(1).every(r => !r.checked))
  await phase("reorder")
  await state("reordered", s => s.phase === "reorder" && rows(s, [L, B]) && choices(s, [L, B, C]) && s.choices[0].checked && s.choices[0].focused)
  await snap("reordered-choice")
  await phase("hidden")
  await state("hidden", s => s.phase === "hidden" && rows(s, [M, B]) && hideRow(s.rows[0]) &&
    choices(s, [B, C]) && s.choices.every(r => !r.checked) && s.alert.includes("changed or closed"))
  await snap("hidden-choice")
  await phase("restored")
  await state("restored", s => s.phase === "restored" && rows(s, [L, B]) && choices(s, [L, B, C]) && s.choices.every(r => !r.checked))
  await host.key("Escape")
  await state("cancel-focus", s => !s.dialog && focused(s, "saved-work-tabs-choose"))
  await host.key("Enter")
  await state("keyboard-reopen", s => s.dialog && choices(s, [L, B, C]) && s.choices.every(r => !r.checked))
  await host.key("Escape")
  await state("keyboard-cancel-again", s => !s.dialog && focused(s, "saved-work-tabs-choose"))
  await phase("missing")
  await state("empty-catalogue", s => s.phase === "missing" && rows(s, [M, M]) && s.rows.every(hideRow))
  await phase("restored")
  await state("catalogue-returned", s => s.phase === "restored" && rows(s, [L, B]))
  await host.click("#proof-before")
  await host.key("Tab")
  await state("workset-keyboard-focus", s => focused(s, "named-work-sets-select"))
  await host.key("End")
  await state("named-workset", s => s.set === "1" && rows(s, [B, L]) && s.rows.every(r => !r.disabled))
  await host.click(".named-work-set-replace")
  await state("named-chooser", s => s.dialog && choices(s, [L, B, C]))
  await host.key("Escape")
  await state("named-cancel-focus", s => !s.dialog && focused(s, "named-work-set-replace"))
  await snap("named-selection")
  stage = "explicit-one-callback-gesture"
  lastProbe = failureSnapshot(stage, false)
  await host.click(".saved-work-tabs-list li:first-child .saved-work-tabs-resume")
  await state("explicit-one-callback", s => exactOneCallback(s.ledger.resumed), true)
  stage = "final-ledger"
  lastProbe = failureSnapshot(stage, false)
  const ledger = await host.evaluate("window.__savedTabsProof.observe()")
  lastProbe = failureSnapshot(stage, { ledger })
  assert.equal(ledger.writes, 0)
  assert.equal(ledger.captures, 0)
  assert.equal(ledger.resumed.length, 1)
  assert.ok(exactOneCallback(ledger.resumed), "final callback identity")
  assert.equal(ledger.sameStorage, true)
  assert.ok(["Tab", " ", "Escape", "Enter", "End"].every(key => ledger.events.some(event => event.type === "keydown" && event.key === key)))
  result.finalLedger = ledger

  const median = samples => { const s = samples.slice().sort((a,b) => a-b); return (s[2]+s[3])/2 }
  for (const n of [20, 500, 12000]) for (const location of ["early", "late"]) for (const chooser of [false, true]) {
    stage = "measurement-" + n + "-" + location + "-" + chooser
    const m = await host.evaluate(`window.__savedTabsProof.benchmark(${n},${JSON.stringify(location)},${chooser})`)
    assert.equal(m.n, n); assert.equal(m.location, location); assert.equal(m.chooser, chooser)
    const last = location === "early" ? 16 : n, total = 16 * (last - 7.5)
    assert.equal(m.oldVisits, (chooser ? 3 : 2) * total)
    assert.equal(m.newVisits, last)
    assert.deepEqual(m.oldProjection, m.newProjection)
    assert.ok(m.oldMs.length === 6 && m.newMs.length === 6 && [...m.oldMs, ...m.newMs].every(x => Number.isFinite(x) && x >= 0))
    assert.ok(m.sink > 0)
    const { oldProjection, newProjection, ...rest } = m
    const oldHash = hash(JSON.stringify(oldProjection)), newHash = hash(JSON.stringify(newProjection))
    assert.equal(oldHash, newHash)
    result.measurements.push({ ...rest, oldHash, newHash, oldMedianMs: median(m.oldMs), newMedianMs: median(m.newMs) })
    await save()
  }
  assert.equal(result.states.length, 18)
  assert.equal(result.measurements.length, 12)
  result.status = "passed"
} catch {
  result.status = "failed"
  result.failure = stage
  result.lastObservation = lastProbe
  throw Error("native saved-tab fixture failed: " + stage)
} finally {
  if (host) {
    try {
      await host.stop()
      result.ownedTransportStopped = true
    } catch {
      result.status = "failed"
      result.cleanup = "owned transport stop failed"
      throw Error("native fixture teardown failed")
    } finally { await save() }
  } else await save()
}
assert.equal(result.states.length, 18)
assert.equal(result.measurements.length, 12)
assert.equal(result.ownedTransportStopped, true)
console.log("Passed: real " + result.engine + " fixture controls, exact identities, zero automatic writes/capture and 12 paired resolver measurements")
