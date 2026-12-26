// Both quick-copy routes dispatch user-initiated writes. Prevent overlapping
// writes from racing across answer/tab changes or the two different controls.
let pending = false

export function beginQuickCodeClipboard(): (() => void) | null {
  if (pending) return null
  pending = true
  return () => {
    pending = false
  }
}
