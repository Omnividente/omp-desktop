import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { diagnosticFloorBytes, matchesDiagnosticFloor } from "./future-smoke-run.mjs"

const modulePath = "src-tauri/src/updater_e2e.rs"
const sourceProof = "future-smoke-probe-input.json"
const binaryProof = "future-smoke-probe-binary.json"
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex")
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP)$/i.test(key),
  ),
)
Object.assign(env, {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
})
const git = (root, ...args) =>
  execFileSync(
    "git",
    ["--no-optional-locks", "--no-replace-objects", "--no-lazy-fetch", "-C", root, ...args],
    {
      env,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      timeout: 60000,
      stdio: ["ignore", "pipe", "ignore"],
    },
  )
const head = (root) => git(root, "rev-parse", "HEAD").trim()
const copyRoot = (evidence) => join(dirname(evidence), "diagnostic-source")
const same = (left, right) => relative(left, right) === ""
function need(ok, what) {
  if (!ok) throw new Error("Future production PROBE: " + what)
}
function inside(root, file) {
  const part = relative(root, file)
  return (
    part &&
    part !== ".." &&
    !part.startsWith("../") &&
    !part.startsWith("..\\") &&
    !isAbsolute(part)
  )
}
async function ordinary(path, allowHardlink = false) {
  const info = await lstat(path)
  need(
    info.isFile() && (allowHardlink || info.nlink === 1) && same(await realpath(path), path),
    "unowned input",
  )
  return info
}
async function read(path) {
  const info = await ordinary(path)
  need(info.size > 0 && info.size <= 8192, "unbounded PROBE proof")
  return JSON.parse(await readFile(path, "utf8"))
}
async function proof(path, data) {
  await writeFile(path, JSON.stringify(data) + "\n", { flag: "wx" })
}
function keys(a) {
  return {
    harnessSha: a.harnessSha,
    targetSha: a.target.commit,
    targetVersion: a.target.version,
    baseVersion: a.base.version,
    baseReleaseId: a.base.releaseId,
    targetReleaseId: a.target.releaseId,
    workflowRun: a.runId,
    runAttempt: a.runAttempt,
  }
}
function exact(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

export async function stageFutureProbe(harness, evidence, admission) {
  // Do not write anything if an ordinary object is presented as authorization.
  const source = await readFile(join(harness, modulePath))
  const transformed = diagnosticFloorBytes(source, admission)
  const root = copyRoot(evidence)
  const runnerRoot = await realpath(process.env.RUNNER_TEMP)
  need(
    inside(runnerRoot, root) && head(harness) === admission.harnessSha,
    "wrong pristine H or destination",
  )
  await mkdir(root)
  git(
    root,
    "-c",
    "protocol.allow=never",
    "-c",
    "protocol.file.allow=always",
    "clone",
    "--quiet",
    "--shared",
    "--no-checkout",
    "--",
    harness,
    root,
  )
  git(root, "checkout", "--quiet", "--detach", admission.harnessSha, "--")
  need(head(root) === admission.harnessSha, "diagnostic checkout did not land on H")
  need(
    git(root, "status", "--porcelain", "--untracked-files=all") === "",
    "diagnostic copy not pristine",
  )
  const file = join(root, modulePath)
  await ordinary(file)
  need((await readFile(file)).equals(source), "working-tree EOL or source mismatch")
  await writeFile(file, transformed, { flag: "w" })
  await proof(join(evidence, sourceProof), {
    ...keys(admission),
    sourceSha256: hash(source),
    diagnosticSha256: hash(transformed),
  })
  await verifyFutureProbeSource(harness, evidence, admission)
  return root
}

export async function verifyFutureProbeSource(harness, evidence, admission) {
  const root = copyRoot(evidence)
  const runnerRoot = await realpath(process.env.RUNNER_TEMP)
  need(
    inside(runnerRoot, root) &&
      same(await realpath(root), root) &&
      head(root) === admission.harnessSha &&
      head(harness) === admission.harnessSha,
    "wrong pristine H or diagnostic source",
  )
  const source = await readFile(join(harness, modulePath))
  const transformed = await readFile(join(root, modulePath))
  need(
    matchesDiagnosticFloor(source, transformed, admission.base.version),
    "not the single approved Rust floor change",
  )
  const expected = {
    ...keys(admission),
    sourceSha256: hash(source),
    diagnosticSha256: hash(transformed),
  }
  need(
    exact(await read(join(evidence, sourceProof)), expected),
    "staged PROBE source proof changed",
  )
  const changed = git(root, "diff", "--name-only", "-z", "HEAD", "--")
  const expectedChanged = source.equals(transformed) ? "" : modulePath + "\0"
  need(
    changed === expectedChanged && !git(root, "ls-files", "-z", "--others", "--exclude-standard"),
    "another diagnostic build input changed",
  )
  return { root, ...expected }
}

async function probeBinary(root) {
  const release = join(root, "src-tauri", "target", "release")
  if (process.platform === "win32") return join(release, "omp-desktop.exe")
  need(process.platform === "linux", "unsupported PROBE platform")
  const images = join(release, "bundle", "appimage")
  const matches = (await readdir(images)).filter((name) => name.endsWith(".AppImage"))
  need(matches.length === 1, "expected one diagnostic AppImage")
  return join(images, matches[0])
}
async function observedBinary(root, admission) {
  const path = await probeBinary(root)
  const info = await ordinary(path, true)
  need(inside(root, path) && info.size > 0, "unowned diagnostic image")
  const digest = createHash("sha256")
  for await (const chunk of createReadStream(path)) digest.update(chunk)
  return { ...keys(admission), path, bytes: info.size, sha256: digest.digest("hex") }
}
export async function bindFutureProbeBinary(harness, evidence, admission) {
  const { root } = await verifyFutureProbeSource(harness, evidence, admission)
  const binary = await observedBinary(root, admission)
  await proof(join(evidence, binaryProof), binary)
  return binary
}
export async function verifyFutureProbeBinary(harness, evidence, admission, path) {
  const { root } = await verifyFutureProbeSource(harness, evidence, admission)
  const binary = await observedBinary(root, admission)
  need(
    same(resolve(path), binary.path) && exact(await read(join(evidence, binaryProof)), binary),
    "diagnostic image did not match the reviewed build",
  )
  return binary
}
