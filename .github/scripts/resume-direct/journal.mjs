// Private offline witness component. No I/O, network, providers or Desktop commands.
// Pass only bytes of the synthetic journal, read by an independently confined collector.
// A match corroborates a scoped watcher row, NOT PID ownership, UI/IPC order, or a full pass.
import { createHash } from 'node:crypto'
const decoder = new TextDecoder('utf-8', { fatal: true })
const models = new Set(['dot-witness/alpha', 'dot-witness/beta'])
const levels = new Set(['low', 'medium', 'high'])
const fail = code => { throw Error(code) }
const digest = value => createHash('sha256').update(value).digest('hex')
export function indexBytes(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 1024 * 1024 || bytes.at(-1) !== 10) fail('bounded-complete-journal')
  const rows = [], ids = new Set()
  let header
  for (let i = 0; i < bytes.length;) {
    const n = bytes.indexOf(10, i)
    if (n - i > 32768 || rows.length >= 2048) fail('bounded-row')
    const line = bytes.subarray(i, n)
    const v = JSON.parse(decoder.decode(line))
    if (v == null || typeof v !== 'object' || Array.isArray(v)) fail('row-object')
    if (v.type === 'session') {
      if (header || rows.length > 1 || (rows.length === 1 && rows[0].v.type !== 'title') ||
          v.version !== 3 || typeof v.id !== 'string' || !v.id ||
          typeof v.cwd !== 'string' || !v.cwd || typeof v.timestamp !== 'string') fail('header')
      header = v
    } else if (v.type !== 'title' && !header) fail('pre-header')
    if (typeof v.id === 'string') {
      if (ids.has(v.id)) fail('duplicate-id')
      ids.add(v.id)
    }
    rows.push({ start:i, end:n+1, sha:digest(line), v })
    i = n + 1
  }
  if (!header) fail('missing-header')
  return { header, rows, end:bytes.length }
}
export function history(rows) {
  // All user/assistant messages including ordering and complete serialized bytes.
  return rows.filter(r => r.v.type === 'message').map(r => r.sha)
}
export function assertPreserved(initial, current) {
  const x = history(initial.rows), y = history(current.rows)
  if (!x.length || x.length !== y.length || x.some((h,i) => h !== y[i])) fail('history-changed')
  if (initial.header.cwd !== current.header.cwd) fail('cwd-changed')
}
export function assertFork(a, b) {
  assertPreserved(a, b)
  if (a.header.id === b.header.id || b.header.parentSession !== a.header.id || b.header.forkTrigger !== 'fork') fail('not-our-fork')
}
export function corroborate(index, receipt, bound) {
  // Input floor is an actual pinned snapshot after bind (B's inherited initial file in particular).
  // Never reuse an offset across different journals/generations; accept complete LF rows only.
  if (!bound || !receipt || !['modelChange','thinkingLevelChange'].includes(receipt.kind) ||
      !Number.isSafeInteger(bound.scope) || bound.scope < 0 ||
      !Number.isSafeInteger(bound.generation) || bound.generation < 0 ||
      !Number.isSafeInteger(bound.after) || bound.after < 0 ||
      typeof bound.terminalId !== 'string' || !bound.terminalId || index.header.id !== bound.journalId ||
      receipt.terminalId !== bound.terminalId || receipt.toolApprovalScope !== bound.scope ||
      (receipt.selectorGeneration ?? 0) !== bound.generation ||
      !Number.isSafeInteger(receipt.selectorThrough) || receipt.selectorThrough <= bound.after) fail('unbound-stamp')
  const row = index.rows.find(r => r.end === receipt.selectorThrough && r.start >= bound.after)
  if (!row) fail('not-new-row-boundary')
  const v = row.v
  if (typeof v.id !== 'string' || !v.id) fail('unidentified-row')
  if (receipt.kind === 'modelChange') {
    if (v.type !== 'model_change' || !models.has(v.model) || v.model !== receipt.model ||
        v.resolvedModelIsFallback === true || v.role === 'fallback' || (v.role ?? null) !== (receipt.modelRole ?? null)) fail('model-row')
  } else if (v.type !== 'thinking_level_change' || !levels.has(v.thinkingLevel) ||
             v.thinkingLevel !== receipt.thinkingLevel || v.configured !== receipt.configuredThinkingLevel ||
             v.configured !== v.thinkingLevel) fail('effort-row')
  return { through:row.end, rowSHA256:row.sha }
}
