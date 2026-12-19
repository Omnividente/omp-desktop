import { collectFutureProductionEvidence } from "./collect-production-evidence.mjs"
import { readApprovedPublicationHarnessRef } from "./future-publication-preflight.mjs"
import { requireFutureSourceBinding } from "./future-production-source.mjs"
import { assertProductionReleaseInventories } from "./production-evidence-bindings.mjs"
import { harnessRefName } from "./production-harness-ref.mjs"
import {
  assertManifestReadback,
  parseOriginalPublicationMarker,
  uploadedManifestAsset,
} from "./release-publication-provenance.mjs"
import { requireCandidatePrerelease, requireStableRelease } from "./verify-release-assets.mjs"

const project = "Omnividente/omp-desktop"
const releaseApi = `https://api.github.com/repos/${project}/releases`
const actions = `/repos/${project}/actions`
const buildPath = ".github/workflows/release-artifacts.yml"
const buildJob = "Publish public candidate prerelease"
const uploadStep = "Verify release assets and upload manifest"
const publishStep = "Publish release after all platform uploads"
const isId = (v) => Number.isSafeInteger(v) && v > 0
const isSha = (v) => typeof v === "string" && v.length === 40 && !/[^0-9a-f]/.test(v)
const isTag = (v) =>
  typeof v === "string" &&
  v.length <= 64 &&
  /^v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?![\s\S])/.test(v)
const success = (row) => row?.status === "completed" && row.conclusion === "success"
const signed = (row) => row?.verified === true && row.reason === "valid"

function need(ok, what) {
  if (!ok) throw new Error("Future promotion evidence: " + what)
}

function validateOriginalPins(pins) {
  const { baseline, candidate, harnessSha, repositoryId, publication } = pins
  need(
    isId(repositoryId) &&
      [baseline, candidate].every(
        (pin) =>
          isTag(pin?.tag) && isId(pin.releaseId) && isSha(pin.sourceSha) && isSha(pin.tagObjectSha),
      ) &&
      baseline.tag !== candidate.tag &&
      baseline.releaseId !== candidate.releaseId &&
      isSha(harnessSha) &&
      new Set([
        baseline.sourceSha,
        baseline.tagObjectSha,
        candidate.sourceSha,
        candidate.tagObjectSha,
        harnessSha,
      ]).size === 5 &&
      publication?.runAttempt === 1 &&
      isId(publication.runId) &&
      isId(publication.workflowId),
    "missing or conflicting exact B/C/H, repository or workflow pins",
  )
}

function validatePins(pins) {
  validateOriginalPins(pins)
  const { harnessRef, publication, runs } = pins
  harnessRefName(harnessRef)
  need(
    [publication, runs?.install, runs?.updater].every(
      (run) => isId(run?.workflowId) && isId(run.runId) && isId(run.runAttempt),
    ) &&
      new Set([publication.runId, runs.install.runId, runs.updater.runId]).size === 3 &&
      new Set([publication.workflowId, runs.install.workflowId, runs.updater.workflowId]).size ===
        3,
    "missing or conflicting exact B/C/H, repository or workflow pins",
  )
}

function checkRelease(row, pin, prerelease) {
  const { release, ref, tag } = row ?? {}
  const checkState = prerelease ? requireCandidatePrerelease : requireStableRelease
  checkState({ releaseMetadata: release, tag: pin.tag })
  need(
    release.id === pin.releaseId &&
      release.url === `${releaseApi}/${pin.releaseId}` &&
      release.immutable === true &&
      typeof release.published_at === "string" &&
      Number.isFinite(Date.parse(release.published_at)) &&
      ref?.ref === `refs/tags/${pin.tag}` &&
      ref.object?.type === "tag" &&
      ref.object.sha === pin.tagObjectSha &&
      tag?.sha === pin.tagObjectSha &&
      tag.tag === pin.tag &&
      signed(tag.verification) &&
      tag.object?.type === "commit" &&
      tag.object.sha === pin.sourceSha &&
      Array.isArray(release.assets),
    "immutable release or signed tag does not match the pinned source",
  )
  // Only release metadata, never the manifest or native receipts, supplies the
  // complete ID/name/byte/hash inventory passed to the five-role validator.
  const assets = release.assets
    .map((asset) => {
      need(
        isId(asset?.id) &&
          asset.url === `${releaseApi}/assets/${asset.id}` &&
          typeof asset.name === "string" &&
          /^[A-Za-z0-9][A-Za-z0-9_.+-]{0,255}(?![\s\S])/.test(asset.name) &&
          !asset.name.includes("..") &&
          asset.state === "uploaded" &&
          isId(asset.size) &&
          typeof asset.digest === "string" &&
          asset.digest.length === 71 &&
          /^sha256:[a-f0-9]{64}$/.test(asset.digest),
        "invalid immutable release asset identity",
      )
      return { id: asset.id, name: asset.name, bytes: asset.size, sha256: asset.digest.slice(7) }
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return { ...pin, assets }
}

function sameRepo(row, id) {
  return row?.id === id && row.full_name === project
}

async function originalPublication(pins, { requestJson, readStepLog }) {
  const { candidate: c, publication: p, repositoryId } = pins
  const attempt = `${actions}/runs/${p.runId}/attempts/${p.runAttempt}`
  const run = await requestJson(attempt)
  const tagRef = `refs/tags/${c.tag}`
  const workflowRef = `${project}/${buildPath}@${tagRef}`
  need(
    success(run) &&
      run.id === p.runId &&
      run.run_attempt === p.runAttempt &&
      run.workflow_id === p.workflowId &&
      run.event === "push" &&
      run.head_sha === c.sourceSha &&
      run.head_branch === c.tag &&
      [buildPath, `${buildPath}@${c.tag}`, `${buildPath}@${tagRef}`].includes(run.path) &&
      sameRepo(run.repository, repositoryId) &&
      sameRepo(run.head_repository, repositoryId),
    "missing original successful publication workflow attempt",
  )
  const page = await requestJson(`${attempt}/jobs?per_page=100&page=1`)
  need(
    isId(page?.total_count) &&
      page.total_count <= 100 &&
      Array.isArray(page.jobs) &&
      page.jobs.length === page.total_count,
    "missing or incomplete original publication attempt jobs",
  )
  const jobs = page.jobs
  const matching = Array.isArray(jobs) ? jobs.filter((job) => job?.name === buildJob) : []
  const [job] = matching
  need(
    matching.length === 1 &&
      success(job) &&
      isId(job.id) &&
      job.run_id === p.runId &&
      (!Object.hasOwn(job, "run_attempt") || job.run_attempt === p.runAttempt) &&
      job.head_sha === c.sourceSha &&
      (!Object.hasOwn(job, "head_branch") ||
        job.head_branch === null ||
        job.head_branch === c.tag) &&
      Array.isArray(job.steps),
    "missing original successful publication job",
  )
  function step(name) {
    const matches = job.steps.filter((row) => row?.name === name)
    const [row] = matches
    need(
      matches.length === 1 &&
        success(row) &&
        isId(row.number) &&
        job.steps.filter((other) => other?.number === row.number).length === 1,
      "missing or ambiguous original upload/publish step",
    )
    return row.number
  }
  const upload = step(uploadStep)
  need(upload < step(publishStep), "original upload did not precede the actual publish step")
  // REST doesn't expose a commit-bound full workflow ref or original upload
  // digest. Bind the runner observation to the exact authenticated step log,
  // only after its original attempt, job, upload AND publish step succeeded.
  const origin = parseOriginalPublicationMarker(
    await readStepLog(`${actions}/jobs/${job.id}/steps/${upload}/logs`, { maxBytes: 64 * 1024 }),
  )
  need(
    origin.repositoryId === repositoryId &&
      origin.releaseId === c.releaseId &&
      origin.runId === p.runId &&
      origin.runAttempt === p.runAttempt &&
      origin.tagObjectSha === c.tagObjectSha &&
      origin.gitRef === tagRef &&
      origin.gitSha === c.sourceSha &&
      origin.workflowRef === workflowRef &&
      origin.workflowSha === c.sourceSha,
    "original tagged workflow context or manifest readback does not match",
  )
  return {
    assetId: origin.assetId,
    digest: origin.readbackDigest,
    gitRef: origin.gitRef,
    gitSha: origin.gitSha,
    workflowRef: origin.workflowRef,
    workflowSha: origin.workflowSha,
    tagObjectSha: origin.tagObjectSha,
  }
}

// Can be used by native readers before any receipts exist. This authenticates
// the exact original workflow record and signed C tag-object observation, then
// resolves full H ref only from the original run's protected owner approval.
// The caller separately authenticates release/source/policy and asset trust.
export async function readOriginalPublicationBinding(expected, transport) {
  const pins = structuredClone(expected)
  validateOriginalPins(pins)
  if (Object.hasOwn(pins, "harnessRef")) harnessRefName(pins.harnessRef)
  const manifest = await originalPublication(pins, transport)
  const { baseline, candidate, harnessSha, repositoryId, publication } = pins
  const harnessRef = await readApprovedPublicationHarnessRef(
    {
      repositoryId,
      runId: publication.runId,
      runAttempt: publication.runAttempt,
      workflowId: publication.workflowId,
      tag: candidate.tag,
      sourceSha: candidate.sourceSha,
      baseline,
      harnessSha,
    },
    transport.requestJson,
  )
  need(
    !Object.hasOwn(pins, "harnessRef") || pins.harnessRef === harnessRef,
    "requested harness ref differs from the original protected approval",
  )
  const identity = ({ tag, sourceSha, tagObjectSha, releaseId }) => ({
    tag,
    sourceSha,
    tagObjectSha,
    releaseId,
  })
  return {
    repositoryId,
    workflowPath: buildPath,
    runId: publication.runId,
    runAttempt: publication.runAttempt,
    harnessRef,
    harnessSha,
    baseline: identity(baseline),
    candidate: { ...identity(candidate), buildRunId: publication.runId },
    manifest,
  }
}

// Read-only component, not a promotion authorization or an unattended driver.
// A trusted caller supplies independently reviewed pins and a local repository
// object store. Do not select pins from operator payloads, release manifests or
// receipts. The readers below are privileged trust boundaries, not JSON inputs:
// - readReleaseSource: exact repo-bound release-by-ID, /latest, tag ref/object,
//   main comparison and verified H commit + resolved full H ref. Caller also
//   independently verifies signer/review/ref-protection policy and the release
//   asset signature/trust gates. This component doesn't establish those policies.
// - smokeTransport: read-only provider requests including the exact original
//   attempt/jobs/step log and the bounded current asset by the original fixed ID.
//   No guesses, latest reconciliation or independently signed platform attestation.
// Missing evidence is a failure. The starting release/source snapshot is not
// an atomic lock: any eventual writer must make a separate fresh policy and
// identity check. This never promotes, dispatches or writes.
export async function collectFuturePromotionAcceptance(
  repositoryDirectory,
  expected,
  { readReleaseSource, smokeTransport },
) {
  const pins = structuredClone(expected)
  validatePins(pins)
  const lookup = structuredClone({
    repositoryId: pins.repositoryId,
    baseline: pins.baseline,
    candidate: pins.candidate,
    harnessRef: pins.harnessRef,
    harnessSha: pins.harnessSha,
  })
  const source = structuredClone(await readReleaseSource(lookup))
  const { latest, harness, candidateMain } = source ?? {}
  need(
    sameRepo(source?.repository, pins.repositoryId) &&
      latest?.id === pins.baseline.releaseId &&
      latest.url === `${releaseApi}/${pins.baseline.releaseId}` &&
      latest.tag_name === pins.baseline.tag &&
      latest.immutable === true &&
      latest.draft === false &&
      latest.prerelease === false &&
      harness?.ref === pins.harnessRef &&
      harness.sourceSha === pins.harnessSha &&
      harness.commit?.sha === pins.harnessSha &&
      signed(harness.commit.commit?.verification) &&
      ["ahead", "identical"].includes(candidateMain?.status) &&
      candidateMain.merge_base_commit?.sha === pins.candidate.sourceSha,
    "Latest, reviewed harness source, or candidate ancestry differs from the pins",
  )
  const baseline = checkRelease(source.baseline, pins.baseline, false)
  const candidate = checkRelease(source.candidate, pins.candidate, true)
  assertProductionReleaseInventories(baseline, candidate)
  requireFutureSourceBinding(repositoryDirectory, pins)
  const original = await readOriginalPublicationBinding(pins, smokeTransport)
  const origin = original.manifest
  const asset = uploadedManifestAsset(source.candidate.release, origin.assetId)
  need(asset.digest === origin.digest, "published manifest differs from the original upload")
  const bytes = await smokeTransport.readPublishedManifestAsset({
    repositoryId: pins.repositoryId,
    releaseId: candidate.releaseId,
    assetId: origin.assetId,
    maxBytes: asset.size,
    digest: origin.digest,
  })
  need(Buffer.isBuffer(bytes) && bytes.length === asset.size, "missing or unbounded manifest bytes")
  // Feed verified origin through the existing strict published-readback contract;
  // this object is NOT process.env, nor is the workflow ref fabricated from REST.
  const provenance = assertManifestReadback(
    bytes,
    origin.digest,
    {
      GITHUB_ACTIONS: "true",
      GITHUB_REPOSITORY: project,
      GITHUB_EVENT_NAME: "push",
      GITHUB_REF: origin.gitRef,
      GITHUB_WORKFLOW_REF: origin.workflowRef,
      GITHUB_SHA: origin.gitSha,
      GITHUB_WORKFLOW_SHA: origin.workflowSha,
      RELEASE_TAG: candidate.tag,
      RELEASE_SHA: candidate.sourceSha,
      EXPECTED_RELEASE_ID: String(candidate.releaseId),
      GITHUB_RUN_ID: String(pins.publication.runId),
      GITHUB_RUN_ATTEMPT: String(pins.publication.runAttempt),
      MANIFEST_ASSET_ID: String(origin.assetId),
    },
    source.candidate.release,
    { draft: false, tagEvidence: { ref: source.candidate.ref, object: source.candidate.tag } },
  )
  return collectFutureProductionEvidence(
    {
      repositoryId: pins.repositoryId,
      harnessRef: original.harnessRef,
      harnessSha: pins.harnessSha,
      baseline,
      candidate: {
        ...candidate,
        buildRunId: provenance.buildRunId,
        buildRunAttempt: provenance.buildRunAttempt,
      },
      runs: pins.runs,
    },
    smokeTransport,
  )
}
