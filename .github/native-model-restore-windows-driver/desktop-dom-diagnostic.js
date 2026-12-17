// Passive DOM only. No invocation, click, raw text, paths, URLs, or credentials leave this script.
const [fixtureTitle] = arguments
const loc = window.location
const production = loc.protocol === "tauri:" && loc.hostname === "localhost" ||
  /^(http|https):$/.test(loc.protocol) && loc.hostname === "tauri.localhost"
const origin = loc.href === "about:blank" ? "blank" : production ? "tauri" : "other"
const hasInvoke = typeof window.__TAURI_INTERNALS__?.invoke === "function"
const present = (selector) => Boolean(document.querySelector(selector))
const count = (values) => Math.min(values.length, 100000)
const visible = (el) => !!el && el.getClientRects().length > 0
const settingsRecovery = present(".settings-recovery-screen")
const pendingWorkspace = present("#startup-workspace-title")
const rows = [...document.querySelectorAll(".session-item")]
const match = rows.filter(el => el.querySelector(".session-select")?.getAttribute("aria-label") === fixtureTitle)
const resume = match.flatMap(el => [...el.querySelectorAll('button[title="Resume session"]')])
const readyState = ["loading","interactive","complete"].includes(document.readyState) ? document.readyState : "other"
return { origin, readyState, hasInvoke, appShell:present(".app-shell"), appShellInert:present(".app-shell[inert]"),
  splash:present(".splash-screen"), splashError:present(".splash-error"), settingsRecovery, pendingWorkspace,
  expandedRail:present(".project-rail.is-expanded"), sessionList:present(".session-list"),
  projectRows:count(document.querySelectorAll(".project-list .project-item-row")),
  activeProjectRows:count(document.querySelectorAll(".project-list .project-item-row.is-active")),
  sessionRows:count(rows), visibleSessionRows:count(rows.filter(visible)),
  exactTitleRows:count(match), visibleExactTitleRows:count(match.filter(visible)),
  exactRowEnglishResumeButtons:count(resume), visibleEnglishResumeButtons:count(resume.filter(visible)),
  disabledEnglishResumeButtons:count(resume.filter(e => e.disabled)),
  enabledVisibleEnglishResumeButtons:count(resume.filter(e => !e.disabled && visible(e))) }
