import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { identity } from '../report.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PNG } from 'pngjs'
import { checkBaselines, compare, inspect } from './compare.mjs'
import { regions } from './regions.mjs'

test('approved Windows and Linux crops must decode and match their manifest dimensions', () => checkBaselines())

test('channel and area boundaries do not mask a resize', () => {
  const original = new PNG({ width: 100, height: 10, fill: true })
  const actual = new PNG({ width: 100, height: 10, fill: true })
  actual.data.fill(24)
  assert.equal(compare(original, actual).changed, 0)
  actual.data.fill(25, 0, 12)
  assert.equal(compare(original, actual).mismatch, false)
  actual.data[12] = 25
  assert.equal(compare(original, actual).mismatch, true)
  const frame = width => new PNG({ width, height: 10, fill: true })
  assert.equal(compare(frame(1000), frame(1001)).mismatch, true)
})

for (const platform of ['Windows', 'Linux']) {
  test(`${platform}: identical render, moved control, deleted pixels and missing screen`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'screens-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    let out
    const references = join(root, 'baselines')
    const platformDir = join(references, platform)
    const env = { SOURCE_SHA: 'a'.repeat(40), GITHUB_SHA: 'a'.repeat(40), RUNNER_OS: platform, SCENARIO: 'all',
      GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1', SOURCE_BRANCH: 'main' }
    const data = { ...identity(env), status: 'passed', visual: {} }
    const image = new PNG({ width: 120, height: 80 })
    image.data.fill(255)
    const result = () => writeFile(join(root, 'result.json'), JSON.stringify(data))
    for (const [name, selectors] of Object.entries(regions)) {
      data.visual[name] = { width: 120, height: 80, boxes: selectors.map((_, i) => [5 + i * 36, 10, 32, 30]) }
      await writeFile(join(root, `${name}.png`), PNG.sync.write(image))
    }
    await result()
    const run = async (vars = env) => {
      out = await mkdtemp(join(root, 'comparison-'))
      await writeFile(join(out, 'foreign.txt'), 'private')
      const { report, files } = await inspect(root, out, vars, references)
      assert.ok(!files.includes(join(out, 'foreign.txt')))
      return report
    }
    for (const patch of [{ GITHUB_SHA: 'b'.repeat(40) }, { GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_RUN_ID: '345' }]) {
      await assert.rejects(run({ ...env, ...patch }), /Wrong visual source/)
      await assert.rejects(readFile(join(out, 'comparison.json')), { code: 'ENOENT' })
    }
    await assert.rejects(run(), { code: 'ENOENT' })
    await assert.rejects(checkBaselines(references), { code: 'ENOENT' })
    const candidate = (flags, sha = env.SOURCE_SHA) => spawnSync(process.execPath,
      [fileURLToPath(new URL('./compare.mjs', import.meta.url)), '--candidate', root, sha],
      { encoding: 'utf8', env: { ...process.env, TMPDIR: root, TMP: root, TEMP: root, CI: '', GITHUB_ACTIONS: '', ...flags } })
    assert.match(candidate({ GITHUB_ACTIONS: 'true' }).stderr, /Local use only/)
    assert.match(candidate({ CI: 'true' }).stderr, /Local use only/)
    assert.match(candidate({}, 'b'.repeat(40)).stderr, /Wrong visual source/)
    const local = candidate({})
    assert.equal(local.status, 0, local.stderr)
    const generated = JSON.parse(local.stdout)
    assert.equal(generated.status, 'unreviewed')
    await assert.rejects(run(), { code: 'ENOENT' })
    await cp(join(generated.output, 'actual'), platformDir, { recursive: true })
    await assert.rejects(checkBaselines(references), { code: 'ENOENT' })
    await cp(platformDir, join(references, platform === 'Windows' ? 'Linux' : 'Windows'), { recursive: true })
    await checkBaselines(references)
    assert.equal((await run()).status, 'matched')
    const reference = join(platformDir, 'interface-1040-0.png')
    const approved = await readFile(reference)
    await writeFile(reference, PNG.sync.write(image))
    await assert.rejects(checkBaselines(references), /Invalid reference size/)
    assert.equal((await run()).status, 'changed')
    await writeFile(reference, Buffer.alloc(40))
    await assert.rejects(checkBaselines(references), /Invalid PNG header: interface-1040-0\.png/)
    await assert.rejects(run(), /Invalid PNG header: interface-1040-0\.png/)
    const corrupt = Buffer.from(approved)
    corrupt[29] ^= 1 // IHDR checksum
    await writeFile(reference, corrupt)
    await assert.rejects(checkBaselines(references), /CRC|stream/i)
    await assert.rejects(run(), /CRC|stream/i)
    await writeFile(reference, approved)
    data.visual['settings-restarted'].boxes[0][0] += 2
    await result()
    image.data.fill(0, 120 * 4 * 14, 120 * 4 * 18)
    await writeFile(join(root, 'markdown.png'), PNG.sync.write(image))
    const diff = await run()
    assert.equal(diff.status, 'changed')
    assert.deepEqual(diff.issues, ['markdown-0.png: 128 pixels', 'markdown-1.png: 128 pixels', 'settings-restarted: geometry'])
    const pixel = async dir => PNG.sync.read(await readFile(join(out, dir, 'markdown-0.png'))).data.readUInt32BE(4 * 32 * 4)
    assert.equal(await pixel('actual'), 0)
    assert.equal(await pixel('expected'), 0xffffffff)
    assert.equal(await pixel('diff'), 0xff165dff)
    await rm(reference)
    await assert.rejects(checkBaselines(references), { code: 'ENOENT' })
    const partial = await run()
    assert.equal(partial.status, 'changed')
    assert.equal(partial.issues[0], 'interface-1040-0.png: missing reference')
    assert.deepEqual(JSON.parse(await readFile(join(out, 'actual', 'geometry.json'))), data.visual)
    await writeFile(reference, approved)
    await rm(join(root, 'markdown.png'))
    await assert.rejects(run(), { code: 'ENOENT' })
    const manifest = join(platformDir, 'geometry.json')
    await writeFile(manifest, Buffer.alloc(65537))
    await assert.rejects(run(), /oversized proof file/)
    const geometry = (width, height) => JSON.stringify({ ...data.visual, markdown: { ...data.visual.markdown, width, height } })
    await writeFile(manifest, geometry(2048, 1400))
    await checkBaselines(references)
    for (const text of ['null', 'false', '{}', geometry(2049, 1400), geometry(2048, 1401)]) {
      await writeFile(manifest, text)
      await assert.rejects(run(), /Invalid baseline geometry/)
      await assert.rejects(checkBaselines(references), /Invalid baseline geometry/)
    }
    await rm(manifest)
    await assert.rejects(run(), { code: 'ENOENT', path: manifest })
    await assert.rejects(checkBaselines(references), { code: 'ENOENT', path: manifest })
    await rm(platformDir, { recursive: true })
    await assert.rejects(run(), { code: 'ENOENT', path: platformDir })
    await assert.rejects(checkBaselines(references), { code: 'ENOENT', path: platformDir })
  })
}
