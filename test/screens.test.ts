import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cutBytes, reduce, view, withCards, MENU_PRIVACY, type State } from '../app/src/screens.ts'
import type { Card } from '../shared/types.ts'

const card = (id: number, over: Partial<Card> = {}): Card => ({
  id,
  kind: 'reply',
  chatId: 7000 + id,
  customer: `C${id}`,
  quote: 'Has my mug shipped?',
  draft: `Hi C${id}, yes!`,
  channel: 'chat',
  channelNote: 'your chat',
  status: 'pending',
  createdAt: 0,
  ...over,
})

const inbox = (cards: Card[]): State => ({ screen: { name: 'inbox' }, cards, shopConnected: true })
const bytes = (s: string) => new TextEncoder().encode(s).length

test('root double tap exits through the system dialog; inner pages go back', () => {
  assert.deepEqual(reduce(inbox([]), { type: 'double' }).effects, [{ type: 'exit' }])
  const setup: State = { screen: { name: 'setup', reason: 'no_server' }, cards: [], shopConnected: false }
  assert.deepEqual(reduce(setup, { type: 'double' }).effects, [{ type: 'exit' }])
  const onCard: State = { ...inbox([card(1)]), screen: { name: 'card', cardId: 1 } }
  const back = reduce(onCard, { type: 'double' })
  assert.equal(back.state.screen.name, 'inbox')
  assert.deepEqual(back.effects, [])
  const editing: State = { ...onCard, screen: { name: 'edit', cardId: 1, listening: true, heardMs: 200 } }
  const r = reduce(editing, { type: 'double' })
  assert.equal(r.state.screen.name, 'card')
  assert.deepEqual(r.effects, [{ type: 'mic', on: false, discard: true }])
})

test('tap on a list row opens that card; the card offers our own Send / Edit / Later', () => {
  const s = inbox([card(1), card(2)])
  const r = reduce(s, { type: 'click', index: 1 })
  assert.deepEqual(r.state.screen, { name: 'card', cardId: 2 })
  const v = view(r.state)
  assert.deepEqual(v.items, ['Send to C2', 'Edit', 'Later'])
  assert.ok(!v.menu.some((m) => /send|later|edit/i.test(m.itemName)), 'menu holds only secondary actions')
})

test('a click with no index (simulator sysEvent) falls back to the first row; itemName wins when present', () => {
  const s = inbox([card(1), card(2)])
  assert.deepEqual(reduce(s, { type: 'click' }).state.screen, { name: 'card', cardId: 1 })
  const label = view(s).items![1]
  assert.deepEqual(reduce(s, { type: 'click', itemName: label }).state.screen, { name: 'card', cardId: 2 })
})

test('Send emits one act effect and shows progress; Later is its own action', () => {
  const s: State = { ...inbox([card(1)]), screen: { name: 'card', cardId: 1 } }
  const send = reduce(s, { type: 'click', index: 0 })
  assert.deepEqual(send.effects, [{ type: 'act', cardId: 1, action: 'send', shown: 'Hi C1, yes!' }])
  assert.equal(send.state.screen.name, 'result')
  assert.deepEqual(reduce(s, { type: 'click', index: 2 }).effects, [{ type: 'act', cardId: 1, action: 'later' }])
})

test('an unreachable customer gets no Send button and an honest reason', () => {
  const s: State = { ...inbox([card(1, { channel: 'phone', channelNote: "can't message from here (no message from them in 24 h)" })]), screen: { name: 'card', cardId: 1 } }
  const v = view(s)
  assert.deepEqual(v.items, ['Done, told from phone', 'Later'])
  assert.match(v.text.replace(/\n/g, ' '), /Can't message from here \(no message from them in 24 h\)/)
  assert.deepEqual(reduce(s, { type: 'click', index: 0 }).effects, [{ type: 'act', cardId: 1, action: 'done' }])
})

test('Edit: long press opens the mic, PCM time is counted, release closes it', () => {
  let s: State = { ...inbox([card(1)]), screen: { name: 'edit', cardId: 1, listening: false, heardMs: 0 } }
  let r = reduce(s, { type: 'long' })
  assert.deepEqual(r.effects, [{ type: 'mic', on: true, purpose: 'reply', cardId: 1 }])
  s = reduce(reduce(r.state, { type: 'audio', ms: 100 }).state, { type: 'audio', ms: 300 }).state
  assert.match(view(s).text, /Listening… 0\.4 s/)
  r = reduce(s, { type: 'long_release' })
  assert.deepEqual(r.effects, [{ type: 'mic', on: false }])
})

test('Edit: a mic that fails to open says so instead of pretending to listen', () => {
  const s: State = { ...inbox([card(1)]), screen: { name: 'edit', cardId: 1, listening: true, heardMs: 0 } }
  const r = reduce(s, { type: 'mic_failed' })
  assert.match(view(r.state).text, /Microphone not available/)
})

test('list labels fit the 63-byte item limit, also in Cyrillic', () => {
  const long = 'Олена: Добрий день! Синя чашка ще є? Хочу дві, і ще одну зелену.'
  const cut = cutBytes(long)
  assert.ok(bytes(cut) <= 63, `${bytes(cut)} bytes`)
  assert.ok(cut.endsWith('…'))
  const s = inbox([card(1, { customer: 'Олена', quote: long })])
  for (const item of view(s).items!) assert.ok(bytes(item) <= 63)
})

test('menu items fit 32 bytes and Privacy opens the privacy page', () => {
  const v = view(inbox([card(1)]))
  for (const m of v.menu) assert.ok(bytes(m.itemName) <= 32)
  const r = reduce(inbox([card(1)]), { type: 'menu', id: MENU_PRIVACY })
  assert.equal(r.state.screen.name, 'privacy')
  assert.match(view(r.state).text, /STOP/)
})

test('fresh data: setup turns into the list; a card that disappeared returns to the list', () => {
  const setup: State = { screen: { name: 'setup', reason: 'connecting' }, cards: [], shopConnected: false }
  assert.equal(withCards(setup, [card(1)], true).screen.name, 'inbox')
  assert.deepEqual(withCards(setup, [], false).screen, { name: 'setup', reason: 'no_shop' })
  const onCard: State = { ...inbox([card(1)]), screen: { name: 'card', cardId: 1 } }
  assert.equal(withCards(onCard, [card(2)], true).screen.name, 'inbox')
})

test('first screen is never empty', () => {
  const v = view({ screen: { name: 'setup', reason: 'connecting' }, cards: [], shopConnected: false })
  assert.match(v.text, /Connecting/)
  assert.match(view(inbox([])).text, /Nothing waiting/)
})
