export type NavigationEnterCode = "Enter" | "NumpadEnter"

// The WebView can change or omit the logical label during a physical hold.
export function navigationEnterCode(
  event: Pick<KeyboardEvent, "code" | "key" | "keyCode" | "which" | "location">,
): NavigationEnterCode | null {
  if (event.code === "Enter" || event.code === "NumpadEnter") return event.code
  if (event.code && event.code !== "Unidentified") return null
  if (event.key !== "Enter" && event.keyCode !== 13 && event.which !== 13) return null
  return event.location === 3 ? "NumpadEnter" : "Enter"
}
