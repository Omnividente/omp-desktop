// Typed, bounded synthetic witness observations only. Never include a DOM
// string, terminal text, raw image, path, process identifier, or exception dump.
const knownFailures=new Set([
  'admission','occupied','diagnostic-cap','diagnostic-reason','diagnostic-size','native-operation','nonempty-profile','known-folders',
  'target','ready','start','receiver-changed','receiver-finished','one-pty','query-focus','select-focus','output-mode',
  'type-only-in-query','query','scope-1-0','scope-0-1','scope-0-0','private-exact-row','exact-control','selected',
  'refused','exited','extra-pty','pixel-evidence','scrollbar-grip','mapping-evidence','mapping-changed','geometry-changed','driver-request','desktop-child','desktop-exit','desktop-shutdown',
  'webkit-library','webkit-listener','gtk-element','gtk-foreground','gtk-ready','gtk-window','wry-session',
  'webview-browser-missing','webview-browser-name','webview-evaluation','webview-listener','webview-listener-address',
  'webview-listener-ancestry','webview-page','webview-probe-command','webview-probe-executable','webview-probe-input',
  'webview-probe-query','webview-probe-result','webview-probe-timeout','webview-target','webview-version',
  'ambiguous-page','cdp-command','cdp-timeout','click-target','unsupported-key','shutdown',
  ...['open-picker','query-input','check-tabs','search-further','close-picker','new-session','select-result','reveal-exact',
      'return-tail','stale-reveal','mapping-return-tail','stale-repeat'].map(x=>x+'-ready'),
])
export const failureCode = error => knownFailures.has(error?.message)?error.message:'native-operation'

export function makeProbes(report, stage, now = Date.now) {
  return async (name, action) => {
    if (report.probes.length >= 160) throw new Error('diagnostic-cap')
    const entry = {stage:stage(),name,attempts:0,ok:false}
    report.probes.push(entry)
    const started = now()
    try {
      const answer = await action(entry)
      entry.ok = true
      return answer
    } catch (error) {
      entry.failure = failureCode(error)
      throw error
    } finally { entry.elapsedMs = Math.max(0, now()-started) }
  }
}

export function count(entry, reason) {
  const keys=['matched','unmatched','no-rect','png-size','rect-changed','geometry',
    'gap','sparse','sequence','decoded','mapping-geometry','mapping-top','mapping-gap','mapping-sequence','mapping-pitch','mapping-ok']
  if (!keys.includes(reason)) throw new Error('diagnostic-reason')
  entry.counts ??= {}
  entry.counts[reason] = (entry.counts[reason] ?? 0)+1
}

export function rectTuple(r) {
  if (!r) return null
  const values=[r.left,r.top,r.width,r.height,r.vw,r.vh]
  return values.every(v=>Number.isFinite(v)&&Math.abs(v)<=20000)?values:null
}

export function frameSample(entry, sample) {
  entry.last=sample
  entry.samples ??= []
  if (JSON.stringify(entry.samples.at(-1)) !== JSON.stringify(sample)) {
    entry.samples.push(sample)
    if(entry.samples.length>3)entry.samples.shift()
  }
}

// Return only classifiers and numeric values. Regex-match the product's exact
// known English labels; no unrecognized visible text is returned. The expected
// query is one of the offline fixture's fixed strings, compared but not returned.
export function uiSnapshotExpression(needle) {
  return String.raw`(() => {
    try {
      const q=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)]
      const input=q('.terminal-tab-picker input[type=search]'),mode=q('.terminal-tab-picker-state select')
      const check=q('.terminal-output-check'),more=q('.terminal-output-more'),reveal=q('.terminal-output-reveal')
      const status=q('.terminal-tab-picker [role=status]')?.textContent ?? ''
      const results=all('.terminal-tab-picker-result')
      const visible=e=>!!e?.getClientRects().length
      const bounded=n=>Number.isSafeInteger(n)&&n>=0&&n<=100000?n:null
      const counts=/^Matches: (\d+)\. Tabs checked: (\d+), unavailable: (\d+), not yet checked: (\d+), with earlier rows: (\d+)\.$/.exec(status)
      const parsed=counts?counts.slice(1).map(s=>bounded(Number(s))):null
      const resultRows=results.slice(0,12).map(e=>{
        const m=/Tab #(\d+) · Buffer row (\d+)/.exec(e.innerText)
        return m?m.slice(1).map(s=>bounded(Number(s))):null
      })
      const go=/^Go to buffer row (\d+)$/.exec(reveal?.getAttribute('aria-label') ?? '')
      const meta=q('.terminal-meta'),terminal=q('.terminal-pane.is-active .xterm-helper-textarea')
      return {
        picker:visible(q('.terminal-tab-picker')),windowFocused:document.hasFocus(),
        queryPresent:!!input,queryFocused:!!input&&document.activeElement===input,
        queryEmpty:!!input&&input.value==='',queryMatches:!!input&&input.value===__EXPECTED__,
        selectFocused:!!mode&&document.activeElement===mode,modeTab:mode?.value==='tab',modeOutput:mode?.value==='output',
        checkVisible:visible(check),checkEnabled:!!check&&!check.disabled,
        moreVisible:visible(more),moreDisabled:!!more&&more.getAttribute('aria-disabled')==='true',
        resultCount:bounded(results.length),resultRows,statusCounts:parsed,
        revealVisible:visible(reveal),revealDisabled:!!reveal&&reveal.getAttribute('aria-disabled')==='true',
        revealRow:go?bounded(Number(go[1])):null,
        revealChanged:reveal?.getAttribute('aria-label')==='The output or tabs have changed. Check again.',
        terminalCount:bounded(all('.terminal-tab').length),activePaneCount:bounded(all('.terminal-pane.is-active').length),
        terminalFocused:!!terminal&&document.activeElement===terminal,
        exited:!!q('.terminal-tab.is-active.is-exited'),
        metaSize:meta?[bounded(meta.clientWidth),bounded(meta.clientHeight)]:null,
        revealSlotSize:q('.terminal-output-slot')?[bounded(q('.terminal-output-slot').clientWidth),bounded(q('.terminal-output-slot').clientHeight)]:null
      }
    } catch { return null }
  })()`.replace('__EXPECTED__',()=>JSON.stringify(needle))
}
