import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { openDb } from '../server/db.ts'
import { handleUpdate } from '../server/ingest.ts'
import { actOnCard, listInbox } from '../server/cards.ts'
import { listOrders, loadCatalogue, makeOrderDetector } from '../server/orders.ts'
import { FakeBotApi } from '../server/telegram/botApi.ts'
import { loadFixture } from '../server/fixtures.ts'
import { reduce, view, type State } from '../app/src/screens.ts'

const path = (p: string) => new URL(`../fixtures/${p}`, import.meta.url).pathname
const detect = makeOrderDetector(loadCatalogue(path('catalogue.demo.json')))
const expected = JSON.parse(readFileSync(path('day2_expected.json'), 'utf8')) as {
  orders: Array<{ chatId: number; customer: string; item: string; paid: boolean }>
  replyCards: string[]
}
const ingest = { detectOrder: detect, botUsername: 'demo_shop_bot' }

function week() {
  const db = openDb(':memory:')
  for (const u of loadFixture(path('day2_orders.json'))) handleUpdate(db, u, ingest)
  return db
}

test('detector: orders, payments, and the things that are not orders', () => {
  const cases: Array<[string, string[], ReturnType<typeof detect>]> = [
    ["Great, I'll take the blue mug", [], { item: 'blue mug', paid: false }],
    ['paid ✅', ['Is the blue mug still available?'], { item: 'blue mug', paid: true }],
    ['Здравствуйте, беру зелёную вазу', [], { item: 'green vase', paid: false }],
    ['Візьму синю чашку, оплачу завтра', [], { item: 'blue mug', paid: false }],
    ["I'd like to order the speckled bowl", [], { item: 'speckled bowl', paid: false }],
    ['Is the blue mug still available?', [], null],
    ["I haven't paid yet, will do tonight. Do you have the blue mug?", [], null],
    ['I will pay for the green vase tomorrow', [], null],
    ["lol I'll take a nap first", [], null],
    ['paid', [], null], // paid, but no product named anywhere: no guess
    ['Добрий день! Синя чашка ще є? Хочу дві.', [], null],
  ]
  for (const [text, recent, want] of cases) assert.deepEqual(detect(text, recent), want, text)
})

test('fixture week: the right add-order cards and reply cards', () => {
  const cards = listInbox(week())
  const orders = cards.filter((c) => c.kind === 'add_order')
  assert.deepEqual(
    orders.map((c) => `${c.customer}:${c.item}`).sort(),
    expected.orders.map((o) => `${o.customer}:${o.item}`).sort(),
  )
  assert.deepEqual(cards.filter((c) => c.kind === 'reply').map((c) => c.customer).sort(), [...expected.replyCards].sort())
})

test('fixture week: accepting every card (paid where the seller checked it) gives exactly the expected order list', async () => {
  const db = week()
  const bot = new FakeBotApi()
  for (const c of listInbox(db).filter((c) => c.kind === 'add_order')) {
    // The seller checked her bank and found each claimed payment: she picks "paid".
    const r = await actOnCard(db, bot, c.id, { action: 'add_order', clientActionId: `a${c.id}`, shown: c.draft, paid: c.paid })
    assert.equal(r.ok, true, r.message)
  }
  const { orders } = listOrders(db)
  assert.deepEqual(
    orders.map((o) => ({ chatId: o.chatId, customer: o.customer, item: o.item, paid: o.paid })),
    expected.orders,
  )
  assert.equal(listInbox(db).filter((c) => c.kind === 'add_order').length, 0)
})

test('order confirmation: deep link, privacy line, STOP; nobody dropped silently', async () => {
  const db = week()
  const bot = new FakeBotApi()
  const results: Record<string, string> = {}
  for (const c of listInbox(db).filter((c) => c.kind === 'add_order')) {
    results[c.customer] = (await actOnCard(db, bot, c.id, { action: 'add_order', clientActionId: `a${c.id}`, shown: c.draft })).message
  }
  assert.deepEqual(bot.sent.map((m) => m.chat_id).sort(), [7101, 7103, 7105, 7106])
  const anna = bot.sent.find((m) => m.chat_id === 7101)!
  assert.equal(anna.business_connection_id, 'bc-demo-shop')
  assert.match(anna.text, /Your order is noted: blue mug/)
  assert.match(anna.text, /t\.me\/demo_shop_bot\?start=[A-Za-z0-9_-]{16}(?![A-Za-z0-9_-])/)
  assert.doesNotMatch(anna.text, /7101/, 'the link does not carry the chat id')
  assert.match(anna.text, /Our chat is saved on the shop's server to handle your order/)
  assert.match(anna.text, /reply STOP/)
  assert.match(results.Lena, /Not sent: Lena - can't message from here \(no message from them in 24 h\)/)
  assert.match(results.Sara, /Sara said STOP, not messaged/)
})

test('recipient split for the open orders: bot · chat · phone, with the 24 h rule', async () => {
  const db = week()
  const bot = new FakeBotApi()
  for (const c of listInbox(db).filter((c) => c.kind === 'add_order')) await actOnCard(db, bot, c.id, { action: 'add_order', clientActionId: `a${c.id}`, shown: c.draft })
  assert.equal(listOrders(db).split, '4 from your Telegram, 2 you tell from your phone')
  const lena = listOrders(db).orders.find((o) => o.customer === 'Lena')!
  assert.equal(lena.channel, 'phone')
  // Lena opens the shop bot through the link in her confirmation: now the bot can reach her.
  handleUpdate(db, { update_id: 900, message: { message_id: 1, date: Math.floor(Date.now() / 1000), chat: { id: 7104, type: 'private', first_name: 'Lena' }, text: '/start c7104' } })
  assert.equal(listOrders(db).split, '4 from your Telegram, 1 from your shop bot, 1 you tell from your phone')
  assert.equal(listOrders(db).orders.find((o) => o.customer === 'Sara')!.channelNote, 'said STOP')
})

test('a second "paid" for an order already on the list asks the seller; only she marks it paid', async () => {
  const db = week()
  const bot = new FakeBotApi()
  const maria = listInbox(db).find((c) => c.customer === 'Марія')!
  await actOnCard(db, bot, maria.id, { action: 'add_order', clientActionId: 'm1', shown: maria.draft })
  handleUpdate(
    db,
    {
      update_id: 901,
      business_message: {
        business_connection_id: 'bc-demo-shop', message_id: 990, date: Math.floor(Date.now() / 1000),
        chat: { id: 7106, type: 'private', first_name: 'Марія' }, from: { id: 7106, first_name: 'Марія' },
        text: 'Оплатила синю чашку',
      },
    },
    ingest,
  )
  assert.equal(listOrders(db).orders.find((o) => o.chatId === 7106)!.paid, false, 'the customer saying so is not a payment')
  const claim = listInbox(db).filter((c) => c.chatId === 7106)
  assert.deepEqual(claim.map((c) => c.kind), ['paid'])
  await actOnCard(db, bot, claim[0].id, { action: 'mark_paid', clientActionId: 'm2' })
  assert.equal(listOrders(db).orders.find((o) => o.chatId === 7106)!.paid, true)
  assert.equal(listInbox(db).filter((c) => c.chatId === 7106).length, 0)
})

test('glasses: an add-order card says what goes on the list and offers our own actions', () => {
  const cards = listInbox(week())
  const anna = cards.find((c) => c.customer === 'Anna')!
  let s: State = { screen: { name: 'card', cardId: anna.id }, cards, shopConnected: true }
  assert.match(view(s).text, /Add to orders: blue mug\nAnna says: paid - check your bank/)
  // A long confirmation is split into pages; the actions are on the last one.
  for (let i = 0; i < 4 && !view(s).items; i++) s = reduce(s, { type: 'scroll', dir: 'down' }).state
  const v = view(s)
  assert.deepEqual(v.items, ['Later', 'Add order, paid · tell Anna', 'Add, not paid yet · tell Anna'])
  assert.doesNotMatch(v.text, /✅/)
  const lena = cards.find((c) => c.customer === 'Lena')!
  assert.deepEqual(view({ ...s, screen: { name: 'card', cardId: lena.id } }).items, ['Add order, paid, no message', 'Add order, no message', 'Later'])
})
