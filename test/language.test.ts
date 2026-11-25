// Every text a customer gets is in the customer's language: no English pieces inside a
// Ukrainian or Russian reply. The language comes from their messages and can be set by hand.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { getCard } from '../server/cards.ts'
import { langOf } from '../server/lang.ts'
import { handleUpdate } from '../server/ingest.ts'
import { loadCatalogue } from '../server/orders.ts'
import { loadShop, makeAnswerer, type ShopFacts } from '../server/answers.ts'
import { buildShop, botStart, type DayFixture } from '../server/dayfixture.ts'
import { FanoutService } from '../server/fanout.ts'
import { parseFact } from '../server/facts.ts'
import { attachTracking } from '../server/tracking.ts'
import { setCustomerLang, vocativeUk } from '../server/lang.ts'
import { openDb } from '../server/db.ts'
import { FakeBotApi } from '../server/telegram/botApi.ts'
import { createAppServer } from '../server/http.ts'
import type { Transcriber } from '../server/voice/transcriber.ts'

const fx = (p: string) => new URL(`../fixtures/${p}`, import.meta.url).pathname
const catalogue = loadCatalogue(fx('catalogue.demo.json'))
const facts = loadShop(fx('shop.demo.json'), catalogue)

/** Latin words left once links, STOP, codes, currency and numbers are taken out. */
function english(text: string): string[] {
  const rest = text
    .replace(/t\.me\/\S+/g, ' ')
    .replace(/\bSTOP\b/g, ' ')
    .replace(/\b[A-Z]{2}\d{9}[A-Z]{2}\b/g, ' ')
    .replace(/\b(EUR|UAH|USD|PLN)\b/g, ' ')
  return rest.match(/[A-Za-z]{2,}/g) ?? []
}

const day: DayFixture = {
  customers: [
    { chatId: 1, name: 'Олена', before: 'Добрий день!' },
    { chatId: 2, name: 'Дмитрий', before: 'Здравствуйте' },
    { chatId: 3, name: 'Марія', before: 'Привіт' },
    { chatId: 4, name: 'Ігор', before: 'Добрий вечір' },
    { chatId: 5, name: 'Jonas' },
  ],
  orders: [
    { chatId: 1, item: 'speckled bowl', paid: true },
    { chatId: 2, item: 'green vase', paid: true, tracking: 'RR123456785UA' },
  ],
  messages: [],
}

test('Ukrainian vocative for the greeting; no name when the form is not known', () => {
  assert.equal(vocativeUk('Олена'), 'Олено')
  assert.equal(vocativeUk('Марія'), 'Маріє')
  assert.equal(vocativeUk('Оля'), 'Олю')
  assert.equal(vocativeUk('Ігор'), undefined)
  assert.equal(vocativeUk('Anna'), undefined)
})

test('order confirmation in Ukrainian: no English, no legal sentence, STOP explained in Ukrainian', async () => {
  const s = await buildShop({ ...day, orders: [] }, facts)
  const r = s.feed({ chat: 1, text: 'Беру зелену вазу, оплатила' })
  const c = getCard(s.db, r.cardId!)!
  assert.deepEqual(english(c.draft), [], c.draft)
  assert.match(c.draft, /^Дякую, Олено!/)
  assert.match(c.draft, /зелена ваза/)
  assert.match(c.draft, /STOP/)
  assert.doesNotMatch(c.draft, /We keep/)
  const ru = getCard(s.db, s.feed({ chat: 2, text: 'Беру синюю кружку' }).cardId!)!
  assert.deepEqual(english(ru.draft), [], ru.draft)
  const en = getCard(s.db, s.feed({ chat: 5, text: "I'll take the blue mug" }).cardId!)!
  assert.match(en.draft, /^Thanks, Jonas!/)
  assert.match(en.draft, /reply STOP/)
})

test('shipping times follow the language; a time only written in English is not drafted into Russian', async () => {
  const s = await buildShop(day, facts)
  const ru = getCard(s.db, s.feed({ chat: 2, text: 'Доставляете в Германию?' }).cardId!)!
  assert.equal(ru.draft, 'Здравствуйте, Дмитрий! Да, отправляем в Германию: 12 EUR, 3–5 дней.')
  const uk = getCard(s.db, s.feed({ chat: 1, text: 'Чи доставляєте в Польщу?' }).cardId!)!
  assert.equal(uk.draft, 'Добрий день, Олено! Так, відправляємо в Польщу: 9 EUR, 2–4 дні.')

  const odd: ShopFacts = { ...facts, shipping: [{ name: 'Germany', aliases: ['germany', 'германи'], price: '12 EUR', days: 'about a week' }] }
  const s2 = await buildShop(day, odd)
  const ex = getCard(s2.db, s2.feed({ chat: 2, text: 'Доставляете в Германию?' }).cardId!)!
  assert.equal(ex.kind, 'exception')
  assert.match(ex.missing ?? '', /Germany: the time is only in English in your list/)
})

test('a greeting without a known Ukrainian form leaves the name out instead of getting it wrong', async () => {
  const s = await buildShop(day, facts)
  const c = getCard(s.db, s.feed({ chat: 4, text: 'Скільки коштує синя чашка?' }).cardId!)!
  assert.equal(c.draft, 'Добрий день! Синя чашка коштує 28 EUR.')
})

test('the seller can set a customer\'s language by hand', async () => {
  const s = await buildShop(day, facts)
  setCustomerLang(s.db, 5, 'uk')
  const c = getCard(s.db, s.feed({ chat: 5, text: 'Is the blue mug still available?' }).cardId!)!
  assert.match(c.draft, /^Добрий день! Так, синя чашка є/)
  setCustomerLang(s.db, 5, null)
  const back = getCard(s.db, s.feed({ chat: 5, text: 'And the price?' }).cardId!)!
  assert.ok(back.draft === '' || /^Hi Jonas/.test(back.draft), back.draft)
})

test('fan-out messages: the item and the tracking label in the customer\'s language', async () => {
  const s = await buildShop(day, facts)
  const f = new FanoutService({ db: s.db, bot: s.bot, catalogue, cancelWindowMs: 0, sleep: async () => {} })
  attachTracking(s.db, 'Олена 20450012345678')
  const out = f.create(parseFact('batch shipped', { catalogue, customers: f.customers() })!)
  const by = Object.fromEntries(out.recipients.map((r) => [r.chatId, r.text]))
  assert.equal(by[1], 'Добрий день, Олено! Ваше замовлення (крапчаста миска) сьогодні відправлено. Трек-номер: 20450012345678.')
  assert.equal(by[2], 'Здравствуйте, Дмитрий! Ваш заказ (зелёная ваза) сегодня отправлен. Трек-номер: RR123456785UA.')
  for (const t of Object.values(by)) assert.deepEqual(english(t), [], t)

  s.feed({ chat: 3, text: 'Синя чашка ще є?' })
  const sold = f.create(parseFact('blue mugs sold out', { catalogue, customers: f.customers() })!)
  const maria = sold.recipients.find((r) => r.chatId === 3)!
  assert.equal(maria.text, 'Добрий день, Маріє! На жаль, синя чашка вже розпродана. Написати, коли знову буде?')
})

test('the shop bot answers /start in the customer\'s language', async () => {
  const s = await buildShop(day, facts)
  const r = handleUpdate(s.db, botStart(1, 'Олена', Math.floor(Date.now() / 1000)), s.ingest)
  assert.equal(r.kind, 'bot_start')
  assert.match(r.reply?.text ?? '', /STOP/)
  assert.deepEqual(english(r.reply!.text), [], r.reply!.text)
})

test('speech-to-text: auto-detect by default, or the language the seller set', async () => {
  const langs: string[] = []
  const stt: Transcriber = { transcribe: async (_pcm, o) => { langs.push(o?.language ?? ''); return 'все відправила' } }
  const server = createAppServer({ db: openDb(':memory:'), bot: new FakeBotApi(), allowedOrigins: ['*'], transcriber: stt, catalogue })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const say = async () => {
    const { sessionId } = (await (await fetch(`${base}/api/voice`, { method: 'POST', body: JSON.stringify({ clientId: `c${langs.length}`, purpose: 'reply' }) })).json()) as { sessionId: string }
    await fetch(`${base}/api/voice/${sessionId}/pcm?seq=0`, { method: 'POST', body: new Uint8Array(32000) })
    await fetch(`${base}/api/voice/${sessionId}/end`, { method: 'POST' })
  }
  try {
    await say()
    assert.equal(langs[0], 'auto')
    const set = await fetch(`${base}/api/settings`, { method: 'POST', body: JSON.stringify({ sttLanguage: 'uk' }) })
    assert.equal(set.status, 200)
    await say()
    assert.equal(langs[1], 'uk')
    assert.equal((await fetch(`${base}/api/settings`, { method: 'POST', body: JSON.stringify({ sttLanguage: 'klingon' }) })).status, 400)
  } finally {
    server.close()
  }
})

test('the answerer reads the override too (no hidden English path)', async () => {
  const db = openDb(':memory:')
  const answer = makeAnswerer(facts)
  handleUpdate(db, { update_id: 1, business_connection: { id: 'bc', user: { id: 9, first_name: 'S' }, user_chat_id: 9, date: 0, rights: { can_reply: true }, is_enabled: true } })
  setCustomerLang(db, 77, 'ru')
  const t = answer(db, 77, 'Jonas', 'how much is the blue mug?', [], Math.floor(Date.now() / 1000))
  assert.match(t.draft, /^Здравствуйте, Jonas! Синяя кружка стоит 28 EUR\./)
})

// 25 Nov 2026: a customer writing "Беру зелену вазу, оплатила" (feminine) got the Russian confirmation.
test('Ukrainian feminine and plural payment words without Ukrainian letters count as Ukrainian', () => {
  for (const t of ['Беру зелену вазу, оплатила', 'Беру вазу, сплатила', 'Беру дві вази, оплатили', 'Взяла вазу, переказали гроші'])
    assert.equal(langOf(t), 'uk', t)
})
