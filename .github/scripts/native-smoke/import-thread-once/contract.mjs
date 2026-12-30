import { createHash } from 'node:crypto'

export const H = '38e2cd7e415d5173c7cb33e25d80ad3dd343316c'
export const T = '89fc143c6ce811cd7893fcfec9bc6663f99a23c5'
export const branch = 'refs/heads/dot/proof-acp-import-thread-653-once'
export const stages = ['seed', 'first-picker', 'new', 'first-stop', 'bound-fixture',
  'second-picker', 'update-refused', 'copy', 'final-stop', 'cleanup']
export const title = 'Import Codex/OMP'
export const summary = 'Cannot overwrite the OMP session: it belongs to an ACP thread or its identity could not be verified. Create a new copy instead.'
export const detail = '[session_import_thread_identity] Нельзя безопасно перезаписать сессию OMP: принадлежность потоку ACP есть или идентичность назначения не подтверждена. Создайте новую копию.'
export function check(value, code) { if (!value) throw new Error(code) }
export const sha = bytes => createHash('sha256').update(bytes).digest('hex')
export function fnv(bytes) {
  let hash = 0xcbf29ce484222325n
  for (const byte of bytes) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n)
  return hash.toString(16).padStart(16, '0')
}
export const stem = id => 'imported-omp-' + fnv(Buffer.from('omp\0' + id))
export function importedRows(bytes, expected) {
  check(bytes.length && bytes.length <= 65536 && bytes.at(-1) === 10, 'journal')
  const rows = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trimEnd().split('\n').map(line => JSON.parse(line))
  check(rows.length === 4 && rows[0].type === 'title' && rows[1].type === 'session' &&
    rows[2].type === 'message' && rows[3].type === 'custom', 'journal')
  const h = rows[1], provenance = h.importSource
  check(h.id === expected.id && h.version === 3 && h.cwd === expected.cwd &&
    h.timestamp === expected.timestamp && !Object.hasOwn(h, 'threadId') &&
    provenance?.type === 'omp' && provenance.id === expected.sourceId &&
    provenance.path === expected.source && provenance.fingerprint === expected.fingerprint &&
    /^[a-f0-9]{32}$/.test(provenance.copyWriteNonce), 'header')
  check(JSON.stringify(rows[2]) === JSON.stringify(expected.message) &&
    rows[3].customType === 'omp-desktop-import' && rows[3].data.sourceId === expected.sourceId &&
    rows[3].data.sourcePath === expected.source && rows[3].data.sourceFingerprint === provenance.fingerprint,
    'journal')
  return rows
}
export function notice(imported, copied, failed) {
  return 'Imported: ' + imported + ' · Updated: 0 · Copies created: ' + copied +
    ' · Skipped: 0 · Failed: ' + failed
}
export function admitted(env) {
  return env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    env.GITHUB_REPOSITORY === 'Omnividente/omp-desktop' && env.GITHUB_EVENT_NAME === 'push' &&
    env.GITHUB_REF === branch && env.GITHUB_RUN_ATTEMPT === '1' && env.GITHUB_JOB === 'witness' &&
    /^[0-9a-f]{40}$/.test(env.GITHUB_SHA ?? '') && /^[0-9]+$/.test(env.GITHUB_RUN_ID ?? '') &&
    env.RUNNER_ARCH === 'X64' && ['Windows', 'Linux'].includes(env.RUNNER_OS)
}
export function validSuccess(r, env) {
  const d = r.digests, eq = (a, b) => a === b && /^[a-f0-9]{64}$/.test(a ?? '')
  return admitted(env) && r.schema === 1 && r.run === env.GITHUB_RUN_ID && r.attempt === '1' &&
    r.witness === env.GITHUB_SHA && r.product === H && r.tree === T && r.platform === env.RUNNER_OS &&
    r.status === 'passed' && r.failure === null && r.cleanupFailure === false && safeReceipt(r,env) &&
    r.engine === (r.platform === 'Windows' ? 'WebView2' : 'WebKitGTK') &&
    typeof r.version === 'string' && /^[a-zA-Z0-9.+:~-]{1,80}$/.test(r.version) &&
    /^[a-f0-9]{64}$/.test(r.binary ?? '') &&
    JSON.stringify(r.stages) === JSON.stringify(stages) &&
    r.pickers === 2 && r.stops === 2 && r.noPty === true && r.cleaned === true &&
    d && eq(d.source, d.sourceAfter) && eq(d.sourceAttachment, d.sourceAttachmentAfter) &&
    eq(d.anchor, d.anchorAfter) && eq(d.bound, d.boundAfterUpdate) && eq(d.bound, d.boundAfterCopy) &&
    eq(d.boundAttachment, d.boundAttachmentAfterUpdate) && eq(d.boundAttachment, d.boundAttachmentAfterCopy) &&
    eq(d.newAttachment, d.sourceAttachment) && eq(d.copyAttachment, d.sourceAttachment) &&
    /^[a-f0-9]{64}$/.test(d.newJournal ?? '') && /^[a-f0-9]{64}$/.test(d.copyJournal ?? '') &&
    d.newJournal !== d.bound && d.copyJournal !== d.bound && d.copyJournal !== d.newJournal &&
    d.boundAttachment !== d.sourceAttachment
}

const digestKeys = ['source','sourceAttachment','anchor','sourceAfter','sourceAttachmentAfter','anchorAfter',
  'newJournal','newAttachment','bound','boundAttachment','boundAfterUpdate','boundAttachmentAfterUpdate',
  'copyJournal','copyAttachment','boundAfterCopy','boundAttachmentAfterCopy']
export function safeReceipt(r, env) {
  const keys=['schema','product','tree','witness','run','attempt','job','platform','engine','version','binary',
    'status','failure','stages','pickers','stops','noPty','cleaned','cleanupFailure','digests']
  const h=v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v)
  return admitted(env) && r && Object.keys(r).length===keys.length && keys.every(k=>Object.hasOwn(r,k)) &&
    r.schema===1 && r.product===H && r.tree===T && r.witness===env.GITHUB_SHA && r.run===env.GITHUB_RUN_ID &&
    r.attempt==='1' && r.job===env.GITHUB_JOB && r.platform===env.RUNNER_OS && ['passed','failed'].includes(r.status) &&
    [null,'interrupted','receipt','cleanup',...stages].includes(r.failure) &&
    [null,'WebView2','WebKitGTK'].includes(r.engine) &&
    (r.version===null || typeof r.version==='string' && /^[a-zA-Z0-9.+:~-]{1,80}$/.test(r.version)) &&
    (r.binary===null || h(r.binary)) && Array.isArray(r.stages) &&
    r.stages.length<=stages.length && r.stages.every((s,i)=>s===stages[i]) &&
    [0,1,2].includes(r.pickers) && [0,1,2].includes(r.stops) &&
    [r.cleaned,r.noPty,r.cleanupFailure].every(v=>typeof v==='boolean') &&
    r.digests && typeof r.digests==='object' && !Array.isArray(r.digests) &&
    Object.keys(r.digests).every(k=>digestKeys.includes(k) && h(r.digests[k]))
}
