import { createContext, useContext, useState, type ReactNode } from "react"
import { markdownContent, type MarkdownDocument } from "./MarkdownContent"
import { MAX_HOVER_MARKDOWN_LENGTH, safeLiteral, type VisibleFence } from "./visibleTerminalBlocks"

export interface SavedBlockSource {
  matches(fence: VisibleFence): boolean
  bodyFor(fence: VisibleFence): string | null
}

type BlockSignature = { count: number; literalFence: boolean }

function clippedRowsMatchSource(fence: VisibleFence, body: string, at: number) {
  if (fence.boundary === "opening") {
    if (!fence.clippedEnd) return false
    const rest = body.slice(at + fence.body.length)
    const end = rest.indexOf("\n")
    if (end === -1) return false
    const next = rest.slice(0, end)
    // A full physical row may continue offscreen. With a blank at its edge,
    // don't infer missing characters (including a possible wide-glyph gap).
    return fence.clippedEnd.atEdge
      ? next.startsWith(fence.clippedEnd.text)
      : next === fence.clippedEnd.text
  }
  if (fence.clippedStart !== null) {
    if (at <= 0) return false
    // The complete suffix starts after a known LF, so compare the clipped
    // visible head against the immediately preceding source logical line.
    const before = body.slice(0, at - 1)
    return before.slice(before.lastIndexOf("\n") + 1).endsWith(fence.clippedStart)
  }
  return true
}

export function savedBlockSource(
  source: string,
  content: MarkdownDocument | null,
): SavedBlockSource {
  let signatures: Map<string, Map<string, BlockSignature>> | null = null
  const bodyFor = (fence: VisibleFence): string | null => {
    // Hover must not surprise a user with a long synchronous Markdown parse.
    // An explicitly opened document can be reused within the same bound.
    if (source.length > MAX_HOVER_MARKDOWN_LENGTH || !fence.body) return null
    if (!signatures) {
      signatures = new Map()
      const parsed = content ?? markdownContent(source)
      if (!parsed.formattingFailed && !parsed.sourceMode) {
        const nodes = [...parsed.nodes]
        while (nodes.length) {
          const node = nodes.pop()!
          if (node.kind === "code") {
            let bodies = signatures.get(node.language)
            if (!bodies) {
              bodies = new Map()
              signatures.set(node.language, bodies)
            }
            const previous = bodies.get(node.body.value)
            bodies.set(node.body.value, {
              count: (previous?.count ?? 0) + 1,
              literalFence: node.literalFence || !!previous?.literalFence,
            })
          } else if (node.kind === "element") {
            for (const child of node.children) nodes.push(child)
          }
        }
      }
    }
    if (fence.boundary === "complete") {
      return fence.language !== null && signatures.get(fence.language)?.get(fence.body)?.count === 1
        ? fence.body
        : null
    }
    // For a partially visible block, establish one exact line-aligned occurrence
    // anywhere in the selected answer's code bodies. Even repeated text inside
    // another block invalidates the association. Only an actual complete literal
    // source fence with the matching boundary may supply unseen source bytes.
    let occurrence = false
    let matched: string | null = null
    for (const [language, bodies] of signatures) {
      for (const [body, signature] of bodies) {
        for (let at = body.indexOf(fence.body); at !== -1; at = body.indexOf(fence.body, at + 1)) {
          if (at !== 0 && body[at - 1] !== "\n") continue
          if (occurrence || signature.count !== 1) return null
          occurrence = true
          const boundaryMatches =
            fence.boundary === "opening"
              ? at === 0 && language === fence.language
              : at + fence.body.length === body.length
          if (
            boundaryMatches &&
            signature.literalFence &&
            body.length > fence.body.length &&
            clippedRowsMatchSource(fence, body, at) &&
            safeLiteral(body)
          )
            matched = body
        }
      }
    }
    return matched
  }
  return { matches: (fence) => bodyFor(fence) !== null, bodyFor }
}

function createSourceStore() {
  let current: SavedBlockSource | null = null
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    set(value: SavedBlockSource | null) {
      if (current === value) return
      current = value
      for (const listener of listeners) listener()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

const SourceContext = createContext<ReturnType<typeof createSourceStore> | null>(null)
export function TerminalBlockCopyScope({ children }: { children: ReactNode }) {
  const [store] = useState(createSourceStore)
  return <SourceContext.Provider value={store}>{children}</SourceContext.Provider>
}
export function useTerminalBlockSource() {
  return useContext(SourceContext)
}
