import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"

const dimensions = {
  width: {
    pane: "project-rail",
    key: "omp-desktop:project-rail-width",
    label: "railWidth",
    decrease: "railWidthDecrease",
    increase: "railWidthIncrease",
    hint: "railWidthHint",
    decreaseKey: "ArrowLeft",
    increaseKey: "ArrowRight",
  },
  height: {
    pane: "project-rail-list",
    key: "omp-desktop:project-list-height",
    label: "projectListHeight",
    decrease: "projectListHeightDecrease",
    increase: "projectListHeightIncrease",
    hint: "projectListHeightHint",
    decreaseKey: "ArrowUp",
    increaseKey: "ArrowDown",
  },
} as const

type Dimension = keyof typeof dimensions
const sizeStep = 24

export function readProjectRailSize(dimension: Dimension): number | null {
  try {
    const value = Number(window.localStorage.getItem(dimensions[dimension].key))
    return Number.isSafeInteger(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

function saveSize(key: string, value: number | null) {
  try {
    if (value === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, String(value))
  } catch {
    // The chosen size stays in effect for the current window.
  }
}

interface Size {
  value: number
  min: number
  max: number
}

const clampSize = (value: number, { min, max }: Size) =>
  Math.round(Math.min(max, Math.max(min, value)))

function widthLimits(layout: HTMLElement) {
  const style = getComputedStyle(layout)
  const pixels = (name: string) => Number.parseFloat(style.getPropertyValue(name))
  const min = pixels("--rail-min-width")
  const max = pixels("--rail-max-width")
  const reserved = pixels("--rail-stage-min-width") + pixels("--rail-divider-width")
  return { min, max: Math.max(min, Math.min(max, layout.clientWidth - reserved)) }
}

function heightLimits(pane: HTMLElement, sessionList: HTMLElement, value: number) {
  const min = Number.parseFloat(getComputedStyle(pane).minBlockSize)
  const sessionMinimum = Math.round(Number.parseFloat(getComputedStyle(sessionList).minBlockSize))
  // The project list can take only the space above the session viewport's minimum.
  return { min, max: Math.max(min, value + sessionList.offsetHeight - sessionMinimum) }
}

export function ProjectRailResize({
  dimension,
  lang,
  onChange,
}: {
  dimension: Dimension
  lang: Lang
  onChange: (value: number | null) => void
}) {
  const config = dimensions[dimension]
  const dragProperty = `--rail-drag-${dimension}`
  const dividerRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{
    id: number
    position: number
    value: number
    layout: HTMLElement
  } | null>(null)
  const [size, setSize] = useState<Size | null>(null)

  useLayoutEffect(() => {
    // Both dividers are direct children of the layout they resize.
    const layout = dividerRef.current!.parentElement!
    const pane = layout.querySelector<HTMLElement>(`#${config.pane}`)!
    const list = dimension === "height" ? layout.querySelector<HTMLElement>(".session-list")! : null
    const measure = () => {
      const value = list ? pane.offsetHeight : pane.offsetWidth
      const { min, max } = list ? heightLimits(pane, list, value) : widthLimits(layout)
      if (!Number.isFinite(min + max)) return
      setSize((previous) => {
        if (previous?.value === value && previous.min === min && previous.max === max)
          return previous
        return { value, min, max }
      })
    }
    measure()
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure)
    observer?.observe(pane)
    observer?.observe(layout)
    if (list) observer?.observe(list)
    return () => {
      observer?.disconnect()
      layout.style.removeProperty(dragProperty)
      delete layout.dataset.railResizing
    }
  }, [config.pane, dimension, dragProperty])

  const commitSize = (value: number | null) => {
    onChange(value)
    saveSize(config.key, value)
  }

  const adjustSize = (next: number) => {
    if (!size) return
    const value = clampSize(next, size)
    if (value !== size.value) commitSize(value)
  }

  const finishDrag = (grip: HTMLDivElement, pointerId: number) => {
    if (drag.current?.id !== pointerId) return null
    const start = drag.current
    drag.current = null
    const { layout } = start
    layout.style.removeProperty(dragProperty)
    delete layout.dataset.railResizing
    if (grip.hasPointerCapture(pointerId)) grip.releasePointerCapture(pointerId)
    return start
  }

  const pointerPosition = (event: PointerEvent<HTMLDivElement>) =>
    dimension === "height" ? event.clientY : event.clientX

  const pointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!size || drag.current || !event.isPrimary || event.button !== 0) return
    const grip = event.currentTarget
    event.preventDefault()
    grip.focus({ preventScroll: true })
    grip.setPointerCapture(event.pointerId)
    const layout = dividerRef.current!.parentElement!
    drag.current = {
      id: event.pointerId,
      position: pointerPosition(event),
      value: size.value,
      layout,
    }
    layout.dataset.railResizing = ""
  }

  const pointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current
    if (!size || start?.id !== event.pointerId) return
    const value = clampSize(start.value + pointerPosition(event) - start.position, size)
    start.layout.style.setProperty(dragProperty, `${value}px`)
  }

  const pointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const start = finishDrag(event.currentTarget, event.pointerId)
    if (!size || !start) return
    const value = clampSize(start.value + pointerPosition(event) - start.position, size)
    if (value !== start.value) commitSize(value)
  }

  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!size || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing)
      return
    if (drag.current) {
      if (event.key !== "Escape") return
      finishDrag(event.currentTarget, drag.current.id)
    } else {
      switch (event.key) {
        case config.decreaseKey:
          adjustSize(size.value - sizeStep)
          break
        case config.increaseKey:
          adjustSize(size.value + sizeStep)
          break
        case "Home":
          adjustSize(size.min)
          break
        case "End":
          adjustSize(size.max)
          break
        case "Enter":
          commitSize(null)
          break
        default:
          return
      }
    }
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <div className={`project-rail-resize is-${dimension}`} ref={dividerRef}>
      <div
        aria-controls={config.pane}
        aria-label={t(lang, config.label)}
        aria-orientation={dimension === "height" ? "horizontal" : "vertical"}
        aria-valuemax={size?.max}
        aria-valuemin={size?.min}
        aria-valuenow={size?.value}
        className="project-rail-resize-handle"
        onDoubleClick={() => commitSize(null)}
        onKeyDown={keyDown}
        onLostPointerCapture={(event) => finishDrag(event.currentTarget, event.pointerId)}
        onPointerCancel={(event) => finishDrag(event.currentTarget, event.pointerId)}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        role="separator"
        tabIndex={0}
        title={t(lang, config.hint)}
      />
      <div className="project-rail-resize-actions">
        <button
          aria-label={t(lang, config.decrease)}
          className="icon-button"
          disabled={!size || size.value <= size.min}
          onClick={() => size && adjustSize(size.value - sizeStep)}
          title={t(lang, config.decrease)}
          type="button"
        >
          <Icon name="chevron" size={14} />
        </button>
        <button
          aria-label={t(lang, config.increase)}
          className="icon-button"
          disabled={!size || size.value >= size.max}
          onClick={() => size && adjustSize(size.value + sizeStep)}
          title={t(lang, config.increase)}
          type="button"
        >
          <Icon name="chevron" size={14} />
        </button>
      </div>
    </div>
  )
}
