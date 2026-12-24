# OMP Desktop behavior reference

[← README](../README.md#english) · [Русский](FEATURES.ru.md)

This reference describes the current source tree. Check an installed version against its [release notes](https://github.com/Omnividente/omp-desktop/releases). It does not certify installer or production-package acceptance.

Start with [installation](../README.md#installation). See also [privacy and providers](PRIVACY.md#english), [release preparation](RELEASES.md), and the [proposal register](PROPOSALS.md).

## Projects and session selection

- Assign an optional group to an added project in the Projects rail to filter the list without switching projects or opening sessions.
- Project sidebar with persisted recent workspaces. Use the star next to a project to keep it at the top, even after it leaves the recent list and if it has no session history. Up to 24 favorites are stored on this device. An unavailable folder listed only because it is a favorite stays visible so you can remove its star without opening it. Removing a project from the sidebar also clears its favorite. Toggling the star does not start OMP.
- The **Quick navigation** button searches built-in screens: project overview, open-tab search, project message search, settings, resource details and runtime incidents. Use Ctrl/Cmd+Shift+P outside text fields and the terminal, then use Up/Down and Enter. It does not launch a new terminal or send input.

- From **Git worktrees**, add a linked folder to Projects without switching projects or starting a terminal. Desktop rechecks the link before saving.
- In **Git worktrees**, check and refresh the Git branch recorded for the selected folder. Detached HEAD shows a short commit. This reads local metadata without launching Git or OMP; a linked folder requires its main checkout to also be added to Desktop.
- On the project overview, **Prompt draft** keeps one explicitly saved text per project in the current Desktop profile. Copy is separate: opening, editing or saving the draft does not launch OMP, send text, or modify project files. Clear the editor and save to remove the saved draft. This is local storage, not a backup or a place for secrets.
- In a verified saved history of the selected project, **Use text as project draft** opens the loaded user-message text in the editor without using the clipboard or starting OMP. An existing saved draft stays in the editor until you choose to replace it, and storage changes only on Save. Incomplete or unrecognized histories and another project's sessions do not offer the action.
- In **Project templates**, choose **Use template source in draft** after explicitly reading a template from the selected added project. The editor receives the already loaded literal Markdown (including front matter and unexpanded arguments), without another file read or a clipboard action. An existing saved draft remains until you explicitly replace the editor text and then Save; closing without saving preserves it. Empty or over-16,384 UTF-16-code-unit sources cannot be staged. The source file, OMP and terminal input are not changed.

- If a remembered project folder is missing after an external move, select the old project and choose its new folder. Review both paths before confirming. Desktop updates its recent-project entry and retains a custom name saved against the exact old path. It may not recover a name saved through a previous link. Choose the directory itself, not a path through a link. Files and saved history are never moved by this action. Existing independently saved project entries are not overwritten.

- To add projects, drop folders from the file manager onto the project sidebar. Drops outside the sidebar are ignored. **Open folder** remains available without drag and drop.

- On Home, the separate Read button beside each recent session opens its saved history without launching OMP. Resuming a session remains a separate action.
- Project overview can compare the last completed text answer found in two saved sessions of that project. Filter by title, model or path, choose two sessions and click Read answers. Each side shows the exact file, answer timestamp and the model recorded on that answer, when known. A later session model change is not used for attribution. If OMP saved usable token counts on that exact answer, the panel also shows recorded input including cache, cache reads/writes, and output. Desktop displays OMP’s recorded counters without summing the turn. Depending on the adapter, they may already include work across several steps. They are not a provider quota or billing data. For that same answer, the panel shows OMP's recorded request duration and time to the first token when valid; missing measurements remain unknown. The first token may not be the first visible text, and request time is not total turn time. It shows notices for partial history or a shortened long answer. This is a local plain-text snapshot, not a diff or a full history export. No terminal starts and no session file is modified.

- In **Compare saved answers**, choose **One session** to compare any two distinct answers in a captured list of up to eight most recent completed text answers found in the existing bounded history reader. One explicit **Read recent answers** verifies the chosen history and retains at most 128 KiB of text per answer; omitted earlier answers, partial history and cropped answers are marked separately. The selectors identify rows within this capture, not persistent source IDs. Model, token counts and timing belong to the same saved answer record. Choosing either row does not read the file again, and a changed session snapshot requires an explicit new read. No terminal starts and no history or settings are changed.

- On a project’s Home, **Recent history in other projects** lists up to eight already discovered sessions from other visible projects. Opening one reads its saved history without switching projects or starting OMP. Search the existing metadata by title, session ID, recorded model, project name/path or history file path. Paste an absolute file path (including Windows Copy as path quotes) for exact spelling lookup, or an exact project folder to narrow results. Windows drive-letter case and separators are accepted; case and Unicode components remain distinct, and project-folder trailing separators are ignored. Exact ID or file path takes priority over broader matches before the eight-row cap. Search rows show full paths, IDs and recorded models; choosing a row is always explicit, even when IDs repeat. Message contents are not searched and no file is read until you choose a result.

- Home distinguishes the latest session from an explicitly selected resume target. Recent-session launch actions are disabled when OMP is unavailable or another launch is pending; the independent Read action remains available.

- The last selected project is restored after a Desktop restart; an explicit `--project` takes precedence. If the launch folder is unavailable, Desktop retains the intent and offers Retry, another folder, or explicit continuation in the previous project. A background selection-save failure remains visible with its own retry action. Missing or hidden workspaces are not revived automatically, and no terminal starts without a user action.

- Overlapping project renames, additions and removals preserve every successful change; completing a background operation or import does not undo a newer project selection.

- Project paths retain their exact spelling, including valid leading or trailing whitespace; display-name normalization does not change directory identity. Empty or whitespace-only paths are rejected.

- A project can keep up to eight named launch presets, each with a chat model and optional reasoning setting. In the Sessions panel, open **Launch preset** to add, edit or remove a preset; when there are several, choose one before clicking its named launch button. The launch button shows the preset’s requested model and reasoning level. **OMP default** leaves the level unset; **Automatic** explicitly requests automatic reasoning. Desktop does not substitute a model absent from its loaded catalog. OMP resolves the selected model at launch. **New session** still uses normal OMP defaults; reopening history is unchanged. Launching a preset sends no message and does not edit global OMP configuration.
- To reuse a saved launch preset, choose **Copy to project** in the preset editor, select another added project by name and path, and confirm. This copies only the name, requested model and optional reasoning setting. The source preset and active project stay unchanged; no session starts. A matching name is not overwritten, and the same eight-preset limit applies.

- From Home, **Request model in a new session** requests the model recorded in the same project’s selected or latest saved OMP session. Desktop requires one exact, available match in the loaded catalog. OMP resolves the request at launch; the toolbar distinguishes requested from confirmed. This is a new session: it does not carry over history, scheduled prompts, reasoning, or a session’s pin.

- In a selected project, the `@` button opens a file picker and previews quoted Oh My Pi file references. Copy them explicitly, then paste after a space or on a new line in an OMP prompt. Desktop does not read the file contents, save the selection, or write to the terminal. Submitting the prompt can send file contents to the model. Select files again after moving or renaming them. The preview rejects names it cannot represent faithfully and currently accepts Linux absolute paths and Windows drive paths, not UNC paths. Relative references are optional and use the displayed project root. Use them from that root or a checkout containing the same files. Paths not written under the displayed root or with ambiguous spelling prevent the entire relative preview. Desktop does not resolve symbolic links or switch to absolute paths automatically.

- In a project overview, **Where was a file changed?** matches the exact filename or project-relative path in already discovered native session journals, up to eight per explicitly submitted batch. **Search older sessions** checks the next eight eligible sessions in newest-first order and replaces the previous results. **Find** restarts at the newest sessions. The query or a changed eligible session list resets the search; the result shows its range, unchecked older sessions and up to 24 matches. Some journals or rows can be missing, and other histories are not searched. The search reads recorded paths, counts and dates. Choose **View edits** on a result to see the inline edits recorded in that version of its session journal. If the journal changed, search again. Neither action opens the project file or the transcript, or starts a session.

- The project overview can remember one explicitly selected native OMP session as a local shortcut. Read requires a complete history whose verified path, ID, project folder and creation time match. OMP is not started. Desktop imports and copies are excluded because they can reuse the same identity; the shortcut does not identify a file generation. Clearing it does not change files or the recent list.

## Discovery and metadata

- Automatic discovery of standard OMP JSONL sessions. Unreadable files and unrecognized headers appear in a separate warning with paths and a retry action; other sessions remain available.
- **Project instructions** previews the selected added project's local `AGENTS.md`, `CLAUDE.md`, `.omp/AGENTS.md` and `.omp/RULES.md` as plain text, up to 64 KiB per UTF-8 file. It does not show the effective OMP prompt, follow references, open links, change settings, or start a session. Missing, unreadable and oversized files are distinguished.

- A scan warning does not dismiss an open reader whose history is absent from the result. Removal is reconciled on the next warning-free scan, even when the warning concerns another file; loaded text is not reread automatically.

- Sidebar summaries use bounded JSONL prefix and tail regions rather than the entire history. Once dialogue presence and a fallback title are known, subsequent message and tool-result payloads are not materialized as JSON trees; title, model, and thinking events in the read regions still update the summary. Nested JSONL files in same-stem artifact directories are not listed as separate sessions.

- On resume, the runtime watcher reads at most a 2 MiB JSONL prefix and a 2 MiB tail, plus boundary and anchor bytes, without emitting historical events. New appends are read in full; an incomplete row stays buffered until completion and is emitted once. A current title at the beginning takes precedence over an older tail title.

- The full scan needed for replay protection is deferred until file replacement: a retained original-file handle is validated and read only up to its captured initial EOF. If that snapshot is no longer available, recovery uses a unique known tail boundary; without one, ambiguous history becomes a new baseline while subsequent appends continue arriving. Desktop does not rewrite or delete history for this optimization.

- Session selection and rename drafts use the JSONL path, not only `id`, so imported sessions with the same ID in different projects do not replace each other. Late background history discovery and a superseded terminal launch do not override the user's tab choice.

- Search, open, and resume existing sessions. Clearing search keeps the input focused. Selecting a search result reveals its row in the full long list and retains focus belonging to that selection without overriding a newer user action.

- Session search matches canonically equivalent Unicode (NFC) without rewriting persisted IDs, paths or titles. Recorded model intersects text search and uses the saved summary model, not every model in a dialogue. Expand all / Collapse all manage session chains; search and model filters disable these actions to preserve manual expansion.

- To change the model and optional reasoning level for one resume, open the saved transcript and expand **Resume with a different model**. Leave effort unchanged to let OMP choose it. This reopens the same history, not a copy or a new preset. OMP may apply the override without writing new model and effort events during startup. The toolbar can remain unconfirmed until it receives fresh runtime evidence. If the running OMP version and model support it, enter `/effort` in the session’s own terminal to choose from the active model’s levels.
- On the home of an added project, **New session** shows what was read from that folder’s `.omp/config.yml`: the literal `modelRoles.default` selector and the separate `defaultThinkingLevel` field. A colon suffix is shown as written; it may be part of a model ID. This is not a prediction of the active pair: other settings and session presets can override it. The preview does not read other config files or change the launch arguments. Provider-qualified model names, role references such as `@slow`, and comma-separated lists are shown as written. If one field cannot be previewed, the other is still shown.
- With OMP 19.6.1 and later, a new tab does not guess the model or reasoning level from saved configuration. Until OMP records the model and level in this session, the reasoning control is disabled. To set a level before the first response, choose **Model and reasoning…** next to **New session** on the workspace overview (OMP 19.6.1+ stable), use a launch preset, or select a level in the OMP terminal. The one-time chooser starts only after you select an available model and reasoning level. It does not show the project’s configured plan or save settings or presets. The toolbar labels your requested model and level as “Requested” until confirmed. The model can also be selected separately without cycling the level.
- On an ordinary new session, the toolbar explains while it waits for OMP to confirm the model and reasoning level. This waiting state does not indicate that OMP ignored your settings.
- After `/new`, Desktop clears the previous selection. If the new session does not report its model, the field stays unconfirmed. Desktop sends no synthetic message and does not restart the process. A late refresh from an older terminal cannot reset a newer selection.
- In an idle terminal in the catalog’s own profile, Desktop can offer a focus shortcut while the level is unconfirmed. The `/effort` hint is conditional: this terminal’s OMP version and model must support it. The button focuses the terminal just like clicking it; it does not type the command, submit input, or change the level.

- Handoff transitions are tracked without restarting: the current session stays at the root of an expandable group, archived predecessors are nested below it, and search preserves the full lineage. Deep chains use iterative processing rather than recursive traversals.

## Providers and models

- If a role selector matches several catalog entries, Settings shows that ambiguity instead of reporting one provider’s availability. Qualify the selector as `provider/model` to see an exact catalog route. If a slash-containing ID matches another provider rather than an exact qualified entry, Settings leaves resolution to OMP instead of claiming absence or choosing the route. Desktop does not change the selector or choose the live provider.
- Primary-provider pinning is stored per session: toggling it while idle restarts the exact `--session` target with a local no-model/usage-fallback overlay and transfers the pin to the active continuation after handoff. Focus returns to the switch after restart unless the user chose another control; attaching the replacement terminal does not override that choice.

- Desktop Proxy Mode is enabled per provider in Settings: new and restarted sessions receive a local overlay that keeps fallback within the selected provider without overriding OpenAI Codex transport. OMP settings and model/provider capabilities determine WebSocket or SSE behavior. The old forced `openaiWebsockets: off` is removed from the generated overlay on the next terminal start or restart; already-running sessions are unchanged.

- The Providers screen shows individual accounts from `omp usage`, per-model-family limits, reset windows, disabled credentials, and estimated route availability. The same screen can temporarily disable any provider through `disabledProviders`, delete custom providers, and add OpenAI- or Anthropic-compatible APIs with automatic `/models` discovery. Chat Completions, Responses API, and Anthropic Messages include protocol explanations; new provider IDs are normalized to lowercase. Account identifiers are masked in the backend; API keys use Desktop's protected credential storage, are not written to `models.yml`, and are not returned in settings snapshots. The profile label identifies the last loaded OMP catalog, not the active session profile or the destination for edits. An unrecognized profile is never shown as the default.

- In **Accounts and limits**, the report generation time is separate from the age of each account’s limit data. Account reports older than 10 minutes, or with missing, invalid or future fetch times, are marked even when the account is collapsed. Refresh can return retained reports; the displayed quotas and estimated routes remain as reported. Desktop does not infer a rate limit, a successful reset or a new provider read from the report time.

- Model discovery runs through `omp models refresh --json` when Desktop loads configuration: successful discovery repeats at most every 10 minutes, failed commands at most every 30 seconds. Refresh models and status explicitly refreshes discovery and usage with a separate 30-second cooldown; a readable cached catalog remains available after a refresh error. Refresh preserves unsaved settings and updates the session selector without Save. Thinking levels come only from OMP's catalog: Desktop does not invent capabilities or reconstruct provider errors omitted by a successful CLI response.

- Catalog stderr preserves a generic warning even with exit 0 and usable JSON, without reflecting raw diagnostics. A ModelPicker passport shows the selected catalog entry, context, output limit, declared input/reasoning and fixed/free/included/variable/unknown pricing. Missing fields remain unknown; zero rates alone do not mean free. A fixed catalog rate does not establish a separate charge or tell you whether your plan covers usage. Catalog entries do not prove the effective runtime route. ModelPicker name, status, thinking and passport share one conservative catalog identity; ambiguous bare IDs are not attributed to the first provider.

- Model search supports canonically equivalent Unicode. Comparing the selected model with the highlighted candidate shows only known catalog metadata; it neither changes the assignment nor probes provider capabilities.

- When an exact model is confirmed by the current session and other loaded providers use the same display name, the toolbar shows its provider below the model selector. The tooltip and accessible description identify the exact catalog selector. Waiting, requested and ambiguous model identities are not guessed; this is recorded model/provider identity, not proof of the account, routing or charges.

- The declared-image-input checkbox intersects model search without resetting the current model or thinking. It filters the catalog's `input: image` declaration, not actual provider image compatibility.

- Settings reuses the loaded OMP snapshot for up to 10 minutes for the same runtime; simultaneous main-window and Settings loads share one request. Expiry, a runtime change, or a save without a returned snapshot triggers a new read; explicit refresh remains available. Saves submit only changed roles, while untouched assignments are preserved from the fresh OMP configuration rather than the window's older snapshot. An empty selector clears only the specified role assignment.

- Settings → OMP operation → Terminal and output exposes the installed OMP’s confirmation controls for clearing a draft, stopping a response, and exiting. Only controls provided by that OMP version appear; verify changed behavior in a new OMP session.
- Settings → Models separates primary roles (`default`, `smol`, `slow`, `plan`), fallback chains and auxiliary roles. All 15 current builtin OMP roles and custom names from `modelRoles`, `cycleOrder` and `modelTags` are shown, even if unassigned. Model kinds are preserved: sessions select chat models, while image/tts/stt and other kinds remain available for corresponding roles. The CLI does not expose web-search capability, so OMP determines final compatibility for `web`.

## Agent definitions

- The agents subsection shows actual `reviewer`, `security-reviewer` and other definitions, their source, definition selectors, delegation availability and model override. Agent types are distinct from `modelRoles`: changes use `task.disabledAgents` and `task.agentModelOverrides`. Clearing an override restores inheritance; ordinary Save preserves ordered selector arrays. Enabling an agent allows delegation rather than invoking a reviewer after every response. Only changed fields with expected baselines are saved; other-agent updates survive, while same-agent conflicts require rereading settings.

- An agent definition passport shows observed tools/spawns/thinkingLevel/output/blocking/structured, observation time and separately revealed discovery context. It distinguishes absent/null/empty/unsupported/truncated; output describes shape, not schema contents. A declaration is not effective session permissions, prompts are not forwarded, and opening help does not modify drafts.

- Agent writes read only the global layer through `config list --scope global --json`; project and temporary overrides are not copied into user configuration. A CLI with verifiable scope support is required (OMP 18.13.3+); older CLIs report an agent-write error without blocking unrelated settings. If a project shadows the saved edit, Desktop reports it and rolls back the transaction-owned write.

- Agent discovery covers the public bundled export, the OMP user agents directory, nearest `.omp/agents` for Desktop's last workspace and accessible absolute `extensions` roots. Relative extensions, installed/marketplace plugins and transient session definitions are not exhaustively enumerated; this limit is explained as help in the agents section rather than an OMP status warning. Actual catalog read failures remain warnings. A `configured` row represents saved settings without a known definition, and the runtime ultimately resolves inheritance in session cwd. Catalog refresh adds newly discovered rows without discarding drafts.

- Agent search filters the loaded catalog by name, description, and source without changing assignments or delegation flags.

## Import, copy and deletion

- Idempotent OMP and Codex JSONL import with skip, update, and copy modes: JSONL is capped at 256 MiB; related artifacts are copied transactionally without links and capped at 512 MiB, 10,000 entries, and 16 directory levels. After a partial Codex import, successful items are deselected so a retry includes only failed items. Failure reasons remain in the dialog with 20 files per page; an active-session refusal includes a localized explanation while preserving the original diagnostic. An interrupted JSONL/artifact update is recovered on the next session scan. Large Codex lists render only visible rows without limiting session selection.

- Codex discovery honors `CODEX_HOME`. Search over loaded titles, projects, models, and previews retains hidden selections and reports their count; the list is virtualized. The target project is visible before confirmation and captured for the submitted batch.

- Saved-session deletion coordinates JSONL, artifacts, and settings pins through a transaction journal. A pre-commit error preserves original data; recovery after process interruption completes a consistent rollback or commit rather than reporting partial history loss as success.
- In **Dialogue + service**, saved OMP shell commands show the exact inline output as plain, searchable text. If OMP marked it truncated, the reader labels it as partial. It never runs the command or reads a full-output log. Context-excluded commands (`!!`) are not shown; command output is not part of dialogue search or export.

- Individual Codex file selection is locked while an import batch is pending, alongside the other controls. Selection becomes available after a failure; a late click cannot suggest that a file joined the already submitted batch.

- The copy action on a saved session row copies history and attachments into a chosen project through the existing importer. The original is retained and no session starts automatically. Only skip and new-copy modes are available, not history overwrite; the action is unavailable for a running session.

- Session copy accepts a known project or the system folder picker and writes only after explicit confirmation. Invalid UTF-8 is rejected before creating a result, without lossy conversion. A post-write list refresh failure preserves known per-item outcomes with a separate warning rather than inviting a blind repeat of a confirmed success.

- After creating a new copy, Open new copy starts the exact new file only on a separate click. Existing skipped destinations and copies missing from the refreshed list are never opened from this dialog. Desktop sends no prompt. This action is unavailable for copies that contain scheduler records, are too large to verify, or contain malformed records.

## History and completed answers

- In saved history, **Dialogue + service** marks compactions found in the loaded portion. Use **Go to last compaction** to jump to the last such record in file order. The method is shown only when OMP records a recognized value, not inferred from warnings or settings. The after value is an estimate, not the size of the next request. The marker does not expose the summary or show which boundary the current model replays. **Dialogue only**, search and message copying do not include it.

- When opening a saved transcript, Desktop can show the count and earliest local due time from a complete, readable OMP 19.4 `/schedule` snapshot. OMP may send those prompts after resume. This is not live or delivery status; an absent notice does not establish an empty queue. Unsent prompt bodies in scheduler snapshots are omitted from service rows, search and transcript copies. Desktop does not change the queue or start OMP to read it.
- In a fully loaded history, bookmark one user or assistant message per session. **Go to bookmark** returns to it after restarting Desktop. Desktop keeps up to 128 recently set bookmarks on this device, without storing message text or changing the history file. Messages without a verifiable source ID cannot be bookmarked; Desktop refuses to jump from a partial snapshot or when the source session path, ID, creation time, or working folder no longer matches.
- Use the star on a verified message in a complete loaded history to pin it as a reference, separately from the single reading bookmark. Open the same history later and select a pinned message to jump directly to it, or remove that pin. The picker previews only the currently loaded text; Desktop stores only exact source identity on this device. It keeps up to eight pins per session and 128 pins on the device, with a bounded storage size. At a limit it asks you to remove a pin explicitly, rather than replacing an older one. Unverified, missing or partial history cannot be used to jump to a pin; the saved mark can still be removed. The project bookmark list and the single reading bookmark are unchanged.
- OMP labels created with `/tree` are available as read-only shortcuts in a complete saved dialogue. Pick a label and use **Go to OMP label** to jump to its message without starting OMP or changing the active branch. The list excludes labels on non-dialogue entries and is separate from the local Desktop bookmark.
- Open **Message bookmarks** in the project overview to jump to a marked message in that project, even in a session outside the recent cards. It reads only the selected history; OMP does not start.
- The search button in the project sessions header searches message text in up to 20 recent sessions, only after explicit submission. The current project is the default; choose another visible project by name and path without switching the workspace. Choose **All visible projects** if you do not remember the project. The 20-session limit is shared across projects. Use **Search more** to check another batch of sessions not yet submitted, even from the same day. Each batch replaces the displayed results; **Search** restarts with the newest. Matches show their project. To reach older sessions, optionally set **Updated on or before**. It uses each session’s last update date, not the message date. The selected local day is included and the search still checks at most 20 sessions. It searches user and assistant dialogue; tool output and thinking are omitted. It reads small bounded windows at the start and end of long files and reports partial/skipped coverage. Open a match to filter its transcript by the same phrase without starting OMP.
- In a project's history, open **Scheduled prompts** to see matching sessions ordered by their earliest saved due time. The current project is the default; choose **All visible projects** to see recorded queues across the loaded visible project catalog in one list, with exact project names and paths. Change scope without switching projects or rescanning files. Queues are recorded snapshots, not live delivery status; an absent row does not establish an empty queue. It uses complete file summaries of up to 4 MiB each, as last read; an omitted session does not prove that its queue is empty. This read-only panel doesn't start OMP, switch tabs, or display unsent text. It omits ambiguous IDs and requires the exact recorded project path.

- Selecting or creating a terminal tab reveals its header horizontally. A new explicit request for the same tab also reveals it; ordinary updates preserve manual strip scrolling and do not scroll ancestor panels.

- Large transcripts use bounded reads: the UI shows the beginning and latest entries and explicitly marks the omitted middle. Malformed records in the read portion and an incomplete final line are reported separately; reading never changes the source file.
- A complete saved OMP transcript can show the process exit recorded as its last entry, with local time. No marker is inferred from missing output, and this is not live terminal status. Reading never resumes the session.

- Show answer reveals a saved answer above the terminal, with Markdown, tables, code-block and whole-message copy controls, and answer navigation. New and restored answers start collapsed. The panel only appears once there is a saved answer or a read error. You can open a saved answer while OMP is running without losing the terminal or its draft; Reread file is unavailable during a run. The panel reads persisted answers from the current session’s JSONL, not terminal output, and excludes tool calls, reasoning and aborted answers. Saved answers are available when you resume a session after restarting Desktop.

- When “Expand completed answers to fill the pane” is on, opening or selecting an answer while OMP is idle can hide the terminal. Escape within the full-pane answer collapses it and returns focus to the terminal. A new request brings the terminal back; the answer only fills the pane again after you open or select it while OMP is idle.

- Latest loaded answer jumps to the end of the current completed-answer snapshot and expands the panel. It does not reread the file, acknowledge reading or promise the last answer of a live branch.

- Completed-answer reads validate JSON without materializing user messages, tool results or service records as JSON trees. Unrelated window updates do not rerender an unchanged answer's Markdown; switching between idle tabs preserves the selected answer, display mode and scroll position.

- Read above the current terminal opens the latest saved messages in Dialogue only mode without stopping OMP or changing the input draft. This is a JSONL snapshot: new records appear after Reread file, without sending a model request.

- Transcripts render Markdown headings, lists, quotes, tables and separate code blocks. Copy block preserves its text, indentation and blank lines without fences; messages offer visible-text and original-Markdown copy actions. Source view and latest-message navigation are available. HTML stays literal, remote images are not loaded automatically, and links use Desktop's guarded actions.

- A closing code fence can end with spaces or tabs. “Copy block” keeps the code’s indentation and final line break, but excludes the fence and any following paragraph. You can still search the paragraph or use “Copy Markdown” to copy the original message.

- In a large saved transcript, **Browse in parts** opens a section near the omitted middle. Earlier and Later read 1 MiB blocks with bounded boundary lookahead and display only plain-text questions and answers. To return directly to a distant part, enter its number and choose **Go to part**. Only the requested part is read; typing a number does not load it. **Find in this part** checks the already loaded dialogue for the first literal, case-insensitive match. **Search next parts** checks up to four later parts per explicit action, with the same verified snapshot; it stops on the first match, shows its excerpt and opens that exact checked part without rereading. Without a match, the reading page stays in place and the next search continues after the checked range. Earlier and unchecked parts and skipped or unreadable records are not searched; start from another part to check farther back. This is not exhaustive full-history search, and Desktop copy/export actions and OMP are unavailable here. If the file changes between parts, return to the overview and refresh it. No session files are edited.

- **Wrap code lines** makes long code lines fit the formatted transcript. It is off when the reader opens, and never alters source Markdown or copied text. Switching it keeps the visible active search match, or the reading message if the match is out of view.

- Transcript search scans all loaded visible text in the selected mode, not just onscreen rows: `Ctrl+F`, an occurrence counter, next/previous navigation and highlights across Markdown formatting and link labels. Queries are literal and Unicode case-insensitive; occurrence counts and navigation are not capped. A compact index stores UTF-16 offsets. Each mounted entry materializes at most 512 highlight ranges, centered around the current match in its entry; each entry renders at most 512 `mark` elements, including match fragments across Markdown nodes. The current match retains a highlight anchor; full text and copying are never truncated. `Escape` clears a nonempty query without closing the reader; with an empty query it closes the reader. The middle omitted by bounded file reads is not searched.

- Aa optionally makes transcript search case-sensitive; case-insensitive matching remains the default. Session details describe the loaded snapshot rather than live OMP. Jump to one of the first 100 loaded user messages. In ordinary modes, copy the loaded dialogue as Markdown independently of search/display filters. Copy is bounded to 4 Mi UTF-16 code units, refuses overflow rather than silently truncating, and is not a complete session export; inspect private data before sharing.

- Use **Saved branch** in the transcript reader to view only the dialogue on the last branch saved by Oh My Pi. It is not necessarily the branch selected in a running terminal. Search, Source view and individual message copy stay in this branch; bulk dialogue copy and Open and reread are not available in this mode. If Desktop cannot verify the branch, it shows no branch dialogue and does not fall back to the full history. Choose an ordinary mode to return explicitly. Nothing is written to the session and no OMP process is started.

- **Save loaded dialogue (.md)** writes the same bounded Markdown excerpt to a new file in a folder you choose. It does not use the clipboard, reread history, or include tools or attachments. Search and display filters do not limit the excerpt. Existing files are not replaced: if `omp-dialogue.md` already exists, the app chooses the next available numbered name. Cancelling does not create a file. The excerpt can contain private data; it is not a backup.
- If saved answers have usable OMP measurements, **Answer timings** lists up to 20 of the longest requests in the loaded reader view. The two columns show time to the first model token and the recorded duration of the request, not elapsed time for the whole turn. OMP's first-token measurement depends on the provider and can precede the first visible text. A missing first-token measurement is shown as missing, not estimated. Select an answer preview to find its message in the transcript. Reading timings does not start OMP, contact the provider or change history.
- Session details → Models and thinking lists at most the last 100 recognized model and thinking-level events in the loaded history, in recorded order. It distinguishes the recorded selector from the recorded effective thinking level. Role markers for session-level switches are not presented as roles. It flags an explicit runtime fallback without showing raw failures. Rows can come from different branches; this is not current runtime state or per-answer model attribution. No session is launched or changed.
- Session files shows a read-only list of paths from the saved native Oh My Pi file-change journal for the selected history. Literal paths, the number of recorded changes, and the last recorded time do not describe the current Git diff, undo an operation, or account for all edits. The panel never opens those files or reads journal blobs. A journal has no independent session ID: it is selected by Oh My Pi’s native sidecar location, not treated as an authenticated audit log. An absent, redirected, busy, incomplete, or oversized journal is reported as unavailable.
- In **Session files**, **View edits** shows the text and removed-line counts that Oh My Pi stored inline for the selected path. It reads no project files, original contents or external blobs, does not apply or revert any edit, and is not a current Git diff. If the journal changed after the file list opened, reopen Session files to read the new snapshot.

- Opening a transcript from the sidebar remembers the message and offset during the current Desktop run; sessions keep independent positions and nothing is written to JSONL. Rereading preserves the position, and switching source/formatted views keeps the current message. `Tab` focuses the transcript viewport for arrows, `PageUp` / `PageDown`, `Home`, and `End`.

- Resizing the window preserves the visible message and its intra-message offset, clamping the offset if the message becomes shorter. Both explicit Clear search buttons return focus to the search field; latest-message navigation reaches the bottom even for an oversized message and does not steal focus.

- **Select messages** copies only the explicitly checked user and assistant messages to the system clipboard as Markdown, in transcript order. Selections outside the viewport stay counted. Rereading or changing the transcript clears the selection; no empty or oversized excerpt is copied.

## Terminals and rendering

- While reading scrollback, the jump-to-bottom button counts new line feeds up to "999+". Rewrapped lines and initial replay do not count. On resize the view tries to keep the top line in place while it remains in the buffer.
- Releasing over disabled controls, switching tabs or losing window focus ends selection scrolling. Right-click a selection to choose Copy.
- If scrolling misbehaves, click the clock in the upper right within a minute, then choose a folder. The local omp-terminal-scroll.json file contains up to 60 seconds of event counts, dimensions, positions and output volume. It excludes text, commands, paths and session identifiers. The snapshot is taken on click and saved only on request.

- The terminal toolbar can set a different text size in each open tab (8–32 px). The Default option follows Settings; a tab override is not saved and does not change other tabs or restart Oh My Pi.
- **Recently closed tabs** in the top bar lists up to eight individually closed tabs with saved OMP sessions during the current Desktop run. Pick one to open a new terminal for the same history; the previous terminal output and unsent input are not restored. Unavailable or changed histories cannot be selected. Opening the list does not start OMP.
- The pencil button gives the active terminal a temporary working name, even before a session is saved. The name is searchable alongside the automatic title, and Reset restores the automatic name. This changes neither the saved session title nor the running process; closing the tab discards its working name.
- From the project overview, save one list of up to 16 running session tabs with discovered history across projects. After restarting Desktop, open any still-available history individually. Nothing starts automatically. The list is local to the Desktop profile; it stores only history identities, not input or terminal contents. Removing the list does not delete session files. Saving requires file identity support from the local filesystem; histories replaced since opening or saving are not silently reused.
- Choose **Choose tabs to save** on the project overview to save only selected running session histories (1–16), even when more than 16 eligible tabs are open. Names and exact file paths distinguish similar sessions. Other terminals keep running; changing the selection or cancelling does not change the stored list. Desktop replaces the list only after the selected histories pass the existing file-identity verification. If a selected tab changes or closes, review the selection before saving. Save all remains available for up to 16 eligible tabs.


- Multiple concurrent terminal tabs.

- Alt+Shift+Left/Right on a header reorders its tab. Open-tab search matches title/path and explicitly focuses the selected terminal. Close successfully exited tabs selects only exit-success tabs without a model switch or input recovery. Running/failed/unknown tabs remain. Closed terminal output is discarded, including utility output not stored in JSONL; saved session history is retained.
- In title/path search, release Enter to select the only match or the focused result. Holding Enter keeps the focus in the picker so key repeats do not reach the terminal. If you released Enter outside Desktop and a click does not switch tabs, press and release Enter in the picker. If the picker stays open, click the result again.
- Open-tab search also offers a terminal-text mode. Check up to 256 recent display rows in the current xterm buffer of up to 12 filtered tabs (current first, then from the end of the strip), without visiting each tab. In a fullscreen alternate buffer it cannot find scrollback outside that buffer. A match is within one display row. The picker shows only the matching tabs, not terminal snippets, and rechecks the match before focusing the tab. It does not read saved transcripts, store output, or send or launch anything.

- In open-tab search, use **Tab status** to show running tabs, exited tabs, or tabs where OMP is waiting for tool approval. The approval filter follows the current run’s indicator. It can be combined with title/path, terminal-text, or new-answer filters. Filtering does not select a tab or respond to the tool request.

- The split-view button previews the live terminal of another open tab without moving input or tab selection. Click its normal tab to interact; the preview removes itself when that tab closes. The preview jumps to the latest output and fits the existing PTY to the smaller pane; it does not restart the process. A narrow workspace stacks the panes. The preview is not saved across Desktop restarts.
- An open background tab is marked when Desktop observes new saved answer text. The tab picker can show only those tabs. Selecting a marked tab clears its marker; old history, tool steps and errors alone do not count. Markers do not persist after restart.
- When the running OMP session records an outstanding tool confirmation, Desktop marks that terminal tab and its entry in open-tab search. OMP 19.4.0 was checked. The cue is based on readable records for the current run; if they are unavailable, it may be absent. Open the terminal to review and respond directly in OMP. Desktop does not confirm, decline, or change the runtime settings.

- Closing the final terminal tab restores lost focus to Home's New session action, to Open folder when no workspace is selected, or to another enabled Home action when launching is unavailable. Restoration requires focus to have belonged to the removed interface; canceled closes and a newer focus choice outside it are respected. An initially empty workspace is not autofocused.

- Closing the main window asks before stopping active terminals. **Keep open** or dismissing the dialog leaves them running; Desktop does not save unsubmitted terminal input when closing. If a terminal is starting or switching, wait for that operation and try again. An idle window closes normally. This applies to the window close action, not an operating-system shutdown or updater relaunch.

- The Selected project overview button to the left of the terminal tabs opens Home without closing terminals. Selecting a tab or resuming a session returns to the terminal; overview navigation is disabled during launch and Desktop update installation.

- A real native PTY with resize, interrupt, and reliable process cleanup. Refitting after a font or tab change keeps terminal and PTY dimensions synchronized and restores focus if fitting fails. Refitting the active terminal after layout or visibility changes redraws the full viewport even when the grid dimensions are unchanged; there is no periodic redraw, buffer reset, or process restart.

- The cursor remains visible but does not blink on Windows or Linux, avoiding continuous idle animation. A new display for the same PTY receives complete retained replay; redelivery of already displayed packets does not duplicate output.

- On Windows, Desktop maintains legacy VT input for ConPTY: an isolated helper disables Win32 input mode `9001` before each input write, including after the runtime re-enables it. Arrow keys, `Delete`, and mouse cursor movement are not split into a standalone `Escape` and literal ANSI tails. User input bytes are forwarded unchanged; OMP files are not patched. Closing the PTY stops its helper.

- On Linux, the active visible terminal attempts to use xterm's WebGL2 renderer; an unavailable or lost context falls back to the built-in DOM renderer on the same terminal, preserving the PTY, buffer, input, and selection. Inactive or hidden tabs release their WebGL context. Another attempt is allowed after a size, font, display-scale, or hide/show change, not on new output. Cursor blinking and smooth-scroll animation are disabled. Live output is coalesced into 50 ms windows without dropping bytes or reordering ANSI sequences; the first chunk after idle, a pending 256 KiB batch, and process exit flush immediately. This limits ordinary stream writes to approximately 20 per second without slowing OMP execution or input delivery. Layout changes do not recreate the terminal, clear its buffer, or restart its PTY. The application does not change drivers or CPU power limits. Windows rendering is unchanged.

- During fitting after a WebGL grid, font, or display-scale change, Linux recreates only the GPU surface at the final size. The terminal remains visible across completed-answer show/hide changes and the next request in the same tab; the terminal, PTY, buffer, and input are preserved. Ordinary output does not recreate the renderer.

- On Linux, simple WebGL ASCII rows are processed directly with a glyph cache for 64 `(bg, fg, ext)` tuples; Unicode, combined characters, extended attributes, cursor rows, selection, decorations, and character joiners retain their corresponding normal xterm paths. The fallback DOM renderer does not regenerate unchanged rows: it compares exact cell data and cursor/link state, and preserves equal DOM nodes in changed rows. Characters, colors, cursor, selection, theme, font, and link underlines continue to update. A frame-rate cap does not substitute for processing output. The build pins xterm 6.0.0 and addon-webgl 0.19.0 and checks update and cache-invalidation sites so a dependency change cannot silently disable the optimization.

- Reassigning the same WebGL atlas with identical canvas pages preserves uploaded textures. Changed pages or page versions still update textures; a new GPU renderer after context loss uploads them again.

- On Linux, Settings does not blur the terminal behind it; rotating indicators and refresh buttons, the moving progress bar, and shimmer placeholders are disabled. Loading status, warnings, data, and refresh controls remain available without continuous animation.

## Settings and recovery

- Configurable OMP executable, session root, models, language, and fonts. Settings → General → Interface text scale enlarges application text from 100% to 200%, persists across restarts, and does not change the independent terminal font size. Settings → General also offers the «Expand completed answers to fill the pane» option, which is off by default.

- Every integer terminal font size from 8–32 px is selectable. Settings categories support Up/Down, Home/End and one tab stop. Prefers-reduced-motion disables subsequent xterm smooth scrolling without recreating the terminal; Linux still uses zero duration.

- Desktop chrome has an independent theme preference: Dark by default, Light, or System. It applies only after a successful Save, persists across process restarts, and does not change ANSI, truecolor, or the OMP terminal theme.

- Save acknowledges the submitted snapshot; edits made while the request runs remain available for the next save. Escape, the close button and backdrop require confirmation for unsaved settings and cannot dismiss a pending Save. Cancel remains an intentional exit without cancelling an already submitted write; its late successful completion produces a separate notice.

- Settings, transcripts and OMP/Codex import dialogs contain keyboard focus: `Tab` / `Shift+Tab` cycle through available controls, `Escape` respects nested controls, and closing restores focus to the available opener. While a native select has focus, `Escape` does not close the dialog, even when its popup is already closed: first `Tab` to a different control type or use the close button. An import cannot be dismissed while it is running.

- Opening the model picker focuses search immediately. `Enter` in search selects the highlighted model; arrow keys enter the options. Background settings updates retain the active model by selector instead of resetting keyboard navigation. Model selection, `Escape`, and Done return focus to the trigger. Moving to another control is respected, and supported thinking modifiers are preserved.

- **Find a setting** searches common field and section names and the keys, labels and descriptions of loaded OMP operation settings. An exact operation key is listed first; refine broader searches beyond 20 displayed results. Press and release Enter on a unique result or exact key, or choose a result to reveal its control. A jump changes only operation filters that hide the destination; it never searches saved values or drafts, discards edits, or saves settings.

- Settings → General includes a keyboard shortcut reference with each action's scope; it does not rebind OMP keys.

- Deleting a session from its focused action returns focus to the list, even when it becomes empty, without stealing focus from another control the user chose. Codex import disables Select all for empty lists, during loading and during an import.

- When renaming a session, `Enter` saves the title and `Escape` discards the draft; successful completion or cancellation restores focus to the row. If the row subsequently leaves the search results, focus moves to the accessible list. A failed write retains the draft for retry, and late completion does not dismiss a newer editor. Ordinary blur saves without stealing the user's chosen focus.

- `Enter` while renaming a workspace saves the name and `Escape` discards the draft; completion of an editor-owned action restores an available workspace action. Ordinary blur saves without stealing focus; failed writes retain the draft, and late completion does not dismiss a newer editor.

- While WebView marks an IME composition, Enter/Escape in a project or session rename editor do not commit or discard the draft. Ordinary keys after composition and blur retain their existing contract. This is not a complete terminal IME/editor protocol.

- Initial OMP configuration failures appear in the main window with a retry action. Saving settings invalidates older configuration responses in both the main window and Settings; if the save returns no OMP snapshot, both views request a fresh one. Ordinary Save errors remain visible in the main window, including late failures after Settings closes. Structured settings-unavailable failures use the single recovery screen without queuing a duplicate notification after a successful Retry. Desktop settings recovery can open the settings folder even when `settings.json` itself is inaccessible.

- Errors from Open folder, Retry, and starting with defaults appear inside the recovery card. The original reason remains visible and actions can be retried; a generic failure does not dismiss recovery.

- Partial recovery of malformed settings preserves the chosen language and a backup of the original file without extracting secret values from damaged JSON.

- Removing the last stored credential leaves an authoritative empty snapshot: an old fallback does not restore it after restart. Partial native-store failures retain the desired-state journal for reconciliation; CLI errors and snapshot warnings receive backend masking of known secrets. Recognized secret assignments are redacted with spaces or tabs before `:` / `=`; ordinary token counters remain visible.

- Saving only language, fonts, or the Desktop theme neither reloads the OMP catalog nor mutates credentials. An explicitly selected OMP executable is authoritative: an unavailable path reports an error instead of silently launching another installation.

- If OMP is unavailable, Settings shows up to five localized version-probe reasons: source category and failure type, without raw stderr, environment values, or internal paths from the error. This limit does not truncate installation search; successful discovery clears previous failures.

- The interface supports Russian, English, and Simplified Chinese. The document language follows the saved Desktop preference; Settings and its discard confirmation follow the local draft. Cancel and a failed Save do not relabel the main interface.

- OMP operation exposes numeric, boolean and enum settings supported by the installed runtime: search, categories, changed-only filtering and reset to the OMP schema default. Saving checks conflicts; project settings retain precedence and running processes are not restarted.
- **Settings → OMP operation → Agent behavior:** if OMP advertises both `steeringTarget` options, choose where Enter sends a plain message while the agent is working. Send it directly to the agent or get an answer in a side conversation, which forwards only requests that need action. If the side conversation does not take the message, it goes directly to the agent. This setting does not reroute commands, loop input or audio. The field shows OMP's effective setting. Reset removes the profile choice without pinning a default (v19.8.11 defaults to `steer`; v19.8.12 to `aside`). Opening Settings doesn't change anything or send terminal input.
- **Settings → OMP operation → Agent behavior:** for runtimes advertising `modelRoleStorage`, choose where later role edits in `/models` go when no preset is active. **Choose project or profile** leaves the destination up to the OMP picker. **Session only**, if supported, also keeps preset switches from changing the startup preset. Saving this policy does not edit project roles or change the current model.

## Resources and diagnostics

- The resource monitor reports available RAM, swap pressure, free space for sessions, the workspace and temporary files, plus RSS for Desktop and direct OMP processes. A project change or visibility return during a sample queues one catch-up for the current state; periodic ticks do not accumulate a backlog. It never terminates processes or deletes data automatically.

- In **Resources → Session history size**, see the largest visible projects and history files, based on the last session list. This is the total file length from the known JSONL entries, not allocated disk space, attachments, archives or caches. Incomplete coverage is marked. Opening the summary does not rescan or delete files.

- For a matching PID of a running tab, resource rows add its current title and cwd without changing RSS or sample time. This is UI context, not stronger process identity, PID-reuse protection or descendant-tree accounting.
- On Windows, **Process memory** reads the working set of each available process belonging to the selected running tab. It is an on-demand snapshot, not an aggregate or a periodic scan. Shared pages can be present in more than one row; unmeasurable processes are not shown as zero.

- Resource monitoring offers explicit refresh and navigation to a running tab; navigation rechecks both terminalId and PID against the current tab.

- Incident-kind and Unicode text search intersect the other filters without changing stored records or global counts. Eviction preserves the final active fallback of each independent role while the bound can retain those roles.

- In the Runtime Incident Center, Save raw output writes the retained PTY window to a new private `logs/captures/<capture>/` directory containing `output.bin` and `metadata.json`. Concurrent saves do not overwrite previous captures; a failed write removes only its own incomplete result, displays the cause, and permits a retry.

- Incident filtering uses exact terminalId intersected with Active/Resolved/All; counters and Clear all resolved remain global. Capture boundaries and a secrets warning appear before saving; truncated captures show the number of dropped bytes.

- Raw capture is bounded to a 2 MiB window, not the entire session history. Metadata records the timestamp, byte count, sequence boundaries, and dropped bytes. Binary output is not stripped of ANSI or secrets: inspect and redact it before sharing. Directories and files follow Desktop's existing private-access policy: Unix `0700`/`0600` and protected Windows ACLs.

- An unavailable path does not abort other resource measurements: the panel shows a partial result with the path and reason. The next sample clears the warning after recovery; missing paths are never replaced by an ancestor disk. An error without a snapshot displays a warning rather than a successful check.

## Navigation, links and keyboard

- The project sidebar has persisted expanded, compact and auto-hide modes (`Ctrl+B`). Auto-hide and global shortcuts do not interfere with import or transcript dialogs; after removing a workspace, lost focus returns to Open folder without stealing focus from another control the user selected.

- Drag the divider between Projects and Sessions to resize the project list, or use the buttons next to it. With the divider focused, Up and Down adjust the height. Double-click or press Enter to restore the default. Desktop remembers the height after restart.

- The first keyboard navigation link, Skip to workspace, focuses the main landmark, including Home without terminals. It does not select a session or move focus outside a modal or startup-recovery guard.

- Click the current project in the top bar to search all known projects by name or full path, even with the rail hidden. Enter opens a single match; Escape returns to the top bar. Switching opens the project overview without launching or closing a terminal.

- The expanded project rail supports name/path search and local Default/Name ordering with natural numeric comparison. Search does not select a project, and a nonempty query reveals full paths. Ordering is not persisted between launches. Home can explicitly copy the selected project path verbatim without normalization. In both project searches on Windows, either slash works in folder paths. A full drive or network share path in double quotes matches the whole path, not neighboring folders with a similar name. On Linux, backslashes and quotes stay literal.

- Full Unicode session titles are available on hover and keyboard focus. A new session title updates in the tab and session list together; until OMP generates one, the first user message provides the fallback. Selected terminal text can be added to the current input as an explicit quote via Reply or the right mouse button, while sending remains under user control. `Ctrl+A` visibly arms the current OMP input for clearing; mouse movement is limited to safely recognized wrapped lines.

- Dates in lists and recent sessions use the current local timezone, including a timezone change while Desktop is running. Calendar dates include the year; relative-time thresholds are unchanged.

- Links in the terminal and transcript use system applications: web URLs open in the browser, while supported project documents and `file://` / `local://` / `artifact://` targets open in their associated application. The context menu can separately reveal a file in its folder; programs, scripts and unknown types are revealed but never launched. Read selectors, spaces, Cyrillic paths and session headers after a title slot are supported. Selected text has a Copy menu action, alongside Reply in terminals.

- `Tab` / `Shift+Tab` from a context-menu item restore the transcript or terminal focus without forwarding that Tab to the PTY. If focus remains outside the menu, its normal Tab handling is preserved.

- Opening a terminal link or folder ends the mouse gesture on button release: moving the pointer after a click does not continue selecting text. Deliberately selecting link text does not follow the link.

- In the current OMP input, `Ctrl+Z` uses the logical Latin key, including AZERTY/QWERTZ; non-Latin layouts retain the physical Z fallback and AltGr is left untouched. `Ctrl+Backspace` / `Ctrl+Delete` delete a word, `Shift+Enter` adds a line, and `Ctrl+Enter` submits a follow-up. `Ctrl+C` copies selected text or interrupts when nothing is selected; `Ctrl+V` uses OMP's native clipboard handling, including images, while `Ctrl+Shift+V` pastes uncollapsed text. `Ctrl+Y` retains OMP yank semantics rather than redo; ordinary interface fields keep standard WebView shortcuts.

- In agent tabs, non-composing Backspace/Delete keydown with an xterm screen selection is consumed instead of calculating deletion from screen cells. Selection remains available for Copy/Reply; ordinary typing and Ctrl+A then Backspace without a selection retain existing behavior. This is a narrow guard, not an OMP semantic editor or a general IME guarantee.

## Session ownership and launch

- Cross-process ownership of session JSONL uses an OS lease: active resume/discovered/delete/import operations hold the lock through Update-import atomic replacement and transaction recovery. An active session is not overwritten; first-path publication agrees with the lease and UI tab. Stale metadata requires explicit reclaim. Crash remnants are retained in bounded quarantine; silent automatic takeover is not performed.

- A second launch with `--project <path>`, `-p <path>`, or a positional path forwards the workspace to the existing window and restores its focus. Relative paths resolve against the second process's working directory, not the first window's. Ambiguous Windows paths relative to another drive (for example, `C:repo` when launched from `D:`) are explicitly rejected: supply an absolute path instead.

- The `--` delimiter ends project-flag parsing: the next argument is a literal path, even if it looks like `--project=repo`. Explicit flags before the delimiter retain their precedence.

## Update channels

- Desktop offers stable releases by default. Settings → General → Offer prerelease versions includes prereleases only after Save; Cancel discards the draft, and the saved choice survives restart. Turning it off neither downgrades an already installed newer version nor installs anything automatically.

- GitHub's `prerelease` flag determines the channel, not a SemVer suffix: plain `0.9.11` can be a prerelease. The native updater selects the highest strictly newer compatible release with a complete inventory, matching manifest and authenticated signature metadata. Prereleases are labeled in the notice and a separate pre-install confirmation.

- Changing channels immediately retires the old offer; late old-channel responses cannot restore it or block a fresh check. An unknown Save outcome blocks installation until the persisted channel is read back, without automatically repeating Save, downloading or installing.

- Clicking the Desktop version starts a manual update check. OMP and Desktop update notices share a non-overlapping stack; background update offers do not cover modal controls. Installation with running terminals requires confirmation before downloading; cancellation leaves them running. New terminal launches and provider-pin restarts are blocked during confirmation and installation. Installation cannot start while a terminal launch or restart is pending; cancellation and installation failure release the gate.

- If the SDK confirmed installation but a relaunch call returning to the app failed, the next explicit retry performs relaunch only, without downloading or installing again; active-terminal confirmation is checked again. State lives in the current native process, not a durable installation journal. On Windows the SDK exits after launching the external installer; that transition alone is not proof of successful installation.

- One codebase and installable packages for Windows and Linux.

Use the magnifier in the Oh My Pi terminal, or **Ctrl+Shift+F** when it has focus, to find literal, case-sensitive text in that tab’s current terminal buffer. Enter selects the next match; Shift+Enter selects the previous one. Escape closes the search and returns to the terminal. The search does not send its query to Oh My Pi or search saved session history. If Oh My Pi switches to its fullscreen screen, its current buffer does not include the normal scrollback. Very large buffers can exceed the search limit, especially when lines wrap.

### Saved side questions

In the saved transcript, open **Side questions (/btw)** to read the questions, answers and follow-ups that Oh My Pi saved separately from the main dialogue. Desktop never starts or resumes OMP, sends a request, or opens nested agents’ histories for this view. The window shows saved text and saved status, not a live inference indicator. Long text and omitted entries are marked; a missing or blocked archive is not an empty saved history. Attachments, on-disk display title sidecars, and internal errors are not displayed.
