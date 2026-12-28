// WebKit's WebDriver JSON packets need not retain property insertion order.
// All five exact string fields and one callback are still mandatory.
export const expectedCallback = Object.freeze({
  id: "fixture-shared",
  filePath: "/synthetic/sessions/1.jsonl",
  cwd: "/synthetic/project-1",
  createdAt: "2026-12-24T00:00:00.000Z",
  fileStamp: "unix:1:2:3",
})
const fields = Object.keys(expectedCallback)
const object = value => value !== null && typeof value === "object" && !Array.isArray(value)

export function exactOneCallback(resumed) {
  if (!Array.isArray(resumed) || resumed.length !== 1 || !object(resumed[0])) return false
  const callback = resumed[0]
  return Reflect.ownKeys(callback).length === fields.length &&
    fields.every(key => Object.hasOwn(callback, key) && callback[key] === expectedCallback[key])
}

// The proof fixture only. Never copy unknown page text, keys, paths, errors or values
// into the diagnostic; preserve known synthetic labels and exact-match/missing flags.
const count = n => Number.isSafeInteger(n) && n >= 0 ? (n <= 1000 ? n : "over-limit") : "invalid"
const bool = v => typeof v === "boolean" ? v : null
const known = (v, allowed) => allowed.includes(v) ? v : "redacted"
const titles = [
  "Alpha first exact", "Alpha later exact", "Bravo same ID", "Charlie third",
  "The session history is unavailable or has changed.",
]
function summarizeCallback(value) {
  if (!object(value)) return { shape: "invalid" }
  return {
    keyCount: count(Reflect.ownKeys(value).length),
    extraCount: count(Reflect.ownKeys(value).filter(key => !fields.includes(key)).length),
    fieldMatches: Object.fromEntries(fields.map(key => [
      key, !Object.hasOwn(value, key) ? "missing" : value[key] === expectedCallback[key] ? "exact" : "different",
    ])),
  }
}

export function failureSnapshot(label, state) {
  if (!object(state)) return { label, observed: false }
  const ledger = object(state.ledger) ? state.ledger : {}
  const resumed = Array.isArray(ledger.resumed) ? ledger.resumed : null
  return {
    label, observed: true,
    phase: known(state.phase, ["initial", "reorder", "hidden", "restored", "missing"]),
    set: known(state.set, ["", "1"]),
    dialog: bool(state.dialog), visible: bool(state.visible),
    rowCount: count(Array.isArray(state.rows) ? state.rows.length : NaN),
    rows: Array.isArray(state.rows) ? state.rows.slice(0, 4).map(row => ({
      title: known(row?.title, titles), disabled: bool(row?.disabled),
    })) : [],
    choiceCount: count(Array.isArray(state.choices) ? state.choices.length : NaN),
    choices: Array.isArray(state.choices) ? state.choices.slice(0, 4).map(row => ({
      title: known(row?.title, titles), checked: bool(row?.checked), focused: bool(row?.focused),
    })) : [],
    ledger: {
      writes: count(ledger.writes), captures: count(ledger.captures), sameStorage: bool(ledger.sameStorage),
      resumedCount: count(resumed?.length), exactOneCallback: exactOneCallback(resumed),
      callbacks: resumed ? resumed.slice(0, 2).map(summarizeCallback) : [],
    },
  }
}
