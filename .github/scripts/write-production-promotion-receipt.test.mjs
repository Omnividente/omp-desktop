import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtemp, mkdir, realpath, readFile, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { readBoundedRunnerFile } from "./read-bounded-runner-file.mjs"
import {
  assertFutureProductionEvidenceBindings,
  assertProductionEvidenceBindings,
} from "./production-evidence-bindings.mjs"
import {
  productionReceipt,
  uploadRecord,
  writeProductionReceipt,
} from "./write-production-promotion-receipt.mjs"

const project = "Omnividente/omp-desktop"
const sha = (n, length) => n.toString(16).padStart(length, "0")
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex")
const roles = [
  ["windows-production-install", "Windows", "clean", "production-normal-nsis-clean-startup"],
  ["windows-production-install", "Windows", "upgrade", "production-normal-nsis-upgrade-state"],
  ["linux-production-install", "Linux", null, "production-normal-appimage-replacement-state"],
  ["production-broker", "Windows", null, "production-trust-new-broker-win32"],
  ["production-broker", "Linux", null, "production-trust-new-broker-linux"],
]

function assetsFor(version, n) {
  return [
    `OMP.Desktop_${version}_amd64.AppImage`,
    `OMP.Desktop_${version}_x64-setup.exe`,
    "latest.json",
    "release-assets-manifest.json",
  ].map((name, i) => ({ name, id: n * 100 + i, bytes: 42, sha256: sha(n * 100 + i, 64) }))
}

function release(n, prerelease) {
  const version = `1.0.${n}`
  const assets = assetsFor(version, n)
  const commit = sha(n, 40)
  const tag = `v${version}`
  const tagObjectSha = sha(n + 10, 40)
  return {
    entry: {
      tag,
      version,
      commit,
      tagObjectSha,
      releaseId: n,
      assets,
      assetsDir: "/private/test/path",
      windowsInstaller: { sha256: assets[1].sha256, path: "/private/normal-installer" },
      linuxAppImage: { sha256: assets[0].sha256, path: "/private/AppImage" },
    },
    snapshot: {
      release: {
        tag_name: tag,
        id: n,
        draft: false,
        immutable: true,
        prerelease,
        assets: assets.map(({ name, id, bytes, sha256 }) => ({
          name,
          id,
          size: bytes,
          digest: `sha256:${sha256}`,
        })),
      },
      tag: {
        sha: tagObjectSha,
        tag,
        object: { type: "commit", sha: commit },
        verification: { verified: true, reason: "valid" },
      },
    },
  }
}

function fixture(index) {
  const [jobKey, os, scenario, role] = roles[index]
  const updater = jobKey === "production-broker"
  const windowsNormal = jobKey === "windows-production-install"
  const runId = updater ? 201 : 200
  const base = release(1, false)
  const target = release(2, true)
  const harnessSha = sha(3, 40)
  const buildId = 99
  const buildAttempt = 3
  const workflowPath = `.github/workflows/production-${updater ? "updater" : "install"}-smoke.yml`
  const env = {
    GITHUB_JOB: jobKey,
    RUNNER_OS: os,
    PRODUCTION_SCENARIO: scenario,
    GITHUB_ACTIONS: "true",
    GITHUB_REPOSITORY: project,
    GITHUB_EVENT_NAME: "workflow_dispatch",
    RUNNER_ENVIRONMENT: "github-hosted",
    GITHUB_REF: "refs/heads/reviewed-harness",
    GITHUB_WORKFLOW_REF: `${project}/${workflowPath}@refs/heads/reviewed-harness`,
    GITHUB_WORKFLOW_SHA: harnessSha,
    GITHUB_SHA: harnessSha,
    PRODUCTION_HARNESS_SHA: harnessSha,
    PRODUCTION_TARGET_SHA: target.entry.commit,
    PRODUCTION_TARGET_RELEASE_ID: "2",
    PRODUCTION_TARGET_RUN_ID: String(buildId),
    GITHUB_RUN_ID: String(runId),
    GITHUB_RUN_ATTEMPT: "2",
  }
  const exact = {
    tag: target.entry.tag,
    version: target.entry.version,
    commit: target.entry.commit,
    releaseId: 2,
    releaseRunId: buildId,
  }
  const receipt = { repository: project, base: base.entry, target: { ...target.entry, ...exact } }
  const frozen = {
    repository: project,
    base: base.snapshot,
    target: target.snapshot,
    run: {
      id: buildId,
      path: ".github/workflows/release-artifacts.yml",
      event: "push",
      head_sha: target.entry.commit,
      head_branch: target.entry.tag,
      status: "completed",
      conclusion: "success",
      repository: { full_name: project },
      head_repository: { full_name: project },
      run_attempt: buildAttempt,
    },
    latest: { id: 1, tag: base.entry.tag, immutable: true },
  }
  const acquisition = {
    result: "PASS",
    repository: project,
    target: exact,
    summaries: Object.fromEntries(
      [
        ["base", base],
        ["target", target],
      ].map(([role, item]) => [role, { manifest: { sha256: item.entry.assets.at(-1).sha256 } }]),
    ),
  }
  const recheck = { result: "PASS", repository: project, target: exact }
  const identities = {
    base: { commit: base.entry.commit, releaseId: 1 },
    target: { commit: target.entry.commit, releaseId: 2, runId: buildId },
    harness: harnessSha,
  }
  const native = {
    status: "PASS",
    stage: "complete",
    gate: role,
    receiptSha256: hash(JSON.stringify(receipt)),
  }
  if (windowsNormal) {
    native.releaseIdentity = identities
    native.harnessIdentity = { commit: harnessSha }
    native.installers = [
      ...(scenario === "upgrade"
        ? [{ label: "base", sha256: base.entry.windowsInstaller.sha256 }]
        : []),
      { label: "target", sha256: target.entry.windowsInstaller.sha256 },
    ]
  } else native.identities = identities
  if (index === 2)
    native.normalReplacement = {
      beforeSha256: base.entry.linuxAppImage.sha256,
      afterSha256: target.entry.linuxAppImage.sha256,
    }
  if (updater) {
    const installed = os === "Windows" ? sha(123, 64) : target.entry.linuxAppImage.sha256
    if (os === "Windows") {
      native.referenceTarget = {
        sha256: installed,
        installerSha256: target.entry.windowsInstaller.sha256,
      }
      native.sdkInstaller = { sha256: target.entry.windowsInstaller.sha256 }
    }
    native.launches = [
      {
        label: "FIRST-SDK-RELAUNCH",
        pid: 105,
        controllerLaunch: false,
        observedVersion: target.entry.version,
        imageSha256: installed,
      },
      {
        label: "target-restarted",
        pid: 110,
        observedVersion: target.entry.version,
        imageSha256: installed,
      },
    ]
  }
  const nativeFile = windowsNormal
    ? "production-windows-result.json"
    : "production-native-result.json"
  const records = {
    "frozen-production-metadata.json": frozen,
    "final-production-metadata.json": structuredClone(frozen),
    "verified-production-assets.json": receipt,
    "production-assets-gate.json": acquisition,
    "production-assets-final-gate.json": structuredClone(recheck),
    [nativeFile]: native,
  }
  return { env, records, nativeFile, role, runId, workflowPath, buildAttempt }
}

const encode = (records) =>
  Object.fromEntries(
    Object.entries(records).map(([name, value]) => [name, Buffer.from(JSON.stringify(value))]),
  )
const freeze = "frozen-production-metadata.json",
  final = "final-production-metadata.json"
const assets = "verified-production-assets.json",
  recheck = "production-assets-final-gate.json"

for (let index = 0; index < roles.length; index++) {
  test(`emits a bounded ${roles[index][3]} receipt without private paths or an invented numeric job ID`, () => {
    const { env, records, role, runId, workflowPath, buildAttempt } = fixture(index)
    const result = productionReceipt(env, encode(records), "future-v2")
    assert.equal(result.role, role)
    assert.equal(result.runId, runId)
    assert.equal(result.runAttempt, 2)
    assert.equal(result.jobKey, env.GITHUB_JOB)
    assert.equal(result.schemaVersion, 2)
    assert.equal(result.workflowPath, workflowPath)
    assert.equal(result.workflowRef, env.GITHUB_WORKFLOW_REF)
    assert.equal(result.candidate.buildRunId, 99)
    assert.equal(result.candidate.buildRunAttempt, buildAttempt)
    assert.deepEqual(result.candidate.assets, records[assets].target.assets)
    assert.deepEqual(result.baseline.assets, records[assets].base.assets)
    assert.equal(Object.hasOwn(result, "jobId"), false)
    assert(!JSON.stringify(result).includes("/private"))
    assert(Buffer.byteLength(JSON.stringify(result)) <= 16 * 1024)
  })
}

test("normal AppImage host facts do not change either promotion receipt format", () => {
  const { env, records, nativeFile } = fixture(2)
  const enriched = structuredClone(records)
  enriched[nativeFile].linuxHost = { id: "ubuntu", versionId: "22.04", arch: "x64", admitted: true }
  for (const mode of ["legacy-v1", "future-v2"])
    assert.deepEqual(
      productionReceipt(env, encode(enriched), mode),
      productionReceipt(env, encode(records), mode),
    )
})

function checkReceiptFormat(mode, schemaVersion) {
  const names = [
    "Production normal NSIS clean startup/state (Windows Server 2022)",
    "Production normal NSIS upgrade startup/state (Windows Server 2022)",
    "Production normal AppImage replacement native UI and state (Ubuntu 22.04)",
    "Actual production-trust broker SDK and FIRST target native UI (windows-2022)",
    "Actual production-trust broker SDK and FIRST target native UI (ubuntu-22.04)",
  ]
  const pins = {
    install: { runId: 200, workflowId: 300, runAttempt: 2 },
    updater: { runId: 201, workflowId: 301, runAttempt: 2 },
  }
  const harnessSha = sha(3, 40)
  const runs = Object.entries(pins).map(([kind, run]) => ({
    ...run,
    repository: project,
    headRepository: project,
    headSha: harnessSha,
    headBranch: "reviewed-harness",
    path: `.github/workflows/production-${kind}-smoke.yml`,
    latestAttempt: 2,
    status: "completed",
    conclusion: "success",
    event: "workflow_dispatch",
    jobs: [],
  }))
  const receipts = names.map((name, i) => {
    const { env, records } = fixture(i)
    const { jobKey, ...receipt } = productionReceipt(env, encode(records), mode)
    assert.equal(jobKey, env.GITHUB_JOB)
    assert.equal(receipt.schemaVersion, schemaVersion)
    const jobId = 700 + i
    runs[i < 3 ? 0 : 1].jobs.push({
      id: jobId,
      name,
      runId: i < 3 ? 200 : 201,
      runAttempt: 2,
      headSha: harnessSha,
      status: "completed",
      conclusion: "success",
      requiredStepConclusions: {
        acquisition: "success",
        native: "success",
        finalRecheck: "success",
      },
    })
    return { ...receipt, jobId }
  })
  const buildExpectedPin = (n) => ({
    tag: `v1.0.${n}`,
    sourceSha: sha(n, 40),
    tagObjectSha: sha(n + 10, 40),
    releaseId: n,
    assets: assetsFor(`1.0.${n}`, n),
  })
  const validate =
    schemaVersion === 1 ? assertProductionEvidenceBindings : assertFutureProductionEvidenceBindings
  assert.doesNotThrow(() =>
    validate(
      {
        baseline: buildExpectedPin(1),
        candidate: { ...buildExpectedPin(2), buildRunId: 99, buildRunAttempt: 3 },
        harnessSha,
        ...(schemaVersion === 2 ? { harnessRef: "refs/heads/reviewed-harness" } : {}),
        runs: pins,
      },
      runs,
      receipts,
    ),
  )
}

for (const [mode, schemaVersion] of [
  [undefined, 1],
  ["future-v2", 2],
]) {
  test(`all five schema-${schemaVersion} receipt payloads pass the matching validator`, () => {
    checkReceiptFormat(mode, schemaVersion)
  })
}

for (const [label, change] of [
  [
    "wrong matrix",
    ({ env }) => {
      env.RUNNER_OS = "Windows"
    },
  ],
  [
    "source ref from another workflow",
    ({ env }) => {
      env.GITHUB_WORKFLOW_REF = env.GITHUB_WORKFLOW_REF.replace("updater", "install")
    },
  ],
  ["missing GITHUB_REF", ({ env }) => delete env.GITHUB_REF],
  [
    "same short name of opposite ref type",
    ({ env }) => (env.GITHUB_REF = "refs/tags/reviewed-harness"),
  ],
  ["wrong workflow SHA", ({ env }) => (env.GITHUB_WORKFLOW_SHA = env.PRODUCTION_TARGET_SHA)],
  [
    "different dispatch SHA",
    ({ env }) => {
      env.GITHUB_SHA = env.PRODUCTION_TARGET_SHA
    },
  ],
  [
    "invalid attempt",
    ({ env }) => {
      env.GITHUB_RUN_ATTEMPT = "02"
    },
  ],
  [
    "different dispatch release ID",
    ({ env }) => {
      env.PRODUCTION_TARGET_RELEASE_ID = "9"
    },
  ],
  [
    "rebuild between acquisition and final acceptance",
    ({ records }) => {
      records[final].run.run_attempt++
    },
  ],
  [
    "missing tagged build attempt",
    ({ records }) => {
      delete records[freeze].run.run_attempt
      delete records[final].run.run_attempt
    },
  ],
  [
    "missing final gate",
    ({ records }) => {
      delete records[recheck]
    },
  ],
  [
    "failed final gate",
    ({ records }) => {
      records[recheck].result = "FAIL"
    },
  ],
  [
    "wrong native category",
    ({ records, nativeFile }) => {
      records[nativeFile].gate = roles[2][3]
    },
  ],
  [
    "incomplete native scenario",
    ({ records, nativeFile }) => {
      records[nativeFile].stage = "target-normal-restart"
    },
  ],
  [
    "changed acquisition bytes",
    ({ records }) => {
      records[assets].target.assetsDir = "/other"
    },
  ],
  [
    "wrong observed SDK bytes",
    ({ records, nativeFile }) => {
      records[nativeFile].launches[0].imageSha256 = sha(45, 64)
    },
  ],
  [
    "missing SDK-started process",
    ({ records, nativeFile }) => {
      records[nativeFile].launches.shift()
    },
  ],
  [
    "controller started target",
    ({ records, nativeFile }) => {
      records[nativeFile].launches[0].controllerLaunch = true
    },
  ],
]) {
  test(`does not emit for ${label}`, () => {
    const input = fixture(4)
    change(input)
    assert.throws(() => productionReceipt(input.env, encode(input.records), "future-v2"))
  })
}

test("records only a canonical uploaded artifact ID and SHA-256 digest", () => {
  const digest = sha(123, 64)
  assert.equal(
    uploadRecord("5959", digest),
    `OMP_PRODUCTION_RECEIPT_V1 artifact-id=5959 sha256=${digest}`,
  )
  for (const id of ["", "01", "0", "9007199254740992", "1\n2", undefined]) {
    assert.throws(() => uploadRecord(id, digest))
  }
  for (const invalid of [
    "",
    digest.toUpperCase(),
    `sha256:${digest}`,
    digest.slice(1),
    `${digest}\n`,
    undefined,
  ]) {
    assert.throws(() => uploadRecord("5959", invalid))
  }
})

test("writes exactly one receipt outside diagnostic files without overwriting", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omp-promotion-receipt-")))
  t.after(() => rm(root, { recursive: true, force: true }))
  const work = join(root, "production-updater-201-2")
  const dir = join(work, "evidence")
  await mkdir(dir, { recursive: true })
  const { env, records, nativeFile } = fixture(4)
  env.RUNNER_TEMP = root
  env.PRODUCTION_EVIDENCE_DIR = dir
  for (const [name, bytes] of Object.entries(encode(records)))
    await writeFile(join(dir, name), bytes)
  const output = await writeProductionReceipt(env)
  assert.equal(output, join(work, "promotion-receipt.json"))
  assert.equal(JSON.parse(await readFile(output)).role, roles[4][3])
  if (process.platform !== "win32") assert.equal((await stat(output)).mode & 0o077, 0)
  await assert.rejects(() => writeProductionReceipt(env), { code: "EEXIST" })
  await assert.rejects(() => writeProductionReceipt({ ...env, PRODUCTION_EVIDENCE_DIR: root }))
  await writeFile(join(dir, nativeFile), Buffer.alloc(1024 * 1024 + 1))
  await assert.rejects(() => writeProductionReceipt(env), /oversized proof file/)
  if (process.platform !== "win32") {
    await rm(join(dir, nativeFile))
    await symlink(output, join(dir, nativeFile))
    await assert.rejects(() => writeProductionReceipt(env), { code: "ELOOP" })
  }
})

test("bounded handle reads admit only a nonempty regular file within the exact budget", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omp-bounded-runner-test-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, "fixture.json")
  const data = Buffer.from('{"ok":true}')
  await writeFile(file, data)
  assert.deepEqual(await readBoundedRunnerFile(file, data.length), data)
  await assert.rejects(() => readBoundedRunnerFile(file, data.length - 1))
  await assert.rejects(() => readBoundedRunnerFile(root, data.length))
  await writeFile(file, "")
  await assert.rejects(() => readBoundedRunnerFile(file, data.length))
})

test("explicit v2 CLI persists the exact runner tag ref through the success receipt and leaves upload marker v1", async (t) => {
  const { script, output, cliEnv, workflowPath } = await cliReceiptFixture(t, 4)
  cliEnv.GITHUB_REF = "refs/tags/frozen/h-v2"
  cliEnv.GITHUB_WORKFLOW_REF = `${project}/${workflowPath}@${cliEnv.GITHUB_REF}`
  const options = { env: cliEnv, encoding: "utf8" }
  execFileSync(process.execPath, [script, "--future-v2"], options)
  const receipt = JSON.parse(await readFile(output))
  assert.equal(receipt.schemaVersion, 2)
  assert.equal(receipt.workflowRef, cliEnv.GITHUB_WORKFLOW_REF)
  assert.equal(receipt.harnessSha, cliEnv.GITHUB_WORKFLOW_SHA)
  const digest = sha(87, 64)
  const marker = execFileSync(process.execPath, [script, "--record-upload"], {
    ...options,
    env: { ...options.env, PROMOTION_ARTIFACT_ID: "8101", PROMOTION_ARTIFACT_DIGEST: digest },
  })
  assert.equal(marker.trimEnd(), `OMP_PRODUCTION_RECEIPT_V1 artifact-id=8101 sha256=${digest}`)
})

// Exact bytes from the a7ae5e17 legacy producer, including property order and LF.
const legacyDigests = [
  "b6188665751db3a71f8ed4502f2b0aa43b20d54ede298c62a75471a41153dd97",
  "acd5ef63d03dadc23ba5a718cdc8b9fe5346c48ee7fe908274fc9dcd274d6ae2",
  "6c0f5982f2f5ffdab68afb67004dde4fe09d341179ba9bf3512a19b0d9db623f",
  "aa190e0b336624ae52c1b06e13f72bcfe334402b5dc82c2509b4bbc9a6384427",
  "a149a1cdaadcf61b98a617e13cf5c8ccb395bff5ff83677bf48643d2be1cb41f",
]

async function cliReceiptFixture(t, index) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omp-receipt-format-")))
  t.after(() => rm(root, { recursive: true, force: true }))
  const fixtureData = fixture(index)
  const { env, records, runId } = fixtureData
  const name =
    index < 2
      ? `production-install-${runId}-2-${env.PRODUCTION_SCENARIO}`
      : index === 2
        ? `production-appimage-${runId}-2`
        : `production-updater-${runId}-2`
  const work = join(root, name)
  const dir = join(work, "evidence")
  await mkdir(dir, { recursive: true })
  for (const [name, bytes] of Object.entries(encode(records)))
    await writeFile(join(dir, name), bytes)
  const script = fileURLToPath(new URL("./write-production-promotion-receipt.mjs", import.meta.url))
  const output = join(work, "promotion-receipt.json")
  const cliEnv = { ...env, RUNNER_TEMP: root, PRODUCTION_EVIDENCE_DIR: dir }
  return { ...fixtureData, script, output, cliEnv }
}

for (const [index, sha256] of legacyDigests.entries()) {
  test(`unchanged no-argument CLI retains exact legacy bytes for ${roles[index][3]}`, async (t) => {
    const { script, output, cliEnv } = await cliReceiptFixture(t, index)
    // Legacy has no additional dependency on GITHUB_REF nor implicit version override.
    if (index % 2 === 0) delete cliEnv.GITHUB_REF
    cliEnv.PRODUCTION_RECEIPT_MODE = "future-v2"
    const stdout = execFileSync(process.execPath, [script], { env: cliEnv, encoding: "utf8" })
    assert.equal(stdout.trimEnd(), "Created bounded production promotion receipt")
    const bytes = await readFile(output)
    assert.equal(hash(bytes), sha256)
    const receipt = JSON.parse(bytes)
    assert.equal(receipt.schemaVersion, 1)
    assert(!Object.hasOwn(receipt, "workflowRef"))
  })
}

test("invalid CLI mode or missing/mismatched future ref fails before writing any receipt", async (t) => {
  const { script, output, cliEnv, workflowPath, records } = await cliReceiptFixture(t, 4)
  for (const [args, overrides] of [
    [["--typo"], {}],
    [["--future-v2", "unexpected"], {}],
    [["--future-v2"], { GITHUB_REF: undefined }],
    [["--future-v2"], { GITHUB_WORKFLOW_REF: undefined }],
    [["--future-v2"], { GITHUB_REF: "" }],
    [
      ["--future-v2"],
      { GITHUB_WORKFLOW_REF: `${project}/${workflowPath}@refs/tags/reviewed-harness` },
    ],
  ]) {
    const options = {
      env: { ...cliEnv, ...overrides },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }
    assert.throws(() => execFileSync(process.execPath, [script, ...args], options), {
      status: 1,
      stdout: "",
    })
    await assert.rejects(() => stat(output), { code: "ENOENT" })
  }
  for (const mode of ["", "legacy", "future", 2, null]) {
    assert.throws(
      () => productionReceipt(cliEnv, encode(records), mode),
      /Unknown production receipt mode/,
    )
    await assert.rejects(
      () => writeProductionReceipt(cliEnv, mode),
      /Unknown production receipt mode/,
    )
  }
  await assert.rejects(() => stat(output), { code: "ENOENT" })
})
