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

// Manual-only geometry. These boxes are not baseline scenes and never enter all/schedule.
export const manualRegions = {
  'monitor-swap-compact': ['.terminal-pane.is-monitor .terminal-monitor-caption > span',
    '.terminal-pane.is-monitor .terminal-monitor-caption > button.terminal-monitor-swap'],
}
const region = name => regions[name] ?? manualRegions[name]

// Targeted Markdown witnesses retain the same measured scene as the full run.
export const measuredScenes = requested => requested === 'all' ? Object.keys(regions) :
  requested === 'Markdown' ? ['markdown'] : requested === 'TerminalMonitorSwap' ? ['monitor-swap-compact'] : []

// Only prepare is allowed to scroll, and only the owned transcript viewport.
// Geometry probes must be read-only and refuse a partially clipped table or code.
function markdownVisible(prepare) {
  const readers = document.querySelectorAll('.transcript-panel .transcript-scroll')
  if (readers.length !== 1) return false
  const reader = readers[0]
  const pres = reader.querySelectorAll('.transcript-entry .markdown-content pre')
  const tables = reader.querySelectorAll('.transcript-entry .markdown-content table')
  if (pres.length !== 1 || tables.length !== 1) return false
  const pre = pres[0], table = tables[0], cells = [...table.querySelectorAll('th,td')]
  if (cells.length !== 4 || table.querySelectorAll('tr').length !== 2) return false
  const bounds = reader.getBoundingClientRect()
  const left = bounds.left + reader.clientLeft, top = bounds.top + reader.clientTop
  const right = left + reader.clientWidth, bottom = top + reader.clientHeight
  const rect = table.getBoundingClientRect()
  if (rect.height > reader.clientHeight || rect.width > reader.clientWidth) return false
  if (prepare && rect.bottom > bottom) {
    reader.scrollTop += Math.ceil(rect.bottom - bottom)
    return false // remeasure after the scroll
  }
  if (prepare && rect.top < top) {
    reader.scrollTop += Math.floor(rect.top - top)
    return false
  }
  const whole = el => {
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0 || r.left < left || r.right > right ||
        r.top < top || r.bottom > bottom ||
        !el.contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2))) return false
    // A code block or table wrapper can clip edges without obscuring the center.
    // Fractional client boxes are integer-rounded by CSSOM; allow at most half a pixel.
    for (let ancestor = el.parentElement; ancestor && ancestor !== reader; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor), clip = ancestor.getBoundingClientRect()
      const x = clip.left + ancestor.clientLeft, y = clip.top + ancestor.clientTop
      if (style.overflowX !== 'visible' &&
          (r.left < x - 0.5 || r.right > x + ancestor.clientWidth + 0.5)) return false
      if (style.overflowY !== 'visible' &&
          (r.top < y - 0.5 || r.bottom > y + ancestor.clientHeight + 0.5)) return false
    }
    return true
  }
  return whole(pre) && whole(table) && cells.every(whole)
}

export function prepareMarkdown() {
  return `(${markdownVisible})(true)`
}

// A real compact split with the deliberately overflowing, synthetic working title.
// Only the title may be ellipsized; the read-only status and action must remain usable.
function monitorVisible() {
  const active = document.querySelectorAll('.terminal-stack > .terminal-pane.is-active')
  const preview = document.querySelectorAll('.terminal-stack > .terminal-pane.is-monitor')
  if (active.length !== 1 || preview.length !== 1) return false
  const p = preview[0], a = active[0].getBoundingClientRect(), m = p.getBoundingClientRect()
  if (a.width < 380 || a.width > 650 || m.width < 380 || m.width > 650 ||
      Math.abs(a.top - m.top) > 2 || a.right > m.left + 1) return false
  const caption = p.querySelector('.terminal-monitor-caption'), status = caption?.querySelector(':scope > span')
  const title = caption?.querySelector(':scope > strong'), button = caption?.querySelector(':scope > button.terminal-monitor-swap')
  if (!caption || !status || !title || !button || status.textContent !== 'Preview · no input' ||
      title.textContent !== 'w'.repeat(80) || button.textContent.trim() !== 'Work here' ||
      button.disabled || button.closest('[inert]') || title.clientWidth < 5 ||
      title.scrollWidth <= title.clientWidth + 1 || getComputedStyle(title).textOverflow !== 'ellipsis' ||
      getComputedStyle(title).overflowX === 'visible') return false
  const bounds = caption.getBoundingClientRect(), [s,t,b] = [status,title,button].map(el=>el.getBoundingClientRect())
  const inside = r => r.width > 0 && r.height > 0 && r.left >= bounds.left - 0.5 && r.right <= bounds.right + 0.5 &&
    r.top >= bounds.top - 0.5 && r.bottom <= bounds.bottom + 0.5 && r.left >= m.left && r.right <= m.right + 0.5
  return [s,t,b].every(inside) && s.right <= t.left + 0.5 && t.right <= b.left + 0.5 &&
    s.right < b.left && b.width >= 45 && b.height >= 20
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
  const selectors = region(name)
  const valid = selectors && scene && validFrame(scene.width, scene.height) && Object.keys(scene).length === 3 &&
    Array.isArray(scene.boxes) && scene.boxes.length === selectors.length && scene.boxes.every(box =>
      Array.isArray(box) && box.length === 4 && box.every(Number.isSafeInteger) && box[0] >= 0 && box[1] >= 0 &&
      box[2] >= 5 && box[3] >= 5 && box[0] + box[2] <= scene.width && box[1] + box[3] <= scene.height)
  if (name !== 'monitor-swap-compact' || !valid) return valid
  const [[sx,sy,sw,sh],[bx,by,bw,bh]] = scene.boxes
  return scene.width >= 1180 && scene.width <= 1330 && scene.height >= 715 && scene.height <= 865 &&
    sw >= 50 && sh >= 10 && bw >= 45 && bh >= 20 &&
    sx + sw <= bx && sy < by + bh && by < sy + sh
}

export function geometry(name) {
  const expression = `(${measure})(${JSON.stringify(region(name))})`
  if (name === 'monitor-swap-compact') return `(${monitorVisible})() && ${expression}`
  return name === 'markdown' ? `(${markdownVisible})(false) && ${expression}` : expression
}
