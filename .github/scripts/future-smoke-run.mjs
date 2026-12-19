import { createHash } from "node:crypto"
import { realpath } from "node:fs/promises"
import { isAbsolute, join, relative } from "node:path"
import { requireFutureSourceBinding } from "./future-production-source.mjs"
import { harnessRefName } from "./production-harness-ref.mjs"
import { BASE_IDENTITY, TARGET_TAG, TARGET_VERSION } from "./production-smoke-guards.mjs"
import { readBoundedRunnerFile } from "./read-bounded-runner-file.mjs"

const project = "Omnividente/omp-desktop"
const oid = (s) => typeof s === "string" && s.length === 40 && !/[^0-9a-f]/.test(s)
const positive = (n) => Number.isSafeInteger(n) && n > 0
const exactId = (s) => typeof s === "string" && positive(Number(s)) && String(Number(s)) === s
const trusted = new WeakSet()
const install = ".github/workflows/production-install-smoke.yml"
const updater = ".github/workflows/production-updater-smoke.yml"
export const futureSmokeEvidence = "future-smoke-admission.json"
const probeTemplate = "ba65f644acc949d14146fe203bb6ad0b6c4834a926f798421d9ce73c0f8cafca"
const legacyFloor = 'const PRODUCTION_PROBE_VERSION: &str = "0.11.2";'
const strictTag = /^(?:v)(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?![\s\S])/

function need(ok, reason) {
  if (!ok) throw new Error("Future smoke admission: " + reason)
}
function version(tag) {
  const match = typeof tag === "string" && tag.length <= 64 && strictTag.exec(tag)
  need(match, "invalid version tag")
  return match.slice(1).map(BigInt)
}
function validatedIdentity(pin) {
  version(pin?.tag)
  need(
    oid(pin.sourceSha) && oid(pin.tagObjectSha) && positive(pin.releaseId),
    "incomplete release pin",
  )
  return {
    tag: pin.tag,
    version: pin.tag.slice(1),
    commit: pin.sourceSha,
    tagObjectSha: pin.tagObjectSha,
    releaseId: pin.releaseId,
  }
}
function context(env) {
  const win = env.RUNNER_OS === "Windows"
  const linux = env.RUNNER_OS === "Linux"
  const role =
    (env.GITHUB_JOB === "windows-production-install" && win) ||
    (env.GITHUB_JOB === "linux-production-install" && linux)
      ? install
      : env.GITHUB_JOB === "production-broker" && (win || linux)
        ? updater
        : null
  const harnessRef = env.GITHUB_REF
  harnessRefName(harnessRef)
  need(
    role &&
      env.GITHUB_ACTIONS === "true" &&
      env.GITHUB_REPOSITORY === project &&
      env.RUNNER_ENVIRONMENT === "github-hosted" &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      exactId(env.GITHUB_REPOSITORY_ID) &&
      exactId(env.GITHUB_RUN_ID) &&
      exactId(env.GITHUB_RUN_ATTEMPT) &&
      oid(env.PRODUCTION_HARNESS_SHA) &&
      oid(env.PRODUCTION_TARGET_SHA) &&
      env.GITHUB_SHA === env.PRODUCTION_HARNESS_SHA &&
      env.GITHUB_WORKFLOW_SHA === env.PRODUCTION_HARNESS_SHA &&
      env.GITHUB_WORKFLOW_REF === project + "/" + role + "@" + harnessRef,
    "not the exact hosted workflow at a full ref",
  )
  return {
    repositoryId: Number(env.GITHUB_REPOSITORY_ID),
    workflowPath: role,
    runId: Number(env.GITHUB_RUN_ID),
    runAttempt: Number(env.GITHUB_RUN_ATTEMPT),
  }
}

// The injected adapter must independently authorize this exact run and verify the live H
// ref/signature, B=Latest, and immutable published C/original build. The callback never
// receives dispatch B/C/H values. Do not construct it from the candidate pin, dispatch
// inputs, ordinary environment, a ref alone, or the GitHub token alone.
export async function admitFutureSmoke(repository, committedTag, env, readAuthorizedRun) {
  version(committedTag)
  const lookup = context(env)
  need(typeof readAuthorizedRun === "function", "no independently protected acceptance adapter")
  const pins = structuredClone(await readAuthorizedRun(lookup))
  need(
    pins?.repositoryId === lookup.repositoryId &&
      pins.workflowPath === lookup.workflowPath &&
      pins.runId === lookup.runId &&
      pins.runAttempt === lookup.runAttempt &&
      pins.harnessRef === env.GITHUB_REF &&
      pins.harnessSha === env.PRODUCTION_HARNESS_SHA &&
      pins.candidate?.tag === committedTag &&
      pins.candidate?.sourceSha === env.PRODUCTION_TARGET_SHA &&
      String(pins.candidate?.releaseId) === env.PRODUCTION_TARGET_RELEASE_ID &&
      String(pins.candidate?.buildRunId) === env.PRODUCTION_TARGET_RUN_ID,
    "independent authorization does not match the candidate, harness, or run",
  )
  const base = validatedIdentity(pins.baseline)
  const target = validatedIdentity(pins.candidate)
  const ids = [base.commit, base.tagObjectSha, target.commit, target.tagObjectSha, pins.harnessSha]
  need(
    new Set(ids).size === 5 &&
      base.releaseId !== target.releaseId &&
      positive(pins.candidate.buildRunId),
    "overlapping release identity",
  )
  requireFutureSourceBinding(repository, pins)
  const admission = Object.freeze({
    format: "future-v2",
    ...lookup,
    harnessRef: pins.harnessRef,
    harnessSha: pins.harnessSha,
    base: Object.freeze(base),
    target: Object.freeze({ ...target, releaseRunId: pins.candidate.buildRunId }),
  })
  trusted.add(admission)
  return admission
}

// Intended for an isolated diagnostic build copy, never either pinned checkout.
// Normalize CRLF for the pinned template digest without changing any input line ending.
function diagnosticTemplate(source, baseVersion) {
  need(Buffer.isBuffer(source), "expected exact Rust template bytes")
  version("v" + baseVersion)
  const raw = source.toString("utf8")
  const normalized = raw.replaceAll("\r\n", "\n")
  need(
    createHash("sha256").update(normalized).digest("hex") === probeTemplate &&
      raw.split(legacyFloor).length === 2,
    "unexpected Rust PROBE template",
  )
  return Buffer.from(
    raw.replace(legacyFloor, 'const PRODUCTION_PROBE_VERSION: &str = "' + baseVersion + '";'),
  )
}
export function diagnosticFloorBytes(source, admission) {
  need(trusted.has(admission) && admission.workflowPath === updater, "unadmitted PROBE replacement")
  return diagnosticTemplate(source, admission.base.version)
}

// A comparison only; it cannot stage a probe or supply authorization.
export function matchesDiagnosticFloor(source, output, version) {
  return Buffer.isBuffer(output) && output.equals(diagnosticTemplate(source, version))
}

// Private runner-local handoff produced only after acquisition from authenticated pins.
// Downstream tools bind it again to this exact workflow and release environment.
export async function productionSmokeIdentity(directory, env = process.env) {
  if (!env.PRODUCTION_SMOKE_FORMAT || env.PRODUCTION_SMOKE_FORMAT === "legacy-v1")
    return { base: BASE_IDENTITY, target: { version: TARGET_VERSION, tag: TARGET_TAG } }
  need(env.PRODUCTION_SMOKE_FORMAT === "future-v2", "invalid receipt format")
  const lookup = context(env)
  const digest = env.PRODUCTION_SMOKE_ADMISSION_SHA256
  need(
    typeof digest === "string" && digest.length === 64 && !/[^0-9a-f]/.test(digest),
    "missing acquisition handoff digest",
  )
  const attempt = `${lookup.runId}-${lookup.runAttempt}`
  let root = `production-updater-${attempt}`
  if (env.GITHUB_JOB === "windows-production-install") {
    need(["clean", "upgrade"].includes(env.PRODUCTION_SCENARIO), "invalid NSIS scenario")
    root = `production-install-${attempt}-${env.PRODUCTION_SCENARIO}`
  } else if (env.GITHUB_JOB === "linux-production-install") {
    root = `production-appimage-${attempt}`
  }
  need(
    typeof env.RUNNER_TEMP === "string" &&
      isAbsolute(env.RUNNER_TEMP) &&
      typeof directory === "string" &&
      isAbsolute(directory),
    "missing absolute runner evidence directory",
  )
  const temp = await realpath(env.RUNNER_TEMP)
  const expected = join(root, "evidence")
  const canonical = await realpath(directory)
  need(
    relative(temp, directory) === expected && relative(temp, canonical) === expected,
    "unowned runner evidence directory",
  )
  const bytes = await readBoundedRunnerFile(join(canonical, futureSmokeEvidence), 4096)
  need(
    createHash("sha256").update(bytes).digest("hex") === digest,
    "acquisition handoff digest mismatch",
  )
  const proof = JSON.parse(bytes.toString("utf8"))
  need(
    proof.format === "future-v2" &&
      proof.repositoryId === lookup.repositoryId &&
      proof.workflowPath === lookup.workflowPath &&
      proof.runId === lookup.runId &&
      proof.runAttempt === lookup.runAttempt &&
      proof.harnessRef === env.GITHUB_REF &&
      proof.harnessSha === env.PRODUCTION_HARNESS_SHA &&
      proof.target.commit === env.PRODUCTION_TARGET_SHA &&
      String(proof.target.releaseId) === env.PRODUCTION_TARGET_RELEASE_ID &&
      String(proof.target.releaseRunId) === env.PRODUCTION_TARGET_RUN_ID,
    "admission handoff belongs to different workflow or release",
  )
  return proof
}

export function productionReceiptDays(admission, cap) {
  if (!admission) return 3
  need(trusted.has(admission) && exactId(cap), "artifact retention cap unavailable")
  return Math.min(Number(cap), 90)
}
