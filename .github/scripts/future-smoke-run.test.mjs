import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import {
  admitFutureSmoke,
  diagnosticFloorBytes,
  futureSmokeEvidence,
  productionReceiptDays,
  productionSmokeIdentity,
} from "./future-smoke-run.mjs"
import {
  bindFutureProbeBinary,
  stageFutureProbe,
  verifyFutureProbeBinary,
  verifyFutureProbeSource,
} from "./future-smoke-probe.mjs"

const project = "Omnividente/omp-desktop"
const install = ".github/workflows/production-install-smoke.yml"
const updater = ".github/workflows/production-updater-smoke.yml"
const tag = "v23.4.6"
const b = {
  releaseId: 456,
  sourceSha: "1".repeat(40),
  tag: "v23.4.5",
  tagObjectSha: "2".repeat(40),
}

async function fixture(t, { addExtra = false, changePin = false } = {}) {
  const repository = await mkdtemp(join(tmpdir(), "omp-smoke-test-"))
  t.after(() => rm(repository, { recursive: true, force: true }))
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Smoke Fixture",
        "-c",
        "user.email=synthetic@invalid.test",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: repository, encoding: "utf8" },
    ).trim()
  git("init", "--quiet")
  await mkdir(join(repository, ".github"))
  await writeFile(join(repository, ".github", "same"), "unchanged\n")
  await writeFile(join(repository, ".gitignore"), "/src-tauri/target/\n")
  await mkdir(join(repository, "src-tauri", "src"), { recursive: true })
  await writeFile(
    join(repository, "src-tauri", "src", "updater_e2e.rs"),
    await readFile(new URL("../../src-tauri/src/updater_e2e.rs", import.meta.url)),
  )
  git("add", ".")
  git("commit", "--quiet", "-m", "synthetic H")
  const h = git("rev-parse", "HEAD")
  await mkdir(join(repository, ".github", "production-acceptance"))
  const pin = { base: { ...b }, harnessSha: h, schema: 1, tag }
  if (changePin) pin.base.releaseId += 1
  await writeFile(
    join(repository, ".github", "production-acceptance", tag + ".json"),
    JSON.stringify(pin) + "\n",
  )
  if (addExtra) await writeFile(join(repository, "extra"), "unapproved\n")
  git("add", ".")
  git("commit", "--quiet", "-m", "synthetic C")
  const commit = git("rev-parse", "HEAD")
  const ref = "refs/heads/synthetic-harness"
  const env = {
    GITHUB_ACTIONS: "true",
    GITHUB_REPOSITORY: project,
    GITHUB_REPOSITORY_ID: "112",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    RUNNER_ENVIRONMENT: "github-hosted",
    RUNNER_OS: "Linux",
    GITHUB_JOB: "linux-production-install",
    GITHUB_REF: ref,
    GITHUB_WORKFLOW_REF: project + "/" + install + "@" + ref,
    GITHUB_SHA: h,
    GITHUB_WORKFLOW_SHA: h,
    PRODUCTION_HARNESS_SHA: h,
    PRODUCTION_TARGET_SHA: commit,
    PRODUCTION_TARGET_RELEASE_ID: "777",
    PRODUCTION_TARGET_RUN_ID: "799",
    GITHUB_RUN_ID: "981",
    GITHUB_RUN_ATTEMPT: "2",
  }
  const authorization = {
    repositoryId: 112,
    workflowPath: install,
    runId: 981,
    runAttempt: 2,
    harnessRef: ref,
    harnessSha: h,
    baseline: b,
    candidate: {
      tag,
      releaseId: 777,
      sourceSha: commit,
      tagObjectSha: "3".repeat(40),
      buildRunId: 799,
    },
  }
  return { repository, env, authorization }
}

test("only an independent reader plus exact H -> C pin yields usable published identifiers", async (t) => {
  const { repository, env, authorization } = await fixture(t)
  const a = await admitFutureSmoke(repository, tag, env, async (request) => {
    assert.deepEqual(request, {
      repositoryId: 112,
      workflowPath: install,
      runId: 981,
      runAttempt: 2,
    })
    return authorization
  })
  assert.equal(a.base.version, "23.4.5")
  assert.equal(a.target.version, "23.4.6")
  assert.equal(a.target.tagObjectSha, "3".repeat(40))
  assert.equal(productionReceiptDays(undefined, undefined), 3)
  assert.equal(productionReceiptDays(a, "7"), 7)
  assert.equal(productionReceiptDays(a, "30"), 30)
  assert.equal(productionReceiptDays(a, "180"), 90)
  assert.throws(() => productionReceiptDays(a, "0"), /cap/)
  await assert.rejects(() => admitFutureSmoke(repository, tag, env), /protected acceptance adapter/)
  await assert.rejects(
    () => admitFutureSmoke(repository, tag, env, () => ({ ...authorization, runAttempt: 1 })),
    /does not match/,
  )
  await assert.rejects(
    () =>
      admitFutureSmoke(
        repository,
        tag,
        { ...env, GITHUB_REF: "synthetic-harness" },
        () => authorization,
      ),
    /fully qualified/,
  )
  await assert.rejects(
    () =>
      admitFutureSmoke(
        repository,
        tag,
        { ...env, PRODUCTION_TARGET_RELEASE_ID: "778" },
        () => authorization,
      ),
    /does not match/,
  )
  await assert.rejects(
    () =>
      admitFutureSmoke(
        repository,
        tag,
        { ...env, GITHUB_WORKFLOW_SHA: authorization.candidate.sourceSha },
        () => authorization,
      ),
    /exact hosted/,
  )

  assert.equal((await productionSmokeIdentity(repository, {})).target.version, "0.11.3")
  const bytes = `${JSON.stringify(a, null, 2)}\n`
  const future = {
    ...env,
    RUNNER_TEMP: repository,
    PRODUCTION_SMOKE_FORMAT: "future-v2",
    PRODUCTION_SMOKE_ADMISSION_SHA256: createHash("sha256").update(bytes).digest("hex"),
  }
  const evidence = join(repository, "production-appimage-981-2", "evidence")
  const file = join(evidence, futureSmokeEvidence)
  await mkdir(evidence, { recursive: true })
  await assert.rejects(() => productionSmokeIdentity(evidence, future), /ENOENT/)
  await mkdir(file)
  await assert.rejects(() => productionSmokeIdentity(evidence, future), /Non-regular|EPERM|EISDIR/)
  await rm(file, { recursive: true })
  await writeFile(file, bytes)
  assert.deepEqual(await productionSmokeIdentity(evidence, future), a)
  await assert.rejects(
    () =>
      productionSmokeIdentity(evidence, {
        ...future,
        PRODUCTION_SMOKE_ADMISSION_SHA256: "0".repeat(64),
      }),
    /acquisition handoff digest mismatch/,
  )
  await assert.rejects(
    () => productionSmokeIdentity(evidence, { ...future, PRODUCTION_SMOKE_ADMISSION_SHA256: "" }),
    /missing acquisition handoff digest/,
  )
  await assert.rejects(
    () => productionSmokeIdentity(repository, future),
    /unowned runner evidence directory/,
  )
  await writeFile(file, bytes + " ")
  await assert.rejects(
    () => productionSmokeIdentity(evidence, future),
    /acquisition handoff digest mismatch/,
  )
  const wrongAttempt = join(repository, "production-appimage-981-3", "evidence")
  await mkdir(wrongAttempt, { recursive: true })
  await writeFile(join(wrongAttempt, futureSmokeEvidence), bytes)
  await assert.rejects(
    () => productionSmokeIdentity(wrongAttempt, { ...future, GITHUB_RUN_ATTEMPT: "3" }),
    /different workflow/,
  )
})

test("candidate cannot add another path, choose a different B, or backdate the probe", async (t) => {
  for (const [options, match] of [
    [{ addExtra: true }, /another Git entry added/],
    [{ changePin: true }, /pin bytes differ/],
  ]) {
    const { repository, env, authorization } = await fixture(t, options)
    await assert.rejects(() => admitFutureSmoke(repository, tag, env, () => authorization), match)
  }
  const { repository, env, authorization } = await fixture(t)
  await assert.rejects(
    () =>
      admitFutureSmoke(repository, tag, env, () => ({
        ...authorization,
        baseline: { ...b, tag: "v23.4.7" },
      })),
    /non-advancing/,
  )
})

test("only the runner-admitted updater role can translate one literal in the exact diagnostic-only Rust template", async (t) => {
  const { repository, env, authorization } = await fixture(t)
  const a = await admitFutureSmoke(
    repository,
    tag,
    {
      ...env,
      GITHUB_JOB: "production-broker",
      GITHUB_WORKFLOW_REF: project + "/" + updater + "@" + env.GITHUB_REF,
    },
    () => ({ ...authorization, workflowPath: updater }),
  )
  const source = await readFile(new URL("../../src-tauri/src/updater_e2e.rs", import.meta.url))
  const changed = diagnosticFloorBytes(source, a)
  assert.notDeepEqual(changed, source)
  assert.deepEqual(
    Buffer.from(
      changed
        .toString()
        .replace(
          'const PRODUCTION_PROBE_VERSION: &str = "23.4.5";',
          'const PRODUCTION_PROBE_VERSION: &str = "0.11.2";',
        ),
    ),
    source,
  )
  const windowsBytes = Buffer.from(source.toString().replaceAll("\n", "\r\n"))
  assert.deepEqual(
    diagnosticFloorBytes(windowsBytes, a),
    Buffer.from(changed.toString().replaceAll("\n", "\r\n")),
  )
  assert.throws(
    () => diagnosticFloorBytes(Buffer.concat([source, Buffer.from(" ")]), a),
    /unexpected Rust/,
  )
  assert.throws(() => diagnosticFloorBytes(source, { ...a }), /unadmitted/)
  const normal = await admitFutureSmoke(repository, tag, env, () => authorization)
  assert.throws(() => diagnosticFloorBytes(source, normal), /unadmitted/)
})

test("stage and prove one exact isolated PROBE copy, leaving both pinned sources untouched", async (t) => {
  const { repository, env, authorization } = await fixture(t)
  const temp = await mkdtemp(join(tmpdir(), "omp-smoke-probe-"))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const old = process.env.RUNNER_TEMP
  process.env.RUNNER_TEMP = temp
  t.after(() => {
    if (old === undefined) delete process.env.RUNNER_TEMP
    else process.env.RUNNER_TEMP = old
  })
  const a = await admitFutureSmoke(
    repository,
    tag,
    {
      ...env,
      GITHUB_JOB: "production-broker",
      GITHUB_WORKFLOW_REF: project + "/" + updater + "@" + env.GITHUB_REF,
    },
    () => ({ ...authorization, workflowPath: updater }),
  )
  const harness = join(temp, "harness")
  execFileSync("git", ["clone", "--quiet", "--no-checkout", "--", repository, harness])
  execFileSync("git", ["-C", harness, "checkout", "--quiet", "--detach", a.harnessSha])
  const evidence = join(temp, "job", "evidence")
  await mkdir(evidence, { recursive: true })
  const source = join(harness, "src-tauri", "src", "updater_e2e.rs")
  const normal = await readFile(source)
  await assert.rejects(() => stageFutureProbe(harness, evidence, { ...a }), /unadmitted/)
  const build = await stageFutureProbe(harness, evidence, a)
  assert.equal(build, join(temp, "job", "diagnostic-source"))
  assert.deepEqual(await readFile(source), normal)
  assert.equal(
    execFileSync("git", ["-C", harness, "status", "--porcelain"], { encoding: "utf8" }),
    "",
  )
  assert.equal(
    execFileSync("git", ["-C", repository, "status", "--porcelain"], { encoding: "utf8" }),
    "",
  )
  assert.equal((await verifyFutureProbeSource(harness, evidence, a)).root, build)
  const output = join(
    build,
    "src-tauri",
    "target",
    "release",
    ...(process.platform === "win32"
      ? ["omp-desktop.exe"]
      : ["bundle", "appimage", "probe.AppImage"]),
  )
  await mkdir(join(output, ".."), { recursive: true })
  await writeFile(output, "bounded synthetic test bytes, never execute\n")
  const binary = await bindFutureProbeBinary(harness, evidence, a)
  assert.deepEqual(await verifyFutureProbeBinary(harness, evidence, a, output), binary)
  await assert.rejects(
    () => verifyFutureProbeBinary(harness, evidence, a, join(temp, "some-hop")),
    /reviewed build/,
  )
  await writeFile(output, "different")
  await assert.rejects(
    () => verifyFutureProbeBinary(harness, evidence, a, output),
    /reviewed build/,
  )
  await writeFile(join(build, ".github", "same"), "changed recipe\n")
  await assert.rejects(
    () => verifyFutureProbeSource(harness, evidence, a),
    /another diagnostic build input/,
  )
  await assert.rejects(() => stageFutureProbe(harness, evidence, a), /EEXIST/)
})
