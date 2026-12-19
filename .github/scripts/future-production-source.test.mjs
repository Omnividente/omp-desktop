import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { execFileSync as exec } from "node:child_process"
import {
  checkFutureSourceInventories as check,
  requireFutureSourceBinding as inspect,
  readPublicationOptIn,
} from "./future-production-source.mjs"

import {
  productionApprovalComment,
  requireFuturePublicationPreflight,
} from "./future-publication-preflight.mjs"

const id = (v) => v.repeat(40)
const B = { tag: "v901.0.1", sourceSha: id("b"), tagObjectSha: id("d"), releaseId: 321 }
const pins = {
  baseline: B,
  candidate: { tag: "v901.0.2", sourceSha: id("c") },
  harnessSha: id("a"),
}
const pin = ".github/production-acceptance/v901.0.2.json"
const data = Buffer.from(
  '{"base":{"releaseId":321,"sourceSha":"' +
    id("b") +
    '","tag":"v901.0.1","tagObjectSha":"' +
    id("d") +
    '"},"harnessSha":"' +
    id("a") +
    '","schema":1,"tag":"v901.0.2"}\n',
)
const hash = (b) => exec("git", ["hash-object", "--stdin"], { input: b }).toString().trim()
const row = (meta, name) => meta + "\t" + name + "\0"
const tree = (name, oid = id("1")) => row("040000 tree " + oid, name)
const file = (name, oid = id("2")) => row("100644 blob " + oid, name)
const a =
  tree(".github") +
  tree(".github/workflows") +
  file(".github/workflows/a") +
  tree("scripts") +
  file("scripts/xtermUtf8.mjs") +
  file("odd\t\n" + String.fromCharCode(255))
const plus = (body = data) => tree(".github/production-acceptance") + file(pin, hash(body))
const c = a.replace(tree(".github"), tree(".github", id("3"))) + plus()
const b = (s) => Buffer.from(s, "latin1")
const verify = (p = pins, h = a, cand = c, body = data) => check(p, b(h), b(cand), body)
test("canonical pin alone; previous version's pin can remain unchanged", () => {
  verify()
  const prev = file(".github/production-acceptance/v900.9.9.json")
  verify(pins, a + tree(".github/production-acceptance", id("4")) + prev, c + prev)
})
test("reject independent identity substitutions", () => {
  for (const p of [
    { ...pins, harnessSha: id("f") },
    { ...pins, harnessSha: pins.candidate.sourceSha },
    { ...pins, candidate: { ...pins.candidate, tag: "v901.0.1" } },
    { ...pins, candidate: { ...pins.candidate, tag: "v901.0.02" } },
    { ...pins, candidate: { ...pins.candidate, tag: "v901.0.2\n" } },
    { ...pins, candidate: { ...pins.candidate, sourceSha: "a".repeat(39) + "\n" } },
    ...Object.entries({
      tag: "v901.0.0",
      releaseId: 322,
      sourceSha: id("e"),
      tagObjectSha: id("f"),
    }).map(([k, v]) => ({ ...pins, baseline: { ...B, [k]: v } })),
    { ...pins, baseline: { ...B, releaseId: Number.MAX_SAFE_INTEGER + 1 } },
  ])
    assert.throws(() => verify(p), /Future source binding/)
})
test("reject hidden extra/missing paths, modes, object IDs, unsupported/empty trees and pin substitution", () => {
  const cases = [
    a,
    c + file("another"),
    c.replace(file("scripts/xtermUtf8.mjs"), ""),
    c.replace(file("scripts/xtermUtf8.mjs"), file("scripts/xtermUtf8.mjs", id("3"))),
    c.replace(file(".github/workflows/a"), row("100755 blob " + id("2"), ".github/workflows/a")),
    c.replace(file(pin, hash(data)), row("100755 blob " + hash(data), pin)),
    c.replace(file(pin, hash(data)), file(pin, id("f"))),
    c + tree("extra"),
    c + tree(".github/production-acceptance/empty"),
    c.replace(file(".github/workflows/a"), row("120000 blob " + id("2"), ".github/workflows/a")),
    c + row("160000 commit " + id("2"), "module"),
    c + file("odd\t\n" + String.fromCharCode(254)),
    c.replace(file(".github/workflows/a"), file(".github/workflows/b")),
    c + file("other/path"),
    c + file(".github/../path"),
    c + file(".github/workflows/a"),
    c.slice(0, -1),
  ]
  for (const candidate of cases)
    assert.throws(() => verify(pins, a, candidate), /Future source binding/)
  assert.throws(() => verify(pins, c, c), /Future source binding/)
})
test("reject noncanonical, duplicate, malformed, oversized and future-ID content with matching blob", () => {
  const text = data.toString()
  for (const v of [
    text.trim(),
    text.replace('"schema":1', '"schema":1,"schema":1'),
    text.replace('"schema":1', '"schema":1,"runId":34'),
    text.replace('"releaseId":321', '"releaseId":"321"'),
    text.replace('"schema":1', '"schema":2'),
    text + " ".repeat(4096),
    "{}",
  ]) {
    const wrong = Buffer.from(v)
    assert.throws(() => verify(pins, a, a + plus(wrong), wrong), /Future source binding/)
  }
})

test("real disposable Git object DB: only the canonical pin may change", () => {
  const dir = mkdtempSync(join(tmpdir(), "omp-future-binding-"))
  try {
    const env = {
      PATH: process.env.PATH,
      SYSTEMROOT: process.env.SYSTEMROOT,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(dir, "no-user-config"),
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    }
    const git = (args, input = "") =>
      exec("git", ["-C", dir, ...args], { env, input })
        .toString()
        .trim()
    git(["init", "--bare", "--quiet", "--object-format=sha1"])
    const blob = (bytes) => git(["hash-object", "-w", "--stdin"], bytes)
    const tree = (entries) =>
      git(
        ["mktree", "-z"],
        entries.map(([type, name, oid]) => type + " " + oid + "\t" + name + "\0").join(""),
      )
    const commit = (gitTree, msg) => git(["commit-tree", gitTree, "-m", msg])
    const oldFile = blob("note\n")
    const regular = "100644 blob",
      directory = "040000 tree"
    const gh = tree([[regular, "README", oldFile]])
    const h = commit(
      tree([
        [directory, ".github", gh],
        [regular, "tracked", oldFile],
      ]),
      "H",
    )
    const wanted = Buffer.from(
      data.toString().replace('"harnessSha":"' + id("a") + '"', '"harnessSha":"' + h + '"'),
    )
    const make = (body = wanted, mode = regular, extra = [], tracked = oldFile) => {
      const record = tree([[mode, "v901.0.2.json", blob(body)]])
      const config = tree([
        [regular, "README", oldFile],
        [directory, "production-acceptance", record],
      ])
      return commit(
        tree([[directory, ".github", config], [regular, "tracked", tracked], ...extra]),
        "C",
      )
    }
    const run = (c) =>
      inspect(dir, { ...pins, harnessSha: h, candidate: { ...pins.candidate, sourceSha: c } })
    run(make())
    assert.throws(
      () => run(make(wanted, regular, [], blob("changed tracked bytes\n"))),
      /another Git entry changed/,
    )
    assert.throws(
      () => run(make(Buffer.from(wanted.toString().replace('"schema":1', '"schema":2')))),
      /pin bytes differ/,
    )
    assert.throws(() => run(make(Buffer.alloc(5000, 32))), /pin size/)
    assert.throws(() => run(make(wanted, "100755 blob")), /wrong mode/)
    assert.throws(
      () => run(make(wanted, regular, [[directory, "extra", tree([])]])),
      /empty directory/,
    )
    assert.throws(
      () =>
        run(
          commit(
            tree([
              [directory, ".github", gh],
              [regular, "tracked", oldFile],
            ]),
            "no pin",
          ),
        ),
      /pin missing/,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("publication opt-in comes only from the canonical per-tag blob at exact tagged checkout", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "omp-publish-choice-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args) =>
    exec(
      "git",
      [
        "-C",
        dir,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "-c",
        `core.hooksPath=${join(dir, "no-hooks")}`,
        ...args,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim()
  git("init", "--quiet", "--object-format=sha1")
  git("commit", "--allow-empty", "--quiet", "-m", "H")
  const h = git("rev-parse", "HEAD")
  const want = data.toString().replace(id("a"), h)
  const record = join(dir, pin)
  mkdirSync(join(dir, ".github", "production-acceptance"), { recursive: true })
  writeFileSync(record, want)
  assert.equal(readPublicationOptIn(dir, pins.candidate.tag, h), null) // Uncommitted attack can't opt in.
  git("add", ".")
  git("commit", "--quiet", "-m", "C")
  const c = git("rev-parse", "HEAD")
  assert.equal(readPublicationOptIn(dir, "v0.11.6", c), null)
  assert.deepEqual(readPublicationOptIn(dir, pins.candidate.tag, c), JSON.parse(want))
  assert.throws(() => readPublicationOptIn(dir, pins.candidate.tag, h), /checkout differs/)
  writeFileSync(record, "{}")
  assert.deepEqual(readPublicationOptIn(dir, pins.candidate.tag, c), JSON.parse(want))
  writeFileSync(record, want.trim())
  git("add", record)
  git("commit", "--quiet", "-m", "Malformed C")
  assert.throws(
    () => readPublicationOptIn(dir, pins.candidate.tag, git("rev-parse", "HEAD")),
    /noncanonical/,
  )
})

function preflightFixture(t, extra = false) {
  const dir = mkdtempSync(join(tmpdir(), "omp-publish-preflight-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args) =>
    exec(
      "git",
      [
        "-C",
        dir,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "-c",
        `core.hooksPath=${join(dir, "no-hooks")}`,
        ...args,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim()
  git("init", "--quiet", "--object-format=sha1")
  mkdirSync(join(dir, ".github"))
  writeFileSync(join(dir, ".github", "README"), "same tracked H/C content\n")
  git("add", ".")
  git("commit", "--quiet", "-m", "reviewed H fixture")
  const h = git("rev-parse", "HEAD")
  mkdirSync(join(dir, ".github", "production-acceptance"))
  writeFileSync(join(dir, pin), data.toString().replace(id("a"), h))
  if (extra) writeFileSync(join(dir, ".github", "README"), "unapproved extra C difference\n")
  git("add", ".")
  git("commit", "--quiet", "-m", "tagged C fixture")
  const c = git("rev-parse", "HEAD")
  const repo = "Omnividente/omp-desktop"
  const path = `/repos/${repo}`
  const repoID = 746
  const ownerId = 212
  const runID = 856
  const tag = pins.candidate.tag
  const harnessRef = "refs/heads/frozen/acceptance"
  const workflow = ".github/workflows/release-artifacts.yml"
  const env = {
    PATH: process.env.PATH,
    RELEASE_TAG: tag,
    RELEASE_SHA: c,
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "push",
    RUNNER_ENVIRONMENT: "github-hosted",
    GITHUB_JOB: "prepare-release",
    GITHUB_REPOSITORY: repo,
    GITHUB_REPOSITORY_ID: String(repoID),
    GITHUB_RUN_ID: String(runID),
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_REF: `refs/tags/${tag}`,
    GITHUB_SHA: c,
    GITHUB_WORKFLOW_SHA: c,
    GITHUB_WORKFLOW_REF: `${repo}/${workflow}@refs/tags/${tag}`,
  }
  const owner = { id: ownerId, login: "Omnividente", type: "User" }
  const environment = { id: 19401832476, name: "production-release" }
  const approval = {
    state: "approved",
    user: { ...owner },
    environments: [{ ...environment }],
    comment: productionApprovalComment({
      tag,
      sourceSha: c,
      baseline: B,
      harnessRef,
      harnessSha: h,
    }),
  }
  const tagRef = (name, sha) => ({ ref: `refs/tags/${name}`, object: { sha, type: "tag" } })
  const tagObject = (name, sha, commit) => ({
    sha,
    tag: name,
    object: { sha: commit, type: "commit" },
    verification: { verified: true, reason: "valid" },
  })
  const requests = []
  const latest = {
    id: B.releaseId,
    tag_name: B.tag,
    target_commitish: "main",
    url: `https://api.github.com${path}/releases/${B.releaseId}`,
    published_at: "2026-12-19T13:45:00Z",
    immutable: true,
    draft: false,
    prerelease: false,
  }
  const run = {
    id: runID,
    run_attempt: 1,
    event: "push",
    head_sha: c,
    head_branch: tag,
    path: workflow,
    repository: { id: repoID, full_name: repo },
    head_repository: { id: repoID, full_name: repo },
  }
  const reviewsPath = `${path}/actions/runs/${runID}/approvals`
  const latestPath = `${path}/releases/latest`
  const candidateTagPath = `${path}/git/tags/${id("e")}`
  const harnessRefPath = `${path}/git/ref/heads/frozen/acceptance`
  const alternate = `${path}/git/ref/tags/frozen/acceptance`
  const approvals = [approval]
  const routes = new Map([
    [path, { id: repoID, full_name: repo, private: false, owner }],
    [`${path}/actions/runs/${runID}`, run],
    [reviewsPath, approvals],
    [latestPath, latest],
    [`${path}/git/ref/tags/${B.tag}`, tagRef(B.tag, B.tagObjectSha)],
    [`${path}/git/tags/${B.tagObjectSha}`, tagObject(B.tag, B.tagObjectSha, B.sourceSha)],
    [`${path}/git/ref/tags/${tag}`, tagRef(tag, id("e"))],
    [candidateTagPath, tagObject(tag, id("e"), c)],
    [harnessRefPath, { ref: harnessRef, object: { type: "commit", sha: h } }],
    [alternate, null],
    [
      `${path}/commits/${h}`,
      { sha: h, commit: { verification: { verified: true, reason: "valid" } } },
    ],
  ])
  const adapter = {
    async requestJson(route, options) {
      requests.push(route)
      assert(routes.has(route), "unbounded/unexpected provider route")
      assert.equal(options?.missingOK === true, route === alternate)
      return structuredClone(routes.get(route))
    },
    loadHarness(checkout, sha) {
      assert.equal(checkout, dir)
      assert.equal(sha, h)
      assert.equal(git("cat-file", "-t", h), "commit")
      requests.push("load exact H")
    },
  }
  return {
    dir,
    env,
    approval,
    approvals,
    run,
    latest,
    latestPath,
    candidateTagPath,
    harnessRefPath,
    alternate,
    reviewsPath,
    routes,
    requests,
    adapter,
    accept: (mode = "protected") =>
      requireFuturePublicationPreflight(
        dir,
        { ...env, GITHUB_JOB: mode === "source" ? "validate-tag" : env.GITHUB_JOB },
        mode,
        adapter,
      ),
  }
}

test("source proof succeeds before environment review, but cannot authorize a draft on its own", async (t) => {
  const f = preflightFixture(t)
  f.approvals.length = 0
  assert.equal(await f.accept("source"), true)
  assert(!f.requests.includes(f.reviewsPath))
  assert(!f.requests.includes(f.harnessRefPath))
  assert(f.requests.includes("load exact H"))
  f.requests.length = 0
  await assert.rejects(f.accept(), /missing exact protected/)
  assert.equal(f.requests.at(-1), f.reviewsPath)
})

test("one exact protected owner approval authorizes observed B/C/H and rejects a moved H on recheck", async (t) => {
  const f = preflightFixture(t)
  // GitHub returns the later publish, two-OS build and original draft approvals.
  const [production] = f.approval.environments
  f.approvals.unshift(
    { ...f.approval, comment: "" },
    { ...f.approval, comment: "", environments: [production, { ...production }] },
  )
  assert.equal(await f.accept(), true)
  assert.deepEqual(f.requests, [...f.routes.keys(), "load exact H"])
  f.routes.get(f.harnessRefPath).object.sha = id("f")
  f.requests.length = 0
  await assert.rejects(f.accept(), /does not resolve to H/)
  assert.equal(f.requests.at(-1), f.harnessRefPath)
})

test("missing per-tag pin blocks publication before any provider request", async (t) => {
  const f = preflightFixture(t)
  f.env.RELEASE_TAG = "v901.0.3" // No committed record in this exact tree.
  await assert.rejects(f.accept("source"), /missing committed production acceptance pin/)
  await assert.rejects(f.accept(), /missing committed production acceptance pin/)
  assert.equal(f.requests.length, 0)
})

for (const [label, change, reason, calls] of [
  [
    "same short name branch workflow",
    (f) => (f.env.GITHUB_WORKFLOW_REF = f.env.GITHUB_WORKFLOW_REF.replace("/tags/", "/heads/")),
    /workflow context/,
    0,
  ],
  ["unexpected workflow SHA", (f) => (f.env.GITHUB_WORKFLOW_SHA = id("f")), /workflow context/, 0],
  ["runner rerun", (f) => (f.env.GITHUB_RUN_ATTEMPT = "2"), /first run attempt/, 0],
  ["provider rerun", (f) => (f.run.run_attempt = 2), /first tagged publication run/, 2],
  [
    "spoofed reviewer login at another account ID",
    (f) => f.approval.user.id++,
    /ambiguous protected/,
    3,
  ],
  [
    "same environment name, other numeric ID",
    (f) => f.approval.environments[0].id++,
    /ambiguous protected/,
    3,
  ],
  [
    "matrix approval supplying the release authorization",
    (f) => f.approval.environments.push(f.approval.environments[0]),
    /ambiguous protected/,
    3,
  ],
  [
    "conflicting environment ID in a commentless matrix approval",
    (f) => {
      const [env] = f.approval.environments
      f.approvals.push({ ...f.approval, comment: "", environments: [env, { ...env, id: env.id + 1 }] })
    },
    /ambiguous protected/,
    3,
  ],
  [
    "actual rejection even with an approval",
    (f) => f.approvals.push({ ...f.approval, state: "rejected" }),
    /ambiguous protected/,
    3,
  ],
  [
    "duplicate exact comments",
    (f) => f.approvals.push(structuredClone(f.approval)),
    /duplicate protected/,
    3,
  ],
  ["extra whitespace in the comment", (f) => (f.approval.comment += "\n"), /noncanonical/, 3],
  [
    "approval for another C",
    (f) => (f.approval.comment = f.approval.comment.replace(f.env.RELEASE_SHA, id("f"))),
    /mismatched/,
    3,
  ],
  [
    "approval for another B",
    (f) => (f.approval.comment = f.approval.comment.replace(B.sourceSha, id("f"))),
    /mismatched/,
    3,
  ],
  [
    "approval for another H",
    (f) =>
      (f.approval.comment = f.approval.comment.replace(/( H=[^@]+@)[a-f0-9]{40}/, "$1" + id("f"))),
    /mismatched/,
    3,
  ],
  ["an ordinary comment", (f) => (f.approval.comment = "approved"), /mismatched/, 3],
  [
    "commentless approval from earlier run policy",
    (f) => (f.approval.comment = ""),
    /missing exact protected/,
    3,
  ],
  [
    "missing approval response",
    (f) => f.routes.set(f.reviewsPath, null),
    /missing or unbounded approval history/,
    3,
  ],
  ["stale B", (f) => f.latest.id++, /not the frozen immutable B/, 4],
  [
    "unsigned C tag",
    (f) => (f.routes.get(f.candidateTagPath).verification.verified = false),
    /verified signed release tag/,
    8,
  ],
  [
    "same short name in other namespace",
    (f) => f.routes.set(f.alternate, { ref: "refs/tags/frozen/acceptance" }),
    /other ref namespace/,
    10,
  ],
]) {
  test(`prepublication eligibility stops at ${label}`, async (t) => {
    const f = preflightFixture(t)
    change(f)
    await assert.rejects(f.accept(), reason)
    assert.equal(f.requests.length, calls)
  })
}

test("even real Git object access and matching trusted approval cannot excuse an extra C tree change", async (t) => {
  const f = preflightFixture(t, true)
  await assert.rejects(f.accept(), /another Git entry changed/)
  assert.equal(f.requests.at(-1), "load exact H")
})

test("production CLI authenticates only fixed GitHub GETs and refuses wrong approvals before loading H", (t) => {
  const f = preflightFixture(t)
  const rows = join(f.dir, "synthetic-routes.json")
  writeFileSync(rows, JSON.stringify(Object.fromEntries(f.routes)))
  const preload = join(f.dir, "deny-real-network.mjs")
  writeFileSync(
    preload,
    `
    import { readFileSync } from 'node:fs'
    const rows = JSON.parse(readFileSync(process.env.TEST_ROUTES))
    globalThis.fetch = async (url, opts) => {
      if (url.origin !== 'https://api.github.com' || !Object.hasOwn(rows,url.pathname) ||
        opts.method !== 'GET' || opts.redirect !== 'error' ||
        opts.headers.Authorization !== 'Bearer SYNTHETIC_GH_ONLY')
        throw Error('unauthorized test request')
      return rows[url.pathname] === null ? new Response(null,{status:404}) : Response.json(rows[url.pathname])
    }
  `,
  )
  const cli = fileURLToPath(new URL("./future-publication-preflight.mjs", import.meta.url))
  const run = () =>
    exec(process.execPath, ["--import", pathToFileURL(preload).href, cli, "--protected"], {
      cwd: f.dir,
      env: { ...f.env, TEST_ROUTES: rows, GH_TOKEN: "SYNTHETIC_GH_ONLY" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
  assert.doesNotThrow(run)
  f.approval.user.id++
  writeFileSync(rows, JSON.stringify(Object.fromEntries(f.routes)))
  assert.throws(run, { status: 1, stderr: /ambiguous protected environment approval/ })
})

test("protected preflight refuses a different verified C tag object for the same candidate commit", async (t) => {
  const f = preflightFixture(t)
  f.env.FUTURE_EXPECTED_C_TAG_OBJECT = id("e")
  assert.equal(await f.accept(), true)
  const ref = `/repos/Omnividente/omp-desktop/git/ref/tags/${f.env.RELEASE_TAG}`
  const successor = id("9")
  const successorPath = `/repos/Omnividente/omp-desktop/git/tags/${successor}`
  f.routes.get(ref).object.sha = successor
  f.routes.set(successorPath, { ...f.routes.get(f.candidateTagPath), sha: successor })
  f.requests.length = 0
  await assert.rejects(f.accept(), /pinned signed tag object differs/)
  assert.equal(f.requests.at(-1), ref)
  assert(!f.requests.includes(successorPath))
})
