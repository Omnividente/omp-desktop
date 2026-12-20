import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { boundedFocusFixture, exactFocusHistory, exactFocusReceipts, exactInput, exactTrace,
  focusFixtureReady, focusMetadataPreflight } from './focus-564.mjs'
import { focusEnterEvent } from './host.mjs'

test('requires empty input bytes, not a line or an inactive receiver', () => {
  assert.equal(exactInput(Buffer.alloc(0)), true)
  for (const unexpected of ['\r', '\n', '\x1b[I', '\x1b[O', 'fixture']) {
    assert.equal(exactInput(Buffer.from(unexpected)), false)
  }
})

test('requires exactly one deliberate CR, not an empty, normalized, or delayed stream', () => {
  assert.equal(exactInput(Buffer.from([13]), true), true)
  for (const wrong of ['', '\n', '\r\n', '\r\r', '\x1b[I\r']) assert.equal(exactInput(Buffer.from(wrong), true), false)
})

test('rejects misrouted repeats, reordered events, and late release after window loss', () => {
  const press = ['keydown', false, 'cue'], repeat = ['keydown', true, 'cue'], up = ['keyup', false, 'cue']
  assert.equal(exactTrace([press, repeat, up], [press, repeat, up]), true)
  assert.equal(exactTrace([press, ['keydown', true, 'pty'], up], [press, repeat, up]), false)
  assert.equal(exactTrace([press, up, repeat], [press, repeat, up]), false)
  assert.equal(exactTrace([press, up], [press]), false)
  assert.equal(exactTrace(null, [press]), false)
  const blurredUp = ['keyup', false, 'controls']
  assert.equal(exactTrace([press, blurredUp], [press, blurredUp]), true)
  assert.equal(exactTrace([press, ['keyup', false, 'pty']], [press, blurredUp]), false)
})

test('scoped CDP phases omit text and only repeat marks autoRepeat', () => {
  const base = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }
  assert.deepEqual(focusEnterEvent('down'), { ...base, type: 'rawKeyDown', autoRepeat: false })
  assert.deepEqual(focusEnterEvent('repeat'), { ...base, type: 'rawKeyDown', autoRepeat: true })
  assert.deepEqual(focusEnterEvent('up'), { ...base, type: 'keyUp', autoRepeat: false })
  assert.throws(() => focusEnterEvent('ordinary'), /focus-delivery-phase/)
})

test('stock runner refuses the private mode outside the pinned hosted admission before launching', () => {
  const runner = fileURLToPath(new URL('./run.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [runner, '--focus-564'], { encoding: 'utf8', env: {}, timeout: 5000 })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Error: focus-admission/)
})

const agent = String.raw`C:\fixture\.omp-focus-test\agent`
const model = JSON.stringify({ models: [{ provider: 'fixture', id: 'reason', reasoning: true, kind: 'chat', thinking: ['medium','high'] }] })
const output = new Map([
  ['--version', '19.8.6'], ['config list --json', '{"modelRoles":{"default":"fixture/reason"}}'],
  ['config list', 'modelRoles = fixture/reason'], ['config path', agent],
  ['models refresh --json --kind all', model], ['models --json --kind all', model],
  ['usage --json', '{}'], ['update --check', 'Fixture updates disabled'],
])

test('preflight isolates the R2 bare config list rejection without starting Desktop', () => {
  const read = args => output.get(args.join(' '))
  const r2 = focusMetadataPreflight(args => {
    if (args.join(' ') === 'config list') throw new Error('unexpected synthetic metadata command')
    return read(args)
  }, agent)
  assert.deepEqual(Object.entries(r2).filter(([, status]) => status !== 'ok'), [['configText','command-failed']])
  assert.ok(Object.values(focusMetadataPreflight(read, agent)).every(status => status === 'ok'))
  const receiver = readFileSync(new URL('./receiver.rs', import.meta.url), 'utf8')
  assert.match(receiver, /\["config", "list"\] => println!\("modelRoles = fixture\/reason"\)/)
})

test('preflight rejects another agent path or a model without usable reasoning metadata', () => {
  const wrong = focusMetadataPreflight(args => {
    const key = args.join(' ')
    if (key === 'config path') return 'relative/agent'
    if (key === 'models --json --kind all') return '{"models":[]}'
    return output.get(key)
  }, agent)
  assert.deepEqual(Object.entries(wrong).filter(([, status]) => status !== 'ok'),
    [['agentPath','invalid-response'], ['catalogList','invalid-response']])
})

test('UI diagnostic keeps only gate booleans/enums and separates absent controls from hidden CTA', () => {
  const snapshot = { appTitle: true, appOrigin: true, soleTab: true, activeXterm: true, effort: 'disabled-empty', cue: 'visible' }
  assert.equal(focusFixtureReady(boundedFocusFixture(snapshot)), true)
  assert.equal(focusFixtureReady(boundedFocusFixture({ ...snapshot, effort: 'absent' })), false)
  assert.deepEqual(boundedFocusFixture({ ...snapshot, cue: 'hidden', forbidden: 'details' }), { ...snapshot, cue: 'hidden' })
  assert.equal(boundedFocusFixture({ ...snapshot, effort: 'raw page content' }).effort, 'unknown')
})


test('live resumed fixture has exactly the receiver quartet and the resumed journal lease sidecar', async t => {
  const root = await mkdtemp(join(tmpdir(), 'focus564-layout-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const sessions = join(root, 'sessions'), id = 'terminal-42-9', resumed = 'report.jsonl'
  const journals = [resumed, 'notes.jsonl'], sidecar = `${resumed}.omp-desktop.lock`
  await mkdir(sessions)
  for (const name of journals) await writeFile(join(sessions, name), 'fixed journal bytes')
  const readSessions = () => readdir(sessions, { withFileTypes: true })
  const readRoot = () => readdir(root, { withFileTypes: true })
  assert.equal(exactFocusHistory(await readSessions(), journals, resumed), false) // live lease must exist
  await writeFile(join(sessions, sidecar), 'opaque lease metadata, never parsed')
  // R3 compared all names against the pre-resume journals and falsely rejected this layout.
  assert.notDeepEqual((await readdir(sessions)).sort(), [...journals].sort())
  assert.equal(exactFocusHistory(await readSessions(), journals, resumed), true)
  for (const name of ['notes.jsonl.omp-desktop.lock', 'duplicate.jsonl', 'extra.tmp']) {
    await writeFile(join(sessions, name), '')
    assert.equal(exactFocusHistory(await readSessions(), journals, resumed), false)
    await rm(join(sessions, name))
  }
  await rm(join(sessions, sidecar))
  await mkdir(join(sessions, sidecar))
  assert.equal(exactFocusHistory(await readSessions(), journals, resumed), false)

  await writeFile(join(root, id), 'ready\n')
  await writeFile(join(root, `resumed-${id}`), resumed)
  await writeFile(join(root, `focus-pid-${id}`), '123')
  assert.equal(exactFocusReceipts(await readRoot(), id), false) // bare ready alone is insufficient
  await writeFile(join(root, `focus-bytes-${id}`), Buffer.from([13]))
  assert.equal(exactFocusReceipts(await readRoot(), id), true)
  for (const other of ['terminal-42-10', 'focus-pid-terminal-42-10', 'focus-bytes-terminal-99-1', 'resumed-terminal-42-1']) {
    await writeFile(join(root, other), '')
    assert.equal(exactFocusReceipts(await readRoot(), id), false)
    await rm(join(root, other))
  }
  await rm(join(root, id))
  await mkdir(join(root, id))
  assert.equal(exactFocusReceipts(await readRoot(), id), false)
})
