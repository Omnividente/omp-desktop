import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { collectFuturePromotionAcceptance } from "./future-promotion-acceptance.mjs"
import { readPublicationOptIn } from "./future-production-source.mjs"
import {
  loadSignedHarness,
  publicationOwner,
  readApprovedPublicationHarnessRef,
  readProtectedPublicationApproval,
} from "./future-publication-preflight.mjs"
import {
  createProductionEvidenceTransport,
  productionDeliveryHosts,
} from "./production-evidence-transport.mjs"
import { harnessRefName } from "./production-harness-ref.mjs"
import { readBoundedRunnerFile } from "./read-bounded-runner-file.mjs"

const project = "Omnividente/omp-desktop"
const repoPath = `/repos/${project}`
const actions = `${repoPath}/actions`
const workflow = ".github/workflows/promote-release.yml"
const publicationWorkflow = "release-artifacts.yml"
const smokeWorkflows = {
  install: "production-install-smoke.yml",
  updater: "production-updater-smoke.yml",
}
const isId = (v) => Number.isSafeInteger(v) && v > 0
const isSha = (v) => typeof v === "string" && v.length === 40 && !/[^a-f0-9]/.test(v)
function need(ok, what) {
  if (!ok) throw new Error("Future Stable admission: " + what)
}
function asId(raw) {
  const id = Number(raw)
  need(typeof raw === "string" && isId(id) && String(id) === raw, "invalid exact numeric locator")
  return id
}

export function productionStableApprovalComment({
  candidate: c,
  baseline: b,
  harnessRef,
  harnessSha,
  publication,
  runs,
}) {
  harnessRefName(harnessRef)
  return `OMP_FUTURE_STABLE_V1 C=${c.tag}@${c.sourceSha}:${c.tagObjectSha}:${c.releaseId} H=${harnessRef}@${harnessSha} B=${b.tag}@${b.sourceSha}:${b.tagObjectSha}:${b.releaseId} P=${publication.runId} I=${runs.install.runId}/${runs.install.runAttempt} U=${runs.updater.runId}/${runs.updater.runAttempt}`
}

function stableComment(comment, pins) {
  // Extract only the fixed locator positions, then regenerate the entire line
  // from independent source identities. A matching comment cannot attest a run.
  const pieces =
    /^OMP_FUTURE_STABLE_V1 C=\S+ H=(refs\/(?:heads|tags)\/[A-Za-z0-9._/-]+)@[a-f0-9]{40} B=\S+ P=([1-9][0-9]*) I=([1-9][0-9]*)\/([1-9][0-9]*) U=([1-9][0-9]*)\/([1-9][0-9]*)(?![\s\S])/.exec(
      comment,
    )
  if (!pieces) return null
  const [, harnessRef, p, i, ia, u, ua] = pieces
  const selection = {
    harnessRef,
    publication: { runId: asId(p), runAttempt: 1 },
    runs: {
      install: { runId: asId(i), runAttempt: asId(ia) },
      updater: { runId: asId(u), runAttempt: asId(ua) },
    },
  }
  return comment === productionStableApprovalComment({ ...pins, ...selection }) ? selection : null
}

function consistentRepo(row, repositoryId) {
  return row?.id === repositoryId && row.full_name === project
}

function releaseAssets(release) {
  // Counters can legitimately change after manifest readback. Asset IDs, sizes,
  // URLs, digests and states must not. Compare only provider identity fields.
  need(Array.isArray(release?.assets), "missing embedded release asset inventory")
  return release.assets
    .map(({ id, name, size, digest, state, url, content_type }) => ({
      id,
      name,
      size,
      digest,
      state,
      url,
      content_type,
    }))
    .sort((a, b) => a.id - b.id)
}

function releaseView(release) {
  const { id, tag_name, draft, prerelease, immutable, url, published_at } = release
  return {
    id,
    tag_name,
    draft,
    prerelease,
    immutable,
    url,
    published_at,
    assets: releaseAssets(release),
  }
}

async function observeSource(transport, pins) {
  const get = transport.readReleaseEvidenceJson
  const { baseline: b, candidate: c, harnessRef, harnessSha } = pins
  const [repository, latest, comparison, h] = await Promise.all([
    transport.requestJson(repoPath),
    get(`${repoPath}/releases/latest`),
    get(`${repoPath}/compare/${c.sourceSha}...main`),
    get(`${repoPath}/commits/${harnessSha}`),
  ])
  async function releaseSource(pin) {
    const [byId, byTag, ref] = await Promise.all([
      get(`${repoPath}/releases/${pin.releaseId}`),
      get(`${repoPath}/releases/tags/${pin.tag}`),
      get(`${repoPath}/git/ref/tags/${pin.tag}`),
    ])
    const release = releaseView(byId)
    need(isDeepStrictEqual(release, releaseView(byTag)), "release by ID and by tag differs")
    need(
      ref?.object?.type === "tag" && ref.object.sha === pin.tagObjectSha,
      "exact signed release tag object changed",
    )
    const tag = await get(`${repoPath}/git/tags/${pin.tagObjectSha}`)
    return { release, ref, tag }
  }
  const [baseline, candidate] = await Promise.all([releaseSource(b), releaseSource(c)])
  need(
    isDeepStrictEqual(releaseView(latest), baseline.release),
    "Latest is not the exact frozen baseline inventory",
  )
  const name = harnessRefName(harnessRef)
  const head = harnessRef.startsWith("refs/heads/")
  const hRef = await get(`${repoPath}/git/ref/${harnessRef.slice(5)}`)
  need(hRef?.ref === harnessRef, "owner-approved harness full ref is not available")
  const alternate = await get(`${repoPath}/git/ref/${head ? "tags" : "heads"}/${name}`, {
    missingOK: true,
  })
  need(alternate === null, "same harness name exists in the other ref namespace")
  if (head) {
    need(
      hRef.object?.type === "commit" && hRef.object.sha === harnessSha,
      "approved harness branch moved",
    )
  } else {
    need(hRef.object?.type === "tag" && isSha(hRef.object.sha), "missing annotated harness tag")
    const object = await get(`${repoPath}/git/tags/${hRef.object.sha}`)
    need(
      object?.sha === hRef.object.sha &&
        object.tag === name &&
        object.object?.type === "commit" &&
        object.object.sha === harnessSha &&
        object.verification?.verified === true &&
        object.verification.reason === "valid",
      "approved signed harness tag moved",
    )
  }
  return {
    repository: { id: repository.id, full_name: repository.full_name },
    latest: releaseView(latest),
    baseline,
    candidate,
    candidateMain: {
      status: comparison.status,
      merge_base_commit: { sha: comparison.merge_base_commit?.sha },
    },
    harness: {
      ref: harnessRef,
      objectSha: hRef.object.sha,
      sourceSha: hRef.object.type === "commit" ? hRef.object.sha : harnessSha,
      commit: { sha: h.sha, commit: { verification: h.commit?.verification } },
    },
  }
}

// Invoked within the already protected promotion step immediately before its
// sole PATCH. This module has no write route. Source/policy and native evidence
// checks fail closed; no pin is the only legacy route.
export async function requireFutureStablePromotion(
  directory,
  env,
  { fetchImpl, loadHarness = loadSignedHarness } = {},
) {
  const { RELEASE_TAG: tag, RELEASE_SHA: sourceSha } = env
  const opt = readPublicationOptIn(directory, tag, sourceSha)
  if (opt === null) return false
  const repositoryId = asId(env.GITHUB_REPOSITORY_ID)
  const runId = asId(env.GITHUB_RUN_ID)
  const fullRef = `refs/tags/${tag}`
  need(
    env.GITHUB_ACTIONS === "true" &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      env.GITHUB_JOB === "promote" &&
      env.RUNNER_ENVIRONMENT === "github-hosted" &&
      env.GITHUB_REPOSITORY === project &&
      env.GITHUB_REF === fullRef &&
      env.GITHUB_WORKFLOW_REF === `${project}/${workflow}@${fullRef}` &&
      env.GITHUB_SHA === sourceSha &&
      env.GITHUB_WORKFLOW_SHA === sourceSha &&
      env.GITHUB_RUN_ATTEMPT === "1",
    "wrong hosted protected Stable workflow, ref or run attempt",
  )
  const previous = JSON.parse(
    (
      await readBoundedRunnerFile(join(env.RUNNER_TEMP, "release-tag-object.json"), 256 * 1024)
    ).toString("utf8"),
  )
  need(
    isSha(previous?.sha) &&
      previous.sha === env.LIVE_C_TAG_OBJECT &&
      previous.tag === tag &&
      previous.object?.type === "commit" &&
      previous.object.sha === sourceSha &&
      previous.verification?.verified === true &&
      previous.verification.reason === "valid",
    "signed candidate tag object changed since the earlier required workflow check",
  )
  const candidate = {
    tag,
    sourceSha,
    tagObjectSha: previous.sha,
    releaseId: asId(env.EXPECTED_RELEASE_ID),
  }
  const pins = { repositoryId, baseline: opt.base, candidate, harnessSha: opt.harnessSha }
  const transport = createProductionEvidenceTransport({
    token: env.GH_TOKEN,
    redirectHostsByKind: productionDeliveryHosts,
    fetchImpl,
  })
  const metadata = transport.readReleaseEvidenceJson

  async function workflowID(file) {
    const row = await metadata(`${actions}/workflows/${file}`)
    need(
      row?.path === `.github/workflows/${file}` && isId(row.id),
      "missing pinned workflow metadata",
    )
    return row.id
  }
  const promotionWorkflowId = await workflowID("promote-release.yml")
  async function ownerSelection() {
    const runPath = `${actions}/runs/${runId}`
    const [run, repo] = await Promise.all([
      transport.requestJson(runPath),
      transport.requestJson(repoPath),
    ])
    need(
      run?.id === runId &&
        run.run_attempt === 1 &&
        run.workflow_id === promotionWorkflowId &&
        run.event === "workflow_dispatch" &&
        run.head_branch === tag &&
        run.head_sha === sourceSha &&
        [workflow, `${workflow}@${tag}`, `${workflow}@${fullRef}`].includes(run.path) &&
        consistentRepo(run.repository, repositoryId) &&
        consistentRepo(run.head_repository, repositoryId),
      "provider run is not the exact tagged Stable dispatch",
    )
    return readProtectedPublicationApproval(
      await transport.requestJson(`${runPath}/approvals`),
      publicationOwner(repo, repositoryId),
      (comment) => stableComment(comment, pins),
    )
  }
  const selection = await ownerSelection()
  need(
    ![
      selection.publication.runId,
      selection.runs.install.runId,
      selection.runs.updater.runId,
    ].includes(runId),
    "Stable run cannot substitute for publication or native smoke evidence",
  )
  const selectionWithWorkflows = structuredClone(selection)
  const [pubId, installId, updaterId] = await Promise.all([
    workflowID(publicationWorkflow),
    workflowID(smokeWorkflows.install),
    workflowID(smokeWorkflows.updater),
  ])
  selectionWithWorkflows.publication.workflowId = pubId
  selectionWithWorkflows.runs.install.workflowId = installId
  selectionWithWorkflows.runs.updater.workflowId = updaterId
  const expected = { ...pins, ...selectionWithWorkflows }
  const observed = await observeSource(transport, expected)
  need(
    observed.harness.commit.sha === pins.harnessSha &&
      observed.harness.commit.commit.verification?.verified === true &&
      observed.harness.commit.commit.verification.reason === "valid",
    "unverified harness object cannot be loaded",
  )
  await loadHarness(directory, pins.harnessSha)
  const proof = await collectFuturePromotionAcceptance(directory, expected, {
    async readReleaseSource() {
      return observed
    },
    smokeTransport: transport,
  })
  need(proof?.receipts.length === 5, "five verified native receipts are required")

  // Read back current source and approval after the log/ZIP downloads. GitHub
  // provides no atomic lock against other release writers; caller immediately
  // performs its single protected PATCH after this success.
  need(
    isDeepStrictEqual(await observeSource(transport, expected), observed),
    "release or harness changed while verifying evidence",
  )
  need(
    isDeepStrictEqual(await ownerSelection(), selection),
    "protected Stable approval changed during verification",
  )
  const finalOriginal = await readApprovedPublicationHarnessRef(
    {
      repositoryId,
      workflowId: pubId,
      runId: expected.publication.runId,
      runAttempt: expected.publication.runAttempt,
      tag: candidate.tag,
      sourceSha,
      baseline: expected.baseline,
      harnessSha: expected.harnessSha,
    },
    transport.requestJson,
  )
  need(
    finalOriginal === expected.harnessRef,
    "original protected publication approval changed during verification",
  )
  for (const [kind, { runId: nativeId, runAttempt, workflowId }] of Object.entries(expected.runs)) {
    const row = await transport.requestJson(`${actions}/runs/${nativeId}`)
    const smokePath = `.github/workflows/${smokeWorkflows[kind]}`
    const name = harnessRefName(expected.harnessRef)
    need(
      row?.id === nativeId &&
        row.run_attempt === runAttempt &&
        row.workflow_id === workflowId &&
        row.event === "workflow_dispatch" &&
        row.head_sha === expected.harnessSha &&
        row.head_branch === name &&
        [smokePath, `${smokePath}@${name}`, `${smokePath}@${expected.harnessRef}`].includes(
          row.path,
        ) &&
        row.status === "completed" &&
        row.conclusion === "success" &&
        consistentRepo(row.repository, repositoryId) &&
        consistentRepo(row.head_repository, repositoryId),
      "native smoke attempt changed before Stable promotion",
    )
  }
  return true
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    need(process.argv.length === 2, "unexpected Stable gate argument")
    const verified = await requireFutureStablePromotion(process.cwd(), process.env)
    console.log(verified ? "future-verified" : "legacy")
  } catch (error) {
    console.error(
      typeof error?.message === "string" &&
        /^(?:Future Stable admission|Future publication preflight|Future promotion evidence): /.test(
          error.message,
        )
        ? error.message
        : "Future Stable admission: exact authenticated source or native receipt evidence unavailable",
    )
    process.exitCode = 1
  }
}
