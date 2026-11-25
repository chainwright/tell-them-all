// The daily traffic: "is it available?", "do you ship to X?", "when will mine ship?",
// "any news?". Fixed rules, no LLM. A draft is built only from facts the seller gave
// (her catalogue, stock, prices, shipping list, order list, updates she sent). When a fact
// is missing, the card says what is missing and she answers by voice. Nothing is invented:
// no date, price or stock count that is not in her own list.
import { readFileSync } from 'node:fs'
import type { Db } from './db.ts'
import { localName, normalize, type CatalogueItem } from './orders.ts'
import { daysIn, greet, langFor, type Lang } from './lang.ts'
import { messageFor } from './fanout.ts'
import type { Fact } from './facts.ts'
import type { CardKind, FactKind, Topic } from '../shared/types.ts'

export interface ShippingRegion {
  name: string
  /** Words customers use; long ones match as word starts ("німеччин" matches "Німеччину"). */
  aliases: string[]
  /** As the seller wrote it ("12 EUR"). */
  price?: string
  days?: string
  /** The time in Ukrainian / Russian when it is not a plain "3-5 days" (that one is translated). */
  daysUk?: string
  daysRu?: string
  /** Form used after "в" in Ukrainian / Russian ("Німеччину", "Германию"). */
  uk?: string
  ru?: string
}

export interface ShopFacts {
  catalogue: CatalogueItem[]
  shipping: ShippingRegion[]
  /** Places the seller said she does not ship to. */
  noShipping: ShippingRegion[]
}

export function loadShop(path: string, catalogue: CatalogueItem[]): ShopFacts {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as { shipping?: ShippingRegion[]; noShipping?: ShippingRegion[] }
  return { catalogue, shipping: raw.shipping ?? [], noShipping: raw.noShipping ?? [] }
}

/** Copies the catalogue's stock into the database once; later updates ("sold out") win. */
export function seedStock(db: Db, catalogue: CatalogueItem[], nowS = Math.floor(Date.now() / 1000)): void {
  const ins = db.prepare(`INSERT OR IGNORE INTO stock (item, available, count, source, updated_at) VALUES (?, ?, ?, 'catalogue', ?)`)
  for (const c of catalogue) {
    if (c.stock === undefined) continue
    ins.run(c.name, c.stock === null || c.stock > 0 ? 1 : 0, c.stock, nowS)
  }
}

/** A sent "sold out" / "back, 4 left" update changes the stock sheet. */
export function applyStockFact(db: Db, kind: FactKind, item: string | undefined, count: number | undefined, nowS: number): void {
  if (!item || (kind !== 'sold_out' && kind !== 'back')) return
  db.prepare(
    `INSERT INTO stock (item, available, count, source, updated_at) VALUES (?, ?, ?, 'update', ?)
     ON CONFLICT(item) DO UPDATE SET available = excluded.available, count = excluded.count, source = 'update', updated_at = excluded.updated_at`,
  ).run(item, kind === 'back' ? 1 : 0, kind === 'back' ? (count ?? null) : 0, nowS)
}

export interface Triage {
  /** 'ack' = "thanks!", "ok": no card. */
  kind: Extract<CardKind, 'answer' | 'ask_again' | 'exception'> | 'ack'
  topic: Topic
  draft: string
  factLine?: string
  missing?: string
  toldText?: string
  toldAt?: number
}

export type Answerer = (db: Db, chatId: number, firstName: string, text: string, recent: string[], nowS: number) => Triage

const any = (res: RegExp[], t: string) => res.some((re) => re.test(t))

// Patterns run on normalize()d text: lower case, no punctuation, padded with spaces.
const STATUS = [
  / (has|did|is|was) (mine|my order|my parcel|my package|it|my \p{L}+( \p{L}+)?) (shipped|been shipped|ship|gone out|been sent|sent|on its way|posted|dispatched|been posted)/u,
  / where('s| is| are) (mine|my) /,
  / when (will|does|do|is|are|can) (mine|my|it|they|you send (it|mine|my)) /,
  / when (will|do) you (ship|send|post) (it|mine|my|them) /,
  / any (news|update|updates)( on| about)? /,
  / tracking /,
  / status of my /,
  / (коли|когда) (\p{L}+ )?(відправите|відправиш|отправите|отправишь|прийде|придет|буде|будет|відправлення|отправка|відправка) /u,
  / (де|где) (моє|мій|мой|моя|мое|мою) /,
  / (є|есть) (якісь |какие )?(новини|новости) /,
  / (какие|які) (новости|новини) /,
  / (вже|уже) (відправили|отправили)/,
  / (трек|трекінг|трекинг) /,
]
// "My mug arrived broken", "the tracking link doesn't work": a problem goes to her, never an automatic answer.
const PROBLEM = [
  / (doesn'?t|does not|don'?t|isn'?t|is not|not) (work|working|arrive|arrived|open|load) /,
  / (broken|broke|damaged|cracked|wrong|missing|lost|refund|return|complaint) /,
  / (не працює|не працюе|не работает|не прийшло|не пришло|не прийшла|не пришла|розбит\p{L}*|разбит\p{L}*|пошкоджен\p{L}*|поврежден\p{L}*|повернення|возврат) /u,
]
// "is it still available?": an item from an earlier message is used only when this one points back at it.
export const POINTS_BACK = / (it|its|them|they|one|ones|this|that|these|those|він|вона|воно|його|її|їх|он|она|оно|его|ее|её|их) /

const SHIPPING = [
  / (ship|ships|shipping|deliver|delivers|delivery|send|post|postage|mail) (\p{L}+ ){0,2}(to|into|within|abroad) /u,
  / (ship|ships|shipping|deliver|delivers|delivery|send|post|postage|mail) (it |them |this |that |a parcel |parcels )?in /,
  / (ship|deliver|send) (internationally|abroad|worldwide|overseas) /,
  / how much (is |for |does )?(it )?(the )?(shipping|delivery|postage)/,
  / how much to /,
  // Every case of "доставка" ("з доставкою", "с доставкой", "про доставку") and "пересилка".
  / (доставк\p{L}*|пересилк\p{L}*|пересылк\p{L}*|доставляете|доставляєте|доставите|відправляєте|отправляете|надсилаєте|шлете|відправка в|отправка в|відправка до) /u,
]
const STOCK = [
  / (available|in stock|any left|left|still have|do you have|have any|got any|is there|are there|have you got|still there|sold out|back in stock|restock) /,
  / (є|ще є|є ще|в наявності|наявності|залишилась|залишилось|залишилися|лишилась|есть|в наличии|осталась|осталось|остались|продали|продана|продано) /,
]
const PRICE = [
  / (how much|price|prices|cost|costs|what do you charge) /,
  / (скільки коштує|скільки коштують|скільки буде|ціна|ціну|вартість|сколько стоит|сколько стоят|сколько будет|цена|цену|стоимость|почем) /,
]
const ACK_WORDS = new Set(
  (
    'thanks thank you thx ty ok okay k great cool perfect super awesome got it nice lovely wonderful so much very a lot again ' +
    'many brilliant amazing excellent good noted sure fine yes yay oh wow ' +
    'дякую дуже вам тобі спасибо спасибі спс большое добре ок хорошо супер чудово отлично відмінно зрозуміло понятно ясно гаразд класно круто ага'
  ).split(' '),
)
const ACK_CORE = /^ (thanks|thank|thx|ty|ok|okay|k|great|cool|perfect|super|awesome|got|nice|lovely|wonderful|brilliant|amazing|excellent|good|noted|sure|fine|yay|wow|дякую|спасибо|спасибі|спс|добре|ок|хорошо|супер|чудово|отлично|відмінно|зрозуміло|понятно|ясно|гаразд|класно|круто|ага)/

function isAck(t: string): boolean {
  const words = t.trim().split(' ').filter(Boolean)
  if (words.length === 0) return true // emoji or a sticker caption only
  return words.length <= 6 && words.every((w) => ACK_WORDS.has(w)) && ACK_CORE.test(t)
}

function findItem(catalogue: CatalogueItem[], t: string): CatalogueItem | undefined {
  const pairs = catalogue.flatMap((c) => c.aliases.map((a) => ({ c, alias: normalize(a) })))
  pairs.sort((a, b) => b.alias.length - a.alias.length)
  return pairs.find((p) => t.includes(p.alias))?.c
}

function aliasHit(t: string, alias: string): boolean {
  const a = normalize(alias).trim()
  // Short aliases ("uk", "de") as whole words; longer ones as word starts, for Cyrillic case endings.
  return a.length <= 3 ? t.includes(` ${a} `) : t.includes(` ${a}`)
}

function findRegion(list: ShippingRegion[], t: string): ShippingRegion | undefined {
  return list.find((r) => [r.name, ...r.aliases].some((a) => aliasHit(t, a)))
}

const NOT_PLACES = new Set(['it', 'them', 'me', 'you', 'my', 'the', 'a', 'this', 'that', 'there', 'here', 'home', 'mine', 'us'])

// A place as written: capitalised words taken together ("New Zealand", "Нью-Йорк"), else one word.
// Any letters, so "Kraków" stays whole. Case matters here, so it is matched apart from the words before it.
const PLACE = /(\p{Lu}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*){0,2}|\p{L}[\p{L}'’-]+)/uy
const BEFORE_PLACE = [
  /(?<![\p{L}])(?:ship|ships|shipping|deliver|delivers|delivery|send|post|postage|mail|much)\s+(?:it\s+|them\s+)?(?:to|in)\s+(?:the\s+)?/giu,
  /(?:доставк\p{L}*|доставля\p{L}*|відправля\p{L}*|отправля\p{L}*|пересилк\p{L}*|пересылк\p{L}*|надсила\p{L}*|відправк\p{L}*|отправк\p{L}*)(?:\s+\p{L}+)?\s+(?:в|у|до|во)\s+/giu,
]

/** The place the customer named ("ship to Norway" -> "Norway"), for an honest "not in your list". */
function namedPlace(raw: string): string | undefined {
  for (const before of BEFORE_PLACE) {
    before.lastIndex = 0
    const m = before.exec(raw)
    if (!m) continue
    PLACE.lastIndex = m.index + m[0].length
    const p = PLACE.exec(raw)?.[1]
    if (p && !NOT_PLACES.has(p.toLowerCase())) return p[0].toUpperCase() + p.slice(1)
  }
  return undefined
}

function itemName(c: CatalogueItem, lang: Lang): string {
  return (lang === 'uk' ? c.uk : lang === 'ru' ? c.ru : undefined) ?? c.name
}
function regionName(r: ShippingRegion, lang: Lang): string {
  return (lang === 'uk' ? r.uk : lang === 'ru' ? r.ru : undefined) ?? r.name
}


interface StockRow {
  available: number
  count: number | null
}

function stockOf(db: Db, item: string): StockRow | undefined {
  return db.prepare(`SELECT available, count FROM stock WHERE item = ?`).get(item) as unknown as StockRow | undefined
}

interface Told {
  text: string
  at: number
  kind: FactKind
  fact: Fact
}

const TOLD_WINDOW_S = 14 * 24 * 3600

/** The last update this customer actually got from a fan-out (sent, within 14 days). */
export function lastTold(db: Db, chatId: number, nowS: number): Told | undefined {
  const row = db
    .prepare(
      `SELECT r.text, r.sent_at, f.kind, f.fact FROM fanout_recipients r JOIN fanouts f ON f.id = r.fanout_id
        WHERE r.chat_id = ? AND r.status = 'sent' AND r.sent_at >= ? ORDER BY r.sent_at DESC LIMIT 1`,
    )
    .get(chatId, (nowS - TOLD_WINDOW_S) * 1000) as { text: string; sent_at: number; kind: FactKind; fact: string } | undefined
  if (!row) return undefined
  return { text: row.text, at: Math.floor(row.sent_at / 1000), kind: row.kind, fact: JSON.parse(row.fact) as Fact }
}

/** The latest delay update with a day ("orders ship Monday") the seller sent to anyone. */
function lastDelay(db: Db, nowS: number): Fact | undefined {
  const row = db
    .prepare(
      `SELECT fact FROM fanouts WHERE kind = 'delay' AND status = 'sent' AND finished_at >= ? ORDER BY finished_at DESC LIMIT 1`,
    )
    .get((nowS - TOLD_WINDOW_S) * 1000) as { fact: string } | undefined
  const f = row ? (JSON.parse(row.fact) as Fact) : undefined
  return f?.when ? f : undefined
}

function list(items: string[]): string {
  const u = [...new Set(items)]
  return u.length <= 1 ? (u[0] ?? 'order') : `${u.slice(0, -1).join(', ')} and ${u[u.length - 1]}`
}

export function makeAnswerer(shop: ShopFacts): Answerer {
  return (db, chatId, name, text, recent, nowS) => {
    const t = normalize(text)
    const lang = langFor(db, chatId, [text, ...recent].join(' '))
    const hi = greet(lang, name)
    const exception = (topic: Topic, missing: string): Triage => ({ kind: 'exception', topic, draft: '', missing })

    if (isAck(t)) return { kind: 'ack', topic: 'other', draft: '' }
    if (any(PROBLEM, t)) return exception('other', 'Not in your list')

    // ---- "where is my order?" ----
    if (any(STATUS, t)) {
      const orders = db
        .prepare(`SELECT item, paid, status, tracking, updated_at FROM orders WHERE chat_id = ? ORDER BY id DESC`)
        .all(chatId) as Array<{ item: string; paid: number; status: string; tracking: string | null; updated_at: number }>
      const told = lastTold(db, chatId, nowS)
      const shipped = orders.filter((o) => o.status === 'shipped')
      const open = orders.filter((o) => o.status === 'open')
      const track = shipped.map((o) => o.tracking).filter((x): x is string => Boolean(x))
      const shippedText = () => {
        const tr = track.length ? ` Tracking: ${track.join(', ')}.` : ''
        if (lang === 'uk') return `${hi} Так, ваше замовлення вже відправлено.${tr}`
        if (lang === 'ru') return `${hi} Да, ваш заказ уже отправлен.${tr}`
        return `${hi} yes - your ${list(shipped.map((o) => o.item))} shipped.${tr}`
      }
      if (told) {
        // Shipped since she was told something else: the updated answer, not the old one.
        const newer = told.kind !== 'shipped' && shipped.some((o) => o.updated_at > told.at) && open.length === 0
        return {
          kind: 'ask_again',
          topic: 'status',
          draft: newer ? shippedText() : told.text,
          toldText: told.text,
          toldAt: told.at,
          ...(newer ? { factLine: `Your list: ${list(shipped.map((o) => o.item))} - shipped since` } : {}),
        }
      }
      if (orders.length === 0) return exception('status', `No order from ${name} on your list`)
      if (open.length === 0) {
        return {
          kind: 'answer',
          topic: 'status',
          draft: shippedText(),
          factLine: `Your list: ${list(shipped.map((o) => o.item))} - shipped${track.length ? ` · ${track.join(', ')}` : ''}`,
        }
      }
      const items = open.map((o) => o.item)
      if (open.some((o) => !o.paid)) return exception('status', `${list(items)}: not paid yet, no ship date`)
      const delay = lastDelay(db, nowS)
      if (delay) {
        return {
          kind: 'answer',
          topic: 'status',
          draft: messageFor(delay, name, lang, items, [], (x) => localName(shop.catalogue, x, lang)),
          factLine: `Your update: "${delay.heard}"`,
        }
      }
      return exception('status', `No ship date for ${list(items)} yet`)
    }

    // ---- "do you ship to Germany?" ----
    if (any(SHIPPING, t)) {
      const no = findRegion(shop.noShipping, t)
      if (no) {
        const r = regionName(no, lang)
        const draft =
          lang === 'uk' ? `${hi} На жаль, в ${r} поки не відправляємо.`
          : lang === 'ru' ? `${hi} К сожалению, в ${r} пока не отправляем.`
          : `${hi} sorry - we don't ship to ${r} at the moment.`
        return { kind: 'answer', topic: 'shipping', draft, factLine: `Your list: no shipping to ${no.name}` }
      }
      const reg = findRegion(shop.shipping, t)
      if (!reg) {
        const place = namedPlace(text)
        return exception('shipping', place ? `${place} is not in your shipping list` : 'Where to? No place named')
      }
      const r = regionName(reg, lang)
      const days = reg.days ? daysIn(reg.days, lang, { uk: reg.daysUk, ru: reg.daysRu }) : undefined
      // A time she wrote only in English is not put into a Ukrainian / Russian reply: she answers.
      if (reg.days && !days) return exception('shipping', `${reg.name}: the time is only in English in your list ("${reg.days}")`)
      const extra = [reg.price, days].filter(Boolean).join(', ')
      const draft =
        lang === 'uk' ? `${hi} Так, відправляємо в ${r}${extra ? `: ${extra}` : ''}.`
        : lang === 'ru' ? `${hi} Да, отправляем в ${r}${extra ? `: ${extra}` : ''}.`
        : `${hi} yes, we ship to ${r}${extra ? `: ${extra}` : ''}.`
      const listed = [reg.price, reg.days].filter(Boolean).join(', ')
      return { kind: 'answer', topic: 'shipping', draft, factLine: `Your rates: ${reg.name}${listed ? ` - ${listed}` : ''}` }
    }

    // ---- "is the blue mug available?" / "how much is it?" ----
    const askStock = any(STOCK, t)
    const askPrice = any(PRICE, t)
    if (askStock || askPrice) {
      let item = findItem(shop.catalogue, t)
      for (let i = recent.length - 1; !item && POINTS_BACK.test(t) && i >= 0; i--) item = findItem(shop.catalogue, normalize(recent[i]))
      const topic: Topic = askStock ? 'stock' : 'price'
      if (!item) {
        // "do you have a discount?" with no item in sight is not a stock question we can answer.
        return exception(topic, 'Which item? Not clear from the chat')
      }
      const n = itemName(item, lang)
      const stock = askStock ? stockOf(db, item.name) : undefined
      if (askStock && !stock) return exception('stock', `No stock count for ${item.name} in your list`)
      if (askPrice && !askStock && !item.price) return exception('price', `No price for ${item.name} in your list`)
      const price = askPrice && item.price ? item.price : undefined
      const priceTail = price ? (lang === 'uk' ? ` Ціна: ${price}.` : lang === 'ru' ? ` Цена: ${price}.` : ` It's ${price}.`) : ''
      const lines: string[] = []
      let draft: string
      if (stock && !stock.available) {
        draft =
          lang === 'uk' ? `${hi} На жаль, зараз немає в наявності: ${n}. Написати, коли знову буде?`
          : lang === 'ru' ? `${hi} К сожалению, сейчас нет в наличии: ${n}. Написать, когда снова будет?`
          : `${hi} sorry - the ${n} is sold out right now. Shall I tell you when it's back?`
        lines.push('sold out')
      } else if (stock) {
        const c = stock.count
        draft =
          lang === 'uk' ? `${hi} Так, ${n} є${c ? `, залишилось ${c}` : ''}.${priceTail} Відкласти для вас?`
          : lang === 'ru' ? `${hi} Да, ${n} есть${c ? `, осталось ${c}` : ''}.${priceTail} Отложить для вас?`
          : `${hi} yes, the ${n} is in stock${c ? ` - ${c} left` : ''}.${priceTail} Shall I keep one for you?`
        lines.push(c ? `${c} left` : 'in stock')
        if (price) lines.push(price)
      } else {
        draft =
          lang === 'uk' ? `${hi} ${n[0].toUpperCase()}${n.slice(1)} коштує ${price}.`
          : lang === 'ru' ? `${hi} ${n[0].toUpperCase()}${n.slice(1)} стоит ${price}.`
          : `${hi} the ${n} is ${price}.`
        lines.push(price ?? '')
      }
      if (askStock && askPrice && !item.price && stock?.available) lines.push('no price in your list')
      return { kind: 'answer', topic, draft, factLine: `Your list: ${item.name} - ${lines.join(' · ')}` }
    }

    return exception('other', 'Not in your list')
  }
}

/** Every number in a draft must come from the seller's facts (list row or a sent update). */
export function inventedNumbers(draft: string, facts: string[]): string[] {
  const known = new Set(facts.join(' ').match(/\d+/g) ?? [])
  return (draft.match(/\d+/g) ?? []).filter((n) => !known.has(n))
}
