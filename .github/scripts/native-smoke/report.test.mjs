import assert from 'node:assert/strict'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { archiveTrustHeader, archiveTrustVisible, beginScenario, cleanSteps, completeScenarios, copyHelpFromSource, finalize, identity, plainNewLayout, save } from './report.mjs'
import { regions, manualRegions, geometry, measuredScenes, prepareMarkdown, validScene } from './visual/regions.mjs'
import { crc32, deflateSync } from 'node:zlib'
import { runInNewContext } from 'node:vm'
import { windowsFocusSetupExpression, finishWindowsFocusSetup } from './monitor-swap.mjs'

function chunk(name, bytes) {
  const data = Buffer.alloc(12 + bytes.length)
  data.writeUInt32BE(bytes.length)
  data.write(name, 4)
  bytes.copy(data, 8)
  data.writeUInt32BE(crc32(data.subarray(4, -4)), data.length - 4)
  return data
}
const header = Buffer.from('89504e470d0a1a0a', 'hex')
const ihdr = chunk('IHDR', Buffer.from('00000190000000280802000000', 'hex'))
const idat = chunk('IDAT', deflateSync(Buffer.alloc(40 * 1201)))
const iend = chunk('IEND', Buffer.alloc(0))
const png = Buffer.concat([header, ihdr, idat, iend])
const compactName = 'monitor-swap-compact'
const compactScene = { width:1280, height:820, boxes:[[790,100,119,17],[1180,95,70,26]] }
const compactHeader = Buffer.alloc(13)
compactHeader.writeUInt32BE(compactScene.width); compactHeader.writeUInt32BE(compactScene.height,4)
compactHeader[8] = 8; compactHeader[9] = 2
const compactPng = Buffer.concat([header, chunk('IHDR',compactHeader),
  chunk('IDAT',deflateSync(Buffer.alloc(compactScene.height * (1 + 3 * compactScene.width)))), iend])
const sampleHelp = 'A public synthetic warning.'
const copySteps = ['copy-warning', 'copy-before-confirm', 'copy-persisted', 'copy-no-actor', 'copy-control']
const plans = {
  PlainNewSettings: ['PlainNewSettings'],
  ShakeHistory: ['ShakeHistory'],
  ArchiveTrust: ['ArchiveTrust'],
  ContinuedResponse: ['ContinuedResponse'],
  TerminalMonitorSwap: ['TerminalMonitorSwap'],
  ProviderSettings: ['ProviderSettings'],
  SessionCopy: ['SessionCopy'],
  all: ['Interface', 'Sessions', 'Markdown', 'Resume', 'Settings', 'Navigation', 'Terminal'],
  Sessions: ['Sessions', 'Resume'], ArchiveEnter: ['Sessions', 'Resume'], Markdown: ['Sessions', 'Markdown'], Interface: ['Interface'],
  Settings: ['Settings'], SettingsFonts: ['SettingsFonts'], Navigation: ['Navigation'], Terminal: ['Terminal'],
}
const observed = {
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
    interactiveReceiverEntriesDuringCopy: 0, separateControlEntries: 1, help: sampleHelp },
  Interface: { sizes: [{ width: 1040, height: 710 }, { width: 1400, height: 880 }] },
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
const images = { PlainNewSettings: ['plain-new-compact.png'], ShakeHistory: ['shake-history.png'], ArchiveTrust: ['archive-unsearched.png', 'archive-idle-pair.png'], ContinuedResponse: ['continued-response.png'], TerminalMonitorSwap: [compactName + '.png'], ProviderSettings: ['provider-settings.png', 'zai-account.png'], SessionCopy: ['session-copy-warning.png'], Interface: ['interface-1040.png', 'interface-1400.png'], Sessions: ['sessions-filtered.png', 'sessions-opened.png'],
  Markdown: ['markdown.png'], Settings: ['settings-restarted.png'], SettingsFonts: ['settings-restarted.png'],
  Navigation: ['navigation-focus.png'], Terminal: ['terminal-unicode-exit.png'] }

function fixture(t, requested = 'Markdown', platform = 'Linux') {
  const root = mkdtempSync(join(tmpdir(), 'native-report-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const env = { RUNNER_TEMP: root, RUNNER_OS: platform, SCENARIO: requested, GITHUB_RUN_ATTEMPT: '2',
    SOURCE_SHA: 'a'.repeat(40), GITHUB_SHA: 'b'.repeat(40), SOURCE_BRANCH: 'main', GITHUB_RUN_ID: '123' }
  const evidence = join(root, 'native-evidence'), diagnostics = join(root, 'native-diagnostics')
  mkdirSync(evidence)
  mkdirSync(diagnostics)
  const path = join(evidence, 'result.json'), log = join(diagnostics, 'steps.json')
  const result = { ...identity(env), status: 'passed', scenarios: {}, screenshots: [],
    binarySha256: 'c'.repeat(64), terminalProgram: requested === 'ProviderSettings'
      ? 'synthetic offline metadata receiver' : 'synthetic offline PTY receiver', updater: 'out-of-scope',
    ...platform === 'Linux' ? { engine: 'WebKitGTK', version: '2.50.4-0ubuntu0.24.04.1' } : { engine: 'WebView2', version: '142.0.3100.4' } }
  if (measuredScenes(requested).length) result.visual = Object.fromEntries(measuredScenes(requested).map(name =>
    [name, name === compactName ? structuredClone(compactScene) : { width: 400, height: 40, boxes: regions[name].map((_, i) => [120 * i, 0, 100, 30]) }]))
  const steps = [{ step: 'fixture' }, { step: 'launch' }]
  for (const name of plans[requested]) {
    beginScenario(result, name)
    steps.push({ step: name, elapsedMs: steps.length })
    if (requested === 'PlainNewSettings') steps.push(...['plain-sources','plain-wrap','plain-actor','plain-click','plain-exit'].map(step => ({ step })))
    if (requested === 'ArchiveTrust') steps.push(...['archive-catalog','archive-skipped','archive-hit','archive-dialogue','archive-pair','archive-reader-search','archive-bytes'].map(step => ({ step })))
    if (requested === 'ShakeHistory') steps.push(...['shake-dialogue','shake-dividers','shake-search','shake-jump','shake-source'].map(step => ({ step })))
    if (requested === 'ContinuedResponse') steps.push(...['continued-control','continued-partial','continued-final','continued-source'].map(step => ({ step })))
    if (requested === 'ArchiveEnter') {
      if (name === 'Sessions') steps.push({ step: 'archive-unique-enter' }, { step: 'archive-reader' })
      else steps.push({ step: 'archive-before-resume' }, { step: 'archive-resume-control' })
    }
    if (name === 'TerminalMonitorSwap') steps.push(...['swap-calibrated','swap-layout','swap-retargeted','swap-enter','swap-space','swap-pointer','swap-normal','swap-closed'].map(step => ({ step })))
    if (requested === 'Settings') steps.push({ step: 'extension-jump-verified' })
    if (requested === 'Markdown' && name === 'Markdown') steps.push({ step: 'markdown-focus-verified' })
    if (name === 'ProviderSettings') steps.push(...['model-policy','zai-chat-order','provider-labels','zai-account','saved-on-disk','policy-reopened','metadata-checked'].map(step => ({ step })))
    if (name === 'SessionCopy') steps.push(...copySteps.map(step => ({ step })))
    if (name === 'Settings' || name === 'SettingsFonts') steps.push({ step: 'saved-on-disk' })
    const captures = name === 'Interface' && requested === 'all'
      ? [...images.Interface, 'ru-light-1040.png', 'zh-dark-1400.png'] : images[name] ?? []
    for (const image of captures) {
      result.screenshots.push(image)
      save(join(evidence, image), image === compactName + '.png' ? compactPng : png)
    }
    result.scenarios[name] = { status: 'passed',
      ...(name === 'TerminalMonitorSwap' ? { focusSetup: platform === 'Windows' ? 'programmatic-webview-focus' : 'trusted-caption-tab' } : {}),
      ...observed[name],
      ...(requested === 'ArchiveEnter' && name === 'Sessions' ? { trustedEnters: 4, emptyNoOp: true, noMatchNoOp: true, ambiguousNoOp: true, exactReaderPath: true } : {}),
      ...(requested === 'ArchiveEnter' && name === 'Resume' ? { queryPreserved: true, interactiveEntriesBeforeResume: 0, interactiveEntriesAfterResume: 1 } : {}),
      ...(requested === 'Markdown' && name === 'Markdown' ? { focusRetained: true } : {}),
      ...(requested === 'Settings' ? { extensionJump: { anchor: 'settings-panel-extensions', forward: 'Installed', inventoryError: true, settingsBytesUnchanged: true } } : {}) }
    steps.push({ step: name + '-passed', elapsedMs: steps.length })
  }
  steps.push({ step: 'complete' })
  save(log, steps)
  save(path, result)
  const finish = (outcome = 'success') => {
    const final = finalize(env, outcome, () => sampleHelp)
    const json = readFileSync(path, 'utf8'), trace = readFileSync(log, 'utf8')
    assert.deepEqual(JSON.parse(json), final)
    assert.doesNotMatch(json + trace, /running|private/)
    return { final, trace: JSON.parse(trace) }
  }
  return { env, path, log, result, steps, finish, evidence }
}

for (const [mode, names] of Object.entries(plans)) {
  test(`${mode}: only the exact, once-passed selection is valid`, t => {
    const { result, steps, finish } = fixture(t, mode, mode === 'all' ? 'Windows' : 'Linux')
    assert.equal(completeScenarios(result, steps), true)
    assert.deepEqual(finish(), { final: result, trace: steps })
    for (const name of names) {
      assert.throws(() => beginScenario(result, name), /scenario-contract/)
      const scenarios = { ...result.scenarios }
      delete scenarios[name]
      assert.equal(completeScenarios({ ...result, scenarios }, steps), false)
      for (const status of ['running', 'failed', undefined, 'Passed']) {
        scenarios[name] = { status }
        assert.equal(completeScenarios({ ...result, scenarios }, steps), false)
      }
      for (const step of [name, name + '-passed']) {
        assert.equal(completeScenarios(result, [...steps.slice(0, -1), { step }]), false)
        assert.equal(completeScenarios(result, steps.filter(e => e.step !== step)), false)
      }
      assert.equal(completeScenarios(result, [...steps.slice(0, -1), { step: name }, { step: name + '-passed' }]), false)
    }
    const extra = plans.all.find(name => !names.includes(name)) ?? 'Other'
    assert.throws(() => beginScenario(result, extra), /scenario-contract/)
    result.scenarios[extra] = { status: 'passed' }
    assert.equal(completeScenarios(result, steps), false)
  })
}

test('ordinary New layout rejects transparent or hidden source text even with intact wrapping geometry', () => {
  // Controlled browser-predicate fixture, not a native paint or WebView test.
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height })
  function element(bounds, parentElement = null, textContent = '') {
    return { parentElement, textContent, clientWidth: bounds.width, scrollWidth: bounds.width,
      getBoundingClientRect: () => bounds, fragments: [bounds], children: [], style: {} }
  }
  const html = element(rect(0, 0, 1040, 710))
  const shell = element(rect(0, 0, 1040, 710), html)
  const pane = element(rect(5, 0, 1000, 700), shell)
  const heading = element(rect(20, 10, 960, 230), pane)
  const button = element(rect(700, 25, 120, 40), heading)
  const settings = element(rect(20, 75, 960, 70), heading)
  const project = element(rect(20, 150, 960, 60), heading)
  const settingsLabel = element(rect(20, 75, 100, 10), settings)
  const modelSpan = element(rect(20, 90, 960, 35), settings)
  const literal = 'offline-fixture/primary-model:high,@backup:low'
  const model = element(rect(120, 90, 200, 30), modelSpan, literal)
  model.fragments = [rect(120, 90, 200, 10), rect(20, 110, 150, 10)]
  modelSpan.fragments = [rect(20, 90, 300, 10), rect(20, 110, 150, 10)]
  const projectLabel = element(rect(20, 150, 100, 10), project)
  const projectModelSpan = element(rect(20, 165, 300, 10), project)
  const projectModel = element(rect(120, 165, 100, 10), projectModelSpan)
  settings.children = [settingsLabel, modelSpan]
  project.children = [projectLabel, projectModelSpan]
  settings.querySelector = css => css === 'code' ? model : null
  settings.querySelectorAll = css => css === 'span,code' ? [...settings.children, model] : []
  project.querySelectorAll = css => css === 'span,code' ? [...project.children, projectModel] : []
  const nodes = { '.workspace-heading .workspace-new': button, '.workspace-launch-settings': settings,
    '.workspace-launch-declaration': project, '.workspace-heading': heading, '.workspace-home': pane }
  const context = {
    innerWidth: 1040, innerHeight: 710,
    getComputedStyle: node => ({ display: 'block', visibility: 'visible', opacity: '1', ...node.style }),
    document: {
      querySelector: css => nodes[css] ?? null,
      createRange: () => { let node; return { selectNodeContents: el => { node = el }, getClientRects: () => node.fragments } },
    },
  }
  const check = () => runInNewContext(plainNewLayout(literal), context)
  assert.equal(check(), true, 'visible and wrapping')
  for (const [node, property, value, description] of [
    [model, 'opacity', '0', 'transparent settings selector with intact ranges'],
    [model, 'visibility', 'hidden', 'hidden settings selector'],
    [model, 'display', 'none', 'non-displayed settings selector'],
    [settingsLabel, 'opacity', '0', 'transparent settings source label'],
    [modelSpan, 'opacity', '0', 'transparent selector parent'],
    [projectModel, 'opacity', '0', 'transparent project selector'],
    [projectLabel, 'visibility', 'hidden', 'hidden project source label'],
    [shell, 'opacity', '0', 'transparent ancestor even though container opacity is one'],
  ]) {
    node.style[property] = value
    assert.equal(check(), false, description)
    delete node.style[property]
    assert.equal(check(), true, 'restored visibility')
  }
  const fragments = model.fragments
  model.fragments = fragments.slice(0, 1)
  assert.equal(check(), false, 'selector must still wrap')
  model.fragments = fragments
  assert.equal(check(), true)
})

test('ordinary New requires both sources, compact layout, one native click and the complete unforced PTY route', t => {
  const valid = fixture(t, 'PlainNewSettings', 'Windows')
  assert.equal(valid.finish().final.status, 'passed')
  for (const requested of Object.keys(plans).filter(name => name !== 'PlainNewSettings')) {
    assert.throws(() => beginScenario({ requested, scenarios: {} }, 'PlainNewSettings'), /scenario-contract/)
  }
  for (const row of valid.steps.filter(item => item.step.startsWith('plain-'))) {
    const without = valid.steps.filter(item => item !== row)
    for (const trace of [without, [row,...without], [row,...valid.steps]]) assert.equal(completeScenarios(valid.result, trace), false)
  }
  for (const field of [...Object.keys(observed.PlainNewSettings), 'argv']) {
    const broken = fixture(t, 'PlainNewSettings')
    broken.result.scenarios.PlainNewSettings[field] = field === 'argv' ? 'private' : null
    save(broken.path, broken.result)
    assert.deepEqual(broken.finish().final.scenarios.PlainNewSettings, { status: 'failed' })
  }
  assert.deepEqual(valid.finish('failure').final.scenarios.PlainNewSettings, { status: 'failed' })
  const noImage = fixture(t, 'PlainNewSettings')
  rmSync(join(noImage.evidence, 'plain-new-compact.png'))
  assert.deepEqual(noImage.finish().final.scenarios.PlainNewSettings, { status: 'failed' })
})

test('ArchiveTrust exact byte-sized synthetic header is discoverable but incomplete in the search prefix', () => {
  for (const cwd of ['/synthetic/项目', 'C:\\Synthetic\\Проект']) {
    const header = { type: 'session', id: 'fixture', version: 3, cwd, timestamp: '2027-01-02T00:00:00Z' }
    const row = Buffer.from(archiveTrustHeader(header))
    assert.equal(row.length, 51200)
    const { fixturePadding, ...saved } = JSON.parse(row)
    assert.deepEqual(saved, header)
    assert.match(fixturePadding, /^x+$/)
    assert.throws(() => JSON.parse(row.subarray(0, 48 * 1024)), SyntaxError)
    assert.deepEqual(JSON.parse(row.subarray(0, 2 * 1024 * 1024)), { ...header, fixturePadding })
  }
})

test('ArchiveTrust capture probe refuses hidden, clipped, occluded or duplicate evidence', () => {
  const expression = archiveTrustVisible([['.proof', 'Expected text']], '.scope')
  const box = { left: 10, top: 10, right: 110, bottom: 30, width: 100, height: 20 }
  const scope = { getBoundingClientRect: () => ({ left: 0, top: 0, right: 200, bottom: 100 }) }
  const base = { display: 'block', visibility: 'visible', opacity: '1' }
  const parent = { style: base }, el = { innerText: 'Expected text', style: base, parentElement: parent,
    contains: node => node === el }
  const probe = ({ nodes = [el], fragments = [box], target = el } = {}) => runInNewContext(expression, {
    innerWidth: 200, innerHeight: 100, getComputedStyle: node => node.style,
    document: { querySelector: () => scope, querySelectorAll: () => nodes, elementFromPoint: () => target,
      createRange: () => ({ selectNodeContents() {}, getClientRects: () => fragments }) },
  })
  assert.equal(probe(), true)
  for (const args of [{ nodes: [] }, { nodes: [el, el] }, { fragments: [] }, { target: {} },
    { fragments: [{ ...box, bottom: 101 }] }, { fragments: [{ ...box, width: 0 }] }])
    assert.equal(probe(args), false)
  for (const style of [{ visibility: 'hidden' }, { display: 'none' }, { opacity: '0' }]) {
    parent.style = { ...base, ...style }
    assert.equal(probe(), false)
  }
  parent.style = base
  el.innerText = 'Previous misleading text'
  assert.equal(probe(), false)
})

// Model a nested results scrollport inside the visible dialog. The border box
// still contains the entire Range; its client area excludes a scrollbar.
function archiveNestedCaptureFixture() {
  const expression = archiveTrustVisible([['.proof', 'Expected text']], '.scope')
  const box = { left: 10, top: 10, right: 110, bottom: 30, width: 100, height: 20 }
  const style = { display: 'block', visibility: 'visible', opacity: '1', overflowX: 'visible', overflowY: 'visible' }
  const scope = { style, getBoundingClientRect: () => ({ left: 0, top: 0, right: 200, bottom: 100 }) }
  const parent = { style, parentElement: scope, clientLeft: 6, clientTop: 5, clientWidth: 67, clientHeight: 17,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 120, bottom: 40 }) }
  const el = { innerText: 'Expected text', style, parentElement: { style, parentElement: parent }, contains: node => node === el }
  const probe = (hitTest = () => el) => runInNewContext(expression, {
    innerWidth: 200, innerHeight: 100, getComputedStyle: node => node.style,
    document: { querySelector: () => scope, querySelectorAll: () => [el], elementFromPoint: hitTest,
      createRange: () => ({ selectNodeContents() {}, getClientRects: () => [box] }) },
  })
  return { probe, box, style, parent, el }
}

test('ArchiveTrust capture rejects a nested clipped client area even with the midpoint visible', () => {
  const { probe, box, style, parent, el } = archiveNestedCaptureFixture()
  // An overflow-visible ancestor does not clip the fragment.
  assert.equal(probe(), true)
  for (const axis of ['X', 'Y']) {
    const center = [box.left + box.width / 2, box.top + box.height / 2]
    for (const overflow of ['hidden', 'clip', 'auto', 'scroll']) {
      parent.style = { ...style, ['overflow' + axis]: overflow }
      const hit = (x, y) => (axis === 'X' ? x >= 6 && x < 73 : y >= 5 && y < 22) ? el : null
      assert.equal(hit(...center), el)
      assert.equal(probe(hit), false, axis + ':' + overflow)
      // The geometric check must stand on its own, not just the new edge probes.
      assert.equal(probe(), false, axis + ':' + overflow + ':geometry')
    }
  }
  // With only one clipped axis, a fitting Range must pass even if the other
  // client dimension is smaller. Account for the client origin as well.
  parent.style = { ...style, overflowX: 'auto' }
  parent.clientWidth = 105
  assert.equal(probe(), true)
  parent.style = { ...style, overflowY: 'clip' }
  parent.clientWidth = 67
  parent.clientHeight = 26
  assert.equal(probe(), true)
})

test('ArchiveTrust capture rejects overpaint near either horizontal edge despite a visible midpoint', () => {
  const { probe, box, el } = archiveNestedCaptureFixture()
  for (const occluded of [x => x < 25, x => x > 95]) {
    const hit = x => occluded(x) ? null : el
    assert.equal(hit(box.left + box.width / 2), el)
    assert.equal(probe(hit), false)
  }
})

test('ArchiveTrust is opt-in and requires both stages, exactly two captures and unmodified sources', t => {
  const valid = fixture(t, 'ArchiveTrust', 'Windows')
  assert.equal(valid.finish().final.status, 'passed')
  assert.deepEqual(measuredScenes('ArchiveTrust'), [])
  for (const requested of Object.keys(plans).filter(name => name !== 'ArchiveTrust'))
    assert.throws(() => beginScenario({ requested, scenarios: {} }, 'ArchiveTrust'), /scenario-contract/)
  for (const row of valid.steps.filter(row => row.step.startsWith('archive-'))) {
    const without = valid.steps.filter(other => other !== row)
    for (const trace of [without, [row, ...without], [row, ...valid.steps]])
      assert.equal(completeScenarios(valid.result, trace), false)
  }
  for (const field of [...Object.keys(observed.ArchiveTrust), 'extra']) {
    const broken = fixture(t, 'ArchiveTrust')
    broken.result.scenarios.ArchiveTrust[field] = field === 'extra' ? 'private' : null
    save(broken.path, broken.result)
    assert.deepEqual(broken.finish().final.scenarios.ArchiveTrust, { status: 'failed' })
  }
  for (const outcome of ['failure', 'cancelled']) {
    const interrupted = fixture(t, 'ArchiveTrust')
    assert.deepEqual(interrupted.finish(outcome).final.scenarios.ArchiveTrust, { status: 'failed' })
  }
  for (const image of images.ArchiveTrust) {
    const noImage = fixture(t, 'ArchiveTrust')
    rmSync(join(noImage.evidence, image))
    assert.deepEqual(noImage.finish().final.scenarios.ArchiveTrust, { status: 'failed' })
  }
})

test('ShakeHistory is opt-in and binds the reader, ordered jump and unchanged source', t => {
  const valid = fixture(t, 'ShakeHistory', 'Windows')
  assert.equal(valid.finish().final.status, 'passed')
  for (const requested of Object.keys(plans).filter(name => name !== 'ShakeHistory'))
    assert.throws(() => beginScenario({ requested, scenarios: {} }, 'ShakeHistory'), /scenario-contract/)
  for (const row of valid.steps.filter(row => row.step.startsWith('shake-'))) {
    const without = valid.steps.filter(other => other !== row)
    for (const trace of [without, [row, ...without], [row, ...valid.steps]])
      assert.equal(completeScenarios(valid.result, trace), false)
  }
  for (const field of [...Object.keys(observed.ShakeHistory), 'extra']) {
    const broken = fixture(t, 'ShakeHistory')
    broken.result.scenarios.ShakeHistory[field] = field === 'extra' ? 'private' : null
    save(broken.path, broken.result)
    assert.deepEqual(broken.finish().final.scenarios.ShakeHistory, { status: 'failed' })
  }
  const interrupted = fixture(t, 'ShakeHistory')
  assert.deepEqual(interrupted.finish('failure').final.scenarios.ShakeHistory, { status: 'failed' })
  const noImage = fixture(t, 'ShakeHistory')
  rmSync(join(noImage.evidence, 'shake-history.png'))
  assert.deepEqual(noImage.finish().final.scenarios.ShakeHistory, { status: 'failed' })
})

test('ContinuedResponse is manual only and binds all controls, outcomes and capture', t => {
  const valid = fixture(t, 'ContinuedResponse', 'Windows')
  assert.equal(valid.finish().final.status, 'passed')
  for (const requested of Object.keys(plans).filter(name => name !== 'ContinuedResponse')) {
    assert.throws(() => beginScenario({ requested, scenarios: {} }, 'ContinuedResponse'), /scenario-contract/)
  }
  for (const step of ['continued-control','continued-partial','continued-final','continued-source']) {
    const item = valid.steps.find(row => row.step === step)
    const without = valid.steps.filter(row => row !== item)
    for (const trace of [without, [item, ...without], [item, ...valid.steps]]) {
      assert.equal(completeScenarios(valid.result, trace), false)
    }
  }
  for (const field of [...Object.keys(observed.ContinuedResponse), 'extra']) {
    const { result, path, finish } = fixture(t, 'ContinuedResponse')
    result.scenarios.ContinuedResponse[field] = field === 'extra' ? 'private' : false
    save(path, result)
    assert.deepEqual(finish().final.scenarios.ContinuedResponse, { status: 'failed' })
  }
  const interrupted = fixture(t, 'ContinuedResponse')
  assert.deepEqual(interrupted.finish('failure').final.scenarios.ContinuedResponse, { status: 'failed' })
  const noImage = fixture(t, 'ContinuedResponse')
  rmSync(join(noImage.evidence, 'continued-response.png'))
  assert.deepEqual(noImage.finish().final.scenarios.ContinuedResponse, { status: 'failed' })
})

test('explicit ArchiveEnter binds the exact read/no-op and separately observed Resume receipts', t => {
  for (const [name, field, invalid] of [
    ['Sessions', 'trustedEnters', '4'], ['Sessions', 'noMatchNoOp', false], ['Sessions', 'emptyNoOp', false], ['Sessions', 'ambiguousNoOp', 1],
    ['Sessions', 'exactReaderPath', undefined], ['Sessions', 'extra', 'private'],
    ['Resume', 'queryPreserved', false], ['Resume', 'interactiveEntriesBeforeResume', 1],
    ['Resume', 'interactiveEntriesAfterResume', 2], ['Resume', 'interactiveEntriesAfterResume', '1'],
  ]) {
    const { path, result, finish } = fixture(t, 'ArchiveEnter')
    result.scenarios[name][field] = invalid
    save(path, result)
    const { final } = finish()
    assert.equal(final.status, 'failed')
    assert.deepEqual(final.scenarios, { Sessions: { status: 'failed' }, Resume: { status: 'failed' } })
  }
  const { result, steps, finish } = fixture(t, 'ArchiveEnter', 'Windows')
  assert.deepEqual(finish(), { final: result, trace: steps })
  for (const step of ['archive-unique-enter', 'archive-reader', 'archive-before-resume', 'archive-resume-control']) {
    const marker = steps.find(row => row.step === step)
    const without = steps.filter(row => row !== marker)
    for (const trace of [without, [marker, ...without], [marker, ...steps]]) assert.equal(completeScenarios(result, trace), false)
  }
  assert.deepEqual(finish('failure').final.scenarios, { Sessions: { status: 'failed' }, Resume: { status: 'failed' } })
})

test('manual Sessions and default all retain their previous receipts, route and helpers', t => {
  for (const requested of ['Sessions', 'all', 'Markdown']) {
    const { result, steps, finish } = fixture(t, requested)
    assert.deepEqual(result.scenarios.Sessions, { status: 'passed', ...observed.Sessions })
    if (requested !== 'Markdown') assert.deepEqual(result.scenarios.Resume, { status: 'passed', ...observed.Resume })
    assert.deepEqual(finish(), { final: result, trace: steps })
    assert.equal(steps.some(row => row.step.startsWith('archive-')), false)
    const injected = [...steps.slice(0, -1), { step: 'archive-reader' }, steps.at(-1)]
    assert.equal(completeScenarios(result, injected), false)
  }
  const { path, result, finish } = fixture(t, 'Sessions')
  result.scenarios.Sessions.trustedEnters = 4
  save(path, result)
  assert.equal(finish().final.status, 'failed')
})

test('explicit Markdown requires fresh keyboard copy focus evidence after the existing route', t => {
  for (const mutate of [item => { delete item.focusRetained }, item => { item.focusRetained = false },
    item => { item.focusRetained = 'true' }, item => { item.extra = 'private' }]) {
    const { path, result, finish } = fixture(t)
    mutate(result.scenarios.Markdown)
    save(path, result)
    assert.deepEqual(finish().final.scenarios.Markdown, { status: 'failed' })
  }
  const { result, steps, finish } = fixture(t)
  const marker = steps.find(row => row.step === 'markdown-focus-verified')
  for (const trace of [steps.filter(row => row !== marker), [marker, ...steps], [...steps.slice(0, -1), marker, steps.at(-1)]]) {
    assert.equal(completeScenarios(result, trace), false)
  }
  assert.deepEqual(finish('failure').final.scenarios.Markdown, { status: 'failed' })
})

test('explicit Settings requires the exact keyboard handoff, unchanged settings and ordered proof', t => {
  for (const mutate of [
    item => { delete item.extensionJump },
    item => { item.extensionJump.anchor = 'settings-extensions' },
    item => { item.extensionJump.forward = 'Close' },
    item => { item.extensionJump.settingsBytesUnchanged = false },
    item => { item.extensionJump.inventoryError = false },
    item => { item.extensionJump.extra = 'private' },
  ]) {
    const { path, result, finish } = fixture(t, 'Settings')
    mutate(result.scenarios.Settings)
    save(path, result)
    const { final } = finish()
    assert.equal(final.status, 'failed')
    assert.deepEqual(final.scenarios.Settings, { status: 'failed' })
  }
  const { result, steps, finish } = fixture(t, 'Settings')
  const marker = steps.find(row => row.step === 'extension-jump-verified')
  for (const trace of [steps.filter(row => row !== marker), [marker, ...steps], [...steps.slice(0, -1), marker, steps.at(-1)]]) {
    assert.equal(completeScenarios(result, trace), false)
  }
  assert.deepEqual(finish('failure').final.scenarios.Settings, { status: 'failed' })
})

test('ProviderSettings seeds a bounded, fresh, separate Zread and token report and an explicit chat catalog row', async t => {
  const { seedProviderSettings } = await import('./provider-settings.mjs')
  const root=mkdtempSync(join(tmpdir(),'provider-seed-'))
  t.after(()=>rmSync(root,{force:true,recursive:true}))
  mkdirSync(join(root,'agent'))
  await seedProviderSettings(root)
  const json=name=>{ const data=readFileSync(join(root,name)); assert.ok(data.length<=8192); return JSON.parse(data) }
  const {generatedAt,reports,accountsWithoutUsage,disabledCredentials}=json('usage.json')
  assert.deepEqual(accountsWithoutUsage,[])
  assert.deepEqual(disabledCredentials,[{provider:'example-route',id:1},{provider:'paused-route',id:2}])
  assert.equal(reports.length,1)
  const [r]=reports
  assert.ok(Number.isSafeInteger(generatedAt) && generatedAt<=Date.now() && Date.now()-generatedAt<600000)
  assert.equal(r.provider,'zai'); assert.equal(r.fetchedAt,generatedAt); assert.deepEqual(r.metadata,{credentialId:41})
  assert.deepEqual(r.limits.map(l=>[l.id,l.scope,l.window.id,l.window.durationMs,l.window.resetsAt-r.fetchedAt,
    l.amount.unit,l.amount.usedFraction,l.status]),[
    ['zai:features:zread:1mo',{provider:'zai',windowId:'1mo',shared:false,tier:'zread'},'1mo',2592000000,2592000000,'requests',1,'exhausted'],
    ['zai:tokens:5h',{provider:'zai',windowId:'5h',shared:true},'5h',18000000,18000000,'tokens',0.51,'ok'],
    ['zai:tokens:1w',{provider:'zai',windowId:'1w',shared:true},'1w',604800000,604800000,'tokens',0.38,'ok']
  ])
  const config=json('agent/config.yml'), roles=json('roles.json'), models=json('models.json').models
  assert.equal(config.retry.usageAwareFallback,false)
  assert.deepEqual(roles['retry.usageAwareFallback'],{type:'boolean',value:false})
  assert.deepEqual(config.modelRoles,roles.modelRoles.value)
  assert.equal(config.modelRoles.default,'zai/glm-4.7')
  assert.deepEqual(models.filter(m=>m.selector===config.modelRoles.default).map(m=>m.kind),['chat'])
  await assert.rejects(seedProviderSettings(root),{code:'EEXIST'})
})

test('ProviderSettings rechecks the exact ZAI quota observation after the capture, with no retry', async () => {
  const { captureZaiAccount, zaiCardProbe } = await import('./provider-settings.mjs')
  for (const after of [[100,51,38], false, [100,38,51], undefined]) {
    const trace=[]
    const args={
      wait:async (code,expression)=>{assert.equal(code,'zai-account');assert.equal(expression,zaiCardProbe);trace.push('before');return [100,51,38]},
      capture:async name=>{assert.equal(name,'zai-account');trace.push('capture')},
      evaluate:async expression=>{assert.equal(expression,zaiCardProbe);trace.push('after');return after}
    }
    if (JSON.stringify(after)==='[100,51,38]') assert.deepEqual(await captureZaiAccount(args),after)
    else await assert.rejects(captureZaiAccount(args),/zai-account/)
    assert.deepEqual(trace,['before','capture','after'])
  }
})

test('ProviderSettings rejects unexpected actor or mutation commands and missing evidence', async () => {
  const { allowedAudit } = await import('./provider-settings.mjs')
  const rows = ['version','path','config-json','config-text','usage','agents-empty','models-refresh']
  assert.equal(allowedAudit(rows.join('\n')+'\n'), true)
  for (const bad of [rows.slice(0,-1), [...rows,'forbidden-pty'], [...rows,'forbidden-command'], [...rows,'config-set']])
    assert.equal(allowedAudit(bad.join('\n')+'\n'), false)
})

test('ProviderSettings reports metadata, not PTY; other receipt labels remain exactly unchanged', t => {
  const valid = fixture(t, 'ProviderSettings')
  assert.equal(valid.finish().final.terminalProgram, 'synthetic offline metadata receiver')
  const obsolete = fixture(t, 'ProviderSettings')
  obsolete.result.terminalProgram = 'synthetic offline PTY receiver'
  save(obsolete.path, obsolete.result)
  const { final } = obsolete.finish()
  assert.equal(final.status, 'failed')
  assert.equal(final.terminalProgram, 'synthetic offline metadata receiver')
  assert.deepEqual(final.scenarios.ProviderSettings, { status: 'failed' })
  for (const requested of Object.keys(plans).filter(name => name !== 'ProviderSettings')) {
    const old = fixture(t, requested)
    assert.equal(old.finish().final.terminalProgram, 'synthetic offline PTY receiver')
  }
})

test('ProviderSettings is bound to the exact ordered route and all measured outcomes', t => {
  const valid = fixture(t, 'ProviderSettings')
  assert.equal(valid.finish().final.status, 'passed')
  for (const requested of Object.keys(plans).filter(key => key !== 'ProviderSettings'))
    assert.throws(() => beginScenario({ requested, scenarios: {} }, 'ProviderSettings'), /scenario-contract/)
  for (const mutate of [proof => delete proof.explicitEmpty, proof => { proof.authErrorModels = 0 },
    proof => { proof.metadataOnly = false }, proof => { proof.other = true }, proof => { proof.zaiSelector='glm-4.7' },
    proof => { proof.zaiBeforeAuthError=false }, proof => { delete proof.zaiLimitedWithChatEstimate },
    proof => { proof.zaiMeterUsage=[100, 38, 51] }]) {
    const { result, path, finish } = fixture(t, 'ProviderSettings')
    mutate(result.scenarios.ProviderSettings); save(path, result)
    assert.deepEqual(finish().final.scenarios.ProviderSettings, { status: 'failed' })
  }
  for (const step of ['metadata-checked', 'zai-chat-order', 'zai-account']) {
    const short = fixture(t, 'ProviderSettings')
    save(short.log, short.steps.filter(row => row.step !== step))
    assert.deepEqual(short.finish().final.scenarios.ProviderSettings, { status: 'failed' })
  }
  const short = fixture(t, 'ProviderSettings')
  rmSync(join(short.evidence, 'zai-account.png'))
  assert.equal(short.finish().final.status, 'failed')
})

test('SettingsFonts is opt-in; its exact typed receipt and ordered disk proof are required', t => {
  const { result, steps, finish } = fixture(t, 'SettingsFonts', 'Windows')
  assert.deepEqual(finish(), { final: result, trace: steps })
  const beforeComplete = steps.slice(0, -1)
  assert.equal(completeScenarios(result, beforeComplete), true)
  const disk = steps.find(row => row.step === 'saved-on-disk')
  for (const trace of [steps.filter(row => row !== disk),
    [...steps.slice(0, -1), disk, steps.at(-1)],
    [disk, ...steps.filter(row => row !== disk)]]) {
    assert.equal(completeScenarios(result, trace), false)
  }
  for (const requested of ['all', 'Settings', 'Interface']) {
    assert.throws(() => beginScenario({ requested, scenarios: {} }, 'SettingsFonts'), /scenario-contract/)
  }
})

test('SettingsFonts rejects wrong, missing, extra and noncanonical receipt data without partial success', t => {
  const mutations = [
    font => { delete font.fonts.app.raw },
    font => { font.fonts.terminal.raw = 'monospace' },
    font => { font.fonts.app.focusedEnd = 'true' },
    font => { font.fonts.terminal.baselineDisk = 'private' },
    font => { font.fonts.app.acknowledged = 'sans-serif ' },
    font => { font.fonts.terminal.cleanAfterSave = false },
    font => { delete font.fonts.app.cleanAfterRestart },
    font => { font.fonts.terminal.persisted = 'private' },
    font => { font.fonts.app.restarted = undefined },
    font => { font.saveClicks = 2 },
    font => { font.closedWithoutDiscard = false },
    font => { delete font.fonts.terminal },
    font => { font.fonts.app.extra = 'private' },
    font => { font.extra = 'private' },
  ]
  for (const mutate of mutations) {
    const { path, result, finish } = fixture(t, 'SettingsFonts')
    const changed = structuredClone(result)
    mutate(changed.scenarios.SettingsFonts)
    save(path, changed)
    const { final } = finish()
    assert.equal(final.status, 'failed')
    assert.deepEqual(final.scenarios.SettingsFonts, { status: 'failed' })
  }
  const { path, result, finish } = fixture(t, 'SettingsFonts')
  writeFileSync(path, JSON.stringify(result, null, 2).replace('"saveClicks": 1,', '"saveClicks": 9, "saveClicks": 1,'))
  const { final } = finish()
  assert.equal(final.status, 'failed')
  assert.deepEqual(final.scenarios.SettingsFonts, { status: 'failed' })
})

test('SettingsFonts cannot publish a positive receipt after interruption or missing capture', t => {
  {
    const { finish } = fixture(t, 'SettingsFonts')
    const { final } = finish('failure')
    assert.equal(final.status, 'failed')
    assert.deepEqual(final.scenarios.SettingsFonts, { status: 'failed' })
  }
  {
    const { log, steps, finish } = fixture(t, 'SettingsFonts')
    save(log, steps.filter(row => row.step !== 'saved-on-disk'))
    const { final } = finish()
    assert.equal(final.failure, 'scenario-contract')
    assert.deepEqual(final.scenarios.SettingsFonts, { status: 'failed' })
  }
  {
    const { evidence, finish } = fixture(t, 'SettingsFonts')
    rmSync(join(evidence, 'settings-restarted.png'))
    const { final } = finish()
    assert.equal(final.status, 'failed')
    assert.deepEqual(final.scenarios.SettingsFonts, { status: 'failed' })
  }
})

test('SessionCopy accepts only the English source literal once, without executing product code', () => {
  const prop = '    sessionCopyHelp:\n      "' + sampleHelp + '",\n'
  const source = '  en: {\n' + prop + '  },\n'
  assert.equal(copyHelpFromSource(source + '  zh: {\n' + prop + '  },\n'), sampleHelp)
  for (const bad of [source + source, source.replace(prop, prop + prop), source.replace('en:', 'zh:'),
    source.replace(sampleHelp, ' '), source.replace(sampleHelp, 'a\\nb'), source.replace(sampleHelp, 'x'.repeat(701))]) {
    assert.throws(() => copyHelpFromSource(bad))
  }
})

test('SessionCopy is manual only; ordered pre-confirm, committed, zero-actor and positive-control phases are mandatory', t => {
  const { result, steps } = fixture(t, 'SessionCopy')
  for (const requested of Object.keys(plans).filter(name => name !== 'SessionCopy')) {
    assert.throws(() => beginScenario({ requested, scenarios: {} }, 'SessionCopy'), /scenario-contract/)
  }
  for (const step of copySteps) {
    const row = steps.find(row => row.step === step)
    for (const trace of [steps.filter(item => item !== row), [row, ...steps.filter(item => item !== row)], [...steps, row]]) {
      assert.equal(completeScenarios(result, trace), false)
    }
  }
})

test('SessionCopy never publishes partial or unbound proof', t => {
  for (const patch of [{ confirmClicks: 2 }, { interactiveReceiverEntriesDuringCopy: 1 }, { separateControlEntries: 0 },
    { newCopies: 0 }, { artifactCopied: false }, { sourceIntact: false }, { mediaReferenceRetained: false },
    { workingDirectoryUnchanged: false }, { sharedBlobIntact: false }, { help: 'private' }, { extra: 'private' }]) {
    const { path, result, finish } = fixture(t, 'SessionCopy')
    Object.assign(result.scenarios.SessionCopy, patch)
    save(path, result)
    assert.deepEqual(finish().final.scenarios.SessionCopy, { status: 'failed' })
  }
  const { finish } = fixture(t, 'SessionCopy')
  assert.deepEqual(finish('cancelled').final.scenarios.SessionCopy, { status: 'failed' })
  const other = fixture(t, 'SessionCopy')
  rmSync(join(other.evidence, 'session-copy-warning.png'))
  assert.deepEqual(other.finish().final.scenarios.SessionCopy, { status: 'failed' })
})

test('unknown modes, including prototype names, never select a scenario', () => {
  for (const requested of ['Resume', '', 'other', '__proto__', 'constructor']) {
    const result = { requested, scenarios: {} }
    assert.throws(() => beginScenario(result, 'Sessions'), /scenario-contract/)
    assert.equal(completeScenarios(result, []), false)
  }
})

for (const [kind, text] of [['missing', undefined], ['truncated', '{"status":"private'], ['empty', ''],
  ['null', 'null'], ['array', '[]'], ['partial', '{"status":"passed"}'], ['oversized', 'x'.repeat(65537)]]) {
  test(`recovers ${kind} report even after a zero exit, retaining diagnostics and screenshots`, t => {
    const { path, steps, finish, evidence, result } = fixture(t)
    if (text === undefined) rmSync(path)
    else writeFileSync(path, text)
    const { final, trace } = finish()
    assert.equal(final.status, 'failed')
    assert.equal(final.failure, kind === 'missing' ? 'result-missing' : 'result-invalid')
    assert.deepEqual(final.screenshots, result.screenshots)
    assert.deepEqual(trace.slice(0, -1), steps)
    assert.deepEqual(readFileSync(join(evidence, 'markdown.png')), png)
  })
}

test('a skipped smoke step gets setup failure evidence without prior files', t => {
  const { path, log, finish } = fixture(t)
  rmSync(path)
  rmSync(log)
  const { final, trace } = finish('skipped')
  assert.equal(final.failure, 'before-smoke')
  assert.deepEqual(trace, [{ step: 'before-smoke' }])
})

for (const outcome of ['failure', 'cancelled', 'success']) {
  test(`interrupt with ${outcome} outcome closes the active scenario and keeps completed observations`, t => {
    const { path, result, finish, steps, log } = fixture(t)
    result.status = 'running'
    result.scenarios.Markdown = { status: 'running' }
    result.screenshots.pop()
    save(path, result)
    save(log, steps.slice(0, steps.findIndex(row => row.step === 'Markdown') + 1))
    const { final, trace } = finish(outcome)
    assert.equal(final.status, 'failed')
    assert.equal(final.failure, 'smoke-interrupted')
    assert.deepEqual(final.scenarios.Sessions, result.scenarios.Sessions)
    assert.equal(final.scenarios.Markdown.status, 'failed')
    assert.equal(final.screenshots.at(-1), 'markdown.png')
    assert.equal(trace.at(-2).step, 'Markdown')
  })
}

test('timeout checkpoint and original failure location survive finalization, without arbitrary fields', t => {
  const { result, path, steps, log, finish } = fixture(t)
  result.status = 'failed'
  result.failure = 'smoke-timeout'
  result.scenarios.Markdown = { status: 'running', raw: 'private' }
  result.command = 'private'
  result.scenarios.Sessions.selection = 'private'
  result.version = '1-private'
  save(path, result)
  const location = { step: 'failure', code: 'cdp-timeout', file: 'host', line: 117 }
  save(log, [...steps.slice(0, -2), { ...location, stdout: 'private' }, { step: 'private' }, { step: 'cleanup-failure' }])
  const { final, trace } = finish('failure')
  assert.equal(final.failure, 'smoke-timeout')
  assert.deepEqual(trace.slice(-3), [location, { step: 'cleanup-failure' }, { step: 'smoke-timeout' }])
  assert.equal(final.scenarios.Markdown.status, 'failed')
})

test('never trusts stale success after a failed step, a mismatched run or a duplicate JSON key', t => {
  const { path, result, finish } = fixture(t)
  assert.equal(finish('failure').final.failure, 'smoke-interrupted')
  save(path, { ...result, run: 'other' })
  assert.equal(finish().final.failure, 'result-invalid')
  const { path: duplicate, finish: check } = fixture(t)
  writeFileSync(duplicate, JSON.stringify(result, null, 2).replace('"Markdown": {', '"Markdown": {"status":"failed"}, "Markdown": {'))
  assert.equal(check().final.failure, 'result-invalid')
})

test('a malformed, incomplete or duplicated ledger cannot corroborate a passed report', t => {
  for (const kind of ['truncated', 'missing', 'incomplete', 'duplicate']) {
    const { finish, log, steps } = fixture(t)
    if (kind === 'truncated') writeFileSync(log, '[{"step":"private')
    if (kind === 'missing') rmSync(log)
    if (kind === 'incomplete') save(log, steps.slice(0, -1))
    if (kind === 'duplicate') save(log, [...steps.slice(0, -1), ...steps.slice(-3)])
    const { final } = finish()
    assert.equal(final.failure, kind === 'duplicate' ? 'scenario-contract' : 'diagnostics-invalid')
  }
})

test('a passed status cannot substitute for missing observations or missing evidence', t => {
  for (const kind of ['observation', 'image', 'image-list']) {
    const { path, result, evidence, finish } = fixture(t)
    if (kind === 'observation') delete result.scenarios.Markdown.clipboard
    else {
      rmSync(join(evidence, 'markdown.png'))
      if (kind === 'image-list') result.screenshots.pop()
    }
    save(path, result)
    assert.equal(finish().final.failure, 'result-invalid')
  }
})

test('cleanup failure does not replace the original native error or disclose commands', t => {
  for (const code of ['webview-listener-ancestry', 'private']) {
    const { path, result, finish, log, steps } = fixture(t)
    result.status = 'failed'
    result.failure = code
    save(path, result)
    save(log, [...steps.slice(0, -1), { step: 'failure', code, file: 'host', line: 117 }, { step: 'cleanup-failure' }])
    const { final, trace } = finish('failure')
    assert.equal(final.failure, code === 'private' ? 'native-operation' : code)
    assert.equal(trace.at(-2).step, 'cleanup-failure')
  }
})
test('truncated, altered, oversized and non-PNG screenshots are not uploaded; other captures survive', t => {
  const corrupt = Buffer.from(png)
  corrupt[42] ^= 1
  for (const data of [png.subarray(0, -1), corrupt, Buffer.concat([png, Buffer.of(0)]), 'private', Buffer.alloc(8388609)]) {
    const { evidence, finish } = fixture(t)
    const path = join(evidence, 'markdown.png')
    writeFileSync(path, data)
    const { final } = finish()
    assert.equal(final.failure, 'png')
    assert.deepEqual(final.screenshots, images.Sessions)
    assert.throws(() => readFileSync(path), { code: 'ENOENT' })
  }
})

test('a linked report cannot certify success or overwrite the other file', t => {
  const { path, evidence, finish } = fixture(t)
  const linked = join(evidence, 'sibling.json')
  linkSync(path, linked)
  const original = readFileSync(linked)
  assert.equal(finish().final.failure, 'result-invalid')
  assert.deepEqual(readFileSync(linked), original)
})
test('a wrong viewport or damaged pixel stream cannot pass; metadata is removed', t => {
  const { path, result, evidence, finish } = fixture(t, 'all')
  result.visual.markdown.width++
  save(path, result)
  const filtered = join(evidence, 'sessions-filtered.png')
  save(filtered, Buffer.concat([header, ihdr, chunk('tEXt', Buffer.from('secret')), idat, iend]))
  save(join(evidence, 'sessions-opened.png'), Buffer.concat([header, ihdr, chunk('IDAT', Buffer.of(1)), iend]))
  const { final } = finish()
  assert.equal(final.failure, 'png')
  assert.deepEqual(final.invalidScreenshots, ['sessions-opened.png', 'markdown.png'])
  assert.deepEqual(readFileSync(filtered), png)
})

test('invalid geometry prevents success without leaking arbitrary data', t => {
  for (const patch of [{ boxes: [] }, { width: 1 }, { extra: 'private' }]) {
    const { path, result, finish } = fixture(t, 'all')
    Object.assign(result.visual.markdown, patch)
    save(path, result)
    assert.equal(finish().final.failure, 'result-invalid')
  }
})

test('an aliased screenshot blocks publication rather than uploading unrelated data', t => {
  const { log, evidence, finish } = fixture(t)
  linkSync(log, join(evidence, 'interface-1040.png'))
  assert.throws(() => finish(), /unsafe-image/)
})

test('targeted Markdown evidence requires the same measured and bounded screenshot', t => {
  const { result, path, finish } = fixture(t)
  delete result.visual.markdown
  save(path, result)
  assert.equal(finish().final.status, 'failed')
})

// The old center-point probe accepts a table whose second row is clipped.
// Use a synthetic scrollport to test the DOM predicate independently of native screenshots.
test('Markdown refuses clipped rows and exposes them using only reader scrolling', () => {
  let offset = 0, obstructed = false
  const rect = (left, top, width, height) => ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height })
  function element(left, top, width, height) {
    const node = {
      getBoundingClientRect: () => rect(left, top - offset, width, height),
      contains: target => target === node,
      clientWidth: width, scrollWidth: width, clientHeight: height, scrollHeight: height, clientLeft: 0, clientTop: 0,
    }
    return node
  }
  const pre = element(10, 70, 180, 70)
  const table = element(10, 150, 100, 60)
  const cells = [element(10, 150, 50, 30), element(60, 150, 50, 30),
    element(10, 180, 50, 30), element(60, 180, 50, 30)]
  table.contains = item => item === table || cells.includes(item)
  table.querySelectorAll = css => css === 'tr' ? [{}, {}] : cells
  const reader = {
    getBoundingClientRect: () => rect(0, 0, 240, 190),
    clientWidth: 240, clientHeight: 190, clientLeft: 0, clientTop: 0,
    get scrollTop() { return offset }, set scrollTop(value) { offset = value },
    querySelectorAll: css => css.endsWith('pre') ? [pre] : [table],
  }
  const codeBlock = element(10, 70, 180, 70)
  const tableWrapper = element(10, 150, 100, 60)
  codeBlock.overflowX = codeBlock.overflowY = 'hidden'
  tableWrapper.overflowX = tableWrapper.overflowY = 'auto'
  pre.parentElement = codeBlock
  table.parentElement = tableWrapper
  codeBlock.parentElement = tableWrapper.parentElement = reader
  for (const cell of cells) cell.parentElement = table
  const context = {
    innerWidth: 240, innerHeight: 240, devicePixelRatio: 1,
    getComputedStyle: node => ({ visibility: 'visible', opacity: '1',
      overflowX: node.overflowX ?? 'visible', overflowY: node.overflowY ?? 'visible' }),
    document: {
      fonts: { status: 'loaded' },
      querySelectorAll: css => css.endsWith('pre') ? [pre] : css.endsWith('table') ? [table] : [reader],
      elementFromPoint: (x, y) => {
        if (y >= 190 || y < 0) return {}
        for (const el of [...cells, table, pre]) {
          const r = el.getBoundingClientRect()
          if (x >= r.left && x < r.right && y >= r.top && y < r.bottom)
            return obstructed && el === cells[3] ? {} : el
        }
        return {}
      },
    },
  }
  const check = () => runInNewContext(geometry('markdown'), context)
  const prepare = () => runInNewContext(prepareMarkdown(), context)
  assert.equal(check(), false)
  assert.equal(offset, 0, 'capture probe is read-only')
  assert.equal(prepare(), false, 'remeasure after the scroll')
  assert.equal(offset, 20, 'scroll only enough to fully display the table')
  assert.equal(prepare(), true)
  assert.deepEqual(JSON.parse(JSON.stringify(check())), {
    width: 240, height: 240, boxes: [[10, 50, 180, 70], [10, 130, 100, 60]],
  })
  tableWrapper.clientWidth = 90
  assert.equal(check(), false, 'nested table scrolling may clip edges while every center stays visible')
  tableWrapper.clientWidth = 100
  assert.ok(check())
  codeBlock.clientHeight = 60
  assert.equal(check(), false, 'a nested code wrapper may clip the bottom while the center stays visible')
  codeBlock.clientHeight = 70
  assert.ok(check())
  obstructed = true
  assert.equal(check(), false, 'an occluded body cell is still a failure')
  assert.equal(offset, 20)
})

test('native diagnostics whitelist revalidates exact protocol details only on failure rows', () => {
  const http = { transport: 'http', operation: 'element-click', status: 400, category: 'element-not-interactable' }
  const list = { transport: 'http', operation: 'webview-list', status: 500, category: 'http-error' }
  const cdp = { transport: 'cdp', operation: 'Input.dispatchMouseEvent', code: -32000, category: 'server', phase: 'mouseReleased' }
  const evaluation = { transport: 'cdp', operation: 'Runtime.evaluate', code: null, category: 'evaluation-exception' }
  const row = { step: 'failure', code: 'driver-request', nativeFailure: http }
  const privateFields = { message: 'private', url: 'private', path: 'private', args: ['private'], body: 'private', selector: 'private', output: 'private', stack: 'private' }
  assert.deepEqual(cleanSteps([
    { ...row, ...privateFields, nativeFailure: { ...http, ...privateFields } },
    { ...row, nativeFailure: list },
    { step: 'failure', code: 'cdp-command', nativeFailure: { ...cdp, ...privateFields } },
    { step: 'failure', code: 'webview-evaluation', nativeFailure: evaluation },
  ]), [row, { ...row, nativeFailure: list }, { step: 'failure', code: 'cdp-command', nativeFailure: cdp }, { step: 'failure', code: 'webview-evaluation', nativeFailure: evaluation }])
  const invalid = [
    { ...row, nativeFailure: { ...http, operation: 'private' } },
    { ...row, nativeFailure: { ...http, status: '400' } },
    { ...row, nativeFailure: { ...http, status: 200 } },
    { ...row, nativeFailure: { ...http, category: 'private' } },
    { ...row, nativeFailure: { ...http, operation: 'webview-list' } },
    { ...row, nativeFailure: { ...http, category: 'http-error' } },
    { ...row, code: 'cdp-command' },
    { ...row, step: 'Markdown' },
    { step: 'failure', code: 'cdp-command', nativeFailure: { ...cdp, phase: 'keyDown' } },
    { step: 'failure', code: 'cdp-command', nativeFailure: { ...cdp, code: -65537 } },
    { step: 'failure', code: 'cdp-command', nativeFailure: { ...cdp, code: null, category: 'unknown' } },
    { step: 'failure', code: 'cdp-command', nativeFailure: { ...cdp, category: 'invalid-request' } },
    { step: 'failure', code: 'cdp-timeout', nativeFailure: cdp },
    { step: 'failure', code: 'cdp-command', nativeFailure: { ...cdp, operation: 'private' } },
    { step: 'failure', code: 'webview-evaluation', nativeFailure: { ...evaluation, phase: 'mouseReleased' } },
  ]
  for (const item of invalid) {
    const clean = cleanSteps([item])
    assert.equal(clean.length, 1)
    assert.equal(clean[0].nativeFailure, undefined)
    assert.doesNotMatch(JSON.stringify(clean), /private/)
  }
  assert.equal(completeScenarios({ requested: 'Markdown', scenarios: { Sessions: { status: 'passed' }, Markdown: { status: 'passed' } } },
    [{ step: 'Sessions' }, { step: 'Sessions-passed' }, { step: 'Markdown' }, { step: 'Markdown-passed' }, row, { step: 'complete' }]), false)
})

test('native diagnostics finalizer retains sanitized primary detail and valid prior PNG, never passes a failure', t => {
  const { result, path, log, steps, finish, evidence } = fixture(t)
  result.status = 'failed'
  result.failure = 'smoke-timeout'
  save(path, result)
  const detail = { transport: 'http', operation: 'element-lookup', status: 404, category: 'stale-element-reference' }
  const row = { step: 'failure', code: 'driver-request', nativeFailure: detail, file: 'host', line: 43 }
  save(log, [...steps.slice(0, -1), { ...row, nativeFailure: { ...detail, message: 'private', url: 'private', path: 'private' }, command: 'private' }, { step: 'cleanup-failure' }])
  const { final, trace } = finish('failure')
  assert.equal(final.status, 'failed')
  assert.equal(final.failure, 'smoke-timeout')
  assert.deepEqual(trace.slice(-3), [row, { step: 'cleanup-failure' }, { step: 'smoke-timeout' }])
  assert.deepEqual(final.screenshots, result.screenshots)
  assert.deepEqual(readFileSync(join(evidence, 'markdown.png')), png)
})

test('monitor swap rejects missing or contaminated evidence on both platforms', t => {
  for (const os of ['Linux', 'Windows']) {
    for (const field of [...Object.keys(observed.TerminalMonitorSwap), 'focusSetup', 'private']) {
      const { result, path, finish } = fixture(t, 'TerminalMonitorSwap', os)
      result.scenarios.TerminalMonitorSwap[field] = field === 'private' ? 'private' : undefined
      save(path, result)
      assert.deepEqual(finish().final.scenarios, { TerminalMonitorSwap: { status: 'failed' } })
    }
    const { steps, result, finish } = fixture(t, 'TerminalMonitorSwap', os)
    assert.equal(finish().final.status, 'passed')
    for (const mark of steps.filter(e => e.step.startsWith('swap-'))) {
      assert.equal(completeScenarios(result, steps.filter(e => e !== mark)), false)
      assert.equal(completeScenarios(result, [...steps.slice(0,-2), mark, ...steps.slice(-2)]), false)
    }
  }
})

test('manual compact split evidence is bound and does not modify default visual scenes', t => {
  assert.deepEqual(measuredScenes('all'), Object.keys(regions))
  assert.equal(Object.hasOwn(regions, compactName), false)
  assert.deepEqual(measuredScenes('Navigation'), [])
  assert.deepEqual(measuredScenes('TerminalMonitorSwap'), [compactName])
  assert.equal(manualRegions[compactName].length, 2)
  assert.equal(validScene(compactScene, compactName), true)
  const { final } = fixture(t,'TerminalMonitorSwap').finish()
  assert.equal(final.status,'passed')
  assert.deepEqual(final.visual, {[compactName]:compactScene})
  for (const bad of [
    {...compactScene,width:1100}, {...compactScene,height:100},
    {...compactScene,boxes:[[10,10,60,15],[50,10,45,21]]}, // overlap
    {...compactScene,boxes:[[10,10,60,15],[80,40,45,21]]}, // different rows
    {...compactScene,boxes:[[10,10,60,15],[80,10,40,21]]}, // clipped action
    {...compactScene,private:'private'}, // unbounded metadata
  ]) {
    assert.equal(validScene(bad, compactName), false)
    const { result,path,evidence,finish } = fixture(t,'TerminalMonitorSwap')
    result.visual[compactName] = bad
    save(path,result)
    const { final } = finish()
    assert.equal(final.status,'failed')
    assert.deepEqual(final.scenarios,{TerminalMonitorSwap:{status:'failed'}})
    assert.deepEqual(final.screenshots,[])
    assert.throws(()=>readFileSync(join(evidence,compactName+'.png')), /ENOENT/)
  }
  for (const mutate of [
    ({evidence})=>save(join(evidence,compactName+'.png'),png), // wrong size
    ({evidence})=>rmSync(join(evidence,compactName+'.png')), // missing capture
    ({path,result})=>{result.source='d'.repeat(40);save(path,result)}, // unbound capture
  ]) {
    const f=fixture(t,'TerminalMonitorSwap');mutate(f)
    const { final } = f.finish()
    assert.equal(final.status,'failed')
    assert.deepEqual(final.screenshots,[])
  }
})

test('compact split geometry requires long title ellipsis and full status/action hit boxes', () => {
  const box = (x,y,width,height)=>({x,y,left:x,top:y,width,height,right:x+width,bottom:y+height})
  const element = (r,text='',overflowWidth=r.width)=>({
    textContent:text, clientWidth:r.width, clientHeight:r.height, scrollWidth:overflowWidth, scrollHeight:r.height,
    getBoundingClientRect:()=>r, disabled:false, closest:()=>null, contains(el){return el===this},
  })
  const run = edit => {
    const active = element(box(295,85,490,700)), preview = element(box(786,85,490,700))
    const caption = element(box(786,85,490,40)), status = element(box(795,100,119,17),'Preview · no input')
    const title = element(box(920,100,245,17),'w'.repeat(80),600)
    const button = element(box(1180,95,70,26),'Work here')
    const selectors = {
      '.terminal-stack > .terminal-pane.is-active': [active],
      '.terminal-stack > .terminal-pane.is-monitor': [preview],
      [manualRegions[compactName][0]]:[status], [manualRegions[compactName][1]]:[button],
    }
    preview.querySelector=css=>css==='.terminal-monitor-caption'?caption:null
    caption.querySelector=css=>({':scope > span':status, ':scope > strong':title, ':scope > button.terminal-monitor-swap':button})[css]
    const style={visibility:'visible',opacity:'1',overflowX:'hidden',textOverflow:'ellipsis'}
    const doc = { fonts:{status:'loaded'}, querySelectorAll:css=>selectors[css]??[],
      elementFromPoint:(x,y)=>[status,button].find(el=> {
        const r=el.getBoundingClientRect();return x>=r.left&&x<=r.right&&y>=r.top&&y<=r.bottom
      }) }
    if(edit) edit({active,preview,caption,status,title,button,doc,style,selectors,box})
    return runInNewContext(geometry(compactName),{document:doc,getComputedStyle:()=>style,devicePixelRatio:1,innerWidth:1280,innerHeight:820})
  }
  assert.deepEqual(JSON.parse(JSON.stringify(run())),{width:1280,height:820,boxes:[[795,100,119,17],[1180,95,70,26]]})
  for(const edit of [
    ({title})=>{title.textContent='wrong'},
    ({title})=>{title.scrollWidth=title.clientWidth},
    ({style})=>{style.textOverflow='clip'},
    ({button})=>{button.closest=()=>({})},
    ({button})=>{button.scrollWidth=button.clientWidth+3},
    ({status})=>{status.scrollWidth=status.clientWidth+3},
    ({button,box})=>{button.getBoundingClientRect=()=>box(1140,95,70,26)},
    ({preview,box})=>{preview.getBoundingClientRect=()=>box(786,150,490,500)},
    ({doc})=>{doc.elementFromPoint=()=>null},
    ({selectors,status})=>{selectors[manualRegions[compactName][0]].push(status)},
  ]) assert.equal(run(edit),false)
})

test('monitor focus setup receipt is exact and platform-bound', t => {
  for (const [platform, expected, other] of [
    ['Windows','programmatic-webview-focus','trusted-caption-tab'],
    ['Linux','trusted-caption-tab','programmatic-webview-focus'],
  ]) {
    const good = fixture(t,'TerminalMonitorSwap',platform)
    assert.equal(good.finish().final.scenarios.TerminalMonitorSwap.focusSetup,expected)
    for (const invalid of [other, true, [expected], {mode:expected}, 'private']) {
      const bad = fixture(t,'TerminalMonitorSwap',platform)
      bad.result.scenarios.TerminalMonitorSwap.focusSetup = invalid
      save(bad.path,bad.result)
      assert.deepEqual(bad.finish().final.scenarios,{TerminalMonitorSwap:{status:'failed'}})
    }
  }
})

// Pure predicate test; a mocked focus method is not WebView2 or native key evidence.
function focusSetupFixture(from=1,to=2) {
  const a={className:'terminal-pane is-active',isConnected:true}, p={className:'terminal-pane is-monitor',isConnected:true}
  const label='Work here, monitor '+(from===1?'activealpha'+'a'.repeat(69):'w'.repeat(80))
  const selector='.terminal-pane.is-monitor .terminal-monitor-caption > button.terminal-monitor-swap'
  const state={documentFocused:true,focusCalls:0,rect:{left:100,top:50,right:170,bottom:74,width:70,height:24},pending:[],disconnected:false}
  class HTMLButtonElement {
    isConnected=true; title=label; textContent='Work here'; label=label; disabled=false; blocked=false
    closest(css){return css==='.terminal-pane'?p:this.blocked?{}:null}
    matches(){return this.disabled}
    getAttribute(){return this.label}
    getBoundingClientRect(){return state.rect}
    getClientRects(){return [state.rect]}
    contains(target){return target===this}
    focus(options){state.focusCalls++;assert.equal(options.preventScroll,true);assert.equal(Object.keys(options).length,1);doc.activeElement=this}
  }
  const b=new HTMLButtonElement()
  const lookup={
    [selector]:[b],'.terminal-pane.is-active':[a],'.terminal-pane.is-monitor':[p],
    [`.terminal-stack > .terminal-pane:nth-child(${from})`]:[a],
    [`.terminal-stack > .terminal-pane:nth-child(${to})`]:[p],
  }
  const doc={hasFocus:()=>state.documentFocused,activeElement:null,
    querySelector:css=>lookup[css]?.[0],querySelectorAll:css=>lookup[css]??[],elementFromPoint:()=>b}
  const rows=[];rows[from-1]=[a];rows[to-1]=[p]
  const window={__ompSmokeMonitorNodes:rows}
  const style={display:'block',visibility:'visible',opacity:'1'}
  class MutationObserver {
    constructor(callback){state.callback=callback}
    observe(){}
    takeRecords(){return state.pending}
    disconnect(){state.disconnected=true}
  }
  const env={document:doc,window,HTMLButtonElement,MutationObserver,innerWidth:1000,innerHeight:800,getComputedStyle:()=>style}
  return {a,p,b,doc,lookup,selector,state,style,
    start:()=>runInNewContext(windowsFocusSetupExpression(from,to),env),
    finish:()=>runInNewContext(finishWindowsFocusSetup,env)}
}

test('Windows setup focuses only the exact visible button, once, and requires unchanged role and focus', () => {
  for (const [from,to] of [[1,2],[2,1]]) {
    const f=focusSetupFixture(from,to)
    assert.equal(f.start(),true);assert.equal(f.state.focusCalls,1);assert.equal(f.doc.activeElement,f.b)
    assert.equal(f.start(),false);assert.equal(f.state.focusCalls,1)
    assert.equal(f.finish(),true);assert.equal(f.state.disconnected,true);assert.equal(f.finish(),false)
  }
  for(const edit of [
    ({state})=>{state.documentFocused=false},
    ({b})=>{b.isConnected=false},
    ({b})=>{b.disabled=true},
    ({b})=>{b.blocked=true},
    ({b})=>{b.label='wrong'},
    ({b})=>{b.title='wrong'},
    ({b})=>{b.textContent='wrong'},
    ({a})=>{a.className='terminal-pane is-active is-monitor'},
    ({p})=>{p.isConnected=false},
    ({lookup,selector,b})=>{lookup[selector].push(b)},
    ({lookup,a})=>{lookup['.terminal-pane.is-active'].push(a)},
    ({lookup,p})=>{lookup['.terminal-stack > .terminal-pane:nth-child(1)']=[p]},
    ({state})=>{state.rect.left=-1},
    ({style})=>{style.opacity='0'},
    ({style})=>{style.visibility='hidden'},
    ({doc})=>{doc.elementFromPoint=()=>null},
  ]) {
    const f=focusSetupFixture();edit(f);assert.equal(f.start(),false);assert.equal(f.state.focusCalls,0)
  }
  for (const throws of [false,true]) {
    const noFocus=focusSetupFixture();noFocus.b.focus=()=>{noFocus.state.focusCalls++;if(throws) throw Error('focus')}
    assert.equal(noFocus.start(),false);assert.equal(noFocus.state.focusCalls,1);assert.equal(noFocus.state.disconnected,true)
  }
  for(const edit of [
    ({doc})=>{doc.activeElement=null},
    ({state})=>{state.documentFocused=false},
    ({p})=>{p.className='terminal-pane'},
    ({a,state})=>{state.pending.push({target:a,oldValue:'terminal-pane'})}, // transient lost role, restored now
    ({b})=>{b.isConnected=false},
  ]) {
    const f=focusSetupFixture();assert.equal(f.start(),true);edit(f)
    assert.equal(f.finish(),false);assert.equal(f.state.disconnected,true);assert.equal(f.state.focusCalls,1)
  }
})
