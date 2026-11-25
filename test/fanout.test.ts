import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { openDb } from '../server/db.ts'
import { handleUpdate } from '../server/ingest.ts'
import { loadCatalogue, makeOrderDetector } from '../server/orders.ts'
import { loadFixture, loadFixtureOrders, seedOrders } from '../server/fixtures.ts'
import { FakeBotApi, TelegramApiError } from '../server/telegram/botApi.ts'
import { FanoutService, resultLine, shownOf } from '../server/fanout.ts'
import { parseFact } from '../server/facts.ts'
import { createAppServer } from '../server/http.ts'
import { FakeTranscriber, chunkPcm, wavToPcm } from '../server/voice/transcriber.ts'
import { listInbox, CardService } from '../server/cards.ts'
import type { Fanout, FanoutActionResponse, VoiceEndResponse } from '../shared/types.ts'

const fx = (p: string) => new URL(`../fixtures/${p}`, import.meta.url).pathname
const catalogue = loadCatalogue(fx('catalogue.demo.json'))
const ingest = { detectOrder: makeOrderDetector(catalogue), botUsername: 'demo_shop_bot' }
const expected = (JSON.parse(readFileSync(fx('day3_batch.json'), 'utf8')) as { expected: { split: string; sent: number[] } }).expected

function shop() {
  const db = openDb(':memory:')
  seedOrders(db, loadFixtureOrders(fx('day3_batch.json')))
  for (const u of loadFixture(fx('day3_batch.json'))) handleUpdate(db, u, ingest)
  return db
}

function service(db = shop(), bot = new FakeBotApi(), extra: Partial<ConstructorParameters<typeof FanoutService>[0]> = {}) {
  const f = new FanoutService({ db, bot, catalogue, cancelWindowMs: 30, sleep: async () => {}, ...extra })
  return { db, bot, f }
}

const fact = (f: FanoutService, s: string) => {
  const parsed = parseFact(s, { catalogue, customers: f.customers() })
  assert.ok(parsed, s)
  return f.create(parsed)
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('"batch shipped": nine paid orders, split 6 bot · 2 chat · 1 phone, nobody dropped', () => {
  const { f } = service()
  const out = fact(f, 'batch shipped')
  assert.equal(out.headline, 'Shipped today: 9 paid orders')
  assert.equal(out.arithmetic, '9 bought = 9')
  assert.equal(out.split, expected.split)
  assert.equal(out.recipients.length, 9)
  const lena = out.recipients.find((r) => r.name === 'Lena')
  assert.deepEqual([lena?.channel, lena?.status, lena?.note], ['phone', 'not_sent', "can't message from here (no message from them in 24 h)"])
  assert.ok(!out.recipients.some((r) => r.name === 'Ben'), 'Ben only asked; he has no order')
  // Exact text per person, in their language, with the tracking number where there is one.
  const by = Object.fromEntries(out.recipients.map((r) => [r.name, r.text]))
  assert.equal(by.Anna, 'Hi Anna, your blue mug shipped today!')
  assert.equal(by.Priya, 'Hi Priya, your speckled bowl shipped today! Tracking: RR123456785UA.')
  assert.equal(by['Олег'], 'Добрий день! Ваше замовлення (зелена ваза) сьогодні відправлено.')
  assert.deepEqual(out.recipients.slice(0, 2).map((r) => r.channel), ['chat', 'chat'], 'reachable first')
})

test('Send -> 5 s window -> sequential send; every reachable customer gets their own text once', async () => {
  const { db, bot, f } = service()
  const out = fact(f, 'batch shipped')
  const r = await f.act(out.id, { action: 'send', clientActionId: 's1', shown: shownOf(out) })
  assert.equal(r.ok, true)
  assert.equal(r.fanout?.status, 'scheduled')
  assert.equal(bot.sent.length, 0, 'nothing before the cancel window ends')
  await wait(60)
  await f.settle(out.id)
  const done = f.get(out.id)!
  assert.equal(done.status, 'sent')
  assert.deepEqual(bot.sent.map((m) => m.chat_id).sort(), [...expected.sent].sort())
  for (const m of bot.sent) {
    const rec = done.recipients.find((x) => x.chatId === m.chat_id)!
    assert.equal(m.text, rec.text)
    assert.equal(Boolean(m.business_connection_id), rec.channel === 'chat', `${rec.name} via ${rec.channel}`)
  }
  assert.equal(resultLine(done), '8 messaged - orders updated · Not sent: Lena')
  // The order list is updated for all nine, Lena included: the fact is true for her too.
  const open = db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE status = 'open'`).get() as { n: number }
  assert.equal(open.n, 0)
  // Same client id again: no second send.
  await f.act(out.id, { action: 'send', clientActionId: 's1', shown: shownOf(out) })
  await wait(60)
  assert.equal(bot.sent.length, 8)
})

test('cancel inside the window sends nothing; cancel after it is refused', async () => {
  const { bot, f } = service()
  const out = fact(f, 'batch shipped')
  await f.act(out.id, { action: 'send', clientActionId: 's', shown: shownOf(out) })
  const c = await f.act(out.id, { action: 'cancel', clientActionId: 'c' })
  assert.deepEqual([c.ok, c.fanout?.status], [true, 'cancelled'])
  await wait(80)
  assert.equal(bot.sent.length, 0)

  const again = fact(f, 'batch shipped')
  await f.act(again.id, { action: 'send', clientActionId: 's2', shown: shownOf(again) })
  await wait(60)
  await f.settle(again.id)
  const late = await f.act(again.id, { action: 'cancel', clientActionId: 'c2' })
  assert.equal(late.ok, false)
  assert.equal(bot.sent.length, 8)
})

test('429: waits retry_after and sends the same person again, in order', async () => {
  const waits: number[] = []
  const bot = new FakeBotApi()
  bot.failNext(new TelegramApiError(429, 'Too Many Requests: retry after 2', 2))
  bot.failNext(new TelegramApiError(429, 'Too Many Requests: retry after 1', 1))
  const { f } = service(undefined, bot, { sleep: async (ms) => void waits.push(ms) })
  const out = fact(f, 'batch shipped')
  await f.act(out.id, { action: 'send', clientActionId: 's', shown: shownOf(out) })
  await wait(60)
  await f.settle(out.id)
  assert.deepEqual(waits, [2100, 1100])
  assert.equal(bot.sent.length, 8)
  assert.equal(bot.sent[0].chat_id, out.recipients[0].chatId, 'first person retried, not skipped')
  assert.equal(f.get(out.id)!.recipients.filter((r) => r.status === 'sent').length, 8)
})

test('a non-429 error marks one person failed and the rest still go out', async () => {
  const bot = new FakeBotApi()
  bot.failNext(new TelegramApiError(403, 'Forbidden: bot was blocked by the user'))
  const { f } = service(undefined, bot)
  const out = fact(f, 'batch shipped')
  await f.act(out.id, { action: 'send', clientActionId: 's', shown: shownOf(out) })
  await wait(60)
  await f.settle(out.id)
  const done = f.get(out.id)!
  assert.equal(done.recipients.filter((r) => r.status === 'failed').length, 1)
  assert.equal(bot.sent.length, 7)
  assert.match(resultLine(done), /^7 messaged.*Not sent: .*Lena/)
})

test('preview: removing a name changes the count; removed people get nothing and keep their order open', async () => {
  const { db, bot, f } = service()
  const out = fact(f, 'batch shipped')
  const jonas = out.recipients.find((r) => r.name === 'Jonas')!
  const s = await f.act(out.id, { action: 'skip', clientActionId: 'k', chatId: jonas.chatId })
  assert.equal(s.fanout?.split, '1 from your Telegram, 6 from your shop bot, 1 you tell from your phone')
  await f.act(out.id, { action: 'send', clientActionId: 's', shown: shownOf(s.fanout!) })
  await wait(60)
  await f.settle(out.id)
  assert.equal(bot.sent.length, 7)
  assert.ok(!bot.sent.some((m) => m.chat_id === jonas.chatId))
  const open = db.prepare(`SELECT chat_id FROM orders WHERE status = 'open'`).all() as Array<{ chat_id: number }>
  assert.deepEqual(open.map((o) => o.chat_id), [jonas.chatId])
})

test('"Remind me" puts the unreachable customer in the list with the exact text', async () => {
  const { db, f } = service()
  const out = fact(f, 'batch shipped')
  const r = await f.act(out.id, { action: 'remind', clientActionId: 'r' })
  assert.equal(r.message, 'Reminder in your list: Lena')
  const card = listInbox(db).find((c) => c.kind === 'remind')
  assert.equal(card?.customer, 'Lena')
  assert.equal(card?.draft, 'Hi Lena, your espresso cup shipped today!')
})

test('delay: buyers plus people who asked, with the arithmetic', () => {
  const db = shop()
  // Lena's order shipped earlier; a new customer asks "when will mine ship?" without an order.
  db.prepare(`UPDATE orders SET status = 'shipped' WHERE chat_id = 7209`).run()
  handleUpdate(db, {
    update_id: 9001,
    business_message: {
      business_connection_id: 'bc-demo-shop', message_id: 9001, date: Math.floor(Date.now() / 1000) - 60,
      chat: { id: 7301, type: 'private', first_name: 'Kai' }, from: { id: 7301, first_name: 'Kai' }, text: 'Hey, where is my parcel?',
    },
  })
  const { f } = service(db)
  const out = fact(f, 'The kiln broke. Order ship Monday.')
  assert.equal(out.arithmetic, '8 bought + 1 asked = 9')
  const by = Object.fromEntries(out.recipients.map((r) => [r.name, r.text]))
  assert.equal(by.Anna, 'Hi Anna, sorry - the kiln broke, so your blue mug ships on Monday.')
  assert.equal(by.Kai, 'Hi Kai, sorry - the kiln broke, so orders ship on Monday.')
  assert.equal(by['Марія'], 'Добрий день, Маріє! Вибачте, замовлення відправлю в понеділок.')
})

test('sold out goes to the people who asked about the item and have no order for it', () => {
  const { f } = service()
  const out = fact(f, 'Blue mugs sold out.')
  assert.deepEqual(out.recipients.map((r) => r.name), ['Ben'])
  assert.equal(out.recipients[0].text, "Hi Ben, sorry - the blue mug is sold out. Shall I tell you when it's back?")
})

test('the server finishes an accepted send with no client connected, and resumes after a restart', async () => {
  const db = shop()
  const bot = new FakeBotApi()
  const a = new FanoutService({ db, bot, catalogue, cancelWindowMs: 40 })
  const out = fact(a, 'batch shipped')
  await a.act(out.id, { action: 'send', clientActionId: 's', shown: shownOf(out) })
  a.stop() // the process dies inside the cancel window
  const b = new FanoutService({ db, bot, catalogue, cancelWindowMs: 40 })
  b.resume()
  await wait(80)
  await b.settle(out.id)
  assert.equal(b.get(out.id)!.status, 'sent')
  assert.equal(bot.sent.length, 8)
  b.stop()
})

test('HTTP: PCM chunks -> /api/voice -> STT -> fan-out card -> send -> all sent', async () => {
  const db = openDb(':memory:')
  seedOrders(db, loadFixtureOrders(fx('day3_batch.json')))
  for (const u of loadFixture(fx('day3_batch.json'))) handleUpdate(db, u, ingest)
  const bot = new FakeBotApi()
  const stt = new FakeTranscriber('Batch shipped.')
  const server = createAppServer({ db, bot, allowedOrigins: ['*'], catalogue, transcriber: stt, cancelWindowMs: 30 })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    const post = async (path: string, body: unknown) =>
      (await (await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json()) as Record<string, unknown>
    const { sessionId } = (await post('/api/voice', { clientId: 'v1', purpose: 'fact' })) as { sessionId: string }
    const pcm = wavToPcm(readFileSync(fx('voice/batch_shipped.wav')))
    const chunks = chunkPcm(pcm)
    // Out of order and one duplicate, like a flaky WebView: the server reorders by seq.
    const order = chunks.map((_, i) => i).reverse()
    for (const i of [...order, 0]) {
      const r = await fetch(`${base}/api/voice/${sessionId}/pcm?seq=${i}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(chunks[i]) })
      assert.equal(r.status, 200)
    }
    const end = (await post(`/api/voice/${sessionId}/end`, {})) as unknown as VoiceEndResponse
    assert.equal(stt.calls[0].bytes, pcm.length, 'transcriber got the whole phrase')
    assert.match(stt.calls[0].opts?.prompt ?? '', /Anna/)
    assert.equal(end.ok, true)
    assert.equal(end.fanout?.headline, 'Shipped today: 9 paid orders')
    const inbox = (await (await fetch(`${base}/api/inbox`)).json()) as { fanouts: Fanout[] }
    assert.equal(inbox.fanouts[0].id, end.fanout?.id)
    const s = (await post(`/api/fanouts/${end.fanout!.id}/action`, { action: 'send', clientActionId: 'x', shown: shownOf(end.fanout!) })) as unknown as FanoutActionResponse
    assert.equal(s.fanout?.status, 'scheduled')
    await wait(60)
    await server.fanouts.settle(end.fanout!.id)
    const f = (await (await fetch(`${base}/api/fanouts/${end.fanout!.id}`)).json()) as Fanout
    assert.equal(f.status, 'sent')
    assert.equal(bot.sent.length, 8)
    assert.equal(typeof f.sendMs, 'number')
    // A session is gone after end; a bad seq or odd byte count is refused.
    assert.equal((await fetch(`${base}/api/voice/${sessionId}/end`, { method: 'POST' })).status, 404)
    const { sessionId: s2 } = (await post('/api/voice', { clientId: 'v2' })) as { sessionId: string }
    assert.equal((await fetch(`${base}/api/voice/${s2}/pcm?seq=0`, { method: 'POST', body: new Uint8Array(3) })).status, 409)
  } finally {
    server.close()
  }
})

test('HTTP: a phrase that is not a fact makes no update', async () => {
  const db = shop()
  const server = createAppServer({ db, bot: new FakeBotApi(), allowedOrigins: ['*'], catalogue, transcriber: new FakeTranscriber('what a nice day') })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    const { sessionId } = (await (await fetch(`${base}/api/voice`, { method: 'POST', body: JSON.stringify({ clientId: 'n' }) })).json()) as { sessionId: string }
    await fetch(`${base}/api/voice/${sessionId}/pcm?seq=0`, { method: 'POST', body: new Uint8Array(32000) })
    const end = (await (await fetch(`${base}/api/voice/${sessionId}/end`, { method: 'POST' })).json()) as VoiceEndResponse
    assert.equal(end.ok, false)
    assert.equal(end.fanout, undefined)
    assert.match(end.message, /Not an update I know/)
  } finally {
    server.close()
  }
})

// 25 Nov 2026 (live server): "batch shipped" said three times left three identical drafts as three rows on the list.
test('saying the same update again replaces the unsent draft instead of adding a second row', () => {
  const { db, f } = service()
  const a = fact(f, 'batch shipped')
  const b = fact(f, 'batch shipped')
  const drafts = db.prepare(`SELECT id FROM fanouts WHERE status = 'draft'`).all() as Array<{ id: number }>
  assert.deepEqual(drafts.map((r) => r.id), [b.id])
  assert.equal((db.prepare(`SELECT status FROM fanouts WHERE id = ?`).get(a.id) as { status: string }).status, 'cancelled')
})

// 25 Nov 2026 (live run): customer B said STOP; the "remind me" card for B still offered "Send to customer B"
// and one tap sent the shipped note from the seller's Telegram. STOP means nothing goes out from here.
test('after STOP the reminder card only says "tell from your phone": no Send, and a send is refused', async () => {
  const { db, bot, f } = service()
  const first = fact(f, 'batch shipped')
  const target = first.recipients.find((r) => r.channel === 'chat')!
  assert.ok(target, 'a customer reachable in the chat')
  db.prepare(`INSERT INTO optouts (chat_id, at) VALUES (?, ?)`).run(target.chatId, Math.floor(Date.now() / 1000))
  const out = fact(f, 'batch shipped')
  const r = await f.act(out.id, { action: 'remind', clientActionId: 'stop-r', chatId: target.chatId } as never)
  assert.equal(r.ok, true, r.message)
  const card = listInbox(db).find((c) => c.kind === 'remind' && c.chatId === target.chatId)!
  assert.ok(card, 'reminder card exists')
  assert.equal(card.channel, 'phone')
  const cards = new CardService({ db, bot, windowMs: 0 })
  const s = await cards.act(card.id, { action: 'send', clientActionId: 'stop-s', shown: card.draft })
  assert.equal(s.ok, false)
  assert.equal(bot.sent.filter((m) => m.chat_id === target.chatId).length, 0)
})
