// Tracking numbers: pasted on the phone page or sent to the shop bot by the seller, matched to
// the open orders by name, and carried by the "shipped" message.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handleUpdate } from '../server/ingest.ts'
import { loadCatalogue } from '../server/orders.ts'
import { loadShop } from '../server/answers.ts'
import { buildShop, OWNER_ID, type DayFixture } from '../server/dayfixture.ts'
import { FanoutService } from '../server/fanout.ts'
import { parseFact } from '../server/facts.ts'
import { attachTracking, parseTrackingLines } from '../server/tracking.ts'
import { view, type State } from '../app/src/screens.ts'

const fx = (p: string) => new URL(`../fixtures/${p}`, import.meta.url).pathname
const catalogue = loadCatalogue(fx('catalogue.demo.json'))
const facts = loadShop(fx('shop.demo.json'), catalogue)

const day: DayFixture = {
  customers: [
    { chatId: 1, name: 'Anna', bot: true },
    { chatId: 2, name: 'Олена', before: 'Добрий день!' },
    { chatId: 3, name: 'Tom' },
    { chatId: 4, name: 'Anna' },
  ],
  orders: [
    { chatId: 1, item: 'blue mug', paid: true },
    { chatId: 2, item: 'green vase', paid: true },
    { chatId: 3, item: 'speckled bowl', paid: true },
    { chatId: 4, item: 'espresso cup', paid: true },
  ],
  messages: [],
}
const tracking = (db: Awaited<ReturnType<typeof buildShop>>['db'], chat: number) =>
  (db.prepare(`SELECT tracking FROM orders WHERE chat_id = ?`).get(chat) as { tracking: string | null }).tracking

test('lines with a name and a tracking number are read; anything else is said back', () => {
  const rows = parseTrackingLines('Tom RR123456785UA\nОлена — ТТН 20450012345678\n@anna_k: LV987654321UA\nhello there')
  assert.deepEqual(
    rows.map((r) => [r.who, r.number]),
    [['Tom', 'RR123456785UA'], ['Олена', '20450012345678'], ['@anna_k', 'LV987654321UA'], ['hello there', undefined]],
  )
})

test('attached by name; two customers called Anna = ask, never guess', async () => {
  const s = await buildShop(day, facts)
  const r = attachTracking(s.db, 'Tom RR123456785UA\nOlena 20450012345678\nAnna LV987654321UA\nMarta CP111222333UA')
  assert.equal(tracking(s.db, 3), 'RR123456785UA')
  assert.equal(tracking(s.db, 2), '20450012345678', 'Olena in Latin matches Олена')
  assert.equal(tracking(s.db, 1), null)
  assert.equal(tracking(s.db, 4), null)
  assert.deepEqual(r.lines.map((l) => l.status), ['set', 'set', 'ambiguous', 'unknown'])
  assert.match(r.summary, /2 of 4 added/)
  assert.match(r.summary, /Anna: 2 customers/)
  assert.match(r.summary, /Marta: no open order/)
})

test('"shipped" carries each customer\'s own number, also when it was added after the card was made', async () => {
  const s = await buildShop(day, facts)
  const f = new FanoutService({ db: s.db, bot: s.bot, catalogue, cancelWindowMs: 0, sleep: async () => {} })
  const out = f.create(parseFact('batch shipped', { catalogue, customers: f.customers() })!)
  assert.ok(!out.recipients.some((r) => /RR123456785UA/.test(r.text)))
  attachTracking(s.db, 'Tom RR123456785UA\nОлена 20450012345678', f)
  const fresh = f.get(out.id)!
  const by = Object.fromEntries(fresh.recipients.map((r) => [r.chatId, r.text]))
  assert.match(by[3], /Tracking: RR123456785UA/)
  assert.match(by[2], /20450012345678/)
  assert.doesNotMatch(by[1], /Tracking/)
  // In plain words (round 2: "Tracking for 1 of 5" read as a riddle): who goes without a number, by name.
  assert.equal(out.tracking, 'No tracking numbers yet · add them on your phone')
  assert.equal(fresh.tracking, 'No tracking number yet: Anna, Anna · 2 have one')
  const v = view({ screen: { name: 'fanout', id: out.id }, cards: [], shopConnected: true, fanouts: [fresh] } as State)
  assert.match(v.text, /No tracking number yet: Anna, Anna · 2 have one/)
  attachTracking(s.db, '@anna_k LV987654321UA', f)
  s.db.prepare(`UPDATE orders SET tracking = 'X1' WHERE tracking IS NULL`).run()
  assert.equal(f.get(out.id)!.tracking, 'Tracking number in every message')
})

test('the seller sends the numbers to her shop bot: they are attached and the bot says what it did', async () => {
  const s = await buildShop(day, facts)
  const r = handleUpdate(s.db, {
    update_id: 1,
    message: { message_id: 1, date: Math.floor(Date.now() / 1000), chat: { id: OWNER_ID, type: 'private', first_name: 'Olena' }, from: { id: OWNER_ID, first_name: 'Olena' }, text: 'Tom RR123456785UA' },
  }, s.ingest)
  assert.equal(tracking(s.db, 3), 'RR123456785UA')
  assert.equal(r.reply?.chatId, OWNER_ID)
  assert.match(r.reply?.text ?? '', /Tom: RR123456785UA/)
  // A customer writing the same to the bot changes nothing.
  handleUpdate(s.db, {
    update_id: 2,
    message: { message_id: 2, date: Math.floor(Date.now() / 1000), chat: { id: 1, type: 'private', first_name: 'Anna' }, from: { id: 1, first_name: 'Anna' }, text: 'Tom XX000000000XX' },
  }, s.ingest)
  assert.equal(tracking(s.db, 3), 'RR123456785UA')
})
