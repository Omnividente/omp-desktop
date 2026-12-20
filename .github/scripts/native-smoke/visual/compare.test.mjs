import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { identity } from '../report.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PNG } from 'pngjs'
import { inspect } from './compare.mjs'
import { regions } from './regions.mjs'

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
    assert.equal((await run()).status, 'unreviewed')
    await cp(join(out, 'actual'), platformDir, { recursive: true })
    assert.equal((await run()).status, 'matched')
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
    await rm(join(platformDir, 'interface-1040-0.png'))
    const partial = await run()
    assert.equal(partial.status, 'changed')
    assert.equal(partial.issues[0], 'interface-1040-0.png: missing reference')
    assert.deepEqual(JSON.parse(await readFile(join(out, 'actual', 'geometry.json'))), data.visual)
    const manifest = join(platformDir, 'geometry.json')
    await writeFile(manifest, Buffer.alloc(65537))
    await assert.rejects(run(), /oversized proof file/)
    for (const text of ['null', 'false', '{}']) {
      await writeFile(manifest, text)
      await assert.rejects(run(), /Invalid baseline geometry/)
    }
    await rm(manifest)
    await assert.rejects(run(), { code: 'ENOENT' })
    await rm(platformDir, { recursive: true })
    await assert.rejects(run(), { code: 'ENOENT' })
    await rm(references, { recursive: true })
    await rm(join(root, 'markdown.png'))
    await assert.rejects(run(), { code: 'ENOENT' })
  })
}
