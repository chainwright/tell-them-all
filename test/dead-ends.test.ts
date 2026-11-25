// Dead ends the round-2 judges walked into (25 Nov 2026). Each test failed before its fix.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { actOnCard, getCard, listInbox } from '../server/cards.ts'
import { loadCatalogue } from '../server/orders.ts'
import { loadShop } from '../server/answers.ts'
import { buildShop, type DayFixture } from '../server/dayfixture.ts'

const fx = (p: string) => new URL(`../fixtures/${p}`, import.meta.url).pathname
const catalogue = loadCatalogue(fx('catalogue.demo.json'))
const facts = loadShop(fx('shop.demo.json'), catalogue)

const base: DayFixture = {
  customers: [
    { chatId: 1, name: 'Anna', bot: true },
    { chatId: 2, name: 'Jonas' },
    { chatId: 3, name: 'Олена', before: 'Добрий день!' },
    { chatId: 4, name: 'Дмитрий', before: 'Здравствуйте' },
    { chatId: 5, name: 'Priya' },
    { chatId: 6, name: 'Tom' },
  ],
  orders: [
    { chatId: 1, item: 'speckled bowl', paid: true },
    { chatId: 5, item: 'green vase', paid: false },
    { chatId: 6, item: 'blue mug', paid: true, tracking: 'RR123456785UA' },
  ],
  messages: [],
}
const shop = (over: Partial<DayFixture> = {}) => buildShop({ ...base, ...over }, facts)
type Shop = Awaited<ReturnType<typeof shop>>
const say = (s: Shop, chat: number, text: string) => {
  const r = s.feed({ chat, text })
  return { r, c: r.cardId ? getCard(s.db, r.cardId) : undefined }
}
let nextAction = 0
const send = async (s: Shop, cardId: number) => {
  const c = getCard(s.db, cardId)!
  return actOnCard(s.db, s.bot, cardId, { action: 'send', clientActionId: `de-${nextAction++}`, shown: c.draft })
}

// ---- P0-7a: "yes" to our own "Shall I keep one for you?" ----

test('"Sure, great!" right after our "Shall I keep one for you?" makes a reserve card, never silence', async () => {
  const s = await shop()
  const q = say(s, 2, 'Hi! Is the blue mug still available?')
  assert.match(q.c!.draft, /Shall I keep one for you\?$/)
  assert.equal((await send(s, q.c!.id)).ok, true)
  const { r, c } = say(s, 2, 'Sure, great!')
  assert.equal(r.intent, 'reserve')
  assert.ok(c, 'a card, not silence')
  assert.deepEqual([c!.kind, c!.item, c!.paid], ['add_order', 'blue mug', false])
  assert.match(c!.factLine ?? '', /Yes to your "Shall I keep one for you\?"/)
  // One tap: the mug is held (an order, not paid), the stock count goes down, Jonas is told.
  const before = s.bot.sent.length
  const res = await actOnCard(s.db, s.bot, c!.id, { action: 'add_order', clientActionId: 'keep-1', shown: c!.draft })
  assert.equal(res.ok, true, res.message)
  const order = s.db.prepare(`SELECT item, paid FROM orders WHERE chat_id = 2`).get() as { item: string; paid: number }
  assert.deepEqual([order.item, order.paid], ['blue mug', 0])
  assert.equal((s.db.prepare(`SELECT count FROM stock WHERE item = 'blue mug'`).get() as { count: number }).count, 1)
  assert.equal(s.bot.sent.length, before + 1)
  assert.match(s.bot.sent.at(-1)!.text, /blue mug/)
})

test('"так, будь ласка" / "да" / "ok" count as yes too, in the customer language', async () => {
  const s = await shop()
  const q = say(s, 3, 'Зелена ваза ще є?')
  await send(s, q.c!.id)
  const uk = say(s, 3, 'Так, будь ласка!')
  assert.deepEqual([uk.r.intent, uk.c?.kind, uk.c?.item], ['reserve', 'add_order', 'green vase'])
  assert.match(uk.c!.draft, /зелена ваза/)
  const q2 = say(s, 4, 'А синяя кружка есть?')
  await send(s, q2.c!.id)
  const ru = say(s, 4, 'Да')
  assert.deepEqual([ru.r.intent, ru.c?.item], ['reserve', 'blue mug'])
  const q3 = say(s, 5, 'is the blue mug available?')
  await send(s, q3.c!.id)
  assert.equal(say(s, 5, 'ok').r.intent, 'reserve')
})

test('"yes please" to another question of ours ("Shall I tell you when it\'s back?") is a card for her; no question = still no card', async () => {
  const s = await shop()
  const q = say(s, 2, 'Do you have the speckled bowl?')
  assert.match(q.c!.draft, /Shall I tell you when it's back\?$/)
  await send(s, q.c!.id)
  const { r, c } = say(s, 2, 'Yes please')
  assert.equal(r.intent, 'exception:other')
  assert.match(c!.missing ?? '', /^Says yes to your "Shall I tell you when it's back\?"/)
  // "No thanks" after an offer is no reserve; a plain "ok" with no question before it is still nothing to answer.
  const q2 = say(s, 5, 'is the blue mug available?')
  await send(s, q2.c!.id)
  assert.notEqual(say(s, 5, 'No thanks').r.intent, 'reserve', 'a no is never a reserve')
  assert.equal(say(s, 6, 'ok thanks').r.intent, 'ack')
  assert.equal(listInbox(s.db).filter((x) => x.chatId === 6).length, 0)
})
