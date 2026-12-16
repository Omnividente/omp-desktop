// Only the new chooser shortcut uses this boundary; ordinary chooser events
// are intentionally unchanged.
export function isNativeShortcutInput(event: Event): boolean {
  return event.isTrusted
}

export function readActionKey(native: WindowEventMap["keydown"]) {
  const { key, code, location, keyCode } = native
  const physical = code && code !== "Unidentified" ? code : null
  // React can normalize Unidentified + legacy 13 to Enter. That is evidence of
  // a held key, not a new logical Enter intent. A known unrelated code wins.
  const logical = key === "Enter"
  const alias =
    (!key || key === "Unidentified") &&
    (physical === "Enter" || physical === "NumpadEnter" || (!physical && keyCode === 13))
  const owner = physical ?? (logical || alias ? (location === 3 ? "NumpadEnter" : "Enter") : null)
  return { owner: owner ? owner + ":" + location : null, logical, alias }
}
