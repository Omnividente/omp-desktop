// Emit one runner-local receipt only after the trusted harness completed its native
// and immutable-assets checks. This is not a signature or standalone provenance.
// jobKey is the logical GITHUB_JOB. A consumer must recover the numeric job ID from
// the exact trusted GitHub run/attempt, verify its steps, role and artifact origin,
// then replace jobKey with jobId for assertProductionEvidenceBindings.
import { createHash } from "node:crypto"
import { lstat, open, realpath, writeFile } from "node:fs/promises"
import { dirname, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { isDeepStrictEqual } from "node:util"

const repository = "Omnividente/omp-desktop"
const jsonLimit = 1024 * 1024
const receiptLimit = 16 * 1024
const baseFiles = [
  "frozen-production-metadata.json",
  "final-production-metadata.json",
  "verified-production-assets.json",
  "production-assets-gate.json",
  "production-assets-final-gate.json",
]
const hash = (value) => createHash("sha256").update(value).digest("hex")
const isHash = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
const isCommit = (value) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value)
const positiveId = (value) => Number.isSafeInteger(value) && value > 0

function requireThat(condition, reason) {
  if (!condition) throw new Error(reason)
}

function inputId(value) {
  const id = Number(value)
  requireThat(
    typeof value === "string" && /^[1-9][0-9]*$/.test(value) && positiveId(id),
    "Invalid workflow numeric input",
  )
  return id
}

function jobContext(env) {
  const { GITHUB_JOB: jobKey, RUNNER_OS: os, PRODUCTION_SCENARIO: scenario } = env
  const windowsNormal =
    jobKey === "windows-production-install" &&
    os === "Windows" &&
    ["clean", "upgrade"].includes(scenario)
  const linuxNormal = jobKey === "linux-production-install" && os === "Linux"
  const updater = jobKey === "production-broker" && ["Windows", "Linux"].includes(os)
  requireThat(windowsNormal || linuxNormal || updater, "Unknown production job or matrix role")
  const workflowPath = `.github/workflows/production-${updater ? "updater" : "install"}-smoke.yml`
  const role = windowsNormal
    ? `production-normal-nsis-${scenario === "clean" ? "clean-startup" : "upgrade-state"}`
    : linuxNormal
      ? "production-normal-appimage-replacement-state"
      : `production-trust-new-broker-${os === "Windows" ? "win32" : "linux"}`
  requireThat(
    env.GITHUB_ACTIONS === "true" &&
      env.GITHUB_REPOSITORY === repository &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      env.RUNNER_ENVIRONMENT === "github-hosted" &&
      typeof env.GITHUB_WORKFLOW_REF === "string" &&
      env.GITHUB_WORKFLOW_REF.startsWith(`${repository}/${workflowPath}@refs/`) &&
      isCommit(env.PRODUCTION_TARGET_SHA) &&
      isCommit(env.PRODUCTION_HARNESS_SHA) &&
      env.GITHUB_WORKFLOW_SHA === env.PRODUCTION_HARNESS_SHA &&
      env.GITHUB_SHA === env.PRODUCTION_HARNESS_SHA &&
      env.PRODUCTION_TARGET_SHA !== env.PRODUCTION_HARNESS_SHA,
    "Wrong production workflow, dispatch or independent harness source",
  )
  return {
    workflowPath,
    jobKey,
    role,
    windowsNormal,
    linuxNormal,
    os,
    scenario,
    harnessSha: env.PRODUCTION_HARNESS_SHA,
    targetSha: env.PRODUCTION_TARGET_SHA,
    targetReleaseId: inputId(env.PRODUCTION_TARGET_RELEASE_ID),
    targetRunId: inputId(env.PRODUCTION_TARGET_RUN_ID),
    runId: inputId(env.GITHUB_RUN_ID),
    runAttempt: inputId(env.GITHUB_RUN_ATTEMPT),
    nativeFile: windowsNormal ? "production-windows-result.json" : "production-native-result.json",
  }
}

function releasePin(entry, snapshot, manifest, prerelease) {
  const { release, tag } = snapshot
  const { assets, version } = entry
  requireThat(
    typeof version === "string" &&
      /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.test(version) &&
      entry.tag === `v${version}` &&
      release.tag_name === entry.tag &&
      tag.tag === entry.tag &&
      positiveId(entry.releaseId) &&
      release.id === entry.releaseId &&
      release.immutable === true &&
      release.draft === false &&
      release.prerelease === prerelease &&
      isCommit(entry.commit) &&
      tag.object?.type === "commit" &&
      tag.object.sha === entry.commit &&
      isCommit(entry.tagObjectSha) &&
      tag.sha === entry.tagObjectSha &&
      tag.verification?.verified === true &&
      tag.verification.reason === "valid",
    "Verified release identity differs from frozen snapshot",
  )
  const inventory = release.assets.map(({ id, name, size, digest }) => ({
    id,
    name,
    bytes: size,
    sha256: typeof digest === "string" && digest.startsWith("sha256:") ? digest.slice(7) : null,
  }))
  const ids = new Set(),
    names = new Set()
  let previous = ""
  for (const asset of inventory) {
    requireThat(
      positiveId(asset.id) &&
        !ids.has(asset.id) &&
        positiveId(asset.bytes) &&
        typeof asset.name === "string" &&
        /^[A-Za-z0-9][A-Za-z0-9_.+-]{0,255}$/.test(asset.name) &&
        !asset.name.includes("..") &&
        asset.name > previous &&
        !names.has(asset.name.toLowerCase()) &&
        isHash(asset.sha256),
      "Invalid frozen asset inventory",
    )
    previous = asset.name
    ids.add(asset.id)
    names.add(asset.name.toLowerCase())
  }
  requireThat(
    isDeepStrictEqual(inventory, assets),
    "Acquired release assets differ from frozen snapshot",
  )
  const digestOf = (name) => {
    const asset = inventory.find((asset) => asset.name === name)
    requireThat(asset, "Missing published native asset or release metadata")
    return asset.sha256
  }
  const nsis = digestOf(`OMP.Desktop_${version}_x64-setup.exe`)
  const appImage = digestOf(`OMP.Desktop_${version}_amd64.AppImage`)
  digestOf("latest.json")
  requireThat(
    manifest?.sha256 === digestOf("release-assets-manifest.json"),
    "Verified manifest hash differs from frozen asset",
  )
  requireThat(
    entry.windowsInstaller?.sha256 === nsis && entry.linuxAppImage?.sha256 === appImage,
    "Acquired native installer differs from frozen asset",
  )
  return {
    pin: {
      tag: entry.tag,
      sourceSha: entry.commit,
      tagObjectSha: tag.sha,
      releaseId: release.id,
      assets: inventory,
    },
    nsis,
    appImage,
  }
}

function checkNative(native, receiptHash, ctx, receipt, base, candidate) {
  requireThat(
    native.status === "PASS" &&
      native.stage === "complete" &&
      native.gate === ctx.role &&
      native.receiptSha256 === receiptHash,
    "Native scenario did not pass on this acquisition receipt",
  )
  const identity = ctx.windowsNormal ? native.releaseIdentity : native.identities
  requireThat(
    identity?.base?.commit === base.pin.sourceSha &&
      identity.base.releaseId === base.pin.releaseId &&
      identity.target?.commit === candidate.pin.sourceSha &&
      identity.target.releaseId === candidate.pin.releaseId &&
      identity.target.runId === ctx.targetRunId &&
      (ctx.windowsNormal ? native.harnessIdentity?.commit : identity.harness) === ctx.harnessSha,
    "Native result has a different release or harness identity",
  )
  if (ctx.windowsNormal) {
    const roles =
      ctx.scenario === "upgrade"
        ? [
            ["base", base.nsis],
            ["target", candidate.nsis],
          ]
        : [["target", candidate.nsis]]
    requireThat(
      isDeepStrictEqual(
        native.installers.map(({ label, sha256 }) => [label, sha256]),
        roles,
      ),
      "Normal NSIS proof used different published bytes",
    )
    return
  }
  if (ctx.linuxNormal) {
    requireThat(
      native.normalReplacement?.beforeSha256 === base.appImage &&
        native.normalReplacement.afterSha256 === candidate.appImage,
      "Normal AppImage replacement used different published bytes",
    )
    return
  }
  // An install-request event alone is not an updater pass. The trusted native helper
  // has already checked persisted state and actually observed the first SDK relaunch.
  const [first, restart] = ["FIRST-SDK-RELAUNCH", "target-restarted"].map((label) => {
    const matching = native.launches.filter((launch) => launch.label === label)
    requireThat(matching.length === 1, "Missing or duplicate native updater launch proof")
    return matching[0]
  })
  let expectedHash = candidate.appImage
  if (ctx.os === "Windows") {
    expectedHash = native.referenceTarget?.sha256
    requireThat(
      native.referenceTarget?.installerSha256 === candidate.nsis &&
        native.sdkInstaller?.sha256 === candidate.nsis,
      "Windows SDK or reference installer differs from published bytes",
    )
  }
  requireThat(
    isHash(expectedHash) &&
      first.controllerLaunch === false &&
      positiveId(first.pid) &&
      positiveId(restart.pid) &&
      first.pid !== restart.pid &&
      [first, restart].every(
        (launch) =>
          launch.observedVersion === receipt.target.version && launch.imageSha256 === expectedHash,
      ),
    "Wrong native updater relaunch, version or installed bytes",
  )
}

export function productionReceipt(env, files) {
  const ctx = jobContext(env)
  const read = (name) => {
    const bytes = files[name]
    requireThat(
      Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= jsonLimit,
      "Missing or oversized production proof",
    )
    return [JSON.parse(bytes.toString("utf8")), bytes]
  }
  const [frozen] = read(baseFiles[0])
  const [final] = read(baseFiles[1])
  const [receipt, receiptBytes] = read(baseFiles[2])
  const [acquisition] = read(baseFiles[3])
  const [finalRecheck] = read(baseFiles[4])
  requireThat(
    [frozen, final, receipt, acquisition, finalRecheck].every(
      (proof) => proof.repository === repository,
    ) && isDeepStrictEqual(frozen, final),
    "Production snapshot changed after acquisition",
  )
  requireThat(
    acquisition.result === "PASS" &&
      finalRecheck.result === "PASS" &&
      isDeepStrictEqual(acquisition.target, finalRecheck.target) &&
      acquisition.target.commit === ctx.targetSha &&
      acquisition.target.releaseId === ctx.targetReleaseId &&
      acquisition.target.releaseRunId === ctx.targetRunId &&
      receipt.target.tag === acquisition.target.tag &&
      receipt.target.version === acquisition.target.version &&
      receipt.target.commit === ctx.targetSha &&
      receipt.target.releaseId === ctx.targetReleaseId &&
      receipt.target.releaseRunId === ctx.targetRunId,
    "Acquisition and final acceptance do not agree with the exact dispatch target",
  )
  const { run } = frozen
  requireThat(
    run.id === ctx.targetRunId &&
      positiveId(run.run_attempt) &&
      run.id !== ctx.runId &&
      run.path === ".github/workflows/release-artifacts.yml" &&
      run.event === "push" &&
      run.head_sha === ctx.targetSha &&
      run.head_branch === receipt.target.tag &&
      run.repository?.full_name === repository &&
      run.head_repository?.full_name === repository &&
      run.status === "completed" &&
      run.conclusion === "success",
    "Missing exact successful tagged build ID and attempt",
  )
  const base = releasePin(receipt.base, frozen.base, acquisition.summaries.base.manifest, false)
  const candidate = releasePin(
    receipt.target,
    frozen.target,
    acquisition.summaries.target.manifest,
    true,
  )
  requireThat(
    frozen.latest?.id === base.pin.releaseId &&
      frozen.latest.tag === base.pin.tag &&
      frozen.latest.immutable === true &&
      base.pin.releaseId !== candidate.pin.releaseId &&
      base.pin.sourceSha !== candidate.pin.sourceSha,
    "Acquired baseline is not the frozen production Latest",
  )
  const [native] = read(ctx.nativeFile)
  checkNative(native, hash(receiptBytes), ctx, receipt, base, candidate)
  return {
    schemaVersion: 1,
    repository,
    workflowPath: ctx.workflowPath,
    runId: ctx.runId,
    runAttempt: ctx.runAttempt,
    jobKey: ctx.jobKey,
    harnessSha: ctx.harnessSha,
    role: ctx.role,
    baseline: base.pin,
    candidate: { ...candidate.pin, buildRunId: run.id, buildRunAttempt: run.run_attempt },
    acquisition: "PASS",
    native: "PASS",
    finalRecheck: "PASS",
  }
}

async function readBounded(directory, name) {
  const path = join(directory, name)
  const info = await lstat(path)
  requireThat(
    info.isFile() && info.size > 0 && info.size <= jsonLimit,
    "Non-regular or oversized proof file",
  )
  const file = await open(path, "r")
  try {
    const opened = await file.stat()
    requireThat(
      opened.isFile() &&
        opened.ino === info.ino &&
        opened.dev === info.dev &&
        opened.size === info.size,
      "Proof file changed before opening",
    )
    const bytes = Buffer.alloc(info.size + 1)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    requireThat(offset === info.size, "Proof file changed while reading")
    return bytes.subarray(0, offset)
  } finally {
    await file.close()
  }
}

export async function writeProductionReceipt(env) {
  const ctx = jobContext(env)
  const directory = resolve(env.PRODUCTION_EVIDENCE_DIR)
  const runnerTemp = await realpath(env.RUNNER_TEMP)
  const attempt = `${ctx.runId}-${ctx.runAttempt}`
  const root = ctx.windowsNormal
    ? `production-install-${attempt}-${ctx.scenario}`
    : ctx.linuxNormal
      ? `production-appimage-${attempt}`
      : `production-updater-${attempt}`
  const expected = join(root, "evidence")
  requireThat(
    relative(runnerTemp, directory) === expected &&
      relative(runnerTemp, await realpath(directory)) === expected,
    "Proof directory must be the owned run-attempt directory under RUNNER_TEMP",
  )
  const names = [...baseFiles, ctx.nativeFile]
  const files = Object.fromEntries(
    await Promise.all(names.map(async (name) => [name, await readBounded(directory, name)])),
  )
  const data = `${JSON.stringify(productionReceipt(env, files))}\n`
  requireThat(Buffer.byteLength(data) <= receiptLimit, "Promotion receipt exceeds byte budget")
  const output = join(dirname(directory), "promotion-receipt.json")
  // The runner owns this run/attempt-specific parent, outside diagnostic evidence globs.
  await writeFile(output, data, { flag: "wx" })
  return output
}

// Only the exact post-upload step in a trusted, successful job may supply this
// marker to the consumer. Public artifact metadata alone does not bind a job.
export function uploadRecord(id, digest) {
  inputId(id)
  requireThat(isHash(digest), "Invalid upload-action artifact digest")
  return `OMP_PRODUCTION_RECEIPT_V1 artifact-id=${id} sha256=${digest}`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length === 3 && process.argv[2] === "--record-upload") {
      console.log(
        uploadRecord(process.env.PROMOTION_ARTIFACT_ID, process.env.PROMOTION_ARTIFACT_DIGEST),
      )
    } else {
      requireThat(process.argv.length === 2, "Unexpected production receipt argument")
      await writeProductionReceipt(process.env)
      console.log("Created bounded production promotion receipt")
    }
  } catch {
    // Parsing/FS errors can contain private runner paths or diagnostic JSON.
    console.error("Production receipt generation failed; inspect bounded native diagnostic proofs")
    process.exitCode = 1
  }
}
