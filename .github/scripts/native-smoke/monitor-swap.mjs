// Manual-only route. Browser input is delivered by the owned CDP/X11 transport.
// Never inject Tauri calls or key/activation events. On WebView2 ONLY, acquire
// the exact button by programmatic focus as an explicit test setup; this is NOT
// evidence of keyboard traversal. All measured key and pointer actions stay native.
import { readdir } from 'node:fs/promises'
import { readEvidence } from './evidence.mjs'
import { requireThat, until } from './host.mjs'

const pane = n => `.terminal-stack > .terminal-pane:nth-child(${n})`
const tab = n => `.terminal-tab:nth-child(${n})`
const monitor = '.terminal-pane.is-monitor'
const caption = monitor + ' .terminal-monitor-caption'
const button = caption + ' > button.terminal-monitor-swap'
const q = css => `document.querySelector(${JSON.stringify(css)})`
const held = '__ompSmokeMonitorKey'
const nodes = '__ompSmokeMonitorNodes'
const setup = '__ompSmokeMonitorFocusSetup'
const labels = ['activealpha' + 'a'.repeat(69), 'w'.repeat(80)]
// Exactly one connected, enabled, hit-testable button of the retained pair.
// One focus call, no fallback or activation. Keep observing role classes until
// the caller rechecks the same pane trees and exact raw receiver receipts.
export function windowsFocusSetupExpression(from, to) {
  return `(() => {
    if (Object.hasOwn(window, '${setup}')) return false
    const a = window.${nodes}?.[${from - 1}]?.[0], p = window.${nodes}?.[${to - 1}]?.[0]
    const b = ${q(button)}, label = ${JSON.stringify('Work here, monitor ' + labels[from - 1])}
    const roles = (el, cls = el.className) => {
      const flags = cls.split(/\\s+/)
      return flags.includes('is-active') === (el === a) && flags.includes('is-monitor') === (el === p)
    }
    const valid = () => {
      if (!document.hasFocus() || !a?.isConnected || !p?.isConnected || a === p ||
          !roles(a) || !roles(p) || document.querySelectorAll('.terminal-pane.is-active').length !== 1 ||
          document.querySelectorAll('.terminal-pane.is-monitor').length !== 1 ||
          ${q(pane(from))} !== a || ${q(pane(to))} !== p ||
          !(b instanceof HTMLButtonElement) || !b.isConnected ||
          document.querySelectorAll('${button}').length !== 1 || ${q(button)} !== b ||
          b.closest('.terminal-pane') !== p || b.matches(':disabled') ||
          b.closest('[inert], [hidden], [aria-hidden=true], [aria-disabled=true]') ||
          b.getAttribute('aria-label') !== label || b.title !== label || b.textContent.trim() !== 'Work here') return false
      for (let node=b; node; node=node.parentElement) {
        const style = getComputedStyle(node)
        if (style.visibility !== 'visible' || style.display === 'none' || !(Number(style.opacity) > 0)) return false
      }
      const r = b.getBoundingClientRect()
      return b.getClientRects().length > 0 && r.width > 0 && r.height > 0 &&
        r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
        b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
    }
    if (!valid()) return false
    let changed = false
    const check = records => { if (records.some(r => !roles(r.target, r.oldValue ?? ''))) changed = true }
    const observer = new MutationObserver(check)
    for (const el of [a,p]) observer.observe(el,{attributes:true,attributeFilter:['class'],attributeOldValue:true})
    try { b.focus({preventScroll:true}) } catch { observer.disconnect(); return false }
    if (!valid() || document.activeElement !== b) { observer.disconnect(); return false }
    window.${setup} = { finish: () => {
      check(observer.takeRecords()); observer.disconnect(); delete window.${setup}
      return !changed && valid() && document.activeElement === b
    } }
    return true
  })()`
}
export const finishWindowsFocusSetup = `window.${setup}?.finish() === true`

export async function exerciseSwap({ file, root, host, startTab, click, wait, record, focused, capture, stop }) {
  const ids = [await startTab(1), await startTab(2)]
  const read = (name, limit) => readEvidence(file(name), limit)?.toString('latin1')
  const pids = ids.map(id => read('pid-' + id, 16))
  requireThat(ids[0] !== ids[1] && pids.every(pid => /^[1-9][0-9]{0,9}\n$/.test(pid)) && pids[0] !== pids[1], 'swap-identity')
  const seen = ['', '']
  requireThat(['WebView2', 'WebKitGTK'].includes(host.engine), 'swap-focus-setup')
  const programmatic = host.engine === 'WebView2'
  let focusSetups = 0
  // The product has no public DOM terminal ID. Retain the actual pane, host,
  // xterm root and textarea objects; independently bind each index to its PID through input.
  const snapshot = `[...document.querySelectorAll('.terminal-stack > .terminal-pane')].map(p =>
    [p, ...['.terminal-host','.terminal-host .xterm','.terminal-host .xterm-helper-textarea'].map(css =>
      p.querySelectorAll(css).length === 1 ? p.querySelector(css) : null)])`
  requireThat(await host.evaluate(`(() => {
    const rows = ${snapshot}
    if (Object.hasOwn(window, '${nodes}') || rows.length !== 2 || rows.flat().some(el => !el) ||
        new Set(rows.flat()).size !== 8) return false
    window.${nodes} = rows; return true
  })()`), 'swap-identity')
  async function sameDom() {
    requireThat(await host.evaluate(`(() => {
      const now = ${snapshot}, originals = window.${nodes}
      return now.length === 2 && now.every((row,i) => row.every((el,j) => el === originals[i][j]))
    })()`), 'swap-identity')
  }
  async function proof() {
    const actual = (await readdir(root)).filter(name => /^terminal-/.test(name)).sort()
    const expected = [...ids].sort()
    requireThat(actual.length === 2 && actual.every((id, i) => id === expected[i]) &&
      read('swap-actor', 2) === 'PP' && ids.every((id, i) => read('pid-' + id, 16) === pids[i]), 'swap-identity')
    await until('swap-wire', () => ids.every((id, i) => read('wire-' + id, 96) === seen[i]))
  }
  async function normal(n) {
    await click(tab(n) + ' > button:first-child')
    await wait('tab-focus', `${q(tab(n) + '.is-active')} && ${q(pane(n) + '.is-active')} && ${focused}`)
  }
  async function challenge(n, text, calibration = false) {
    await wait('input-focused', `${q(pane(n) + '.is-active')} && ${focused}`)
    await host.text(text)
    if (calibration) await host.swapKey('Space')
    await host.swapKey('Enter')
    seen[n - 1] += text + (calibration ? ' ' : '') + '\r'
    await proof()
  }
  async function split(active, preview, focus = false) {
    await sameDom()
    await wait('swap-split', `(() => {
      const qa = css => [...document.querySelectorAll(css)]
      const p = ${q(pane(preview) + '.is-monitor')}, a = ${q(pane(active) + '.is-active')}, b = ${q(button)}
      const title = ${q(tab(active) + ' .terminal-tab-label')}?.textContent, otherTitle = ${q(tab(preview) + ' .terminal-tab-label')}?.textContent
      return qa('.terminal-pane').length === 2 && qa('.terminal-tab').length === 2 && p && a && p !== a &&
        qa('.terminal-pane.is-active').length === 1 && qa('.terminal-pane.is-monitor').length === 1 &&
        ${q(tab(active) + '.is-active')} && p.querySelector('.terminal-pane-console[inert] .xterm-helper-textarea') &&
        a.querySelector('.terminal-pane-console:not([inert]) .xterm-helper-textarea') &&
        b && qa('${button}').length === 1 && b.getClientRects().length && !b.disabled && !b.closest('[inert]') &&
        title === ${JSON.stringify(labels[active - 1])} && otherTitle === ${JSON.stringify(labels[preview - 1])} &&
        p.getAttribute('aria-label') === 'Preview · no input: ' + otherTitle && p.querySelector('.terminal-monitor-caption > strong')?.textContent === otherTitle &&
        b.getAttribute('aria-label') === 'Work here, monitor ' + title && b.title === 'Work here, monitor ' + title &&
        b.textContent.trim() === 'Work here' && ${focus ? focused : 'true'}
    })()`)
  }
  async function focusButton(from, to) {
    if (programmatic) {
      // Windows-only setup: do not click static text, issue Tab, or retry focus.
      await split(from, to)
      await proof()
      requireThat(await host.evaluate(windowsFocusSetupExpression(from, to)), 'swap-focus-setup')
      await split(from, to)
      await proof()
      requireThat(await host.evaluate(finishWindowsFocusSetup), 'swap-focus-setup')
      focusSetups++
      return
    }
    // The noninteractive caption text immediately precedes the action. A real click
    // establishes the sequential focus origin; a trusted Tab must land on the action.
    await click(caption + ' > strong')
    await host.swapKey('Tab')
    await wait('swap-key', `document.hasFocus() && document.activeElement === ${q(button)}`)
    focusSetups++
  }
  async function swap(from, to, key) {
    await split(from, to)
    await focusButton(from, to)
    const value = key === 'Space' ? ' ' : key
    requireThat(await host.evaluate(`(() => {
      if (Object.hasOwn(window, '${held}')) return false
      const b = ${q(button)}, a = ${q(pane(from))}, value = ${JSON.stringify(value)}
      const s = { downs:0, repeats:0, ups:0, bad:false, changes:0 }; window.${held} = s
      const observe = e => {
        if (!e.isTrusted || e.key !== value || e.target !== b || e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || e.isComposing) { s.bad = true; return }
        if (e.type === 'keyup') s.ups++
        else if (e.repeat) s.repeats++
        else s.downs++
      }
      b.addEventListener('keydown', observe, {capture:true, passive:true})
      b.addEventListener('keyup', observe, {capture:true, passive:true})
      const observer = new MutationObserver(records => {
        const flags = records.map(r => (r.oldValue ?? '').split(/\\s+/).includes('is-active'))
        flags.push(a.classList.contains('is-active'))
        for (let i=1;i<flags.length;i++) if (flags[i] !== flags[i-1]) s.changes++
      })
      observer.observe(a,{attributes:true,attributeFilter:['class'],attributeOldValue:true})
      s.clean = () => { observer.disconnect(); b.removeEventListener('keyup',observe,true); b.removeEventListener('keydown',observe,true); delete window.${held} }
      return true
    })()`), 'swap-key')
    await host.swapKey(key, async () => {
      await wait('swap-key', `window.${held}.downs === 1 && window.${held}.repeats >= 1 && !window.${held}.bad &&
        window.${held}.ups === 0 && window.${held}.changes === 0 && document.activeElement === ${q(button)}`)
      await proof()
    })
    await split(to, from, true)
    requireThat(await host.evaluate(`(()=>{const s=window.${held}; const ok=!s.bad && s.downs===1 && s.ups===1 &&
      s.repeats>=1 && s.changes===1; s.clean(); return ok})()`), 'swap-key')
    await proof()
  }

  async function retargetedRepeat() {
    await split(1, 2)
    await focusButton(1, 2)
    // Register before the product's per-held-key window capture is installed.
    // The guard may stop an observed repeat/release before document capture.
    requireThat(await host.evaluate(`(() => {
      if (Object.hasOwn(window, '${held}')) return false
      const b = ${q(button)}, a = window.${nodes}[0], p = window.${nodes}[1]
      const t = a[3], screen = a[2].querySelector('.xterm-screen')
      if (!b || document.activeElement !== b || !screen) return false
      const s = { downs:0, buttonRepeats:0, retargetRepeats:0, ups:0, clicks:0, bad:false, changes:0 }; window.${held} = s
      const key = e => {
        if (!e.isTrusted || e.key !== 'Enter' || e.code !== 'Enter' ||
            e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || e.isComposing) { s.bad = true; return }
        if (e.type === 'keyup') {
          if (e.repeat || e.target !== t || document.activeElement !== t || !s.retargetRepeats) s.bad = true
          else s.ups++
        } else if (e.repeat) {
          if (e.target === b && !s.clicks) s.buttonRepeats++
          else if (e.target === t && document.activeElement === t && s.clicks === 1) s.retargetRepeats++
          else s.bad = true
        } else {
          if (e.target !== b || document.activeElement !== b) s.bad = true
          else s.downs++
        }
      }
      const mouse = e => {
        if (!e.isTrusted || e.button !== 0 || !screen.contains(e.target) || s.downs !== 1 || s.ups) s.bad = true
        else s.clicks++
      }
      const observer = new MutationObserver(records => {
        for (const [el, role] of [[a[0], 'is-active'], [p[0], 'is-monitor']]) {
          const flags = records.filter(r=>r.target===el).map(r => (r.oldValue ?? '').split(/\\s+/).includes(role))
          flags.push(el.classList.contains(role))
          for (let i=1;i<flags.length;i++) if (flags[i] !== flags[i-1]) s.changes++
        }
      })
      for (const pane of [a[0],p[0]]) observer.observe(pane,{attributes:true,attributeFilter:['class'],attributeOldValue:true})
      window.addEventListener('keydown', key, {capture:true, passive:true})
      window.addEventListener('keyup', key, {capture:true, passive:true})
      window.addEventListener('mousedown', mouse, {capture:true, passive:true})
      s.clean = () => { observer.disconnect(); window.removeEventListener('keydown',key,true); window.removeEventListener('keyup',key,true)
        window.removeEventListener('mousedown',mouse,true); delete window.${held} }
      return true
    })()`), 'swap-retarget-key')
    await host.swapKey('Enter', async () => {
      await wait('swap-retarget-key', `window.${held}.downs===1 && window.${held}.clicks===1 &&
        window.${held}.retargetRepeats>=1 && window.${held}.ups===0 && window.${held}.changes===0 &&
        !window.${held}.bad && ${focused}`)
      await proof()
    }, async () => {
      await wait('swap-retarget-key', `window.${held}.downs===1 && !window.${held}.bad &&
        window.${held}.changes===0 && document.activeElement === ${q(button)}`)
      await click(pane(1) + ' .terminal-host .xterm-screen')
      await wait('swap-retarget-key', `window.${held}.clicks===1 && ${focused} && !window.${held}.bad`)
    })
    await wait('swap-retarget-key', `window.${held}.ups===1 && window.${held}.changes===0 && !window.${held}.bad`)
    requireThat(await host.evaluate(`(()=>{const s=window.${held}; const ok=!s.bad && s.downs===1 && s.clicks===1 &&
      s.retargetRepeats>=1 && s.ups===1 && s.changes===0; s.clean(); return ok})()`), 'swap-retarget-key')
    await split(1, 2, true)
    await proof()
    await challenge(1, 'alpha', true) // Fresh post-cancellation keys must still reach the original actor.
  }

  async function pointerSwap(from, to) {
    await split(from, to)
    requireThat(await host.evaluate(`(() => {
      if (Object.hasOwn(window, '${held}')) return false
      const b = ${q(button)}, s = { clicks:0,bad:false }; window.${held} = s
      const observe = e => { if (!e.isTrusted || e.target !== b || e.button !== 0 || !e.detail) s.bad=true; else s.clicks++ }
      window.addEventListener('click',observe,{capture:true,passive:true})
      s.clean = () => { window.removeEventListener('click',observe,true); delete window.${held} }; return true
    })()`), 'swap-pointer')
    await click(button)
    await split(to, from, true)
    requireThat(await host.evaluate(`(()=>{const s=window.${held}; const ok=!s.bad && s.clicks===1; s.clean(); return ok})()`), 'swap-pointer')
    await proof()
  }

  async function rename(n) {
    await click('.terminal-tab-label-trigger')
    const input = '[aria-modal=true].terminal-tab-label-dialog input[aria-label="Working name"]'
    await wait('swap-layout', `document.activeElement === ${q(input)} && ${q(input)}.value === ''`)
    await host.text(labels[n-1])
    await wait('swap-layout', `${q(input)}.value === ${JSON.stringify(labels[n-1])}`)
    await click('[aria-modal=true].terminal-tab-label-dialog button[type=submit]')
    await wait('swap-layout', `!${q('[aria-modal=true]')} && ${q(tab(n) + ' .terminal-tab-label')}.textContent === ${JSON.stringify(labels[n-1])}`)
  }

  await host.resize(1280, 820)
  await wait('swap-layout', 'innerWidth >= 1180 && innerWidth <= 1330 && innerHeight >= 715 && innerHeight <= 865')
  await challenge(2, 'beta', true)
  // Two distinct ordinary working labels; the preview title deliberately overflows.
  await rename(2)
  await normal(1)
  await challenge(1, 'alpha', true)
  await rename(1)
  record('swap-calibrated')
  await click('.terminal-monitor-trigger')
  await click('[aria-modal=true] button.terminal-tab-picker-result')
  await split(1, 2)
  await capture('monitor-swap-compact')
  record('swap-layout')
  await retargetedRepeat()
  record('swap-retargeted')
  await swap(1, 2, 'Enter')
  await challenge(2, 'beta')
  record('swap-enter')
  await swap(2, 1, 'Space')
  await challenge(1, 'alpha')
  record('swap-space')
  await pointerSwap(1, 2)
  await challenge(2, 'beta')
  await pointerSwap(2, 1)
  await challenge(1, 'alpha')
  record('swap-pointer')
  // An ordinary tab click hides the pinned preview; returning restores the same pin.
  await normal(2)
  await wait('swap-normal', `!${q(monitor)}`)
  await sameDom()
  await normal(1)
  await split(1, 2, true)
  record('swap-normal')
  // Close in-band, with exact byte receipts for both through graceful raw-mode restore.
  for (const n of [2, 1]) {
    await normal(n)
    await challenge(n, 'exit')
    await until('swap-wire', () => {
      try { return read('done-' + ids[n-1], 2) === 'ok' } catch (e) { if (e.code !== 'ENOENT') throw e; return false }
    })
    await wait('successful-exit', `!!${q(tab(n) + '.is-active.is-exited > button[aria-label*="Process completed successfully"]')}`)
  }
  await stop()
  await proof()
  record('swap-closed')
  requireThat(focusSetups === 3, 'swap-focus-setup')
  return { focusSetup: programmatic ? 'programmatic-webview-focus' : 'trusted-caption-tab', interactiveReceiverStarts: 2, stableReceiverIdPidPairs: 2, stablePaneHostTrees: 2, calibratedRawPtys: 2, trustedRepeatEnter: true,
    trustedRepeatSpace: true, retargetedRepeatCancelled: true, freshKeysAfterCancel: true, compactLongCaption: true, distinctTitles: true, trustedPointerSwaps: 2, oneSwapPerRelease: true, previewInert: true, exactInputBoth: true,
    ordinarySelectionPreserved: true, gracefulReceiverExits: 2 }
}
