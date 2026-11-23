// Voice by tap, not only by long press: the OS may own long press on some firmware, and the
// docs call long press an enhancement, not the only path.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reduce, view, MAX_ROWS, SAY_ROW, type State } from '../app/src/screens.ts'
import type { Card } from '../shared/types.ts'

const card = (id: number, over: Partial<Card> = {}): Card => ({
  id, kind: 'exception', chatId: 100 + id, customer: `C${id}`, quote: 'Can you make a custom mug?', draft: '', missing: 'Not in your list',
  channel: 'chat', channelNote: 'your Telegram', status: 'pending', createdAt: 0, ...over,
})

test('the list always ends with a row that starts an update by tap; tap again = done', () => {
  for (const n of [1, 4, 9]) {
    const s: State = { screen: { name: 'inbox' }, cards: Array.from({ length: n }, (_, i) => card(i + 1)), shopConnected: true }
    const v = view(s)
    assert.ok(v.items!.length <= MAX_ROWS, `${n} cards: ${v.items!.length} rows`)
    assert.equal(v.items!.at(-1), SAY_ROW)
    const r = reduce(s, { type: 'click', index: v.items!.length - 1 })
    assert.deepEqual(r.state.screen, { name: 'say', listening: true, heardMs: 0, byTap: true })
    assert.deepEqual(r.effects, [{ type: 'mic', on: true, purpose: 'fact' }])
    assert.match(view(r.state).text, /tap = done/)
    const stop = reduce(r.state, { type: 'click' })
    assert.deepEqual(stop.effects, [{ type: 'mic', on: false }])
    assert.equal((stop.state.screen as { thinking?: boolean }).thinking, true)
  }
})

test('nothing waiting: a tap starts an update too', () => {
  const s: State = { screen: { name: 'inbox' }, cards: [], shopConnected: true }
  assert.match(view(s).text, /tap = say an update to everyone/)
  const r = reduce(s, { type: 'click' })
  assert.equal(r.state.screen.name, 'say')
  assert.deepEqual(r.effects, [{ type: 'mic', on: true, purpose: 'fact' }])
})

test('after "not an update I know", tap tries again; double tap goes back', () => {
  const s: State = { screen: { name: 'say', listening: false, heardMs: 0, note: 'Heard "hello". Not an update I know.' }, cards: [], shopConnected: true }
  assert.equal(reduce(s, { type: 'click' }).state.screen.name, 'say')
  assert.deepEqual(reduce(s, { type: 'click' }).effects, [{ type: 'mic', on: true, purpose: 'fact' }])
  assert.equal(reduce(s, { type: 'double' }).state.screen.name, 'inbox')
})

test('answer by voice: tap to start talking, tap again to stop', () => {
  const s: State = { screen: { name: 'edit', cardId: 1, listening: false, heardMs: 0 }, cards: [card(1)], shopConnected: true }
  assert.match(view(s).text, /tap = start talking/)
  const on = reduce(s, { type: 'click' })
  assert.deepEqual(on.effects, [{ type: 'mic', on: true, purpose: 'reply', cardId: 1 }])
  const off = reduce(on.state, { type: 'click' })
  assert.deepEqual(off.effects, [{ type: 'mic', on: false }])
  // Hold still works as the fast path.
  assert.deepEqual(reduce(s, { type: 'long' }).effects, [{ type: 'mic', on: true, purpose: 'reply', cardId: 1 }])
})
