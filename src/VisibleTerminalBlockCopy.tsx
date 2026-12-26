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
  const terminalOwner = useRef(terminal)
  const focusHandoff = useRef<{
    origin: HTMLButtonElement
    fallback: HTMLDivElement
    terminal: Terminal
  } | null>(null)
  focusAllowedRef.current = focusAllowed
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

  useEffect(() => {
    const container = host.current
    if (!sourceStore || !enabled || !terminal || !container) return
    let timer: number | undefined
    let scheduledRow: number | null = null
    let checkedRow: number | null = null
    let hoveredRow: number | null = null
    let pressed = false
    const hide = () => {
      clearTimeout(timer)
      clearTimeout(reset.current)
      timer = undefined
      scheduledRow = null
      checkedRow = null
      hoveredRow = null
      invalidate()
    }
    invalidateRef.current = hide
    const screen = () => container.querySelector<HTMLElement>(".xterm-screen")
    const rowAt = (event: PointerEvent) => {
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
        hoveredRow !== row ||
        !settledRef.current?.() ||
        pressed ||
        terminal.hasSelection() ||
        document.querySelector('[aria-modal="true"], .terminal-tab-picker')
      )
        return
      const source = sourceStore.get()
      const fence = source && visibleFenceAt(terminal, row)
      if (!source || !fence || !source.matches(fence)) return
      const bounds = screen()?.getBoundingClientRect()
      if (!bounds || bounds.width <= 0 || bounds.height <= 0) return
      const height = bounds.height / terminal.rows
      const left = bounds.right - BUTTON_WIDTH - 4
      // Only occupy blank space on the opening row. Never cover its label or
      // the adjacent row, and never overlap the top-right terminal controls.
      const top = bounds.top + (fence.start - fence.viewport) * height
      if (
        height < 14 ||
        left < bounds.left + ((fence.language.length + 3) * bounds.width) / terminal.cols + 4
      )
        return
      const controls = container.parentElement
        ?.querySelector(".terminal-output-mark")
        ?.getBoundingClientRect()
      if (
        controls &&
        left < controls.right &&
        left + BUTTON_WIDTH > controls.left &&
        top < controls.bottom &&
        top + height > controls.top
      )
        return
      const identified = { source, fence, left, top, height }
      focusHandoff.current = null
      current.current = identified
      setHit(identified)
    }
    const move = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || event.buttons !== 0 || pressed) {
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
      const known = current.current
      if (known && row >= known.fence.start && row <= known.fence.end) return
      if (scheduledRow === row || checkedRow === row) return
      invalidate()
      clearTimeout(timer)
      scheduledRow = row
      timer = window.setTimeout(() => {
        scheduledRow = null
        checkedRow = row
        show(row)
      }, HOVER_DELAY_MS)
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
    const release = () => {
      pressed = false
    }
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
      subscription()
      for (const listener of listeners) listener.dispose()
      observer.disconnect()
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
  }, [enabled, terminal, host, sourceStore, invalidateRef, settledRef, focusFallback, invalidate])

  const copy = async () => {
    const candidate = current.current
    if (pending.current) return
    const bounds = host.current?.querySelector(".xterm-screen")?.getBoundingClientRect()
    const sameGeometry =
      candidate &&
      terminal &&
      bounds &&
      Math.abs(candidate.left - (bounds.right - BUTTON_WIDTH - 4)) < 0.5 &&
      Math.abs(
        candidate.top -
          (bounds.top +
            ((candidate.fence.start - candidate.fence.viewport) * bounds.height) / terminal.rows),
      ) < 0.5 &&
      Math.abs(candidate.height - bounds.height / terminal.rows) < 0.5
    if (
      !enabled ||
      !candidate ||
      !terminal ||
      !sameGeometry ||
      !settledRef.current?.() ||
      sourceStore?.get() !== candidate.source ||
      document.querySelector('[aria-modal="true"], .terminal-tab-picker') ||
      !sameVisibleFence(candidate.fence, visibleFenceAt(terminal, candidate.fence.start)) ||
      !candidate.source.matches(candidate.fence)
    ) {
      invalidateRef.current?.()
      return
    }
    const release = beginQuickCodeClipboard()
    if (!release) return
    pending.current = true
    try {
      await writeText(candidate.fence.body)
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
  return (
    <button
      ref={button}
      type="button"
      className="terminal-visible-block-copy"
      style={{ left: hit.left, top: hit.top, width: BUTTON_WIDTH, height: hit.height }}
      aria-label={t(lang, "terminalCopyVisibleBlock")}
      title={copied ? t(lang, "clipboardCopied") : t(lang, "terminalCopyVisibleBlock")}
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
