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

// ---- P0-7c: a voice note, photo or sticker with no text is a card, never dropped ----

import { customerMessage, OWNER_ID, BC_ID } from '../server/dayfixture.ts'
import { cardChoices, inboxLabel, view, type State } from '../app/src/screens.ts'
import type { TgMessage } from '../server/telegram/types.ts'

function media(s: Shop, chat: number, name: string, extra: Partial<TgMessage>) {
  const u = customerMessage(chat, name, '', Math.floor(Date.now() / 1000))
  const m = { ...u.business_message!, ...extra }
  delete m.text
  const r = handleUpdate(s.db, { ...u, business_message: m }, s.ingest)
  return { r, c: r.cardId ? getCard(s.db, r.cardId) : undefined }
}

test('a voice note with no text makes a card "Anna sent a voice note - open your phone", and she is counted as waiting', async () => {
  const s = await shop()
  const { r, c } = media(s, 1, 'Anna', { voice: { file_id: 'v1', duration: 12 } })
  assert.equal(r.intent, 'media')
  assert.ok(c, 'a card, not silence')
  assert.equal(c!.kind, 'media')
  const state: State = { screen: { name: 'inbox' }, cards: listInbox(s.db), shopConnected: true }
  assert.match(view(state).text, /^1 customer waiting/)
  assert.equal(inboxLabel(c!), 'On your phone · Anna: sent a voice note')
  const open: State = { ...state, screen: { name: 'card', cardId: c!.id } }
  assert.match(view(open).text.replace(/\n/g, ' '), /Anna sent a voice note\. It can't be shown on the glasses - open your phone\./)
  assert.deepEqual(cardChoices(c!).map((x) => x.label), ['Done, answered from phone', 'Later'])
  // Nothing can be sent from this card: there is no text to approve.
  const res = await actOnCard(s.db, s.bot, c!.id, { action: 'send', clientActionId: 'm-send', shown: c!.draft })
  assert.equal(res.ok, false)
})

test('photo, sticker, video without a caption: each is named; a photo with a caption is read as text; her own reply closes the card', async () => {
  const s = await shop()
  assert.equal(media(s, 2, 'Jonas', { photo: [{ file_id: 'p1' }] }).c?.quote, 'a photo')
  const again = media(s, 2, 'Jonas', { sticker: { file_id: 's1' } })
  assert.equal(listInbox(s.db).filter((c) => c.chatId === 2).length, 1, 'one card per chat')
  assert.equal(again.c?.quote, '2 messages without text (the last: a sticker)')
  assert.equal(media(s, 5, 'Priya', { video_note: { file_id: 'n1' } }).c?.quote, 'a video note')
  // A caption is text: the normal path.
  const u = customerMessage(6, 'Tom', '', Math.floor(Date.now() / 1000))
  const withCaption = { ...u.business_message!, photo: [{ file_id: 'p2' }], caption: 'Is the green vase still available?' }
  delete withCaption.text
  assert.equal(handleUpdate(s.db, { ...u, business_message: withCaption }, s.ingest).intent, 'answer:stock')
  // She answered Jonas from her phone: the card closes.
  handleUpdate(s.db, { update_id: 1, business_message: { ...customerMessage(2, 'Jonas', 'Got your photo, thanks!', Math.floor(Date.now() / 1000)).business_message!, from: { id: OWNER_ID, first_name: 'Olena' }, business_connection_id: BC_ID } })
  assert.equal(listInbox(s.db).filter((c) => c.chatId === 2).length, 0)
})

// ---- P0-7d: "з доставкою" is a shipping question; a place name is never cut ----

test('"з доставкою в Краків" is a shipping question for her, not a price-only draft; "Kraków" stays whole', async () => {
  const s = await shop()
  let { r, c } = say(s, 3, 'Скільки коштує синя чашка з подарунковим пакуванням з доставкою в Краків, щоб була до п\'ятниці?')
  assert.deepEqual([r.intent, c?.missing, c?.draft], ['exception:shipping', 'Краків is not in your shipping list', ''])
  ;({ r, c } = say(s, 2, 'How much is the blue mug gift wrapped with delivery to Kraków by Friday?'))
  assert.deepEqual([r.intent, c?.missing, c?.draft], ['exception:shipping', 'Kraków is not in your shipping list', ''])
  ;({ r, c } = say(s, 4, 'Сколько стоит синяя кружка с доставкой в Польшу?'))
  assert.equal(r.intent, 'answer:shipping')
  assert.match(c!.draft, /отправляем в Польшу: 9 EUR/)
  ;({ c } = say(s, 5, 'Do you ship to New Zealand?'))
  assert.equal(c?.missing, 'New Zealand is not in your shipping list')
  ;({ c } = say(s, 6, 'can you post it to são paulo'))
  assert.equal(c?.missing, 'São is not in your shipping list', 'lower case: one word, but no letter lost')
  ;({ c } = say(s, 1, 'А доставка в Нью-Йорк есть?'))
  assert.equal(c?.missing, 'Нью-Йорк is not in your shipping list')
})

// ---- P0-7e: a correction or a "not" is never turned into an update ----

test('"Tuesday, not Monday" never drafts Monday: corrections and negations are refused, in words, for the seller', async () => {
  const { db, f } = batchShop()
  const ctx = { catalogue, customers: f.customers() }
  for (const said of [
    'Orders ship Tuesday, not Monday',
    'Sorry, I said Monday, it is Tuesday',
    'Orders ship Tuesday instead of Monday',
    'Actually, orders ship Tuesday',
    'The batch has not shipped',
    "Batch didn't ship today",
    'Замовлення відправлю у вівторок, а не в понеділок',
    'Заказы не отправлены',
  ]) {
    assert.equal(parseFact(said, ctx), null, said)
    const r = parseUpdate(said, ctx)
    assert.ok(r && 'refuse' in r, said)
    assert.match(r.refuse, /sounds like a correction or a "not"/, said)
    assert.match(r.refuse, /Nothing was drafted/, said)
  }
  // The plain way still works, and an exclusion or a reason with "not" in it is not a correction.
  assert.equal(parseFact('orders ship Tuesday', ctx)?.when, 'Tuesday')
  assert.deepEqual(parseFact('everything shipped but not the speckled bowls', ctx)?.exceptItems, ['speckled bowl'])
  const reason = parseFact('orders ship Monday because the courier did not come', ctx)
  assert.deepEqual([reason?.kind, reason?.when, reason?.reason], ['delay', 'Monday', 'the courier did not come'])

  const server = createAppServer({ db, bot: new FakeBotApi(), allowedOrigins: ['*'], catalogue, devRoutes: true })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  try {
    const res = (await (
      await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/dev/fact`, { method: 'POST', body: JSON.stringify({ text: 'Orders ship Tuesday, not Monday' }) })
    ).json()) as VoiceEndResponse
    assert.equal(res.ok, false)
    assert.equal(res.fanout, undefined)
    assert.match(res.message, /correction/)
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM fanouts`).get() as { n: number }).n, 0, 'no draft with Monday in it')
  } finally {
    server.close()
    f.stop()
  }
})

// ---- P0-8: a fan-out call that did not answer may have gone out: "Check chat", never sent again on its own ----

import { TelegramApiError } from '../server/telegram/botApi.ts'
import { CardService } from '../server/cards.ts'
import { resultLine } from '../server/fanout.ts'

for (const [what, err] of [
  ['a timeout', new Error('The operation was aborted due to timeout')],
  ['a 502 from Telegram', new TelegramApiError(502, 'Bad Gateway')],
] as Array<[string, Error]>) {
  test(`fan-out: ${what} marks that person "not sure - check the chat"; no tell-from-phone card, no second send`, async () => {
    const { db, bot, f } = batchShop()
    bot.failNext(err)
    const out = f.create(parseFact('batch shipped', { catalogue, customers: f.customers() })!)
    const first = out.recipients[0]
    await f.act(out.id, { action: 'send', clientActionId: `to-${what}`, shown: shownOf(out) })
    await new Promise((r) => setTimeout(r, 10))
    await f.settle(out.id)
    const done = f.get(out.id)!
    assert.equal(done.recipients.find((r) => r.chatId === first.chatId)?.status, 'unknown')
    assert.equal(done.recipients.filter((r) => r.status === 'sent').length, 7, 'the rest still go out')
    assert.equal(resultLine(done), `7 messaged - orders updated · Not sent: Lena · Check chat: ${first.name}`)
    // His card says "check the chat"; it is not a "tell from your phone" card with the text to repeat.
    const cards = listInbox(db).filter((c) => c.chatId === first.chatId && c.kind === 'remind')
    assert.deepEqual(cards.map((c) => c.status), ['unknown'])
    assert.match(inboxLabel(cards[0]), /^Check chat · /)
    assert.match(cards[0].result ?? '', new RegExp(`Not sure it reached ${first.name} - check the chat`))
    assert.deepEqual(cardChoices(cards[0]).map((x) => x.label), ['Done, it went out', 'Later'])
    // Nothing sends it again: not the card, not a reminder.
    const calls = bot.calls
    const svc = new CardService({ db, bot, windowMs: 0 })
    assert.equal((await svc.act(cards[0].id, { action: 'send', clientActionId: `again-${what}`, shown: cards[0].draft })).ok, false)
    await f.act(out.id, { action: 'remind', clientActionId: `rem-${what}` })
    assert.equal(listInbox(db).filter((c) => c.chatId === first.chatId && c.kind === 'remind' && c.status !== 'unknown').length, 0)
    assert.equal(bot.calls, calls)
    f.stop()
  })
}

test('fan-out: a definite refusal (403) is "Not sent" with a tell-from-phone card, as before; a send cut by a restart is "check the chat"', async () => {
  const { db, bot, f } = batchShop()
  bot.failNext(new TelegramApiError(403, 'Forbidden: bot was blocked by the user'))
  const out = f.create(parseFact('batch shipped', { catalogue, customers: f.customers() })!)
  const first = out.recipients[0]
  await f.act(out.id, { action: 'send', clientActionId: 'r403', shown: shownOf(out) })
  await new Promise((r) => setTimeout(r, 10))
  await f.settle(out.id)
  assert.equal(f.get(out.id)!.recipients.find((r) => r.chatId === first.chatId)?.status, 'failed')
  assert.deepEqual(listInbox(db).filter((c) => c.chatId === first.chatId && c.kind === 'remind').map((c) => c.status), ['pending'])
  f.stop()

  // The process died while one call was in the air.
  const b = batchShop()
  const o2 = b.f.create(parseFact('batch shipped', { catalogue, customers: b.f.customers() })!)
  b.db.prepare(`UPDATE fanouts SET status = 'sending' WHERE id = ?`).run(o2.id)
  b.db.prepare(`UPDATE fanout_recipients SET status = 'sending' WHERE fanout_id = ? AND chat_id = ?`).run(o2.id, o2.recipients[0].chatId)
  b.f.stop()
  const after = new FanoutService({ db: b.db, bot: b.bot, catalogue, cancelWindowMs: 0, sleep: async () => {} })
  after.resume()
  await after.settle(o2.id)
  const r0 = after.get(o2.id)!.recipients[0]
  assert.equal(r0.status, 'unknown')
  assert.ok(!b.bot.sent.some((m) => m.chat_id === r0.chatId), 'not sent again')
  assert.deepEqual(listInbox(b.db).filter((c) => c.chatId === r0.chatId && c.kind === 'remind').map((c) => c.status), ['unknown'])
  after.stop()
})

// ---- P1: STOP stays STOP ----

import { reachFor } from '../server/reach.ts'
import { botStart } from '../server/dayfixture.ts'

const nowS = () => Math.floor(Date.now() / 1000)
const botSays = (s: Shop, chat: number, name: string, text: string) =>
  handleUpdate(s.db, { update_id: 7, message: { message_id: 800000 + nextAction++, date: nowS(), chat: { id: chat, type: 'private', first_name: name }, from: { id: chat, first_name: name }, text } }, s.ingest)

test('/start after STOP does not switch updates back on; the bot says how (START), and START does it', async () => {
  const s = await shop()
  assert.notEqual(reachFor(s.db, 1, nowS(), 'update').channel, 'phone')
  assert.equal(say(s, 1, 'STOP').r.kind, 'stop')
  assert.equal(reachFor(s.db, 1, nowS(), 'update').note, 'said STOP')
  // The Start button, or the order link opened again: still STOP.
  const again = handleUpdate(s.db, botStart(1, 'Anna', nowS()), s.ingest)
  assert.equal(again.kind, 'bot_start')
  assert.equal(reachFor(s.db, 1, nowS(), 'update').note, 'said STOP', 'still opted out')
  assert.match(again.reply?.text ?? '', /You said STOP/)
  assert.match(again.reply?.text ?? '', /send START/i)
  // She asks for them in words: on again, and told so.
  const on = botSays(s, 1, 'Anna', 'Start')
  assert.notEqual(reachFor(s.db, 1, nowS(), 'update').channel, 'phone', 'updates reach her again')
  assert.match(on.reply?.text ?? '', /Updates are on again/)
  // In her language.
  say(s, 3, 'STOP')
  assert.match(handleUpdate(s.db, botStart(3, 'Олена', nowS()), s.ingest).reply?.text ?? '', /Ви написали STOP.*START/)
})

test('after STOP an ask-again card has no Resend and a send is refused, also when STOP comes inside the 5 s window', async () => {
  const s = await shop({ updates: ['the kiln broke, orders ship Monday'] })
  const { c } = say(s, 1, 'Hi, any news on my order?')
  assert.equal(c?.kind, 'ask_again')
  assert.deepEqual(cardChoices(c!).map((x) => x.label), ['Later', 'Resend to Anna', 'Edit'])
  // STOP inside the cancel window: the resend does not go out.
  const svc = new CardService({ db: s.db, bot: s.bot, windowMs: 40 })
  const before = s.bot.sent.length
  const accepted = await svc.act(c!.id, { action: 'send', clientActionId: 'stop-in-window', shown: c!.draft })
  assert.equal(accepted.card?.status, 'scheduled')
  say(s, 1, 'STOP')
  await new Promise((r) => setTimeout(r, 90))
  await svc.settle(c!.id)
  assert.equal(s.bot.sent.length, before, 'nothing went out')
  // The card now has no Send at all, and says why.
  const card = getCard(s.db, c!.id)!
  assert.equal(card.channel, 'phone')
  assert.match(card.channelNote, /said STOP/)
  assert.deepEqual(cardChoices(card).map((x) => x.label), ['Done, told from phone', 'Later'])
  const refused = await svc.act(card.id, { action: 'send', clientActionId: 'stop-resend', shown: card.draft })
  assert.equal(refused.ok, false)
  assert.equal(s.bot.sent.length, before)
  svc.stop()
})

test('STOP: a question asked before it gets no reply from here; a question asked after it still can', async () => {
  const s = await shop()
  const early = say(s, 2, 'Is the blue mug still available?')
  say(s, 2, 'STOP')
  assert.equal(getCard(s.db, early.c!.id)!.channel, 'phone')
  assert.equal((await send(s, early.c!.id)).ok, false)
  const late = say(s, 2, 'Sorry, one more: how much is the green vase?')
  assert.equal(getCard(s.db, late.c!.id)!.channel, 'chat')
  assert.equal((await send(s, late.c!.id)).ok, true, 'her own new question is answered')
})

// ---- P1: the order link carries an opaque token, not the customer's Telegram chat id ----

test('the "updates" link in an order confirmation has a random token, never the chat id; it is stable per customer', async () => {
  const s = await shop({ customers: [...base.customers, { chatId: 7770001, name: 'Kai' }, { chatId: 7770002, name: 'Mia' }] })
  const a = say(s, 7770001, "I'll take the blue mug")
  const link = /t\.me\/demo_shop_bot\?start=([A-Za-z0-9_-]+)/.exec(a.c!.draft)
  assert.ok(link, a.c!.draft)
  assert.match(link[1], /^[A-Za-z0-9_-]{12,64}$/)
  assert.doesNotMatch(a.c!.draft, /7770001/, 'no chat id in what the customer (or the glasses) see')
  // The same customer again: the same link, so a card she already saw does not change under her.
  const again = say(s, 7770001, 'paid!')
  assert.ok(again.c!.draft.includes(link[1]))
  const b = say(s, 7770002, "I'll take the green vase")
  const other = /start=([A-Za-z0-9_-]+)/.exec(b.c!.draft)![1]
  assert.notEqual(other, link[1])
  // Opening the link reaches the shop bot with the token; the customer is the one who opened it.
  const r = botSays(s, 7770001, 'Kai', `/start ${link[1]}`)
  assert.equal(r.kind, 'bot_start')
  const sub = s.db.prepare(`SELECT start_payload FROM bot_subscribers WHERE chat_id = 7770001`).get() as { start_payload: string }
  assert.equal(sub.start_payload, link[1])
  const row = s.db.prepare(`SELECT chat_id FROM order_links WHERE token = ?`).get(link[1]) as { chat_id: number }
  assert.equal(row.chat_id, 7770001)
})
