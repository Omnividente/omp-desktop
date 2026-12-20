import { appendFile, lstat, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PNG } from 'pngjs'
import { regions, validFrame, validScene } from './regions.mjs'
import { identity } from '../report.mjs'

import { readBoundedRunnerFile as bounded } from '../../read-bounded-runner-file.mjs'
const readJson = async path => JSON.parse(await bounded(path, 65536))
const root = fileURLToPath(new URL('baselines/', import.meta.url))

async function png(path) {
  const data = await bounded(path, 8 * 1024 * 1024)
  if (data.length < 33 || data.readBigUInt64BE() !== 0x89504e470d0a1a0an || data.toString('latin1', 12, 16) !== 'IHDR') {
    throw Error(`Invalid PNG header: ${basename(path)}`)
  }
  if (!validFrame(data.readUInt32BE(16), data.readUInt32BE(20)) || data[28] !== 0) {
    throw Error(`Invalid screenshot dimensions or interlacing: ${basename(path)}`)
  }
  return PNG.sync.read(data)
}

// Keep expected and actual in the same coordinate system even when a control changes size.
export function compare(expected, actual) {
  const width = Math.max(expected.width, actual.width)
  const height = Math.max(expected.height, actual.height)
  const diff = new PNG({ width, height })
  let changed = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = 4 * (y * expected.width + x), b = 4 * (y * actual.width + x)
      const i = 4 * (y * width + x)
      let mismatch = x >= Math.min(expected.width, actual.width) || y >= Math.min(expected.height, actual.height)
      for (let c = 0; c < 4 && !mismatch; c++) mismatch = Math.abs(expected.data[a+c] - actual.data[b+c]) > 24
      if (mismatch) {
        changed++
        diff.data.writeUInt32BE(0xff165dff, i)
      } else {
        const shade = Math.round(actual.data[b+1] / 3)
        diff.data.fill(shade, i, i+3)
        diff.data[i+3] = 255
      }
    }
  }
  return { diff, changed, mismatch: changed > width * height * 0.003 || expected.width !== actual.width || expected.height !== actual.height }
}

async function baselineGeometry(baselines, platform) {
  const baseline = join(baselines, platform)
  if (!(await lstat(baselines)).isDirectory() || !(await lstat(baseline)).isDirectory()) throw Error('Invalid baseline directory')
  const expected = await readJson(join(baseline, 'geometry.json'))
  if (!expected || Object.keys(expected).length !== Object.keys(regions).length ||
      !Object.keys(regions).every(name => validScene(expected[name], name))) throw Error('Invalid baseline geometry')
  return expected
}

export async function checkBaselines(baselines = root) {
  for (const platform of ['Windows', 'Linux']) {
    const geometry = await baselineGeometry(baselines, platform)
    for (const name of Object.keys(regions)) {
      for (const [i, [, , width, height]] of geometry[name].boxes.entries()) {
        const file = `${name}-${i}.png`
        const image = await png(join(baselines, platform, file))
        if (image.width !== width || image.height !== height) throw Error(`Invalid reference size: ${platform}/${file}`)
      }
    }
  }
}

export async function inspect(evidence, output, env, baselines = root) {
  const raw = await readJson(join(evidence, 'result.json'))
  if (!['Windows', 'Linux'].includes(raw.platform) || !Object.entries(identity(env)).every(([key, value]) => raw[key] === value)) {
    throw Error('Wrong visual source')
  }
  const expected = await baselineGeometry(baselines, raw.platform)
  return render(raw, evidence, output, baselines, expected)
}

async function render(raw, evidence, output, baselines, expected) {
  const { platform, source, witness, visual, status, requested, run, attempt } = raw
  if (status !== 'passed' || requested !== 'all' || !['Windows', 'Linux'].includes(platform) ||
      !/^[0-9a-f]{40}$/.test(source) || !/^[0-9a-f]{40}$/.test(witness) || !/^\d+$/.test(run) || !/^\d+$/.test(attempt)) throw Error('Wrong visual source')
  const files = [], issues = [], geometry = {}
  const emit = async (relative, data) => {
    const path = join(output, relative)
    await writeFile(path, Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
    files.push(path)
  }
  for (const dir of expected ? ['actual', 'expected', 'diff'] : ['actual']) await mkdir(join(output, dir))
  for (const name of Object.keys(regions)) {
    const image = await png(join(evidence, `${name}.png`))
    const scene = visual[name]
    if (!validScene(scene, name) || image.width !== scene.width || image.height !== scene.height) {
      throw Error(`Invalid native viewport: ${name}`)
    }
    geometry[name] = scene
    if (expected && (scene.width !== expected[name]?.width || scene.height !== expected[name]?.height ||
        JSON.stringify(scene.boxes) !== JSON.stringify(expected[name]?.boxes))) issues.push(`${name}: geometry`)
    for (const [i, box] of scene.boxes.entries()) {
      const [x, y, width, height] = box
      const file = `${name}-${i}.png`
      const crop = new PNG({ width, height })
      PNG.bitblt(image, crop, x, y, width, height, 0, 0)
      await emit(`actual/${file}`, PNG.sync.write(crop))
      if (!expected) continue
      const original = await png(join(baselines, platform, file)).catch(error => {
        if (error.code !== 'ENOENT') throw error
        issues.push(`${file}: missing reference`)
        return null
      })
      if (!original) continue
      const { diff, changed, mismatch } = compare(original, crop)
      await emit(`expected/${file}`, PNG.sync.write(original))
      await emit(`diff/${file}`, PNG.sync.write(diff))
      if (mismatch) issues.push(`${file}: ${changed} pixels`)
    }
  }
  await emit('actual/geometry.json', geometry)
  if (expected) await emit('expected/geometry.json', expected)
  const report = { platform, source, witness, run, attempt, issues, status: !expected ? 'unreviewed' : issues.length ? 'changed' : 'matched' }
  await emit('comparison.json', report)
  return { report, files }
}

async function main(args) {
  if (args.length) {
    const [mode, evidence, sha] = args
    if (mode !== '--candidate' || args.length !== 3 || process.env.CI || process.env.GITHUB_ACTIONS) {
      throw Error('Local use only: node compare.mjs --candidate <native-artifact-directory> <reviewed-main-sha>')
    }
    const raw = await readJson(join(evidence, 'result.json'))
    if (raw.schema !== 1 || raw.branch !== 'main' || raw.source !== sha || raw.witness !== sha) throw Error('Wrong visual source')
    const output = await mkdtemp(join(tmpdir(), 'visual-candidate-'))
    const { report } = await render(raw, evidence, output, null, null)
    console.log(JSON.stringify({ ...report, output }))
    return
  }
  const { RUNNER_TEMP, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env
  const output = await mkdtemp(join(RUNNER_TEMP, 'visual-'))
  const { report, files } = await inspect(join(RUNNER_TEMP, 'native-evidence'), output, process.env)
  await appendFile(GITHUB_OUTPUT, `files<<END_FILES\n${files.join('\n')}\nEND_FILES\nstatus=${report.status}\n`)
  await appendFile(GITHUB_STEP_SUMMARY, `\nVisual comparison: **${report.status}** (${report.issues.length} differences).\n`)
  console.log(JSON.stringify(report))
  if (report.status !== 'matched') process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
