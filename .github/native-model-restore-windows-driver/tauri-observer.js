// Passive in the exact synthetic Desktop WebView. No dispatch, focus, clicks, IPC, or settings writes.
const paths = arguments[0];
if (location.origin !== "http://tauri.localhost" || document.title !== "OMP Desktop" ||
    !document.querySelector(".project-switcher-trigger") || typeof window.__owned540 !== "undefined" ||
    !Array.isArray(paths) || paths.length !== 3) return false;

const selectors = Object.freeze({
  trigger: ".project-switcher-trigger", launch: ".workspace-home .workspace-new",
  tab: ".terminal-tab > button:first-child", search: ".project-switcher input[type=search]",
  action: ".project-switcher-tab-project", result: ".project-switcher-result",
  pty: ".terminal-pane.is-active .xterm-screen", close: ".project-switcher header .icon-button"
});
const $ = s => document.querySelector(s);
const normalize = s => typeof s === "string" ? s.replaceAll("\\", "/").trim().toLowerCase() : "";
const expected = paths.map(normalize);
const pathId = p => { const i = expected.indexOf(normalize(p)); return i < 0 ? (p ? "other" : "none") : "ABC"[i]; };
const resultId = e => pathId(e?.querySelector("small")?.textContent);
function label(e) {
  if (e === window) return "window";
  if (!(e instanceof Element)) return "other";
  if (e.matches(".terminal-pane.is-active textarea.xterm-helper-textarea")) return "pty";
  if (e.id === "workspace-main") return "overview";
  for (const [part, selector] of Object.entries(selectors)) if (e.closest(selector)) return part;
  return "other";
}
const selected = () => pathId($(".project-item.is-active")?.title.split("\n")[1]);
const dom = [];
const selections = [selected()];
const fault = [];
let terminal = null, xterm = null;
const keyMap = {Enter:"Enter", NumpadEnter:"NumpadEnter", Tab:"Tab", KeyQ:"KeyQ"};
function watch(e) {
  if (dom.length >= 384) { if (!fault.includes("overflow")) fault.push("overflow"); return; }
  const row = { seq: dom.length, type: e.type, trusted: e.isTrusted, target: label(e.target),
                active: label(document.activeElement), focused: document.hasFocus() };
  if (e instanceof KeyboardEvent) {
    if (!Object.hasOwn(keyMap, e.code) && e.keyCode !== 13) return;
    Object.assign(row, { key: ["Enter","Tab","q"].includes(e.key) ? e.key : "other",
      code: Object.hasOwn(keyMap, e.code) ? keyMap[e.code] : "other",
      location: e.location, repeat: e.repeat, composing: e.isComposing,
      shift: e.shiftKey, control: e.ctrlKey, alt: e.altKey, meta: e.metaKey });
  } else if (e instanceof MouseEvent) {
    Object.assign(row, { button:e.button, buttons:e.buttons, detail:e.detail, mouse:e.pointerType === "mouse" });
    if (row.target === "result") row.result = resultId(e.target instanceof Element ? e.target.closest(selectors.result) : null);
  } else if (e.target !== window) return;
  // Read defaultPrevented only in a subsequent synchronous WebDriver read, not capture.
  dom.push({row, event:e});
}
for (const name of ["keydown","keyup","pointerdown","pointerup","click","focus","blur"])
  window.addEventListener(name, watch, {capture:true, passive:true});

const selectionObserver = new MutationObserver(() => {
  const v = selected();
  if (selections.at(-1) !== v) {
    if (selections.length < 24) selections.push(v);
    else if (!fault.includes("selection-overflow")) fault.push("selection-overflow");
  }
});
selectionObserver.observe(document.body, {subtree:true, childList:true, attributes:true, attributeFilter:["title","class"]});

function bindTerminal() {
  const xs = document.querySelectorAll(".terminal-pane .xterm");
  if (xs.length !== 1) return false;
  const node = xs[0], parent = node.parentElement;
  const key = Object.keys(parent).find(k => k.startsWith("__reactFiber$"));
  if (!key) return false;
  const matches = new Set();
  for (let d=0, f=parent[key]; f && d < 32; f=f.return, d++) {
    if (typeof f.type !== "function") continue;
    for (let i=0, h=f.memoizedState; h && i < 128; h=h.next, i++) {
      const t=h.memoizedState?.current;
      if (t?.element===node && t?.buffer?.active && typeof t.onResize==="function") matches.add(t);
    }
  }
  if (matches.size!==1) return false;
  const instance = [...matches][0];
  if (terminal) return terminal === node && xterm === instance;
  terminal = node;
  xterm = instance;
  return true;
}
function prompt() {
  if (!xterm) return false;
  const b = xterm.buffer.active;
  const line = b.getLine(b.baseY + b.cursorY)?.translateToString(true) ?? "";
  return line === "OWNED-CONPTY>";
}
const read = (offset) => {
  const d = $(".project-switcher");
  const cast = s => s === "" ? "empty" : s === "q" ? "q" : "other";
  const list = d ? [...d.querySelectorAll(selectors.result)].map(resultId) : [];
  return { rows: dom.slice(offset).map(({row,event})=>({...row, prevented:event.defaultPrevented})),
    cursor:dom.length, fault: [...fault], selections:[...selections], selected:selected(),
    overview:pathId($(".workspace-path > span")?.textContent), overviewUp:!!$(".workspace-home"),
    shownTab:!!$(".terminal-tab.is-active"), tabs:document.querySelectorAll(".terminal-tab").length,
    focused:document.hasFocus(), active:label(document.activeElement), prompt:prompt(),
    xtermRetained:!!(terminal?.isConnected && document.querySelectorAll(".terminal-pane .xterm").length === 1 &&
                    $(".terminal-pane .xterm") === terminal),
    launchReady:!!($(selectors.launch) && !$(selectors.launch).disabled),
    dialog: d ? {action:resultId($(selectors.action)),
      current:resultId(d.querySelector(selectors.result+"[aria-current=true]")),
      results:list, filter:cast($(selectors.search)?.value)} : null };
};
function hit(kind, which) {
  if (!Object.hasOwn(selectors, kind)) return null;
  let candidates = [...document.querySelectorAll(selectors[kind])];
  if (kind === "result") candidates = candidates.filter(e=>resultId(e)===which);
  if (candidates.length!==1) return null;
  const el=candidates[0];
  if (el.disabled || el.closest("[inert]")) return null;
  const r=el.getBoundingClientRect();
  if (r.width < 5 || r.height < 5) return null;
  for (const fraction of [0.5, 0.25, 0.75]) {
    const x=r.left+fraction*r.width, y=r.top+r.height/2;
    if (el.contains(document.elementFromPoint(x,y))) {
      const d=devicePixelRatio;
      return [Math.round(x*d), Math.round(y*d), Math.round(innerWidth*d), Math.round(innerHeight*d)];
    }
  }
  return null;
}
Object.defineProperty(window,"__owned540",{value:Object.freeze({read,hit,bindTerminal})});
return true;
