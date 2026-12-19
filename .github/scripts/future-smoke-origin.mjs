import * as publicationSource from "./future-production-source.mjs"
import { isDeepStrictEqual } from "node:util"
import { harnessRefName } from "./production-harness-ref.mjs"
import * as publicationManifest from "./release-publication-provenance.mjs"
import {
  createProductionEvidenceTransport,
  productionDeliveryHosts,
} from "./production-evidence-transport.mjs"

const project = "Omnividente/omp-desktop"
const apiRoot = "https://api.github.com/repos/" + project
const publicationPath = ".github/workflows/release-artifacts.yml"
const manifestName = "release-assets-manifest.json"
const oid = (s) => typeof s === "string" && s.length === 40 && !/[^0-9a-f]/.test(s)
const positive = (n) => Number.isSafeInteger(n) && n > 0
function need(ok, what) {
  if (!ok) throw new Error("Future smoke publication: " + what)
}

// All provider I/O uses the existing bounded production evidence transport. The
// exact DNS hosts are role-bound by the shared reviewed delivery policy; they
// never receive the API token. An unavailable or differently
// redirected exact step-log endpoint is a hard stop, not approval by inference.
export function productionSmokeOriginReader(candidateCheckout, selection, options = {}) {
  const {
    readOptIn = publicationSource.readPublicationOptIn,
    readOriginalBinding,
    checkTag = publicationManifest.assertVerifiedPublicationTag,
    checkReadback = publicationManifest.assertManifestReadback,
    transport,
    requestMetadata,
    token,
  } = options
  return async function readAuthorizedPublishedRun(lookup) {
    const observeOriginal =
      readOriginalBinding ??
      (await import("./future-promotion-acceptance.mjs")).readOriginalPublicationBinding
    need(
      [readOptIn, observeOriginal, checkTag, checkReadback, requestMetadata].every(
        (fn) => typeof fn === "function",
      ),
      "composed original publication validator unavailable",
    )
    const evidence =
      transport ??
      createProductionEvidenceTransport({
        token,
        redirectHostsByKind: productionDeliveryHosts,
      })
    const { tag, commit, releaseId, releaseRunId } = selection
    need(
      typeof tag === "string" &&
        tag.length <= 64 &&
        /^v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?![\s\S])/.test(tag) &&
        oid(commit) &&
        positive(releaseId) &&
        positive(releaseRunId),
      "invalid exact candidate locator",
    )
    const opt = readOptIn(candidateCheckout, tag, commit)
    need(opt && oid(opt.harnessSha) && opt.base, "candidate opt-in missing")
    // Dispatch values are only locators. Immutable release, signed C object,
    // completed original producer marker and protected owner review jointly
    // authorize the tuple, before any installer or diagnostic build can run.
    const [release, ref, workflow] = await Promise.all([
      requestMetadata("/releases/" + releaseId),
      requestMetadata("/git/ref/tags/" + tag),
      requestMetadata("/actions/workflows/release-artifacts.yml"),
    ])
    need(
      release?.id === releaseId &&
        release.tag_name === tag &&
        release.url === apiRoot + "/releases/" + releaseId &&
        release.html_url === "https://github.com/" + project + "/releases/tag/" + tag &&
        release.draft === false &&
        release.prerelease === true &&
        release.immutable === true &&
        typeof release.published_at === "string" &&
        Number.isFinite(Date.parse(release.published_at)) &&
        Array.isArray(release.assets) &&
        ref?.ref === "refs/tags/" + tag &&
        ref.object?.type === "tag" &&
        oid(ref.object.sha) &&
        workflow?.path === publicationPath &&
        positive(workflow.id),
      "candidate is not the exact signed immutable public prerelease",
    )
    // GitHub ignores target_commitish when a tag already exists; only this
    // annotated, signed object can bind the candidate to its actual commit.
    const c = { tag, sourceSha: commit, tagObjectSha: ref.object.sha, releaseId }
    const object = await requestMetadata("/git/tags/" + c.tagObjectSha)
    checkTag({ ref, object }, { repository: project, tag, sourceSha: commit })
    const original = await observeOriginal(
      {
        repositoryId: lookup.repositoryId,
        baseline: opt.base,
        candidate: c,
        harnessSha: opt.harnessSha,
        publication: { workflowId: workflow.id, runId: releaseRunId, runAttempt: 1 },
        // Never supply dispatch H ref. It is returned only by the owner review.
      },
      evidence,
    )
    const origin = original?.manifest
    need(
      original?.repositoryId === lookup.repositoryId &&
        original.workflowPath === publicationPath &&
        original.runId === releaseRunId &&
        original.runAttempt === 1 &&
        original.harnessSha === opt.harnessSha &&
        isDeepStrictEqual(original.baseline, opt.base) &&
        isDeepStrictEqual(original.candidate, { ...c, buildRunId: releaseRunId }) &&
        origin?.tagObjectSha === c.tagObjectSha,
      "approved original publication differs from its independent observations",
    )
    const name = harnessRefName(original.harnessRef)
    const observedH = await requestMetadata("/git/ref/" + original.harnessRef.slice("refs/".length))
    need(observedH?.ref === original.harnessRef, "current harness full ref changed")
    if (original.harnessRef.startsWith("refs/heads/"))
      need(
        observedH.object?.type === "commit" && observedH.object.sha === original.harnessSha,
        "approved harness branch moved",
      )
    else {
      need(
        observedH.object?.type === "tag" && oid(observedH.object.sha),
        "harness tag is not annotated",
      )
      const tagObject = await requestMetadata("/git/tags/" + observedH.object.sha)
      checkTag(
        { ref: observedH, object: tagObject },
        { repository: project, tag: name, sourceSha: original.harnessSha },
      )
    }
    const h = await requestMetadata("/commits/" + original.harnessSha)
    need(
      h?.sha === original.harnessSha &&
        h.commit?.verification?.verified === true &&
        h.commit.verification.reason === "valid",
      "approved H is not signature-verified",
    )
    const manifests = release.assets.filter((asset) => asset?.name === manifestName)
    const [asset] = manifests
    need(
      manifests.length === 1 &&
        positive(origin.assetId) &&
        asset.id === origin.assetId &&
        asset.url === apiRoot + "/releases/assets/" + asset.id &&
        asset.state === "uploaded" &&
        asset.content_type === "application/json" &&
        positive(asset.size) &&
        asset.size <= 64 * 1024 &&
        /^sha256:[0-9a-f]{64}(?![\s\S])/.test(asset.digest) &&
        asset.digest === origin.digest,
      "original published manifest asset has changed",
    )
    const manifest = await evidence.readPublishedManifestAsset({
      repositoryId: lookup.repositoryId,
      releaseId,
      assetId: asset.id,
      maxBytes: asset.size,
      digest: asset.digest,
    })
    const proof = checkReadback(
      manifest,
      asset.digest,
      {
        GITHUB_ACTIONS: "true",
        GITHUB_REPOSITORY: project,
        GITHUB_EVENT_NAME: "push",
        GITHUB_REF: origin.gitRef,
        GITHUB_WORKFLOW_REF: origin.workflowRef,
        GITHUB_SHA: origin.gitSha,
        GITHUB_WORKFLOW_SHA: origin.workflowSha,
        RELEASE_TAG: tag,
        RELEASE_SHA: commit,
        EXPECTED_RELEASE_ID: String(releaseId),
        GITHUB_RUN_ID: String(original.runId),
        GITHUB_RUN_ATTEMPT: String(original.runAttempt),
        MANIFEST_ASSET_ID: String(asset.id),
      },
      release,
      { draft: false, tagEvidence: { ref, object } },
    )
    need(
      proof?.buildRunId === original.runId && proof?.buildRunAttempt === 1,
      "published manifest binds a different original attempt",
    )
    return {
      ...lookup,
      harnessRef: original.harnessRef,
      harnessSha: original.harnessSha,
      baseline: original.baseline,
      candidate: original.candidate,
    }
  }
}
