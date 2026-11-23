// A compact fixture for a shop day: customers, the order list, updates already sent, and the
// day's messages. Turned into real Telegram updates and fed through the same ingest path as
// the webhook. Used by tests, the matching measurement and `npm run sim-day`.
import { readFileSync } from 'node:fs'
import { openDb, type Db } from './db.ts'
import { handleUpdate, type IngestOptions, type IngestResult } from './ingest.ts'
import { FakeBotApi } from './telegram/botApi.ts'
import { FanoutService, shownOf } from './fanout.ts'
import { parseFact } from './facts.ts'
import { makeOrderDetector, type CatalogueItem } from './orders.ts'
import { makeAnswerer, seedStock, type ShopFacts } from './answers.ts'
import type { TgUpdate } from './telegram/types.ts'

export const BC_ID = 'bc-demo-shop'
export const OWNER_ID = 5000001

export interface DayCustomer {
  chatId: number
  name: string
  /** Opened the shop bot through the order confirmation link. */
  bot?: boolean
  /** An earlier message (already handled), so the chat has a history and a language. */
  before?: string
  /** Seconds ago for `before` (default 2 h: inside the 24 h reply window). */
  beforeAgo?: number
}

export interface DayMessage {
  chat: number
  text: string
  /** Seconds before "now" (default: in order, a minute apart). */
  ago?: number
  /** Hand label: 'order', 'ack', 'stop', or `${cardKind}:${topic}` ("answer:stock", "exception:other"). */
  expect?: string
  /** What the seller does on the glasses (sim-day): send, add_order, voice:<wav>, later, done. */
  do?: string | string[]
  /** For voice answers in --fake-stt mode: the text speech-to-text returns. */
  say?: string
  /** sim-day: which wave of the day it arrives in. */
  wave?: number
  note?: string
}

export interface DayFixture {
  about?: string
  customers: DayCustomer[]
  orders: Array<{ chatId: number; item: string; paid: boolean; tracking?: string; status?: 'open' | 'shipped' }>
  /** Updates the seller said and sent before these messages ("batch shipped"), sent in full. */
  updates?: string[]
  messages: DayMessage[]
}

export function loadDay(path: string): DayFixture {
  return JSON.parse(readFileSync(path, 'utf8')) as DayFixture
}

let nextUpdate = 90000
let nextMsg = 50000

export function connectionUpdate(nowS: number): TgUpdate {
  return {
    update_id: nextUpdate++,
    business_connection: {
      id: BC_ID,
      user: { id: OWNER_ID, first_name: 'Olena' },
      user_chat_id: OWNER_ID,
      date: nowS - 7 * 86400,
      rights: { can_reply: true },
      is_enabled: true,
    },
  }
}

export function customerMessage(chatId: number, name: string, text: string, dateS: number): TgUpdate {
  const id = nextMsg++
  return {
    update_id: nextUpdate++,
    business_message: {
      business_connection_id: BC_ID,
      message_id: id,
      date: dateS,
      chat: { id: chatId, type: 'private', first_name: name },
      from: { id: chatId, first_name: name },
      text,
    },
  }
}

export function botStart(chatId: number, name: string, dateS: number): TgUpdate {
  return {
    update_id: nextUpdate++,
    message: { message_id: nextMsg++, date: dateS, chat: { id: chatId, type: 'private', first_name: name }, from: { id: chatId, first_name: name }, text: `/start c${chatId}` },
  }
}

export interface Shop {
  db: Db
  bot: FakeBotApi
  fanouts: FanoutService
  ingest: IngestOptions
  facts: ShopFacts
  /** Feeds one customer message through the webhook path. */
  feed(m: DayMessage, dateS?: number): IngestResult
  names: Map<number, string>
}

/**
 * Builds the shop as it is in the morning: connection, customers with their history, the
 * order list, stock, and the updates already sent. Cards from the history are closed
 * (handled yesterday), so only the day's messages make cards.
 */
export async function buildShop(fx: DayFixture, facts: ShopFacts, opts: { db?: Db; bot?: FakeBotApi; nowS?: number } = {}): Promise<Shop> {
  const nowS = opts.nowS ?? Math.floor(Date.now() / 1000)
  const db = opts.db ?? openDb(':memory:')
  const bot = opts.bot ?? new FakeBotApi()
  const catalogue: CatalogueItem[] = facts.catalogue
  seedStock(db, catalogue, nowS)
  const answer = makeAnswerer(facts)
  const ingest: IngestOptions = { detectOrder: makeOrderDetector(catalogue), botUsername: 'demo_shop_bot', answer, catalogue }
  handleUpdate(db, connectionUpdate(nowS), ingest)
  const names = new Map<number, string>()
  for (const c of fx.customers) {
    names.set(c.chatId, c.name)
    handleUpdate(db, customerMessage(c.chatId, c.name, c.before ?? 'Hi!', nowS - (c.beforeAgo ?? 7200)), ingest)
    if (c.bot) handleUpdate(db, botStart(c.chatId, c.name, nowS - (c.beforeAgo ?? 7200) + 60), ingest)
  }
  const ins = db.prepare(`INSERT INTO orders (chat_id, item, paid, status, tracking, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
  for (const o of fx.orders) ins.run(o.chatId, o.item, o.paid ? 1 : 0, o.status ?? 'open', o.tracking ?? null, nowS - 3 * 86400, nowS - 3 * 86400)
  db.prepare(`UPDATE cards SET status = 'done'`).run()

  // Updates went out this morning, 5 h before "now"; the day's messages come after them.
  const fanouts = new FanoutService({ db, bot, catalogue, cancelWindowMs: 0, sleep: async () => {}, now: () => (nowS - 5 * 3600) * 1000 })
  for (const said of fx.updates ?? []) {
    const fact = parseFact(said, { catalogue, customers: fanouts.customers() })
    if (!fact) throw new Error(`fixture update is not a fact: ${said}`)
    const f = fanouts.create(fact)
    await fanouts.act(f.id, { action: 'send', clientActionId: `fixture-${f.id}`, shown: shownOf(f) })
    await new Promise((r) => setTimeout(r, 5))
    await fanouts.settle(f.id)
  }
  fanouts.stop()

  let step = fx.messages.length
  const feed = (m: DayMessage, dateS?: number) => {
    const at = dateS ?? nowS - (m.ago ?? 60 * step--)
    return handleUpdate(db, customerMessage(m.chat, names.get(m.chat) ?? `C${m.chat}`, m.text, at), ingest)
  }
  return { db, bot, fanouts, ingest, facts, feed, names }
}
