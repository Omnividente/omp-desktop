import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { productionSmokeOriginReader } from "./future-smoke-origin.mjs"
import { createProductionEvidenceTransport } from "./production-evidence-transport.mjs"

const project = "Omnividente/omp-desktop"
const fixtureDeliveryHosts = {
  step: ["productionresultssa100.blob.core.windows.net"],
  archive: ["productionresultssa199.blob.core.windows.net"],
  manifest: ["release-assets.githubusercontent.com"],
}
const fixtureMeta = {
  domains: {
    actions: [...fixtureDeliveryHosts.step, ...fixtureDeliveryHosts.archive],
    actions_inbound: { full_domains: [...fixtureDeliveryHosts.step, ...fixtureDeliveryHosts.archive] },
  },
}
const repository = "/repos/" + project
const publicationPath = ".github/workflows/release-artifacts.yml"
const base = {
  tag: "v23.4.5",
  sourceSha: "1".repeat(40),
  tagObjectSha: "2".repeat(40),
  releaseId: 456,
}
const target = { tag: "v23.4.6", commit: "a".repeat(40), releaseId: 777, releaseRunId: 799 }
const Ctag = "b".repeat(40)
const H = "c".repeat(40)
const href = "refs/heads/approved-synthetic-harness"
const lookup = {
  repositoryId: 112,
  workflowPath: ".github/workflows/production-updater-smoke.yml",
  runId: 981,
  runAttempt: 1,
}
const signature = { verified: true, reason: "valid" }
const signed = { verification: signature }
const repo = { id: lookup.repositoryId, full_name: project }
const succeeded = { status: "completed", conclusion: "success" }

function fixture(options = {}, selection = target, harnessSha = H) {
  const target = selection
  const H = harnessSha
  const tagRef = "refs/tags/" + target.tag
  const workflowRef = project + "/" + publicationPath + "@" + tagRef
  const attemptPath = `${repository}/actions/runs/${target.releaseRunId}/attempts/1`
  const originalRun = {
    id: target.releaseRunId,
    run_attempt: 1,
    workflow_id: 902,
    event: "push",
    head_sha: target.commit,
    head_branch: target.tag,
    path: publicationPath,
    repository: repo,
    head_repository: repo,
    ...succeeded,
  }
  const calls = []
  const bytes = Buffer.from(
    JSON.stringify({
      schemaVersion: 1,
      repository: project,
      tag: target.tag,
      version: target.tag.slice(1),
      provenance: {
        sourceSha: target.commit,
        releaseId: target.releaseId,
        buildRunId: target.releaseRunId,
        buildRunAttempt: 1,
      },
    }),
  )
  const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex")
  const manifestAsset = {
    id: 725,
    name: "release-assets-manifest.json",
    content_type: "application/json",
    size: bytes.length,
    digest,
    state: "uploaded",
    url: "https://api.github.com" + repository + "/releases/assets/725",
  }
  const release = {
    id: target.releaseId,
    tag_name: target.tag,
    target_commitish: options.staleCommitish ? "f".repeat(40) : "main",
    url: "https://api.github.com" + repository + "/releases/" + target.releaseId,
    html_url: "https://github.com/" + project + "/releases/tag/" + target.tag,
    draft: false,
    prerelease: true,
    immutable: true,
    published_at: "2026-01-01T10:01:00Z",
    assets: [manifestAsset],
  }
  const metadata = new Map([
    ["/releases/" + target.releaseId, release],
    ["/git/ref/tags/" + target.tag, { ref: tagRef, object: { type: "tag", sha: Ctag } }],
    [
      "/git/tags/" + Ctag,
      {
        sha: Ctag,
        tag: target.tag,
        object: { type: "commit", sha: options.wrongPeeledSource ? "e".repeat(40) : target.commit },
        ...signed,
      },
    ],
    ["/actions/workflows/release-artifacts.yml", { id: 902, path: publicationPath }],
    [
      "/git/ref/heads/" + href.split("/").at(-1),
      { ref: href, object: { type: "commit", sha: options.moveRef ? "d".repeat(40) : H } },
    ],
    ["/commits/" + H, { sha: H, commit: signed }],
  ])
  const provider = {
    token: "SYNTHETIC-only",
    officialActionsMetadata: true,
    async fetchImpl(url, request) {
      const route = new URL(url)
      calls.push(route.pathname + route.search)
      if (route.href === "https://api.github.com/meta") {
        assert(!Object.keys(request.headers).some((key) => /authorization|cookie/i.test(key)))
        return Response.json(fixtureMeta)
      }
      if (
        route.hostname === fixtureDeliveryHosts.manifest[0] ||
        route.hostname === fixtureDeliveryHosts.step[0]
      ) {
        assert.equal(
          Object.keys(request.headers).some((key) => key.toLowerCase() === "authorization"),
          false,
        )
        if (route.pathname === "/synthetic-step") {
          const marker = {
            repository: project,
            repositoryId: lookup.repositoryId,
            gitRef: tagRef,
            gitSha: target.commit,
            tagObjectSha: options.badMarker ? "e".repeat(40) : Ctag,
            workflowRef,
            workflowSha: target.commit,
            releaseId: target.releaseId,
            runId: target.releaseRunId,
            runAttempt: 1,
            assetId: manifestAsset.id,
            readbackDigest: digest,
          }
          return new Response("OMP_ORIGINAL_PUBLICATION_V1 " + JSON.stringify(marker))
        }
        return new Response(bytes)
      }
      assert.equal(route.origin, "https://api.github.com")
      const matched = metadata.get(route.pathname.slice(repository.length))
      if (matched) return Response.json(matched)
      const run = `${repository}/actions/runs/${target.releaseRunId}`
      if (route.pathname === repository)
        return Response.json({
          ...repo,
          private: false,
          owner: { id: 502, type: "User", login: "Omnividente" },
        })
      if (route.pathname === run || route.pathname === attemptPath)
        return Response.json(originalRun)
      if (route.pathname === attemptPath + "/jobs") {
        assert.equal(route.search, "?per_page=100&page=1")
        return Response.json({
          total_count: 1,
          jobs: [
            {
              id: 826,
              run_id: target.releaseRunId,
              run_attempt: 1,
              head_sha: target.commit,
              name: "Publish public candidate prerelease",
              ...succeeded,
              steps: [
                { name: "Verify release assets and upload manifest", number: 7, ...succeeded },
                { name: "Publish release after all platform uploads", number: 8, ...succeeded },
              ],
            },
          ],
        })
      }
      if (route.pathname === run + "/approvals") {
        const comment = `OMP_FUTURE_RELEASE_V1 C=${target.tag}@${target.commit} H=${href}@${H} B=${base.tag}@${base.sourceSha}:${base.tagObjectSha}:${base.releaseId}`
        return Response.json(
          options.noApproval
            ? []
            : [
                {
                  environments: [{ id: 19401832476, name: "production-release" }],
                  state: "approved",
                  user: { id: 502 },
                  comment,
                },
              ],
        )
      }
      if (route.pathname === `${repository}/actions/jobs/826/steps/7/logs`)
        return new Response(null, {
          status: 302,
          headers: { location: "https://" + fixtureDeliveryHosts.step[0] + "/synthetic-step" },
        })
      if (route.pathname === repository + "/releases/assets/" + manifestAsset.id)
        return new Response(null, {
          status: 302,
          headers: { location: "https://" + fixtureDeliveryHosts.manifest[0] + "/synthetic" },
        })
      throw new Error("unrequested source: " + route.pathname)
    },
  }
  const transport = createProductionEvidenceTransport(provider)
  const inputs = {
    readOptIn: (_directory, tag, commit) => {
      assert.equal(tag, target.tag)
      assert.equal(commit, target.commit)
      return { tag, harnessSha: H, schema: 1, base }
    },
    requestMetadata: async (route) => {
      assert(metadata.has(route), route)
      return metadata.get(route)
    },
    transport,
  }
  return { calls, inputs, fetchImpl: provider.fetchImpl }
}
let companion
try {
  companion = await import("./future-promotion-acceptance.mjs")
} catch (error) {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error
}

test(
  "actual original publisher + protected approvals authorize all smoke roles without a receipt dependency",
  {
    skip: !companion?.readOriginalPublicationBinding,
  },
  async () => {
    const real = fixture()
    const read = productionSmokeOriginReader("/synthetic/objects", target, real.inputs)
    const approved = await read(lookup)
    assert.deepEqual(approved, {
      ...lookup,
      harnessRef: href,
      harnessSha: H,
      baseline: base,
      candidate: {
        tag: target.tag,
        sourceSha: target.commit,
        tagObjectSha: Ctag,
        releaseId: target.releaseId,
        buildRunId: target.releaseRunId,
      },
    })
    const stale = fixture({ staleCommitish: true })
    assert.deepEqual(
      await productionSmokeOriginReader("/synthetic/objects", target, stale.inputs)(lookup),
      approved,
    )
    const wrongSource = fixture({ wrongPeeledSource: true })
    await assert.rejects(
      () => productionSmokeOriginReader("/synthetic/objects", target, wrongSource.inputs)(lookup),
      /Missing exact verified signed release tag/,
    )
    assert.equal(wrongSource.calls.length, 0)
    assert(real.calls.includes(`${repository}/actions/runs/${target.releaseRunId}/approvals`))
    assert(real.calls.every((path) => !path.includes("artifacts") && !path.includes("jobs/981")))
    for (const [options, match] of [
      [{ noApproval: true }, /missing exact protected/],
      [{ badMarker: true }, /original tagged workflow context/],
      [{ moveRef: true }, /approved harness branch moved/],
    ]) {
      const bad = fixture(options)
      await assert.rejects(
        () => productionSmokeOriginReader("/synthetic/objects", target, bad.inputs)(lookup),
        match,
      )
    }
  },
)

test("real hosted acquisition reads opt-in from checked-out C while comparing both shallow stores", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "omp-native-checkout-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const origin = join(root, "origin")
  const harness = join(root, "acceptance-harness")
  const candidate = join(root, "production-target")
  const runner = join(root, "runner")
  const git = (cwd, ...args) =>
    execFileSync(
      "git",
      [
        "-C",
        cwd,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.hooksPath=" + join(root, "no-hooks"),
        ...args,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim()
  mkdirSync(origin)
  mkdirSync(runner)
  git(origin, "init", "--quiet", "--object-format=sha1")
  mkdirSync(join(origin, ".github"))
  cpSync(fileURLToPath(new URL(".", import.meta.url)), join(origin, ".github", "scripts"), {
    recursive: true,
  })
  mkdirSync(join(origin, "src-tauri"))
  const version = target.tag.slice(1)
  writeFileSync(join(origin, "src-tauri", "tauri.conf.json"), JSON.stringify({ version }))
  writeFileSync(join(origin, "package.json"), JSON.stringify({ version }))
  writeFileSync(
    join(origin, "src-tauri", "Cargo.toml"),
    `version = "${version}"
`,
  )
  git(origin, "add", ".")
  git(origin, "commit", "--quiet", "-m", "Approved H")
  const harnessSha = git(origin, "rev-parse", "HEAD")
  git(root, "clone", "--quiet", "--depth=1", pathToFileURL(origin).href, harness)
  const pin = join(origin, ".github", "production-acceptance")
  mkdirSync(pin)
  writeFileSync(
    join(pin, target.tag + ".json"),
    JSON.stringify({
      base: {
        releaseId: base.releaseId,
        sourceSha: base.sourceSha,
        tag: base.tag,
        tagObjectSha: base.tagObjectSha,
      },
      harnessSha,
      schema: 1,
      tag: target.tag,
    }) + "\n",
  )
  git(origin, "add", ".")
  git(origin, "commit", "--quiet", "-m", "C with only the exact pin")
  git(root, "clone", "--quiet", "--depth=1", pathToFileURL(origin).href, candidate)
  const sourceSha = git(candidate, "rev-parse", "HEAD")
  assert.equal(git(harness, "rev-parse", "HEAD"), harnessSha)
  assert.throws(() => git(candidate, "cat-file", "-t", harnessSha))
  assert.throws(() => git(harness, "cat-file", "-t", sourceSha))

  const f = fixture({}, { ...target, commit: sourceSha }, harnessSha)
  const responses = {}
  const original = `${repository}/actions/runs/${target.releaseRunId}`
  const paths = [
    repository,
    original,
    original + "/attempts/1",
    original + "/approvals",
    original + "/attempts/1/jobs?per_page=100&page=1",
    `${repository}/actions/jobs/826/steps/7/logs`,
    repository + "/releases/assets/725",
    repository + "/releases/" + target.releaseId,
    repository + "/git/ref/tags/" + target.tag,
    repository + "/git/tags/" + Ctag,
    repository + "/actions/workflows/release-artifacts.yml",
    repository + "/git/ref/" + href.slice(5),
    repository + "/commits/" + harnessSha,
  ].map((path) => "https://api.github.com" + path)
  paths.push(
    "https://api.github.com/meta",
    `https://${fixtureDeliveryHosts.step[0]}/synthetic-step`,
    `https://${fixtureDeliveryHosts.manifest[0]}/synthetic`,
  )
  for (const url of paths) {
    const reply = await f.fetchImpl(url, { headers: {} })
    responses[url] = {
      status: reply.status,
      headers: Object.fromEntries(reply.headers),
      bytes: Buffer.from(await reply.arrayBuffer()).toString("base64"),
    }
  }
  const boundary = `https://api.github.com${repository}/contents/src-tauri/tauri.conf.json?ref=${base.sourceSha}`
  responses[boundary] = { status: 418, bytes: "" }
  const responseFile = join(root, "responses.json")
  writeFileSync(responseFile, JSON.stringify(responses))
  const preload = join(root, "fixture-only.mjs")
  writeFileSync(
    preload,
    `
    import { readFileSync, appendFileSync } from "node:fs"
    const replies = JSON.parse(readFileSync(process.env.TEST_REPLIES))
    globalThis.fetch = async (target, options) => {
      const url = new URL(target)
      if (!replies[url.href]) throw new Error("unexpected request")
      if ((url.hostname !== "api.github.com" || url.pathname === "/meta") && Object.keys(options.headers).some(key => key.toLowerCase() === "authorization"))
        throw new Error("GitHub API credentials reached storage")
      appendFileSync(process.env.TEST_READS, url.pathname + "\\n")
      const { status, headers, bytes } = replies[url.href]
      return new Response(status === 302 ? null : Buffer.from(bytes, "base64"), { status, headers })
    }
  `,
  )
  const evidence = join(root, "evidence")
  const reads = join(root, "reads")
  const smoke = {
    GITHUB_JOB: "linux-production-install",
    GITHUB_WORKFLOW_REF: project + "/.github/workflows/production-install-smoke.yml@" + href,
    RUNNER_OS: "Linux",
  }
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      pathToFileURL(preload).href,
      join(harness, ".github", "scripts", "prepare-production-assets.mjs"),
    ],
    {
      cwd: candidate,
      encoding: "utf8",
      env: {
        ...process.env,
        ...smoke,
        TEST_REPLIES: responseFile,
        TEST_READS: reads,
        RUNNER_TEMP: runner,
        RUNNER_ENVIRONMENT: "github-hosted",
        GH_TOKEN: "SYNTHETIC-only",
        GITHUB_ACTIONS: "true",
        GITHUB_REF: href,
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_REPOSITORY: project,
        GITHUB_REPOSITORY_ID: String(repo.id),
        GITHUB_SHA: harnessSha,
        GITHUB_WORKFLOW_SHA: harnessSha,
        GITHUB_RUN_ID: String(lookup.runId),
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_RETENTION_DAYS: "14",
        PRODUCTION_TARGET_SHA: sourceSha,
        PRODUCTION_TARGET_RELEASE_ID: String(target.releaseId),
        PRODUCTION_TARGET_RUN_ID: String(target.releaseRunId),
        PRODUCTION_HARNESS_SHA: harnessSha,
        PRODUCTION_WORK_DIR: join(root, "work"),
        PRODUCTION_EVIDENCE_DIR: evidence,
      },
    },
  )
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /FAIL at production-trust: .*HTTP 418/)
  const observed = readFileSync(reads, "utf8").trim().split("\n")
  assert(observed.includes("/synthetic-step"))
  assert(observed.includes("/synthetic"))
  assert.equal(observed.at(-1), new URL(boundary).pathname)
  const [overlay] = readdirSync(runner)
  const bare = join(runner, overlay)
  assert.equal(git(bare, "rev-parse", "--is-bare-repository"), "true")
  assert.throws(() => git(bare, "rev-parse", "--verify", "HEAD"))
  assert.equal(git(bare, "cat-file", "-t", harnessSha), "commit")
  assert.equal(git(bare, "cat-file", "-t", sourceSha), "commit")
})
