# OMP Desktop

Follow `AGENTS.md`. Communicate with the owner in Russian. The React/TypeScript UI lives in `src/`; the Tauri 2 backend lives in `src-tauri/`. OMP is a separate runtime. Do not change it or user configuration to fix Desktop.

## Code review

Report concrete regressions introduced by the diff, highest impact first. Point to a changed line, describe the triggering sequence and observed or likely user impact, and suggest a focused regression test. Skip style preferences and unrelated issues. Trace changed commands and events across both sides of the bridge, including payload casing, errors and listener cleanup.

- **Sessions:** Check partial JSONL tails, malformed records and concurrent appends. Never truncate history to recover a parse error. Check that interrupted deletion or restart cannot lose unrelated sessions.
- **Terminals:** Check tab switches, late output, stop/exit races and repeated close. Input must reach only the intended PTY. Reading scrollback must not force a jump to the bottom.
- **Privacy:** Use synthetic data in temporary profiles only. Keep credentials, clipboard contents and transcripts out of logs, fixtures and artifacts. Flag weakened keyring storage, CSP or Tauri permissions.
- **Releases:** Check that artifacts, signatures and updater evidence refer to the same revision and version. Keep candidate verification separate from stable promotion. A review is not authorization to merge, package, sign, publish or install.

## Checks

Select relevant checks from `.github/workflows/pr.yml`. Run `npm run typecheck` and `npm test -- <test-file>` from the root; run `cargo test --locked <filter>` from `src-tauri/`. The isolated PTY and interrupted-deletion tests require the explicit `--ignored --exact` commands in CI. For release tooling, start with `npm run test:release-assets`. State what was actually tested. A mocked bridge does not verify native behavior, and Linux checks do not verify Windows/WebView2.
