import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { exactInput, exactTrace } from './focus-564.mjs'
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
