import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openDb } from '../server/db.ts'
import { actOnCard, getCard, listInbox } from '../server/cards.ts'
import { handleUpdate, retriageOpenCards } from '../server/ingest.ts'
import { loadCatalogue } from '../server/orders.ts'
import { inventedNumbers, loadShop, makeAnswerer } from '../server/answers.ts'
import { buildShop, customerMessage, OWNER_ID, BC_ID, type DayFixture } from '../server/dayfixture.ts'
import { FanoutService, shownOf } from '../server/fanout.ts'
import { parseFact } from '../server/facts.ts'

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

async function shop(over: Partial<DayFixture> = {}) {
  return buildShop({ ...base, ...over }, facts)
}

function card(s: Awaited<ReturnType<typeof shop>>, chat: number, text: string) {
  const r = s.feed({ chat, text })
  return { r, c: r.cardId ? getCard(s.db, r.cardId) : undefined }
}

test('"is it available?" is answered from the stock list, in the customer language', async () => {
  const s = await shop()
  let { r, c } = card(s, 2, 'Hi! Is the blue mug still available?')
  assert.equal(r.intent, 'answer:stock')
  assert.equal(c?.factLine, 'Your list: blue mug - 2 left')
  assert.equal(c?.draft, 'Hi Jonas, yes, the blue mug is in stock - 2 left. Shall I keep one for you?')
  ;({ c } = card(s, 3, 'Зелена ваза ще є?'))
  assert.equal(c?.draft, 'Добрий день, Олено! Так, зелена ваза є, залишилось 1. Відкласти для вас?')
  ;({ c } = card(s, 4, 'А пятнистая миска есть?'))
  assert.equal(c?.factLine, 'Your list: speckled bowl - sold out')
  assert.match(c!.draft, /^Здравствуйте, Дмитрий! К сожалению, сейчас нет в наличии: пятнистая миска\./)
})

test('no stock count, no price, no item: the card says what is missing and drafts nothing', async () => {
  const s = await shop()
  let { r, c } = card(s, 2, 'Do you have espresso cups?')
  assert.equal(r.intent, 'exception:stock')
  assert.equal(c?.missing, 'No stock count for espresso cup in your list')
  assert.equal(c?.draft, '')
  ;({ r, c } = card(s, 5, 'how much is the espresso cup?'))
  assert.deepEqual([r.intent, c?.missing], ['exception:price', 'No price for espresso cup in your list'])
  ;({ r, c } = card(s, 6, 'is it still available?'))
  assert.deepEqual([r.intent, c?.missing], ['exception:stock', 'Which item? Not clear from the chat'])
})

test('price, and price + stock in one question', async () => {
  const s = await shop()
  let { c } = card(s, 2, 'How much is the green vase?')
  assert.deepEqual([c?.draft, c?.factLine], ['Hi Jonas, the green vase is 45 EUR.', 'Your list: green vase - 45 EUR'])
  ;({ c } = card(s, 3, 'Скільки коштує синя чашка і чи є вона?'))
  assert.equal(c?.draft, 'Добрий день, Олено! Так, синя чашка є, залишилось 2. Ціна: 28 EUR. Відкласти для вас?')
})

test('"do you ship to X?": rates from her list, an honest no, or "not in your list" with the place named', async () => {
  const s = await shop()
  let { r, c } = card(s, 2, 'Do you ship to Germany? How much?')
  assert.equal(r.intent, 'answer:shipping')
  assert.deepEqual([c?.draft, c?.factLine], ['Hi Jonas, yes, we ship to Germany: 12 EUR, 3-5 days.', 'Your rates: Germany - 12 EUR, 3-5 days'])
  ;({ c } = card(s, 4, 'Доставляете в Польшу?'))
  assert.equal(c?.draft, 'Здравствуйте, Дмитрий! Да, отправляем в Польшу: 9 EUR, 2–4 дня.')
  ;({ c } = card(s, 3, 'Чи відправляєте до Німеччини?'))
  assert.equal(c?.draft, 'Добрий день, Олено! Так, відправляємо в Німеччину: 12 EUR, 3–5 днів.')
  ;({ c } = card(s, 5, 'can you ship to the USA?'))
  assert.equal(c?.draft, "Hi Priya, sorry - we don't ship to the US at the moment.")
  ;({ r, c } = card(s, 6, 'How much is shipping to Norway for the green vase?'))
  assert.deepEqual([r.intent, c?.missing, c?.draft], ['exception:shipping', 'Norway is not in your shipping list', ''])
})

test('"when will mine ship?": shipped from the list, no date = ask her, no order = say so', async () => {
  const s = await shop({ orders: [...base.orders, { chatId: 2, item: 'blue mug', paid: true }] })
  s.db.prepare(`UPDATE orders SET status = 'shipped' WHERE chat_id = 6`).run()
  let { r, c } = card(s, 6, 'Has my mug shipped?')
  assert.equal(r.intent, 'answer:status')
  assert.equal(c?.draft, 'Hi Tom, yes - your blue mug shipped. Tracking: RR123456785UA.')
  ;({ r, c } = card(s, 2, 'When will my order ship?'))
  assert.deepEqual([r.intent, c?.missing], ['exception:status', 'No ship date for blue mug yet'])
  ;({ r, c } = card(s, 5, 'any news on my order?'))
  assert.deepEqual([r.intent, c?.missing], ['exception:status', 'green vase: not paid yet, no ship date'])
  ;({ r, c } = card(s, 4, 'Когда отправите?'))
  assert.deepEqual([r.intent, c?.missing], ['exception:status', 'No order from Дмитрий on your list'])
})

test('asks again after an update: the card carries the exact text she was told, Resend sends it again', async () => {
  const s = await shop({ updates: ['the kiln broke, orders ship Monday'] })
  const told = s.bot.sent.find((m) => m.chat_id === 1)!
  assert.equal(told.text, 'Hi Anna, sorry - the kiln broke, so your speckled bowl ships on Monday.')
  const { r, c } = card(s, 1, 'Hi, any news on my order?')
  assert.equal(r.intent, 'ask_again:status')
  assert.equal(c?.toldText, told.text)
  assert.equal(c?.draft, told.text)
  assert.ok(c!.toldAt! < c!.askedAt!, 'told before she asked')
  const before = s.bot.sent.length
  const res = await actOnCard(s.db, s.bot, c!.id, { action: 'send', clientActionId: 'resend-1', shown: c!.draft })
  assert.equal(res.ok, true)
  assert.equal(s.bot.sent.length, before + 1)
  assert.equal(s.bot.sent.at(-1)!.text, told.text)
  // Someone with an open order who was not told: answered from the same update, not invented.
  const { c: c2 } = card(s, 2, 'when will mine ship?')
  assert.equal(c2?.missing, 'No order from Jonas on your list')
})

test('a later update re-answers open questions: "sold out" turns "2 left" into sold out', async () => {
  const s = await shop()
  const { c } = card(s, 2, 'Is the blue mug available?')
  assert.match(c!.draft, /2 left/)
  const f = new FanoutService({ db: s.db, bot: s.bot, catalogue, cancelWindowMs: 0, sleep: async () => {}, onSent: () => retriageOpenCards(s.db, s.ingest.answer!) })
  const out = f.create(parseFact('blue mugs sold out', { catalogue, customers: f.customers() })!)
  await f.act(out.id, { action: 'send', clientActionId: 'so-1', shown: shownOf(out) })
  await new Promise((r) => setTimeout(r, 10))
  await f.settle(out.id)
  f.stop()
  const after = getCard(s.db, c!.id)!
  assert.equal(after.factLine, 'Your list: blue mug - sold out')
  assert.match(after.draft, /sold out right now/)
})

test('"thanks!" makes no card; anything else off-list is an exception card to answer by voice', async () => {
  const s = await shop()
  for (const t of ['Thank you!', 'ok thanks', 'Дякую!', 'Спасибо большое', '👍']) assert.equal(s.feed({ chat: 2, text: t }).intent, 'ack', t)
  assert.equal(listInbox(s.db).length, 0)
  const { r, c } = card(s, 2, 'Can you make a mug with my dog on it?')
  assert.deepEqual([r.intent, c?.kind, c?.missing, c?.draft], ['exception:other', 'exception', 'Not in your list', ''])
  const refused = await actOnCard(s.db, s.bot, c!.id, { action: 'send', clientActionId: 'x1', shown: c!.draft })
  assert.equal(refused.ok, false, 'nothing to send until she answers')
  const said = await actOnCard(s.db, s.bot, c!.id, { action: 'send', clientActionId: 'x2', text: 'Yes, custom mugs take two weeks.' })
  assert.equal(said.ok, true)
  assert.equal(s.bot.sent.at(-1)!.text, 'Yes, custom mugs take two weeks.')
})

test('one open card per chat and topic: a second question is not lost; her own reply from the phone closes them', async () => {
  const s = await shop()
  card(s, 2, 'Is the blue mug available?')
  card(s, 2, 'And do you ship to Austria?')
  card(s, 2, 'Do you ship to Poland then?')
  const open = listInbox(s.db).filter((c) => c.chatId === 2)
  assert.deepEqual(open.map((c) => c.topic).sort(), ['shipping', 'stock'])
  assert.equal(open.find((c) => c.topic === 'shipping')?.quote, 'Do you ship to Poland then?', 'same topic: the newer question replaces it')
  handleUpdate(s.db, { update_id: 1, business_message: { ...customerMessage(2, 'Jonas', 'Yes!', Math.floor(Date.now() / 1000)).business_message!, from: { id: OWNER_ID, first_name: 'Olena' }, business_connection_id: BC_ID } })
  assert.equal(listInbox(s.db).filter((c) => c.chatId === 2).length, 0)
})

test('no number in a draft that is not in her facts', async () => {
  const s = await shop()
  const qs = ['blue mug left?', 'Do you ship to Germany?', 'Скільки коштує зелена ваза?', 'Доставка в Украину сколько?', 'How much is the speckled bowl?']
  for (const q of qs) {
    const { c } = card(s, 5, q)
    assert.ok(c?.draft, q)
    assert.deepEqual(inventedNumbers(c!.draft, [c!.factLine ?? '', c!.toldText ?? '']), [], `${q} -> ${c!.draft}`)
  }
})

test('an existing database file gets the new card columns in place', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tta-'))
  const file = join(dir, 'old.sqlite')
  try {
    const old = new DatabaseSync(file)
    old.exec(`CREATE TABLE cards (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, chat_id INTEGER NOT NULL, message_id INTEGER NOT NULL,
      quote TEXT NOT NULL, draft TEXT NOT NULL, item TEXT, paid INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`)
    old.close()
    const db = openDb(file)
    const cols = (db.prepare(`PRAGMA table_info(cards)`).all() as Array<{ name: string }>).map((c) => c.name)
    for (const c of ['topic', 'fact_line', 'missing', 'told_text', 'told_at']) assert.ok(cols.includes(c), c)
    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('with an empty shop list nothing is guessed', () => {
  const db = openDb(':memory:')
  const answer = makeAnswerer({ catalogue: [], shipping: [], noShipping: [] })
  const t = answer(db, 9, 'Ann', 'is the blue mug available?', [], 0)
  assert.deepEqual([t.kind, t.missing], ['exception', 'Which item? Not clear from the chat'])
})
