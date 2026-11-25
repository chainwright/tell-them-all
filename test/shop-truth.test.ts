// The shop's facts stay true: stock follows confirmed orders, a first name never widens who is
// told, "paid" is the customer's claim until the seller says so, and nobody is counted as told
// who was not.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CardService, getCard, listInbox } from '../server/cards.ts'
import { retriageOpenCards } from '../server/ingest.ts'
import { loadCatalogue } from '../server/orders.ts'
import { loadShop, makeAnswerer } from '../server/answers.ts'
import { buildShop, type DayFixture } from '../server/dayfixture.ts'
import { FanoutService, shownOf } from '../server/fanout.ts'
import { parseFact } from '../server/facts.ts'
import { cardChoices, reduce, view, type State } from '../app/src/screens.ts'

const fx = (p: string) => new URL(`../fixtures/${p}`, import.meta.url).pathname
const catalogue = loadCatalogue(fx('catalogue.demo.json'))
const facts = loadShop(fx('shop.demo.json'), catalogue)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

const base: DayFixture = {
  customers: [
    { chatId: 1, name: 'Anna', bot: true },
    { chatId: 2, name: 'Jonas' },
    { chatId: 3, name: 'Anna' },
    { chatId: 4, name: 'Tom' },
    { chatId: 5, name: 'Lena', beforeAgo: 30 * 3600 },
  ],
  orders: [
    { chatId: 1, item: 'speckled bowl', paid: true },
    { chatId: 3, item: 'green vase', paid: true },
    { chatId: 4, item: 'blue mug', paid: true },
    { chatId: 5, item: 'espresso cup', paid: true },
  ],
  messages: [],
}

async function shop(over: Partial<DayFixture> = {}) {
  const s = await buildShop({ ...base, ...over }, facts)
  const answer = makeAnswerer(facts)
  const cards = new CardService({ db: s.db, bot: s.bot, windowMs: 0, onChanged: () => void retriageOpenCards(s.db, answer) })
  const fan = new FanoutService({ db: s.db, bot: s.bot, catalogue, cancelWindowMs: 0, sleep: async () => {} })
  return { ...s, cards, fan }
}

test('a confirmed order takes one off the stock count, and open answers follow it', async () => {
  const s = await shop()
  const q = s.feed({ chat: 2, text: 'Is the blue mug still available?' })
  assert.match(getCard(s.db, q.cardId!)!.draft, /2 left/)
  const o = s.feed({ chat: 3, text: "I'll take the blue mug" })
  const order = getCard(s.db, o.cardId!)!
  const r = await s.cards.act(order.id, { action: 'add_order', clientActionId: 'o1', shown: order.draft })
  assert.equal(r.ok, true)
  const stock = s.db.prepare(`SELECT available, count FROM stock WHERE item = 'blue mug'`).get() as { available: number; count: number }
  assert.deepEqual({ ...stock }, { available: 1, count: 1 })
  assert.match(getCard(s.db, q.cardId!)!.draft, /1 left/, 'Jonas is not told "2 left" any more')

  const o2 = s.feed({ chat: 1, text: "I'll take the blue mug too" })
  const c2 = getCard(s.db, o2.cardId!)!
  await s.cards.act(c2.id, { action: 'add_order', clientActionId: 'o2', shown: c2.draft })
  assert.match(getCard(s.db, q.cardId!)!.draft, /sold out/, 'the last one went: the answer says sold out')
})

test('two customers called Anna: "Anna shipped" tells neither until the seller picks one', async () => {
  const s = await shop()
  const fact = parseFact('Anna shipped', { catalogue, customers: s.fan.customers() })!
  assert.ok(fact, 'still a fact')
  const out = s.fan.create(fact)
  const annas = out.recipients.filter((r) => r.name === 'Anna')
  assert.equal(annas.length, 2, 'both are on the card, so the seller sees the question')
  assert.ok(annas.every((r) => r.skip), 'neither is sent unless she puts one back')
  assert.ok(annas.every((r) => /2 customers called Anna/.test(r.note)), annas.map((r) => r.note).join(' | '))
  assert.ok(!out.recipients.some((r) => r.name === 'Tom' || r.name === 'Lena'), 'a name never widens the update to everyone')
  await s.fan.act(out.id, { action: 'send', clientActionId: 'a1', shown: shownOf(out) })
  await wait(20)
  await s.fan.settle(out.id)
  assert.equal(s.bot.sent.filter((m) => /shipped/.test(m.text)).length, 0)
})

test('"everything shipped except Anna" with two Annas leaves both out and asks', async () => {
  const s = await shop()
  const out = s.fan.create(parseFact('everything shipped except Anna', { catalogue, customers: s.fan.customers() })!)
  const by = Object.fromEntries(out.recipients.map((r) => [`${r.name}${r.chatId}`, r.skip]))
  assert.deepEqual(by, { Tom4: false, Lena5: false, Anna1: true, Anna3: true })
})

test('"paid" is what the customer says: the order is unpaid until the seller confirms it', async () => {
  const s = await shop({ orders: [] })
  const r = s.feed({ chat: 2, text: "I'll take the green vase, paid" })
  const c = getCard(s.db, r.cardId!)!
  assert.equal(c.paid, true, 'the card knows she said paid')
  const v = view({ screen: { name: 'card', cardId: c.id }, cards: [c], shopConnected: true })
  assert.match(v.text, /Jonas says: paid - check your bank/)
  assert.deepEqual(cardChoices(c).map((x) => x.label), ['Later', 'Add order, paid · tell Jonas', 'Add, not paid yet · tell Jonas'])
  await s.cards.act(c.id, { action: 'add_order', clientActionId: 'p1', shown: c.draft, paid: false })
  const row = s.db.prepare(`SELECT paid FROM orders WHERE chat_id = 2`).get() as { paid: number }
  assert.equal(row.paid, 0, 'not paid until she checked')

  // Later the customer writes "paid" again: a card asks her; nothing is marked by itself.
  const again = s.feed({ chat: 2, text: 'I paid for the green vase' })
  assert.equal((s.db.prepare(`SELECT paid FROM orders WHERE chat_id = 2`).get() as { paid: number }).paid, 0)
  const pc = getCard(s.db, again.cardId!)!
  assert.equal(pc.kind, 'paid')
  assert.deepEqual(cardChoices(pc).map((x) => x.label), ['Mark paid', 'Not paid yet', 'Later'])
  await s.cards.act(pc.id, { action: 'mark_paid', clientActionId: 'p2' })
  assert.equal((s.db.prepare(`SELECT paid FROM orders WHERE chat_id = 2`).get() as { paid: number }).paid, 1)
})

test('glasses: the paid choice goes with the add-order action', () => {
  const c = { id: 9, kind: 'add_order' as const, chatId: 2, customer: 'Jonas', quote: 'paid', draft: 'Thanks Jonas!', channel: 'chat' as const, channelNote: 'your chat', status: 'pending' as const, createdAt: 0, item: 'green vase', paid: true }
  const s: State = { screen: { name: 'card', cardId: 9 }, cards: [c], shopConnected: true }
  // Row 1 is Later; "paid" (what she says after checking) is row 2, "not paid yet" row 3.
  assert.deepEqual(reduce(s, { type: 'click', index: 2 }).effects, [{ type: 'act', cardId: 9, action: 'add_order', shown: 'Thanks Jonas!', paid: false }])
  assert.deepEqual(reduce(s, { type: 'click', index: 1 }).effects, [{ type: 'act', cardId: 9, action: 'add_order', shown: 'Thanks Jonas!', paid: true }])
  assert.deepEqual(reduce(s, { type: 'click' }).effects, [{ type: 'act', cardId: 9, action: 'later' }], 'a tap that names no row adds nothing')
})

test('shipped but not reached: never silently counted as told, a "tell from your phone" card is waiting', async () => {
  const s = await shop()
  const out = s.fan.create(parseFact('batch shipped', { catalogue, customers: s.fan.customers() })!)
  const lena = out.recipients.find((r) => r.name === 'Lena')!
  assert.equal(lena.channel, 'phone')
  await s.fan.act(out.id, { action: 'send', clientActionId: 'b1', shown: shownOf(out) })
  await wait(20)
  await s.fan.settle(out.id)
  const remind = listInbox(s.db).filter((c) => c.kind === 'remind' && c.chatId === 5)
  assert.equal(remind.length, 1, 'Lena is in the list to tell, without a tap on Remind me')
  assert.equal(remind[0].draft, lena.text)
})
