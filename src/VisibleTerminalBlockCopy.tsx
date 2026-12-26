import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react"
import type { Terminal } from "@xterm/xterm"
import { writeText } from "@tauri-apps/plugin-clipboard-manager"
import { errorMessage } from "./api"
import { Icon } from "./Icon"
import { beginQuickCodeClipboard } from "./quickCodeClipboard"
import { t, type Lang } from "./i18n"
import { useTerminalBlockSource, type SavedBlockSource } from "./TerminalBlockCopyScope"
import { sameVisibleFence, visibleFenceAt, type VisibleFence } from "./visibleTerminalBlocks"
import "./VisibleTerminalBlockCopy.css"

interface Hit {
  source: SavedBlockSource
  fence: VisibleFence
  copyBody: string
  anchorRow: number
  left: number
  top: number
  height: number
}
const HOVER_DELAY_MS = 220
const BUTTON_WIDTH = 30

export function VisibleTerminalBlockCopy({
  terminal,
  host,
  enabled,
  linkPreviewActive = false,
  linkLeaveRef,
  lang,
  onError,
  invalidateRef,
  settledRef,
  focusFallback,
  focusAllowed,
}: {
  terminal: Terminal | null
  host: RefObject<HTMLDivElement | null>
  enabled: boolean
  linkPreviewActive?: boolean
  linkLeaveRef?: RefObject<((event: MouseEvent) => void) | null>
  lang: Lang
  onError: (message: string) => void
  invalidateRef: RefObject<(() => void) | null>
  settledRef: RefObject<(() => boolean) | null>
  focusFallback: RefObject<HTMLDivElement | null>
  focusAllowed: boolean
}) {
  const sourceStore = useTerminalBlockSource()
  const current = useRef<Hit | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const pending = useRef(false)
  const [hit, setHit] = useState<Hit | null>(null)
  const [copied, setCopied] = useState(false)
  const reset = useRef<number | undefined>(undefined)
  const focusLeaving = useRef(false)
  const focusAllowedRef = useRef(focusAllowed)
  const enabledRef = useRef(enabled)
  const previewRef = useRef(linkPreviewActive)
  const previewChangedRef = useRef<((active: boolean) => void) | null>(null)
  const terminalOwner = useRef(terminal)
  const focusHandoff = useRef<{
    origin: HTMLButtonElement
    fallback: HTMLDivElement
    terminal: Terminal
  } | null>(null)
  focusAllowedRef.current = focusAllowed
  enabledRef.current = enabled
  previewRef.current = linkPreviewActive
  terminalOwner.current = terminal

  const canHandOff = useCallback(
    (owner: NonNullable<typeof focusHandoff.current>) => {
      const container = host.current
      const terminalElement = owner.terminal.element
      const fallback = owner.fallback
      return (
        document.hasFocus() &&
        focusAllowedRef.current &&
        terminalOwner.current === owner.terminal &&
        focusFallback.current === fallback &&
        fallback.isConnected &&
        !!container?.isConnected &&
        !!terminalElement?.isConnected &&
        container.contains(terminalElement) &&
        !!container.parentElement?.contains(fallback) &&
        !fallback.closest("[inert], [hidden]") &&
        !document.querySelector('[aria-modal="true"], .terminal-tab-picker') &&
        container.getBoundingClientRect().width > 0 &&
        container.getBoundingClientRect().height > 0 &&
        fallback.getBoundingClientRect().width > 0 &&
        fallback.getBoundingClientRect().height > 0
      )
    },
    [host, focusFallback],
  )

  const invalidate = useCallback(() => {
    if (!current.current) return
    current.current = null
    const origin = button.current
    const fallback = focusFallback.current
    // Capture focus intent while the button is still present. A source
    // invalidation can occur inside React's commit, whose own selection
    // restoration would undo an immediate focus() on the toolbar.
    const owner = origin && fallback && terminal ? { origin, fallback, terminal } : null
    focusHandoff.current =
      owner && document.activeElement === origin && !focusLeaving.current && canHandOff(owner)
        ? owner
        : null
    setHit(null)
    setCopied(false)
  }, [terminal, focusFallback, canHandOff])

  const geometryFor = useCallback(
    (fence: VisibleFence, anchorRow: number) => {
      const container = host.current
      const bounds = container?.querySelector(".xterm-screen")?.getBoundingClientRect()
      const anchor = fence.anchors.find((item) => item.row === anchorRow)
      if (!bounds || !anchor || bounds.width <= 0 || bounds.height <= 0) return null
      const height = bounds.height / fence.rows
      const left = bounds.right - BUTTON_WIDTH - 4
      const top = bounds.top + ((anchorRow - fence.viewport) * bounds.height) / fence.rows
      // Only occupy blank cells of a verified visible row. Prefer the actual fence
      // but fall back to a safe body row if the terminal toolbar covers it.
      if (height < 14 || left < bounds.left + (anchor.columns * bounds.width) / fence.cols + 4)
        return null
      const controls = container?.parentElement
        ?.querySelector(".terminal-output-mark")
        ?.getBoundingClientRect()
      if (
        controls &&
        left < controls.right &&
        left + BUTTON_WIDTH > controls.left &&
        top < controls.bottom &&
        top + height > controls.top
      )
        return null
      return { left, top, height }
    },
    [host],
  )

  const validatedCandidate = useCallback(() => {
    const candidate = current.current
    const position = candidate && geometryFor(candidate.fence, candidate.anchorRow)
    const sameGeometry =
      candidate &&
      position &&
      Math.abs(candidate.left - position.left) < 0.5 &&
      Math.abs(candidate.top - position.top) < 0.5 &&
      Math.abs(candidate.height - position.height) < 0.5
    if (
      !enabled ||
      previewRef.current ||
      !candidate ||
      !terminal ||
      !sameGeometry ||
      !settledRef.current?.() ||
      sourceStore?.get() !== candidate.source ||
      document.querySelector('[aria-modal="true"], .terminal-tab-picker') ||
      !sameVisibleFence(candidate.fence, visibleFenceAt(terminal, candidate.fence.start)) ||
      candidate.source.bodyFor(candidate.fence) !== candidate.copyBody
    ) {
      return null
    }
    return candidate
  }, [enabled, terminal, geometryFor, settledRef, sourceStore])

  useLayoutEffect(() => {
    // An inactive/changed terminal must not retain an actionable hit, even
    // while React's effect cleanup or a clipboard response is pending.
    invalidate()
  }, [terminal, enabled, sourceStore, invalidate])

  useLayoutEffect(() => {
    if (hit) return
    const owner = focusHandoff.current
    focusHandoff.current = null
    // React has now removed the old control and finished its commit focus
    // restoration. Only repair focus lost to the document, never a new user
    // target. The persistent non-action group cannot route Enter into OMP.
    if (
      owner &&
      !owner.origin.isConnected &&
      (document.activeElement === document.body ||
        document.activeElement === document.documentElement) &&
      canHandOff(owner)
    )
      owner.fallback.focus({ preventScroll: true })
  }, [hit, canHandOff])

  useLayoutEffect(() => {
    previewChangedRef.current?.(linkPreviewActive)
  }, [linkPreviewActive])

  useEffect(() => {
    const container = host.current
    if (!sourceStore || !enabled || !terminal || !container) return
    let timer: number | undefined
    let scheduledRow: number | null = null
    let checkedRow: number | null = null
    let hoveredRow: number | null = null
    let pressed = false
    type Motion = { row: number; x: number; y: number; stamp: number }
    type LinkExit = Motion & {
      source: SavedBlockSource
      viewport: number
      rows: number
      cols: number
      bounds: DOMRect
      focus: Element | null
      capturedAt: number
    }
    let lastPreviewMove: Motion | null = null
    let pendingLinkExit: LinkExit | null = null
    let rearmDwell = false
    const cancelDwell = () => {
      clearTimeout(timer)
      timer = undefined
      scheduledRow = null
      checkedRow = null
      rearmDwell = false
    }
    const hide = () => {
      cancelDwell()
      clearTimeout(reset.current)
      hoveredRow = null
      lastPreviewMove = null
      pendingLinkExit = null
      invalidate()
    }
    invalidateRef.current = hide
    const screen = () => container.querySelector<HTMLElement>(".xterm-screen")
    const rowAt = (event: Pick<MouseEvent, "clientX" | "clientY">) => {
      const bounds = screen()?.getBoundingClientRect()
      if (
        !bounds ||
        bounds.width <= 0 ||
        bounds.height <= 0 ||
        event.clientX < bounds.left ||
        event.clientX >= bounds.right ||
        event.clientY < bounds.top ||
        event.clientY >= bounds.bottom
      )
        return null
      return (
        terminal.buffer.active.viewportY +
        Math.floor(((event.clientY - bounds.top) * terminal.rows) / bounds.height)
      )
    }
    const show = (row: number) => {
      if (
        !enabledRef.current ||
        terminalOwner.current !== terminal ||
        previewRef.current ||
        hoveredRow !== row ||
        !settledRef.current?.() ||
        pressed ||
        terminal.hasSelection() ||
        document.querySelector('[aria-modal="true"], .terminal-tab-picker')
      )
        return
      const source = sourceStore.get()
      const fence = source && visibleFenceAt(terminal, row)
      if (!source || !fence) return
      const copyBody = source.bodyFor(fence)
      if (copyBody === null) return
      const preferred = fence.boundary === "closing" ? fence.end : fence.start
      const near = [...fence.anchors].sort((a, b) => Math.abs(a.row - row) - Math.abs(b.row - row))
      let anchorRow = preferred
      let position = geometryFor(fence, anchorRow)
      if (!position) {
        for (const anchor of near) {
          anchorRow = anchor.row
          position = geometryFor(fence, anchorRow)
          if (position) break
        }
      }
      if (!position) return
      const identified = { source, fence, copyBody, anchorRow, ...position }
      focusHandoff.current = null
      current.current = identified
      setHit(identified)
    }
    const startDwell = (row: number, guard?: () => boolean) => {
      invalidate()
      clearTimeout(timer)
      scheduledRow = row
      rearmDwell = !!guard
      timer = window.setTimeout(() => {
        scheduledRow = null
        rearmDwell = false
        if (guard && !guard()) {
          checkedRow = null
          return
        }
        checkedRow = row
        show(row)
      }, HOVER_DELAY_MS)
    }
    const pointHitsScreen = (x: number, y: number) => {
      const target = document.elementFromPoint(x, y)
      return !!target && !!screen()?.contains(target)
    }
    const linkExitAllowed = () =>
      enabledRef.current &&
      terminalOwner.current === terminal &&
      !pressed &&
      !!settledRef.current?.() &&
      terminal.buffer.active.type === "normal" &&
      terminal.modes.mouseTrackingMode === "none" &&
      !terminal.hasSelection() &&
      document.hasFocus() &&
      container.isConnected &&
      !container.closest("[inert], [hidden]") &&
      !document.querySelector('[aria-modal="true"], .terminal-tab-picker')
    const sameLinkExit = (exit: LinkExit) => {
      const bounds = screen()?.getBoundingClientRect()
      return (
        linkExitAllowed() &&
        !previewRef.current &&
        sourceStore.get() === exit.source &&
        hoveredRow === exit.row &&
        terminal.buffer.active.viewportY === exit.viewport &&
        terminal.rows === exit.rows &&
        terminal.cols === exit.cols &&
        document.activeElement === exit.focus &&
        !!bounds &&
        bounds.left === exit.bounds.left &&
        bounds.top === exit.bounds.top &&
        bounds.width === exit.bounds.width &&
        bounds.height === exit.bounds.height &&
        pointHitsScreen(exit.x, exit.y) &&
        rowAt({ clientX: exit.x, clientY: exit.y }) === exit.row
      )
    }
    const linkLeft = (event: MouseEvent) => {
      pendingLinkExit = null
      const motion = lastPreviewMove
      lastPreviewMove = null
      // xterm also calls link.leave on resize, scroll and renderer changes,
      // passing its cached last MouseEvent. Only a genuinely dispatching
      // mousemove with its preceding trusted mouse pointermove can rearm.
      if (
        !previewRef.current ||
        !linkExitAllowed() ||
        !motion ||
        !event.isTrusted ||
        event.type !== "mousemove" ||
        event.eventPhase === Event.NONE ||
        event.buttons !== 0 ||
        event.timeStamp < motion.stamp ||
        event.timeStamp - motion.stamp > 50 ||
        event.clientX !== motion.x ||
        event.clientY !== motion.y ||
        hoveredRow !== motion.row ||
        rowAt(event) !== motion.row ||
        !(event.target instanceof Node) ||
        !screen()?.contains(event.target) ||
        !pointHitsScreen(motion.x, motion.y)
      )
        return
      const source = sourceStore.get()
      const bounds = screen()?.getBoundingClientRect()
      if (!source || !bounds) return
      pendingLinkExit = {
        ...motion,
        source,
        viewport: terminal.buffer.active.viewportY,
        rows: terminal.rows,
        cols: terminal.cols,
        bounds,
        focus: document.activeElement,
        capturedAt: performance.now(),
      }
    }
    const previewChanged = (active: boolean) => {
      if (active) {
        hide()
        return
      }
      const exit = pendingLinkExit
      pendingLinkExit = null
      lastPreviewMove = null
      // A genuine leave belongs to this preview transition only, not a later
      // unrelated closure. No timer is started while the preview is visible.
      if (exit && performance.now() - exit.capturedAt <= HOVER_DELAY_MS && sameLinkExit(exit)) {
        startDwell(exit.row, () => sameLinkExit(exit))
      }
    }
    if (linkLeaveRef) linkLeaveRef.current = linkLeft
    previewChangedRef.current = previewChanged
    const move = (event: PointerEvent) => {
      if (
        !enabledRef.current ||
        terminalOwner.current !== terminal ||
        event.pointerType !== "mouse" ||
        event.buttons !== 0 ||
        pressed
      ) {
        hide()
        return
      }
      if (!sourceStore.get() || !settledRef.current?.()) return
      const row = rowAt(event)
      if (row === null) {
        hide()
        return
      }
      // A checked row belongs to one continuous hover, not a cache across
      // excursions. Returning before another row's dwell completes must
      // replace its timer rather than inherit the earlier checked row.
      if (hoveredRow !== row) checkedRow = null
      hoveredRow = row
      pendingLinkExit = null
      if (previewRef.current) {
        cancelDwell()
        invalidate()
        lastPreviewMove = event.isTrusted
          ? { row, x: event.clientX, y: event.clientY, stamp: event.timeStamp }
          : null
        return
      }
      lastPreviewMove = null
      const known = current.current
      if (known && row >= known.fence.start && row <= known.fence.end) return
      if (scheduledRow === row || checkedRow === row) return
      startDwell(row)
    }
    const leave = (event: PointerEvent) => {
      if (event.relatedTarget instanceof Node && button.current?.contains(event.relatedTarget))
        return
      if (button.current && document.activeElement === button.current) return
      hide()
    }
    const press = () => {
      pressed = true
      // The pointer is about to choose another focus target, so do not
      // manufacture a toolbar focus handoff before the normal mouse action.
      focusHandoff.current = null
      focusLeaving.current = true
      try {
        hide()
      } finally {
        focusLeaving.current = false
      }
    }
    const release = (event: PointerEvent) => {
      pressed = false
      if (event.type === "pointercancel" && (lastPreviewMove || pendingLinkExit || rearmDwell))
        hide()
    }
    const controls = focusFallback.current
    const reverseTab = (event: KeyboardEvent) => {
      // WebKitGTK 2.52.6 reports the physical reverse Tab (ISO_Left_Tab)
      // as Unidentified rather than Tab. Only bridge that anomaly from
      // the adjacent first output control; let normal traversal stand.
      const mark = controls?.firstElementChild
      if (
        !controls ||
        !(mark instanceof HTMLButtonElement) ||
        event.target !== mark ||
        document.activeElement !== mark ||
        !event.isTrusted ||
        !event.cancelable ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        !event.shiftKey ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.key !== "Unidentified" ||
        event.code !== "Tab"
      )
        return
      const origin = button.current
      if (
        !origin?.isConnected ||
        origin.disabled ||
        origin.closest("[inert], [hidden]") ||
        !canHandOff({ origin, fallback: controls, terminal })
      )
        return
      const candidate = validatedCandidate()
      if (!candidate || current.current !== candidate || button.current !== origin) return
      const bounds = origin.getBoundingClientRect()
      if (
        Math.abs(bounds.left - candidate.left) >= 0.5 ||
        Math.abs(bounds.top - candidate.top) >= 0.5 ||
        Math.abs(bounds.width - BUTTON_WIDTH) >= 0.5 ||
        Math.abs(bounds.height - candidate.height) >= 0.5 ||
        !origin.contains(
          document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2),
        )
      )
        return
      origin.focus({ preventScroll: true })
      if (document.activeElement !== origin) return
      event.preventDefault()
      event.stopPropagation()
    }
    controls?.addEventListener("keydown", reverseTab)
    const subscription = sourceStore.subscribe(hide)
    const listeners = [
      terminal.onWriteParsed(hide),
      terminal.onScroll(hide),
      terminal.onResize(hide),
      terminal.onSelectionChange(hide),
      terminal.buffer.onBufferChange(hide),
    ]
    const observer = new ResizeObserver(hide)
    observer.observe(container)
    container.addEventListener("pointermove", move)
    container.addEventListener("pointerleave", leave)
    container.addEventListener("pointerdown", press)
    window.addEventListener("pointerup", release, true)
    window.addEventListener("pointercancel", release, true)
    const cancelPointerHandoff = (event: PointerEvent) => {
      if (lastPreviewMove || pendingLinkExit || rearmDwell) hide()
      const owner = focusHandoff.current
      if (owner && (!(event.target instanceof Node) || !owner.origin.contains(event.target)))
        focusHandoff.current = null
    }
    const cancelFocusHandoff = (event: FocusEvent) => {
      const owner = focusHandoff.current
      const target = event.target
      if (
        owner &&
        target !== owner.origin &&
        target !== document.body &&
        target !== document.documentElement
      )
        focusHandoff.current = null
    }
    const leaveWindow = () => {
      focusHandoff.current = null
      focusLeaving.current = true
      try {
        hide()
      } finally {
        focusLeaving.current = false
      }
    }
    window.addEventListener("pointerdown", cancelPointerHandoff, true)
    window.addEventListener("focusin", cancelFocusHandoff, true)
    window.addEventListener("blur", leaveWindow)
    window.addEventListener("scroll", hide, true)
    return () => {
      hide()
      if (invalidateRef.current === hide) invalidateRef.current = null
      if (linkLeaveRef?.current === linkLeft) linkLeaveRef.current = null
      if (previewChangedRef.current === previewChanged) previewChangedRef.current = null
      subscription()
      for (const listener of listeners) listener.dispose()
      observer.disconnect()
      controls?.removeEventListener("keydown", reverseTab)
      container.removeEventListener("pointermove", move)
      container.removeEventListener("pointerleave", leave)
      container.removeEventListener("pointerdown", press)
      window.removeEventListener("pointerup", release, true)
      window.removeEventListener("pointercancel", release, true)
      window.removeEventListener("pointerdown", cancelPointerHandoff, true)
      window.removeEventListener("focusin", cancelFocusHandoff, true)
      window.removeEventListener("blur", leaveWindow)
      window.removeEventListener("scroll", hide, true)
    }
  }, [
    enabled,
    terminal,
    host,
    sourceStore,
    invalidateRef,
    linkLeaveRef,
    settledRef,
    focusFallback,
    invalidate,
    canHandOff,
    validatedCandidate,
    geometryFor,
  ])

  const copy = async () => {
    if (pending.current) return
    const candidate = validatedCandidate()
    if (!candidate) {
      invalidateRef.current?.()
      return
    }
    const release = beginQuickCodeClipboard()
    if (!release) return
    pending.current = true
    try {
      await writeText(candidate.copyBody)
      if (current.current !== candidate) return
      setCopied(true)
      clearTimeout(reset.current)
      reset.current = window.setTimeout(() => setCopied(false), 2000)
    } catch (error) {
      if (current.current === candidate) onError(errorMessage(error, lang))
    } finally {
      pending.current = false
      release()
    }
  }
  if (!hit) return null
  const label = t(
    lang,
    hit.fence.boundary === "complete" ? "terminalCopyVisibleBlock" : "terminalCopyWholeSavedBlock",
  )
  return (
    <button
      ref={button}
      type="button"
      className="terminal-visible-block-copy"
      style={{ left: hit.left, top: hit.top, width: BUTTON_WIDTH, height: hit.height }}
      aria-label={label}
      title={copied ? t(lang, "clipboardCopied") : label}
      onMouseDown={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
      onPointerLeave={(event) => {
        if (event.relatedTarget instanceof Node && host.current?.contains(event.relatedTarget))
          return
        if (document.activeElement !== button.current) invalidateRef.current?.()
      }}
      onBlur={(event) => {
        // A blur already means focus is leaving; never compete with the user's
        // new target even on browsers that report the old activeElement.
        const destination = event.relatedTarget
        if (
          destination instanceof Node &&
          destination !== document.body &&
          destination !== document.documentElement
        )
          focusHandoff.current = null
        focusLeaving.current = true
        try {
          invalidateRef.current?.()
        } finally {
          focusLeaving.current = false
        }
      }}
      onKeyDown={(event) => {
        if ((event.key === "Enter" || event.key === " ") && event.repeat) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
      onClick={() => void copy()}
    >
      <Icon name={copied ? "check" : "copy"} size={13} />
      <span className="sr-only" aria-live="polite">
        {copied ? t(lang, "clipboardCopied") : ""}
      </span>
    </button>
  )
}
