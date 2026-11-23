import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { openDb } from '../server/db.ts'
import { handleUpdate } from '../server/ingest.ts'
import { actOnCard, listInbox } from '../server/cards.ts'
import { reachFor, splitLine, splitRecipients } from '../server/reach.ts'
import { FakeBotApi, HttpBotApi, TelegramApiError } from '../server/telegram/botApi.ts'
import { createAppServer } from '../server/http.ts'
import { loadFixture } from '../server/fixtures.ts'
import type { TgUpdate } from '../server/telegram/types.ts'

const FIXTURE = new URL('../fixtures/day1_echo.json', import.meta.url).pathname
const now = () => Math.floor(Date.now() / 1000)

function seeded() {
  const db = openDb(':memory:')
  for (const u of loadFixture(FIXTURE)) handleUpdate(db, u)
  return db
}

function bizMsg(chatId: number, name: string, text: string, messageId: number, ago = 60, fromId = chatId): TgUpdate {
  return {
    update_id: messageId,
    business_message: {
      business_connection_id: 'bc-demo-shop',
      message_id: messageId,
      date: now() - ago,
      chat: { id: chatId, type: 'private', first_name: name },
      from: { id: fromId, first_name: name },
      text,
    },
  }
}

test('business messages become cards, oldest first, with a draft in the customer language', () => {
  const cards = listInbox(seeded())
  assert.equal(cards.length, 2)
  assert.equal(cards[0].customer, 'Anna')
  assert.equal(cards[0].channel, 'chat')
  assert.match(cards[0].draft, /^Hi Anna/)
  assert.equal(cards[1].customer, 'Олена')
  assert.match(cards[1].draft, /^Добрий день, Олено/)
})

test('duplicate delivery of the same update makes no second card', () => {
  const db = seeded()
  const again = loadFixture(FIXTURE)[1]
  assert.equal(handleUpdate(db, again).kind, 'ignored')
  assert.equal(listInbox(db).length, 2)
})

test('a newer message from the same customer updates the open card', () => {
  const db = seeded()
  handleUpdate(db, bizMsg(7001, 'Anna', 'Also, do you ship to Norway?', 99))
  const cards = listInbox(db)
  assert.equal(cards.length, 2)
  assert.equal(cards.find((c) => c.chatId === 7001)?.quote, 'Also, do you ship to Norway?')
})

test('when the seller answers from her phone, the card closes', () => {
  const db = seeded()
  const r = handleUpdate(db, bizMsg(7001, 'Anna', 'Yes, shipped today!', 50, 30, 5000001))
  assert.equal(r.kind, 'outgoing')
  assert.deepEqual(
    listInbox(db).map((c) => c.customer),
    ['Олена'],
  )
})

test('Send goes through the business connection once, even if the client retries', async () => {
  const db = seeded()
  const bot = new FakeBotApi()
  const card = listInbox(db)[0]
  const req = { action: 'send' as const, clientActionId: 'tap-1', shown: card.draft }
  const a = await actOnCard(db, bot, card.id, req)
  const b = await actOnCard(db, bot, card.id, req)
  assert.equal(a.ok, true)
  assert.equal(a.message, 'Sent to Anna from your Telegram')
  assert.deepEqual(b, JSON.parse(JSON.stringify(a)))
  assert.equal(bot.sent.length, 1)
  assert.equal(bot.sent[0].business_connection_id, 'bc-demo-shop')
  assert.equal(bot.sent[0].chat_id, 7001)
  assert.equal(bot.sent[0].text, card.draft)
  assert.equal(listInbox(db).length, 1)
})

test('Send with edited text sends that text', async () => {
  const db = seeded()
  const bot = new FakeBotApi()
  const card = listInbox(db)[0]
  await actOnCard(db, bot, card.id, { action: 'send', clientActionId: 't2', text: 'Yes, it left this morning.' })
  assert.equal(bot.sent[0].text, 'Yes, it left this morning.')
})

test('Later moves the card to the end of the list', async () => {
  const db = seeded()
  const bot = new FakeBotApi()
  const first = listInbox(db)[0]
  await actOnCard(db, bot, first.id, { action: 'later', clientActionId: 'l1' })
  const cards = listInbox(db)
  assert.equal(cards[1].id, first.id)
  assert.equal(cards[1].status, 'later')
  assert.equal(bot.sent.length, 0)
})

test('24 h rule: no business reply to a chat quiet for a day; the shop bot takes over if started', async () => {
  const db = seeded()
  handleUpdate(db, bizMsg(7003, 'Jonas', 'Is the green vase still there?', 31, 25 * 3600))
  const jonas = listInbox(db).find((c) => c.chatId === 7003)!
  assert.equal(jonas.channel, 'phone')
  const bot = new FakeBotApi()
  const r = await actOnCard(db, bot, jonas.id, { action: 'send', clientActionId: 'j1', shown: jonas.draft })
  assert.equal(r.ok, false)
  assert.match(r.message, /Not sent: Jonas/)
  assert.equal(bot.sent.length, 0)

  handleUpdate(db, { update_id: 40, message: { message_id: 1, date: now(), chat: { id: 7003, type: 'private', first_name: 'Jonas' }, text: '/start c7003' } })
  assert.equal(reachFor(db, 7003, now(), 'reply').channel, 'bot')
  const r2 = await actOnCard(db, bot, jonas.id, { action: 'send', clientActionId: 'j2', shown: jonas.draft })
  assert.equal(r2.ok, true)
  assert.equal(bot.sent[0].business_connection_id, undefined)
})

test('STOP opts a customer out of updates but keeps the reply to her own question', () => {
  const db = seeded()
  assert.equal(handleUpdate(db, bizMsg(7001, 'Anna', 'STOP', 41)).kind, 'stop')
  assert.equal(reachFor(db, 7001, now(), 'update').channel, 'phone')
  assert.equal(reachFor(db, 7001, now(), 'update').note, 'said STOP')
  assert.equal(reachFor(db, 7001, now(), 'reply').channel, 'chat')
})

test('recipient split line never drops a name', () => {
  const db = seeded()
  handleUpdate(db, bizMsg(7003, 'Jonas', 'hello', 31, 25 * 3600))
  const split = splitRecipients(db, [7001, 7002, 7003], now())
  assert.equal(splitLine(split), '2 from your Telegram, 1 you tell from your phone')
  assert.deepEqual(split.phone, [{ chatId: 7003, note: "can't message from here (no message from them in 24 h)" }])
})

test('a failed send keeps the card in the list', async () => {
  const db = seeded()
  const bot = new FakeBotApi()
  bot.failNext(new TelegramApiError(403, 'Forbidden: bot was blocked by the user'))
  const card = listInbox(db)[0]
  const r = await actOnCard(db, bot, card.id, { action: 'send', clientActionId: 'f1', shown: card.draft })
  assert.equal(r.ok, false)
  assert.equal(listInbox(db).find((c) => c.id === card.id)?.status, 'failed')
})

test('HttpBotApi retries on 429 and never puts the token in an error', async () => {
  const token = '123456:TEST-ONLY-NOT-A-REAL-TOKEN'
  const calls: string[] = []
  const replies = [
    { ok: false, error_code: 429, description: 'Too Many Requests: retry after 1', parameters: { retry_after: 1 } },
    { ok: true, result: { message_id: 5, date: 1, chat: { id: 7001 } } },
    { ok: false, error_code: 400, description: 'Bad Request: chat not found' },
  ]
  const api = new HttpBotApi(token, {
    fetch: async (url) => {
      calls.push(url)
      const body = replies.shift()
      return { json: async () => body }
    },
    sleep: async () => {},
  })
  const sent = await api.sendMessage({ chat_id: 7001, text: 'hi' })
  assert.equal(sent.message_id, 5)
  assert.equal(calls.length, 2)
  await assert.rejects(api.sendMessage({ chat_id: 1, text: 'x' }), (err: Error) => {
    assert.doesNotMatch(err.message + String(err.stack), /TEST-ONLY/)
    return true
  })
})

async function withServer(opts: Partial<Parameters<typeof createAppServer>[0]>, fn: (base: string, bot: FakeBotApi) => Promise<void>) {
  const bot = new FakeBotApi()
  const server = createAppServer({ db: openDb(':memory:'), bot, allowedOrigins: ['http://127.0.0.1:5173'], ...opts })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    await fn(base, bot)
  } finally {
    server.close()
  }
}

test('HTTP: webhook -> inbox -> tap Send, with CORS for the app origin', async () => {
  await withServer({ webhookSecret: 'hook-secret', cancelWindowMs: 40 }, async (base, bot) => {
    for (const u of loadFixture(FIXTURE)) {
      const r = await fetch(`${base}/telegram/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'hook-secret' },
        body: JSON.stringify(u),
      })
      assert.equal(r.status, 200)
    }
    const bad = await fetch(`${base}/telegram/webhook`, { method: 'POST', body: '{}' })
    assert.equal(bad.status, 401)

    const pre = await fetch(`${base}/api/inbox`, { method: 'OPTIONS', headers: { Origin: 'http://127.0.0.1:5173' } })
    assert.equal(pre.status, 204)
    assert.equal(pre.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5173')
    const other = await fetch(`${base}/api/inbox`, { headers: { Origin: 'https://evil.example' } })
    assert.equal(other.headers.get('access-control-allow-origin'), null)

    const inbox = (await (await fetch(`${base}/api/inbox`)).json()) as { shopConnected: boolean; cards: Array<{ id: number; draft: string }> }
    assert.equal(inbox.shopConnected, true)
    assert.equal(inbox.cards.length, 2)
    const top = inbox.cards[0]
    const act = await fetch(`${base}/api/cards/${top.id}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'send', clientActionId: 'http-1', shown: top.draft }),
    })
    const accepted = (await act.json()) as { ok: boolean; card: { status: string } }
    assert.deepEqual([accepted.ok, accepted.card.status], [true, 'scheduled'], 'Send waits in the cancel window')
    assert.equal(bot.sent.length, 0)
    await new Promise((r) => setTimeout(r, 120))
    const after = (await (await fetch(`${base}/api/cards/${top.id}`)).json()) as { status: string; result: string }
    assert.equal(after.status, 'done')
    assert.match(after.result, /^Sent to Anna/)
    assert.equal(bot.sent.length, 1)
    const junk = await fetch(`${base}/api/cards/1/action`, { method: 'POST', body: '{"action":"delete_all"}' })
    assert.equal(junk.status, 400)
  })
})

test('HTTP: with an app key, the API refuses unpaired clients', async () => {
  await withServer({ appKey: 'pair-key' }, async (base) => {
    assert.equal((await fetch(`${base}/api/inbox`)).status, 401)
    assert.equal((await fetch(`${base}/api/inbox`, { headers: { 'X-TTA-Key': 'pair-key' } })).status, 200)
    assert.equal((await fetch(`${base}/api/health`)).status, 200)
  })
})

test('HTTP: dev routes are off unless asked for', async () => {
  await withServer({}, async (base) => {
    assert.equal((await fetch(`${base}/dev/sent`)).status, 404)
  })
})
