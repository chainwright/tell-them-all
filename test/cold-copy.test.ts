// Plain words a first-time seller gets in 10 seconds (cold test round 1: 3/5). The labels the
// test seats stumbled on are gone; the list never draws a half row; titles are bright,
// details dimmer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inboxLabel, view, reduce, fanoutLabel, MAX_ROWS, BRIGHT, type State } from '../app/src/screens.ts'
import { splitLine } from '../server/reach.ts'
import type { Card, Fanout, FanoutRecipient } from '../shared/types.ts'

const card = (id: number, over: Partial<Card> = {}): Card => ({
  id, kind: 'answer', chatId: 100 + id, customer: `C${id}`, quote: 'Is the blue mug still available?',
  draft: `Hi C${id}, yes, the blue mug is in stock - 2 left.`, channel: 'chat', channelNote: 'your Telegram',
  status: 'pending', createdAt: 0, factLine: 'Your list: blue mug - 2 left', ...over,
})
const rec = (chatId: number, name: string, channel: FanoutRecipient['channel']): FanoutRecipient => ({
  chatId, name, channel, note: channel === 'phone' ? "can't message from here (no message from them in 24 h)" : channel === 'chat' ? 'your Telegram' : 'your shop bot',
  text: `Hi ${name}, your blue mug shipped today!`, why: 'bought', skip: false, status: channel === 'phone' ? 'not_sent' : 'pending',
})
const batch: Fanout = {
  id: 5, kind: 'shipped', heard: 'batch shipped.', headline: 'Shipped today: 5 paid orders', arithmetic: '5 bought = 5',
  split: '2 from your Telegram, 2 from your shop bot, 1 you tell from your phone', status: 'draft', createdAt: 0,
  recipients: [rec(1, 'Anna', 'chat'), rec(2, 'Олена', 'chat'), rec(3, 'Tom', 'bot'), rec(4, 'Sara', 'bot'), rec(9, 'Lena', 'phone')],
}

const JARGON = [/hold = say an update/, /\bAnswer · /, /Send \d+: /, /\d+ chat\b/, /\d+ bot\b/, /\+\d+\b/, /quiet 24 h\+/, /Reply via/, /You said:/, /-> [A-Z]/]

function allText(s: State): string {
  const v = view(s)
  return [v.text, ...(v.items ?? [])].join('\n')
}

test('the list: plain header, row labels that say what to do, no jargon', () => {
  const cards = [
    card(1),
    card(2, { kind: 'exception', missing: 'Norway is not in your shipping list', draft: '' }),
    card(3, { kind: 'add_order', item: 'green vase', paid: true, customer: 'Sara' }),
    card(4, { kind: 'ask_again', customer: 'Tom', toldText: 'x', draft: 'x', toldAt: 1, askedAt: 2 }),
  ]
  const s: State = { screen: { name: 'inbox' }, cards, shopConnected: true }
  const v = view(s)
  assert.match(v.text.split('\n')[0], /^4 customers waiting/)
  assert.match(v.text, /batch shipped/, 'the header says what holding does, with an example')
  assert.equal(inboxLabel(cards[0]), 'Ready · C1: Is the blue mug still available?')
  assert.match(inboxLabel(cards[1]), /^Needs you · C2:/)
  assert.match(inboxLabel(cards[2]), /^New order · Sara: green vase, says paid/)
  assert.match(inboxLabel(cards[3]), /^Asks again · Tom:/)
  for (const re of JARGON) assert.doesNotMatch(allText(s), re)
  assert.equal(v.blocks[0].color < BRIGHT, true, 'the header is dimmer than the rows')
})

test('more than five rows: a "More" row pages on, nothing is half drawn', () => {
  const cards = Array.from({ length: 9 }, (_, i) => card(i + 1))
  let s: State = { screen: { name: 'inbox' }, cards, shopConnected: true }
  let v = view(s)
  assert.ok((v.items?.length ?? 0) <= MAX_ROWS)
  const more = v.items!.length - 2
  assert.match(v.items![more], /^More: 6 more waiting/)
  s = reduce(s, { type: 'click', index: more }).state
  v = view(s)
  assert.equal(s.screen.name, 'inbox')
  assert.ok(v.items!.some((x) => x.includes('C4:')), 'next page')
  // A card on page 2 opens by its row.
  const r = reduce(s, { type: 'click', index: 0 })
  assert.deepEqual(r.state.screen, { name: 'card', cardId: 4 })
})

test('a card says plainly who sends it', () => {
  const s: State = { screen: { name: 'card', cardId: 1 }, cards: [card(1)], shopConnected: true }
  assert.match(view(s).text.replace(/\n/g, ' '), /You send from your Telegram: "Hi C1/)
  const b: State = { screen: { name: 'card', cardId: 1 }, cards: [card(1, { channel: 'bot', channelNote: 'your shop bot' })], shopConnected: true }
  assert.match(view(b).text.replace(/\n/g, ' '), /Your shop bot sends: "Hi C1/)
  const bright = view(s).blocks.find((x) => x.text.includes('Hi C1'))!
  const dim = view(s).blocks.find((x) => x.text.includes('C1: "Is the blue'))!
  assert.ok(bright.color > dim.color, 'the message is brighter than the quote')
})

test('fan-out card: heard, what it means, every name, who is told how, in words', () => {
  const s: State = { screen: { name: 'fanout', id: 5 }, cards: [], shopConnected: true, fanouts: [batch] }
  const t = allText(s)
  assert.match(t, /^Nothing sent yet\. Heard: "batch shipped\."/)
  assert.match(t, /Shipped today: 5 paid orders/)
  assert.match(t.replace(/\n/g, ' '), /To: Anna, Олена, Tom, Sara/)
  assert.match(t.replace(/\n/g, ' '), /Not sent: Lena - you tell from your phone/)
  for (const re of JARGON) assert.doesNotMatch(t, re)
  assert.equal(fanoutLabel(batch), 'Not sent yet · Shipped today: 5 paid orders')
})

test('the split line is words', () => {
  assert.equal(splitLine({ chat: [1, 2], bot: [], phone: [] }), 'All 2 from your Telegram')
  assert.equal(splitLine({ chat: [], bot: [3], phone: [] }), 'All 1 from your shop bot')
  assert.equal(splitLine({ chat: [1, 2], bot: [3, 4, 5], phone: [{ chatId: 9, note: 'x' }] }), '2 from your Telegram, 3 from your shop bot, 1 you tell from your phone')
})

test('preview: "leave out" instead of "remove", the channel in words', () => {
  const s: State = { screen: { name: 'preview', id: 5, index: 2 }, cards: [], shopConnected: true, fanouts: [batch] }
  const t = view(s).text
  assert.match(t, /^3\/5 · Tom · from your shop bot/)
  assert.match(t, /tap = leave Tom out/)
})

// Round 2 cold test: the fan-out card got 3/5. "They receive … the text is NOT shown", "no word
// 'not sent yet'", "Tracking for 1 of 5" opaque, "big empty band in the middle".
test('fan-out card, cold: nothing sent yet, one message as they get it, tracking in plain words, no band', () => {
  const f: Fanout = { ...batch, tracking: 'Tracking number: Tom only · 4 go without one' }
  const s: State = { screen: { name: 'fanout', id: 5 }, cards: [], shopConnected: true, fanouts: [f] }
  const v = view(s)
  const lines = v.text.split('\n')
  assert.equal(lines[0], 'Nothing sent yet. Heard: "batch shipped."')
  assert.equal(lines[1], 'Shipped today: 5 paid orders')
  assert.ok(lines.includes('e.g. "Hi Anna, your blue mug shipped today!"'), v.text)
  assert.ok(lines.includes('Tracking number: Tom only · 4 go without one'), v.text)
  assert.doesNotMatch(v.text, /Tracking for \d+ of \d+/)
  assert.equal(v.listUnderText, true, 'the list sits right under the text: no empty band in the middle')
  assert.deepEqual(v.items, ['See all 5 messages', 'Later'])
  assert.equal(v.pages, undefined, 'five people fit one page')
  // The same on the summary after the preview.
  assert.equal(view({ ...s, screen: { name: 'preview', id: 5, index: 5 } }).listUnderText, true)
})

// 25 Nov 2026 (video): with no customer card but an update not sent yet, the header said
// "0 customers waiting · tap one to answer" above it.
test('the list header names an unsent update instead of "0 customers waiting"', () => {
  const s: State = { screen: { name: 'inbox' }, cards: [], fanouts: [batch], shopConnected: true }
  const head = view(s).text.split('\n')[0]
  assert.doesNotMatch(head, /^0 customers/)
  assert.match(head, /^1 update not sent yet/)
  const both: State = { screen: { name: 'inbox' }, cards: [card(1)], fanouts: [batch], shopConnected: true }
  assert.match(view(both).text.split('\n')[0], /^1 customer waiting · 1 update not sent/)
})
