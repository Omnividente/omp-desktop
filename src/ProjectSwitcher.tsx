import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react"
import { Icon } from "./Icon"
import { isNativeShortcutInput, readActionKey } from "./projectShortcutInput"
import { t, type Lang } from "./i18n"
import type { WorkspaceSummary } from "./types"
import { useModalFocus } from "./useModalFocus"

interface Props {
  language: Lang
  projects: WorkspaceSummary[]
  currentKey: string | null
  activeTabProject?: { name: string; path: string; open: (fromEnter: boolean) => void }
  onClose: () => void
  onSelect: (key: string, fromEnter: boolean) => void
}

function plainKey(event: KeyboardEvent<HTMLElement>) {
  return (
    !event.defaultPrevented &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.nativeEvent.isComposing &&
    event.keyCode !== 229
  )
}

export function ProjectSwitcher({
  language,
  projects,
  currentKey,
  activeTabProject,
  onClose,
  onSelect,
}: Props) {
  const titleId = useId()
  const resultsId = useId()
  const keyboardHelpId = useId()
  const resultList = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const actionButton = useRef<HTMLButtonElement>(null)
  const actionInput = useRef<{
    held: Set<string>
    intent: { owner: string; open: NonNullable<Props["activeTabProject"]>["open"] } | null
    space: { owner: string; down: boolean; blocked: boolean } | null
    pointer: { id: number; type: string; down: boolean; blocked: boolean } | null
  }>({ held: new Set(), intent: null, space: null, pointer: null })
  const cancelAction = useCallback(() => {
    const state = actionInput.current
    state.intent = null
    if (state.space?.down) {
      state.space.down = false
      state.space.blocked = true
    }
  }, [])
  const [query, setQuery] = useState("")
  const normalize = (value: string) => value.normalize("NFC").toLocaleLowerCase(language)
  const term = normalize(query.trim())
  const results = projects.filter(({ name, path }) =>
    [name, path].some((value) => normalize(value).includes(term)),
  )
  const handleModalKey = useModalFocus(panel, onClose)
  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), [])
  const hasTabProject = Boolean(activeTabProject)
  useLayoutEffect(() => {
    // The modal traps focus on its panel if the focused action disappears.
    if (!hasTabProject) {
      cancelAction()
      if (document.activeElement === panel.current) input.current?.focus({ preventScroll: true })
    }
  }, [cancelAction, hasTabProject])
  const finishPointer = useCallback((event: WindowEventMap["pointerup"]) => {
    const pointer = actionInput.current.pointer
    if (
      pointer?.down &&
      pointer.id === event.pointerId &&
      (event.type === "pointercancel" || !(event.buttons & 1)) &&
      isNativeShortcutInput(event)
    )
      pointer.down = false
  }, [])
  useLayoutEffect(() => {
    // A window blur or pointer leave does not end a physical hold.
    // These passive listeners observe release elsewhere in this window. They
    // neither capture the pointer nor change another element's gesture.
    window.addEventListener("blur", cancelAction)
    window.addEventListener("pointerup", finishPointer, { passive: true })
    window.addEventListener("pointercancel", finishPointer, { passive: true })
    return () => {
      window.removeEventListener("blur", cancelAction)
      window.removeEventListener("pointerup", finishPointer)
      window.removeEventListener("pointercancel", finishPointer)
    }
  }, [cancelAction, finishPointer])

  const trackActionDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!isNativeShortcutInput(event.nativeEvent)) return
    const state = actionInput.current
    const { owner, logical, alias } = readActionKey(event.nativeEvent)
    if (event.key === " ") {
      const space = owner ?? "Space:" + event.location
      if (!event.repeat || state.space?.owner !== space)
        state.space = { owner: space, down: true, blocked: state.held.size > 0 }
      if (state.held.size || state.space.blocked) {
        state.intent = null
        state.space.blocked = true
        event.preventDefault()
      }
      return
    }

    if (!owner) return
    if (!logical && !alias) {
      // A repeated physical owner can start reporting a different logical key.
      // Let that key keep its default, but do not later commit the old intent.
      if (state.held.has(owner)) state.intent = null
      return
    }
    const plain = plainKey(event)
    // Keep the native button from clicking on Enter down.
    event.preventDefault()
    if (event.repeat && state.held.has(owner)) {
      if (!plain) state.intent = null
      return
    }

    state.held.add(owner)
    state.intent = null
    const mixed = state.space?.down || state.pointer?.down
    if (state.space?.down) state.space.blocked = true
    if (state.pointer?.down) state.pointer.blocked = true
    if (
      logical &&
      plain &&
      !event.repeat &&
      !mixed &&
      state.held.size === 1 &&
      activeTabProject &&
      document.activeElement === event.currentTarget &&
      document.hasFocus()
    ) {
      // The callback owns the exact project, tab and chooser snapshot at keydown.
      state.intent = { owner, open: activeTabProject.open }
    }
  }
  const blockRetargetedRepeat = (event: KeyboardEvent<HTMLElement>) => {
    const { held } = actionInput.current
    if (!event.repeat || !held.size || event.target === actionButton.current) return
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    // Focus can return to search when the action disappears. Its held Enter
    // must not choose a result or click the newly focused button.
    const { owner, alias } = readActionKey(event.nativeEvent)
    if (!owner || !held.has(owner) || (event.key !== "Enter" && !alias)) return
    event.preventDefault()
    event.stopPropagation()
  }
  const trackActionUp = (event: KeyboardEvent<HTMLElement>) => {
    if (!isNativeShortcutInput(event.nativeEvent)) return
    const state = actionInput.current
    const button = actionButton.current
    const onAction = button !== null && event.target === button && document.activeElement === button
    const { owner, logical, alias } = readActionKey(event.nativeEvent)
    const space = owner ?? (event.key === " " ? "Space:" + event.location : null)
    if (state.space && state.space.owner === space) {
      if (onAction && state.space.blocked) event.preventDefault()
      state.space = null
    }
    if (!owner || !state.held.delete(owner)) return
    const intent = state.intent
    state.intent = null
    if ((!logical && !alias) || !onAction || !document.hasFocus()) return
    const commit = plainKey(event) && !event.repeat && !state.held.size && intent?.owner === owner
    event.preventDefault()
    // The key was released before navigating. No App-wide held-Enter guard is needed.
    if (commit) intent.open(false)
  }
  const observePointer = (event: PointerEvent<HTMLButtonElement>) => {
    // If release happened outside, a trusted pointer move with the primary
    // bit clear is new evidence. Boundary events are not physical releases.
    finishPointer(event.nativeEvent)
  }
  const tabProjectTitle = activeTabProject
    ? t(language, "projectSwitcherTabProject").replace(
        "{project}",
        () => activeTabProject.name.trim() || activeTabProject.path,
      )
    : ""

  return (
    <div
      className="settings-backdrop project-switcher-backdrop"
      onMouseDown={onClose}
      role="presentation"
    >
      <section
        aria-labelledby={titleId}
        aria-modal="true"
        className="settings-panel project-switcher"
        onKeyDown={(event) => {
          handleModalKey(event)
          event.stopPropagation()
        }}
        onKeyDownCapture={blockRetargetedRepeat}
        onKeyUpCapture={trackActionUp}
        onMouseDown={(event) => event.stopPropagation()}
        ref={panel}
        role="dialog"
        tabIndex={-1}
      >
        <header className="settings-header">
          <h2 id={titleId}>{t(language, "projectSwitcherTitle")}</h2>
          <button
            aria-label={t(language, "close")}
            className="icon-button"
            onClick={onClose}
            type="button"
          >
            <Icon name="close" />
          </button>
        </header>
        {activeTabProject && (
          <button
            aria-label={tabProjectTitle + " (" + activeTabProject.path + ")"}
            className="button secondary project-switcher-tab-project"
            onBlur={cancelAction}
            onClick={(event) => {
              const state = actionInput.current
              // A click can be simulated or come from another pointer. It does not end a hold.
              const blockedPointer = event.detail > 0 && state.pointer?.blocked
              if (state.held.size || blockedPointer) {
                state.intent = null
                return
              }
              activeTabProject.open(false)
            }}
            onCompositionStart={cancelAction}
            onKeyDown={trackActionDown}
            onPointerCancel={observePointer}
            onPointerDown={(event) => {
              if (
                event.button !== 0 ||
                !event.isPrimary ||
                !isNativeShortcutInput(event.nativeEvent)
              )
                return
              const state = actionInput.current
              const current = state.pointer
              // A new primary press of the same kind can replace a release lost
              // outside. A different device cannot end this pointer's hold.
              if (
                current?.down &&
                current.id !== event.pointerId &&
                current.type !== event.pointerType
              )
                return
              const blocked = state.held.size > 0
              if (blocked) state.intent = null
              state.pointer = { id: event.pointerId, type: event.pointerType, down: true, blocked }
            }}
            onPointerLeave={(event) => {
              const state = actionInput.current
              if (
                state.pointer?.down &&
                state.pointer.id === event.pointerId &&
                isNativeShortcutInput(event.nativeEvent)
              )
                state.intent = null
            }}
            onPointerMove={observePointer}
            onPointerUp={observePointer}
            ref={actionButton}
            title={tabProjectTitle + " (" + activeTabProject.path + ")"}
            type="button"
          >
            <Icon name="folderOpen" size={16} />
            <span>
              <strong>{tabProjectTitle}</strong>
              <small>{activeTabProject.path}</small>
            </span>
          </button>
        )}
        <input
          aria-controls={resultsId}
          aria-describedby={keyboardHelpId}
          aria-label={t(language, "projectSwitcherSearch")}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (!plainKey(event)) return
            if (event.key === "ArrowDown") {
              const first = resultList.current?.querySelector<HTMLButtonElement>("button")
              if (!first) return
              event.preventDefault()
              first.focus()
            } else if (event.key === "Enter" && results.length === 1) {
              event.preventDefault()
              onSelect(results[0].key, true)
            }
          }}
          placeholder={t(language, "projectSwitcherSearch")}
          ref={input}
          type="search"
          value={query}
        />
        <p className="field-help" id={keyboardHelpId}>
          {t(language, "projectSwitcherKeyboard")}
        </p>
        <div
          className="project-switcher-results"
          id={resultsId}
          onKeyDown={(event) => {
            if (!plainKey(event) || !(event.target instanceof HTMLButtonElement)) return
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
            const buttons = Array.from(event.currentTarget.querySelectorAll("button"))
            const current = buttons.indexOf(event.target)
            if (current < 0) return
            event.preventDefault()
            if (event.key === "ArrowUp" && current === 0) {
              input.current?.focus()
              return
            }
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? buttons.length - 1
                  : Math.min(buttons.length - 1, current + (event.key === "ArrowDown" ? 1 : -1))
            buttons[next]?.focus()
          }}
          ref={resultList}
        >
          <p aria-live="polite" className="field-help">
            {results.length === 0
              ? t(language, "projectSwitcherEmpty")
              : t(language, "projectSwitcherCount")
                  .replace("{count}", String(results.length))
                  .replace("{total}", String(projects.length))}
          </p>
          {results.map((project) => (
            <button
              aria-current={project.key === currentKey ? "true" : undefined}
              className="project-switcher-result"
              key={project.key}
              onClick={() => onSelect(project.key, false)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || !plainKey(event)) return
                event.preventDefault()
                onSelect(project.key, true)
              }}
              type="button"
            >
              <Icon name={project.key === currentKey ? "check" : "folder"} size={16} />
              <span>
                <strong>{project.name}</strong>
                <small>{project.path}</small>
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}
