import assert from "node:assert/strict"
import test from "node:test"
import { exactOneCallback, expectedCallback, failureSnapshot } from "./saved-tabs-batch-callback.mjs"

const oldComparison = resumed => resumed.length === 1 &&
  JSON.stringify(resumed[0]) === JSON.stringify(expectedCallback)
const reordered = {
  fileStamp: expectedCallback.fileStamp,
  createdAt: expectedCallback.createdAt,
  id: expectedCallback.id,
  cwd: expectedCallback.cwd,
  filePath: expectedCallback.filePath,
}

test("R1 rejects a reordered exact five-field packet; R2 accepts it without changing identity", () => {
  // Actual Linux packet reordered row and ledger properties; callback itself was
  // not recorded. This exercises the same transport property on a synthetic exact callback.
  const sourceLedger = { writes: 0, captures: 0, resumed: [expectedCallback], sameStorage: true }
  const receivedLedger = { sameStorage: true, captures: 0, resumed: [reordered], writes: 0 }
  assert.notEqual(JSON.stringify(sourceLedger), JSON.stringify(receivedLedger))
  assert.equal(oldComparison(receivedLedger.resumed), false)
  assert.equal(exactOneCallback(receivedLedger.resumed), true)
  assert.equal(exactOneCallback([expectedCallback]), true)
})

test("all exact callback permutations pass, every wrong/missing/extra/count variant fails", () => {
  const keys = Object.keys(expectedCallback)
  const permutations = list => list.length === 0 ? [[]] :
    list.flatMap((item, index) => permutations(list.filter((_, i) => i !== index)).map(rest => [item, ...rest]))
  const orders = permutations(keys)
  assert.equal(orders.length, 120)
  for (const order of orders) {
    const packet = JSON.parse(JSON.stringify(Object.fromEntries(order.map(key => [key, expectedCallback[key]]))))
    assert.equal(exactOneCallback([packet]), true)
  }
  for (const key of keys) {
    assert.equal(exactOneCallback([{ ...reordered, [key]: "different" }]), false, key + " wrong")
    const missing = { ...reordered }; delete missing[key]
    assert.equal(exactOneCallback([missing]), false, key + " missing")
  }
  const extra = { ...reordered, extra: "unexpected" }
  const hiddenExtra = Object.defineProperty({ ...reordered }, "hidden", { value: 1 })
  const symbolExtra = { ...reordered, [Symbol("extra")]: 1 }
  for (const invalid of [null, [], [reordered, reordered], [extra], [hiddenExtra], [symbolExtra], [null], [[]], "wrong", [{ ...reordered, fileStamp: 1 }]]) {
    assert.equal(exactOneCallback(invalid), false)
  }
})

test("failure diagnostics retain only bounded synthetic labels and exact-field flags", () => {
  const snapshot = failureSnapshot("explicit-one-callback", {
    phase: "unknown-secret", set: "1", visible: true, dialog: false,
    rows: Array.from({ length: 10 }, () => ({ title: "unknown-secret", text: "unknown-secret", disabled: false })),
    choices: [],
    ledger: {
      sameStorage: true, captures: 0, writes: 0,
      resumed: Array.from({ length: 10 }, () => ({ ...reordered, filePath: "unknown-secret", extra: "unknown-secret" })),
    },
  })
  assert.equal(snapshot.ledger.resumedCount, 10)
  assert.equal(snapshot.ledger.exactOneCallback, false)
  assert.equal(snapshot.ledger.callbacks.length, 2)
  assert.equal(snapshot.ledger.callbacks[0].fieldMatches.filePath, "different")
  assert.equal(snapshot.ledger.callbacks[0].extraCount, 1)
  assert.equal(snapshot.rows.length, 4)
  assert.ok(!JSON.stringify(snapshot).includes("unknown-secret"))
  assert.equal(failureSnapshot("explicit-one-callback", false).observed, false)
  const good = failureSnapshot("explicit-one-callback", { ledger: { resumed: [reordered], writes: 0, captures: 0, sameStorage: true } })
  assert.equal(good.ledger.exactOneCallback, true)
  assert.deepEqual(Object.values(good.ledger.callbacks[0].fieldMatches), Array(5).fill("exact"))
})
