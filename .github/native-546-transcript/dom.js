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
if (phase === "copy-diagnostic-finish") {
  const d = window.__omp546ClipboardDiagnostic
  if (!d) return null
  d.sample()
  d.observer.disconnect()
  for (const [type, handler] of d.listeners) document.removeEventListener(type, handler, true)
  delete window.__omp546ClipboardDiagnostic
  return d.stat
}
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
if (phase === "copy-diagnostic-arm") {
  if (arg !== 2 || window.__omp546ClipboardDiagnostic) return false
  const block = content.querySelectorAll(".markdown-code-block")[arg]
  const button = block && one(block, 'button[aria-label="Copy block"]:enabled')
  if (!button) return false
  const stat = {trustedIntendedClicks:0, untrustedIntendedClicks:0, otherTrustedClicks:0, trustedPointerDown:0,
    sawCopying:false, sawCopied:false, buttonDetached:false, newErrorToast:false, mentionsClipboardBusy:false}
  const errorToasts = () => [...document.querySelectorAll(".toast-container .error-toast")]
  const initial = new Set(errorToasts())
  const sample = () => {
    const status = button.querySelector("[role=status]")?.textContent
    stat.sawCopying ||= button.disabled || status === "Copying…"
    stat.sawCopied ||= status === "Copied"
    stat.buttonDetached ||= !button.isConnected
    for (const toast of errorToasts()) {
      if (initial.has(toast)) continue
      stat.newErrorToast = true
      stat.mentionsClipboardBusy ||= /clipboard.*(?:busy|occupied|failed to open|not accessible)/i.test(toast.textContent ?? "")
    }
  }
  const add = k => { if (stat[k] < 8) stat[k]++ }
  const listeners = [
    ["pointerdown", (e) => {if (e.isTrusted && e.composedPath().includes(button)) add("trustedPointerDown")}],
    ["click", (e) => {
      if (e.composedPath().includes(button)) add(e.isTrusted ? "trustedIntendedClicks" : "untrustedIntendedClicks")
      else if (e.isTrusted) add("otherTrustedClicks")
      sample()
    }],
  ]
  for (const [type, handler] of listeners) document.addEventListener(type, handler, true)
  const observer = new MutationObserver(sample)
  observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:["disabled"],characterData:true})
  window.__omp546ClipboardDiagnostic = {stat,observer,listeners,sample}
  return true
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
