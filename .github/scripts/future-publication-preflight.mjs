import { execFileSync } from "node:child_process"
import { pathToFileURL } from "node:url"
import { readPublicationOptIn, requireFutureSourceBinding } from "./future-production-source.mjs"
import { harnessRefName } from "./production-harness-ref.mjs"
import { assertVerifiedPublicationTag } from "./release-publication-provenance.mjs"

const project = "Omnividente/omp-desktop"
const api = `/repos/${project}`
const workflow = ".github/workflows/release-artifacts.yml"
// Owner-managed existing GitHub environment; name alone does not grant authority.
const productionEnvironment = { id: 19401832476, name: "production-release" }
const protectedJobs = ["prepare-release", "publish", "publish-release"]
const oid = (v) => typeof v === "string" && v.length === 40 && !/[^0-9a-f]/.test(v)
const isId = (v) => Number.isSafeInteger(v) && v > 0
function need(ok, what) {
  if (!ok) throw new Error("Future publication preflight: " + what)
}
function runnerId(value) {
  const id = Number(value)
  need(
    typeof value === "string" && isId(id) && String(id) === value,
    "invalid runner numeric identity",
  )
  return id
}

export function productionApprovalComment({ tag, sourceSha, harnessSha, harnessRef, baseline: b }) {
  harnessRefName(harnessRef)
  return `OMP_FUTURE_RELEASE_V1 C=${tag}@${sourceSha} H=${harnessRef}@${harnessSha} B=${b.tag}@${b.sourceSha}:${b.tagObjectSha}:${b.releaseId}`
}

export function readProtectedPublicationApproval(history, ownerId, readComment) {
  need(Array.isArray(history) && history.length <= 100, "missing or unbounded approval history")
  let approved
  for (const review of history) {
    need(
      Array.isArray(review?.environments) &&
        review.environments.every((env) => isId(env?.id) && typeof env.name === "string"),
      "malformed approval history",
    )
    const applicable = review.environments.filter(
      (env) => env.id === productionEnvironment.id || env.name === productionEnvironment.name,
    )
    if (!applicable.length) continue
    // GitHub repeats the same environment once per approved deployment in a matrix.
    // Only the initial, single-job approval may carry the release authorization.
    const ordinary = review.comment === "" || review.comment === null
    need(
      (ordinary || applicable.length === 1) &&
        applicable.every(
          (env) => env.id === productionEnvironment.id && env.name === productionEnvironment.name,
        ) &&
        review.state === "approved" &&
        review.user?.id === ownerId,
      "rejected or ambiguous protected environment approval",
    )
    // Existing later protected jobs may require their own ordinary approvals.
    // Empty records authorize no H, and do not replace the one bound comment.
    if (ordinary) continue
    need(!approved, "noncanonical, mismatched or duplicate protected approval comment")
    need(
      typeof review.comment === "string" && review.comment.length <= 512,
      "noncanonical, mismatched or duplicate protected approval comment",
    )
    approved = readComment(review.comment)
    need(approved, "noncanonical, mismatched or duplicate protected approval comment")
  }
  need(approved, "missing exact protected production-release approval comment")
  return approved
}

function authorizedHarnessRef(history, ownerId, source) {
  return readProtectedPublicationApproval(history, ownerId, (comment) => {
    const ref = / H=(refs\/(?:heads|tags)\/[A-Za-z0-9._/-]+)@/.exec(comment)?.[1]
    return ref && comment === productionApprovalComment({ ...source, harnessRef: ref }) ? ref : null
  })
}

export function publicationOwner(repository, repositoryId) {
  need(
    repository?.id === repositoryId &&
      repository.full_name === project &&
      repository.private === false &&
      repository.owner?.type === "User" &&
      isId(repository.owner.id) &&
      repository.owner.login === "Omnividente",
    "authoritative repository or owner identity differs",
  )
  return repository.owner.id
}

// This reader does not authenticate the original job itself. The caller must
// already bind runId to the exact successful first tagged publication attempt.
export async function readApprovedPublicationHarnessRef(
  { repositoryId, runId, runAttempt, workflowId, ...source },
  requestJson,
) {
  need(
    isId(repositoryId) && isId(runId) && isId(workflowId) && runAttempt === 1,
    "invalid original publication approval locator",
  )
  const ownerId = publicationOwner(await requestJson(api), repositoryId)
  const runPath = `${api}/actions/runs/${runId}`
  const current = await requestJson(runPath)
  need(
    current?.id === runId &&
      current.run_attempt === 1 &&
      current.workflow_id === workflowId &&
      [workflow, `${workflow}@${source.tag}`, `${workflow}@refs/tags/${source.tag}`].includes(
        current.path,
      ) &&
      current.event === "push" &&
      current.status === "completed" &&
      current.conclusion === "success" &&
      current.head_sha === source.sourceSha &&
      current.head_branch === source.tag &&
      [current.repository, current.head_repository].every(
        (repo) => repo?.id === repositoryId && repo.full_name === project,
      ),
    "original run is no longer the successful first attempt for protected approval",
  )
  return authorizedHarnessRef(await requestJson(`${runPath}/approvals`), ownerId, source)
}

async function githubMetadata(path, { missingOK = false } = {}) {
  const url = new URL("https://api.github.com" + path)
  need(
    url.origin === "https://api.github.com" && url.pathname === path && path.startsWith(api),
    "unapproved metadata route",
  )
  need(process.env.GH_TOKEN, "missing workflow token for release metadata")
  const response = await fetch(url, {
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      "X-GitHub-Api-Version": "2026-03-10",
    },
  })
  if (missingOK && response.status === 404) {
    await response.body?.cancel()
    return null
  }
  need(response.status === 200 && response.body, "GitHub public metadata unavailable")
  let bytes = 0
  const chunks = []
  for await (const chunk of response.body) {
    bytes += chunk.length
    need(bytes <= 1024 * 1024, "GitHub public metadata exceeds byte limit")
    chunks.push(chunk)
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, bytes)))
}

// An exact signed H may be absent from a depth-one checkout. Fetch only that
// verified object into the runner-owned store, not a mutable branch or tag.
// No token, credentials, checkout, or FETCH_HEAD is supplied to the fetch.
export function loadSignedHarness(directory, sha) {
  need(oid(sha), "invalid harness lookup")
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
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "--no-replace-objects",
        "--no-lazy-fetch",
        "-C",
        directory,
        "-c",
        "credential.helper=",
        "-c",
        "http.https://github.com/.extraheader=",
        "-c",
        "http.followRedirects=false",
        "-c",
        "protocol.allow=never",
        "-c",
        "protocol.https.allow=always",
        ...args,
      ],
      { env, timeout: 30000, maxBuffer: 64 * 1024, stdio: ["ignore", "pipe", "ignore"] },
    )
  try {
    if (git("cat-file", "-t", sha).toString() === "commit\n") return
  } catch {
    // The verified commit is not present locally.
  }
  git(
    "fetch",
    "--no-tags",
    "--no-write-fetch-head",
    "--depth=1",
    `https://github.com/${project}.git`,
    sha,
  )
}

export async function requireFuturePublicationPreflight(
  repositoryDirectory,
  env,
  mode,
  { requestJson = githubMetadata, loadHarness = loadSignedHarness } = {},
) {
  need(mode === "source" || mode === "protected", "unknown preflight mode")
  const { RELEASE_TAG: tag, RELEASE_SHA: sourceSha } = env
  const pin = readPublicationOptIn(repositoryDirectory, tag, sourceSha)
  need(pin, "missing committed production acceptance pin")
  const fullRef = `refs/tags/${tag}`
  const repoID = runnerId(env.GITHUB_REPOSITORY_ID)
  const runID = runnerId(env.GITHUB_RUN_ID)
  need(
    env.GITHUB_ACTIONS === "true" &&
      env.GITHUB_EVENT_NAME === "push" &&
      env.RUNNER_ENVIRONMENT === "github-hosted" &&
      env.GITHUB_REPOSITORY === project &&
      (mode === "source"
        ? env.GITHUB_JOB === "validate-tag"
        : protectedJobs.includes(env.GITHUB_JOB)) &&
      env.GITHUB_REF === fullRef &&
      env.GITHUB_WORKFLOW_REF === `${project}/${workflow}@${fullRef}` &&
      env.GITHUB_SHA === sourceSha &&
      env.GITHUB_WORKFLOW_SHA === sourceSha,
    "tagged hosted workflow context differs from exact C",
  )
  // Approval history is run-scoped, not attempt-scoped. Do not reuse it on a rerun.
  need(env.GITHUB_RUN_ATTEMPT === "1", "future publication requires first run attempt")
  const ownerId = publicationOwner(await requestJson(api), repoID)
  const sameRepo = (row) => row?.id === repoID && row.full_name === project
  const runPath = `${api}/actions/runs/${runID}`
  const run = await requestJson(runPath)
  need(
    run?.id === runID &&
      run.run_attempt === 1 &&
      run.event === "push" &&
      run.head_sha === sourceSha &&
      run.head_branch === tag &&
      [workflow, `${workflow}@${tag}`, `${workflow}@${fullRef}`].includes(run.path) &&
      sameRepo(run.repository) &&
      sameRepo(run.head_repository),
    "provider run is not the exact first tagged publication run",
  )
  const b = pin.base
  const source = { tag, sourceSha, baseline: b, harnessSha: pin.harnessSha }
  const harnessRef =
    mode === "protected"
      ? authorizedHarnessRef(await requestJson(`${runPath}/approvals`), ownerId, source)
      : null
  const latest = await requestJson(api + "/releases/latest")
  need(
    latest?.id === b.releaseId &&
      latest.tag_name === b.tag &&
      latest.url === `https://api.github.com${api}/releases/${b.releaseId}` &&
      latest.draft === false &&
      latest.prerelease === false &&
      latest.immutable === true &&
      typeof latest.published_at === "string" &&
      Number.isFinite(Date.parse(latest.published_at)),
    "independently observed Latest is not the frozen immutable B",
  )
  async function signedTag(ref, name, sha, pinnedObject) {
    need(
      ref?.ref === `refs/tags/${name}` && ref.object?.type === "tag" && oid(ref.object.sha),
      "exact annotated tag ref differs",
    )
    need(
      pinnedObject === undefined || ref.object.sha === pinnedObject,
      "pinned signed tag object differs",
    )
    const object = await requestJson(`${api}/git/tags/${ref.object.sha}`)
    assertVerifiedPublicationTag(
      { ref, object },
      { repository: project, tag: name, sourceSha: sha },
    )
  }
  await signedTag(
    await requestJson(`${api}/git/ref/tags/${b.tag}`),
    b.tag,
    b.sourceSha,
    b.tagObjectSha,
  )
  const expectedTagObject = env.FUTURE_EXPECTED_C_TAG_OBJECT
  if (expectedTagObject !== undefined)
    need(mode === "protected" && oid(expectedTagObject), "invalid originally observed C tag object")
  await signedTag(
    await requestJson(`${api}/git/ref/tags/${tag}`),
    tag,
    sourceSha,
    expectedTagObject,
  )
  if (harnessRef !== null) {
    const name = harnessRefName(harnessRef)
    const head = harnessRef.startsWith("refs/heads/")
    const hRef = await requestJson(`${api}/git/ref/${harnessRef.slice("refs/".length)}`)
    if (head) {
      need(
        hRef?.ref === harnessRef &&
          hRef.object?.type === "commit" &&
          hRef.object.sha === pin.harnessSha,
        "approved harness branch does not resolve to H",
      )
    } else await signedTag(hRef, name, pin.harnessSha)
    const alternate = await requestJson(`${api}/git/ref/${head ? "tags" : "heads"}/${name}`, {
      missingOK: true,
    })
    need(alternate === null, "same short harness name exists in the other ref namespace")
  }
  const h = await requestJson(`${api}/commits/${pin.harnessSha}`)
  need(
    h?.sha === pin.harnessSha &&
      h.commit?.verification?.verified === true &&
      h.commit.verification.reason === "valid",
    "authenticated commit observation does not match signed H",
  )
  await loadHarness(repositoryDirectory, pin.harnessSha)
  requireFutureSourceBinding(repositoryDirectory, {
    baseline: b,
    candidate: { tag, sourceSha },
    harnessSha: pin.harnessSha,
  })
  return true
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [arg, ...extra] = process.argv.slice(2)
    need(
      !extra.length && ["--source", "--protected"].includes(arg),
      "unexpected preflight argument",
    )
    await requireFuturePublicationPreflight(process.cwd(), process.env, arg.slice(2))
  } catch (error) {
    console.error(
      typeof error?.message === "string" &&
        error.message.startsWith("Future publication preflight: ")
        ? error.message
        : "Future publication preflight: authenticated metadata or canonical source proof could not be verified",
    )
    process.exitCode = 1
  }
}
