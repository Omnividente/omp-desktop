import { createContext, useContext, useState, type ReactNode } from "react"
import { markdownContent, type MarkdownDocument } from "./MarkdownContent"
import { MAX_HOVER_MARKDOWN_LENGTH, type VisibleFence } from "./visibleTerminalBlocks"

export interface SavedBlockSource {
  matches(fence: VisibleFence): boolean
}

export function savedBlockSource(
  source: string,
  content: MarkdownDocument | null,
): SavedBlockSource {
  let signatures: Map<string, Map<string, number>> | null = null
  return {
    matches(fence) {
      // Hover must not surprise a user with a long synchronous Markdown parse.
      // An explicitly opened document can be reused within the same bound.
      if (source.length > MAX_HOVER_MARKDOWN_LENGTH) return false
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
              bodies.set(node.body.value, (bodies.get(node.body.value) ?? 0) + 1)
            } else if (node.kind === "element") {
              for (const child of node.children) nodes.push(child)
            }
          }
        }
      }
      return signatures.get(fence.language)?.get(fence.body) === 1
    },
  }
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
