import { terminalReadingPosition, scrollImmediately } from "./terminalReading"
import { guardTerminalSelection, trackTerminalReadingDrag } from "./terminalSelection"
import { terminalTrace, type ScrollSample } from "./terminalTrace"
import { TerminalTraceButton } from "./TerminalTraceButton"
import { terminalMotion } from "./terminalMotion"
import { VisibleTerminalBlockCopy } from "./VisibleTerminalBlockCopy"
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { listen } from "@tauri-apps/api/event"
import type { UnlistenFn } from "@tauri-apps/api/event"
import { writeText } from "@tauri-apps/plugin-clipboard-manager"
import { FitAddon } from "@xterm/addon-fit"
import { SearchAddon } from "@xterm/addon-search"
import { WebLinksAddon } from "@xterm/addon-web-links"
import { WebglAddon } from "@xterm/addon-webgl"
import { Terminal, type IDisposable, type IMarker } from "@xterm/xterm"
import "@xterm/xterm/css/xterm.css"
import {
  attachTerminal,
  detachTerminal,
  errorMessage,
  openContentLink,
  resizeTerminal,
  writeTerminal,
  writeTerminalBinary,
} from "./api"
import { Icon } from "./Icon"
import { ContentActionMenu } from "./ContentActionMenu"
import {
  bufferCellFromMouseEvent,
  cursorMoveInput,
  formatSelectionReply,
  type TerminalCell,
  terminalInputBlocked,
} from "./terminalInput"
import {
  createTerminalOutputBatcher,
  LINUX_TERMINAL_WRITE_BATCH_DELAY_MS,
  TERMINAL_WRITE_BATCH_DELAY_MS,
} from "./terminalOutputBatcher"
import { applyTerminalAttachment, applyTerminalOutputEvent } from "./terminalContinuity"
import { formatTerminalExitLine } from "./uiUtils"
import type { PtyExitEvent, PtyOutputEvent, RuntimeInfo, TerminalTab } from "./types"
import { t, type Lang } from "./i18n"
import { CONTENT_URL_PATTERN, isContentLink, isFileContentLink } from "./contentLinks"
import { terminalShortcutInput } from "./terminalShortcuts"
import { WEBGL_SIMPLE_COLOR_ATTRIBUTE } from "./terminalWebglCells"
import {
  findTerminalOutputRow,
  renderedOutputMatcher,
  type TerminalOutputReader,
} from "./terminalOutputSearch"

// The xterm addon adds its own global flag when scanning wrapped lines.
const TERMINAL_URL_PATTERN = new RegExp(CONTENT_URL_PATTERN.source, "i")

// PTY echo and the first reply can arrive in separate events. Never accelerate a bulk stream.
const INTERACTIVE_OUTPUT_MS = 100
const INTERACTIVE_OUTPUT_BYTES = 1024

interface TerminalViewProps {
  tab: TerminalTab
  active: boolean
  monitoring?: boolean
  focusRequestSequence: number
  language: Lang
  terminalFontFamily: string
  terminalFontSize: number
  platform: RuntimeInfo["platform"]
  onExit: (event: PtyExitEvent) => void
  onError: (message: string) => void
  onReady: (terminalId: string) => void
  registerOutputReader?: (terminalId: string, reader: TerminalOutputReader | null) => void
}

interface SelectionReplyAction {
  text: string
  left: number
  top: number
}

function decodeBase64(data: string): Uint8Array {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

// xterm search can revisit every preceding cell in each wrapped logical
// line. Bound both recursion depth and estimated synchronous cell visits.
const MAX_SEARCH_WRAPPED_ROWS = 512
const MAX_SEARCH_CELL_VISITS = 2_500_000

function searchBufferSupported(buffer: Terminal["buffer"]["active"], cols: number): boolean {
  let wrappedRows = 0
  let cellVisits = 0
  for (let index = 0; index < buffer.length; index += 1) {
    wrappedRows = buffer.getLine(index)?.isWrapped ? wrappedRows + 1 : 0
    cellVisits += (wrappedRows + 1) * cols
    if (wrappedRows >= MAX_SEARCH_WRAPPED_ROWS || cellVisits > MAX_SEARCH_CELL_VISITS) {
      return false
    }
  }
  return true
}

function canFocusTerminal(explicitlyRequested = false): boolean {
  // Do not let delayed recovery or attachment take focus from workspace controls.
  return (
    !document.querySelector('.terminal-tab-picker, [aria-modal="true"]') &&
    !document.activeElement?.closest(".terminal-buffer-find, .terminal-monitor-swap") &&
    (explicitlyRequested ||
      !document.activeElement?.closest(
        ".terminal-meta, .terminal-previous-tab, .terminal-output-mark, .terminal-tab-picker-trigger, .terminal-visible-block-copy",
      ))
  )
}

export function TerminalView({
  tab,
  active,
  monitoring = false,
  focusRequestSequence,
  language,
  terminalFontFamily,
  terminalFontSize,
  platform,
  onExit,
  onError,
  onReady,
  registerOutputReader,
}: TerminalViewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [inputSelectionArmed, setInputSelectionArmed] = useState(false)
  const [inputHelpOpen, setInputHelpOpen] = useState(false)
  const [scrolledUp, setScrolledUp] = useState(false)
  const [newLines, setNewLines] = useState(0)
  const traceSnapshot = useRef<(() => ScrollSample[]) | null>(null)
  const abortDragRef = useRef<(() => void) | null>(null)
  const linesRef = useRef(0)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState("")
  const [findStatus, setFindStatus] = useState<
    "found" | "missing" | "limited" | "unavailable" | null
  >(null)
  const findInputRef = useRef<HTMLInputElement>(null)
  const findOpenRef = useRef(false)
  const findId = useId()
  const finderRef = useRef<{
    run(query: string, previous: boolean): boolean | "limited"
    clear(): void
  } | null>(null)
  const inputHelpId = useId()
  const [outputMarkReady, setOutputMarkReady] = useState(false)
  const [outputMarkState, setOutputMarkState] = useState<
    "ready" | "marked" | "lost" | "fullscreen"
  >("ready")
  const outputMarkActions = useRef<{ mark: () => void; jump: () => void } | null>(null)
  const focusEscapeHelpId = useId()
  const [selectionReply, setSelectionReply] = useState<SelectionReplyAction | null>(null)
  const [linkPreview, setLinkPreview] = useState<string | null>(null)
  const [linkMenu, setLinkMenu] = useState<{ uri: string; left: number; top: number } | null>(null)
  const selectAllArmedRef = useRef(false)
  const terminalRef = useRef<Terminal | null>(null)
  const [visibleTerminal, setVisibleTerminal] = useState<Terminal | null>(null)
  const invalidateVisibleCopy = useRef<(() => void) | null>(null)
  const visibleCopyLinkLeave = useRef<((event: MouseEvent) => void) | null>(null)
  const visibleCopySettled = useRef<(() => boolean) | null>(null)
  const terminalOutputControls = useRef<HTMLDivElement>(null)
  const fitRef = useRef<(() => void) | null>(null)
  const cancelReadingRecoveryRef = useRef<(() => void) | null>(null)
  const jumpToBottomRef = useRef<((focus: boolean) => void) | null>(null)
  const activeRef = useRef(active)
  const monitoringRef = useRef(monitoring)
  const lastFocusRequestRef = useRef(focusRequestSequence)
  const activationTerminalIdRef = useRef<string | null>(null)
  const languageRef = useRef(language)
  const terminalFontFamilyRef = useRef(terminalFontFamily)
  const terminalFontSizeRef = useRef(terminalFontSize)
  const onExitRef = useRef(onExit)
  const onErrorRef = useRef(onError)
  const onReadyRef = useRef(onReady)
  const inputBlockedRef = useRef(terminalInputBlocked(tab))
  const sessionPathRef = useRef(tab.sessionPath)
  const outputOwner = useRef(0)
  useLayoutEffect(() => {
    outputOwner.current++
  }, [
    tab.id,
    tab.processId,
    tab.sessionPath,
    tab.sessionId,
    tab.selection?.scope,
    tab.cwd,
    tab.savedSessionIdentity?.id,
    tab.savedSessionIdentity?.createdAt,
    tab.savedSessionIdentity?.cwd,
    tab.savedSessionIdentity?.filePath,
  ])

  activeRef.current = active
  monitoringRef.current = monitoring
  languageRef.current = language
  terminalFontFamilyRef.current = terminalFontFamily
  terminalFontSizeRef.current = terminalFontSize
  onExitRef.current = onExit
  onErrorRef.current = onError
  onReadyRef.current = onReady
  inputBlockedRef.current = terminalInputBlocked(tab)
  sessionPathRef.current = tab.sessionPath

  const openFind = useCallback(() => {
    findOpenRef.current = true
    selectAllArmedRef.current = false
    setInputHelpOpen(false)
    setInputSelectionArmed(false)
    setSelectionReply(null)
    setLinkMenu(null)
    setLinkPreview(null)
    setFindOpen(true)
    findInputRef.current?.focus({ preventScroll: true })
  }, [])

  const closeFind = useCallback((restoreFocus: boolean) => {
    if (!findOpenRef.current) return
    findOpenRef.current = false
    finderRef.current?.clear()
    setFindQuery("")
    setFindStatus(null)
    setFindOpen(false)
    if (restoreFocus) terminalRef.current?.focus()
  }, [])

  const find = (previous: boolean) => {
    if (!findQuery || findQuery.length > 256 || !findOpenRef.current) return
    try {
      const result = finderRef.current?.run(findQuery, previous)
      setFindStatus(
        result === undefined
          ? "unavailable"
          : result === "limited"
            ? "limited"
            : result
              ? "found"
              : "missing",
      )
    } catch {
      setFindStatus("unavailable")
    }
  }

  useLayoutEffect(() => {
    if (findOpen && active) findInputRef.current?.focus({ preventScroll: true })
  }, [findOpen, active])

  const replyToSelection = () => {
    const terminal = terminalRef.current
    if (!terminal || !selectionReply || inputBlockedRef.current) return
    const input = formatSelectionReply(
      selectionReply.text,
      t(language, "terminalReplyContext"),
      terminal.modes.bracketedPasteMode,
    )
    if (!input) return
    cancelReadingRecoveryRef.current?.()
    terminal.paste(input)
    terminal.clearSelection()
    setSelectionReply(null)
    terminal.focus()
  }

  const dismissContentMenu = (restoreFocus: boolean) => {
    setSelectionReply(null)
    setLinkMenu(null)
    if (restoreFocus) terminalRef.current?.focus()
  }
  const copySelection = () => {
    if (!selectionReply) return
    void writeText(selectionReply.text).catch((error) => onError(errorMessage(error, language)))
    dismissContentMenu(true)
  }
  const openMenuLink = (action: "open" | "reveal") => {
    if (!linkMenu) return
    void openContentLink(linkMenu.uri, sessionPathRef.current, action).catch((error) => {
      onError(errorMessage(error, language, { includeDetails: true }))
    })
    dismissContentMenu(true)
  }

  useEffect(() => {
    const container = containerRef.current
    if (!container) {
      return
    }

    const isLinuxRuntime = platform === "linux"
    const motion = terminalMotion(platform)
    let hoveredLink: string | null = null
    const leaveLink = (event?: MouseEvent) => {
      if (hoveredLink && event) visibleCopyLinkLeave.current?.(event)
      else invalidateVisibleCopy.current?.()
      hoveredLink = null
      setLinkPreview(null)
    }
    const hoverLink = (_event: MouseEvent, uri: string) => {
      // A new link must cancel any unconsumed exit from the previous one.
      invalidateVisibleCopy.current?.()
      hoveredLink = uri
      setLinkPreview(uri)
    }
    const activateLink = (event: MouseEvent, uri: string) => {
      event.preventDefault()
      // xterm ends selection dragging on document mouseup; let this release reach it.
      if (terminal.hasSelection() || (event.button !== 0 && event.button !== 1)) return
      if (!isContentLink(uri)) {
        onErrorRef.current(t(languageRef.current, "contentLinkUnsupported"))
        return
      }
      void openContentLink(uri, sessionPathRef.current).catch((error) => {
        onErrorRef.current(errorMessage(error, languageRef.current, { includeDetails: true }))
      })
    }
    const terminal = new Terminal({
      cursorBlink: false,
      cursorStyle: "bar",
      cursorWidth: 2,
      fontFamily: terminalFontFamilyRef.current,
      fontSize: terminalFontSizeRef.current,
      fontWeight: "400",
      fontWeightBold: "600",
      letterSpacing: 0,
      lineHeight: 1.18,
      scrollback: 12_000,
      smoothScrollDuration: motion.duration(),
      linkHandler: {
        activate: activateLink,
        hover: hoverLink,
        leave: leaveLink,
        allowNonHttpProtocols: true,
      },
      theme: {
        background: "#101312",
        foreground: "#d9dedb",
        cursor: "#b9f27c",
        cursorAccent: "#101312",
        selectionBackground: "#769e63e6",
        selectionForeground: "#0c120d",
        selectionInactiveBackground: "#3d5a46cc",
        black: "#151817",
        red: "#ef7070",
        green: "#81c995",
        yellow: "#e7bd72",
        blue: "#79a7e3",
        magenta: "#c49ae8",
        cyan: "#6fc9c2",
        white: "#d9dedb",
        brightBlack: "#6d7671",
        brightRed: "#ff8b8b",
        brightGreen: "#a7df95",
        brightYellow: "#f3d58c",
        brightBlue: "#9bbdf0",
        brightMagenta: "#d7b2f2",
        brightCyan: "#8ddbd4",
        brightWhite: "#f6f8f7",
      },
    })
    const fitAddon = new FitAddon()
    terminal.loadAddon(fitAddon)
    terminal.loadAddon(
      new WebLinksAddon(activateLink, {
        urlRegex: TERMINAL_URL_PATTERN,
        hover: hoverLink,
        leave: leaveLink,
      }),
    )
    const disposeMotion = motion.subscribe((duration) => {
      terminal.options.smoothScrollDuration = duration
    })
    let beforeRendererResize: (() => void) | undefined
    // Subscribe before open installs the Windows DOM renderer's resize listener.
    const earlyResizeSubscription =
      platform === "windows" ? terminal.onResize(() => beforeRendererResize?.()) : undefined
    terminal.open(container)
    terminal.textarea?.setAttribute("aria-describedby", focusEscapeHelpId)
    if (isLinuxRuntime) terminal.element?.setAttribute(WEBGL_SIMPLE_COLOR_ATTRIBUTE, "")
    const markDomFallback = () => {
      if (isLinuxRuntime) {
        container.querySelector(".xterm-rows")?.setAttribute("data-omp-reuse-dom-rows", "")
      }
    }
    markDomFallback()
    terminalRef.current = terminal
    setVisibleTerminal(terminal)
    let searchAddon: SearchAddon | null = null
    let findCacheDirty = false
    let searchSelection: ReturnType<Terminal["getSelectionPosition"]>
    const sameSelection = () => {
      const current = terminal.getSelectionPosition()
      return (
        !!searchSelection &&
        !!current &&
        searchSelection.start.x === current.start.x &&
        searchSelection.start.y === current.start.y &&
        searchSelection.end.x === current.end.x &&
        searchSelection.end.y === current.end.y
      )
    }
    const clearSearchSelection = () => {
      if (sameSelection()) terminal.clearSelection()
      searchSelection = undefined
    }
    const invalidateFind = () => {
      if (!searchAddon || findCacheDirty) return
      findCacheDirty = true
      if (findOpenRef.current) {
        clearSearchSelection()
        setFindStatus(null)
      }
    }
    finderRef.current = {
      run(query, previous) {
        if (!searchBufferSupported(terminal.buffer.active, terminal.cols)) return "limited"
        if (findCacheDirty) {
          searchAddon?.dispose()
          searchAddon = null
          findCacheDirty = false
        }
        if (!searchAddon) {
          searchAddon = new SearchAddon()
          terminal.loadAddon(searchAddon)
        }
        // Literal, case-sensitive, single selection. No all-match decorations
        // or auto-scroll on subsequent writes.
        const options = { caseSensitive: true, regex: false }
        markUserScroll()
        const found = previous
          ? searchAddon.findPrevious(query, options)
          : searchAddon.findNext(query, options)
        searchSelection = found ? terminal.getSelectionPosition() : undefined
        return found
      },
      clear() {
        searchAddon?.clearDecorations()
        clearSearchSelection()
      },
    }
    let outputRevision = 0
    const bufferSubscription = terminal.buffer.onBufferChange(() => {
      outputRevision++
      // The addon caches translated rows across commands; display rows can
      // change without a line feed, move or resize (notably alternate screen).
      searchSelection = undefined
      searchAddon?.dispose()
      searchAddon = null
      findCacheDirty = false
      if (findOpenRef.current) setFindStatus(null)
    })
    const parsedFindSubscription = terminal.onWriteParsed(invalidateFind)
    const resizeFindSubscription = terminal.onResize(() => {
      outputRevision++
      invalidateFind()
    })

    let pointerDownCell: TerminalCell | null = null
    const clearArmedSelection = () => {
      selectAllArmedRef.current = false
      setInputSelectionArmed(false)
    }
    let connectionFailed = false
    let onExplicitTerminalInput: (() => void) | undefined
    let interactiveUntil = 0
    let replies = 0
    const sendInput = (data: string, explicit = false) => {
      if (
        connectionFailed ||
        exitHandled ||
        deferredExit !== null ||
        inputBlockedRef.current ||
        monitoringRef.current
      )
        return
      if (explicit) onExplicitTerminalInput?.()
      // Only a submitted line, not every character or terminal status reply, can break a batch.
      if (isLinuxRuntime && activeRef.current && data === "\r") {
        interactiveUntil = performance.now() + INTERACTIVE_OUTPUT_MS
        replies = 2
      }
      void writeTerminal(tab.id, data).catch((error) => {
        onErrorRef.current(errorMessage(error, languageRef.current))
      })
    }
    const showSelectionReply = (event: MouseEvent, text: string) => {
      if (!text) {
        setSelectionReply(null)
        return
      }
      setLinkMenu(null)
      setSelectionReply({ text, left: event.clientX + 10, top: event.clientY + 10 })
    }

    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown" || event.isComposing || event.keyCode === 229) return true
      const modifier = (event.ctrlKey || event.metaKey) && !event.altKey
      const consume = () => {
        event.preventDefault()
        event.stopPropagation()
        return false
      }
      if (
        tab.kind === "agent" &&
        activeRef.current &&
        modifier &&
        event.ctrlKey !== event.metaKey &&
        event.shiftKey &&
        event.code === "KeyF"
      ) {
        clearArmedSelection()
        openFind()
        return consume()
      }
      const copyShortcut = modifier && (event.code === "KeyC" || event.code === "Insert")
      if (copyShortcut && terminal.hasSelection()) {
        const selection = terminal.getSelection()
        if (selection) {
          void writeText(selection).catch((error) => {
            onErrorRef.current(errorMessage(error, languageRef.current))
          })
          return consume()
        }
      }

      if (
        tab.kind === "agent" &&
        ((modifier && event.code === "KeyV") ||
          (event.shiftKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            event.code === "Insert"))
      ) {
        // Let OMP read the clipboard, including images. Suppress the WebView's
        // paste event so it cannot also insert a second copy of the same text.
        clearArmedSelection()
        terminal.clearSelection()
        sendInput(event.shiftKey && modifier ? "\x1b[118;6u" : "\x16", true)
        return consume()
      }

      if (
        tab.kind === "agent" &&
        modifier &&
        !event.altKey &&
        !event.shiftKey &&
        event.code === "KeyA"
      ) {
        selectAllArmedRef.current = true
        setInputSelectionArmed(true)
        setSelectionReply(null)
        terminal.clearSelection()
        return consume()
      }

      const deleteSelection = event.code === "Backspace" || event.code === "Delete"
      if (tab.kind === "agent" && deleteSelection) {
        const selectAllArmed = selectAllArmedRef.current
        // Screen selection does not establish the focused editor's editing units
        // or token boundaries. Keep Copy/Reply available and consume the gesture
        // instead of synthesizing deletion or falling through to a raw key.
        if (terminal.hasSelection()) {
          clearArmedSelection()
          return consume()
        }
        if (selectAllArmed) {
          clearArmedSelection()
          terminal.clearSelection()
          sendInput("\x03")
          return consume()
        }
      }

      if (selectAllArmedRef.current) clearArmedSelection()
      const shortcut = terminalShortcutInput(event, tab.kind === "agent")
      if (shortcut !== null) {
        sendInput(shortcut, true)
        return consume()
      }
      return true
    })

    // Focus can reach xterm by keyboard traversal, pointer or an existing
    // Desktop action. Its input must never sit under an open search panel.
    const handleTerminalFocusIn = () => {
      trace.record("focus", followingOutput)
      closeFind(false)
    }
    const handleFocusOut = (event: FocusEvent) => {
      if (!container.contains(event.relatedTarget as Node | null)) {
        trace.record("blur", followingOutput)
        clearArmedSelection()
      }
    }
    const handleMouseDown = (event: MouseEvent) => {
      closeFind(false)
      terminal.focus()
      setLinkMenu(null)
      clearArmedSelection()
      setSelectionReply(null)
      if (hoveredLink !== null) {
        pointerDownCell = null
        return
      }
      pointerDownCell =
        event.button === 0 && terminal.modes.mouseTrackingMode === "none"
          ? bufferCellFromMouseEvent(terminal, container, event)
          : null
    }
    const handleMouseUp = (event: MouseEvent) => {
      // Capturing an outside release must not open a menu over another control.
      const bounds = container.getBoundingClientRect()
      if (
        bounds.width &&
        (event.clientX < bounds.left ||
          event.clientX >= bounds.right ||
          event.clientY < bounds.top ||
          event.clientY >= bounds.bottom)
      ) {
        pointerDownCell = null
        return
      }
      if (hoveredLink !== null) {
        pointerDownCell = null
        return
      }
      const releaseCell =
        event.button === 0 && terminal.modes.mouseTrackingMode === "none"
          ? bufferCellFromMouseEvent(terminal, container, event)
          : null
      if (!pointerDownCell || !releaseCell) {
        pointerDownCell = null
        return
      }

      if (terminal.hasSelection()) {
        const range = terminal.getSelectionPosition()
        const text = terminal.getSelection()
        if (range && text) {
          showSelectionReply(event, text)
        }
      } else if (pointerDownCell.x === releaseCell.x && pointerDownCell.y === releaseCell.y) {
        setSelectionReply(null)
        const move = cursorMoveInput(terminal, releaseCell)
        if (move) sendInput(move)
      }
      pointerDownCell = null
    }
    const preserveContextSelection = (event: MouseEvent) => {
      closeFind(false)
      if (
        event.button === 2 &&
        (terminal.hasSelection() || (hoveredLink && isFileContentLink(hoveredLink)))
      ) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const handleContextMenu = (event: MouseEvent) => {
      if (terminal.hasSelection()) {
        const text = terminal.getSelection()
        if (!text) return
        event.preventDefault()
        showSelectionReply(event, text)
      } else if (hoveredLink && isFileContentLink(hoveredLink)) {
        event.preventDefault()
        setSelectionReply(null)
        setLinkMenu({ uri: hoveredLink, left: event.clientX, top: event.clientY })
      }
    }
    container.addEventListener("mousedown", preserveContextSelection, true)
    container.addEventListener("mousedown", handleMouseDown)
    container.addEventListener("contextmenu", handleContextMenu)
    container.addEventListener("mouseup", handleMouseUp)
    container.addEventListener("focusin", handleTerminalFocusIn)
    container.addEventListener("focusout", handleFocusOut)
    const selectionSubscription = terminal.onSelectionChange(() => {
      if (!terminal.hasSelection()) setSelectionReply(null)
    })
    let disposed = false
    let pendingWrites = 0
    let followingOutput = true
    let restoringBottom = false
    let userScrolledDuringWrite = false
    const trace = terminalTrace(terminal)
    traceSnapshot.current = () => {
      trace.record("state", followingOutput)
      return trace.snapshot()
    }
    const drag = guardTerminalSelection(
      container,
      terminal,
      () => {
        pointerDownCell = null
      },
      (event) => trace.record(event, followingOutput),
    )
    abortDragRef.current = drag.abort

    let reading = false
    let replayParsed = false
    let lineTimer: number | undefined
    linesRef.current = 0
    setNewLines(0)
    setScrolledUp(false)
    const lineSubscription = terminal.onLineFeed(() => {
      // Count hard line feeds, not reflowed rows, redraws or the initial replay.
      if (
        !reading ||
        !replayParsed ||
        terminal.buffer.active.type !== "normal" ||
        monitoringRef.current ||
        linesRef.current >= 1000
      )
        return
      linesRef.current++
      if (activeRef.current && lineTimer === undefined) {
        lineTimer = window.setTimeout(() => {
          lineTimer = undefined
          setNewLines(linesRef.current)
        }, 150)
      }
    })
    const atBottom = () => {
      const buffer = terminal.buffer.active
      return buffer.viewportY >= buffer.baseY
    }
    const position = terminalReadingPosition(terminal, () => syncScrollPosition())
    cancelReadingRecoveryRef.current = position.cancelRecovery
    beforeRendererResize = position.beforeRendererResize
    const recoverReading = isLinuxRuntime && tab.kind === "agent"
    const readingDrag = recoverReading
      ? trackTerminalReadingDrag(container, position.cancel)
      : undefined
    const readingWrites = () =>
      !disposed &&
      !document.hidden &&
      activeRef.current &&
      !monitoringRef.current &&
      !connectionFailed
        ? pendingWrites
        : null
    const readingRenderSubscription = recoverReading
      ? terminal.onRender(() => position.afterRender(readingWrites))
      : undefined
    const readingResetSubscription = recoverReading
      ? terminal.parser.registerEscHandler({ final: "c" }, () => {
          position.cancelRecovery()
          return false
        })
      : undefined
    let historyRepaintPending = false
    const repaintHasNoHistory = () =>
      historyRepaintPending &&
      terminal.buffer.active.type === "normal" &&
      terminal.buffer.active.baseY === 0
    const historyClearSubscription = terminal.parser.registerCsiHandler(
      { final: "J" },
      (params) => {
        const buffer = terminal.buffer.active
        if (params.length === 1 && params[0] === 3) position.cancelRecovery()
        if (
          params.length === 1 &&
          params[0] === 3 &&
          tab.kind === "agent" &&
          replayParsed &&
          buffer.type === "normal" &&
          buffer.viewportY < buffer.baseY &&
          !monitoringRef.current &&
          !followingOutput &&
          !restoringBottom
        ) {
          historyRepaintPending = true
        }
        return false
      },
    )
    const syncScrollPosition = () => {
      if (
        monitoringRef.current ||
        (terminal.buffer.active.type === "normal" && terminal.buffer.active.baseY > 0)
      ) {
        historyRepaintPending = false
      }
      if (position.pending() && terminal.buffer.active.type === "normal") return
      if (repaintHasNoHistory()) {
        // A cleared buffer has no scrolling range. It is not a request to follow.
        setScrolledUp(false)
        return
      }
      const bottom = atBottom()
      const nextReading = !bottom
      if (terminal.buffer.active.type === "normal" && reading !== nextReading) {
        reading = nextReading
        if (bottom) {
          window.clearTimeout(lineTimer)
          lineTimer = undefined
          linesRef.current = 0
          setNewLines(0)
        }
      }
      setScrolledUp(!bottom)
      // Alternate screens have no scrollback. Their bottom is not evidence that
      // the user resumed following output in the preserved normal buffer.
      if (terminal.buffer.active.type === "alternate") return
      if (bottom) {
        if (!userScrolledDuringWrite) followingOutput = true
        restoringBottom = false
      } else if (pendingWrites === 0 && !restoringBottom) {
        followingOutput = false
      }
    }
    const markUserScroll = () => {
      position.cancel()
      followingOutput = false
      restoringBottom = false
      if (pendingWrites > 0) userScrolledDuringWrite = true
    }
    let outputMark: IMarker | undefined
    let outputMarkSeeded = false
    setOutputMarkReady(false)
    const finishOutputMarkSeed = () => {
      if (!outputReady || pendingWrites !== 0 || outputMarkSeeded || disposed) return
      outputMarkSeeded = true
      setOutputMarkReady(true)
    }
    const discardOutputMark = () => {
      const previous = outputMark
      outputMark = undefined
      previous?.dispose()
    }
    const loseOutputMark = () => {
      if (!outputMark) return
      discardOutputMark()
      setOutputMarkState("lost")
    }
    outputMarkActions.current = {
      mark: () => {
        const buffer = terminal.buffer.active
        if (!activeRef.current || !outputMarkSeeded || buffer.type !== "normal") return
        const firstVisible = buffer.viewportY
        if (firstVisible < 0 || firstVisible >= buffer.length) return
        const next = terminal.registerMarker(firstVisible - buffer.baseY - buffer.cursorY)
        if (!next || next.isDisposed || next.line !== firstVisible) {
          next?.dispose()
          return
        }
        discardOutputMark()
        outputMark = next
        next.onDispose(() => {
          if (outputMark !== next || disposed) return
          outputMark = undefined
          setOutputMarkState("lost")
        })
        setOutputMarkState("marked")
      },
      jump: () => {
        const buffer = terminal.buffer.active
        if (!activeRef.current || !outputMarkSeeded || buffer.type !== "normal" || !outputMark)
          return
        if (outputMark.isDisposed || outputMark.line < 0 || outputMark.line >= buffer.length) {
          loseOutputMark()
          return
        }
        markUserScroll()
        // Commit this explicit position before fresh output can cancel a smooth jump.
        trace.record("jumps", followingOutput)
        scrollImmediately(terminal, outputMark.line)
      },
    }
    setOutputMarkState(terminal.buffer.active.type === "alternate" ? "fullscreen" : "ready")
    const markBufferSubscription = terminal.buffer.onBufferChange((buffer) => {
      position.bufferChanged()
      discardOutputMark()
      setOutputMarkState(buffer.type === "alternate" ? "fullscreen" : "ready")
    })
    const resumeAfterHistoryClear = () => {
      historyRepaintPending = false
      followingOutput = true
      userScrolledDuringWrite = false
    }
    onExplicitTerminalInput = () => {
      position.cancelRecovery()
      if (repaintHasNoHistory()) {
        resumeAfterHistoryClear()
      }
    }
    const handleCompositionEnd = (event: CompositionEvent) => {
      if (
        event.target === terminal.textarea &&
        event.data &&
        !event.defaultPrevented &&
        !inputBlockedRef.current
      )
        onExplicitTerminalInput?.()
    }
    const handleScrollKey = (event: KeyboardEvent) => {
      if (event.isTrusted) position.cancelRecovery()
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      position.cancel()
      if (
        repaintHasNoHistory() &&
        event.target === terminal.textarea &&
        !inputBlockedRef.current &&
        (event.key === "End" ||
          event.key === "PageDown" ||
          event.key === "Enter" ||
          (!event.ctrlKey && !event.altKey && !event.metaKey && event.key.length === 1) ||
          (event.ctrlKey && event.key.toLowerCase() === "l"))
      ) {
        resumeAfterHistoryClear()
        return
      }
      if (
        event.key === "PageUp" ||
        event.key === "PageDown" ||
        event.key === "Home" ||
        event.key === "End"
      )
        markUserScroll()
    }
    const wheel = (
      event: WheelEvent & { wheelDeltaX?: number; wheelDeltaY?: number; wheelDelta?: number },
    ) => {
      if (event.isTrusted) position.cancelRecovery()
      if (event.shiftKey || event.defaultPrevented) return
      let { deltaX, deltaY } = event
      // xterm 6 prefers the paired legacy axes exposed by the embedded browser.
      // WebView2 can give a diagonal event different dominant axes in the two pairs.
      const { wheelDeltaX, wheelDeltaY, wheelDelta } = event
      if (typeof wheelDeltaX === "number" && typeof wheelDeltaY === "number") {
        deltaX = -wheelDeltaX
        deltaY = -wheelDeltaY
        if (!deltaX && !deltaY && wheelDelta) deltaY = -wheelDelta
      }
      if (!deltaY || Math.abs(deltaX) > Math.abs(deltaY)) return
      const mode = terminal.modes.mouseTrackingMode
      // X10 reports button presses, but leaves wheel scrolling in the viewport.
      if (terminal.buffer.active.type === "normal" && (mode === "none" || mode === "x10")) {
        if (repaintHasNoHistory() && deltaY > 0) resumeAfterHistoryClear()
        else markUserScroll()
      }
      trace.record(deltaY > 0 ? "wheelDown" : "wheelUp", followingOutput)
    }
    // xterm stops propagation after consuming a wheel event in its viewport.
    container.addEventListener("wheel", wheel, { capture: true, passive: true })
    container.addEventListener("pointerdown", markUserScroll)
    const cancelReadingOnPointer = (event: PointerEvent) => {
      if (event.isTrusted) position.cancelRecovery()
    }
    if (recoverReading) container.addEventListener("pointerdown", cancelReadingOnPointer, true)
    container.addEventListener("keydown", handleScrollKey, true)
    container.addEventListener("compositionend", handleCompositionEnd, true)
    const scrollSubscription = terminal.onScroll(() => {
      syncScrollPosition()
      trace.record("scrolls", followingOutput)
      setSelectionReply(null)
      setLinkMenu(null)
      leaveLink()
    })

    let lastCols = 0
    let fitFrame: number | null = null
    let lastRows = 0
    let webglAddon: WebglAddon | null = null
    let contextLossSubscription: IDisposable | null = null
    let lastWebglFit: {
      width: number
      height: number
      fontFamily: string
      fontSize: number
      devicePixelRatio: number
    } | null = null
    const releaseWebgl = () => {
      const addon = webglAddon
      webglAddon = null
      contextLossSubscription?.dispose()
      contextLossSubscription = null
      if (!addon) return
      addon.dispose()
      // Addon disposal recreates DOM rows; the Linux fallback still needs row reuse.
      markDomFallback()
    }
    const activateWebgl = (width: number, height: number) => {
      if (!isLinuxRuntime) return
      const fontFamily = terminalFontFamilyRef.current
      const fontSize = terminalFontSizeRef.current
      const devicePixelRatio = window.devicePixelRatio
      if (
        lastWebglFit?.width === width &&
        lastWebglFit.height === height &&
        lastWebglFit.fontFamily === fontFamily &&
        lastWebglFit.fontSize === fontSize &&
        lastWebglFit.devicePixelRatio === devicePixelRatio
      )
        return
      // A failed/lost context is retried only after a different fit or hide/show.
      // Output, focus requests and repeated same-size observer callbacks are not retries.
      lastWebglFit = { width, height, fontFamily, fontSize, devicePixelRatio }
      if (webglAddon) return
      try {
        // WebKitGTK can present a stale frame if the drawing buffer is discarded.
        const addon = new WebglAddon(true)
        webglAddon = addon
        contextLossSubscription = addon.onContextLoss(() => {
          if (disposed || webglAddon !== addon) return
          releaseWebgl()
          leaveLink()
          terminal.refresh(0, terminal.rows - 1)
        })
        terminal.loadAddon(addon)
      } catch {
        // Keep the same Terminal and all PTY/input/selection subscriptions on DOM.
        releaseWebgl()
      }
    }
    const unlisteners: UnlistenFn[] = []
    const stopListening = () => {
      for (const unlisten of unlisteners.splice(0)) unlisten()
    }
    const attachmentId =
      globalThis.crypto?.randomUUID?.() ??
      `${tab.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    const afterWrite = () => {
      pendingWrites -= 1
      position.writeFinished(readingWrites)
      if (disposed || pendingWrites !== 0) return
      finishOutputMarkSeed()
      const userScrolled = userScrolledDuringWrite
      userScrolledDuringWrite = false
      if ((monitoringRef.current || (!userScrolled && followingOutput)) && !atBottom()) {
        restoringBottom = true
        terminal.scrollToBottom()
      }
      syncScrollPosition()
    }
    const invalidateBlockCopy = () => invalidateVisibleCopy.current?.()
    const writeOutput = (output: string | Uint8Array, onParsed?: () => void) => {
      outputRevision++
      invalidateBlockCopy()
      trace.record(
        "writes",
        followingOutput,
        typeof output === "string"
          ? new TextEncoder().encode(output).byteLength
          : output.byteLength,
      )
      pendingWrites += 1
      terminal.write(output, () => {
        onParsed?.()
        afterWrite()
      })
    }
    jumpToBottomRef.current = (focus) => {
      position.cancel()
      resumeAfterHistoryClear()
      restoringBottom = true
      trace.record("jumps", followingOutput)
      terminal.scrollToBottom()
      syncScrollPosition()
      if (focus) terminal.focus()
    }
    const outputBatcher = createTerminalOutputBatcher(
      writeOutput,
      {
        schedule: (callback, delayMs) => window.setTimeout(callback, delayMs),
        cancel: (handle) => window.clearTimeout(handle),
      },
      isLinuxRuntime ? LINUX_TERMINAL_WRITE_BATCH_DELAY_MS : TERMINAL_WRITE_BATCH_DELAY_MS,
    )
    let deferredOutput: PtyOutputEvent[] = []
    let outputReady = false
    visibleCopySettled.current = () =>
      !disposed && outputReady && pendingWrites === 0 && !outputBatcher.hasBufferedOutput()
    registerOutputReader?.(tab.id, (needle, locale) => {
      const settled = () =>
        !disposed && outputReady && pendingWrites === 0 && !outputBatcher.hasBufferedOutput()
      if (!settled()) return { status: "unavailable" }
      const buffer = terminal.buffer.active
      const cols = terminal.cols
      const length = buffer.length
      const revision = outputRevision
      const owner = outputOwner.current
      const current = () =>
        settled() &&
        owner === outputOwner.current &&
        revision === outputRevision &&
        terminal.cols === cols &&
        terminal.buffer.active === buffer &&
        buffer.length === length
      return findTerminalOutputRow(
        buffer,
        cols,
        needle,
        current,
        () => renderedOutputMatcher(terminal, cols, needle, locale),
        buffer.type === "normal"
          ? (index) => {
              if (
                !activeRef.current ||
                monitoringRef.current ||
                document.hidden ||
                document.querySelector('[aria-modal="true"]') !== null ||
                !container.getClientRects().length
              )
                return false
              markUserScroll()
              trace.record("jumps", followingOutput)
              scrollImmediately(terminal, index)
              return true
            }
          : undefined,
      )
    })
    let exitHandled = false
    let deferredExit: PtyExitEvent | null = null

    const reportOutputGap = (expected: number, received: number) => {
      onErrorRef.current(
        t(languageRef.current, "terminalOutputGap")
          .replace("{expected}", String(expected))
          .replace("{received}", String(received)),
      )
    }
    const handleOutputEvent = (event: PtyOutputEvent) => {
      const decision = applyTerminalOutputEvent(event)
      // A stream discontinuity can be reported even without display bytes.
      if (decision.generationChanged || decision.gap) outputRevision++
      if (decision.generationChanged) {
        position.cancelRecovery()
        loseOutputMark()
        onErrorRef.current(t(languageRef.current, "terminalOutputGenerationChanged"))
      } else if (decision.gap) {
        position.cancelRecovery()
        loseOutputMark()
        reportOutputGap(decision.expectedSeq, decision.receivedSeq)
      }
      if (!decision.accept || !event.data) return
      invalidateBlockCopy()
      const bytes = decodeBase64(event.data)
      const immediate =
        replies > 0 &&
        activeRef.current &&
        bytes.length <= INTERACTIVE_OUTPUT_BYTES &&
        performance.now() < interactiveUntil
      replies = immediate ? replies - 1 : 0
      outputBatcher.enqueue(bytes, immediate)
    }
    const queueOutput = (event: PtyOutputEvent) => {
      if (outputReady) handleOutputEvent(event)
      else deferredOutput.push(event)
    }

    const handleExit = (event: PtyExitEvent) => {
      if (exitHandled) {
        return
      }
      exitHandled = true
      position.cancelRecovery()
      outputBatcher.flush()
      writeOutput(formatTerminalExitLine(event, languageRef.current))
      onExitRef.current(event)
    }

    const fit = () => {
      if (disposed) return
      const width = container.clientWidth
      const height = isLinuxRuntime ? container.clientHeight : 0
      if (
        (!activeRef.current && !monitoringRef.current) ||
        width === 0 ||
        (isLinuxRuntime &&
          (height === 0 || document.hidden || container.getClientRects().length === 0))
      ) {
        position.cancelRecovery()
        readingDrag?.reset()
        if (isLinuxRuntime) {
          lastWebglFit = null
          releaseWebgl()
        }
        return
      }
      try {
        if (isLinuxRuntime) {
          const dimensions = fitAddon.proposeDimensions()
          if (
            !dimensions ||
            !Number.isFinite(dimensions.cols) ||
            dimensions.cols <= 0 ||
            !Number.isFinite(dimensions.rows) ||
            dimensions.rows <= 0
          )
            return
        }
        const followAfterFit =
          monitoringRef.current ||
          // A write can temporarily move the viewport away from the live tail.
          (followingOutput && (atBottom() || restoringBottom || pendingWrites > 0))
        const previousCols = terminal.cols
        const previousRows = terminal.rows
        const previousWebglFit = lastWebglFit
        // DOM and WebGL round cell widths differently; fit the chosen renderer.
        // A preview uses DOM rows without allocating a second WebGL surface.
        if (monitoringRef.current) {
          lastWebglFit = null
          releaseWebgl()
        } else activateWebgl(width, height)
        if (followAfterFit || readingDrag?.active()) {
          position.cancel()
          fitAddon.fit()
        } else position.fit(() => fitAddon.fit(), recoverReading && activeRef.current)
        // A reflow can merge/split physical rows, so do not promise the old position.
        if (terminal.cols !== previousCols) loseOutputMark()
        if (
          webglAddon &&
          (terminal.cols !== previousCols ||
            terminal.rows !== previousRows ||
            (previousWebglFit &&
              (previousWebglFit.fontFamily !== terminalFontFamilyRef.current ||
                previousWebglFit.fontSize !== terminalFontSizeRef.current ||
                previousWebglFit.devicePixelRatio !== window.devicePixelRatio)))
        ) {
          // WebKitGTK can keep a resized WebGL surface blank despite successful draws.
          // Create its replacement at the final grid; keep the Terminal, PTY and input.
          releaseWebgl()
          lastWebglFit = null
          activateWebgl(width, height)
        }
        if (followAfterFit && !atBottom()) {
          restoringBottom = true
          terminal.scrollToBottom()
        }
        syncScrollPosition()
        // A layout/visibility change can invalidate the surface without changing the grid.
        terminal.refresh(0, terminal.rows - 1)
        if (terminal.cols !== lastCols || terminal.rows !== lastRows) {
          trace.record("resizes", followingOutput)
          lastCols = terminal.cols
          lastRows = terminal.rows
          void resizeTerminal(tab.id, terminal.cols, terminal.rows).catch(() => undefined)
        }
      } catch {
        // The webview can report a zero-sized container during a tab switch.
      }
    }
    fitRef.current = fit

    const scheduleFit = () => {
      if (fitFrame === null)
        fitFrame = window.requestAnimationFrame(() => {
          fitFrame = null
          fit()
        })
    }
    const resizeObserver = new ResizeObserver(scheduleFit)
    resizeObserver.observe(container)
    if (isLinuxRuntime) {
      // A terminal opened hidden gets valid cell metrics only after xterm sees it.
      // Observe that one-time screen layout too, rather than polling for a fit.
      const screen = container.querySelector(".xterm-screen")
      if (screen) resizeObserver.observe(screen)
    }
    const handleVisibilityChange = () => {
      if (document.hidden) fit()
      else scheduleFit()
    }
    if (isLinuxRuntime) document.addEventListener("visibilitychange", handleVisibilityChange)

    const dataSubscription = terminal.onData((data) => sendInput(data))
    const binarySubscription = terminal.onBinary((data) => {
      if (
        connectionFailed ||
        exitHandled ||
        deferredExit !== null ||
        inputBlockedRef.current ||
        monitoringRef.current
      )
        return
      void writeTerminalBinary(tab.id, btoa(data)).catch((error) => {
        onErrorRef.current(errorMessage(error, languageRef.current))
      })
    })

    const connect = async () => {
      const stopOutput = await listen<PtyOutputEvent>(`pty-output:${tab.id}`, ({ payload }) => {
        if (!disposed && !(connectionFailed && !outputReady)) queueOutput(payload)
      })
      if (disposed) {
        stopOutput()
        return
      }
      unlisteners.push(stopOutput)

      const stopExit = await listen<PtyExitEvent>("pty-exit", ({ payload }) => {
        if (!disposed && !(connectionFailed && !outputReady) && payload.terminalId === tab.id) {
          if (outputReady) {
            handleExit(payload)
          } else {
            deferredExit = payload
          }
        }
      })
      if (disposed) {
        stopExit()
        return
      }
      unlisteners.push(stopExit)

      // This effect creates a new, empty display: an old display's cursor
      // cannot substitute for its scrollback. Live events are deferred until
      // the attachment seeds a fresh baseline and de-duplicates their replay.
      const attachment = await attachTerminal(tab.id, attachmentId, null, null)
      if (disposed) {
        void detachTerminal(tab.id, attachmentId).catch(() => undefined)
        return
      }
      const continuity = applyTerminalAttachment(tab.id, attachment)
      if (continuity.gap && continuity.receivedSeq !== null) {
        reportOutputGap(continuity.expectedSeq, continuity.receivedSeq)
      }
      // End replay at its last parser callback, not when the whole write queue drains.
      const endReplay = () => {
        replayParsed = true
      }
      if (attachment.truncated) {
        writeOutput(
          `\r\n\x1b[33m${t(languageRef.current, "terminalOutputTruncated").replace(
            "{bytes}",
            String(attachment.droppedBytes),
          )}\x1b[0m\r\n`,
          attachment.data ? undefined : endReplay,
        )
      }
      if (attachment.data) writeOutput(decodeBase64(attachment.data), endReplay)
      else if (!attachment.truncated) endReplay()
      outputReady = true
      for (const output of deferredOutput) handleOutputEvent(output)
      deferredOutput = []
      outputBatcher.flush()
      finishOutputMarkSeed()
      if (attachment.exited) {
        handleExit({
          terminalId: tab.id,
          exitCode: attachment.exitCode,
          success: attachment.success,
          error: attachment.error,
        })
      } else if (deferredExit) {
        handleExit(deferredExit)
      } else {
        onReadyRef.current(tab.id)
      }
      if (fitFrame !== null) window.cancelAnimationFrame(fitFrame)
      // A frame must not revive passive focus suppressed by a dialog or toolbar action.
      const focusBlockedAtScheduling = !canFocusTerminal()
      fitFrame = window.requestAnimationFrame(() => {
        fitFrame = null
        fit()
        if (
          !focusBlockedAtScheduling &&
          activeRef.current &&
          !tab.preserveFocusOnAttach &&
          canFocusTerminal()
        )
          terminal.focus()
      })
    }

    void connect().catch((error) => {
      connectionFailed = true
      position.cancelRecovery()
      if (!outputReady) {
        deferredOutput = []
        deferredExit = null
        stopListening()
      }
      if (!disposed) {
        onErrorRef.current(errorMessage(error, languageRef.current))
      }
    })

    return () => {
      disposed = true
      registerOutputReader?.(tab.id, null)
      fitRef.current = null
      cancelReadingRecoveryRef.current = null
      jumpToBottomRef.current = null
      finderRef.current = null
      bufferSubscription.dispose()
      parsedFindSubscription.dispose()
      resizeFindSubscription.dispose()
      earlyResizeSubscription?.dispose()
      historyClearSubscription.dispose()
      readingRenderSubscription?.dispose()
      readingResetSubscription?.dispose()
      readingDrag?.dispose()
      void detachTerminal(tab.id, attachmentId).catch(() => undefined)
      outputBatcher.dispose()
      deferredOutput = []
      position.cancel()
      resizeObserver.disconnect()
      if (fitFrame !== null) window.cancelAnimationFrame(fitFrame)
      if (isLinuxRuntime) document.removeEventListener("visibilitychange", handleVisibilityChange)
      releaseWebgl()
      container.removeEventListener("mousedown", handleMouseDown)
      container.removeEventListener("mouseup", handleMouseUp)
      container.removeEventListener("focusin", handleTerminalFocusIn)
      container.removeEventListener("focusout", handleFocusOut)
      container.removeEventListener("mousedown", preserveContextSelection, true)
      container.removeEventListener("contextmenu", handleContextMenu)
      container.removeEventListener("wheel", wheel, true)
      drag.dispose()
      abortDragRef.current = null
      traceSnapshot.current = null
      lineSubscription.dispose()
      window.clearTimeout(lineTimer)
      container.removeEventListener("pointerdown", markUserScroll)
      if (recoverReading) container.removeEventListener("pointerdown", cancelReadingOnPointer, true)
      container.removeEventListener("keydown", handleScrollKey, true)
      container.removeEventListener("compositionend", handleCompositionEnd, true)
      selectAllArmedRef.current = false
      dataSubscription.dispose()
      binarySubscription.dispose()
      selectionSubscription.dispose()
      scrollSubscription.dispose()
      markBufferSubscription.dispose()
      outputMarkActions.current = null
      discardOutputMark()
      stopListening()
      invalidateBlockCopy()
      visibleCopySettled.current = null
      terminalRef.current = null
      disposeMotion()
      terminal.dispose()
    }
  }, [
    focusEscapeHelpId,
    platform,
    registerOutputReader,
    tab.id,
    tab.kind,
    tab.preserveFocusOnAttach,
    openFind,
    closeFind,
  ])

  useEffect(() => {
    const terminal = terminalRef.current
    if (!terminal) return
    terminal.options.fontFamily = terminalFontFamily
    terminal.options.fontSize = terminalFontSize
    const frame = window.requestAnimationFrame(() => fitRef.current?.())
    return () => window.cancelAnimationFrame(frame)
  }, [terminalFontFamily, terminalFontSize])

  useEffect(() => {
    const initialAttachment = activationTerminalIdRef.current !== tab.id
    activationTerminalIdRef.current = tab.id
    if (!active) {
      if (!monitoring) {
        if (platform === "linux") fitRef.current?.()
        return
      }
      const frame = window.requestAnimationFrame(() => {
        fitRef.current?.()
        jumpToBottomRef.current?.(false)
      })
      return () => window.cancelAnimationFrame(frame)
    }
    const explicitlyRequested =
      focusRequestSequence > 0 && focusRequestSequence !== lastFocusRequestRef.current
    lastFocusRequestRef.current = focusRequestSequence
    // Consume a blocked request rather than focusing after a modal closes.
    const focusBlockedAtScheduling = !canFocusTerminal(explicitlyRequested)
    const frame = window.requestAnimationFrame(() => {
      fitRef.current?.()
      if (
        !focusBlockedAtScheduling &&
        (explicitlyRequested || !initialAttachment || !tab.preserveFocusOnAttach) &&
        canFocusTerminal(explicitlyRequested)
      ) {
        terminalRef.current?.focus()
      }
    })
    return () => window.cancelAnimationFrame(frame)
  }, [active, focusRequestSequence, monitoring, platform, tab.id, tab.preserveFocusOnAttach])

  useEffect(() => {
    if (active) {
      setNewLines(linesRef.current)
      return
    }
    abortDragRef.current?.()
    closeFind(false)
    selectAllArmedRef.current = false
    setInputHelpOpen(false)
    setInputSelectionArmed(false)
    setSelectionReply(null)
    setLinkMenu(null)
    setLinkPreview(null)
  }, [active, closeFind])

  return (
    <div
      className={`terminal-view${active ? " is-active" : monitoring ? " is-monitor" : ""}`}
      onMouseDown={() => {
        if (active) terminalRef.current?.focus()
      }}
    >
      <div className="terminal-host" ref={containerRef} />
      <VisibleTerminalBlockCopy
        terminal={visibleTerminal}
        host={containerRef}
        enabled={
          active &&
          !monitoring &&
          tab.kind === "agent" &&
          tab.status === "running" &&
          tab.activity === "idle" &&
          !tab.switching &&
          !findOpen &&
          !selectionReply &&
          !linkMenu
        }
        linkPreviewActive={!!linkPreview}
        linkLeaveRef={visibleCopyLinkLeave}
        lang={language}
        onError={onError}
        invalidateRef={invalidateVisibleCopy}
        settledRef={visibleCopySettled}
        focusFallback={terminalOutputControls}
        focusAllowed={
          active &&
          !monitoring &&
          tab.kind === "agent" &&
          tab.status === "running" &&
          !tab.switching
        }
      />
      <span className="sr-only" id={focusEscapeHelpId}>
        {t(language, "terminalFocusEscapeHelp")}
      </span>
      {active && (
        <div
          className="terminal-output-mark"
          ref={terminalOutputControls}
          role="group"
          aria-label={t(language, "terminalOutputControls")}
          tabIndex={-1}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <button
            aria-label={t(language, "terminalMarkVisibleTop")}
            aria-disabled={!outputMarkReady || outputMarkState === "fullscreen"}
            className="terminal-input-help-trigger"
            onClick={() => outputMarkActions.current?.mark()}
            title={t(
              language,
              outputMarkState === "fullscreen"
                ? "terminalMarkFullscreen"
                : outputMarkReady
                  ? "terminalMarkVisibleTop"
                  : "terminalMarkLoading",
            )}
            type="button"
          >
            <Icon name="pin" size={13} />
          </button>
          <button
            aria-disabled={!outputMarkReady || outputMarkState !== "marked"}
            aria-label={t(language, "terminalMarkJump")}
            className="terminal-input-help-trigger"
            onClick={() => outputMarkActions.current?.jump()}
            title={t(
              language,
              !outputMarkReady
                ? "terminalMarkLoading"
                : outputMarkState === "marked"
                  ? "terminalMarkJump"
                  : outputMarkState === "lost"
                    ? "terminalMarkLost"
                    : outputMarkState === "fullscreen"
                      ? "terminalMarkFullscreen"
                      : "terminalMarkPlaceFirst",
            )}
            type="button"
          >
            <Icon name="history" size={13} />
          </button>
          {tab.kind === "agent" && (
            <button
              aria-controls={findId}
              aria-keyshortcuts="Control+Shift+F Meta+Shift+F"
              aria-expanded={findOpen}
              aria-label={t(language, "terminalFindTitle")}
              className="terminal-buffer-find-trigger"
              onClick={() => (findOpen ? closeFind(true) : openFind())}
              onMouseDown={(event) => event.stopPropagation()}
              title={t(language, "terminalFindTitle")}
              type="button"
            >
              <Icon name="search" size={14} />
            </button>
          )}
          <TerminalTraceButton lang={language} snapshot={() => traceSnapshot.current?.() ?? []} />
          {tab.kind === "agent" && (
            <button
              aria-controls={inputHelpId}
              aria-expanded={inputHelpOpen}
              aria-label={t(language, "terminalInputHelp")}
              className="terminal-input-help-trigger"
              onClick={() => setInputHelpOpen((current) => !current)}
              title={t(language, "terminalInputHelp")}
              type="button"
            >
              <Icon name="command" size={13} />
            </button>
          )}
          <span className="terminal-output-mark-status" role="status">
            {outputMarkState === "marked"
              ? t(language, "terminalMarkSaved")
              : outputMarkState === "lost"
                ? t(language, "terminalMarkLost")
                : outputMarkState === "fullscreen"
                  ? t(language, "terminalMarkFullscreen")
                  : ""}
          </span>
        </div>
      )}
      <section
        aria-label={t(language, "terminalFindTitle")}
        className="terminal-buffer-find"
        hidden={!findOpen}
        id={findId}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === "Escape") {
            event.preventDefault()
            event.stopPropagation()
            closeFind(true)
          } else if (event.key === "Enter" && event.target === findInputRef.current) {
            event.preventDefault()
            event.stopPropagation()
            find(event.shiftKey)
          }
        }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="terminal-buffer-find-controls">
          <input
            aria-label={t(language, "terminalFindQuery")}
            maxLength={256}
            onChange={(event) => {
              finderRef.current?.clear()
              setFindQuery(event.currentTarget.value)
              setFindStatus(null)
            }}
            placeholder={t(language, "terminalFindQuery")}
            ref={findInputRef}
            type="search"
            value={findQuery}
          />
          <button
            className="icon-button"
            disabled={!findQuery}
            aria-label={t(language, "terminalFindPrevious")}
            onClick={() => find(true)}
            title={t(language, "terminalFindPrevious")}
            type="button"
          >
            <Icon name="arrow" size={15} />
          </button>
          <button
            className="icon-button"
            disabled={!findQuery}
            aria-label={t(language, "terminalFindNext")}
            onClick={() => find(false)}
            title={t(language, "terminalFindNext")}
            type="button"
          >
            <Icon name="arrow" size={15} />
          </button>
          <button
            className="icon-button"
            aria-label={t(language, "close")}
            onClick={() => closeFind(true)}
            title={t(language, "close")}
            type="button"
          >
            <Icon name="close" size={15} />
          </button>
        </div>
        <div className="terminal-buffer-find-status">
          <span>{t(language, "terminalFindScope")}</span>
          <span role="status">
            {findStatus &&
              t(
                language,
                (
                  {
                    found: "terminalFindFound",
                    missing: "terminalFindMissing",
                    unavailable: "terminalFindUnavailable",
                    limited: "terminalFindLimited",
                  } as const
                )[findStatus],
              )}
          </span>
        </div>
      </section>
      {active && scrolledUp && (
        <button
          aria-label={
            newLines
              ? t(language, "terminalUnreadLines").replace(
                  "{count}",
                  newLines >= 1000 ? "999+" : String(newLines),
                )
              : t(language, "terminalScrollToBottom")
          }
          className="terminal-scroll-bottom"
          onClick={() => jumpToBottomRef.current?.(true)}
          title={t(language, "terminalScrollToBottom")}
          type="button"
        >
          {newLines > 0 && <span>{newLines >= 1000 ? "999+" : "+" + newLines}</span>}
          <Icon name="arrow" size={18} />
        </button>
      )}
      {linkPreview && (
        <div className="terminal-link-preview" role="status">
          {linkPreview}
        </div>
      )}
      {selectionReply && (
        <ContentActionMenu
          left={selectionReply.left}
          top={selectionReply.top}
          onDismiss={dismissContentMenu}
          actions={[
            { label: t(language, "copySelection"), icon: "copy", run: copySelection },
            ...(tab.kind === "agent" && selectionReply.text.trim()
              ? [
                  {
                    label: t(language, "terminalReplyToSelection"),
                    icon: "reply" as const,
                    disabled: inputBlockedRef.current,
                    run: replyToSelection,
                  },
                ]
              : []),
          ]}
        />
      )}
      {linkMenu && (
        <ContentActionMenu
          left={linkMenu.left}
          top={linkMenu.top}
          onDismiss={dismissContentMenu}
          actions={[
            { label: t(language, "contentLinkOpen"), run: () => openMenuLink("open") },
            { label: t(language, "contentLinkReveal"), run: () => openMenuLink("reveal") },
          ]}
        />
      )}
      {tab.kind === "agent" && (
        <div className="terminal-input-help" hidden={!inputHelpOpen} id={inputHelpId} role="note">
          {t(language, "terminalInputHelp")}
        </div>
      )}
      {tab.kind === "agent" && inputSelectionArmed && (
        <div aria-live="polite" className="terminal-input-selected" role="status">
          {t(language, "terminalInputSelected")}
        </div>
      )}
    </div>
  )
}
