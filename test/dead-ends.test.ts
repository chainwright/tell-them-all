// Dead ends the round-2 judges walked into (25 Nov 2026). Each test failed before its fix.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { actOnCard, getCard, listInbox } from '../server/cards.ts'
import type { AddressInfo } from 'node:net'
import { openDb } from '../server/db.ts'
import { handleUpdate } from '../server/ingest.ts'
import { loadCatalogue, makeOrderDetector } from '../server/orders.ts'
import { loadFixture, loadFixtureOrders, seedOrders } from '../server/fixtures.ts'
import { FakeBotApi } from '../server/telegram/botApi.ts'
import { FanoutService, shownOf } from '../server/fanout.ts'
import { parseFact, parseUpdate } from '../server/facts.ts'
import { createAppServer } from '../server/http.ts'
import { FakeTranscriber } from '../server/voice/transcriber.ts'
import type { VoiceEndResponse } from '../shared/types.ts'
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

// ---- P0-7b: an item (or "except <item>") in a shipped / delay update narrows who is told ----

const batchIngest = { detectOrder: makeOrderDetector(catalogue), botUsername: 'demo_shop_bot' }
function batchShop() {
  const db = openDb(':memory:')
  seedOrders(db, loadFixtureOrders(fx('day3_batch.json')))
  for (const u of loadFixture(fx('day3_batch.json'))) handleUpdate(db, u, batchIngest)
  const bot = new FakeBotApi()
  const f = new FanoutService({ db, bot, catalogue, cancelWindowMs: 0, sleep: async () => {} })
  return { db, bot, f }
}
const itemsOf = (db: ReturnType<typeof openDb>, chatIds: number[]) =>
  [...new Set((db.prepare(`SELECT chat_id, item FROM orders`).all() as Array<{ chat_id: number; item: string }>).filter((o) => chatIds.includes(o.chat_id)).map((o) => o.item))]
const openItems = (db: ReturnType<typeof openDb>) => (db.prepare(`SELECT item FROM orders WHERE status = 'open' ORDER BY item`).all() as Array<{ item: string }>).map((o) => o.item)

test('"The blue mugs shipped" tells only the blue mug buyers, and only their orders are marked shipped', async () => {
  const { db, bot, f } = batchShop()
  const fact = parseFact('The blue mugs shipped.', { catalogue, customers: f.customers() })
  assert.ok(fact)
  const out = f.create(fact)
  assert.deepEqual(itemsOf(db, out.recipients.map((r) => r.chatId)), ['blue mug'])
  assert.equal(out.recipients.length, 2)
  assert.equal(out.headline, 'Shipped today: 2 paid blue mug orders')
  assert.match(out.arithmetic, /other items not included: 7/)
  await f.act(out.id, { action: 'send', clientActionId: 'bm', shown: shownOf(out) })
  await new Promise((r) => setTimeout(r, 10))
  await f.settle(out.id)
  assert.equal(bot.sent.length, 2)
  assert.ok(!openItems(db).includes('blue mug'))
  assert.equal(openItems(db).length, 7, 'the other seven orders are still open')
  f.stop()
})

test('"everything shipped except the blue mug" leaves the blue mug buyers out and their orders open', async () => {
  const { db, bot, f } = batchShop()
  const out = f.create(parseFact('Everything shipped except the blue mug', { catalogue, customers: f.customers() })!)
  assert.ok(!itemsOf(db, out.recipients.map((r) => r.chatId)).includes('blue mug'))
  assert.equal(out.recipients.length, 7)
  assert.match(out.arithmetic, /left out: blue mug \(2\)/)
  await f.act(out.id, { action: 'send', clientActionId: 'xbm', shown: shownOf(out) })
  await new Promise((r) => setTimeout(r, 10))
  await f.settle(out.id)
  assert.deepEqual(openItems(db), ['blue mug', 'blue mug'])
  assert.ok(bot.sent.every((m) => !/blue mug/.test(m.text)))
  f.stop()
})

test('"blue mugs ship Monday" is a delay for the blue mug orders only', () => {
  const { db, f } = batchShop()
  const out = f.create(parseFact('Blue mugs ship Monday', { catalogue, customers: f.customers() })!)
  assert.deepEqual(itemsOf(db, out.recipients.map((r) => r.chatId)), ['blue mug'])
  assert.equal(out.headline, 'Ships Monday: 2 blue mug orders')
  f.stop()
})

test('who it cannot match, it refuses: no update is made, and the card says which words', () => {
  const { f } = batchShop()
  const ctx = { catalogue, customers: f.customers() }
  for (const [said, words] of [
    ['The red plates shipped', 'red plates'],
    ['Everything shipped except the teapot', 'teapot'],
    ['Batch shipped to everyone in Germany', 'germany'],
    ['Bob shipped', 'bob'],
    ['Orders ship Monday except the teapots', 'teapots'],
  ]) {
    assert.equal(parseFact(said, ctx), null, said)
    const r = parseUpdate(said, ctx)
    assert.ok(r && 'refuse' in r, said)
    assert.match(r.refuse, new RegExp(`can't tell who "${words}" means`), r.refuse)
    assert.match(r.refuse, /Nobody was picked/)
  }
  // The phrases the app teaches still work, with the words people put around them.
  for (const ok of ['Batch shipped.', 'The batch has shipped today, thank you.', 'All orders went out this morning', 'Everything shipped except Lena', 'Anna and Jonas shipped', 'The kiln broke, orders ship Monday.', 'Orders are delayed because my kid is sick']) {
    assert.ok(parseFact(ok, ctx), ok)
  }
  f.stop()
})

test('HTTP: a refused update comes back as words for the glasses, with no fan-out', async () => {
  const { db } = batchShop()
  const server = createAppServer({ db, bot: new FakeBotApi(), allowedOrigins: ['*'], catalogue, transcriber: new FakeTranscriber('The red plates shipped.') })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    const { sessionId } = (await (await fetch(`${baseUrl}/api/voice`, { method: 'POST', body: JSON.stringify({ clientId: 'n' }) })).json()) as { sessionId: string }
    await fetch(`${baseUrl}/api/voice/${sessionId}/pcm?seq=0`, { method: 'POST', body: new Uint8Array(32000) })
    const end = (await (await fetch(`${baseUrl}/api/voice/${sessionId}/end`, { method: 'POST' })).json()) as VoiceEndResponse
    assert.equal(end.ok, false)
    assert.equal(end.fanout, undefined)
    assert.match(end.message, /can't tell who "red plates" means/)
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM fanouts`).get() as { n: number }).n, 0)
  } finally {
    server.close()
  }
})
