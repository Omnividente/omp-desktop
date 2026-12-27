import { createRoot } from "react-dom/client"
import { OtherProjectHistory } from "./OtherProjectHistory"
import type { Lang } from "./i18n"
import type { SessionSummary, WorkspaceSummary } from "./types"
import "./App.css"
import "./WorkspaceHome.css"

const params = new URLSearchParams(location.search)
const value = params.get("lang")
const lang: Lang = value === "ru" || value === "zh" ? value : "en"
const platform = params.get("platform") === "linux" ? "linux" : "windows"
const count = params.get("count") === "4000" ? 4000 : 10000
const prefix = platform === "windows" ? "C:/PerfSynthetic" : "/PerfSynthetic"
const all: WorkspaceSummary[] = Array.from({ length: 120 }, (_, i) => ({
  key: "project-" + i,
  path: prefix + "/workspace/" + i + "/Café Проект 中国",
  name: "Workspace " + i + " · Café Проект 中国",
  sessionCount: 100,
  lastActive: 0,
  pinned: false,
}))
const sessions: SessionSummary[] = Array.from({ length: count }, (_, i) => {
  const w = all[i % all.length]
  return {
    id: "session-" + i,
    title: "Review " + i + " · Café Проект 中国 · deterministic synthetic archive details " + "ab".repeat(12),
    pinnedTitle: null,
    cwd: w.path,
    projectKey: w.key,
    filePath: prefix + "/journals/" + w.key + "/archive-" + i + "-résumé.jsonl",
    parentSessionPath: null,
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: count - i,
    model: "provider/model-" + (i % 50),
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: i % 97 !== 0,
    primaryProviderPinned: false,
  }
})
const workspaces = all.slice(0, 115)
type Sample = { value: string; milliseconds: number; trusted: boolean; key: string | null; keyTrusted: boolean; rows: Array<{ path: string; title: string; metadata: string[]; workspace: string; workspacePath:string }>; status: string }
const samples: Sample[] = []
let reads = 0
let lastKey: { key: string; trusted:boolean } | null = null
let normalized = 0
let localeFolded = 0
const normal = String.prototype.normalize
const lower = String.prototype.toLocaleLowerCase
// Keep instrumentation minimal: only increment a counter. Run separate
// timing trials with instrument=0, then count controls with instrument=1.
if (params.get("instrument") === "1") {
  String.prototype.normalize = function (form?: string) {
    normalized++
    return normal.call(this, form)
  }
  String.prototype.toLocaleLowerCase = function (locales?: string | string[]) {
    localeFolded++
    return lower.call(this, locales)
  }
}
function snapshot() {
  const section = document.querySelector(".other-project-history")!
  return {
    rows: Array.from(section.querySelectorAll<HTMLButtonElement>(".recent-resume"), (button) => ({
      path: button.title,
      title: button.querySelector("strong")?.textContent ?? "",
      metadata: Array.from(button.querySelectorAll("bdi"), (e) => e.textContent ?? ""),
      workspace: button.querySelector(".recent-copy small:nth-of-type(1)")?.textContent ?? "",
      workspacePath:button.querySelector(".recent-copy small:nth-of-type(2)")?.textContent ?? "",
    })),
    status: section.querySelector('[role="status"]')?.textContent ?? "",
  }
}
document.addEventListener("keydown", (event) => {
  if (event.target instanceof HTMLInputElement && event.target.matches(".other-project-history input"))
    lastKey = {key:event.key, trusted:event.isTrusted && !event.repeat && document.hasFocus() && document.activeElement===event.target}
}, true)
document.addEventListener("input", (event) => {
  if (!(event.target instanceof HTMLInputElement) || !event.target.matches(".other-project-history input")) return
  const value = event.target.value
  const start = performance.now()
  const trusted = event.isTrusted && document.activeElement===event.target && document.hasFocus()
  const key=lastKey;lastKey=null
  requestAnimationFrame(() => {
    samples.push({ value, milliseconds: performance.now() - start, trusted, key:key?.key??null,keyTrusted:key?.trusted===true, ...snapshot() })
  })
}, true)
Object.assign(window, {
  __historyPerf: {
    samples,
    snapshot,
    counts: () => ({ normalizations: normalized, localeFolds: localeFolded, reads }),
    identity: { count, lang, platform },
  },
})
createRoot(document.getElementById("root")!).render(
  <OtherProjectHistory sessions={sessions} workspaces={workspaces} projectKey="project-0" lang={lang} platform={platform} onRead={() => { reads++ }} />,
)
