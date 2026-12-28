/** Proof-only embedded entry. Real product panel and chooser, synthetic props and storage. */
import ReactDOM from "react-dom/client"
import { useLayoutEffect, useState } from "react"
import { SavedWorkTabsPanel } from "./SavedWorkTabsPanel"
import { resolveClosedSavedTabs, savedSessionIdentity } from "./closedSavedTab"
import { resolveClosedSavedTab as baseline } from "./proofOldSavedTab"
import type { SavedSessionIdentity, SavedWorkTab, SessionSummary, TerminalTab } from "./types"
import "./WorkspaceHome.css"
import "./WorkspaceDialogs.css"
import "./App.css"

const createdAt = "2026-12-24T00:00:00.000Z"
function row(i: number, title: string): SessionSummary {
  return {
    id: i < 2 ? "fixture-shared" : "fixture-" + i,
    cwd: "/synthetic/project-" + i,
    projectKey: "/synthetic/project-" + i,
    filePath: "/synthetic/sessions/" + i + ".jsonl",
    title,
    createdAt,
    pinnedTitle: null,
    parentSessionPath: null,
    updatedAt: 1,
    model: null,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: true,
    primaryProviderPinned: false,
  }
}
function target(s: SessionSummary): SavedWorkTab {
  return { ...savedSessionIdentity(s)!, fileStamp: "unix:1:2:3" }
}
const a = row(0, "Alpha first exact")
const b = row(1, "Bravo same ID")
const c = row(2, "Charlie third")
const later = { ...a, title: "Alpha later exact" }
const wrong = { ...a, title: "Forbidden changed header", createdAt: "changed" }
const tabs: TerminalTab[] = [a, b, c].map((s, i) => ({
  id: "fixture-terminal-" + i,
  label: s.title,
  pinnedTitle: null,
  cwd: s.cwd,
  processId: 100 + i,
  toolApprovalScope: 1,
  sessionId: s.id,
  sessionPath: s.filePath,
  savedSessionIdentity: savedSessionIdentity(s),
  status: "running",
  activity: "idle",
  exitCode: null,
  success: null,
  kind: "agent",
  switching: false,
  switchRecovery: null,
  primaryProviderPinned: false,
  primaryProviderPinPending: false,
}))
const scenarios = {
  initial: [wrong, a, b, c, later],
  reorder: [wrong, later, b, c, a],
  hidden: [wrong, b, c],
  restored: [later, b, c],
  missing: [],
}
type Scenario = keyof typeof scenarios
const legacyKey = "omp-desktop:saved-work-tabs-v2"
const namedKey = "omp-desktop:saved-work-sets-v1"
const legacy = JSON.stringify([target(a), target(b)])
const named = JSON.stringify({
  version: 1,
  generation: 1,
  sets: [{ id: 1, name: "Synthetic reverse", tabs: [target(b), target(a)] }],
})
// Seed only a fresh proof WebView. Subsequent product writes fail closed and are counted.
if (localStorage.length !== 0) throw Error("nonempty proof storage")
localStorage.setItem(legacyKey, legacy)
localStorage.setItem(namedKey, named)
let writes = 0
const denyWrite = () => {
  writes++
  throw Error("proof denies post-seed writes")
}
Storage.prototype.setItem = denyWrite
Storage.prototype.removeItem = denyWrite
Storage.prototype.clear = denyWrite
let captures = 0
window.addEventListener("saved-tabs-proof-capture", () => { captures++ })
const resumed: SavedWorkTab[] = []
let change: ((phase: Scenario) => void) | null = null
const events: { type: string; key: string; focused: string }[] = []
for (const type of ["keydown", "keyup"]) {
  document.addEventListener(type, (event) => {
    if (event.isTrusted && event instanceof KeyboardEvent && events.length < 80) {
      events.push({ type, key: event.key, focused: (document.activeElement as HTMLElement)?.className || "" })
    }
  }, true)
}

function Fixture() {
  const [phase, setPhase] = useState<Scenario>("initial")
  useLayoutEffect(() => {
    change = setPhase
    return () => { change = null }
  }, [])
  return (
    <main className="workspace-home" data-proof-phase={phase}>
      <div className="workspace-sheet">
        <button type="button" className="button secondary" id="proof-before">Fixture start</button>
        <SavedWorkTabsPanel
          lang="en"
          tabs={tabs}
          sessions={scenarios[phase]}
          launchDisabled={false}
          onResume={(identity) => resumed.push(identity)}
        />
      </div>
    </main>
  )
}

// Benchmark only the exact old and new resolution portions of the panel and chooser,
// not layout, input latency, disk scans, PTYs, or UI timing. Both run in this WebView.
function benchmark(n: number, location: "early" | "late", chooser: boolean) {
  if (![20, 500, 12000].includes(n) || !["early", "late"].includes(location)) throw Error("fixture argument")
  const catalog = Array.from({ length: n }, (_, i) => ({
    ...row(i, "Synthetic history " + i),
    id: "bounded-id-" + i % 6,
  }))
  const subset = location === "early" ? catalog.slice(0, 16) : catalog.slice(-16)
  const requested = subset.map((s, i) => ({ ...savedSessionIdentity(s)!, terminalId: "t-" + i }))
  const visible = subset.slice().reverse().map(target)
  type Result = [SavedSessionIdentity[], (SessionSummary | null)[], (SessionSummary | null)[]]
  function old(s: readonly SessionSummary[]): Result {
    const candidates = requested.filter((t) => baseline(t, s))
    return [candidates, visible.map((t) => baseline(t, s)), chooser ? candidates.map((t) => baseline(t, s)) : []]
  }
  function next(s: readonly SessionSummary[]): Result {
    const matches = resolveClosedSavedTabs([...requested, ...visible], s)
    const candidates = requested.filter((t) => matches.has(t))
    return [candidates, visible.map((t) => matches.get(t) ?? null), chooser ? candidates.map((t) => matches.get(t) ?? null) : []]
  }
  function observed(fn: (s: readonly SessionSummary[]) => Result) {
    let visits = 0
    const proxy = new Proxy(catalog, {
      get(rows, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) visits++
        return Reflect.get(rows, key, receiver)
      },
    })
    return { result: fn(proxy), get count() { return visits } }
  }
  const first = observed(old), second = observed(next)
  if (first.result.some((group, i) => group.length !== second.result[i].length ||
    group.some((object, j) => object !== second.result[i][j]))) throw Error("result identity mismatch")
  const projection = (result: Result) => result.map((group) => group.map((s) =>
    s ? [s.id, s.filePath, s.cwd, s.createdAt, "title" in s ? s.title : null] : null))
  // Time each case separately so the bounded native driver never waits for a huge suite.
  const repetitions = location === "late" && n === 12000 ? 12 : location === "late" && n === 500 ? 160 : 1500
  let sink = 0
  function trial(fn: (s: readonly SessionSummary[]) => Result) {
    const start = performance.now()
    for (let i = 0; i < repetitions; i++) {
      const r = fn(catalog)
      sink += r[0].length + (r[1][i % 16]?.title.length ?? 0) + r[2].length
    }
    return (performance.now() - start) / repetitions
  }
  for (const fn of [old, next, next, old]) trial(fn)
  const oldMs: number[] = [], newMs: number[] = []
  for (let i = 0; i < 6; i++) {
    if (i % 2 === 0) { oldMs.push(trial(old)); newMs.push(trial(next)) }
    else { newMs.push(trial(next)); oldMs.push(trial(old)) }
  }
  return {
    n, location, chooser, repetitions,
    oldVisits: first.count, newVisits: second.count,
    oldProjection: projection(first.result), newProjection: projection(second.result),
    oldMs, newMs, sink,
  }
}

Object.defineProperty(window, "__savedTabsProof", {
  value: Object.freeze({
    change(phase: Scenario) {
      if (!Object.hasOwn(scenarios, phase) || !change) throw Error("invalid proof phase")
      change(phase)
      return true
    },
    observe() {
      return {
        writes, captures, resumed: [...resumed], events: [...events],
        sameStorage: localStorage.length === 2 && localStorage.getItem(legacyKey) === legacy && localStorage.getItem(namedKey) === named,
      }
    },
    benchmark,
  }),
})
ReactDOM.createRoot(document.getElementById("root")!).render(<Fixture />)
