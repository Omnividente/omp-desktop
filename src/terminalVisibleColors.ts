import type { IBufferCell, Terminal } from "@xterm/xterm"
import xtermMetadata from "@xterm/xterm/package.json"

interface ColorValue {
  rgba?: unknown
}
interface LiveTheme {
  foreground?: ColorValue
  background?: ColorValue
  ansi?: ColorValue[]
}
interface XtermColorAccess {
  _core?: {
    _themeService?: { colors?: LiveTheme }
    _decorationService?: { decorations?: IterableIterator<unknown> }
  }
}

function opaqueRgb(color: ColorValue | undefined): number | null {
  const rgba = color?.rgba
  return typeof rgba === "number" &&
    Number.isInteger(rgba) &&
    rgba >= 0 &&
    rgba <= 0xffffffff &&
    (rgba & 0xff) === 0xff
    ? rgba >>> 8
    : null
}

/**
 * xterm's public theme options do not include live OSC 4/10/11 updates.
 * The pinned 6.0.0 theme service is inspected read-only, with no writes to the
 * renderer or parser. Unknown versions/shapes, decorations or transparency
 * disable this optional feature rather than fall back to stale theme options.
 */
export function visibleColorCheck(terminal: Terminal): ((cell: IBufferCell) => boolean) | null {
  if (xtermMetadata.version !== "6.0.0") return null
  let colors: LiveTheme | undefined
  try {
    const core = (terminal as unknown as XtermColorAccess)._core
    colors = core?._themeService?.colors
    const decorations = core?._decorationService?.decorations
    if (!decorations || typeof decorations.next !== "function" || !decorations.next().done)
      return null
  } catch {
    return null
  }
  const fgDefault = opaqueRgb(colors?.foreground)
  const bgDefault = opaqueRgb(colors?.background)
  const ansi = colors?.ansi
  const boldBright = terminal.options.drawBoldTextInBrightColors
  if (
    fgDefault === null ||
    bgDefault === null ||
    !Array.isArray(ansi) ||
    ansi.length !== 256 ||
    typeof boldBright !== "boolean"
  )
    return null
  const palette = ansi

  function resolve(cell: IBufferCell, originalForeground: boolean, renderedForeground: boolean) {
    if (originalForeground ? cell.isFgDefault() : cell.isBgDefault())
      return originalForeground ? fgDefault : bgDefault
    const value = originalForeground ? cell.getFgColor() : cell.getBgColor()
    if (!Number.isInteger(value) || value < 0) return null
    if (originalForeground ? cell.isFgRGB() : cell.isBgRGB())
      return value <= 0xffffff ? value : null
    if (originalForeground ? cell.isFgPalette() : cell.isBgPalette()) {
      if (value >= 256) return null
      const index =
        renderedForeground && boldBright && cell.isBold() && value < 8 ? value + 8 : value
      return opaqueRgb(palette[index])
    }
    return null
  }

  return (cell) => {
    if (cell.isInvisible() || cell.isBlink()) return false
    const inverse = !!cell.isInverse()
    const foreground = resolve(cell, !inverse, true)
    const background = resolve(cell, inverse, false)
    if (foreground === null || background === null || foreground === background) return false
    if (cell.isDim()) {
      // Only a known, normal default background makes dim blending simple.
      // A one-channel rounding difference is not a defensible visible glyph.
      if (inverse || !cell.isBgDefault()) return false
      const differs = [0, 8, 16].some(
        (shift) => Math.abs(((foreground >>> shift) & 0xff) - ((background >>> shift) & 0xff)) > 1,
      )
      if (!differs) return false
    }
    return true
  }
}
