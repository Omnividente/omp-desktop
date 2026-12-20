import assert from "node:assert/strict"
import test from "node:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { github, incidents, main, notify, report } from "./ci-health.mjs"

const now = Date.parse("2026-12-20T08:00:00Z")
const repo = "Omnividente/omp-desktop"
function run(id, conclusion, overrides = {}) {
  return {
    id, conclusion, status: "completed", path: ".github/workflows/pr.yml", workflow_id: 9,
    head_branch: "main", head_repository: { full_name: repo }, event: "push", run_attempt: 1,
    created_at: "2026-12-19T12:00:00Z", run_started_at: "2026-12-19T12:00:01Z",
    updated_at: "2026-12-19T12:01:01Z", ...overrides,
  }
}
const bad = [run(11, "failure"), run(10, "timed_out")]
const response = (data, more = false) => Response.json(data, {
  headers: more ? { Link: '<https://other.invalid/>; rel="next"' } : {},
})

function fixture(handler, checks = []) {
  return github("test", async (url, options) => {
    const root = `https://api.github.com/repos/${repo}/`
    assert.ok(url.startsWith(root))
    assert.equal(options.redirect, "error")
    const path = url.slice(root.length)
    if (path.startsWith("actions/workflows/")) {
      assert.equal(options.method, "GET")
      return response({ workflow_runs: path.includes("/pr.yml/") ? checks : [] })
    }
    return handler(path, options)
  })
}

test("only independent, consecutive completed main failures qualify", async () => {
  for (const change of [{ id: 11 }, { conclusion: "success" }, { conclusion: "cancelled" },
    { status: "in_progress" }, { event: "pull_request" }, { head_branch: "dot/test" },
    { head_repository: { full_name: "fork/project" } }, { path: ".github/workflows/native-smoke.yml" },
    { created_at: "2026-11-01T00:00:00Z" }, { workflow_id: 12 }]) {
    const api = fixture(assert.fail, [bad[0], { ...bad[1], ...change }])
    assert.deepEqual(await incidents(api, now), [])
  }
  assert.deepEqual(await incidents(fixture(assert.fail, bad), now), [{ name: "pr", ids: [11, 10] }])
})

test("a successful post-publication run clears earlier scheduled failures", async () => {
  const release = { path: ".github/workflows/release-health.yml", event: "schedule" }
  const history = [run(13, "success", { ...release, event: "workflow_dispatch" }),
    run(11, "failure", { ...release, event: "workflow_run" }), run(10, "failure", release)]
  const api = github("test", async (url) => {
    if (!url.includes("/release-health.yml/")) return response({ workflow_runs: [] })
    const event = new URL(url).searchParams.get("event")
    return response({ workflow_runs: history.filter((r) => !event || r.event === event).slice(0, 2) })
  })
  assert.deepEqual(await incidents(api, now), [{ name: "release-health", ids: [11, 10] }])
  history.unshift(run(12, "success", { ...release, event: "workflow_run" }))
  assert.deepEqual(await incidents(api, now), [])
})

test("issue deduplication ignores impostors, reads later pages, respects closure and allows new incidents", async () => {
  const issues = []
  const handler = (path, options) => {
    if (path.startsWith("issues?")) {
      if (path.endsWith("page=1")) return response([{ user: { login: "attacker" }, state: "open", body: "<!-- ci-health:pr:main -->" }], true)
      return response(issues)
    }
    assert.equal(path, "issues")
    assert.equal(options.method, "POST")
    issues.push({ ...JSON.parse(options.body), user: { login: "github-actions[bot]" }, state: "open" })
    return response({})
  }
  const next = [run(12, "failure"), bad[0]]
  await notify(fixture(handler, bad), now)
  await notify(fixture(handler, next), now)
  assert.equal(issues.length, 1)
  assert.match(issues[0].body, /actions\/runs\/11/)
  issues[0].state = "closed"
  await notify(fixture(handler, bad), now)
  assert.equal(issues.length, 1)
  await notify(fixture(handler, next), now)
  assert.equal(issues.length, 2)
})

test("unknown issue history never authorizes a duplicate", async () => {
  const api = fixture((_path, options) => {
    assert.equal(options.method, "GET")
    return response([], true)
  }, bad)
  await assert.rejects(notify(api, now), /uniqueness/)
})

const malicious = "x\n::error::@everyone [link](https://other.invalid)"
function release(tag_name, size, prerelease = false) {
  return { tag_name, prerelease, published_at: "2026-12-12T00:00:00Z", assets: [
    { name: "app.msi", size, state: "uploaded" }, { name: "app.msi.sig", size: 3, state: "uploaded" },
  ] }
}
function resources(path) {
  if (path.startsWith("releases?")) return response([release(malicious, 10, true), release("v2.0.0", 300), release("v1.0.0", 200)])
  if (path === "releases/latest") return response(release(malicious, 500))
  if (path === "actions/cache/usage") return new Response(malicious, { status: 403 })
  if (path.startsWith("actions/artifacts?")) return response({ artifacts: [
    { id: 1, expired: true, size_in_bytes: 4096 }, { id: 2, expired: false, size_in_bytes: 1048576 },
  ] })
  assert.fail(path)
}

test("read-only report distinguishes reruns, failures, native steps, storage and Stable deltas without interpolating metadata", async () => {
  const api = fixture((path, options) => {
    assert.equal(options.method, "GET")
    if (path.startsWith("actions/runs?")) {
      return path.endsWith("page=1") ? response({ workflow_runs: [run(7, "success", { run_attempt: 2 }),
        run(6, "cancelled"), run(5, "failure"), run(4, "success", { run_attempt: 2 })] }, true)
        : response({ workflow_runs: [run(3, "success", { path: ".github/workflows/native-smoke.yml@refs/heads/main",
          display_title: `Native Markdown · main @ ${"a".repeat(40)} (both)` }), run(2, "skipped", { path: malicious })] })
    }
    if (path.endsWith("/attempts/1")) return response({ conclusion: path.includes("/7/") ? "failure" : "cancelled" })
    if (path.includes("/jobs?filter=all")) return response({ jobs: path.includes("/3/") ? [{
      started_at: "2026-12-19T12:00:00Z", completed_at: "2026-12-19T12:01:30Z", steps: [
        { name: "Exercise actual Desktop", conclusion: "success" },
        { name: "Compare native screenshots", conclusion: "failure" }, { name: malicious },
      ],
    }] : [] })
    return resources(path)
  }, bad)
  const markdown = await report(api, now, await incidents(api, now))
  assert.match(markdown, /pr on main: .*runs\/11.*runs\/10/)
  assert.doesNotMatch(markdown, /other\.invalid|::error::|@everyone/)
  assert.ok(markdown.includes("All | 3 | 1 | 1 | 1 | 75.0% | 2 | 60 | 60 | 2"))
  assert.match(markdown, /Checked 2\/2.*actions\/runs\/7/)
  assert.doesNotMatch(markdown, /actions\/runs\/4/)
  assert.ok(markdown.includes("Compare native screenshots | 0 | 1"))
  assert.match(markdown, /native-smoke \| 1/)
  assert.match(markdown, /actions\/runs\/3\): Markdown/)
  assert.match(markdown, /runner minutes: 1\.5/)
  assert.match(markdown, /\.msi .*50\.00%/)
  assert.match(markdown, /Unexpired artifacts: 1, 1\.00 MiB/)
  assert.match(markdown, /Caches unavailable/)
})

test("only consecutive scheduled native main failures trigger an alert, regardless of dot dispatches", async () => {
  const path = ".github/workflows/native-smoke.yml"
  const history = [run(14, "failure", { path, event: "workflow_dispatch" }),
    run(13, "failure", { path: `${path}@refs/heads/main`, event: "schedule" }),
    run(12, "success", { path, event: "workflow_dispatch" }),
    run(11, "failure", { path: `${path}@main`, event: "schedule" })]
  const api = github("test", async (url) => {
    if (!url.includes("/native-smoke.yml/")) return response({ workflow_runs: [] })
    const event = new URL(url).searchParams.get("event")
    return response({ workflow_runs: history.filter((r) => !event || r.event === event).slice(0, 2) })
  })
  assert.deepEqual(await incidents(api, now), [{ name: "native-smoke", ids: [13, 11] }])
  for (const change of [{ event: "workflow_dispatch" }, { conclusion: "success" }, { head_branch: "dot/test" },
    { path: `${path}@refs/tags/main` }, { path: `${path}@refs/heads/dot/test` }]) {
    history[1] = run(13, "failure", { path, event: "schedule", ...change })
    assert.deepEqual(await incidents(api, now), [])
  }
})

test("optional transport failures preserve alerts, overlapping artifact pages count each ID once", async () => {
  const api = fixture((path) => {
    if (path.startsWith("actions/runs?")) return response({ workflow_runs: [run(40, "failure", {
      path: ".github/workflows/native-smoke.yml@main", display_title: malicious,
    })] })
    if (path.startsWith("actions/artifacts?")) return response({ artifacts: [
      { id: 10, expired: false, size_in_bytes: 1048576 },
    ] }, path.endsWith("page=1"))
    if (path === "actions/cache/usage") throw new DOMException(malicious, "TimeoutError")
    if (path.includes("/jobs?")) throw new TypeError(malicious)
    if (path.startsWith("releases?")) throw new TypeError(malicious)
    return resources(path)
  }, bad)
  const markdown = await report(api, now, await incidents(api, now))
  assert.match(markdown, /pr on main: .*runs\/11.*runs\/10/)
  assert.match(markdown, /Unexpired artifacts: 1, 1\.00 MiB \(partial\)/)
  assert.match(markdown, /Caches unavailable/)
  assert.match(markdown, /Release history unavailable/)
  assert.match(markdown, /actions\/runs\/40\): unknown/)
  assert.doesNotMatch(markdown, /::error::|@everyone/)
})

test("truncation, missing samples and exhausted budgets are explicit", async () => {
  const api = fixture((path) => {
    if (path.startsWith("actions/runs?")) {
      const page = Number(new URLSearchParams(path.split("?")[1]).get("page"))
      return response({ workflow_runs: Array.from({ length: 100 }, (_, i) => run(page * 100 + i, "success")) }, true)
    }
    if (path.includes("/jobs?")) return response({ jobs: [] })
    return resources(path)
  })
  const markdown = await report(api, now, await incidents(api, now))
  assert.match(markdown, /partial history/)
  assert.match(markdown, /runner minutes: n\/a/)
  assert.match(markdown, /in \d{3}\/1000 completed runs/)
  assert.ok(api.count <= 160)
  assert.ok(markdown.length < 32768)
})

test("a confirmed incident survives history, quota, file and summary failures; notification rechecks live state", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ci-health-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const env = {
    GH_TOKEN: "test", GITHUB_REPOSITORY: repo, GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "schedule",
    GITHUB_WORKFLOW_REF: `${repo}/.github/workflows/ci-health.yml@refs/heads/main`,
    RUNNER_TEMP: dir, GITHUB_OUTPUT: join(dir, "outputs"), GITHUB_STEP_SUMMARY: join(dir, "summary"),
  }
  const issues = []
  let latest = bad
  const detect = async (url, options) => {
    assert.equal(options.method, "GET")
    assert.match(url, /actions\/workflows\//)
    return response({ workflow_runs: url.includes("/pr.yml/") ? latest : [] })
  }
  await main("--detect", env, detect, now)
  const output = await readFile(env.GITHUB_OUTPUT, "utf8")
  assert.match(output, /^incidents=true\n/)
  env.CI_HEALTH_SNAPSHOT = output.match(/^snapshot=(.+)$/m)[1]
  const history = async (url) => {
    const path = url.split(`${repo}/`)[1]
    return path.startsWith("actions/runs?") ? response({ workflow_runs: [] }) : resources(path)
  }
  const weekly = (request, patch = {}) => main("--report", { ...env, ...patch }, request, now + 60_000)
  await assert.rejects(weekly(async () => new Response(null, { status: 503 })), /HTTP 503/)
  await assert.rejects(weekly(async () => { throw new DOMException("timeout", "TimeoutError") }), /unavailable/)
  await assert.rejects(weekly(async () => new Response("broken")), /unavailable/)
  await assert.rejects(weekly(async () => new Response(null, { status: 429 })), /HTTP 429/)
  await assert.rejects(weekly(history, { RUNNER_TEMP: join(dir, "absent") }), { code: "ENOENT" })
  await assert.rejects(weekly(history, { GITHUB_STEP_SUMMARY: join(dir, "absent", "summary") }), { code: "ENOENT" })
  await weekly(history)
  assert.match(await readFile(env.GITHUB_STEP_SUMMARY, "utf8"), /pr on main: .*runs\/11.*runs\/10/)
  assert.equal(await readFile(env.GITHUB_OUTPUT, "utf8"), output)
  const notifyRequest = async (url, options) => {
    if (url.includes("actions/workflows/")) return detect(url, options)
    if (url.includes("issues?")) return response(issues)
    assert.equal(options.method, "POST")
    issues.push({ ...JSON.parse(options.body), user: { login: "github-actions[bot]" }, state: "open" })
    return response({})
  }
  latest = [run(12, "success"), bad[0]]
  await main("--notify", env, notifyRequest, now)
  assert.deepEqual(issues, [])
  latest = bad
  let remaining = 12
  await main("--notify", env, async (...args) => {
    const reply = await notifyRequest(...args)
    reply.headers.set("x-ratelimit-remaining", String(--remaining))
    return reply
  }, now)
  assert.equal(remaining, 5)
  await main("--notify", env, notifyRequest, now)
  assert.equal(issues.length, 1)
  assert.match(issues[0].body, /runs\/11.*runs\/10/)
})

test("failed detection cannot authorize notification and invalid snapshots cannot enter the summary", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ci-health-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const env = {
    GH_TOKEN: "test", GITHUB_REPOSITORY: repo, GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_WORKFLOW_REF: `${repo}/.github/workflows/ci-health.yml@refs/heads/main`, GITHUB_OUTPUT: join(dir, "outputs"),
  }
  await assert.rejects(main("--detect", env, async () => new Response(null, { status: 503 }), now), /HTTP 503/)
  await assert.rejects(readFile(env.GITHUB_OUTPUT), { code: "ENOENT" })
  await main("--detect", env, async () => response({ workflow_runs: [] }), now)
  assert.match(await readFile(env.GITHUB_OUTPUT, "utf8"), /^incidents=false\n/)
  const snapshot = { now, count: 5, alerts: [{ name: malicious, ids: [11, 10] }] }
  const weekly = () => main("--report", { ...env, CI_HEALTH_SNAPSHOT: JSON.stringify(snapshot) }, assert.fail, now)
  await assert.rejects(weekly(), /Invalid incident snapshot/)
  snapshot.alerts = []
  snapshot.count = 160
  await assert.rejects(weekly(), /API budget exhausted/)
  await assert.rejects(main("--notify", { ...env, GITHUB_REF: "refs/heads/other" }, assert.fail, now), /Untrusted/)
})
