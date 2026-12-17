// Test only the existing app controls: no mocked Tauri, clipboard access, or direct IPC.
const [phase, title, arg] = arguments
const loc = window.location
const production = (loc.protocol === "tauri:" && loc.hostname === "localhost" ||
  /^(http|https):$/.test(loc.protocol) && loc.hostname === "tauri.localhost") &&
  typeof window.__TAURI_INTERNALS__?.invoke === "function"
if (!production) return null
const visible = (el) => !!el && el.getClientRects().length > 0
const one = (root, css, predicate = () => true) => {
  const values = [...root.querySelectorAll(css)].filter(el => visible(el) && predicate(el))
  if (values.length > 1) throw Error("ambiguous-proof-control")
  return values[0] ?? null
}
const runtime = () => one(document, ".runtime-pill.is-error")?.querySelector("strong")?.textContent === "OMP unavailable"
const row = () => one(document, ".session-item", el => el.querySelector(".session-select")?.getAttribute("aria-label") === title)
const read = () => { const r = row(); return r && one(r, 'button.session-transcript[title="Read history"]:enabled') }
if (phase === "ready") return runtime() && read() ? {ua:navigator.userAgent} : null
if (phase === "runtime") return runtime()
if (phase === "history-button") return runtime() ? read() : null
const article = one(document, ".transcript-entry[data-role=user]")
const modal = article?.closest('[role="dialog"]')
const content = article?.querySelector(".markdown-content")
if (!modal || !content) return null
if (phase === "layout") return {
  body:[...content.querySelectorAll(".markdown-code-block pre code")].map(e=>e.textContent),
  tail:[...content.querySelectorAll(":scope > p")].map(e=>e.textContent),
}
if (phase === "search") {
  const input = one(modal, 'input[type="search"][aria-label="Search history"]')
  if (!input || typeof arg !== "string" || arg.length > 64) return false
  input.focus()
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input,arg)
  input.dispatchEvent(new Event("input",{bubbles:true}))
  return true
}
if (phase === "search-result") {
  const mark = one(content, "mark.is-current")
  const count = one(modal, '[aria-label="Matches"]')
  return mark && count ? [mark.textContent, mark.closest("pre code,p")?.tagName ?? "", count.textContent.trim()] : null
}
if (phase === "copy-block") {
  const block = content.querySelectorAll(".markdown-code-block")[arg]
  return block && one(block, 'button[aria-label="Copy block"]:enabled')
}
if (phase === "copy-rendered") return one(article, 'button[aria-label="Copy text"]:enabled')
if (phase === "copy-markdown") return one(article, 'button[aria-label="Copy Markdown"]:enabled')
if (phase === "source-button") return one(modal, 'button[aria-pressed="false"]', el=>el.textContent === "Source")
if (phase === "source-value") return article.querySelector("pre.markdown-source")?.textContent ?? null
return null
