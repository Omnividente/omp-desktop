// Existing controls only. Never invoke IPC, click copy, resolve media, or return raw document data.
const [phase, title, arg, fixture] = arguments
const loc = window.location
const production = ((loc.protocol === "tauri:" && loc.hostname === "localhost") ||
  /^(http|https):$/.test(loc.protocol) && loc.hostname === "tauri.localhost") &&
  typeof window.__TAURI_INTERNALS__?.invoke === "function"
if (!production) return null
const { marker, userCaption, toolCaption, forbidden } = fixture
const visible = (el) => !!el && el.getClientRects().length > 0
const all = (root, css, predicate = () => true) =>
  [...root.querySelectorAll(css)].filter(el => visible(el) && predicate(el))
const one = (root, css, predicate = () => true) => {
  const values = all(root, css, predicate)
  if (values.length > 1) throw Error("ambiguous-proof-control")
  return values[0] ?? null
}
const runtime = () => one(document, ".runtime-pill.is-error")?.querySelector("strong")?.textContent === "OMP unavailable"
const row = () => one(document, ".session-item", el => el.querySelector(".session-select")?.getAttribute("aria-label") === title)
const read = () => { const r = row(); return r && one(r, 'button.session-transcript[title="Read history"]:enabled') }
if (phase === "ready") return runtime() && read() ? {ua:navigator.userAgent} : null
if (phase === "runtime") return runtime()
if (phase === "history-button") return runtime() ? read() : null
const modal = one(document, '[role="dialog"]', el => !!el.querySelector(".transcript-scroll"))
if (!modal) return null
const control = (label) => one(modal, "button[aria-pressed]:enabled", el => el.textContent === label)
const input = () => one(modal, 'input[type="search"][aria-label="Search history"]')
if (phase === "dialogue-button") return control("Dialogue only")
if (phase === "layout") {
  const mode = control(arg === "full" ? "Dialogue + service" : "Dialogue only")
  if (mode?.getAttribute("aria-pressed") !== "true") return null
  const articles = all(modal, "article.transcript-entry")
  return {
    rows: articles.map((entry, i) => {
      const expected = arg === "dialogue" ? userCaption : ["","",userCaption,toolCaption][i]
      const badges = all(entry, ".transcript-entry-meta > span", el => el.textContent === marker)
      const content = one(entry, ".markdown-content")
      const body = content?.textContent
      const exactBody = typeof expected === "string" && body === expected
      const copyControls = all(entry, 'button[aria-label="Copy text"],button[aria-label="Copy Markdown"]')
      return [entry.dataset.role,entry.dataset.category,badges.length === 1,
        exactBody && (arg === "dialogue" ? !entry.textContent.includes(marker) :
          entry.textContent.split(marker).length === 2),
        copyControls.length === 2]
    }),
    clean: forbidden.every(token => !modal.textContent.includes(token)) &&
      !modal.querySelector("audio,video,source,iframe,object,embed"),
    formatted: control("Formatted")?.getAttribute("aria-pressed") === "true",
  }
}
if (phase === "search") {
  const field = input()
  if (!field || !["",userCaption,marker].includes(arg)) return false
  field.focus()
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(field,arg)
  field.dispatchEvent(new Event("input",{bubbles:true}))
  return true
}
if (phase === "search-result") {
  const field = input()
  const count = one(modal, '[aria-label="Matches"]')?.textContent.trim()
  const marks = all(modal, ".markdown-content mark.is-current")
  if (field?.value !== arg || !["1 / 1","0 / 0"].includes(count)) return null
  const correct = arg === marker
    ? marks.length === 0 && all(modal, ".transcript-entry-meta > span", el => el.textContent === marker).length === 4
    : marks.length === 1 && marks[0].textContent === userCaption &&
      marks[0].closest(".transcript-entry")?.dataset.role === "user"
  return [count, marks.length, correct]
}
return null
