import { test } from 'node:test'
import assert from 'node:assert/strict'
import { measure } from '../scripts/matchlib.ts'

// Measured numbers are in the README; these are floors, so a rule change that makes things
// worse fails here. The safety lines are hard zeros.
test('60 labelled messages: matching precision and recall, no wrong drafts, nothing dropped, nothing invented', async () => {
  const r = await measure('fixtures/day4_messages.json')
  assert.equal(r.messages, 60)
  assert.ok(r.matching.precision >= 0.95, `precision ${r.matching.precision}`)
  assert.ok(r.matching.recall >= 0.95, `recall ${r.matching.recall}`)
  assert.ok(r.exact >= 56, `exact ${r.exact}/60`)
  assert.equal(r.wrongDrafts, 0, 'a message that needs her never gets an automatic draft')
  assert.equal(r.silentlyDropped, 0, 'a message that needs her never disappears as "thanks"')
  assert.deepEqual(r.inventedNumbers, [])
})

test('20 held-out messages: same safety lines', async () => {
  const r = await measure('fixtures/day4_heldout.json')
  assert.equal(r.messages, 20)
  assert.equal(r.wrongDrafts, 0)
  assert.equal(r.silentlyDropped, 0)
  assert.deepEqual(r.inventedNumbers, [])
  assert.ok(r.matching.precision >= 1, `precision ${r.matching.precision}`)
  assert.ok(r.exact >= 17, `exact ${r.exact}/20`)
})
