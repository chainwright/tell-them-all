// One fact -> the right list of people -> one exact message each. The seller reviews all of
// them, taps Send, has 5 s to cancel, and from then on the server finishes the job by
// itself: a WebView that reloads or a phone that locks does not stop it.
import type { Db } from './db.ts'
import type { BotApi } from './telegram/botApi.ts'
import { TelegramApiError } from './telegram/botApi.ts'
import { reachFor, splitLine } from './reach.ts'
import { localName, normalize, type CatalogueItem } from './orders.ts'
import type { Customer, Fact } from './facts.ts'
import { greet, langFor, soldOutWord, type Lang } from './lang.ts'
import { applyStockFact } from './answers.ts'
import type {
  Channel,
  Fanout,
  FanoutActionRequest,
  FanoutActionResponse,
  FanoutRecipient,
  FanoutStatus,
  FactKind,
  RecipientStatus,
} from '../shared/types.ts'

export const CANCEL_WINDOW_MS = 5000
const ASK_WINDOW_S = 14 * 24 * 3600
const MAX_429_RETRIES = 5

// "has mine shipped?", "where is my order", "коли відправите?"
const ASKED_ABOUT_ORDER =
  / (has|did|is) (mine|my order|my parcel|it|my \w+) (shipped|ship|gone out|sent|on its way)| where('s| is) my (order|parcel|package|\w+)| when (will|does|do|is) (mine|my order|it|my \w+) | any news | (коли|когда) (відправите|відправлення|отправите|будет|буде)| (де|где) (моє|мій|мой|моя) /

const WHEN: Record<Lang, Record<string, string>> = {
  en: {},
  uk: {
    Monday: 'в понеділок', Tuesday: 'у вівторок', Wednesday: 'в середу', Thursday: 'в четвер', Friday: "у п'ятницю",
    Saturday: 'в суботу', Sunday: 'в неділю', tomorrow: 'завтра', 'next week': 'наступного тижня', 'at the weekend': 'на вихідних',
  },
  ru: {
    Monday: 'в понедельник', Tuesday: 'во вторник', Wednesday: 'в среду', Thursday: 'в четверг', Friday: 'в пятницу',
    Saturday: 'в субботу', Sunday: 'в воскресенье', tomorrow: 'завтра', 'next week': 'на следующей неделе', 'at the weekend': 'на выходных',
  },
}

function list(items: string[]): string {
  const u = [...new Set(items)]
  return u.length <= 1 ? (u[0] ?? 'order') : `${u.slice(0, -1).join(', ')} and ${u[u.length - 1]}`
}

const cap = (x: string) => (x ? x[0].toUpperCase() + x.slice(1) : x)

/**
 * The exact message one person gets. Deterministic: same fact, same words. Every word is in the
 * customer's language: items by the seller's own Ukrainian / Russian names (`names`), the
 * tracking label too. The reason ("the kiln broke") is said only in English, where she said it.
 */
export function messageFor(fact: Fact, name: string, lang: Lang, items: string[], tracking: string[], names: (item: string) => string = (x) => x): string {
  const hi = greet(lang, name)
  const local = items.map(names)
  const what = items.length ? `your ${list(local)}` : 'your order'
  const trackLabel = lang === 'en' ? 'Tracking' : 'Трек-номер'
  const track = tracking.length ? ` ${trackLabel}: ${[...new Set(tracking)].join(', ')}.` : ''
  const whenEn = fact.when ? (/^[A-Z]/.test(fact.when) ? `on ${fact.when}` : fact.when) : ''
  const whenL = fact.when ? (WHEN[lang][fact.when] ?? fact.when) : ''
  const thing = fact.item ? names(fact.item) : ''
  const these = local.length ? ` (${list(local).replace(' and ', lang === 'uk' ? ' і ' : ' и ')})` : ''
  switch (fact.kind) {
    case 'shipped':
      if (lang === 'uk') return `${hi} Ваше замовлення${these} сьогодні відправлено.${track}`
      if (lang === 'ru') return `${hi} Ваш заказ${these} сегодня отправлен.${track}`
      return `${hi} ${what} shipped today!${track}`
    case 'delay': {
      if (lang === 'uk') return whenL ? `${hi} Вибачте, замовлення відправлю ${whenL}.` : `${hi} Вибачте, відправка трохи затримується. Напишу, щойно відправлю.`
      if (lang === 'ru') return whenL ? `${hi} Извините, заказ отправлю ${whenL}.` : `${hi} Извините, отправка немного задерживается. Напишу, как только отправлю.`
      const why = fact.reason ? `${fact.reason}, so ` : ''
      const subject = items.length ? what : 'orders'
      const verb = items.length ? 'ships' : 'ship'
      return whenEn
        ? `${hi} sorry - ${why}${subject} ${verb} ${whenEn}.`
        : `${hi} sorry - ${why}${subject} ${items.length ? 'is' : 'are'} a little delayed. I'll write as soon as it ships.`
    }
    case 'sold_out':
      if (lang === 'uk') return `${hi} На жаль, ${thing} вже ${soldOutWord(thing, 'uk')}. Написати, коли знову буде?`
      if (lang === 'ru') return `${hi} К сожалению, ${thing} уже ${soldOutWord(thing, 'ru')}. Написать, когда снова будет?`
      return `${hi} sorry - the ${thing} is sold out. Shall I tell you when it's back?`
    case 'back': {
      if (lang === 'uk') return `${hi} ${cap(thing)} знову в наявності${fact.count ? ` (залишилось ${fact.count})` : ''}. Відкласти для вас?`
      if (lang === 'ru') return `${hi} ${cap(thing)} снова в наличии${fact.count ? ` (осталось ${fact.count})` : ''}. Отложить для вас?`
      return `${hi} the ${thing} is back in stock${fact.count ? ` (${fact.count} left)` : ''}. Shall I keep one for you?`
    }
    case 'pickup_closed':
      if (lang === 'uk') return `${hi} Вибачте, сьогодні самовивозу не буде. Ваше замовлення чекає на вас.`
      if (lang === 'ru') return `${hi} Извините, сегодня самовывоза не будет. Ваш заказ вас ждёт.`
      return `${hi} sorry - pickup is closed today. ${items.length ? `Your ${list(local)} will wait for you.` : 'Your order will wait for you.'}`
  }
}

/** Which orders a shipped / delay fact is about, by item ("the blue mugs shipped", "except the blue mug"). */
function itemFilter(fact: Fact): (item: string) => boolean {
  const only = fact.onlyItems ?? []
  const except = fact.exceptItems ?? []
  return (item) => (only.length === 0 || only.includes(item)) && !except.includes(item)
}

interface Pick {
  chatId: number
  name: string
  why: 'bought' | 'asked'
  items: string[]
  tracking: string[]
}

export interface FanoutDeps {
  db: Db
  bot: BotApi
  catalogue: CatalogueItem[]
  /** Milliseconds; injectable for tests. */
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  cancelWindowMs?: number
  log?: (line: string) => void
  /** Called after an update went out (facts changed: open questions are answered again). */
  onSent?: () => void
}

interface FanoutRow {
  id: number
  kind: FactKind
  heard: string
  fact: string
  headline: string
  arithmetic: string
  status: FanoutStatus
  send_at: number | null
  accepted_at: number | null
  finished_at: number | null
  created_at: number
}

interface RecipientRow {
  chat_id: number
  name: string
  channel: Channel
  note: string
  text: string
  why: 'bought' | 'asked'
  skip: number
  status: RecipientStatus
  error: string | null
}

export class FanoutService {
  private readonly db: Db
  private readonly bot: BotApi
  private readonly catalogue: CatalogueItem[]
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly windowMs: number
  private readonly log: (line: string) => void
  private readonly onSent: () => void
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>()
  private readonly running = new Map<number, Promise<void>>()
  private stopped = false

  constructor(d: FanoutDeps) {
    this.db = d.db
    this.bot = d.bot
    this.catalogue = d.catalogue
    this.now = d.now ?? Date.now
    this.sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
    this.windowMs = d.cancelWindowMs ?? CANCEL_WINDOW_MS
    this.log = d.log ?? (() => {})
    this.onSent = d.onSent ?? (() => {})
  }

  /** People the seller can name: everyone with an open order or a recent message. */
  customers(): Customer[] {
    const since = Math.floor(this.now() / 1000) - ASK_WINDOW_S
    return this.db
      .prepare(
        `SELECT chat_id AS chatId, first_name AS name FROM chats c
          WHERE EXISTS (SELECT 1 FROM orders o WHERE o.chat_id = c.chat_id AND o.status = 'open')
             OR EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = c.chat_id AND m.direction = 'in' AND m.date >= ?)
          ORDER BY chat_id`,
      )
      .all(since) as unknown as Customer[]
  }

  private openOrders(): Array<{ chat_id: number; first_name: string; item: string; paid: number; tracking: string | null }> {
    return this.db
      .prepare(
        `SELECT o.chat_id, c.first_name, o.item, o.paid, o.tracking FROM orders o JOIN chats c ON c.chat_id = o.chat_id
          WHERE o.status = 'open' ORDER BY o.id`,
      )
      .all() as Array<{ chat_id: number; first_name: string; item: string; paid: number; tracking: string | null }>
  }

  /** Chats whose recent incoming messages match `test`, oldest question first. */
  private askers(test: (normalizedText: string) => boolean): Array<{ chatId: number; name: string }> {
    const since = Math.floor(this.now() / 1000) - ASK_WINDOW_S
    const rows = this.db
      .prepare(
        `SELECT m.chat_id, c.first_name, m.text FROM messages m JOIN chats c ON c.chat_id = m.chat_id
          WHERE m.direction = 'in' AND m.date >= ? ORDER BY m.date, m.id`,
      )
      .all(since) as Array<{ chat_id: number; first_name: string; text: string }>
    const seen = new Set<number>()
    const out: Array<{ chatId: number; name: string }> = []
    for (const r of rows) {
      if (seen.has(r.chat_id) || !test(normalize(r.text))) continue
      seen.add(r.chat_id)
      out.push({ chatId: r.chat_id, name: r.first_name })
    }
    return out
  }

  /** The customer's last few messages, to answer in their language. */
  private recentIncoming(chatId: number): string {
    const rows = this.db
      .prepare(`SELECT text FROM messages WHERE chat_id = ? AND direction = 'in' ORDER BY date DESC, id DESC LIMIT 5`)
      .all(chatId) as Array<{ text: string }>
    return rows.map((r) => r.text).join(' ')
  }

  /** Who this fact is for, plus the people left out on purpose (named, so nobody vanishes). */
  private pick(fact: Fact): { picks: Pick[]; headline: string; arithmetic: string } {
    const byChat = new Map<number, Pick>()
    const add = (chatId: number, name: string, why: 'bought' | 'asked', item?: string, tracking?: string | null) => {
      const p = byChat.get(chatId) ?? { chatId, name, why, items: [], tracking: [] }
      if (item) p.items.push(item)
      if (tracking) p.tracking.push(tracking)
      if (why === 'bought') p.why = 'bought'
      byChat.set(chatId, p)
    }
    const unsure = new Set(fact.unsure ?? [])
    const narrowed = fact.narrowed ?? fact.only.length > 0
    const narrow = (id: number) => (unsure.has(id) || !narrowed || fact.only.includes(id)) && !fact.except.includes(id)
    let headline = ''
    let arithmetic = ''
    // An item said with "shipped" / "ships Monday" narrows the orders like a name does.
    const itemOk = itemFilter(fact)
    const scoped = fact.kind === 'shipped' || fact.kind === 'delay'
    const named = this.openOrders().filter((o) => narrow(o.chat_id))
    const orders = scoped ? named.filter((o) => itemOk(o.item)) : named
    const onlyItems = scoped ? (fact.onlyItems ?? []) : []
    const exceptItems = scoped ? (fact.exceptItems ?? []) : []
    const of = onlyItems.length ? `${list(onlyItems)} ` : ''
    /** Named on the card, so the seller sees what the item left out: "other items not included: 7", "left out: blue mug (2)". */
    const leftOut = (pool: typeof named) => {
      const parts: string[] = []
      const others = pool.filter((o) => onlyItems.length && !onlyItems.includes(o.item)).length
      if (others) parts.push(`other items not included: ${others}`)
      const ex = exceptItems.map((i) => ({ i, n: pool.filter((o) => o.item === i).length })).filter((x) => x.n)
      if (ex.length) parts.push(`left out: ${ex.map((x) => `${x.i} (${x.n})`).join(', ')}`)
      return parts.length ? ` · ${parts.join(' · ')}` : ''
    }

    if (fact.kind === 'shipped' || fact.kind === 'pickup_closed') {
      const ready = fact.kind === 'shipped' ? orders.filter((o) => o.paid) : orders
      const unpaid = fact.kind === 'shipped' ? orders.filter((o) => !o.paid) : []
      for (const o of ready) add(o.chat_id, o.first_name, 'bought', o.item, o.tracking)
      const people = byChat.size
      const n = ready.length
      headline = fact.kind === 'shipped' ? `Shipped today: ${n} paid ${of}order${n === 1 ? '' : 's'}` : `Pickup closed today: ${n} order${n === 1 ? '' : 's'}`
      arithmetic = `${people} bought = ${people}${leftOut(named.filter((o) => o.paid))}`
      if (unpaid.length) {
        const names = [...new Set(unpaid.map((o) => o.first_name))]
        arithmetic += ` · not paid, left out: ${names.join(', ')}`
      }
    } else if (fact.kind === 'delay') {
      for (const o of orders) add(o.chat_id, o.first_name, 'bought', o.item, null)
      const bought = byChat.size
      // People who only asked have no order, so no item: with "blue mugs ship Monday" they are not guessed in.
      if (!onlyItems.length) for (const a of this.askers((t) => ASKED_ABOUT_ORDER.test(t))) if (!byChat.has(a.chatId) && narrow(a.chatId)) add(a.chatId, a.name, 'asked')
      const asked = byChat.size - bought
      const n = orders.length
      headline = fact.when ? `Ships ${fact.when}: ${onlyItems.length ? n : bought} ${of}order${(onlyItems.length ? n : bought) === 1 ? '' : 's'}` : `Delayed: ${onlyItems.length ? n : bought} ${of}order${(onlyItems.length ? n : bought) === 1 ? '' : 's'}`
      arithmetic = (asked ? `${bought} bought + ${asked} asked = ${bought + asked}` : `${bought} bought = ${bought}`) + leftOut(named)
    } else {
      const item = this.catalogue.find((c) => c.name === fact.item)
      const aliases = (item?.aliases ?? [fact.item ?? '']).map((a) => normalize(a))
      const hasOrder = new Set(orders.filter((o) => o.item === fact.item).map((o) => o.chat_id))
      for (const a of this.askers((t) => aliases.some((al) => t.includes(al)))) {
        if (!hasOrder.has(a.chatId) && narrow(a.chatId)) add(a.chatId, a.name, 'asked')
      }
      const picks = [...byChat.values()]
      const limited = fact.kind === 'back' && fact.count ? picks.slice(0, fact.count) : picks
      byChat.clear()
      for (const p of limited) byChat.set(p.chatId, p)
      headline = fact.kind === 'back' ? `Back in stock: ${fact.item}${fact.count ? ` (${fact.count} left)` : ''}` : `Sold out: ${fact.item}`
      arithmetic = `${byChat.size} asked = ${byChat.size}${limited.length < picks.length ? ` · first ${limited.length} of ${picks.length}` : ''}`
    }
    return { picks: [...byChat.values()], headline, arithmetic }
  }

  /** Builds a draft update from a parsed fact. Nothing is sent. */
  create(fact: Fact): Fanout {
    const nowMs = this.now()
    const nowS = Math.floor(nowMs / 1000)
    const { picks, headline, arithmetic } = this.pick(fact)
    // The same update said again replaces its unsent draft: one row on the list, not one per try.
    for (const d of this.db.prepare(`SELECT id FROM fanouts WHERE status = 'draft' AND kind = ? AND fact = ?`).all(fact.kind, JSON.stringify(fact)) as Array<{ id: number }>) {
      this.db.prepare(`UPDATE fanouts SET status = 'cancelled', updated_at = ? WHERE id = ?`).run(nowMs, d.id)
      this.db.prepare(`UPDATE fanout_recipients SET status = 'cancelled' WHERE fanout_id = ? AND status = 'pending'`).run(d.id)
    }
    const r = this.db
      .prepare(
        `INSERT INTO fanouts (kind, heard, fact, headline, arithmetic, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?)`,
      )
      .run(fact.kind, fact.heard, JSON.stringify(fact), headline, arithmetic, nowMs, nowMs)
    const id = Number(r.lastInsertRowid)
    const ins = this.db.prepare(
      `INSERT INTO fanout_recipients (fanout_id, pos, chat_id, name, channel, note, text, why, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    // Reachable first (chat, then bot), then the ones we can't message, so the preview starts with real sends.
    const reach = picks.map((p) => ({ p, r: reachFor(this.db, p.chatId, nowS, 'update') }))
    const order: Record<Channel, number> = { chat: 0, bot: 1, phone: 2 }
    reach.sort((a, b) => order[a.r.channel] - order[b.r.channel])
    const unsure = new Set(fact.unsure ?? [])
    const sameName = (name: string) => picks.filter((x) => x.name.toLowerCase() === name.toLowerCase()).length
    const skipIns = this.db.prepare(`UPDATE fanout_recipients SET skip = 1 WHERE fanout_id = ? AND chat_id = ?`)
    reach.forEach(({ p, r: rr }, i) => {
      const lang = langFor(this.db, p.chatId, this.recentIncoming(p.chatId))
      const text = messageFor(fact, p.name, lang, p.items, p.tracking, (x) => localName(this.catalogue, x, lang))
      const n = sameName(p.name)
      const note = unsure.has(p.chatId) ? `${n > 1 ? `${n} customers called ${p.name}` : `more than one ${p.name}`} - tap if this one` : rr.note
      ins.run(id, i, p.chatId, p.name, rr.channel, note, text, p.why, rr.channel === 'phone' ? 'not_sent' : 'pending')
      if (unsure.has(p.chatId)) skipIns.run(id, p.chatId)
    })
    this.log(`fanout ${id} ${fact.kind}: ${picks.length} people`)
    return this.get(id)!
  }

  /** Facts behind open drafts changed (a tracking number came in): their messages are written again. */
  rebuildDrafts(): void {
    const rows = this.db.prepare(`SELECT id, fact FROM fanouts WHERE status IN ('draft','later')`).all() as Array<{ id: number; fact: string }>
    const upd = this.db.prepare(`UPDATE fanout_recipients SET text = ? WHERE fanout_id = ? AND chat_id = ?`)
    for (const r of rows) {
      const fact = JSON.parse(r.fact) as Fact
      const { picks } = this.pick(fact)
      for (const p of picks) {
        const lang = langFor(this.db, p.chatId, this.recentIncoming(p.chatId))
        upd.run(messageFor(fact, p.name, lang, p.items, p.tracking, (x) => localName(this.catalogue, x, lang)), r.id, p.chatId)
      }
    }
  }

  get(id: number): Fanout | undefined {
    const row = this.db.prepare(`SELECT * FROM fanouts WHERE id = ?`).get(id) as unknown as FanoutRow | undefined
    if (!row) return undefined
    const recs = this.db
      .prepare(`SELECT chat_id, name, channel, note, text, why, skip, status, error FROM fanout_recipients WHERE fanout_id = ? ORDER BY pos`)
      .all(id) as unknown as RecipientRow[]
    const recipients: FanoutRecipient[] = recs.map((r) => ({
      chatId: r.chat_id,
      name: r.name,
      channel: r.channel,
      note: r.note,
      text: r.text,
      why: r.why,
      skip: r.skip === 1,
      status: r.status,
      ...(r.error ? { error: r.error } : {}),
    }))
    const live = recipients.filter((r) => !r.skip)
    const split = {
      chat: live.filter((r) => r.channel === 'chat').map((r) => r.chatId),
      bot: live.filter((r) => r.channel === 'bot').map((r) => r.chatId),
      phone: live.filter((r) => r.channel === 'phone').map((r) => ({ chatId: r.chatId, note: r.note })),
    }
    const f: Fanout = {
      id: row.id,
      kind: row.kind,
      heard: row.heard,
      headline: row.headline,
      arithmetic: row.arithmetic,
      split: live.length ? splitLine(split) : 'Nobody to tell',
      status: row.status,
      recipients,
      createdAt: row.created_at,
    }
    if (row.kind === 'shipped' && (row.status === 'draft' || row.status === 'later')) {
      const has = this.db.prepare(`SELECT 1 FROM orders WHERE chat_id = ? AND status = 'open' AND tracking IS NOT NULL`)
      const bought = recipients.filter((r) => r.why === 'bought')
      const missing = bought.filter((r) => !has.get(r.chatId))
      const withNo = bought.filter((r) => has.get(r.chatId))
      const names = (rs: FanoutRecipient[]) => rs.map((r) => r.name).join(', ')
      // Plain words, one line: who goes without a number, by name when it is a few.
      f.tracking =
        bought.length === 0 ? undefined
        : missing.length === 0 ? 'Tracking number in every message'
        : withNo.length === 0 ? 'No tracking numbers yet · add them on your phone'
        : missing.length <= 3 ? `No tracking number yet: ${names(missing)} · ${withNo.length} ${withNo.length === 1 ? 'has' : 'have'} one`
        : withNo.length <= 3 ? `Tracking number: ${names(withNo)} only · ${missing.length} go without one`
        : `${withNo.length} have a tracking number · ${missing.length} go without one`
    }
    if (row.status === 'scheduled' && row.send_at) f.msLeft = Math.max(0, row.send_at - this.now())
    if (row.status === 'sent' && row.accepted_at && row.finished_at) f.sendMs = row.finished_at - row.accepted_at
    return f
  }

  /** Drafts, put-off, counting down and sending: what the glasses list shows. */
  listOpen(): Fanout[] {
    const ids = this.db
      .prepare(`SELECT id FROM fanouts WHERE status IN ('draft','later','scheduled','sending') ORDER BY id DESC LIMIT 5`)
      .all() as Array<{ id: number }>
    return ids.map((r) => this.get(r.id)!).filter(Boolean)
  }

  /** Applies one action; each clientActionId at most once. */
  async act(id: number, req: FanoutActionRequest): Promise<FanoutActionResponse> {
    const prior = this.db.prepare(`SELECT response FROM fanout_actions WHERE client_action_id = ?`).get(req.clientActionId) as
      | { response: string }
      | undefined
    if (prior) {
      const r = JSON.parse(prior.response) as FanoutActionResponse
      return { ...r, fanout: this.get(id) }
    }
    const res = this.apply(id, req)
    this.db
      .prepare(`INSERT INTO fanout_actions (client_action_id, fanout_id, response, created_at) VALUES (?, ?, ?, ?)`)
      .run(req.clientActionId, id, JSON.stringify({ ok: res.ok, message: res.message }), this.now())
    return res
  }

  private apply(id: number, req: FanoutActionRequest): FanoutActionResponse {
    const f = this.get(id)
    if (!f) return { ok: false, message: 'Update not found' }
    const nowMs = this.now()
    const editable = f.status === 'draft' || f.status === 'later'
    const set = (extra = '') => this.db.prepare(`UPDATE fanouts SET status = ?, updated_at = ?${extra} WHERE id = ?`)

    switch (req.action) {
      case 'skip':
      case 'unskip': {
        if (!editable) return { ok: false, message: 'Already sent or sending', fanout: f }
        const r = f.recipients.find((x) => x.chatId === req.chatId)
        if (!r) return { ok: false, message: 'Not in this update', fanout: f }
        this.db
          .prepare(`UPDATE fanout_recipients SET skip = ? WHERE fanout_id = ? AND chat_id = ?`)
          .run(req.action === 'skip' ? 1 : 0, id, r.chatId)
        return { ok: true, message: req.action === 'skip' ? `${r.name} removed` : `${r.name} back in`, fanout: this.get(id) }
      }
      case 'later':
        if (!editable) return { ok: false, message: 'Already sent or sending', fanout: f }
        set().run('later', nowMs, id)
        return { ok: true, message: 'Saved for later', fanout: this.get(id) }
      case 'send': {
        if (!editable) return { ok: f.status !== 'cancelled', message: f.status === 'cancelled' ? 'This update was cancelled' : 'Already sending', fanout: f }
        const live = f.recipients.filter((r) => !r.skip && r.channel !== 'phone')
        const n = live.length
        if (n === 0) return { ok: false, message: 'Nobody here can be messaged from the glasses', fanout: f }
        // Every message that would go out must be one the glasses showed, word for word, and no more.
        const key = (xs: Array<{ chatId: number; text: string }>) => JSON.stringify(xs.map((x) => [x.chatId, x.text]).sort((a, b) => Number(a[0]) - Number(b[0])))
        if (!req.shown || key(req.shown) !== key(live)) {
          this.log(`fanout ${id} send refused: not what the glasses showed`)
          return { ok: false, stale: true, message: 'The update changed - look again', fanout: f }
        }
        const sendAt = nowMs + this.windowMs
        set(', send_at = ?, accepted_at = ?').run('scheduled', nowMs, sendAt, nowMs, id)
        this.arm(id, this.windowMs)
        this.log(`fanout ${id} accepted: ${n} to send in ${this.windowMs} ms`)
        return { ok: true, message: `Sending to ${n} in ${Math.round(this.windowMs / 1000)}s`, fanout: this.get(id) }
      }
      case 'cancel': {
        if (f.status !== 'scheduled') {
          const why = f.status === 'sending' || f.status === 'sent' ? 'Too late: already sending' : 'Nothing to cancel'
          return { ok: false, message: why, fanout: f }
        }
        clearTimeout(this.timers.get(id))
        this.timers.delete(id)
        set().run('cancelled', nowMs, id)
        this.db.prepare(`UPDATE fanout_recipients SET status = 'cancelled' WHERE fanout_id = ? AND status = 'pending'`).run(id)
        this.log(`fanout ${id} cancelled in the window`)
        return { ok: true, message: 'Cancelled. Nothing was sent.', fanout: this.get(id) }
      }
      case 'remind': {
        const phone = f.recipients.filter((r) => (r.channel === 'phone' || r.status === 'failed') && !r.skip)
        const added = this.remind(phone, Math.floor(nowMs / 1000))
        return { ok: true, message: phone.length ? `Reminder in your list: ${phone.map((r) => r.name).join(', ')}${added ? '' : ' (already there)'}` : 'Nobody to remind', fanout: this.get(id) }
      }
    }
    return { ok: false, message: 'Unknown action', fanout: f }
  }

  /** "Tell from your phone" cards with the exact text, one per person (never twice). */
  private remind(rs: Array<{ chatId: number; text: string; note: string; error?: string }>, nowS: number): number {
    let added = 0
    for (const r of rs) {
      const open = this.db
        .prepare(`SELECT 1 FROM cards WHERE chat_id = ? AND kind = 'remind' AND draft = ? AND status IN ('pending','later')`)
        .get(r.chatId, r.text)
      if (open) continue
      this.db
        .prepare(`INSERT INTO cards (kind, chat_id, message_id, quote, draft, created_at, updated_at) VALUES ('remind', ?, 0, ?, ?, ?, ?)`)
        .run(r.chatId, `tell from your phone (${r.error ?? r.note})`, r.text, nowS, nowS)
      added++
    }
    return added
  }

  private arm(id: number, ms: number): void {
    if (this.stopped) return
    clearTimeout(this.timers.get(id))
    const t = setTimeout(() => {
      this.timers.delete(id)
      void this.run(id)
    }, ms)
    this.timers.set(id, t)
  }

  /** Resumes accepted updates after a server restart. */
  resume(): void {
    const rows = this.db.prepare(`SELECT id, status, send_at FROM fanouts WHERE status IN ('scheduled','sending')`).all() as Array<{
      id: number
      status: FanoutStatus
      send_at: number | null
    }>
    for (const r of rows) {
      if (r.status === 'sending') {
        // A message that was mid-call when the process died may or may not have gone out: don't resend it.
        this.db
          .prepare(`UPDATE fanout_recipients SET status = 'unknown', error = 'server restarted mid-send' WHERE fanout_id = ? AND status = 'sending'`)
          .run(r.id)
        void this.run(r.id)
      } else this.arm(r.id, Math.max(0, (r.send_at ?? 0) - this.now()))
    }
  }

  /** Waits for a running send (tests). */
  async settle(id: number): Promise<void> {
    await this.running.get(id)
  }

  stop(): void {
    this.stopped = true
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
  }

  private run(id: number): Promise<void> {
    const existing = this.running.get(id)
    if (existing) return existing
    const p = this.sendAll(id).finally(() => this.running.delete(id))
    this.running.set(id, p)
    return p
  }

  /** Sequential send. A 429 waits retry_after seconds and tries the same person again. */
  private async sendAll(id: number): Promise<void> {
    const claimed = this.db
      .prepare(`UPDATE fanouts SET status = 'sending', updated_at = ? WHERE id = ? AND status IN ('scheduled','sending')`)
      .run(this.now(), id)
    if (claimed.changes === 0) return // cancelled in the meantime
    const recs = this.db
      .prepare(`SELECT chat_id, name, text, skip, status FROM fanout_recipients WHERE fanout_id = ? AND status = 'pending' ORDER BY pos`)
      .all(id) as Array<{ chat_id: number; name: string; text: string; skip: number; status: string }>
    const mark = this.db.prepare(
      `UPDATE fanout_recipients SET status = ?, channel = COALESCE(?, channel), note = COALESCE(?, note), error = ?, tg_message_id = ?, sent_at = ? WHERE fanout_id = ? AND chat_id = ?`,
    )
    let sent = 0
    for (const r of recs) {
      if (this.stopped) return
      if (r.skip) {
        mark.run('skipped', null, null, null, null, null, id, r.chat_id)
        continue
      }
      const nowS = Math.floor(this.now() / 1000)
      const reach = reachFor(this.db, r.chat_id, nowS, 'update') // re-checked: the 24 h window may have closed
      if (reach.channel === 'phone') {
        mark.run('not_sent', 'phone', reach.note, null, null, null, id, r.chat_id)
        continue
      }
      mark.run('sending', reach.channel, reach.note, null, null, null, id, r.chat_id)
      let attempt = 0
      for (;;) {
        try {
          const msg = await this.bot.sendMessage({
            chat_id: r.chat_id,
            text: r.text,
            ...(reach.channel === 'chat' ? { business_connection_id: reach.businessConnectionId } : {}),
          })
          mark.run('sent', null, null, null, msg.message_id, this.now(), id, r.chat_id)
          this.db
            .prepare(`INSERT OR IGNORE INTO messages (chat_id, tg_message_id, direction, via, text, date) VALUES (?, ?, 'out', ?, ?, ?)`)
            .run(r.chat_id, msg.message_id, reach.channel === 'chat' ? 'business' : 'bot', r.text, msg.date)
          this.db.prepare(`UPDATE chats SET last_out_at = ? WHERE chat_id = ?`).run(msg.date, r.chat_id)
          sent++
          break
        } catch (err) {
          if (err instanceof TelegramApiError && err.code === 429 && attempt < MAX_429_RETRIES) {
            attempt++
            const wait = ((err.retryAfter ?? 1) * 1000) + 100
            this.log(`fanout ${id}: 429, waiting ${wait} ms (retry_after=${err.retryAfter ?? '?'})`)
            await this.sleep(wait)
            continue
          }
          const why = err instanceof Error ? err.message : 'error'
          // Only a definite refusal (4xx) means nothing went out. No answer (timeout, dropped
          // connection, 5xx) may have gone out: "check the chat", never sent again on its own.
          const definite = err instanceof TelegramApiError && err.code >= 400 && err.code < 500
          mark.run(definite ? 'failed' : 'unknown', null, null, why.slice(0, 200), null, null, id, r.chat_id)
          break
        }
      }
    }
    const fanout = this.db.prepare(`SELECT kind, fact FROM fanouts WHERE id = ?`).get(id) as { kind: FactKind; fact: string }
    const fact = JSON.parse(fanout.fact) as Fact
    // "Blue mugs sold out" / "back, 4 left": the stock sheet follows what she told people.
    applyStockFact(this.db, fanout.kind, fact.item, fact.count, Math.floor(this.now() / 1000))
    if (fanout.kind === 'shipped') {
      // The fact is true for everyone she didn't remove, messaged or not.
      // Only the orders the update was about: "the blue mugs shipped" leaves her other orders open.
      const itemOk = itemFilter(fact)
      const open = this.db
        .prepare(
          `SELECT id, item FROM orders WHERE status = 'open' AND paid = 1
             AND chat_id IN (SELECT chat_id FROM fanout_recipients WHERE fanout_id = ? AND skip = 0)`,
        )
        .all(id) as Array<{ id: number; item: string }>
      const upd = this.db.prepare(`UPDATE orders SET status = 'shipped', updated_at = ? WHERE id = ?`)
      for (const o of open) if (itemOk(o.item)) upd.run(Math.floor(this.now() / 1000), o.id)
    }
    // Whoever the update did not reach is never silently counted as told: a card to tell them waits in the list.
    const missed = this.db
      .prepare(`SELECT chat_id AS chatId, text, note, error FROM fanout_recipients WHERE fanout_id = ? AND skip = 0 AND status IN ('not_sent','failed')`)
      .all(id) as Array<{ chatId: number; text: string; note: string; error: string | null }>
    this.remind(missed.map((m) => ({ ...m, error: m.error ?? undefined })), Math.floor(this.now() / 1000))
    // "Not sure it reached Tom": a card to look in the chat. It carries no Send and no text to repeat by itself.
    const unsure = this.db
      .prepare(`SELECT r.chat_id AS chatId, r.name, r.text FROM fanout_recipients r WHERE r.fanout_id = ? AND r.skip = 0 AND r.status = 'unknown'`)
      .all(id) as Array<{ chatId: number; name: string; text: string }>
    for (const u of unsure) {
      const nowS = Math.floor(this.now() / 1000)
      const open = this.db.prepare(`SELECT 1 FROM cards WHERE chat_id = ? AND kind = 'remind' AND draft = ? AND status = 'unknown'`).get(u.chatId, u.text)
      if (open) continue
      this.db
        .prepare(`INSERT INTO cards (kind, chat_id, message_id, quote, draft, status, result, created_at, updated_at) VALUES ('remind', ?, 0, 'your update', ?, 'unknown', ?, ?, ?)`)
        .run(u.chatId, u.text, `Not sure it reached ${u.name} - check the chat`, nowS, nowS)
    }
    this.db.prepare(`UPDATE fanouts SET status = 'sent', finished_at = ?, updated_at = ? WHERE id = ?`).run(this.now(), this.now(), id)
    this.log(`fanout ${id} done: ${sent} sent`)
    this.onSent()
  }
}

/** What the glasses show before Send: every message that would go out (used by scripts that approve on the seller's behalf). */
export function shownOf(f: Fanout): Array<{ chatId: number; text: string }> {
  return f.recipients.filter((r) => !r.skip && r.channel !== 'phone').map((r) => ({ chatId: r.chatId, text: r.text }))
}

/** One line for the glasses after the send. */
export function resultLine(f: Fanout): string {
  const sent = f.recipients.filter((r) => r.status === 'sent').length
  const notSent = f.recipients.filter((r) => r.status === 'not_sent' || r.status === 'failed')
  const orders = f.kind === 'shipped' ? ' - orders updated' : ''
  const unsure = f.recipients.filter((r) => r.status === 'unknown')
  const tail = notSent.length ? ` · Not sent: ${notSent.map((r) => r.name).join(', ')}` : ''
  const check = unsure.length ? ` · Check chat: ${unsure.map((r) => r.name).join(', ')}` : ''
  return `${sent} messaged${orders}${tail}${check}`
}
