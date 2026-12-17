// Called once only in the inert WinForms host. Never install the fixture in Desktop.
const sentinel = document.querySelector("#dot-proof");
if (!sentinel || sentinel.textContent !== "owned-webview-sentinel" ||
    location.href !== "about:blank" || window.__enterTrace) return false;

const entry = document.createElement("input");
entry.id = "entry";
entry.autocomplete = "off";
entry.style.cssText = "position:fixed;left:15%;top:30%;width:70%;height:40%;box-sizing:border-box";
const neighbor = document.createElement("input");
neighbor.id = "neighbor";
neighbor.autocomplete = "off";
document.body.append(entry, neighbor);

function label(element) {
  return element === window ? "window" : element === entry ? "entry" :
    element === neighbor ? "neighbor" : "other";
}
const state = () => ({ active: label(document.activeElement), focused: document.hasFocus() });
const trace = [];
let overflow = false;
function observe(event) {
  if (trace.length >= 96) {
    overflow = true;
    return;
  }
  const row = { seq: trace.length, type: event.type, target: label(event.target),
    trusted: event.isTrusted, ...state() };
  if (event instanceof KeyboardEvent) {
    Object.assign(row, { key: event.key === "Enter" ? "Enter" : "other",
      code: event.code === "Enter" ? "Enter" : event.code === "NumpadEnter" ? "NumpadEnter" : "other",
      location: event.location, repeat: event.repeat, composing: event.isComposing,
      modifiers: event.ctrlKey || event.shiftKey || event.altKey || event.metaKey });
  }
  if (event instanceof MouseEvent) {
    Object.assign(row, { button: event.button, buttons: event.buttons,
      mouse: event.pointerType === "mouse", detail: event.detail });
  }
  // The next synchronous WebDriver read runs after propagation. A capture-time microtask
  // could run before a later listener calls preventDefault, so retain the native event.
  trace.push({ row, event });
}
for (const type of ["keydown", "keyup", "focus", "blur", "pointerdown", "pointerup", "click"]) {
  window.addEventListener(type, observe, { capture: true, passive: true });
}
Object.defineProperty(window, "__enterTrace", { value: () => ({ ...state(), overflow,
  rows: trace.map(({ row, event }) => ({ ...row, prevented: event.defaultPrevented })) }) });
return true;
