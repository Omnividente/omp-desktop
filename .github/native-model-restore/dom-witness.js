// The WebDriver execute/sync body. Does not call Tauri directly or change application state beyond the existing Resume click.
const [phase, title] = arguments
const loc = window.location
if (phase === "ready" && loc.href === "about:blank") return { ready:false }
if (!(loc.protocol === "tauri:" && loc.hostname === "localhost" ||
      /^(http|https):$/.test(loc.protocol) && loc.hostname === "tauri.localhost") ||
    typeof window.__TAURI_INTERNALS__?.invoke !== "function") return { error: "not-production-tauri-document" }
const state = window.__ompRestoreProof ??= { clickCount: 0, states: [] }
const visible = (el) => !!el && el.getClientRects().length > 0
const one = (selector, predicate) => {
  const values = [...document.querySelectorAll(selector)].filter(el => visible(el) && predicate(el))
  if (values.length > 1) throw Error("ambiguous-fixture-control")
  return values[0]
}
const matchingRow = () => one(".session-item", el => el.querySelector(".session-select")?.getAttribute("aria-label") === title)
const read = () => {
  const group = one(".session-controls", el => el.getAttribute("aria-label") === title)
  if (!group) return null
  const model = group.querySelector("select.session-model-select")
  const effort = group.querySelector("select.session-thinking-select")
  const pin = group.querySelector('button.primary-provider-pin[role="switch"]')
  const badge = matchingRow()?.querySelector(".workspace-session-model")
  if (!model || !effort || !pin) return null
  return {
    modelValue: model.value, modelText: model.selectedOptions[0]?.textContent?.trim() ?? "",
    modelTitle: model.title, modelDisabled: model.disabled, pinDisabled: pin.disabled,
    sidebarText: badge?.textContent?.trim() ?? "", effortValue: effort.value, effortDisabled: effort.disabled,
    effortText: effort.selectedOptions[0]?.textContent?.trim() ?? "", effortTitle: effort.title,
    catalogHasFixtureAstra: [...model.options].some(option => option.value === "fixture-astra/gpt-6.3-astra" && !option.disabled),
  }
}
const remember = () => {
  const sample = read()
  if (sample && state.states.length < 50 && JSON.stringify(sample) !== JSON.stringify(state.states.at(-1)))
    state.states.push(sample)
}
try {
  if (phase === "ready") {
    const row = matchingRow()
    const buttons = row ? [...row.querySelectorAll('button[title="Resume session"]')].filter(el => visible(el) && !el.disabled) : []
    if (buttons.length > 1) return { error:"ambiguous-resume" }
    return { ready:buttons.length === 1, expectedOrigin:true, ua:navigator.userAgent }
  }
  if (phase === "resume") {
    if (state.clickCount || read()) return {error:"duplicate-resume-or-preexisting-tab"}
    const row = matchingRow()
    const buttons = row ? [...row.querySelectorAll('button[title="Resume session"]')].filter(el => visible(el) && !el.disabled) : []
    if (buttons.length !== 1) return {error:"resume-not-ready"}
    const observer = new MutationObserver(remember)
    observer.observe(document.documentElement, {subtree:true, childList:true, attributes:true, characterData:true})
    state.clickCount++
    buttons[0].click()
    remember()
    return { clicked:state.clickCount }
  }
  if (phase === "observe") {
    remember()
    return { snapshot:read(), states:state.states, clickCount:state.clickCount }
  }
  return {error:"unknown-witness-phase"}
} catch {
  return { error:"ambiguous-fixture-control" }
}
