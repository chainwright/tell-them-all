// "Send what you saw": the server sends only the text the glasses showed, never a stale draft,
// never twice after a timeout, and a single Send has the same cancel window as a fan-out.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openDb } from '../server/db.ts'
import { handleUpdate } from '../server/ingest.ts'
import { CardService, actOnCard, getCard, listInbox } from '../server/cards.ts'
import { FakeBotApi, TelegramApiError } from '../server/telegram/botApi.ts'
import { loadFixture } from '../server/fixtures.ts'
import { loadCatalogue, makeOrderDetector } from '../server/orders.ts'
import { loadFixtureOrders, seedOrders } from '../server/fixtures.ts'
import { FanoutService } from '../server/fanout.ts'
import { parseFact } from '../server/facts.ts'
import { reduce, view, sendable, type State } from '../app/src/screens.ts'
import type { Card, Fanout, FanoutRecipient } from '../shared/types.ts'

const fx = (p: string) => new URL(`../fixtures/${p}`, import.meta.url).pathname
const now = () => Math.floor(Date.now() / 1000)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

function seeded() {
  const db = openDb(':memory:')
  for (const u of loadFixture(fx('day1_echo.json'))) handleUpdate(db, u)
  return db
}
const anna = (db: ReturnType<typeof seeded>) => listInbox(db).find((c) => c.chatId === 7001)!

function biz(chatId: number, name: string, text: string, id: number) {
  return {
    update_id: id,
    business_message: {
      business_connection_id: 'bc-demo-shop', message_id: id, date: now() - 5,
      chat: { id: chatId, type: 'private' as const, first_name: name }, from: { id: chatId, first_name: name }, text,
    },
  }
}

test('Send without the shown text is refused: nothing unseen goes out', async () => {
  const db = seeded()
  const bot = new FakeBotApi()
  const r = await actOnCard(db, bot, anna(db).id, { action: 'send', clientActionId: 'x1' })
  assert.equal(r.ok, false)
  assert.equal(r.stale, true)
  assert.equal(bot.sent.length, 0)
})

test('the customer wrote again after the glasses drew the card: refused as stale, the fresh card comes back', async () => {
  const db = seeded()
  const bot = new FakeBotApi()
  const shown = anna(db).draft
  handleUpdate(db, biz(7001, 'Anna', 'Вибачте, а синя чашка ще є?', 777))
  const fresh = anna(db)
  assert.notEqual(fresh.draft, shown, 'precondition: the draft changed')
  const r = await actOnCard(db, bot, fresh.id, { action: 'send', clientActionId: 'x2', shown })
  assert.equal(r.ok, false)
  assert.equal(r.stale, true)
  assert.equal(bot.sent.length, 0)
  assert.equal(r.card?.draft, fresh.draft)
})

test('a stale draft on an answer card: "2 left" was shown, the list now says sold out', async () => {
  const db = seeded()
  const bot = new FakeBotApi()
  const card = anna(db)
  db.prepare(`UPDATE cards SET draft = ? WHERE id = ?`).run('Hi Anna, sorry - sold out.', card.id)
  const r = await actOnCard(db, bot, card.id, { action: 'send', clientActionId: 'x3', shown: card.draft })
  assert.equal(r.stale, true)
  assert.match(r.message, /Anna/)
  assert.equal(bot.sent.length, 0)
  const ok = await actOnCard(db, bot, card.id, { action: 'send', clientActionId: 'x4', shown: 'Hi Anna, sorry - sold out.' })
  assert.equal(ok.ok, true)
  assert.equal(bot.sent[0].text, 'Hi Anna, sorry - sold out.')
})

test('one-to-one Send waits in a cancel window: cancel sends nothing, otherwise it goes out once', async () => {
  const db = seeded()
  const bot = new FakeBotApi()
  const cards = new CardService({ db, bot, windowMs: 40 })
  const c = anna(db)
  const s = await cards.act(c.id, { action: 'send', clientActionId: 'w1', shown: c.draft })
  assert.equal(s.ok, true)
  assert.equal(s.card?.status, 'scheduled')
  assert.ok((s.card?.msLeft ?? 0) > 0)
  const again = await cards.act(c.id, { action: 'send', clientActionId: 'w1b', shown: c.draft })
  assert.equal(again.ok, false, 'a second tap while it is waiting is not a second send')
  const x = await cards.act(c.id, { action: 'cancel', clientActionId: 'w2' })
  assert.equal(x.ok, true)
  assert.match(x.message, /Nothing was sent/)
  await wait(80)
  assert.equal(bot.sent.length, 0)
  assert.equal(getCard(db, c.id)?.status, 'pending')

  await cards.act(c.id, { action: 'send', clientActionId: 'w3', shown: c.draft })
  await wait(80)
  await cards.settle(c.id)
  assert.equal(bot.sent.length, 1)
  const done = getCard(db, c.id)!
  assert.equal(done.status, 'done')
  assert.match(done.result ?? '', /Sent to Anna/)
  const late = await cards.act(c.id, { action: 'cancel', clientActionId: 'w4' })
  assert.equal(late.ok, false)
  cards.stop()
})

test('a timeout is never retried as a new send: the card says "check the chat", a second tap sends nothing', async () => {
  const db = seeded()
  const bot = new FakeBotApi()
  bot.failNext(new Error('The operation was aborted due to timeout'))
  const c = anna(db)
  const r = await actOnCard(db, bot, c.id, { action: 'send', clientActionId: 't1', shown: c.draft })
  assert.equal(r.ok, false)
  assert.equal(getCard(db, c.id)?.status, 'unknown')
  assert.match(r.message, /check/i)
  const again = await actOnCard(db, bot, c.id, { action: 'send', clientActionId: 't2', shown: c.draft })
  assert.equal(again.ok, false)
  assert.equal(bot.sent.length, 0)
  assert.equal(bot.calls, 1, 'Telegram was called once')
  // She checked her chat: it arrived.
  const d = await actOnCard(db, bot, c.id, { action: 'done', clientActionId: 't3' })
  assert.equal(d.ok, true)
})

test('a definite Telegram refusal (400) may be tried again; the same approved message never goes out twice', async () => {
  const db = seeded()
  const bot = new FakeBotApi()
  bot.failNext(new TelegramApiError(400, 'Bad Request: chat not found'))
  const c = anna(db)
  const r = await actOnCard(db, bot, c.id, { action: 'send', clientActionId: 'f1', shown: c.draft })
  assert.equal(r.ok, false)
  assert.equal(getCard(db, c.id)?.status, 'failed')
  const ok = await actOnCard(db, bot, c.id, { action: 'send', clientActionId: 'f2', shown: c.draft })
  assert.equal(ok.ok, true)
  assert.equal(bot.sent.length, 1)
})

test('server restart: a send that was mid-call becomes "check the chat"; one still in its window goes out', async () => {
  const db = seeded()
  const bot = new FakeBotApi()
  const [a, b] = listInbox(db)
  db.prepare(`UPDATE cards SET status = 'sending', send_text = draft, send_action = 'send', send_at = ? WHERE id = ?`).run(Date.now() - 10, a.id)
  db.prepare(`UPDATE cards SET status = 'scheduled', send_text = draft, send_action = 'send', send_at = ? WHERE id = ?`).run(Date.now() + 20, b.id)
  const cards = new CardService({ db, bot, windowMs: 20 })
  cards.resume()
  assert.equal(getCard(db, a.id)?.status, 'unknown')
  await wait(60)
  await cards.settle(b.id)
  assert.deepEqual(bot.sent.map((m) => m.chat_id), [b.chatId])
  cards.stop()
})

// ---- fan-out: Send carries every message shown ----

const catalogue = loadCatalogue(fx('catalogue.demo.json'))
function batchShop() {
  const db = openDb(':memory:')
  seedOrders(db, loadFixtureOrders(fx('day3_batch.json')))
  for (const u of loadFixture(fx('day3_batch.json'))) handleUpdate(db, u, { detectOrder: makeOrderDetector(catalogue), botUsername: 'demo_shop_bot' })
  const bot = new FakeBotApi()
  const f = new FanoutService({ db, bot, catalogue, cancelWindowMs: 20, sleep: async () => {} })
  const out = f.create(parseFact('batch shipped', { catalogue, customers: f.customers() })!)
  return { db, bot, f, out }
}
const shownOf = (fo: Fanout) => fo.recipients.filter((r) => !r.skip && r.channel !== 'phone').map((r) => ({ chatId: r.chatId, text: r.text }))

test('fan-out Send without the list of shown messages, or with a different list, sends nothing', async () => {
  const { bot, f, out } = batchShop()
  const none = await f.act(out.id, { action: 'send', clientActionId: 's1' })
  assert.equal(none.stale, true)
  const tampered = shownOf(out).map((x, i) => (i === 0 ? { ...x, text: x.text + ' extra' } : x))
  const bad = await f.act(out.id, { action: 'send', clientActionId: 's2', shown: tampered })
  assert.equal(bad.stale, true)
  const fewer = await f.act(out.id, { action: 'send', clientActionId: 's3', shown: shownOf(out).slice(1) })
  assert.equal(fewer.stale, true, 'someone would get a message the glasses did not show')
  await wait(40)
  assert.equal(bot.sent.length, 0)
  const ok = await f.act(out.id, { action: 'send', clientActionId: 's4', shown: shownOf(out) })
  assert.equal(ok.ok, true)
  await wait(40)
  await f.settle(out.id)
  assert.equal(bot.sent.length, 8)
  f.stop()
})

// ---- glasses ----

const card = (over: Partial<Card> = {}): Card => ({
  id: 1, kind: 'answer', chatId: 7001, customer: 'Anna', quote: 'Is the blue mug still available?',
  draft: 'Hi Anna, yes, the blue mug is in stock - 2 left. Shall I keep one for you?', channel: 'chat', channelNote: 'your chat',
  status: 'pending', createdAt: 0, factLine: 'Your list: blue mug - 2 left', ...over,
})
const onCard = (c: Card): State => ({ screen: { name: 'card', cardId: c.id }, cards: [c], shopConnected: true })

test('a tap with no row index never sends: the first row is Later, and Send is a row a tap always names', () => {
  const c = card()
  const r = reduce(onCard(c), { type: 'click' })
  assert.deepEqual(r.effects, [{ type: 'act', cardId: 1, action: 'later' }])
  assert.doesNotMatch(view(r.state).text, /Send to Anna\?/, 'no question screen')
  // A tap that names its row is clear, and sends with no second question.
  assert.deepEqual(reduce(onCard(c), { type: 'click', index: 1 }).effects, [{ type: 'act', cardId: 1, action: 'send', shown: c.draft }])
  assert.deepEqual(reduce(onCard(c), { type: 'click', itemName: 'Send to Anna' }).effects, [{ type: 'act', cardId: 1, action: 'send', shown: c.draft }])
})

test('Send carries the exact draft the glasses showed', () => {
  const c = card()
  const r = reduce(onCard(c), { type: 'click', index: 1 })
  assert.deepEqual(r.effects, [{ type: 'act', cardId: 1, action: 'send', shown: c.draft }])
})

test('a long draft is never cut with "…": it is split into pages, and Send is on the last page', () => {
  const long =
    'Hi Anna, yes, the blue mug is in stock - 2 left. It is glazed by hand, so each one is a little different. ' +
    'Shipping to Germany is 12 EUR and takes 3-5 days. Shall I keep one for you until Friday?'
  const c = card({ draft: long })
  let s = onCard(c)
  const pages: string[] = []
  for (let i = 0; i < 6; i++) {
    const v = view(s)
    pages.push(v.text)
    assert.doesNotMatch(v.text.split('\n').filter((l) => !l.startsWith('Anna:')).join(' '), /…/, `page ${i + 1} cuts the draft`)
    if (v.items?.length) {
      assert.ok(v.items.some((x) => /^Send to Anna/.test(x)), 'Send on the last page')
      break
    }
    assert.ok(!v.items, 'no Send before the last page')
    s = reduce(s, { type: 'scroll', dir: 'down' }).state
  }
  assert.ok(pages.length >= 2, 'more than one page')
  const all = pages.join(' ').replace(/\s+/g, ' ')
  for (const word of long.split(' ')) assert.ok(all.includes(word), `"${word}" is shown`)
})

const rec = (chatId: number, name: string, channel: FanoutRecipient['channel']): FanoutRecipient => ({
  chatId, name, channel, note: channel === 'phone' ? "can't message from here" : 'your Telegram', text: `Hi ${name}, your blue mug shipped today!`,
  why: 'bought', skip: false, status: channel === 'phone' ? 'not_sent' : 'pending',
})
const batch = (): Fanout => ({
  id: 5, kind: 'shipped', heard: 'batch shipped.', headline: 'Shipped today: 6 paid orders', arithmetic: '6 bought = 6', split: '',
  status: 'draft', createdAt: 0,
  recipients: [rec(1, 'Anna', 'chat'), rec(2, 'Олена', 'chat'), rec(3, 'Tom', 'bot'), rec(4, 'Sara', 'bot'), rec(5, 'Jonas', 'bot'), rec(9, 'Lena', 'phone')],
})

test('fan-out card names every recipient (no "+2"), and Send comes only after every message was seen', () => {
  const f = batch()
  let s: State = { screen: { name: 'fanout', id: 5 }, cards: [], shopConnected: true, fanouts: [f] }
  let v = view(s)
  for (const r of f.recipients) assert.ok(v.text.includes(r.name), `${r.name} named on the card`)
  assert.doesNotMatch(v.text, /\+\d/)
  assert.ok(!v.items?.some((x) => /^Send/.test(x)), 'no Send before the preview')
  s = reduce(s, { type: 'click' }).state // "See all 6 messages"
  assert.equal(s.screen.name, 'preview')
  const texts: string[] = []
  for (let i = 0; i < f.recipients.length; i++) {
    texts.push(view(s).text)
    s = reduce(s, { type: 'scroll', dir: 'down' }).state
  }
  for (const r of f.recipients) assert.ok(texts.some((t) => t.includes(r.text)), `${r.name}'s exact message was shown`)
  v = view(s)
  assert.deepEqual(v.items, ['Later', 'Send to 5'])
  const bare = reduce(s, { type: 'click' })
  assert.deepEqual(bare.effects, [{ type: 'fanout_act', id: 5, action: 'later' }], 'a tap that names no row is Later, never Send')
  const go = reduce(s, { type: 'click', index: 1 })
  assert.deepEqual(go.effects[0], { type: 'fanout_act', id: 5, action: 'send', shown: sendable(f).map((r) => ({ chatId: r.chatId, text: r.text })) })
  // Back on the card the update is seen: Send is offered there too.
  const back = reduce(s, { type: 'double' }).state
  assert.equal(back.screen.name, 'fanout')
  assert.deepEqual(view(back).items, ['Later', 'Send to 5'])
})

test('after Send the glasses count down; double tap cancels; a stale answer re-shows the fresh card', () => {
  const c = card()
  const sent = reduce(onCard(c), { type: 'click', index: 1 }).state
  const sched = reduce(sent, { type: 'acted', cardId: 1, res: { ok: true, message: 'Sending to Anna in 5s', card: { ...c, status: 'scheduled', msLeft: 5000 } }, at: 1000 })
  assert.deepEqual(sched.state.screen, { name: 'countdown', cardId: 1, deadline: 6000 })
  assert.deepEqual(sched.effects, [{ type: 'watch_card', id: 1 }])
  assert.match(view(sched.state, 2500).text, /Sending to Anna in 4s[\s\S]*double tap = cancel/)
  assert.deepEqual(reduce(sched.state, { type: 'double' }).effects, [{ type: 'act', cardId: 1, action: 'cancel' }])
  assert.deepEqual(reduce(sched.state, { type: 'click' }).effects, [], 'a tap is not cancel and not send')
  const fin = reduce(sched.state, { type: 'card', card: { ...c, status: 'done', result: 'Sent to Anna from your Telegram' } })
  assert.deepEqual(fin.state.screen, { name: 'result', text: 'Sent to Anna from your Telegram', ok: true })

  const changed = { ...c, draft: 'Hi Anna, sorry - the blue mug is sold out right now.' }
  const st = reduce(sent, { type: 'acted', cardId: 1, res: { ok: false, stale: true, message: "Anna's reply changed - look again", card: changed } })
  assert.equal(st.state.screen.name, 'card')
  assert.match(view(st.state).text, /sold out/)
  assert.match(view(st.state).text, /changed - look again/)
})
