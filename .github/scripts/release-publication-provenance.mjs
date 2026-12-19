// Additive schema-1 manifest metadata. buildRunAttempt means the attempt that
// publishes the release, not proof that each platform rebuilt in that attempt.
// A promotion decision must independently inspect the original publication job
// and success of its actual publish step, not a later read-only reconciliation.
import { createHash } from "node:crypto"
import { pathToFileURL } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { readBoundedRunnerFile } from "./read-bounded-runner-file.mjs"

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

function publicationTarget(env, metadata, draft) {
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
      (draft
        ? metadata.target_commitish === sourceSha
        : !isSha(metadata.target_commitish) || metadata.target_commitish === sourceSha),
    "Release metadata differs from the selected tagged release",
  )
  return { repository, tag, sourceSha, releaseId }
}

function workflowPublicationProvenance(env, metadata, draft) {
  const { sourceSha, releaseId } = publicationTarget(env, metadata, draft)
  return {
    sourceSha,
    releaseId,
    buildRunId: runtimeId(env.GITHUB_RUN_ID),
    buildRunAttempt: runtimeId(env.GITHUB_RUN_ATTEMPT),
  }
}

export function draftPublicationProvenance(env, metadata) {
  return workflowPublicationProvenance(env, metadata, true)
}

export function assertPublicationProvenance(manifest, env, metadata, { draft }) {
  const { repository, tag, sourceSha, releaseId } = publicationTarget(env, metadata, draft)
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
      isDeepStrictEqual(proof, draftPublicationProvenance(env, metadata)),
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

function uploadedManifestAsset(metadata, expectedId) {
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

export async function downloadUploadedManifest(env, metadata, request = fetch) {
  const { repository } = publicationTarget(env, metadata, true)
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
  { draft = true } = {},
) {
  requireThat(
    generated.equals(downloaded),
    "Uploaded manifest differs from the generated draft manifest",
  )
  return assertManifestReadback(generated, assetDigest(downloaded), env, metadata, { draft })
}

export function assertManifestReadback(
  generated,
  verifiedDigest,
  env,
  metadata,
  { draft = true } = {},
) {
  const asset = uploadedManifestAsset(metadata, runtimeId(env.MANIFEST_ASSET_ID))
  requireThat(
    generated.length === asset.size &&
      assetDigest(generated) === verifiedDigest &&
      verifiedDigest === asset.digest,
    "Uploaded manifest differs from the generated draft manifest",
  )
  if (!draft) {
    requireThat(
      typeof metadata.published_at === "string" &&
        Number.isFinite(Date.parse(metadata.published_at)),
      "Candidate publication timestamp is missing",
    )
  }
  const proof = assertPublicationProvenance(JSON.parse(generated), env, metadata, { draft })
  requireThat(
    metadata.target_commitish === env.RELEASE_SHA &&
      isDeepStrictEqual(proof, workflowPublicationProvenance(env, metadata, draft)),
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode, argument, path, verifiedDigest, ...extra] = process.argv.slice(2)
    requireThat(!extra.length, "Unexpected release manifest verification arguments")
    if (mode === "--uploaded-id" && !path) {
      console.log(manifestUploadId(argument))
    } else {
      const metadata = JSON.parse(await readBoundedRunnerFile(argument, maxMetadataBytes))
      const generated = await readBoundedRunnerFile(path, maxManifestBytes)
      if (mode === "--download-draft-fixed-id" && !verifiedDigest) {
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
