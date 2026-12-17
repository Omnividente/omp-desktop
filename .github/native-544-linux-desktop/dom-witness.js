// W3C WebDriver execute/sync body. Only real Desktop controls are clicked;
// no direct Tauri invocation, listener substitution or ACK manipulation.
const [phase, expected] = arguments
const loc = window.location
if (phase === "ready" && loc.href === "about:blank") return {ready: false}
if (!(loc.protocol === "tauri:" && loc.hostname === "localhost" ||
      /^(http|https):$/.test(loc.protocol) && loc.hostname === "tauri.localhost") ||
    typeof window.__TAURI_INTERNALS__?.invoke !== "function") return {error: "non-product-document"}

const visible = (el) => !!el && el.getClientRects().length > 0
const one = (selector, predicate = () => true, scope = document) => {
  const values = [...scope.querySelectorAll(selector)].filter(el => visible(el) && predicate(el))
  if (values.length > 1) throw Error("ambiguous-synthetic-control")
  return values[0]
}
const state = window.__omp544NativeWitness ??= {
  resumeClicks: 0, readClicks: 0, initialExpansion: false, expanded: false, tab: null, archivedA: null,
  readerCloseClicked: false, overviewClicked: false,
}
const titleMatches = row => row.querySelector(".session-select")?.getAttribute("aria-label") === expected.title
const groupB = () => {
  const root = one(".session-item:not(.is-child)")
  return root?.classList.contains("has-children") && titleMatches(root) ? root : null
}
const groupToggle = (root) => root && one('button.session-group-toggle[aria-expanded]', el => !el.disabled, root)
const archivedA = () => {
  // The exact fixture is a single two-row group. The newer B is painted at
  // its root; the predecessor A is the sole child, even for an ordinary fork.
  const root = groupB()
  if (groupToggle(root)?.getAttribute("aria-expanded") !== "true") return null
  const child = one(".session-item.is-child")
  return child && titleMatches(child) ? child : null
}
const startedRow = () => one(".session-item.is-open")
const expectedOpenRow = () => {
  const row = startedRow()
  return row && row === (expected.mustReadB ? groupB() : archivedA()) ? row : null
}
const resume = (row) => row && one('button[title="Resume session"]', el => !el.disabled, row)
const overview = () => one('button.workspace-overview-button[title="Project overview"]', el => !el.disabled)
const terminal = () => one(".terminal-tab.is-active:not(.is-exited)")
const read = () => one(".terminal-meta button", el => !el.disabled && el.textContent.trim() === "Read")
const transcript = () => one('section.transcript-panel[role="dialog"][aria-modal="true"]')
const press = (el) => {
  if (!el || el.disabled) throw Error("intended-control-unavailable")
  el.click()
}

try {
  if (phase === "ready") {
    if (state.resumeClicks || terminal()) return {ready: false}
    const toggle = groupToggle(groupB())
    if (toggle?.getAttribute("aria-expanded") === "false" && !state.initialExpansion) {
      state.initialExpansion = true
      press(toggle)
    }
    const a = archivedA()
    if (a && resume(a) && !state.archivedA) state.archivedA = a
    return {ready: !!a && state.archivedA === a && !!resume(a),
      realWebKit: /AppleWebKit\//.test(navigator.userAgent) && !/Chrome\//.test(navigator.userAgent)}
  }
  if (phase === "resume") {
    if (state.resumeClicks || terminal()) return {error: "already-resumed"}
    const a = archivedA()
    if (!a || a !== state.archivedA) return {error: "not-exact-archived-a"}
    press(resume(a)); state.resumeClicks++
    return {resumeClicks: state.resumeClicks}
  }
  if (phase === "terminal") {
    const tab = terminal()
    if (tab && !state.tab) state.tab = tab
    // React must preserve the same tab DOM identity; independent OS anchoring
    // additionally requires the same CLI image, PID, start ticks and actual PTY.
    return {ready: !!tab && tab === state.tab && !!expectedOpenRow() && !!read() &&
      document.querySelectorAll(".terminal-tab:not(.is-exited)").length === 1}
  }
  if (phase === "read") {
    if (!terminal() || !expectedOpenRow() || state.readClicks || transcript()) return {error: "not-exclusive-bound-read"}
    press(read()); state.readClicks++
    return {readClicks: state.readClicks}
  }
  if (phase === "transcript") {
    const pane = transcript()
    if (!pane) return {ready: false}
    const path = pane.querySelector(".transcript-header small")?.getAttribute("title")
    if (pane.querySelector(".transcript-state.is-error")) return {error: "read-dialog-visible-error"}
    const entries = [...pane.querySelectorAll("article[data-virtual-index]")].filter(visible)
    if (!entries.length) return {ready: false}
    const text = entries.map(e => e.textContent).join("\n")
    return {
      ready: true, sameFile: path === expected.selectedFile, commonMarker: text.includes(expected.common),
      continuationMarker: text.includes(expected.continuation), excludesFork: !text.includes(expected.fork),
      selectedMarker: text.includes(expected.mustReadB ? expected.continuation : expected.common),
    }
  }
  if (phase === "close-transcript") {
    const pane = transcript()
    if (!pane) return {closed: true}
    if (!state.readerCloseClicked) {
      state.readerCloseClicked = true
      press(one('button[title="Close"]', () => true, pane))
    }
    return {closed: !transcript()}
  }
  if (phase === "overview") {
    if (transcript()) return {shown: false}
    if (!state.overviewClicked) {
      state.overviewClicked = true
      press(overview())
    }
    return {shown: overview()?.getAttribute("aria-pressed") === "true"}
  }
  if (phase === "open-row") {
    if (transcript() || terminal() || state.resumeClicks !== 1) return {ready: false}
    if (!startedRow() && !state.expanded) {
      const expand = groupToggle(groupB())
      if (expand?.getAttribute("aria-expanded") === "false") { state.expanded = true; press(expand) }
    }
    return {ready: !!resume(expectedOpenRow())}
  }
  if (phase === "refocus") {
    if (transcript() || terminal() || state.resumeClicks !== 1) return {error: "not-at-original-open-row"}
    press(resume(expectedOpenRow())); state.resumeClicks++
    return {resumeClicks: state.resumeClicks}
  }
  if (phase === "selection") {
    const ctl = one(".terminal-meta .session-controls")
    const model = ctl?.querySelector("select.session-model-select")
    const effort = ctl?.querySelector("select.session-thinking-select")
    if (!model || !effort) return {error: "native-selection-unavailable"}
    const liveExpected = expected.mustReadB ? "fixture-b/model-b" : "fixture-a/model-a"
    const expectedEffort = expected.mustReadB ? "high" : "max"
    const old = expected.mustReadB && (model.value && model.value !== liveExpected ||
      !effort.disabled && effort.value && effort.value !== expectedEffort)
    return {unexpectedOldLive: !!old,
      selection: model.value === liveExpected && effort.value === expectedEffort ? "displayed-expected-pair" :
        model.value ? "partial-or-other" : "not-asserted-live"}
  }
  return {error: "unknown-dom-phase"}
} catch {
  return {error: "ambiguous-or-unavailable-dom-control"}
}
