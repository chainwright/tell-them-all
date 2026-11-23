// Deterministic order detection from chat text (no LLM). It only proposes: every order
// becomes a card, and the seller confirms it with one tap.
import { readFileSync } from 'node:fs'
import type { Db } from './db.ts'
import type { OrderDetector, OrderSignal } from './ingest.ts'
import { splitLine, splitRecipients, reachFor } from './reach.ts'
import type { Channel } from '../shared/types.ts'

export interface CatalogueItem {
  name: string
  aliases: string[]
  /** How many are in stock, as the seller wrote it; null = in stock, count not given. */
  stock?: number | null
  /** As the seller wrote it ("28 EUR"); never computed. */
  price?: string
  /** The item's name in Ukrainian / Russian replies. */
  uk?: string
  ru?: string
}

/** The item's name in the customer's language (the seller's own words; English if she gave none). */
export function localName(catalogue: CatalogueItem[], item: string, lang: 'en' | 'uk' | 'ru'): string {
  const c = catalogue.find((x) => x.name === item)
  return (lang === 'uk' ? c?.uk : lang === 'ru' ? c?.ru : undefined) ?? item
}

export function loadCatalogue(path: string): CatalogueItem[] {
  return JSON.parse(readFileSync(path, 'utf8')) as CatalogueItem[]
}

export function normalize(s: string): string {
  return ` ${s.toLowerCase().replace(/ё/g, 'е').replace(/[’`]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim()} `
}

// Patterns run on normalize()d text: lower case, punctuation turned into spaces, padded with spaces.
const PAID = [
  / (i'?ve |i have |just )?paid /,
  / (sent|transferred) the money /,
  / money (is )?sent /,
  / payment (is )?(sent|done|made) /,
  / (оплатил|оплатила|оплачено|перевел|перевела|отправил деньги|отправила деньги) /,
  / (оплатив|оплатила|сплатив|сплатила|переказав|переказала|оплачено) /,
]
// "not paid yet", "will pay", "оплачу завтра": a promise is not a payment.
const NOT_PAID = [
  / (not|haven't|have not|didn't|did not|havent|didnt) (yet )?(paid|pay)/,
  / (will|i'll|ill|gonna|going to) pay /,
  / (не оплатил|не оплатила|не оплатив|не сплатив|не сплатила|оплачу|заплачу|сплачу|переведу|перекажу) /,
]
const TAKE = [
  / (i'?ll|i will|i'd like to|i want to|ill) (take|buy|order) /,
  / (i'?ll|i will|ill) have /,
  / please (reserve|keep) /,
  / (беру|возьму|закажу|хочу заказать|заберу) /,
  / (беру|візьму|замовлю|хочу замовити|заберу) /,
]

const any = (res: RegExp[], t: string) => res.some((re) => re.test(t))

function findItem(catalogue: CatalogueItem[], text: string): string | null {
  // Longest alias first, so "blue mug" beats "mug".
  const pairs = catalogue.flatMap((c) => c.aliases.map((a) => ({ name: c.name, alias: normalize(a) })))
  pairs.sort((a, b) => b.alias.length - a.alias.length)
  for (const p of pairs) if (text.includes(p.alias)) return p.name
  return null
}

export function makeOrderDetector(catalogue: CatalogueItem[]): OrderDetector {
  return (text: string, recent: string[]): OrderSignal | null => {
    const t = normalize(text)
    const negated = any(NOT_PAID, t)
    const paid = !negated && any(PAID, t)
    const take = any(TAKE, t)
    if (!paid && !take) return null
    // The item is named in this message, or in a recent one when this one is a payment ("paid"
    // after "I'll take…") or points back at it ("I'll take it"). "I'll take a look" is no order.
    let item = findItem(catalogue, t)
    const back = paid || / (it|them|one|ones|this|that|його|її|їх|его|ее|её|их) /.test(t)
    for (let i = recent.length - 1; !item && back && i >= 0; i--) item = findItem(catalogue, normalize(recent[i]))
    if (!item) return null
    return { item, paid }
  }
}

export interface OrderRow {
  id: number
  chatId: number
  customer: string
  item: string
  paid: boolean
  status: string
  channel: Channel
  channelNote: string
}

export function listOrders(db: Db, nowS = Math.floor(Date.now() / 1000)): { orders: OrderRow[]; split: string } {
  const rows = db
    .prepare(
      `SELECT o.id, o.chat_id, c.first_name, o.item, o.paid, o.status FROM orders o JOIN chats c ON c.chat_id = o.chat_id
        WHERE o.status = 'open' ORDER BY o.id`,
    )
    .all() as Array<{ id: number; chat_id: number; first_name: string; item: string; paid: number; status: string }>
  const orders = rows.map((r) => {
    const reach = reachFor(db, r.chat_id, nowS, 'update')
    return {
      id: r.id,
      chatId: r.chat_id,
      customer: r.first_name,
      item: r.item,
      paid: r.paid === 1,
      status: r.status,
      channel: reach.channel,
      channelNote: reach.note,
    }
  })
  const chats = [...new Set(orders.map((o) => o.chatId))]
  return { orders, split: chats.length ? splitLine(splitRecipients(db, chats, nowS)) : 'No open orders' }
}
