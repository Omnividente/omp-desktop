// Compare stable controls, not timestamps, temporary paths, PIDs or blinking cursors.
// Each box retains its absolute position, so cropping cannot hide layout shifts.
const home = ['.workspace-heading h1', '.workspace-heading-actions', '.topbar-settings']
export const regions = {
  'interface-1040': home,
  'interface-1400': home,
  'ru-light-1040': home,
  'zh-dark-1400': home,
  'sessions-filtered': ['.project-sessions .session-copy strong', '.project-sessions .session-item .session-transcript'],
  'sessions-opened': ['.transcript-panel .transcript-mode-row'],
  markdown: ['.transcript-entry .markdown-content pre', '.transcript-entry .markdown-content table'],
  'settings-restarted': ['#settings-tab-general', '.workspace-settings-footer .settings-actions'],
  'navigation-focus': ['.terminal-tab.is-active', '.terminal-tab-picker-trigger[aria-keyshortcuts="Control+Shift+F6"]'],
  'terminal-unicode-exit': ['.terminal-pane.is-active .terminal-buffer-find-status', '.terminal-tab.is-active'],
}

// Executed inside the real WebView. No DOM changes or text are returned.
function measure(selectors) {
  if (document.fonts.status !== 'loaded' || devicePixelRatio !== 1) return false
  const boxes = []
  for (const selector of selectors) {
    const nodes = document.querySelectorAll(selector)
    if (nodes.length !== 1) return false
    const el = nodes[0]
    const r = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    if (style.visibility !== 'visible' || Number(style.opacity) === 0 || r.width < 5 || r.height < 5 ||
        r.x < 0 || r.y < 0 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1 ||
        (el.clientWidth && el.scrollWidth > el.clientWidth + 1) ||
        !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) return false
    let top = r.top, bottom = r.bottom
    if (el.clientHeight && el.scrollHeight > el.clientHeight + 1) {
      // Chromium counts Segoe UI glyph overhang in scrollHeight. Include the
      // entire visible text run, but never accept clipping or an extra line.
      if (style.overflowY !== 'visible' || el.childElementCount ||
          !(Math.abs(parseFloat(style.lineHeight) - r.height) <= 1)) return false
      const range = document.createRange()
      range.selectNodeContents(el)
      const lines = range.getClientRects()
      if (lines.length !== 1 || lines[0].left < r.left - 1 || lines[0].right > r.right + 1) return false
      top = Math.floor(Math.min(top, lines[0].top))
      bottom = Math.ceil(Math.max(bottom, lines[0].bottom))
      if (top < 0 || bottom > innerHeight || bottom < r.top + el.scrollHeight - 1) return false
      for (let parent = el.parentElement; parent; parent = parent.parentElement) {
        if (getComputedStyle(parent).overflowY === 'visible') continue
        const start = parent.getBoundingClientRect().top + parent.clientTop
        if (top < start || bottom > start + parent.clientHeight) return false
      }
    }
    const box = [Math.round(r.x), Math.round(top), Math.round(r.width), Math.round(bottom - top)]
    if (boxes.some(([x, y, w, h]) => x < r.right - 1 && x + w > r.x + 1 && y < bottom - 1 && y + h > top + 1)) return false
    boxes.push(box)
  }
  return { width: innerWidth, height: innerHeight, boxes }
}

export function validFrame(width, height) {
  return Number.isSafeInteger(width) && width > 0 && width <= 2048 &&
    Number.isSafeInteger(height) && height > 0 && height <= 1400
}

// Never forward arbitrary strings or coordinates from a report into artifacts.
export function validScene(scene, name) {
  return scene && validFrame(scene.width, scene.height) && Object.keys(scene).length === 3 &&
    Array.isArray(scene.boxes) && scene.boxes.length === regions[name].length && scene.boxes.every(box =>
      Array.isArray(box) && box.length === 4 && box.every(Number.isSafeInteger) && box[0] >= 0 && box[1] >= 0 &&
      box[2] >= 5 && box[3] >= 5 && box[0] + box[2] <= scene.width && box[1] + box[3] <= scene.height)
}

export function geometry(name) {
  return `(${measure})(${JSON.stringify(regions[name])})`
}
