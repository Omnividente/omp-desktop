# Contributing to OMP Desktop

Thank you for helping improve OMP Desktop.

## Before opening a change

- Search existing issues and pull requests for related work.
- Keep each change focused and explain the user-visible problem it solves.
- Do not include API keys, tokens, cookies, session files, local OMP state, databases, personal data, or other secrets in issues, logs, screenshots, fixtures, or commits.
- Redact project paths, command lines, and JSONL transcript content when they may disclose private information.

## Development setup

Install Node.js 22.22.2+ on the 22.x line, 24.15.0+ on the 24.x line, or Node.js 26+, along with Rust 1.95 or newer and the [Tauri 2 platform prerequisites](https://v2.tauri.app/start/prerequisites/). Then install the locked frontend dependencies:

```bash
npm ci
```

The frontend uses Vite 8 with `@vitejs/plugin-react` 6. Update them together because plugin-react 6 requires Vite 8. The Node.js requirement above comes from jsdom 31, used by the Vitest 5 test suite. Vite 8 uses Rolldown/Oxc. Keep the React and xterm chunk groups in `vite.config.ts` under `build.rolldownOptions.output.codeSplitting`.

For Linux development, open the repository in a Dev Container or Codespaces. The container installs Node, Rust and GTK dependencies, then runs the locked npm install with lifecycle scripts disabled. It does not install OMP, expose a dev server or configure a graphical desktop. Use the hosted native checks for Windows and Linux integration. Stop idle Codespaces and delete unused ones to avoid storage costs.

The existing locked native graph already requires Rust 1.95 through `sysinfo` 0.39.6; this compiler floor is not introduced by the Vite migration.

Run the desktop application during development with:

```bash
npm run tauri dev
```

## Repository contracts

Changes to session handling must preserve the existing JSONL record format and breadcrumb contract. Do not log provider credentials or other secrets. Keep platform-specific behavior explicit and avoid changing unrelated UI behavior in the same pull request.

## Checks

Pushes, reopened pull requests and base branch changes run the full checks on Ubuntu and Windows. Editing only the title or description waits briefly for a concurrent build, then rechecks the newest full run for that pull request, head and base without rebuilding. A failed or cancelled run cannot fall back to an earlier success. If there is no matching run, update the branch or reopen the pull request. Run `node --test .github/scripts/recheck.test.mjs` when changing this admission logic.

Rechecks reject runs from before a reopen, force-push or base change. They also require the same `pr.yml` on both revisions. If the PR changes the gate itself, reopen it to run the full checks after editing its description.

Before requesting review, run the checks relevant to your change:

```bash
npm run typecheck
npm run format:check
npm run lint
npm test
npm run test:release-assets
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
cargo check --manifest-path src-tauri/Cargo.toml --features updater-e2e
```

Use `npm ci` rather than updating the lockfile unless dependency changes are part of the pull request.

For workflow changes, run `bash .github/scripts/lint-workflows.sh` on x86-64 Linux. The Linux gate checks every workflow with pinned actionlint, ShellCheck and offline zizmor. Verify the upstream archive digest before changing a pin. Any exception must be local to the affected line, with a reason and a description of the trust boundary.

Dependabot keeps npm production and development minor/patch updates separate.
When combining them, preserve unrelated locked versions and verify the resulting
graph with `npm ci`; do not use `--force` or `--legacy-peer-deps`. ESLint major
updates are temporarily ignored because `eslint-plugin-react@7.37.5` does not
declare ESLint 10 compatibility (PR #190 failed installation on both CI systems).
Reconsider the ignore rule only with a compatible React lint plugin, a reviewed
configuration migration and passing locked installation and platform gates.

For keyring concurrency regressions, use a controlled backend barrier to prove
that newer saves finish while an old native mutation is still blocked, then
verify the final persisted state after release. A harness watchdog detects a
deadlock; a subsecond wall-clock assertion also measures durable journal I/O
and Windows ACL/filesystem scheduling, so it cannot establish this ordering.

## Native smoke and review

In Actions, run **Native Desktop smoke** from `main`. Supply the reviewed source branch (`main` or `dot/…`) and its full head SHA. Select Windows, Linux or both and one scenario or all. The runner checks the branch tip, builds without installers and opens the actual WebView with synthetic data. Sessions checks search, reading history and the exact file passed to `--resume`. The separate, manual-only ArchiveEnter scenario checks a trusted Enter in the archive search: an empty, ambiguous or unmatched query is a no-op; the unique match opens the exact saved reader without an interactive receiver entry. Closing the reader retains the search, and an explicit Resume then enters the synthetic receiver exactly once. ArchiveEnter does not run as part of Sessions, Markdown, all or the schedule. Terminal and Navigation exercise an offline PTY receiver, Unicode output, independent tabs and the `Ctrl+Shift+F6` shortcut. Markdown searches for a saved session, checks rendering and copies a code block to the isolated clipboard. Settings checks persistence across a process restart. Interface checks two window sizes. Download the result JSON and screenshots from the run. This does not replace signed updater or production acceptance.

**PlainNewSettings** is manual only. At a compact window size it checks the last-read OMP settings and a conflicting pinned project declaration, including their order in the ordinary **New session** button's description. One native click must start one offline PTY receiver without explicit model or reasoning flags. Its receipt and app-only screenshot do not establish which model a real OMP runtime would use. It does not run as part of `all` or the schedule.

**ShakeHistory** is manual only. It opens one synthetic saved history in Dialogue only and Dialogue + service, checks two compaction dividers and a regular custom event, searches for an internal operation sentinel, and uses **Go to last compaction** to reach the second divider in file order. It verifies the source bytes after closing the reader. It does not resume a session, replay a delta, inspect the clipboard, or run as part of `all` or the schedule.

The manual-only **ContinuedResponse** route opens one exact offline synthetic OMP history. It verifies the unmarked failed reply's visible error badge, a marked continued reply's retained partial text without an error badge, and the final suffix without an outcome badge. It checks the source JSONL bytes after closing the reader. It does not launch a CLI session or exercise live file watching, retry execution or completion counting. This route is not part of `all` or the schedule.

The manual-only **ProviderSettings** route uses an inert metadata fixture, not a provider or an installed CLI. It checks an ordered role, an explicitly empty retry chain, provider authentication status versus catalog counts, an explicit GLM chat estimate and picker order beside an exhausted Zread meter (synthetic 19.9.2 metadata), and an unrelated Desktop setting after process restart. It does not replace tests for provider removal, provider login, runtime routing, or installers. It is not part of `all` or the schedule.

Full native runs also check English, Russian and Chinese layouts, light and dark themes, and stable controls in the workspace, history, Markdown, settings and terminal. Scheduled runs use the exact `main` revision on Mondays and Thursdays at 04:27 UTC, skipping a successful manual `both/all` run on that revision in the preceding 24 hours. Native comparisons are not required PR checks.

Every full run requires approved references for its platform. The PR quality gate decodes both sets under `.github/scripts/native-smoke/visual/baselines/` and checks crop sizes against the geometry. For a visual change, download `native-*` and `visual-*` from the same attempt. Check `source`, `witness`, platform and run against the reviewed revision. Inspect the full frames, geometry, `expected`, `actual` and `diff`. Compare a second run on unchanged code. Only after review, submit the approved `actual` crops and geometry in a separate PR. Keep timestamps, temporary paths, process IDs and blinking carets out of the selected regions.

To prepare initial candidates locally, extract the full `native-*` artifact for each platform from a reviewed `main` run. In `.github/scripts/native-smoke/visual`, run `npm ci --ignore-scripts` and `node compare.mjs --candidate <extracted-directory> <full-main-sha>`. This writes `unreviewed` crops and geometry to a new temporary directory. It cannot run in GitHub Actions and never updates tracked references. Review both `Windows` and `Linux` sets as above.

Request Copilot review selectively for changes to session storage, the PTY, dependencies or release automation. Check each finding against the reviewed SHA. A review does not satisfy release approval or replace platform checks.

## Publishing source changes

A Desktop fix or feature request authorizes only the stated local source scope;
it does not implicitly authorize commits, pushes, a GitHub PR or merge. Pin the
base, preserve unrelated work, and report verification and limitations. Publish
only when the owner separately authorizes the relevant Git/GitHub operations.

Dot performs independent product research and prepares authorized changes in
separate `dot/*` branches as **Draft** pull requests into `main`. Preserve the
original authorship and decisions of existing proposals, avoid duplicate PRs,
and include exact base/head revisions, independent review and test limitations.

Read the [owner proposal decisions](https://github.com/Omnividente/omp-desktop/issues/177)
before selecting or resubmitting work. Acceptance is recorded with the actual
integration PR and `main` commit; a source PR closed as integrated is not rejected
and does not claim its original head was merged unchanged. Rejections distinguish
the disproved claim or unsafe implementation from any valid finding and state the
new evidence needed for reconsideration. Preserve proposal IDs and attribution.

The [current proposal register](docs/PROPOSALS.md) is the concise index of the
source tree and remaining research. Issue #177 retains owner decisions and
exact delivery provenance; older proposal cards are dated evidence, not the
current queue. Keep this index, the related README behavior and any supplied
document export consistent when accepting or rejecting a proposal.

Draft publication, owner acceptance, merge, packaging, release and installation
are separate permissions. Do not self-approve, enable auto-merge or bypass
required checks. Keep the source history and evidence of uncertain operations;
reconcile an uncertain write read-only before considering any further action.

Source publication does **not** authorize a version bump, installer build, tag,
GitHub Release or replacement of an installed Desktop. Perform each only under
its own explicit request; do not turn a source-only task into binary delivery.

## Pull requests

Describe the motivation, implementation, user impact, verification performed, and any platform-specific limitations. Link related issues and include sanitized screenshots for visible UI changes. Mark checks that cannot be run locally and explain why.

## Releases

Production releases are tag-driven only. For a `v*.*.*` tag, the workflow validates the tag and package/Cargo/Tauri versions from the exact checked-out release SHA, requires that commit to be reachable from `main`, and runs the Ubuntu and Windows quality gate on that SHA. After all gates pass, the workflow signs artifacts and publishes the GitHub Release. The owner must configure and protect the `production-release` environment before adding its production signing secrets; manual or local production signing and publication are not supported release paths.

Updater E2E uses separate test signing trust in the `updater-e2e` environment. Its public and private keys must never be the production updater keys. These environments, their protection rules, repository rulesets, and secrets are owner-managed prerequisites; this document does not assert that they are already configured.

## License

By contributing to OMP Desktop, you agree that your contributions will be licensed under the project's [MIT License](LICENSE).
