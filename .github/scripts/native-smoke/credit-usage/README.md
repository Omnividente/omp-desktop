# Credit Settings native acceptance witness (proof only)

Reviewed product candidate: #652 H `efe3658394f92750e8f60fa76be6d5618ba64171`, T `5d55dc0b0dca0720d5711c50526e3b278994bda3`. The bound product checkout and all nine credit-change blobs must match `binding.json` exactly. The Desktop binary is the normal locked build from that tree, not an instrumented React/Rust fork. This directory and the separate proposed one-shot workflow are proof-only; they do not change the protected native-smoke workflow, its admission rules, product files, release or signing.

## Why this witness is needed

The existing trusted `native-smoke.yml` builds an exact admitted product and runs the witness from main. Its Settings scenario toggles General preferences; its standard offline receiver emits no models/accounts. Dispatching it against #652 alone cannot substantiate the credit route. The proposed separate `.github/workflows/native-codex-credit-once-r5.yml` follows the reviewed push-only witness pattern without touching main admission. After exact #652 QG and independent witness review, only the coordinator may seed the unique `dot/proof-codex-credit-native-once-r5` ref at exact H, then make one nonforce update to the exact reviewed sole-child witness. The job admits only push attempt 1 with before=H, after=github.sha, not created/deleted/forced, exact repository/ref/runner, exact addition-only path list and proof-file hashes. No workflow_dispatch, main write, auto-merge, release or signing. Do not retry on the same witness by weakening the attempt guard.

The copy of `host.mjs` is the exact current trusted main native-smoke host (SHA-256 in binding) with only Tab, Shift+Tab and ArrowDown added to existing CDP / X11 keyboard transport maps, bounded CDP error classification, and Linux attach-error cleanup preservation. No native input/transport change in W5. The reusable #651 proof host independently uses the same Tab/ArrowDown transport pattern. No ownership, process ancestry, listener, focus, screenshot or shutdown check is weakened. If Linux's verified focus check encounters a focus-child mismatch, hold the native result and use a separately reviewed focus adapter; do not inject JS events or bypass the check.

## Previous W2 failed and exact correction

The immutable W2 run 52455157884 (attempt 1, same product) had no completed case or screenshot on either OS. Windows reached the actual WebView2 Settings route and failed the closed CLI ledger. The original unknown argv was deliberately not retained; exact Desktop source calls `update --check` automatically when runtime becomes available (App.tsx, lib.rs, omp_bridge.rs), which W2 omitted. W3 admits only that exact two-argument read with a fixed version-matched already-current response. No update, install, registry access or other new CLI command. Unknown commands still exit 76, now with closed family codes (no raw arguments).

Linux W2 stopped before app launch at the process-absence check in under one second; the old finally path discarded the initial probe error. The precise errno was not retained. The corrected probe keeps readable exact executable matches, including renamed/deleted files; skips an EACCES/EPERM only for a valid unrelated kernel name in the fresh dedicated runner scope, and fails closed on candidate/unknown names or other I/O errors. Genuine PID disappearance/zombies are distinguished. The exact product and fixture are directly launched ordinary binaries without process-name or UID setters in their source. Linux now binds the trusted host's exact app PID/start identity and each synthetic fixture's own PID/start identity; all must disappear before success, regardless of permission or PID reuse. These identities remain local, no process command lines/names/PIDs or raw profile evidence is uploaded. This is not a hostile-process or full OS sandbox guarantee. Cleanup no longer overwrites the original failure. The cheap compiled fixture/actual Linux process-probe preflight runs before the Desktop build. W2 artifacts contain no build binary and cannot be reused. W3 is a new ref/workflow, not a retry of W2 or a relaxed admission.

## Previous W4 native prefix preserved; W5 targeted completion

Immutable W4 run 52457424337 had successful compiled fixture/runner probe and Desktop builds on both OS. Both actual funded16 cases passed all six account assertions, all role/model checks and actual ArrowDown focus; two app PNGs were captured on each OS. W4 failed later at `trusted-key` (Linux) / `cdp-command` (Windows), no completed case or post-browse ledger. The exact Linux WebKitGTK 2.52.6 upstream `WebKeyboardEventGtk.cpp` key-value switch omits `GDK_KEY_ISO_Left_Tab` (94–96), falls back to Unidentified (434–442), maps its virtual code to TAB (943–946), and the physical X11 Tab code to Tab (482–483). W5 accepts this one Linux-only representation from a trusted Shift+Tab event with physical Tab and no other modifiers, still requiring the original real focus return. W4 did not record the failed chord, and the Windows CDP method/error code are unknown; W5 records bounded method, phase, numeric code/category and explicit key choreography stage without changing keyboard transport. No raw CDP data, argument or error message is retained.

Each case now preserves screenshots and completed prefix before further keys. A case that fails an assertion may continue to the next independent synthetic case only after positive verified app/fixture stop, absence, closed ledger, no extra usage/update during teardown and unchanged owned settings/fixture checks. Unverified cleanup or ledger aborts the remaining cases. Result aggregates failed/missing cases and preserves the first failure without turning partial prefix evidence into a passing case. The four complete matrices and all prior acceptance assertions remain necessary for a successful receipt; the earlier inexpensive funded16 prefix is repeated in the same one build/OS to establish the required full case and final ledgers. The W4 artifacts contain no reusable app binary. W5 uses a new unique push-only ref/workflow and never rewrites the W4 witness.

## Proposed admitted one-shot execution (not dispatched)

The one-shot workflow uses dedicated fresh Windows-2022 and Ubuntu-24.04 hosted X64 jobs, Node 22.22.2 and the same locked product build as native-smoke (one build on each OS). It never reuses the #651 live-controls job or HomePC. The witness expects a detached exact checkout at `product/` under the admitted witness working directory. Build only if an exact previously produced binary is not already available:

```bash
cd product
npm ci --no-audit --no-fund
npm run build
cargo +stable build --locked --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol
cd ..
```

Place the reviewed proof directory at `.github/scripts/native-smoke/credit-usage/` **in the witness checkout**, not the product checkout. On Windows, in the admitted Git Bash step:

```bash
rustc +stable --edition 2021 .github/scripts/native-smoke/credit-usage/fixture.rs -o "$RUNNER_TEMP/credit-fixture.exe"
node .github/scripts/native-smoke/credit-usage/run.mjs
```

On Linux, same X11/WebKitGTK/driver/DBus/Openbox/fonts packages and matched driver/library as main native-smoke:

```bash
rustc +stable --edition 2021 .github/scripts/native-smoke/credit-usage/fixture.rs -o "$RUNNER_TEMP/credit-fixture"
xvfb-run -a -s '-screen 0 1680x1050x24 -nolisten tcp' dbus-run-session -- bash -euc '
  openbox >/dev/null 2>&1 &
  manager=$!
  trap "kill $manager 2>/dev/null || true" EXIT
  node .github/scripts/native-smoke/credit-usage/run.mjs
'
```

After the exercise run the independent fixed receipt validator: `node .github/scripts/native-smoke/credit-usage/validate.mjs`. Do not point at HomePC, a production install, a real profile, or invoke the script outside the admitted hosted runner. It requires fresh owned temp directories and (on Windows) missing standard OMP/Desktop known-folder profile paths, then seeds only synthetic data. Settings are not saved or changed by the acceptance actions. The synthetic CLI records closed command codes and, on Linux, only its own local PID/start identity; unexpected commands or PTY use fail. It has no provider/network client, credentials, executable command forwarding or config-writing behavior. The application's environment uses the existing native-smoke allowlist, isolated profile locations and dead proxies; this is not a full OS egress/firewall proof.

For a **future exact combined #651/#652 tree**, independently reanchor `binding.json` to the verified combined H/T and exact credit product blobs; review any overlapping docs separately. Never accept arbitrary source via an environment variable or branch name. Both witnesses may share the same exact built binary (record and compare its SHA-256). They must not share live profiles or trust state. Linux can use separate owned XDG roots sequentially. Windows known-folder safety checks require fresh disposable profile locations; if separate safe profiles on one runner are unavailable, use separately admitted disposable jobs consuming the exact verified build artifact, or rebuild rather than weakening checks or deleting profiles. The current dedicated one-shot jobs do not reuse #651's profile or build. Future combined orchestration and exact artifact transfer would require separate review and reanchor; the protected stock workflow is unchanged.

## Exact synthetic matrix

All account IDs/emails are invented (`example.invalid`). Wire shapes are from official OMP .15/.16 providers and tests, not actual accounts or stock OMP runs. The mock reports the version only to select the normal Desktop compatibility path. The current time stamps are manufactured within the runner, independently aged per account; hashes of generated config/catalog/usage are recorded.

| Case | Expected actual native Settings / Picker behavior |
| --- | --- |
| funded16, EN dark compact | Fresh ordinary 100% warning + confirmed credit funding: limited, not exhausted. Exact decimal; separate zero hard blocked, unlimited + exact fractional balance, stale 128-digit balance and old age, merged fresh envelope with unknown credit age and neutral funding. Spark/unknown models remain exhausted; unrelated provider's unexpected credit block absent. |
| denied16, RU light compact | Known non-quota refusal at 99.95% and 99.9% is neutral unavailable with actual percent/remaining; partial account retains independent Spark. Credit-billed seat's explicit exhausted cap at 90% remains exhausted. Contradictory cap+credit funding is unknown, ordinary unavailable; no cross-account admission. |
| reserve16, ZH dark compact | Active effective fail-closed reserve 0, true 100% remaining 0: baseline exhausted despite raw positive credit funding. Separate other provider unchanged. |
| legacy15, EN system preference compact | Fresh positive ordinary warning100 from .15 is limited; no normalized credit section. Spark/unknown/other unchanged. |

Each case opens the normal Settings button and Providers tab, expands exact account identities through real host clicks, uses keyboard Enter for an account summary, checks localized raw balance/funding/age/status/route and raw quota meter ARIA values, and checks credit region geometry/no horizontal overflow. It opens the normal Models tab and actual ModelPicker, verifies all four catalog status badges and availability ordering, navigates with ArrowDown, Escape restores the picker trigger, Tab/Shift+Tab stay within Settings and Escape returns focus to opener. It does **not** click an unavailable model or save a draft. The witness records only bounded trusted click/keydown metadata using a passive page listener, never dispatches DOM events, sets a DOM value, focuses an element through JS, reads storage, or invokes product IPC directly. Existing host scrollIntoView is used only for screenshot framing; not counted as native keyboard/mouse evidence.

A passing receipt requires all four cases, 15 account checks across them, exact four models per case, unchanged fixture bytes, no PTY, unchanged settings during browsing, no additional usage query during browsing, trusted input checks, exact app/fixture absence before each case and after stopping each app and at final cleanup (Linux also requires owned start-identity absence), exact source/tree/fixture/host/binary hashes, and two app-owned PNGs per case (one account and one picker). The independent validator checks exact receipt identity, case matrix, bounded PNG signature/frame, bytes and SHA-256, with a fixed nine-file evidence inventory. Actual screenshot and result paths are only `RUNNER_TEMP/credit-native-evidence`. Upload that fixed allowlist, never fixture/profile directories, raw CLI logs, driver output or a desktop capture. Review actual PNGs for compact RU/EN/ZH layout and readability before native GO; the witness's geometry checks are not equivalent to visual review. Physical OS accessibility tooling/IME, stock provider behavior, live balances, production installer/updater and Stable acceptance are outside this witness.

Local evidence: Node syntax checks, fixture matrix, push guard, exact synthetic process-scope and closed receipt parser tests passed. The compiled fixture and real hosted process preflight are required before the actual app build. No local Rust compiler, Windows/WebView2 or Linux/WebKitGTK execution is available here, so neither the fixture binary nor native behavior is claimed tested. The coordinator must independently review this proof source and use the exact approved hosted execution before claiming native acceptance.
