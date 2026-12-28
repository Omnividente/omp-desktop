import { confirm } from "@tauri-apps/plugin-dialog"
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import type { Lang } from "./i18n"
import { extensionLabel } from "./extensionLabels"
import {
  extensionRequest,
  extensionInstallBlock,
  extensionCapabilityStamp,
  type ExtensionCapabilityNotice,
  type ExtensionItem,
  type ExtensionCapability,
  type ExtensionRequest,
  type ExtensionResult,
} from "./extensions"
import "./ExtensionsPanel.css"

type Props = { language: Lang; project: string | null }
type Warnings = NonNullable<ExtensionResult["warnings"]>
const warningKey = (warning: Warnings[number]) =>
  `${warning.scope}:${warning.kind}:${warning.status}`
const uniqueWarnings = (warnings: Warnings) =>
  Array.from(new Map(warnings.map((w) => [warningKey(w), w])).values())
const noInstallEvidence: ExtensionCapability[] = []

// Reveal the result and its initiating control together, when possible,
// within the existing Settings scroller only. Never scroll the app/window.
function revealFeedback(scroller: HTMLElement, block: HTMLElement, anchor: HTMLElement | null) {
  const viewTop = scroller.getBoundingClientRect().top + scroller.clientTop
  const viewBottom = viewTop + scroller.clientHeight
  const rect = block.getBoundingClientRect()
  let top = rect.top
  let bottom = rect.bottom
  if (anchor?.isConnected && anchor.closest("article") === block.closest("article")) {
    const control = anchor.getBoundingClientRect()
    if (Math.max(bottom, control.bottom) - Math.min(top, control.top) <= scroller.clientHeight) {
      top = Math.min(top, control.top)
      bottom = Math.max(bottom, control.bottom)
    }
  }
  if (bottom - top > scroller.clientHeight || top < viewTop) {
    scroller.scrollTop += top - viewTop
  } else if (bottom > viewBottom) {
    scroller.scrollTop += bottom - viewBottom
  }
}

const pages = ["installed", "catalog", "updates", "history"] as const
type Page = (typeof pages)[number]
const kinds = ["skill", "mcp", "plugin"] as const
const sources = {
  skill: ["github", "local", "registry"],
  mcp: ["manual", "npm", "pypi"],
  plugin: ["plugin", "marketplace"],
}
const catalogs = { registry: "skill", "mcp-registry": "mcp", marketplace: "plugin" } as const
type Catalog = keyof typeof catalogs
const isPausedSource = (source?: string) => source === "registry" || source === "marketplace"
const sha = /^[a-f\d]{40}$/i
const version = (v: string) => (sha.test(v) ? v.slice(0, 10) : v)
const keyOf = (item: ExtensionItem) =>
  JSON.stringify([item.kind, item.scope, item.source, item.name])
function target(
  { kind, name, scope, source, revision }: ExtensionItem,
  op: string,
): ExtensionRequest {
  return { op, kind, name, scope, source, revision }
}
function updateRequest(item: ExtensionItem): ExtensionRequest {
  return {
    ...target(item, "update"),
    version: item.kind === "plugin" ? undefined : item.latest || undefined,
  }
}
function available(item: ExtensionItem) {
  return item.latest !== "" && item.latest !== item.version
}
function canUpdate(item: ExtensionItem) {
  return (
    available(item) &&
    item.actions.includes("update") &&
    !isPausedSource(item.source) &&
    !item.modified &&
    !["pinned", "ignore"].includes(item.policy)
  )
}
function canAuto(item: ExtensionItem) {
  return (
    item.enabled &&
    !item.issue &&
    !item.modified &&
    item.scope === "user" &&
    item.actions.includes("check") &&
    item.actions.includes("update") &&
    ((item.kind === "skill" &&
      item.source.startsWith("https://github.com/") &&
      sha.test(item.version)) ||
      (item.kind === "mcp" && /^\d+\.\d+\.\d+(?:\+[\w.-]+)?$/.test(item.version)))
  )
}
function validJson(value: string) {
  try {
    const parsed: unknown = JSON.parse(value)
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
  } catch {
    return false
  }
}

function Editor({
  language,
  project,
  initial,
  capabilities,
  checking,
  onReload,
  onSave,
  onCancel,
}: Props & {
  initial: ExtensionRequest
  capabilities?: ExtensionResult["capabilities"]
  checking: boolean
  onReload?: () => void
  onSave: (request: ExtensionRequest) => void
  onCancel: () => void
}) {
  const t = (key: string) => extensionLabel(language, key)
  const [draft, setDraft] = useState(initial)
  const {
    kind = "skill",
    source = "github",
    scope = "user",
    name = "",
    value = "",
    version = "",
    op,
  } = draft
  const edit = op !== "install"
  const sourcePaused = !edit && isPausedSource(source)
  const block = !edit ? extensionInstallBlock(capabilities, { kind, scope, source }) : null
  const installBlock = checking && block === "contractPending" ? "contractChecking" : block
  const canReload =
    !checking &&
    !sourcePaused &&
    (block === "contractPending" || block === "lockContract" || block === "pluginContract")
  const config = op === "configure" || source === "manual"
  const pkg = source === "npm" || source === "pypi"
  const needsName = kind !== "skill" || source === "registry"
  const needsValue = config || pkg || !needsName
  const invalid = config && !!value.trim() && !validJson(value)
  const patch = (change: Partial<ExtensionRequest>) => setDraft({ ...draft, ...change })
  const placeholders: Record<string, string> = {
    registry: "@scope/skill",
    marketplace: "plugin@marketplace",
    plugin: "@scope/plugin",
  }
  return (
    <div
      className="ext-editor"
      onKeyDown={(event) => {
        if (
          event.key === "Enter" &&
          event.target instanceof HTMLInputElement &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
    >
      <strong>
        {t(edit ? op : "add")}
        {edit && `: ${name}`}
      </strong>
      {!edit && (
        <div className="ext-controls">
          <label>
            {t("kind")}
            <select
              value={kind}
              onChange={(e) => {
                const next = e.target.value as keyof typeof sources
                setDraft({
                  op,
                  kind: next,
                  source: sources[next][0],
                  scope: next === "plugin" ? "user" : scope,
                })
              }}
            >
              {kinds.map((k) => (
                <option key={k} value={k}>
                  {t(k)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("source")}
            <select
              value={source}
              onChange={(e) =>
                setDraft({
                  op,
                  kind,
                  source: e.target.value,
                  scope: e.target.value === "plugin" ? "user" : scope,
                })
              }
            >
              {sources[kind as keyof typeof sources].map((s) => (
                <option key={s} value={s} disabled={isPausedSource(s)}>
                  {t(s === "plugin" ? "pluginPackage" : s)}
                  {isPausedSource(s) ? " (" + t("paused") + ")" : ""}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("scope")}
            <select value={scope} onChange={(e) => patch({ scope: e.target.value })}>
              <option value="user">{t("user")}</option>
              {project && source !== "plugin" && <option value="project">{t("project")}</option>}
            </select>
          </label>
        </div>
      )}
      {sourcePaused && <p className="ext-muted">{t("sourcePaused")}</p>}
      {installBlock &&
        !sourcePaused &&
        !(installBlock === "npmPluginRoot" && kind === "plugin" && source === "plugin") && (
          <p className="ext-muted">{t(installBlock)}</p>
        )}
      {!edit && kind === "plugin" && source === "plugin" && (
        <p className="ext-muted">{t("npmPluginRoot")}</p>
      )}
      {scope === "project" && <code>{project}</code>}
      {needsName && !edit && (
        <label>
          {t("name")}
          <input
            autoComplete="off"
            value={name}
            placeholder={placeholders[source]}
            onChange={(e) => patch({ name: e.target.value })}
          />
        </label>
      )}
      {config ? (
        <>
          <label>
            {t("json")}
            <textarea
              spellCheck={false}
              autoComplete="off"
              rows={7}
              aria-invalid={invalid}
              value={value}
              onChange={(e) => patch({ value: e.target.value })}
              placeholder={'{"type":"http","url":"https://example.org/mcp"}'}
            />
          </label>
          {edit && <span>{t("redacted")}</span>}
          {invalid && <span role="alert">{t("invalidJson")}</span>}
        </>
      ) : (
        needsValue && (
          <label>
            {t(pkg ? "package" : source === "local" ? "path" : "url")}
            <input
              autoComplete="off"
              spellCheck={false}
              value={value}
              onChange={(e) => patch({ value: e.target.value })}
              placeholder={
                !pkg && source !== "local"
                  ? "https://github.com/owner/repo/tree/main/skills/example"
                  : undefined
              }
            />
          </label>
        )
      )}
      {!edit && (pkg || source === "plugin" || source === "registry") && (
        <label>
          {t("version")}
          <input
            value={version}
            placeholder="1.2.3"
            onChange={(e) => patch({ version: e.target.value })}
          />
        </label>
      )}
      <div className="ext-controls">
        <button
          type="button"
          className="button primary"
          disabled={
            sourcePaused ||
            !!installBlock ||
            invalid ||
            (needsName && !name.trim()) ||
            (needsValue && !value.trim())
          }
          onClick={() =>
            onSave({ ...draft, name: name.trim(), value: value.trim(), version: version.trim() })
          }
        >
          {t(op === "configure" ? "save" : op)}
        </button>
        {canReload && onReload && (
          <button type="button" className="button secondary" onClick={onReload}>
            {t("reload")}
          </button>
        )}
        <button type="button" className="button secondary" onClick={onCancel}>
          {t("cancel")}
        </button>
      </div>
    </div>
  )
}

type ManagerProps = Props & { onRuntimeVersion?: (version: string) => void }

export function ExtensionsPanel(props: ManagerProps) {
  return <Manager key={props.project} {...props} />
}

function Manager({ language, project, onRuntimeVersion }: ManagerProps) {
  const runtimeVersionHandler = useRef(onRuntimeVersion)
  useEffect(() => {
    runtimeVersionHandler.current = onRuntimeVersion
  }, [onRuntimeVersion])
  const t = (key: string) => extensionLabel(language, key)
  const errorText = (error: unknown) => t(error instanceof Error ? error.message : "failed")
  const sourceLabel = (id: string) => {
    if (id === "plugin") return t("pluginPackage")
    if (id === "http") return "HTTP"
    return Object.hasOwn(catalogs, id) || ["local", "github", "pypi", "manual"].includes(id)
      ? t(id)
      : id
  }
  const date = (seconds: number) => new Date(seconds * 1000).toLocaleString(language)
  const [page, setPage] = useState<Page>("installed")
  const [data, setData] = useState<ExtensionResult>()
  const [events, setEvents] = useState<ExtensionResult["history"]>()
  const [results, setResults] = useState<ExtensionItem[]>()
  const [source, setSource] = useState<Catalog>("registry")
  const [query, setQuery] = useState("")
  const [kind, setKind] = useState("")
  const [scope, setScope] = useState("")
  const [editor, setEditor] = useState<ExtensionRequest>()
  const [expanded, setExpanded] = useState<ExtensionItem>()
  const [busy, setBusy] = useState("loading")
  const [status, setStatus] = useState("")
  const [errors, setErrors] = useState<string[]>([])
  const [operationWarnings, setOperationWarnings] = useState<Warnings>([])
  // A single row owns only feedback from its current action. Historical
  // warnings remain in the common summary and may concern a different row.
  const [feedbackTarget, setFeedbackTarget] = useState<{ key: string; language: Lang }>()
  const [actionWarnings, setActionWarnings] = useState<Warnings>([])
  const [inventoryStale, setInventoryStale] = useState(false)
  const [installAuthority, setInstallAuthority] = useState<{
    language: Lang
    capabilities: ExtensionResult["capabilities"]
  } | null>(null)
  const currentInstallAuthority = useRef<typeof installAuthority>(null)
  const installListRun = useRef(0)
  const listPending = useRef<number | null>(null)
  const currentCapability = useRef<ExtensionCapabilityNotice | null>(null)
  const attemptedCapability = useRef<ExtensionCapabilityNotice | null>(null)
  const pendingCapabilities = useRef(new Map<string, number>())
  const capabilityRefresh = useRef<Promise<void> | null>(null)
  const [checking, setChecking] = useState(false)
  const foreground = useRef(0)
  const [capabilitySignal, setCapabilitySignal] = useState(0)
  // Undefined capabilities from a successful legacy list are not the same
  // as no current list evidence. Keep installed rows usable independently.
  const installCapabilities =
    installAuthority?.language === language ? installAuthority.capabilities : noInstallEvidence
  const alive = useRef(false)
  const reserveList = useCallback(() => {
    const ticket = ++installListRun.current
    listPending.current = ticket
    currentCapability.current = null
    currentInstallAuthority.current = null
    return ticket
  }, [])
  const acceptList = useCallback((ticket: number, list: ExtensionResult, lang: Lang) => {
    if (!alive.current || installListRun.current !== ticket) return
    const stamp = extensionCapabilityStamp(list.capabilityAuthority, list.capabilityGeneration)
    currentCapability.current = stamp
    for (const [authority, generation] of pendingCapabilities.current) {
      if (!stamp || authority !== stamp.authority || generation <= stamp.generation)
        pendingCapabilities.current.delete(authority)
    }
    setData(list)
    if (list.runtimeVersion) runtimeVersionHandler.current?.(list.runtimeVersion)
    // An early completion newer than this list's settled snapshot already
    // invalidated its install admission; never publish that stale allow.
    const newer =
      stamp && (pendingCapabilities.current.get(stamp.authority) ?? 0) > stamp.generation
    const authority = newer ? null : { language: lang, capabilities: list.capabilities }
    currentInstallAuthority.current = authority
    setInstallAuthority(authority)
    setInventoryStale(false)
  }, [])
  const finishList = useCallback((ticket: number) => {
    if (listPending.current === ticket) listPending.current = null
    if (alive.current && pendingCapabilities.current.size) setCapabilitySignal((n) => n + 1)
  }, [])
  const noticeCapability = useCallback((payload: ExtensionCapabilityNotice) => {
    const notice = extensionCapabilityStamp(payload?.authority, payload?.generation)
    if (!notice || notice.generation === 0) return
    const current = currentCapability.current
    if (!current && listPending.current === null) return
    if (current && notice.authority !== current.authority) return
    if (current?.authority === notice.authority && notice.generation <= current.generation) return
    const attempted = attemptedCapability.current
    if (attempted?.authority === notice.authority && notice.generation <= attempted.generation)
      return
    const pending = pendingCapabilities.current
    if ((pending.get(notice.authority) ?? 0) >= notice.generation) return
    // Events can precede the first list response. Keep only a small bounded
    // set of early authorities and match them against that actual response.
    if (!pending.has(notice.authority) && pending.size >= 8) {
      const oldest = pending.keys().next().value
      if (oldest !== undefined) pending.delete(oldest)
    }
    pending.set(notice.authority, notice.generation)
    if (current?.authority === notice.authority) {
      currentInstallAuthority.current = null
      setInstallAuthority(null)
    }
    setCapabilitySignal((n) => n + 1)
  }, [])
  const feedback = useRef<HTMLDivElement>(null)
  const inlineFeedback = useRef<HTMLDivElement>(null)
  const feedbackRun = useRef(0)
  const returnToDraft = useRef(false)
  useLayoutEffect(() => {
    if (busy || !returnToDraft.current) return
    returnToDraft.current = false
    // WebKit can leave the body focused after the native dialog closes.
    // Wait for the fieldset to be enabled, and respect focus moved elsewhere.
    const form = feedback.current?.parentElement?.querySelector(".ext-editor")
    const active = document.activeElement
    if (
      active === document.body ||
      active === feedback.current ||
      (form?.contains(active) && active?.matches(":disabled"))
    ) {
      const field = form?.querySelector("textarea") ?? form?.querySelector("input")
      field?.focus()
    }
  })
  const destination = scope || "user"
  const catalog = page === "catalog"
  const updates = page === "updates"
  const history = page === "history"
  const search = query.trim().toLowerCase()
  const inScope = (item: { scope: string }) => !scope || scope === item.scope
  const visible = catalog
    ? (results ?? [])
    : (data?.items ?? []).filter(
        (i) =>
          inScope(i) &&
          (!kind || i.kind === kind) &&
          (!updates || i.actions.includes("check") || i.actions.includes("update")) &&
          (!search ||
            [i.name, i.author, i.description, i.source, ...i.tools].some((s) =>
              s.toLowerCase().includes(search),
            )),
      )
  const log = history
    ? events?.filter(
        (e) =>
          inScope(e) &&
          [e.name, t(e.op), t(e.status)].some((v) => v.toLowerCase().includes(search)),
      )
    : undefined
  const inlineKey =
    !editor &&
    !catalog &&
    !history &&
    feedbackTarget?.language === language &&
    visible.some((item) => keyOf(item) === feedbackTarget.key) &&
    (status || busy || errors.length || actionWarnings.length)
      ? feedbackTarget.key
      : undefined
  const inlineWarnings = inlineKey ? uniqueWarnings(actionWarnings) : []
  const inlineWarningKeys = new Set(inlineWarnings.map(warningKey))
  const commonWarnings = uniqueWarnings([
    ...operationWarnings,
    ...(!catalog && !history && !editor ? (data?.warnings ?? []) : []),
  ]).filter((warning) => !inlineWarningKeys.has(warningKey(warning)))
  const checkable = visible.filter((i) => i.actions.includes("check"))
  const updatable = visible.filter(canUpdate)
  const needsQuery = source === "registry" && !search

  useEffect(() => {
    let ignore = false
    let subscription: Promise<UnlistenFn> | undefined
    alive.current = true
    const listRun = reserveList()
    // Subscribe before the first list: an automatic proof may complete before
    // its initial pending response arrives. Older adapters may not emit events.
    void Promise.resolve().then(async () => {
      if (ignore) return
      try {
        subscription = listen<ExtensionCapabilityNotice>("extensions:capability", ({ payload }) => {
          if (!ignore) noticeCapability(payload)
        })
        await subscription
      } catch {
        // The list remains usable without the optional notification.
      }
      // A language re-render can supersede an automatic refresh already in
      // flight. Let that read finish before issuing the current list.
      const pendingRefresh = capabilityRefresh.current
      if (pendingRefresh) await pendingRefresh
      if (ignore || installListRun.current !== listRun) return
      setInstallAuthority(null)
      try {
        const list = await extensionRequest({ op: "list", project })
        if (!ignore) acceptList(listRun, list, language)
      } catch (error) {
        if (!ignore && installListRun.current === listRun)
          setErrors([extensionLabel(language, error instanceof Error ? error.message : "failed")])
      } finally {
        if (!ignore) {
          finishList(listRun)
          if (installListRun.current === listRun) setBusy("")
        }
      }
    })
    return () => {
      ignore = true
      alive.current = false
      void subscription?.then((unlisten) => unlisten()).catch(() => undefined)
    }
  }, [project, language, reserveList, acceptList, finishList, noticeCapability])

  useEffect(() => {
    if (
      !alive.current ||
      busy ||
      foreground.current ||
      listPending.current !== null ||
      capabilityRefresh.current
    )
      return
    const current = currentCapability.current
    if (!current) return
    const generation = pendingCapabilities.current.get(current.authority)
    if (generation === undefined || generation <= current.generation) return
    pendingCapabilities.current.delete(current.authority)
    attemptedCapability.current = { authority: current.authority, generation }
    const listRun = reserveList()
    // A silent list only: never run the action feedback/focus path, reset the
    // editor, replay a mutation or treat the event as permission.
    setChecking(true)
    const refresh = Promise.resolve()
      .then(async () => {
        if (!alive.current || installListRun.current !== listRun) return
        setInstallAuthority(null)
        try {
          const fresh = await extensionRequest({ op: "list", project })
          acceptList(listRun, fresh, language)
        } catch {
          // No current install authority; existing independent rows remain.
        }
      })
      .finally(() => {
        if (capabilityRefresh.current === refresh) {
          capabilityRefresh.current = null
          if (alive.current) setChecking(false)
        }
        finishList(listRun)
      })
    capabilityRefresh.current = refresh
  }, [
    busy,
    capabilitySignal,
    installAuthority,
    project,
    language,
    reserveList,
    acceptList,
    finishList,
  ])

  function clear() {
    setFeedbackTarget(undefined)
    setActionWarnings([])
    setErrors([])
    setStatus("")
    setExpanded(undefined)
  }
  function go(next: Page) {
    clear()
    setPage(next)
    setQuery("")
    setKind("")
    setScope("")
    setResults(undefined)
    setEditor(undefined)
    if (next === "history") void load({ op: "history" })
  }
  async function run(task: () => Promise<void>, row?: string) {
    ++foreground.current
    const pendingRefresh = capabilityRefresh.current
    const focus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const runId = ++feedbackRun.current
    const scroller = row ? feedback.current?.closest<HTMLElement>(".settings-scroll") : null
    let interacted = false
    const markInteraction = () => {
      interacted = true
    }
    const markNavigation = (event: KeyboardEvent) => {
      if (
        ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", "Tab", " "].includes(
          event.key,
        )
      ) {
        markInteraction()
      }
    }
    // A long-running check must not pull the reader back after they deliberately
    // scroll, click elsewhere or navigate while waiting for its result.
    const interactions = ["wheel", "touchstart", "pointerdown"] as const
    for (const event of interactions)
      scroller?.addEventListener(event, markInteraction, { capture: true, passive: true })
    scroller?.addEventListener("keydown", markNavigation, true)
    setFeedbackTarget(row ? { key: row, language } : undefined)
    setActionWarnings([])
    setBusy("loading")
    setErrors([])
    setStatus("")
    try {
      if (pendingRefresh) await pendingRefresh
      if (alive.current) await task()
    } catch (error) {
      setErrors((old) => [...old, errorText(error)])
    } finally {
      --foreground.current
      setBusy("")
      if (alive.current && pendingCapabilities.current.size) setCapabilitySignal((n) => n + 1)
      requestAnimationFrame(() => {
        for (const event of interactions)
          scroller?.removeEventListener(event, markInteraction, true)
        scroller?.removeEventListener("keydown", markNavigation, true)
        if (!alive.current || feedbackRun.current !== runId) return
        const active = document.activeElement
        if (active === document.body) {
          if (focus?.isConnected && !focus.matches(":disabled"))
            focus.focus({ preventScroll: interacted })
          else {
            const form = focus?.closest(".ext-editor")
            const draft = form?.querySelector("textarea") ?? form?.querySelector("input")
            const target = draft?.isConnected ? draft : (inlineFeedback.current ?? feedback.current)
            target?.focus({ preventScroll: interacted })
          }
        }
        const block = inlineFeedback.current
        if (
          !interacted &&
          (active === document.body || active === focus) &&
          scroller &&
          block &&
          scroller.contains(block)
        ) {
          revealFeedback(scroller, block, focus)
        }
      })
    }
  }
  async function load(request: ExtensionRequest) {
    setExpanded(undefined)
    const listRun = request.op === "list" ? reserveList() : null
    if (listRun !== null) setInstallAuthority(null)
    try {
      await run(async () => {
        const result = await extensionRequest({ ...request, project })
        if (request.op === "catalog") setResults(result.items)
        else if (request.op === "history") setEvents(result.history)
        else if (listRun !== null) acceptList(listRun, result, language)
      })
    } finally {
      if (listRun !== null) finishList(listRun)
    }
  }
  function find() {
    if (needsQuery || busy) return
    setResults(undefined)
    void load({
      op: "catalog",
      kind: catalogs[source],
      source,
      value: query.trim(),
      scope: destination,
    })
  }
  function openEditor(initial: ExtensionRequest) {
    clear()
    setEditor(initial)
    const opener = document.activeElement
    const runId = feedbackRun.current
    requestAnimationFrame(() => {
      if (
        runId === feedbackRun.current &&
        (document.activeElement === opener || document.activeElement === document.body)
      )
        feedback.current?.focus()
    })
  }
  function inspect(item: ExtensionItem, configure = false) {
    void run(async () => {
      const { items } = await extensionRequest({ ...target(item, "detail"), project })
      if (!items[0]) throw new Error("missing")
      if (configure) openEditor({ ...target(item, "configure"), value: items[0].detail })
      else setExpanded({ ...item, detail: items[0].detail, tools: items[0].tools })
    }, keyOf(item))
  }
  function installBlocked(requests: ExtensionRequest[]) {
    const current = currentInstallAuthority.current
    const capabilities = current?.language === language ? current.capabilities : noInstallEvidence
    return requests.some((request) => extensionInstallBlock(capabilities, request))
  }
  function execute(requests: ExtensionRequest[], row?: string) {
    if (!requests.length) return
    const { op, policy } = requests[0]
    const mutating = op !== "check" && op !== "probe"
    if (mutating && inventoryStale) return
    if (op === "install" && installBlocked(requests)) return
    if (
      requests.some(
        (request) => ["install", "update"].includes(op) && isPausedSource(request.source),
      )
    )
      return
    void run(async () => {
      // A user action may have waited for a silent list. Do not confirm an
      // install against the authority invalidated by that completion event.
      if (op === "install" && installBlocked(requests)) return
      const runtimeInstall =
        op === "install" && requests.some((r) => r.kind === "mcp" || r.kind === "plugin")
      const confirmedAuthority = runtimeInstall ? currentInstallAuthority.current : null
      if (op !== "check") {
        const warning =
          op === "probe"
            ? t("probeWarning")
            : op === "remove"
              ? t("removeWarning")
              : ["install", "enable", "configure", "update", "rollback"].includes(op) ||
                  policy === "auto"
                ? t("codeWarning")
                : ""
        const rows = requests.map((r) => {
          const label = r.kind === "skill" && !r.name ? r.value?.split(/[?#]/, 1)[0] : r.name
          const pkg =
            r.op === "install" && (r.source === "npm" || r.source === "pypi") ? r.value : ""
          return [
            t(r.kind!),
            label,
            pkg,
            r.version && version(r.version),
            r.source && sourceLabel(r.source),
            t(r.scope!),
            r.scope === "project" ? project : null,
          ]
            .filter(Boolean)
            .join(" · ")
        })
        const title = t(policy || op)
        const unmanaged =
          op === "update" &&
          requests.some((request) =>
            data?.items.some(
              (i) =>
                i.kind === request.kind &&
                i.scope === request.scope &&
                i.name === request.name &&
                i.issue === "unmanaged",
            ),
          )
        const accepted = await confirm(
          [
            title,
            warning,
            unmanaged ? t("unmanaged") : "",
            op === "install" && requests.some((r) => r.kind === "plugin" && r.source === "plugin")
              ? t("npmPluginRoot")
              : "",
            op === "update" && requests.some((r) => r.kind === "plugin") ? t("pluginUpgrade") : "",
            policy === "auto" ? t("autoPausedChoice") : "",
            ...rows,
          ]
            .filter(Boolean)
            .join("\n"),
          {
            title: t("confirm"),
            kind: "warning",
            okLabel: op === "configure" || op === "policy" ? t("save") : title,
            cancelLabel: t("cancel"),
          },
        )
        if (
          !accepted ||
          !alive.current ||
          (op === "install" && installBlocked(requests)) ||
          (runtimeInstall && currentInstallAuthority.current !== confirmedAuthority)
        )
          return
      }
      let count = 0
      let attempted = 0
      let keepDraft = false
      const failures: string[] = []
      const warnings: NonNullable<ExtensionResult["warnings"]> = []
      for (const request of requests) {
        if (!alive.current) return
        setStatus(
          `${t(op)}: ${request.name || t(request.kind!)} (${++attempted}/${requests.length})`,
        )
        try {
          const result = await extensionRequest({ ...request, project })
          const item = result.items[0]
          // Informational auto-paused status describes current inventory, not
          // a historical action. Do not retain it after a fresh list changes.
          if (result.warnings)
            warnings.push(...result.warnings.filter((w) => w.status !== "auto-paused"))
          if (op === "probe") setExpanded(item)
          if (op === "check" && item)
            setData(
              (current) =>
                current && {
                  ...current,
                  checkedAt: Math.max(current.checkedAt, result.checkedAt),
                  items: current.items.map((i) =>
                    keyOf(i) === keyOf(item) ? { ...i, latest: item.latest } : i,
                  ),
                },
            )
          count++
          // A committed change with unsaved Desktop metadata must not be retried.
          // Reconcile before making additional changes in this batch.
          if (mutating && result.warnings?.some((w) => w.status === "metadata-failed")) break
        } catch (error) {
          if (
            editor &&
            requests.length === 1 &&
            op === "install" &&
            request.kind === "mcp" &&
            error instanceof Error &&
            error.message === "mcpInstallDeferred"
          ) {
            keepDraft = true
            break
          }
          // A bare error code does not establish whether the native write
          // occurred. It may also describe a failed post-command readback.
          const uncertain = mutating
          failures.push(
            `${request.name || t(request.kind!)} (${t(request.scope!)}): ${uncertain ? t("mutationUncertain") : errorText(error)}`,
          )
          if (uncertain) break
        }
      }
      if (!alive.current) return
      if (mutating && attempted) {
        // Even a rejected command may have changed native state. Never leave a
        // stale editor or old revisions available for a blind retry.
        if (!keepDraft) {
          if (op === "install") go("installed")
          setEditor(undefined)
          setExpanded(undefined)
        }
        const listRun = reserveList()
        setInstallAuthority(null)
        try {
          const fresh = await extensionRequest({ op: "list", project })
          if (!alive.current) return
          acceptList(listRun, fresh, language)
        } catch {
          if (!alive.current) return
          setInventoryStale(true)
          setData(undefined)
        } finally {
          finishList(listRun)
        }
      }
      setOperationWarnings((previous) =>
        mutating
          ? warnings
          : [...previous, ...warnings].filter(
              (w, index, all) =>
                all.findIndex(
                  (other) =>
                    other.kind === w.kind && other.scope === w.scope && other.status === w.status,
                ) === index,
            ),
      )
      if (row) setActionWarnings(warnings)
      returnToDraft.current = keepDraft
      setStatus(
        keepDraft
          ? t("draftKept")
          : `${t(mutating ? "confirmed" : "done")}: ${count}/${requests.length}`,
      )
      setErrors(failures)
    }, row)
  }
  function act(item: ExtensionItem, op: string) {
    const req = target(item, op)
    if (op === "detail" || op === "configure") inspect(item, op === "configure")
    else if (op === "track") openEditor(req)
    else if (op === "install" && item.source === "mcp-registry")
      openEditor({ ...req, source: "manual", scope: destination, value: item.detail })
    else if (op === "install" && !isPausedSource(item.source))
      execute([{ ...req, scope: destination, version: item.version }], keyOf(item))
    else if (op === "install") return
    else if (op === "update") execute([updateRequest(item)], keyOf(item))
    else execute([req], keyOf(item))
  }
  const batch = (items: ExtensionItem[], op: string) =>
    execute(items.map((i) => (op === "update" ? updateRequest(i) : target(i, op))))
  const add = () =>
    openEditor({
      op: "install",
      scope:
        (catalog && source === "marketplace") || (!catalog && kind === "plugin")
          ? "user"
          : destination,
      kind: catalog ? catalogs[source] : kind || "skill",
      source: catalog
        ? sources[catalogs[source]][0]
        : sources[(kind || "skill") as keyof typeof sources][0],
    })
  const empty = catalog
    ? results
      ? t("noMatches")
      : needsQuery
        ? t("queryRequired")
        : t("catalogHint")
    : history
      ? events?.length
        ? t("noMatches")
        : t("noHistory")
      : search || scope || kind
        ? t("noMatches")
        : updates && data?.items.length
          ? t("noChecks")
          : t("empty")

  const checkingRows =
    !editor && !history && (checking || visible.some((item) => item.issue === "contractPending"))
  const statusMessage = () => (
    <div role="status">
      {status || (busy ? t(busy) : checkingRows ? t("contractChecking") : "")}
    </div>
  )
  const errorMessages = () =>
    !!errors.length && (
      <div role="alert">
        {errors.map((error, index) => (
          <div key={index}>{error}</div>
        ))}
      </div>
    )
  const warningMessages = (warnings: Warnings) =>
    warnings.map((w) => (
      <div role="alert" key={warningKey(w)}>
        {!["metadata-failed", "auto-paused", "check-state-failed"].includes(w.status) &&
          `${t("incomplete")}. `}
        {t(w.kind)}, {t(w.scope)}: {t(w.status)}
      </div>
    ))

  return (
    <div className="extensions">
      <fieldset disabled={!!busy}>
        <legend className="sr-only">{t("title")}</legend>
        <div className="ext-controls ext-nav">
          {pages.map((p) => (
            <button
              type="button"
              key={p}
              className="button secondary"
              aria-pressed={p === page && !editor}
              onClick={() => go(p)}
            >
              {t(p)}
            </button>
          ))}
        </div>
        <p className="ext-muted">{t("independent")}</p>
        {!editor && (
          <>
            <div className="ext-controls">
              <label className="ext-search">
                {t("search")}
                <input
                  type="search"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    if (catalog) {
                      clear()
                      setResults(undefined)
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      if (catalog) find()
                    }
                  }}
                />
              </label>
              {catalog ? (
                <label>
                  {t("source")}
                  <select
                    value={source}
                    onChange={(e) => {
                      clear()
                      setResults(undefined)
                      setSource(e.target.value as Catalog)
                    }}
                  >
                    {Object.keys(catalogs).map((s) => (
                      <option key={s} value={s}>
                        {t(s)}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                !history && (
                  <label>
                    {t("kind")}
                    <select value={kind} onChange={(e) => setKind(e.target.value)}>
                      <option value="">{t("allKinds")}</option>
                      {kinds.map((k) => (
                        <option key={k} value={k}>
                          {t(k)}
                        </option>
                      ))}
                    </select>
                  </label>
                )
              )}
              {project && (
                <label>
                  {t("scope")}
                  <select
                    value={catalog ? destination : scope}
                    onChange={(e) => {
                      setScope(e.target.value)
                      if (catalog) {
                        clear()
                        setResults(undefined)
                      }
                    }}
                  >
                    {!catalog && <option value="">{t("allScopes")}</option>}
                    <option value="user">{t("user")}</option>
                    <option value="project">{t("project")}</option>
                  </select>
                </label>
              )}
              {catalog ? (
                <button
                  type="button"
                  className="button primary"
                  onClick={find}
                  disabled={needsQuery}
                >
                  {t("find")}
                </button>
              ) : (
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => void load({ op: history ? "history" : "list" })}
                >
                  {t("reload")}
                </button>
              )}
            </div>
            {scope === "project" && <code>{project}</code>}
            {catalog && isPausedSource(source) && <p className="ext-muted">{t("sourcePaused")}</p>}
            {!history && (
              <div className="ext-controls">
                {updates ? (
                  <>
                    <button
                      type="button"
                      className="button secondary"
                      disabled={!checkable.length}
                      onClick={() => batch(checkable, "check")}
                    >
                      {t("checkAll")} ({checkable.length})
                    </button>
                    <button
                      type="button"
                      className="button primary"
                      disabled={inventoryStale || !updatable.length}
                      onClick={() => batch(updatable, "update")}
                    >
                      {t("updateAll")} ({updatable.length})
                    </button>
                    {!!data?.checkedAt && (
                      <span className="ext-muted">
                        {t("checked")}: {date(data.checkedAt)}
                      </span>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    className="button secondary"
                    disabled={inventoryStale}
                    onClick={add}
                  >
                    {t("add")}
                  </button>
                )}
              </div>
            )}
          </>
        )}
        <div ref={feedback} tabIndex={-1} className="ext-feedback">
          {!inlineKey && statusMessage()}
          {inventoryStale && (
            <div role="alert">
              {t("refreshRequired")}{" "}
              {(catalog || history || editor) && (
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => void load({ op: "list" })}
                >
                  {t("reload")}
                </button>
              )}
            </div>
          )}
          {!inlineKey && errorMessages()}
          {warningMessages(commonWarnings)}
        </div>
        {editor ? (
          <Editor
            language={language}
            project={project}
            initial={editor}
            capabilities={installCapabilities}
            checking={checking || !!busy}
            onReload={inventoryStale ? undefined : () => void load({ op: "list" })}
            onSave={(request) => execute([request])}
            onCancel={() => {
              clear()
              setEditor(undefined)
            }}
          />
        ) : (
          <>
            {!busy &&
              !errors.length &&
              !inventoryStale &&
              !(history ? log?.length : visible.length) &&
              !(!catalog && !history && data?.warnings?.length) && (
                <p className="ext-muted">{empty}</p>
              )}
            {history
              ? log?.map((e, index) => (
                  <div className="ext-row ext-event" key={index}>
                    <span className="ext-muted">{date(e.time)}</span>
                    <strong>{e.name}</strong>
                    <span>{t(e.scope)}</span>
                    <span>{t(e.op)}</span>
                    <span className={e.status !== "ok" ? "ext-error" : ""}>{t(e.status)}</span>
                  </div>
                ))
              : visible.map((item) => {
                  const key = keyOf(item)
                  const open = expanded && keyOf(expanded) === key
                  const installed =
                    catalog &&
                    data?.items.some(
                      (i) =>
                        i.name === item.name && i.kind === item.kind && i.scope === destination,
                    )
                  const installBlock = catalog
                    ? extensionInstallBlock(installCapabilities, {
                        kind: item.kind,
                        scope: destination,
                        source: item.source,
                      })
                    : null
                  const policies = [
                    "manual",
                    "notify",
                    ...(canAuto(item) || item.policy === "auto" ? ["auto"] : []),
                    "pinned",
                    "ignore",
                  ]
                  const actions = [
                    "detail",
                    "check",
                    "configure",
                    "probe",
                    "track",
                    "enable",
                    "disable",
                    "rollback",
                    "remove",
                  ]
                  const manualUpgrade =
                    item.kind === "plugin" &&
                    !isPausedSource(item.source) &&
                    item.actions.includes("update") &&
                    !item.actions.includes("check") &&
                    !item.modified &&
                    !["ignore", "pinned"].includes(item.policy)
                  return (
                    <article
                      className="ext-row"
                      key={key}
                      aria-label={`${item.name}, ${t(catalog ? destination : item.scope)}`}
                    >
                      <div className="ext-summary">
                        <div className="ext-info">
                          <div className="ext-meta">
                            <strong>{item.name}</strong>
                            {item.version && (
                              <span title={item.version}>{version(item.version)}</span>
                            )}
                            {available(item) && (
                              <span className="ext-available" title={item.latest}>
                                {t("available")}: {version(item.latest)}
                              </span>
                            )}
                            {item.latest && !available(item) && <span>{t("current")}</span>}
                          </div>
                          <div className="ext-meta ext-muted">
                            <span>{t(item.kind)}</span>
                            <span>{t(catalog ? destination : item.scope)}</span>
                            <span>{sourceLabel(item.source)}</span>
                            {item.author && <span>{item.author}</span>}
                            {!catalog && <span>{t(item.enabled ? "enabled" : "disabled")}</span>}
                          </div>
                          {item.description && <p>{item.description}</p>}
                          {!catalog && item.policy === "auto" && (
                            <p className="ext-muted">{t("auto-paused")}</p>
                          )}
                          {!catalog &&
                            item.kind === "skill" &&
                            !item.modified &&
                            !item.issue &&
                            (item.source === "local" ||
                              item.source.startsWith("https://github.com/")) &&
                            item.actions.includes("detail") &&
                            !["update", "remove", "rollback"].some((op) =>
                              item.actions.includes(op),
                            ) && <p className="ext-muted">{t("skillWritesPaused")}</p>}
                          {installBlock &&
                            !isPausedSource(item.source) &&
                            installBlock !== item.issue && (
                              <p className="ext-muted">{t(installBlock)}</p>
                            )}
                          {item.modified && item.issue !== "modified" && (
                            <p className="ext-error">{t("modified")}</p>
                          )}
                          {item.issue && item.issue !== "contractPending" && (
                            <p
                              className={
                                [
                                  "unmanaged",
                                  "unsupported",
                                  "globalOverride",
                                  "shadowedRemoval",
                                  "globalFlagsUnknown",
                                  "lockContract",
                                  "probeCredentials",
                                ].includes(item.issue)
                                  ? "ext-muted"
                                  : "ext-error"
                              }
                            >
                              {t(item.issue)}
                            </p>
                          )}
                        </div>
                        <div className="ext-controls">
                          {!catalog && (manualUpgrade || canUpdate(item)) && (
                            <button
                              type="button"
                              className="button primary"
                              disabled={inventoryStale}
                              onClick={() => act(item, "update")}
                            >
                              {t("update")}
                            </button>
                          )}
                          {!catalog && (
                            <button
                              type="button"
                              className="button secondary"
                              aria-expanded={!!open}
                              onClick={() => setExpanded(open ? undefined : item)}
                            >
                              {t(open ? "hide" : "actions")}
                            </button>
                          )}
                          {catalog && item.actions.includes("install") && (
                            <button
                              type="button"
                              disabled={
                                inventoryStale ||
                                isPausedSource(item.source) ||
                                (item.kind !== "mcp" && (!!installBlock || installed))
                              }
                              className="button secondary"
                              onClick={() => act(item, "install")}
                            >
                              {t(
                                item.kind === "mcp"
                                  ? "configure"
                                  : installed
                                    ? "alreadyInstalled"
                                    : "install",
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                      {inlineKey === key && (
                        <div
                          ref={inlineFeedback}
                          tabIndex={-1}
                          className={`ext-feedback-inline${errors.length || inlineWarnings.length ? " has-alert" : ""}`}
                        >
                          {statusMessage()}
                          {errorMessages()}
                          {warningMessages(inlineWarnings)}
                        </div>
                      )}
                      {open && (
                        <div className="ext-detail">
                          <div className="ext-controls">
                            {actions
                              .filter((op) => item.actions.includes(op))
                              .map((op) => (
                                <button
                                  type="button"
                                  className="button secondary"
                                  key={op}
                                  data-action={op}
                                  disabled={
                                    inventoryStale && !["detail", "check", "probe"].includes(op)
                                  }
                                  onClick={() => act(item, op)}
                                >
                                  {t(op)}
                                </button>
                              ))}
                          </div>
                          {item.actions.includes("check") && (
                            <div className="ext-controls">
                              <label>
                                {t("policy")}
                                <select
                                  value={item.policy || "manual"}
                                  disabled={inventoryStale}
                                  onChange={(e) =>
                                    execute(
                                      [{ ...target(item, "policy"), policy: e.target.value }],
                                      keyOf(item),
                                    )
                                  }
                                >
                                  {policies.map((p) => (
                                    <option key={p} value={p}>
                                      {t(p)}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              {policies.includes("auto") && item.policy !== "auto" && (
                                <span className="ext-muted">{t("autoPausedChoice")}</span>
                              )}
                            </div>
                          )}
                          {expanded.detail && <pre>{expanded.detail}</pre>}
                          {!!expanded.tools.length && (
                            <p>
                              {t("tools")}: {expanded.tools.join(", ")}
                            </p>
                          )}
                        </div>
                      )}
                    </article>
                  )
                })}
          </>
        )}
      </fieldset>
    </div>
  )
}
