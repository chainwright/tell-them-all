// One input per reply (judges round 2, P0-5). The simulator reports a tap on the first row with
// no row index, so the first row is never Send: it is "Later". A tap on Send (row 2) always
// names its row, so it needs no "Send to Anna?" question; the 5 s cancel window stays.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reduce, view, sendable, type Input, type State } from '../app/src/screens.ts'
import type { Card, Fanout, FanoutRecipient } from '../shared/types.ts'

const card = (over: Partial<Card> = {}): Card => ({
  id: 1, kind: 'answer', chatId: 7001, customer: 'Anna', quote: 'Is the blue mug still available?',
  draft: 'Hi Anna, yes, the blue mug is in stock - 2 left. Shall I keep one for you?', channel: 'chat', channelNote: 'your Telegram',
  status: 'pending', createdAt: 0, factLine: 'Your list: blue mug - 2 left', ...over,
})
const onCard = (c: Card): State => ({ screen: { name: 'card', cardId: c.id }, cards: [c], shopConnected: true })
const rec = (chatId: number, name: string, channel: FanoutRecipient['channel']): FanoutRecipient => ({
  chatId, name, channel, note: channel === 'phone' ? "can't message from here" : 'your Telegram', text: `Hi ${name}, your blue mug shipped today!`,
  why: 'bought', skip: false, status: channel === 'phone' ? 'not_sent' : 'pending',
})
const batch: Fanout = {
  id: 5, kind: 'shipped', heard: 'batch shipped.', headline: 'Shipped today: 3 paid orders', arithmetic: '3 bought = 3', split: '',
  status: 'draft', createdAt: 0, recipients: [rec(1, 'Anna', 'chat'), rec(2, 'Tom', 'bot'), rec(9, 'Lena', 'phone')],
}
const BARE: Input = { type: 'click' }

test('a reply card: Later is row 1, Send is row 2; the Send tap sends at once, with no question screen', () => {
  const c = card()
  assert.deepEqual(view(onCard(c)).items, ['Later', 'Send to Anna', 'Edit'])
  const send = reduce(onCard(c), { type: 'click', index: 1 })
  assert.deepEqual(send.effects, [{ type: 'act', cardId: 1, action: 'send', shown: c.draft }])
  assert.equal(send.state.screen.name, 'result', 'straight to "Sending to Anna…", then the 5 s countdown')
  assert.doesNotMatch(view(send.state).text, /\?/)
  // A tap that names no row is the first row: Later. It can never send.
  assert.deepEqual(reduce(onCard(c), BARE).effects, [{ type: 'act', cardId: 1, action: 'later' }])
  assert.deepEqual(reduce(onCard(c), { type: 'click', index: 2 }).state.screen.name, 'edit')
})

test('the same on every screen that sends: ask-again, add order, voice answer, fan-out', () => {
  const told = 'Hi Anna, your blue mug shipped today!'
  const again = card({ kind: 'ask_again', draft: told, toldText: told, toldAt: 100, askedAt: 200 })
  assert.deepEqual(view(onCard(again)).items, ['Later', 'Resend to Anna', 'Edit'])
  assert.deepEqual(reduce(onCard(again), BARE).effects, [{ type: 'act', cardId: 1, action: 'later' }])

  const order = card({ kind: 'add_order', item: 'blue mug', paid: false, draft: 'Thanks, Anna!' })
  assert.deepEqual(view(onCard(order)).items, ['Later', 'Add order + tell Anna', 'Add, already paid · tell Anna'])
  assert.deepEqual(reduce(onCard(order), BARE).effects, [{ type: 'act', cardId: 1, action: 'later' }])
  assert.deepEqual(reduce(onCard(order), { type: 'click', index: 1 }).effects, [{ type: 'act', cardId: 1, action: 'add_order', shown: 'Thanks, Anna!', paid: false }])

  const edit: State = { screen: { name: 'edit', cardId: 1, listening: false, heardMs: 900, heard: 'Yes, two left.' }, cards: [card()], shopConnected: true }
  assert.deepEqual(view(edit).items, ['Later', 'Send to Anna', 'Say it again'])
  assert.deepEqual(reduce(edit, BARE).effects, [{ type: 'act', cardId: 1, action: 'later' }])
  assert.deepEqual(reduce(edit, { type: 'click', index: 1 }).effects, [{ type: 'act', cardId: 1, action: 'send', text: 'Yes, two left.' }])

  // Fan-out: the summary after every message was seen, and the card once seen.
  let s: State = { screen: { name: 'preview', id: 5, index: 0 }, cards: [], shopConnected: true, fanouts: [batch] }
  for (let i = 0; i < 3; i++) s = reduce(s, { type: 'scroll', dir: 'down' }).state
  assert.deepEqual(view(s).items, ['Later', 'Send to 2'])
  assert.deepEqual(reduce(s, BARE).effects, [{ type: 'fanout_act', id: 5, action: 'later' }])
  const go = reduce(s, { type: 'click', index: 1 })
  assert.equal(go.state.screen.name, 'sending')
  assert.deepEqual(go.effects[0], { type: 'fanout_act', id: 5, action: 'send', shown: sendable(batch).map((r) => ({ chatId: r.chatId, text: r.text })) })
  const seenCard: State = { ...s, screen: { name: 'fanout', id: 5 } }
  assert.deepEqual(view(seenCard).items, ['Later', 'Send to 2'])
  assert.deepEqual(reduce(seenCard, BARE).effects, [{ type: 'fanout_act', id: 5, action: 'later' }])
})

test('no screen asks "Send to …?" any more, and no bare tap sends from any of them', () => {
  const told = 'Hi Anna, your blue mug shipped today!'
  const cards = [card(), card({ id: 2, kind: 'ask_again', draft: told, toldText: told, toldAt: 100, askedAt: 200 }), card({ id: 3, kind: 'add_order', item: 'blue mug', draft: 'Thanks!' }), card({ id: 4, kind: 'reply' })]
  const screens: State['screen'][] = [
    ...cards.map((c) => ({ name: 'card' as const, cardId: c.id })),
    { name: 'edit', cardId: 1, listening: false, heardMs: 1, heard: 'ok' },
    { name: 'fanout', id: 5 },
    { name: 'preview', id: 5, index: 3 },
  ]
  for (const screen of screens) {
    const s: State = { screen, cards, shopConnected: true, fanouts: [batch], seen: {} }
    const r = reduce(s, BARE)
    assert.ok(!r.effects.some((e) => (e.type === 'act' && (e.action === 'send' || e.action === 'add_order')) || (e.type === 'fanout_act' && e.action === 'send')), `bare tap sends on ${screen.name}`)
    assert.doesNotMatch(view(r.state).text, /tap = yes/, `${screen.name} asks`)
  }
})
