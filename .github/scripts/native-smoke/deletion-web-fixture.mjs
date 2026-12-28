// Synthetic names only. Independent expected representation of the known
// fixture characters, never import the product's deletion formatter.
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readdir, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const TITLE = 'Twin history witness: ' + 'recorded notes from several work periods. '.repeat(20)
export const CREATED = '2026-12-01T08:30:00Z'
export const LIMIT = 1024
export const LEASE_SUFFIX = '.omp-desktop.lock'
export const hash = data => createHash('sha256').update(data).digest('hex')
export function must(ok, code) { if (!ok) throw Error(code) }
export const digest = async p => {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(p)) h.update(chunk)
  return h.digest('hex')
}

function escapedDisplay(value) {
  return '"' + value.replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\u200b', '\\u{200b}')
    .replaceAll('\u202e', '\\u{202e}')
    .replaceAll('\n', '\\u{000a}') + '"'
}

export function fixtureCases(root, windows) {
  const p = windows ? path.win32 : path.posix
  must(p.isAbsolute(root) && !/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}"\p{Zl}\p{Zp}]/u.test(root), 'fixture-root')
  const sessionRoot = p.join(root, 'sessions'), workspace = p.join(root, 'workspace')
  const hidden = '\u200b', bidi = '\u202e', c0 = windows ? '' : '\n'
  const dir = 'history-' + hidden.repeat(55) + bidi + '-archive'
  const suffix = '-FINAL-identity.jsonl'
  const base = p.join(sessionRoot, dir, 'copy' + bidi + c0 + suffix)
  const missing = LIMIT - escapedDisplay(base).length
  must(Number.isInteger(missing) && missing >= 8, 'fixture-budget')
  const repeat = Math.floor(missing / 8), padding = 'p'.repeat(missing % 8)
  const targetStem = 'copy' + hidden.repeat(repeat) + bidi + c0 + padding + '-FINAL-identity'
  const target = p.join(sessionRoot, dir, targetStem + '.jsonl')
  const plainStem = 'copy' + padding + '-FINAL-identity'
  const sibling = p.join(sessionRoot, 'history--archive', plainStem + '.jsonl')
  const regularSuffix = 'regular-FINAL.jsonl'
  const regularBase = p.join(sessionRoot, 'ordinary-', regularSuffix)
  must(regularBase.length <= 220,'fixture-root')
  const regular = p.join(sessionRoot, 'ordinary-' + 'r'.repeat(220 - regularBase.length), regularSuffix)
  const targetDisplay = escapedDisplay(target)
  const cases = [
    { name: 'escaped-boundary', file: target, display: targetDisplay, escaped: true, ageDays: 2 },
    { name: 'regular-long', file: regular, display: regular, escaped: false, ageDays: 4 },
    { name: 'plain-sibling', file: sibling, display: sibling, escaped: false, ageDays: 6 },
  ].map(c => ({...c, marker: c.ageDays + ' days ago',
    relative: p.relative(sessionRoot, c.file), artifact: c.file.slice(0, -6),
    artifactRelative: p.relative(sessionRoot, c.file.slice(0, -6))}))
  must(targetDisplay.length === LIMIT && target.length < 240 && regular.length === 220 &&
    targetDisplay.endsWith('-FINAL-identity.jsonl"') && targetDisplay.includes('\\u{202e}') &&
    targetDisplay.includes('\\u{200b}') && (windows || targetDisplay.includes('\\u{000a}')) &&
    cases.every(c => c.relative.split(p.sep).every(component => Buffer.byteLength(component) <= 235)) &&
    Buffer.byteLength(p.basename(target) + LEASE_SUFFIX) <= 255 && target.length + LEASE_SUFFIX.length < 260 &&
    [target,sibling,regular].every((v,i,a) => a.indexOf(v) === i) && workspace.length <= 150, 'fixture-budget')
  return { sessionRoot, workspace, cases }
}

export async function seedFixtures(root, windows) {
  const fixture = fixtureCases(root, windows)
  for (const dir of ['workspace','sessions','agent','home','tmp','config','codex']) await mkdir(path.join(root, dir), { mode: 0o700 })
  await writeFile(path.join(fixture.workspace, 'unrelated-workspace-marker.txt'), 'Workspace witness; must remain intact.\n', { flag: 'wx', mode: 0o600 })
  for (const c of fixture.cases) {
    await mkdir(path.dirname(c.file), { recursive: true, mode: 0o700 })
    const rows = [
      { type: 'session', version: 3, id: randomUUID(), timestamp: CREATED, cwd: fixture.workspace, title: TITLE, titleSource: 'user' },
      { type: 'message', id: 'ok000001', parentId: null, timestamp: CREATED, message: { role: 'user', content: [{ type: 'text', text: 'Synthetic saved dialogue only.' }], timestamp: Date.parse(CREATED) } },
    ]
    await writeFile(c.file, rows.map(row => JSON.stringify(row)).join('\n') + '\n', { flag: 'wx', mode: 0o600 })
    const at = new Date(Date.now() - c.ageDays * 86400000)
    await utimes(c.file, at, at)
    await mkdir(c.artifact, { mode: 0o700 })
    await writeFile(path.join(c.artifact, 'synthetic-preservation.marker'), 'Related synthetic artifact: ' + c.name + '\n', { flag: 'wx', mode: 0o600 })
  }
  return fixture
}

export async function inventory(root, dir = root, depth = 0) {
  must(depth <= 4, 'inventory-depth')
  const rows = []
  for (const name of (await readdir(dir)).sort()) {
    const file = path.join(dir,name), st = await lstat(file,{bigint:true})
    must(!st.isSymbolicLink(),'inventory-link')
    const relative = path.relative(root,file)
    if (st.isDirectory()) {
      rows.push({ relative, kind: 'directory', inode: String(st.ino) })
      rows.push(...await inventory(root,file,depth+1))
    } else {
      must(st.isFile() && st.size < 16384n,'inventory-file')
      rows.push({ relative, kind: 'file', inode: String(st.ino), bytes: String(st.size), mtimeNs: String(st.mtimeNs), sha: await digest(file) })
    }
  }
  must(rows.length <= 64,'inventory-bound')
  return rows.sort((a,b) => a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0)
}
export const inventoryHash = rows => hash(JSON.stringify(rows))

// Native delete deliberately leaves one empty lease sidecar for the exact
// removed file (SessionLease::release_cleanly). Never delete it to make a test
// pass. All other paths, file identities, mtimes and content are strict.
export function deletionInventory(original, after, target, separator = path.sep) {
  const artifactPrefix = target.artifactRelative + separator
  const sidecar = target.relative + LEASE_SUFFIX
  const removed = row => row.relative === target.relative || row.relative === target.artifactRelative || row.relative.startsWith(artifactPrefix)
  const kept = original.filter(row => !removed(row))
  const surviving = after.filter(row => row.relative !== sidecar)
  const targetGone = !after.some(removed)
  const artifactsGone = !after.some(row => row.relative === target.artifactRelative || row.relative.startsWith(artifactPrefix))
  const lock = after.filter(row => row.relative === sidecar)
  const oneCleanLease = !original.some(row => row.relative === sidecar) && lock.length === 1 &&
    lock[0].kind === 'file' && lock[0].bytes === '0' && lock[0].sha === hash('')
  const exactSurvivors = JSON.stringify(kept) === JSON.stringify(surviving)
  return { targetGone, artifactsGone, oneCleanLease, exactSurvivors, ok: targetGone && artifactsGone && oneCleanLease && exactSurvivors }
}
