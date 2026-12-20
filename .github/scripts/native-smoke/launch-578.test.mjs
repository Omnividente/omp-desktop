import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import test from 'node:test'
import { launch578Metadata, parseLaunch578Receipt } from './launch-578.mjs'

const agent = resolve('synthetic-agent')
const metadata = {
  '--version': '19.8.6\n',
  'config path': agent,
  'config list --json': '{"modelRoles":{"default":"fixture/reason:medium"}}',
  'config list': 'modelRoles = fixture/reason:medium',
  'models --json --kind all': '{"models":[{"provider":"fixture","id":"reason","kind":"chat","reasoning":true,"thinking":["medium","high"]}]}',
  'usage --json': '{}',
  'update --check': 'Fixture updates disabled',
}
metadata['models refresh --json --kind all'] = metadata['models --json --kind all']
const response = key => (...args) => key[args[0].join(' ')]

test('preflight recognizes all eight actual metadata calls on the selected platform', () => {
  const values = launch578Metadata(response(metadata), agent)
  assert.equal(Object.keys(values).length, 8)
  assert.ok(Object.values(values).every(value => value === 'ok'))
})

test('preflight fails before the app on missing bare config list, wrong agent or unsupported effort', () => {
  const checks = launch578Metadata(args => {
    const key = args.join(' ')
    if (key === 'config list') throw new Error('test fixture deliberately missing')
    if (key === 'models --json --kind all') return metadata[key].replace('high', 'low')
    return metadata[key]
  }, resolve('different-agent'))
  assert.equal(checks.configText, 'command-failed')
  assert.equal(checks.agentPath, 'invalid-response')
  assert.equal(checks.catalogList, 'invalid-response')
  assert.equal(checks.catalogRefresh, 'ok')
})

test('raw receipt binds the Desktop and rejects unrelated, malformed or self evidence', () => {
  const file = 'launch-578-terminal-100-2'
  assert.deepEqual(parseLaunch578Receipt(file, '101 explicit\n', 100), { pid: 101, mode: 'explicit' })
  assert.deepEqual(parseLaunch578Receipt(file, '112 default\r\n', 100), { pid: 112, mode: 'default' })
  assert.deepEqual(parseLaunch578Receipt(file, '112 rejected-argv\n', 100), { pid: 112, mode: 'rejected-argv' })
  for (const [name, content] of [[file, '100 explicit\n'], [file, '0 explicit\n'],
    [file, '9007199254740993 explicit\n'], [file, '101 explicit\n102 default\n'],
    ['backup-' + file, '101 explicit\n'], ['launch-578-terminal-99-2', '101 explicit\n'],
    [file, '101 synthetic-pass\n']]) assert.equal(parseLaunch578Receipt(name, content, 100), null)
})

test('non-hosted run stops before fixture or renderer work', () => {
  const result = spawnSync(process.execPath, ['.github/scripts/native-smoke/run.mjs', '--launch-578'],
    { env: { ...process.env, GITHUB_ACTIONS: 'false' }, encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Error: launch-578-admission/)
})
