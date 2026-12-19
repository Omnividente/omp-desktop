// Additive schema-1 manifest metadata. buildRunAttempt means the attempt that
// publishes the release, not proof that each platform rebuilt in that attempt.
// A promotion decision must independently inspect the original publication job
// and success of its actual publish step, not a later read-only reconciliation.
import { createHash } from "node:crypto"
import { pathToFileURL } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { readPublicationOptIn } from "./future-production-source.mjs"
import { readBoundedRunnerFile } from "./read-bounded-runner-file.mjs"

const project = "Omnividente/omp-desktop"
const marker = "OMP_ORIGINAL_PUBLICATION_V1"
const manifestName = "release-assets-manifest.json"
const maxManifestBytes = 64 * 1024
const maxMetadataBytes = 1024 * 1024
const assetDigest = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`
const isSha = (value) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value)
const isId = (value) => Number.isSafeInteger(value) && value > 0

function requireThat(condition, message) {
  if (!condition) throw new Error(message)
}

function runtimeId(value) {
  const id = Number(value)
  requireThat(
    typeof value === "string" && /^[1-9][0-9]*$/.test(value) && isId(id),
    "Invalid release workflow numeric identity",
  )
  return id
}

function publicationTarget(env, metadata, draft, tagEvidence) {
  const { GITHUB_REPOSITORY: repository, RELEASE_TAG: tag, RELEASE_SHA: sourceSha } = env
  const releaseId = runtimeId(env.EXPECTED_RELEASE_ID)
  requireThat(
    env.GITHUB_ACTIONS === "true" &&
      env.GITHUB_EVENT_NAME === "push" &&
      typeof repository === "string" &&
      /^[\w.-]+\/[\w.-]+$/.test(repository) &&
      typeof tag === "string" &&
      /^v\d+\.\d+\.\d+/.test(tag) &&
      env.GITHUB_REF === `refs/tags/${tag}` &&
      env.GITHUB_WORKFLOW_REF ===
        `${repository}/.github/workflows/release-artifacts.yml@refs/tags/${tag}` &&
      isSha(sourceSha) &&
      env.GITHUB_SHA === sourceSha &&
      env.GITHUB_WORKFLOW_SHA === sourceSha,
    "Publication is not from the exact tagged release workflow source",
  )
  requireThat(
    metadata?.id === releaseId &&
      metadata.tag_name === tag &&
      metadata.draft === draft &&
      metadata.prerelease === true &&
      (tagEvidence !== undefined ||
        (draft
          ? metadata.target_commitish === sourceSha
          : !isSha(metadata.target_commitish) || metadata.target_commitish === sourceSha)),
    "Release metadata differs from the selected tagged release",
  )
  if (tagEvidence !== undefined)
    assertVerifiedPublicationTag(tagEvidence, { repository, tag, sourceSha })
  return { repository, tag, sourceSha, releaseId }
}

function workflowPublicationProvenance(env, metadata, draft, tagEvidence) {
  const { sourceSha, releaseId } = publicationTarget(env, metadata, draft, tagEvidence)
  return {
    sourceSha,
    releaseId,
    buildRunId: runtimeId(env.GITHUB_RUN_ID),
    buildRunAttempt: runtimeId(env.GITHUB_RUN_ATTEMPT),
  }
}

export function draftPublicationProvenance(env, metadata, tagEvidence) {
  return workflowPublicationProvenance(env, metadata, true, tagEvidence)
}

export function assertPublicationProvenance(manifest, env, metadata, { draft, tagEvidence }) {
  const { repository, tag, sourceSha, releaseId } = publicationTarget(
    env,
    metadata,
    draft,
    tagEvidence,
  )
  requireThat(
    manifest?.schemaVersion === 1 &&
      manifest.repository === repository &&
      manifest.tag === tag &&
      `v${manifest.version}` === tag,
    "Release manifest identity mismatch",
  )
  // Only inspection of an already-published release permits a legacy manifest.
  if (!draft && !Object.hasOwn(manifest, "provenance")) return null
  const proof = manifest.provenance
  requireThat(
    proof &&
      isId(proof.buildRunId) &&
      isId(proof.buildRunAttempt) &&
      isDeepStrictEqual(proof, {
        sourceSha,
        releaseId,
        buildRunId: proof.buildRunId,
        buildRunAttempt: proof.buildRunAttempt,
      }),
    "Release manifest provenance is missing or malformed",
  )
  if (draft) {
    requireThat(
      isDeepStrictEqual(proof, draftPublicationProvenance(env, metadata, tagEvidence)),
      "Draft manifest belongs to a different publication attempt",
    )
  }
  return proof
}

// Only the returned ID from the trusted replacement helper may become the step
// output. A later metadata lookup can verify it, but cannot select a new ID.
export function manifestUploadId(output) {
  const match =
    typeof output === "string" &&
    output.length <= 512 &&
    /^Replaced release asset safely: (\{[^\r\n]+\})$/.exec(output)
  requireThat(match, "Missing trusted manifest upload output")
  const result = JSON.parse(match[1])
  requireThat(
    isId(result.assetId) &&
      ["created", "unchanged", "replaced"].includes(result.status) &&
      isDeepStrictEqual(result, {
        name: manifestName,
        status: result.status,
        assetId: result.assetId,
      }),
    "Invalid manifest upload output",
  )
  return result.assetId
}

export function uploadedManifestAsset(metadata, expectedId) {
  const entries = metadata.assets?.filter((asset) => asset?.name === manifestName)
  const [asset] = entries ?? []
  requireThat(
    entries?.length === 1 &&
      asset.id === expectedId &&
      asset.content_type === "application/json" &&
      isId(asset.size) &&
      asset.size <= maxManifestBytes &&
      asset.state === "uploaded" &&
      typeof asset.digest === "string" &&
      /^sha256:[a-f0-9]{64}$/.test(asset.digest),
    "Selected release no longer has the pinned bounded manifest asset",
  )
  return asset
}

export async function downloadUploadedManifest(env, metadata, request = fetch, tagEvidence) {
  const { repository } = publicationTarget(env, metadata, true, tagEvidence)
  // Only runtime identity selects the outbound API path. Local release metadata
  // corroborates the fixed asset ID; neither its URLs nor file bytes are sent.
  const assetId = runtimeId(env.MANIFEST_ASSET_ID)
  const asset = uploadedManifestAsset(metadata, assetId)
  requireThat(env.GH_TOKEN, "GitHub token needed for reading the draft manifest")
  const signal = AbortSignal.timeout(60_000)
  let response = await request(
    `https://api.github.com/repos/${repository}/releases/assets/${assetId}`,
    {
      headers: {
        Accept: "application/octet-stream",
        Authorization: `Bearer ${env.GH_TOKEN}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "manual",
      signal,
    },
  )
  if (response.status === 302) {
    const location = response.headers.get("location")
    await response.body?.cancel()
    const url = new URL(location)
    requireThat(
      url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.port &&
        [
          "release-assets.githubusercontent.com",
          "objects.githubusercontent.com",
          "github-releases.githubusercontent.com",
        ].includes(url.hostname),
      "Unexpected manifest asset redirect",
    )
    // GitHub serves the asset via a temporary URL. Do not forward the API token.
    response = await request(url.href, { redirect: "error", signal })
  }
  requireThat(response.status === 200 && response.body, "Draft asset download failed")
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    requireThat(size <= asset.size, "Draft manifest exceeds its frozen size")
    chunks.push(chunk)
  }
  requireThat(size === asset.size, "Draft manifest size differs from release metadata")
  return Buffer.concat(chunks, size)
}

export function assertUploadedManifest(
  generated,
  downloaded,
  env,
  metadata,
  { draft = true, tagEvidence } = {},
) {
  requireThat(
    generated.equals(downloaded),
    "Uploaded manifest differs from the generated draft manifest",
  )
  return assertManifestReadback(generated, assetDigest(downloaded), env, metadata, {
    draft,
    tagEvidence,
  })
}

export function assertManifestReadback(
  generated,
  verifiedDigest,
  env,
  metadata,
  { draft = true, tagEvidence } = {},
) {
  const asset = uploadedManifestAsset(metadata, runtimeId(env.MANIFEST_ASSET_ID))
  requireThat(
    generated.length === asset.size &&
      assetDigest(generated) === verifiedDigest &&
      verifiedDigest === asset.digest,
    "Uploaded manifest differs from the generated draft manifest",
  )
  if (!draft) {
    if (tagEvidence !== undefined)
      requireThat(metadata.immutable === true, "Published release is not immutable")
    requireThat(
      typeof metadata.published_at === "string" &&
        Number.isFinite(Date.parse(metadata.published_at)),
      "Candidate publication timestamp is missing",
    )
  }
  const proof = assertPublicationProvenance(JSON.parse(generated), env, metadata, {
    draft,
    tagEvidence,
  })
  requireThat(
    (tagEvidence !== undefined || metadata.target_commitish === env.RELEASE_SHA) &&
      isDeepStrictEqual(proof, workflowPublicationProvenance(env, metadata, draft, tagEvidence)),
    "Release manifest provenance differs from the original publication attempt",
  )
  return proof
}

// A successful GET yields only a fixed-size digest to the shell. Raw response bytes
// never reach the filesystem or stdout. Keep the byte-for-byte comparison, not just
// the hash, before checking the refreshed draft and post-publication metadata.
export async function verifiedDraftDigest(generated, env, metadata, request = fetch) {
  const downloaded = await downloadUploadedManifest(env, metadata, request)
  assertUploadedManifest(generated, downloaded, env, metadata)
  return assetDigest(downloaded)
}

// GitHub ignores target_commitish when a tag already exists. The new path
// instead checks the exact repository's authenticated annotated, signed ref.
export function assertVerifiedPublicationTag(evidence, { repository, tag, sourceSha }) {
  const { ref, object } = evidence ?? {}
  requireThat(
    repository === project &&
      ref?.ref === `refs/tags/${tag}` &&
      ref.object?.type === "tag" &&
      isSha(ref.object.sha) &&
      object?.sha === ref.object.sha &&
      object.tag === tag &&
      object.object?.type === "commit" &&
      object.object.sha === sourceSha &&
      object.verification?.verified === true &&
      object.verification.reason === "valid",
    "Missing exact verified signed release tag",
  )
  return object.sha
}

const markerKeys = [
  "repository",
  "repositoryId",
  "gitRef",
  "gitSha",
  "tagObjectSha",
  "workflowRef",
  "workflowSha",
  "releaseId",
  "runId",
  "runAttempt",
  "assetId",
  "readbackDigest",
]
const isDigest = (v) => typeof v === "string" && v.length === 71 && /^sha256:[0-9a-f]{64}$/.test(v)
function markerBody(record) {
  requireThat(
    record?.repository === project &&
      [
        record.repositoryId,
        record.releaseId,
        record.runId,
        record.runAttempt,
        record.assetId,
      ].every(isId) &&
      [record.gitSha, record.workflowSha, record.tagObjectSha].every(
        (sha) => isSha(sha) && sha.length === 40,
      ) &&
      typeof record.gitRef === "string" &&
      record.gitRef.length <= 74 &&
      /^refs\/tags\/v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?![\s\S])/.test(
        record.gitRef,
      ) &&
      record.gitSha === record.workflowSha &&
      record.workflowRef ===
        `${project}/.github/workflows/release-artifacts.yml@${record.gitRef}` &&
      isDigest(record.readbackDigest),
    "Invalid original publication marker fields",
  )
  return JSON.stringify(Object.fromEntries(markerKeys.map((key) => [key, record[key]])))
}

export function parseOriginalPublicationMarker(bytes) {
  requireThat(
    bytes instanceof Uint8Array && bytes.byteLength <= 64 * 1024,
    "Invalid publication step log size",
  )
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z /
  const markers = text
    .split(/\r?\n/)
    .map((line) => line.replace(timestamp, ""))
    .filter((line) => line.startsWith(marker))
  const [line] = markers
  requireThat(
    markers.length === 1 && line.length <= 1024 && line.startsWith(marker + " "),
    "Missing or ambiguous original publication marker",
  )
  const record = JSON.parse(line.slice(marker.length + 1))
  requireThat(
    line === marker + " " + markerBody(record),
    "Noncanonical original publication marker",
  )
  return record
}

export async function recordFutureManifestUpload(
  generated,
  env,
  metadata,
  tagEvidence,
  request = fetch,
) {
  requireThat(
    env.GITHUB_JOB === "publish-release" && env.RUNNER_ENVIRONMENT === "github-hosted",
    "Wrong original publication runner or job",
  )
  requireThat(tagEvidence, "Missing signed source observation")
  const original = draftPublicationProvenance(env, metadata, tagEvidence)
  requireThat(
    original.buildRunAttempt === 1,
    "Future publication markers require the first run attempt",
  )
  const downloaded = await downloadUploadedManifest(env, metadata, request, tagEvidence)
  const readbackDigest = assetDigest(downloaded)
  assertUploadedManifest(generated, downloaded, env, metadata, { tagEvidence })
  return (
    marker +
    " " +
    markerBody({
      repository: env.GITHUB_REPOSITORY,
      repositoryId: runtimeId(env.GITHUB_REPOSITORY_ID),
      gitRef: env.GITHUB_REF,
      gitSha: env.GITHUB_SHA,
      tagObjectSha: tagEvidence.object.sha,
      workflowRef: env.GITHUB_WORKFLOW_REF,
      workflowSha: env.GITHUB_WORKFLOW_SHA,
      releaseId: original.releaseId,
      runId: original.buildRunId,
      runAttempt: original.buildRunAttempt,
      assetId: runtimeId(env.MANIFEST_ASSET_ID),
      readbackDigest,
    })
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode, argument, path, verifiedDigest, ...extra] = process.argv.slice(2)
    requireThat(!extra.length, "Unexpected release manifest verification arguments")
    if (mode === "--tagged-opt-in" && !argument && !path && !verifiedDigest) {
      console.log(
        Boolean(
          readPublicationOptIn(process.cwd(), process.env.RELEASE_TAG, process.env.RELEASE_SHA),
        ),
      )
    } else if (mode === "--uploaded-id" && !path) {
      console.log(manifestUploadId(argument))
    } else {
      const metadata = JSON.parse(await readBoundedRunnerFile(argument, maxMetadataBytes))
      const generated = await readBoundedRunnerFile(path, maxManifestBytes)
      if (
        ["--future-record-upload", "--future-verify-draft", "--future-verify-published"].includes(
          mode,
        )
      ) {
        const tagEvidence = JSON.parse(
          await readBoundedRunnerFile(process.env.FUTURE_TAG_EVIDENCE, maxMetadataBytes),
        )
        if (mode === "--future-record-upload" && !verifiedDigest) {
          requireThat(
            readPublicationOptIn(process.cwd(), process.env.RELEASE_TAG, process.env.RELEASE_SHA),
            "Missing committed production opt-in",
          )
          console.log(
            await recordFutureManifestUpload(generated, process.env, metadata, tagEvidence),
          )
        } else {
          requireThat(
            ["--future-verify-draft", "--future-verify-published"].includes(mode) && verifiedDigest,
            "Unexpected future verification arguments",
          )
          assertManifestReadback(generated, verifiedDigest, process.env, metadata, {
            draft: mode === "--future-verify-draft",
            tagEvidence,
          })
        }
      } else if (mode === "--download-draft-fixed-id" && !verifiedDigest) {
        console.log(await verifiedDraftDigest(generated, process.env, metadata))
      } else if (
        ["--verify-draft", "--verify-published-roundtrip"].includes(mode) &&
        verifiedDigest
      ) {
        assertManifestReadback(generated, verifiedDigest, process.env, metadata, {
          draft: mode === "--verify-draft",
        })
      } else if (mode === "--verify-published" && !verifiedDigest) {
        assertPublicationProvenance(JSON.parse(generated), process.env, metadata, {
          draft: false,
        })
      } else {
        throw new Error("Unexpected release manifest verification arguments")
      }
    }
  } catch {
    // Keep diagnostic paths and retrieved asset metadata out of the workflow log.
    console.error("Release manifest publication provenance could not be verified")
    process.exitCode = 1
  }
}
