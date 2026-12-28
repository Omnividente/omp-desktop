# Release preparation and acceptance

[← README](../README.md#development) · [Contributing](../CONTRIBUTING.md)

This is the maintainer guide for the workflows and evidence required to publish a candidate and promote it to stable. It describes the gates, not the current result of a release run. Use the exact commit, tag, release IDs and workflow receipts for the candidate being evaluated.

Publishing source, creating packages, releasing a candidate, promoting it and replacing a working installation are separate operations. Follow the owner authorization and repository protections described in [Contributing](../CONTRIBUTING.md#publishing-source-changes).

## Development checks

Requirements: Node.js 22.22.2+ on the 22.x line, 24.15.0+ on the 24.x line, or Node.js 26+. Install Rust 1.95+, OMP, and the [Tauri 2 platform prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
npm ci
npm run tauri dev
```

Verification:

```bash
npm run build
npm run test:release-assets
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

## Source layout

- [`src/`](../src/) — React UI and xterm terminal views.
- [`sessions.rs`](../src-tauri/src/sessions.rs) — OMP session discovery and metadata parsing.
- [`terminal.rs`](../src-tauri/src/terminal.rs) — portable PTY lifecycle and event streaming.
- [`settings.rs`](../src-tauri/src/settings.rs) — runtime detection and persisted local settings.
- [`resource_health.rs`](../src-tauri/src/resource_health.rs) — low-frequency RAM, swap, disk and direct-process sampling.
- [`lib.rs`](../src-tauri/src/lib.rs) — Tauri command surface and application lifecycle.
- [`verify-release-assets.mjs`](../.github/scripts/verify-release-assets.mjs) — final signed-asset and checksum publication gate.

## Tagged publication

The manually dispatchable `Quality Gate` runs the same Windows and Linux checks used by a tagged release. Tagged release runs are serialized per tag, every release job checks out the triggering SHA, and one uniquely identified draft is prepared before the platform matrix starts. Before that exact draft becomes public, the workflow rechecks draft and live-tag state, verifies platform installers, updater signatures, `latest.json`, and checksum contents, and confirms that the uploaded checksum files round-trip byte-for-byte.

The tagged workflow publishes only a candidate prerelease. Its completion automatically triggers `Verify Updater Upgrade E2E`, which rebuilds the latest stable version and the candidate with isolated test keys, exercises signed update and restart on Linux and Windows, and records the `Published Updater Upgrade E2E` commit status. A manual upgrade reports `Updater Upgrade E2E` separately and cannot replace the automatic result. `Promote Release to Stable` requires the successful publication-specific status and re-verifies the signed tag and candidate assets immediately before publication.

## Isolated updater E2E

The same workflow also has an explicit `channels` scenario. It builds PROBE and TARGET from the same exact source SHA, changing only test-version overlays, and drives the actual Rust broker/SDK with isolated test trust and no renderer auto-checks. It covers stable default, the GitHub prerelease flag on a plain version, stale channel results, uncertain post-write/rollback outcomes and read-only reconciliation, invalid releases, HTTP failure, corrupt-package signature rejection, signed NSIS/AppImage installation and a new-version process restart. Linux also checks same-process confirmed-install reuse. These synthetic source/version fixtures are not production assets, a shipped-old-client upgrade, rendered-UI coverage or DEB/RPM/MSI installation proof; the separate default `legacy` scenario retains old-stable SDK upgrade coverage.

On Windows, the channels fixture carries its loopback URL and marker through the SDK/NSIS command line. The test-only startup restores only validated owned-profile paths before Tauri initializes paths or runtime threads; it does not assume the desktop-shell relaunch inherits environment variables. The isolated application identity and existing loopback/source guards remain mandatory; normal and production launches do not use this restoration.

## Production installer acceptance

`Verify Production Installer State` (`production-install-smoke.yml`) acquires every asset from the immutable stable and candidate releases pinned in `production-smoke-guards.mjs`. It verifies signed annotated tags, release/build/source identity, Minisign signatures, manifests and checksums, and rechecks frozen metadata and bytes after every scenario. Dispatch at the verified `harness_sha`, with `target_sha`, `target_release_id` and `target_run_id` identifying the public candidate. Both checkouts' executed helpers and configuration must match their commits. The cryptographic verifier must match the candidate byte for byte. Evidence records the workflow ref, both source SHAs and helper digests.

The normal-install gate retains separate **Windows Server 2022 NSIS clean/upgrade** VMs with visible native HWND, actual UI Save, native bootstrap, PE/file versions, persisted preferences, rendered synthetic transcript and changed process IDs. **Ubuntu 22.04 AppImage replacement** additionally runs actual production images in Xvfb/dbus/Openbox, proves baseline native UI Save and loaded transcript, replaces only its owned working image, and observes TARGET version, native AT-SPI window/process ownership, preferences and transcript through replacement and another process restart. A normal working-image copy is explicitly **not an updater result**. Original downloaded assets, original synthetic JSONL and workspace-content hashes must remain unchanged.

## Production updater acceptance

`Verify Production Trust New Broker` (`production-updater-smoke.yml`) builds a diagnostic PROBE with the pinned stable running version on Windows and Linux. It uses the production updater public key. Frontend, native core, configuration, crypto and build inputs must match the pinned candidate. The `updater-e2e` diagnostic module and its private startup guard may differ in a signature-verified harness. The overlay supplies the stable version, disables diagnostic signing artifacts and uses an `about:blank` window.

The PROBE requires the pinned source and release identities, a new marker and a matching guard in its owned `RUNNER_TEMP` installation on a fresh GitHub-hosted VM. It queries the stable channel while the pinned base is latest, saves explicit prerelease opt-in and discovers the pinned candidate through the Rust broker. The SDK verifies and installs the production NSIS or AppImage. Windows starts from the published stable installer and uses a separate candidate installation as the reference for the expected executable hash. Linux checks that the replaced image matches the published candidate.

After the PROBE starts, only the SDK and its installer write to the installation and launch the first candidate process. Windows UI Automation and Linux AT-SPI/X11 verify the new PID, rendered version, preferences, synthetic workspace and transcript, and exact image or PE bytes. The next ordinary restart must preserve the state. Native children receive an environment without credentials. Uploaded receipts contain bounded public identities, synthetic state and screenshots.

## Required production acceptance

A new tag without `.github/production-acceptance/<tag>.json` cannot publish or promote. Historical tags keep the workflows from their own commits. The immutable v0.11.6 preview is not a Stable candidate: it lacks production installer and updater evidence. Qualify its successor directly from the actual Latest release.

1. Prepare and independently review the signed harness **H**, including all application changes, version files, notes and workflows. Publish it at `release/<tag>-harness` and protect that ref from updates and deletion. Check that the same name does not exist as a tag.
2. In a clean checkout of H, run `node .github/scripts/prepare-release-pin.mjs` to preview the canonical record from the live signed H and immutable Latest **B**. Repeat with `--write` to create it without overwriting an existing file. **C** must differ from H only by that record. If B changes or any source changes, prepare and review a new pair before tagging.
3. Run the pre-release checks below, including independent review of C. Integrate with a merge commit that preserves the reviewed SHA; confirm C is reachable from main. Do not tag an unmerged, squashed-away or unreviewed head. Check the release-specific pin before creating an immutable tag.

At the first approval for the existing `production-release` environment, the repository owner must post **one exact line** in the existing approval dialog:

```text
OMP_FUTURE_RELEASE_V1 C=<candidate-tag>@<C-SHA> H=<full-H-ref>@<H-SHA> B=<latest-stable-tag>@<B-SHA>:<B-tag-object-SHA>:<B-release-ID>
```

This comment goes in the GitHub review history, not in the pin, commit message or dispatch inputs. Fill in all identifiers from independently checked sources; use `refs/heads/…` or `refs/tags/…` for H. Do not copy the comment to later approvals of other jobs in the same run. A missing/mismatched/repeated authorization comment, wrong owner/environment, rejection, changed Latest or ref, or any rerun blocks this future path. Keep H's independently verified approval and ref protections; a signature or this comment alone is not code review. This authorizes only the candidate publication stage, not promotion to Stable.

The source and protected checks use the job token only for fixed GitHub API reads without redirects. Git fetch and signed delivery URLs receive no token. Approve the later build matrix and publication without a comment. A repeated environment ID/name pair in a commentless matrix approval represents separate deployments, not extra authority. Missing metadata, a conflicting identity or a repeated authorization blocks publication. Do not reuse approvals on reruns.

### Separate Stable approval

Before approving Stable, verify that the signed tag contains the `omp-desktop-stable-promotion` concurrency group and the final Latest check. Never promote or rerun a historical tag that predates this guard. Check for pending promotions and wait for them to finish. If Latest changes, prepare a new candidate against the new baseline. A manual release edit outside Actions is not serialized with these checks.

Only after all five native smoke roles succeed, use the existing protected promotion workflow at the exact signed candidate tag. The repository owner records **one exact line** in the existing `production-release` approval dialog for that Stable run (separate from the original publication approval):

```text
OMP_FUTURE_STABLE_V1 C=<candidate-tag>@<C-SHA>:<C-tag-object-SHA>:<C-release-ID> H=<full-H-ref>@<H-SHA> B=<latest-stable-tag>@<B-SHA>:<B-tag-object-SHA>:<B-release-ID> P=<original-publication-run-ID> I=<installer-run-ID>/<attempt> U=<updater-run-ID>/<attempt>
```

These run IDs and attempts only locate evidence. The gate checks the original successful publication, its exact protected approval, all five authenticated native receipts and fresh release, tag and run identities before the existing PATCH. A missing, different or replayed approval or receipt blocks the change. The existing required asset verification and Updater Upgrade E2E still run. The receipt/log transport reads one fresh, unauthenticated HTTPS `api.github.com/meta` snapshot (API 2026-03-10) per evidence reader. GitHub [documents its rotating Actions blob storage endpoints](https://blog.github.com/changelog/2026-10-22-meta-api-endpoints-updated-for-actions-blob-storage/) and the [exact domain list](https://docs.github.com/en/organizations/managing-organization-settings/configuring-private-networking-for-github-hosted-runners-in-your-organization). Only a canonical Actions results-storage hostname explicitly present in **both** `domains.actions` and `domains.actions_inbound.full_domains` is eligible for a step log or receipt ZIP: a name pattern is a filter, never an allowlist. The authenticated request to each fixed, role-specific GitHub API route must independently return the exact one-hop temporary Location; neither Metadata alone nor a suffix, IP, wildcard, or unrelated domain authorizes a download. No API credentials reach the public metadata request or storage, and no redirect chain is followed. The immutable release manifest keeps its separate exact host policy. Missing, malformed, oversized, unavailable or empty metadata, unknown hosts, and expired or digest-mismatched receipts fail closed; there is no stale static fallback. This is delivery authority only, not provenance or permission: every existing original publication, protected approval, run/attempt/job, immutable asset and five-role native receipt check still applies. Historical pinned H/C pairs keep their original code and policy; never replace the harness or retroactively accept a release via this change. A successful transport/fixture test is not a native acceptance or Stable approval.

## Required evidence

Only the automatic signed upgrade triggered by the exact publication counts for Stable. Its status must point to a successful workflow attempt with both platform upgrades for B → C. A manual pre-release test on C does not count. The Stable release notes retain the source and harness SHAs, run links and SHA-256 digests of the five verified receipt archives. Download the receipts before expiry for independent long-term verification. Production JSON and upgrade events are kept for 90 days, production screenshots for 30, native smoke screenshots for 14, diagnostics for 7 and temporary updater builds for 3, subject to repository limits.

**Release-gate evidence:** inspect `production-assets-gate.json` and `production-assets-final-gate.json` in both workflows for the same immutable TARGET IDs and exact signed harness. Require the Windows clean/upgrade `production-windows-result.json`, the Linux normal `production-native-result.json`, and the Windows/Linux updater receipts (`production-native-result.json`, `production-broker-events.json`, `production-probe-source.json`). Check the first SDK-started PID, rendered version, installed hash and preserved state. Source/build checks, test-key E2E, an install-request marker and normal file replacement cannot substitute for those observations. Complete both workflows before promotion; they require the candidate to remain non-latest throughout.

Updater E2E uses a shallow checkout of the exact target and an explicit depth-one fetch of the base tag. Release validation and promotion check out their exact SHA at depth one. Both verify the signed tag and require the GitHub compare API to report the tagged commit as the merge base with `main`, with `ahead` or `identical` status.

## Release health

`Release Tag Health` reports immutable semantic tags without published releases and candidate prereleases left unpromoted for more than 24 hours. Historical orphan tags and failed candidates superseded by a newer stable release require typed, reasoned entries in `.github/release-tag-exceptions.json`; a mismatched or stale exception fails the check. CodeQL scans JavaScript/TypeScript and Rust changes, while Dependabot groups weekly npm, Cargo, and GitHub Actions updates; each ecosystem is limited to five open version-update PRs, and unsupported TypeScript major upgrades are ignored.

Repository maintainers must not manually publish the draft, promote the candidate, or edit its assets while the tagged and updater E2E workflows are running; GitHub does not provide an atomic workflow lock against an out-of-band actor who already has release-write permission.

## External pre-release audit

Use one `release/vX.Y.Z` branch and one draft pull request for the complete release scope. Keep independent changes as reviewable commits on that branch instead of creating a branch per finding. The `updater-e2e` environment admits only `main` and `release/*`; manually dispatch the signed updater workflow on the release branch from the latest stable tag before requesting review. Push every intended commit and record the exact head SHA in the pull request. Any code change after approval invalidates that approval: push the follow-up commit, update the recorded SHA, and request re-review. Create the version tag only from the reviewed head after required checks pass.

Create native packages:

```bash
npm run tauri build
```
