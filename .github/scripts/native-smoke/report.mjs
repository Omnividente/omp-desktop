import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { readEvidence } from './evidence.mjs'
import { safeNativeFailure } from './transport-diagnostics.mjs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { crc32, inflateSync } from 'node:zlib'
import { regions, measuredScenes, validFrame, validScene } from './visual/regions.mjs'

const all = ['Interface', 'Sessions', 'Markdown', 'Resume', 'Settings', 'Navigation', 'Terminal']
const scenarioNames = [...all, 'PlainNewSettings', 'TerminalMonitorSwap', 'SettingsFonts', 'SessionCopy', 'ProviderSettings', 'ContinuedResponse', 'ShakeHistory', 'ArchiveTrust']
const plans = { all, PlainNewSettings: ['PlainNewSettings'], TerminalMonitorSwap: ['TerminalMonitorSwap'], ProviderSettings: ['ProviderSettings'], SessionCopy: ['SessionCopy'], Sessions: ['Sessions', 'Resume'], Markdown: ['Sessions', 'Markdown'],
  ArchiveEnter: ['Sessions', 'Resume'], Interface: ['Interface'], Settings: ['Settings'], SettingsFonts: ['SettingsFonts'],
  ShakeHistory: ['ShakeHistory'], ArchiveTrust: ['ArchiveTrust'], ContinuedResponse: ['ContinuedResponse'], Navigation: ['Navigation'], Terminal: ['Terminal'] }

export function terminalProgram(requested) {
  return requested === 'ProviderSettings' ? 'synthetic offline metadata receiver' : 'synthetic offline PTY receiver'
}

// Browser-side probe used only by the explicit ordinary New witness.
export function plainNewLayout(selector) {
  return `(() => {
    if (Math.abs(innerWidth - 1040) > 50 || Math.abs(innerHeight - 710) > 90) return false
    const b = document.querySelector('.workspace-heading .workspace-new'), s = document.querySelector('.workspace-launch-settings'), p = document.querySelector('.workspace-launch-declaration'),
      header = document.querySelector('.workspace-heading'), pane = document.querySelector('.workspace-home')
    const within = (r, parent) => r.width > 0 && r.height > 0 && r.left >= parent.left - 1 &&
      r.right <= parent.right + 1 && r.top >= parent.top - 1 && r.bottom <= parent.bottom + 1
    const viewport = {left:0, top:0, right:innerWidth, bottom:innerHeight}
    const shown = el => {
      for (let node = el; node; node = node.parentElement) {
        const style = getComputedStyle(node)
        if (style.display === 'none' || style.visibility !== 'visible' || !(Number(style.opacity) > 0)) return false
      }
      return true
    }
    if (![b,s,p,header,pane].every(el => el && el.clientWidth && el.scrollWidth <= el.clientWidth + 1 &&
        shown(el))) return false
    // A hidden inline element still has textContent and may have Range fragments.
    // Check both actual source descendants and every ancestor through the document.
    if (![...s.querySelectorAll('span,code'), ...p.querySelectorAll('span,code')].every(shown)) return false
    const heading = header.getBoundingClientRect()
    if (![b,s,p].every(el => within(el.getBoundingClientRect(), heading) && within(el.getBoundingClientRect(), viewport))) return false
    const model = s.querySelector('code')
    if (!model || model.textContent !== ${JSON.stringify(selector)}) return false
    const fragments = el => { const range = document.createRange(); range.selectNodeContents(el); return [...range.getClientRects()] }
    const boxes = fragments(model)
    if (new Set(boxes.map(r => Math.round(r.top))).size < 2) return false
    return [s,p].every(row => [...row.children].every(child => {
      const range = fragments(child); return range.length && range.every(r => within(r, row.getBoundingClientRect()) && within(r, viewport))
    }))
  })()`
}

// The fixture header remains valid in the 2 MiB discovery window but is
// incomplete in the 48 KiB project dialogue header read.
export function archiveTrustHeader(header) {
  const withPad = { ...header, fixturePadding: '' }
  const bytes = 50 * 1024 - Buffer.byteLength(JSON.stringify(withPad))
  if (bytes < 1) throw Error('archive-catalog')
  return JSON.stringify({ ...withPad, fixturePadding: 'x'.repeat(bytes) })
}

// Verify actual visible text fragments, not just mounted virtual rows or textContent.
export function archiveTrustVisible(entries, within) {
  return `(() => {
    const scope = document.querySelector(${JSON.stringify(within)})
    if (!scope) return false
    const bounds = scope.getBoundingClientRect()
    return ${JSON.stringify(entries)}.every(([selector, text]) => {
      const nodes = document.querySelectorAll(selector), el = nodes[0]
      if (nodes.length !== 1 || el.innerText.trim() !== text) return false
      let left = Math.max(0, bounds.left), top = Math.max(0, bounds.top)
      let right = Math.min(innerWidth, bounds.right), bottom = Math.min(innerHeight, bounds.bottom)
      const clips = overflow => /^(hidden|clip|auto|scroll|overlay)$/.test(overflow)
      for (let node = el; node; node = node.parentElement) {
        const style = getComputedStyle(node)
        if (style.display === 'none' || style.visibility !== 'visible' || !(Number(style.opacity) > 0)) return false
        const clipX = clips(style.overflowX), clipY = clips(style.overflowY)
        if (clipX || clipY) {
          // A nested scrollport can clip a Range inside the outer dialog.
          // Its client area (including RTL scrollbar offset), not border box,
          // is the visible area for each clipped axis.
          const rect = node.getBoundingClientRect()
          if (clipX) {
            left = Math.max(left, rect.left + node.clientLeft)
            right = Math.min(right, rect.left + node.clientLeft + node.clientWidth)
          }
          if (clipY) {
            top = Math.max(top, rect.top + node.clientTop)
            bottom = Math.min(bottom, rect.top + node.clientTop + node.clientHeight)
          }
        }
      }
      const range = document.createRange()
      range.selectNodeContents(el)
      const fragments = [...range.getClientRects()]
      return fragments.length > 0 && fragments.every(r => {
        if (!(r.width > 0 && r.height > 0 && r.left >= left && r.top >= top &&
            r.right <= right && r.bottom <= bottom)) return false
        const inset = Math.min(1, r.width / 4), y = r.top + r.height / 2
        return [r.left + inset, r.left + r.width / 2, r.right - inset]
          .every(x => el.contains(document.elementFromPoint(x, y)))
      })
    })
  })()`
}

const copySteps = ['copy-warning', 'copy-before-confirm', 'copy-persisted', 'copy-no-actor', 'copy-control']

// A reviewed public source literal, not arbitrary WebView text or a dynamic
// path. Read the bound Git object (not working-tree data) without executing it.
export function copyHelpFromSource(source) {
  const block = source.split(/^  en: \{$/m)
  if (block.length !== 2) throw Error('copy-help')
  const rows = [...block[1].split(/^  \},$/m, 1)[0].matchAll(/^    sessionCopyHelp:\s*("(?:[^"\\\r\n]|\\.)*"),$/gm)]
  if (rows.length !== 1) throw Error('copy-help')
  const help = JSON.parse(rows[0][1])
  if (!help.trim() || help !== help.trim() || help.length > 700 || /[\p{C}\p{Zl}\p{Zp}]/u.test(help)) throw Error('copy-help')
  return help
}

export function checkedCopyHelp(env) {
  if (!/^[a-f0-9]{40}$/.test(env.SOURCE_SHA)) throw Error('copy-help')
  return copyHelpFromSource(execFileSync('git', ['-C', 'product', 'cat-file', 'blob', env.SOURCE_SHA + ':src/i18n.ts'],
    { encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }))
}

export function beginScenario(result, name) {
  if (!Object.hasOwn(plans, result.requested) || !plans[result.requested].includes(name) || Object.hasOwn(result.scenarios, name)) {
    throw new Error('scenario-contract')
  }
  result.scenarios[name] = { status: 'running' }
}

export function completeScenarios({ requested, scenarios }, steps) {
  if (typeof requested !== 'string' || !Object.hasOwn(plans, requested) || !scenarios || typeof scenarios !== 'object' || Array.isArray(scenarios)) return false
  const expected = plans[requested]
  if (requested === 'PlainNewSettings') {
    const route = steps.map(row => row?.step)
    if (route.at(-1) === 'complete') route.pop()
    return isDeepStrictEqual(route, ['fixture','launch','PlainNewSettings','plain-sources','plain-wrap','plain-actor',
      'plain-click','plain-exit','PlainNewSettings-passed']) &&
      isDeepStrictEqual(Object.keys(scenarios), expected) && scenarios.PlainNewSettings?.status === 'passed'
  }
  if (requested === 'TerminalMonitorSwap') {
    const route = steps.map(row => row?.step)
    if (route.at(-1) === 'complete') route.pop()
    return isDeepStrictEqual(route, ['fixture','launch','TerminalMonitorSwap','swap-calibrated','swap-layout','swap-retargeted','swap-enter',
      'swap-space','swap-pointer','swap-normal','swap-closed','TerminalMonitorSwap-passed']) &&
      isDeepStrictEqual(Object.keys(scenarios), expected) && scenarios.TerminalMonitorSwap?.status === 'passed'
  }
  if (requested === 'ArchiveTrust') {
    const route = steps.map(row => row?.step)
    if (route.at(-1) === 'complete') route.pop()
    return isDeepStrictEqual(route, ['fixture','launch','ArchiveTrust','archive-catalog','archive-skipped','archive-hit',
      'archive-dialogue','archive-pair','archive-reader-search','archive-bytes','ArchiveTrust-passed']) &&
      isDeepStrictEqual(Object.keys(scenarios), expected) && scenarios.ArchiveTrust?.status === 'passed'
  }
  if (requested === 'ShakeHistory') {
    const route = steps.map(row => row?.step)
    if (route.at(-1) === 'complete') route.pop()
    return isDeepStrictEqual(route, ['fixture','launch','ShakeHistory','shake-dialogue','shake-dividers','shake-search',
      'shake-jump','shake-source','ShakeHistory-passed']) &&
      isDeepStrictEqual(Object.keys(scenarios), expected) && scenarios.ShakeHistory?.status === 'passed'
  }
  if (requested === 'ContinuedResponse') {
    const route = steps.map(row => row?.step)
    if (route.at(-1) === 'complete') route.pop()
    return isDeepStrictEqual(route, ['fixture','launch','ContinuedResponse','continued-control','continued-partial',
      'continued-final','continued-source','ContinuedResponse-passed']) &&
      isDeepStrictEqual(Object.keys(scenarios), expected) && scenarios.ContinuedResponse?.status === 'passed'
  }
  if (requested === 'ArchiveEnter') {
    const route = steps.map(row => row?.step)
    if (route.at(-1) === 'complete') route.pop()
    return isDeepStrictEqual(route, ['fixture', 'launch', 'Sessions', 'archive-unique-enter', 'archive-reader', 'Sessions-passed',
      'Resume', 'archive-before-resume', 'archive-resume-control', 'Resume-passed']) &&
      isDeepStrictEqual(Object.keys(scenarios), expected) && expected.every(name => scenarios[name]?.status === 'passed')
  }
  if (requested === 'Markdown') {
    const route = steps.map(row => row?.step)
    if (route.at(-1) === 'complete') route.pop()
    return isDeepStrictEqual(route, ['fixture', 'launch', 'Sessions', 'Sessions-passed', 'Markdown', 'markdown-focus-verified', 'Markdown-passed']) &&
      isDeepStrictEqual(Object.keys(scenarios), ['Sessions', 'Markdown']) &&
      scenarios.Sessions?.status === 'passed' && scenarios.Markdown?.status === 'passed'
  }
  if (requested === 'Settings') {
    const route = steps.map(row => row?.step)
    if (route.at(-1) === 'complete') route.pop()
    if (!isDeepStrictEqual(route, ['fixture', 'launch', 'Settings', 'extension-jump-verified', 'saved-on-disk', 'Settings-passed'])) return false
    return isDeepStrictEqual(Object.keys(scenarios), ['Settings']) && scenarios.Settings?.status === 'passed'
  }
  if (requested === 'ProviderSettings') {
    const route = steps.map(row => row?.step)
    if (route.at(-1) === 'complete') route.pop()
    return isDeepStrictEqual(route, ['fixture','launch','ProviderSettings','model-policy','zai-chat-order','provider-labels','zai-account',
      'saved-on-disk','policy-reopened','metadata-checked','ProviderSettings-passed']) &&
      isDeepStrictEqual(Object.keys(scenarios), ['ProviderSettings']) && scenarios.ProviderSettings?.status === 'passed'
  }
  if (requested === 'SettingsFonts') {
    const route = steps.map(row => row?.step)
    if (route.at(-1) === 'complete') route.pop()
    if (!isDeepStrictEqual(route, ['fixture', 'launch', 'SettingsFonts', 'saved-on-disk', 'SettingsFonts-passed'])) return false
  }
  if (requested === 'SessionCopy') {
    const route = steps.map(row => row?.step)
    if (route.at(-1) === 'complete') route.pop()
    return isDeepStrictEqual(route, ['fixture', 'launch', 'SessionCopy', ...copySteps, 'SessionCopy-passed']) &&
      isDeepStrictEqual(Object.keys(scenarios), ['SessionCopy']) && scenarios.SessionCopy?.status === 'passed'
  }
  const pending = new Set(expected)
  const active = new Set()
  for (const [index, row] of steps.entries()) {
    const step = row?.step
    if (typeof step !== 'string') return false
    if (step === 'complete' && index === steps.length - 1) continue
    if (['fixture', 'launch', 'saved-on-disk'].includes(step)) continue
    if (step.endsWith('-passed')) {
      if (!active.delete(step.slice(0, -7))) return false
    } else if (pending.delete(step)) active.add(step)
    else return false
  }
  return !pending.size && !active.size && Object.keys(scenarios).length === expected.length &&
    expected.every(name => Object.hasOwn(scenarios, name) && scenarios[name]?.status === 'passed')
}

export function identity(env, local = false) {
  return { schema: 1, source: env.SOURCE_SHA, witness: local ? 'local-linux' : env.GITHUB_SHA,
    branch: env.SOURCE_BRANCH, run: env.GITHUB_RUN_ID, attempt: env.GITHUB_RUN_ATTEMPT,
    platform: env.RUNNER_OS, requested: env.SCENARIO }
}

// A killed writer leaves the previous complete checkpoint and an unlisted temporary file.
export function save(path, data) {
  const staging = `${path}.${randomUUID()}`
  writeFileSync(staging, Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600 })
  renameSync(staging, path)
}

const codes = new Set(`before-smoke smoke-interrupted smoke-timeout result-invalid result-missing diagnostics-invalid
  plain-sources plain-wrap plain-actor plain-click plain-exit
  scenario-contract native-operation fixture launch saved-on-disk cleanup cleanup-failure failure complete
  swap-focus-setup swap-identity swap-wire swap-split swap-key swap-calibrated swap-layout swap-retarget-key swap-retargeted swap-enter swap-space swap-pointer swap-normal swap-closed
  nonempty-profile known-folders synthetic-surface action-ready owned-frame png viewport-overflow filtered-session
  extension-jump-search extension-jump-anchor extension-jump-tab extension-jump-disk extension-jump-verified copy-focus markdown-focus-verified extension-jump-list
  archive-key archive-noop archive-unique-enter archive-reader archive-return archive-before-resume archive-actor archive-resume-control
  opened-history markdown-structure markdown-visibility dom-code copy-confirmed clipboard-read clipboard-code initial-option option-changed
  save-acknowledged option-persisted process-reused option-after-restart settings-closed resume-target terminal-focus
  pty-receipt input-focused pty-routing successful-exit buffer-focus unicode-roundtrip duplicate-pty picker-shortcut
  picker-open picker-closed tab-focus history-closed driver-request webview-probe-input webview-listener-address
  webview-browser-missing webview-browser-name webview-listener-ancestry webview-probe-query webview-probe-timeout
  webview-probe-executable webview-probe-command webview-probe-result webview-listener desktop-exit webview-page
  ambiguous-page webview-target cdp-timeout cdp-command webview-evaluation webview-version click-target unsupported-key
  webkit-listener wry-session desktop-child webkit-library gtk-ready gtk-window gtk-element gtk-foreground shutdown
  desktop-shutdown localized-layout geometry copy-help copy-select copy-disk copy-actor copy-status
  model-policy zai-chat-order provider-labels zai-account policy-reopened metadata-checked
  archive-catalog archive-skipped archive-hit archive-dialogue archive-pair archive-reader-search archive-bytes
  shake-reader shake-dialogue shake-dividers shake-search shake-jump shake-source
  continued-reader continued-control continued-partial continued-final continued-source
  copy-warning copy-before-confirm copy-persisted copy-no-actor copy-control`.split(/\s+/))

export function failureCode(message) {
  return codes.has(message) ? message : 'native-operation'
}

const events = new Set([...codes, ...scenarioNames, ...scenarioNames.map(name => name + '-passed')])
export function cleanSteps(raw) {
  const steps = []
  if (!Array.isArray(raw)) return steps
  for (const row of raw.slice(0, 64)) {
    if (!events.has(row?.step)) continue
    const item = { step: row.step }
    if (Number.isSafeInteger(row.elapsedMs) && row.elapsedMs >= 0) item.elapsedMs = row.elapsedMs
    if (codes.has(row.code)) item.code = row.code
    if (row.step === 'failure') {
      const detail = safeNativeFailure(row.code, row.nativeFailure)
      if (detail) item.nativeFailure = detail
    }
    if (['host', 'run', 'report', 'clipboard'].includes(row.file) && Number.isSafeInteger(row.line) && row.line > 0) {
      item.file = row.file
      item.line = row.line
    }
    steps.push(item)
  }
  return steps
}

const observations = {
  PlainNewSettings: { distinctSources: 2, orderedDescriptions: true, literalSelectorWrapped: true, compactNoOverflow: true,
    interactiveEntriesBefore: 0, trustedNewClicks: 1, interactiveEntriesAfter: 1, ptyReady: 1, ptyExit: 1, explicitLaunchFlags: 0 },
  ArchiveTrust: { headerBytes: 51200, skippedCoverage: [0, 0, 1], unsearchedNotice: true,
    searchedCoverage: [2, 0, 0], ordinaryHits: 1, exactReaderPath: true, dialogueOnlyRows: 2,
    pairedDividers: 1, summaryTimeRetained: true, triggerAndFallbackVisible: true,
    markerCopyButtonsAbsent: true, rawMarkerSearchMatches: 0, ordinarySearchMatches: 1,
    sourceFilesUnchanged: 3, terminalTabAbsent: true },
  ShakeHistory: { exactReaderPath: true, dialogueOnlyRows: 3, orderedDividers: 2, ordinaryCustomRetained: true,
    markerCopyButtonsAbsent: true, rawSearchMatches: 0, latestDividerJump: true, sessionBytesUnchanged: true, terminalTabAbsent: true },
  ContinuedResponse: { exactReaderPath: true, genuineErrorOutcome: true, continuedPartialWithoutOutcome: true,
    finalSuffixWithoutOutcome: true, sessionBytesUnchanged: true, terminalTabAbsent: true },
  TerminalMonitorSwap: { interactiveReceiverStarts: 2, stableReceiverIdPidPairs: 2, stablePaneHostTrees: 2, calibratedRawPtys: 2, trustedRepeatEnter: true,
    trustedRepeatSpace: true, retargetedRepeatCancelled: true, freshKeysAfterCancel: true, compactLongCaption: true, distinctTitles: true, trustedPointerSwaps: 2, oneSwapPerRelease: true, previewInert: true, exactInputBoth: true,
    ordinarySelectionPreserved: true, gracefulReceiverExits: 2 },
  ProviderSettings: { language: 'en', orderedRoleReadOnly: true, explicitEmpty: true, authErrorModels: 1,
    disabledModels: 1, missingModels: 0, saveClicks: 1, restarted: true, settingPersisted: true,
    immutablePolicyFiles: true, metadataOnly: true, zaiSelector: 'zai/glm-4.7', zaiBeforeAuthError: true,
    zaiLimitedWithChatEstimate: true, zaiMeterUsage: [100, 51, 38] },
  SessionCopy: { language: 'en', confirmClicks: 1, newCopies: 1, sourceIntact: true, artifactCopied: true,
    mediaReferenceRetained: true, sharedBlobIntact: true, workingDirectoryUnchanged: true,
    interactiveReceiverEntriesDuringCopy: 0, separateControlEntries: 1 },
  Sessions: { selection: 'Cobalt report', results: 1 },
  Markdown: { heading: true, fencedCode: true, table: true, clipboard: true },
  Resume: { selection: 'Cobalt report', exactResumePath: true },
  Settings: { restarted: true, completedAnswersExpandFill: true },
  SettingsFonts: { restarted: true, completedAnswersExpandFill: true, saveClicks: 1, closedWithoutDiscard: true,
    fonts: {
      app: { baseline: 'sans-serif', baselineDisk: 'sans-serif', focusedEnd: true, raw: 'sans-serif ',
        acknowledged: 'sans-serif', cleanAfterSave: true, persisted: 'sans-serif',
        restarted: 'sans-serif', cleanAfterRestart: true },
      terminal: { baseline: 'monospace', baselineDisk: 'monospace', focusedEnd: true, raw: 'monospace ',
        acknowledged: 'monospace', cleanAfterSave: true, persisted: 'monospace',
        restarted: 'monospace', cleanAfterRestart: true },
    } },
  Navigation: { independentPtys: 2, focusAndRouting: true, pickerShortcut: true },
  Terminal: { response: 'Ответ alpha 世界', exit: 'success' },
}

function expectedObservation(name, requested, platform) {
  if (name === 'TerminalMonitorSwap' && requested === name) return {
    focusSetup: platform === 'Windows' ? 'programmatic-webview-focus' : platform === 'Linux' ? 'trusted-caption-tab' : undefined,
    ...observations[name],
  }
  if (requested === 'ArchiveEnter' && name === 'Sessions') return { ...observations.Sessions,
    trustedEnters: 4, emptyNoOp: true, noMatchNoOp: true, ambiguousNoOp: true, exactReaderPath: true }
  if (requested === 'ArchiveEnter' && name === 'Resume') return { ...observations.Resume,
    queryPreserved: true, interactiveEntriesBeforeResume: 0, interactiveEntriesAfterResume: 1 }
  if (name === 'Markdown' && requested === 'Markdown') return { ...observations.Markdown, focusRetained: true }
  return name === 'Settings' && requested === 'Settings'
    ? { ...observations.Settings, extensionJump: { anchor: 'settings-panel-extensions', forward: 'Installed', inventoryError: true, settingsBytesUnchanged: true } }
    : observations[name]
}

function cleanScenarios(raw, requested, help, platform) {
  const scenarios = {}
  for (const name of ['PlainNewSettings', 'SessionCopy', 'SettingsFonts', 'ProviderSettings', 'TerminalMonitorSwap', 'ContinuedResponse', 'ShakeHistory', 'ArchiveTrust'].includes(requested) ? [requested] : all) {
    const item = raw?.[name]
    if (!item) continue
    if (item.status !== 'passed') {
      scenarios[name] = { status: 'failed' }
      continue
    }
    const passed = { status: 'passed' }
    if (name === 'SessionCopy') {
      const expected = { status: 'passed', ...observations.SessionCopy, help }
      scenarios[name] = help && isDeepStrictEqual(item, expected) ? expected : { status: 'failed' }
      continue
    }
    if (name === 'ArchiveTrust' || name === 'PlainNewSettings' || name === 'ShakeHistory' || name === 'ContinuedResponse' || name === 'TerminalMonitorSwap' || name === 'ProviderSettings' || name === 'SettingsFonts' || (requested === 'ArchiveEnter' && plans.ArchiveEnter.includes(name)) ||
      (name === requested && ['Settings', 'Markdown'].includes(name))) {
      const expected = { status: 'passed', ...expectedObservation(name, requested, platform) }
      scenarios[name] = isDeepStrictEqual(item, expected) ? structuredClone(expected) : { status: 'failed' }
      continue
    }
    if (name === 'Interface') {
      if (Array.isArray(item.sizes) && item.sizes.length === 2 && item.sizes.every(size =>
        Number.isSafeInteger(size?.width) && Number.isSafeInteger(size?.height))) {
        passed.sizes = item.sizes.map(({ width, height }) => ({ width, height }))
      }
    } else {
      for (const [field, value] of Object.entries(observations[name])) if (item[field] === value) passed[field] = value
    }
    scenarios[name] = passed
  }
  return scenarios
}

const captures = {
  PlainNewSettings: ['plain-new-compact.png'],
  ShakeHistory: ['shake-history.png'],
  ArchiveTrust: ['archive-unsearched.png', 'archive-idle-pair.png'],
  ContinuedResponse: ['continued-response.png'],
  TerminalMonitorSwap: ['monitor-swap-compact.png'],
  ProviderSettings: ['provider-settings.png', 'zai-account.png'],
  SessionCopy: ['session-copy-warning.png'],
  Interface: ['interface-1040.png', 'interface-1400.png'], Sessions: ['sessions-filtered.png', 'sessions-opened.png'],
  Markdown: ['markdown.png'], Resume: [], Settings: ['settings-restarted.png'], SettingsFonts: ['settings-restarted.png'],
  Navigation: ['navigation-focus.png'],
  Terminal: ['terminal-unicode-exit.png'],
}
const images = Object.keys(regions).map(name => name + '.png')

function completeEvidence(result, help) {
  const expected = plans[result.requested]
  return result.binarySha256 && result.engine &&
    (result.requested === 'all' ? isDeepStrictEqual(result.screenshots, images) :
      isDeepStrictEqual(result.screenshots, expected.flatMap(name => captures[name]))) &&
    measuredScenes(result.requested).every(name => validScene(result.visual?.[name], name)) &&
    expected.every(name => name === 'Interface' ? result.scenarios.Interface.sizes?.length === 2 :
      isDeepStrictEqual(result.scenarios[name], { status: 'passed', ...expectedObservation(name, result.requested, result.platform), ...(name === 'SessionCopy' ? { help } : {}) }))
}

// CDP and ImageMagick png24 produce non-interlaced, 8-bit RGB(A) scans.
// Validate the bounded pixel stream and strip metadata before artifact upload.
function cleanCapture(bytes, scene) {
  if (bytes.length < 45 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20)
  if (!validFrame(width, height) || bytes[24] !== 8 || ![2, 6].includes(bytes[25]) ||
      bytes[26] || bytes[27] || bytes[28] || (scene && (width !== scene.width || height !== scene.height))) return
  const pixels = [], chunks = [bytes.subarray(0, 8)]
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset)
    const end = offset + 8 + size
    if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) return
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    if (offset === 8) {
      if (type !== 'IHDR' || size !== 13) return
    } else if (type === 'IDAT') {
      if (pixels.length >= 2048) return
      pixels.push(bytes.subarray(offset + 8, end))
    } else if (type === 'IEND') {
      if (!pixels.length || size || end + 4 !== bytes.length) return
      const stride = 1 + width * (bytes[25] === 2 ? 3 : 4)
      const compressed = Buffer.concat(pixels)
      let decoded
      try {
        decoded = inflateSync(compressed, { maxOutputLength: stride * height, info: true })
      } catch (error) {
        if (error.code === 'ERR_BUFFER_TOO_LARGE' || error.code?.startsWith('Z_')) return
        throw error
      }
      if (decoded.engine.bytesWritten !== compressed.length || decoded.buffer.length !== stride * height) return
      for (let i = 0; i < decoded.buffer.length; i += stride) if (decoded.buffer[i] > 4) return
      chunks.push(bytes.subarray(offset))
      return Buffer.concat(chunks)
    } else if (!/^[a-z][A-Za-z]{3}$/.test(type)) return
    if (type === 'IHDR' || type === 'IDAT') chunks.push(bytes.subarray(offset, end + 4))
    offset = end + 4
  }
}

function readJson(path) {
  try {
    const bytes = readEvidence(path, 65536)
    if (!bytes) return { error: 'result-invalid' }
    const text = bytes.toString('utf8')
    const data = JSON.parse(text)
    // Only accept the writer's serialization for success. JSON.parse alone hides duplicate keys.
    return { data, canonical: JSON.stringify(data, null, 2) === text }
  } catch (error) {
    if (error.code === 'ENOENT') return { error: 'result-missing' }
    if (!(error instanceof SyntaxError || error instanceof RangeError || error.message === 'unsafe-evidence' || error.code === 'ELOOP')) throw error
    return { error: 'result-invalid' }
  }
}

// Runs outside the smoke step, also after a hard timeout. Never copy arbitrary driver, JSON or command data.
export function finalize(env, outcome, readCopyHelp = checkedCopyHelp) {
  const evidence = join(env.RUNNER_TEMP, 'native-evidence')
  const diagnostics = join(env.RUNNER_TEMP, 'native-diagnostics')
  for (const dir of [evidence, diagnostics]) {
    mkdirSync(dir, { recursive: true })
    if (!lstatSync(dir).isDirectory()) throw new Error('unsafe-directory')
  }
  const path = join(evidence, 'result.json'), log = join(diagnostics, 'steps.json')
  const report = readJson(path), trace = readJson(log)
  const raw = report.data, steps = cleanSteps(trace.data)
  const result = { ...identity(env), status: 'failed', scenarios: {}, screenshots: [],
    terminalProgram: terminalProgram(env.SCENARIO), updater: 'out-of-scope' }
  const bound = Object.entries(identity(env)).every(([key, value]) => raw?.[key] === value)
  let brokenCapture = false
  for (const image of env.SCENARIO === 'PlainNewSettings' ? captures.PlainNewSettings : env.SCENARIO === 'TerminalMonitorSwap' ? captures.TerminalMonitorSwap : env.SCENARIO === 'ProviderSettings' ? captures.ProviderSettings : env.SCENARIO === 'SessionCopy' ? captures.SessionCopy : env.SCENARIO === 'ContinuedResponse' ? captures.ContinuedResponse : env.SCENARIO === 'ShakeHistory' ? captures.ShakeHistory : env.SCENARIO === 'ArchiveTrust' ? captures.ArchiveTrust : images) {
    const capture = join(evidence, image)
    let bytes
    try {
      bytes = readEvidence(capture, 8 * 1024 * 1024)
    } catch (error) {
      if (error.code === 'ENOENT') continue
      throw new Error('unsafe-image', { cause: error })
    }
    const name = image.slice(0, -4)
    const scene = measuredScenes(env.SCENARIO).includes(name) && raw?.visual?.[name]
    const sceneValid = validScene(scene, name)
    const clean = bytes && (env.SCENARIO !== 'TerminalMonitorSwap' || (bound && sceneValid)) && cleanCapture(bytes, sceneValid && scene)
    if (!clean) {
      // Upload paths are explicit. Never leave damaged data under a published name.
      renameSync(capture, `${capture}.${randomUUID()}.invalid`)
      brokenCapture = true
      ;(result.invalidScreenshots ??= []).push(image)
    } else {
      if (bytes.length !== clean.length) save(capture, clean)
      result.screenshots.push(image)
    }
  }
  let help
  if (bound) {
    if (env.SCENARIO === 'SessionCopy') {
      try { help = readCopyHelp(env) } catch { /* fail closed; never retain unbound help text */ }
    }
    result.scenarios = cleanScenarios(raw.scenarios, env.SCENARIO, help, result.platform)
    if (measuredScenes(env.SCENARIO).length && raw.visual) {
      result.visual = {}
      for (const name of measuredScenes(env.SCENARIO)) {
        if (validScene(raw.visual[name], name)) result.visual[name] = raw.visual[name]
      }
    }
    if (typeof raw.binarySha256 === 'string' && /^[a-f0-9]{64}$/.test(raw.binarySha256)) result.binarySha256 = raw.binarySha256
    if (raw.engine === (env.RUNNER_OS === 'Windows' ? 'WebView2' : 'WebKitGTK') &&
      typeof raw.version === 'string' && /^\d+(?:\.\d+){1,3}(?:-\d+(?:ubuntu[\d.]+)?)?$/.test(raw.version)) {
      result.engine = raw.engine
      result.version = raw.version
    }
  }
  let failure
  if (outcome === 'skipped') failure = 'before-smoke'
  else if (report.error) failure = report.error
  else if (!bound) failure = 'result-invalid'
  else if (raw.status === 'failed') failure = failureCode(raw.failure)
  else if (outcome !== 'success' || raw.status === 'running') failure = 'smoke-interrupted'
  else if (!trace.canonical || !isDeepStrictEqual(trace.data, steps) || steps.at(-1)?.step !== 'complete') failure = 'diagnostics-invalid'
  else if (brokenCapture) failure = 'png'
  else if (!completeScenarios(raw, steps)) failure = 'scenario-contract'
  else if (!report.canonical || !completeEvidence(result, help) || !isDeepStrictEqual(raw, { ...result, status: 'passed' })) failure = 'result-invalid'
  if (failure) {
    // The opt-in receipt describes one completed route, never partial positive proof.
    if (env.SCENARIO === 'ArchiveEnter') {
      for (const name of plans.ArchiveEnter) if (result.scenarios[name]) result.scenarios[name] = { status: 'failed' }
    }
    if (env.SCENARIO === 'Settings' && result.scenarios.Settings) result.scenarios.Settings = { status: 'failed' }
    if (env.SCENARIO === 'Markdown' && result.scenarios.Markdown) result.scenarios.Markdown = { status: 'failed' }
    if (result.scenarios.ProviderSettings) result.scenarios.ProviderSettings = { status: 'failed' }
    if (result.scenarios.TerminalMonitorSwap) result.scenarios.TerminalMonitorSwap = { status: 'failed' }
    if (result.scenarios.PlainNewSettings) result.scenarios.PlainNewSettings = { status: 'failed' }
    if (result.scenarios.SessionCopy) result.scenarios.SessionCopy = { status: 'failed' }
    if (result.scenarios.SettingsFonts) result.scenarios.SettingsFonts = { status: 'failed' }
    if (result.scenarios.ArchiveTrust) result.scenarios.ArchiveTrust = { status: 'failed' }
    if (result.scenarios.ShakeHistory) result.scenarios.ShakeHistory = { status: 'failed' }
    if (result.scenarios.ContinuedResponse) result.scenarios.ContinuedResponse = { status: 'failed' }
    result.failure = failure
    if (steps.at(-1)?.step !== failure) steps.push({ step: failure })
  } else result.status = 'passed'
  save(log, steps)
  save(path, result)
  return result
}
