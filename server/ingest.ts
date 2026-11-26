import { randomBytes } from 'node:crypto'
import type { Db } from './db.ts'
import type { TgMessage, TgUpdate } from './telegram/types.ts'
import type { Answerer, Triage } from './answers.ts'
import { attachTracking } from './tracking.ts'
import { greet, langFor, langOf, vocativeUk, type Lang } from './lang.ts'
import { localName, normalize, type CatalogueItem } from './orders.ts'

export interface OrderSignal {
  item: string
  paid: boolean
}

/** Pluggable order detector: gets the new text plus the customer's recent incoming texts (oldest first). */
export type OrderDetector = (text: string, recent: string[]) => OrderSignal | null

export interface IngestOptions {
  detectOrder?: OrderDetector
  /** Shop bot username for the "get updates" deep link, without "@". */
  botUsername?: string
  /** Answers daily questions from the seller's own list. Without it, every message gets a plain reply card. */
  answer?: Answerer
  /** Open drafts to write again when tracking numbers come in. */
  fanouts?: { rebuildDrafts(): void }
  /** The seller's items, for their Ukrainian / Russian names in the order confirmation. */
  catalogue?: CatalogueItem[]
}

export interface IngestResult {
  kind: 'connection' | 'incoming' | 'outgoing' | 'edited' | 'bot_start' | 'stop' | 'start' | 'ignored' | 'tracking'
  cardId?: number
  /** A message the shop bot sends back (to the seller, after she sent tracking numbers). */
  reply?: { chatId: number; text: string }
  /** What the message was taken for: 'order', 'reserve', 'media', 'ack', 'stop', or `${cardKind}:${topic}` ("answer:stock"). */
  intent?: string
}

/** Card kinds that answer a customer's message; a chat has at most one of them open. */
export const QUESTION_KINDS = `('reply','answer','ask_again','exception')`

const STOP_RE = /^\s*(stop|стоп|unsubscribe)\s*[.!]?\s*$/i

export function isStop(text: string): boolean {
  return STOP_RE.test(text)
}

// Asking for updates again takes the word itself. Telegram's "/start" (the Start button, the
// order link opened again) is not that: after STOP it changes nothing.
const START_RE = /^\s*(start|старт|subscribe)\s*[.!]?\s*$/i

export function isStart(text: string): boolean {
  return START_RE.test(text)
}

function stoppedAt(db: Db, chatId: number): number | undefined {
  return (db.prepare(`SELECT at FROM optouts WHERE chat_id = ?`).get(chatId) as { at: number } | undefined)?.at
}

const dayOf = (atS: number, lang: Lang) =>
  new Date(atS * 1000).toLocaleDateString(lang === 'uk' ? 'uk-UA' : lang === 'ru' ? 'ru-RU' : 'en-GB', { day: 'numeric', month: lang === 'en' ? 'short' : 'long', timeZone: 'UTC' })

/** The shop bot's answer to /start from someone who said STOP: nothing changed, and how to change it. */
export function stillStoppedText(lang: Lang, atS: number): string {
  const d = dayOf(atS, lang)
  if (lang === 'uk') return `Ви написали STOP ${d}, тому новини від магазину сюди не приходять. Щоб отримувати їх знову, напишіть START.`
  if (lang === 'ru') return `Вы написали STOP ${d}, поэтому новости от магазина сюда не приходят. Чтобы получать их снова, напишите START.`
  return `You said STOP on ${d}, so no updates come from this shop. To get them again, send START.`
}

export function updatesOnText(lang: Lang): string {
  if (lang === 'uk') return 'Новини знову ввімкнено. Напишіть STOP, щоб їх не отримувати.'
  if (lang === 'ru') return 'Новости снова включены. Напишите STOP, чтобы их не получать.'
  return 'Updates are on again. Reply STOP to get none.'
}

export function messageText(m: TgMessage): string {
  return (m.text ?? m.caption ?? '').trim()
}

/** What a message with no text is, in the seller's words ("a voice note"). */
export function mediaKind(m: TgMessage): string {
  if (m.voice) return 'a voice note'
  if (m.video_note) return 'a video note'
  if (m.photo) return 'a photo'
  if (m.sticker) return 'a sticker'
  if (m.animation) return 'a GIF'
  if (m.video) return 'a video'
  if (m.audio) return 'an audio file'
  if (m.document) return 'a file'
  if (m.location) return 'a location'
  if (m.contact) return 'a contact'
  return 'a message without text'
}

// "Sure!", "ok", "yes please", "так", "да": a yes to a question we asked. A "no" anywhere is not a yes.
const YES = / (yes|yeah|yep|yup|sure|ok|okay|please|definitely|absolutely|of course|go ahead|так|да|ага|звісно|авжеж|конечно|давай|давайте|будь ласка|пожалуйста|хочу|відкладіть|отложите) /
const NO = / (no|not|nope|don'?t|dont|nah|ні|нет|не) /
const KEEP_OFFER = /(shall i keep one for you|відкласти для вас|отложить для вас)\?\s*$/i
const REPLY_TO_OURS_S = 24 * 3600

export function saysYes(text: string): boolean {
  const t = normalize(text)
  return t.trim().split(' ').length <= 6 && YES.test(t) && !NO.test(t)
}

/**
 * The question we asked last, if the customer's new message is the very next thing in the chat:
 * our last message went out within 24 h, ends with "?", and nothing came in between.
 */
function ourOpenQuestion(db: Db, chatId: number, messageRowId: number, dateS: number): string | undefined {
  const prev = db
    .prepare(`SELECT direction, text, date FROM messages WHERE chat_id = ? AND id < ? ORDER BY id DESC LIMIT 1`)
    .get(chatId, messageRowId) as { direction: string; text: string; date: number } | undefined
  if (!prev || prev.direction !== 'out' || dateS - prev.date > REPLY_TO_OURS_S || !/\?\s*$/.test(prev.text)) return undefined
  return prev.text
}

/** The item our own message was about ("…the blue mug is in stock - 2 left. Shall I keep one for you?"). */
function itemIn(catalogue: CatalogueItem[], text: string): string | undefined {
  const t = normalize(text)
  const pairs = catalogue.flatMap((c) => [c.name, c.uk, c.ru, ...c.aliases].filter((a): a is string => Boolean(a)).map((a) => ({ name: c.name, alias: normalize(a) })))
  pairs.sort((a, b) => b.alias.length - a.alias.length)
  return pairs.find((p) => t.includes(p.alias))?.name
}

/** Plain, short default reply (no promise of a time). It is a draft: nothing goes out without a tap. */
export function defaultDraft(firstName: string, text: string, lang: Lang = langOf(text)): string {
  if (lang === 'uk') return `${greet('uk', firstName)} Дякую, скоро відповім.`
  if (lang === 'ru') return `${greet('ru', firstName)} Спасибо, скоро отвечу.`
  return `${greet('en', firstName)} thanks! I'll answer soon.`
}

/**
 * The order confirmation, in the customer's language. It says what was noted (not "paid": that
 * is the seller's to check), where updates come, why the shop keeps the messages, and STOP.
 */
export function orderDraft(firstName: string, item: string, orderLink: string, lang: Lang = 'en'): string {
  if (lang === 'uk') {
    const v = vocativeUk(firstName)
    return `Дякую${v ? `, ${v}` : ''}! Ваше замовлення записано: ${item}. Новини про нього: ${orderLink} Наше листування зберігається на сервері магазину, щоб вести замовлення; напишіть STOP, щоб не отримувати новин.`
  }
  if (lang === 'ru') {
    return `Спасибо, ${firstName}! Ваш заказ записан: ${item}. Новости о нём: ${orderLink} Наша переписка хранится на сервере магазина, чтобы вести заказ; напишите STOP, чтобы не получать новостей.`
  }
  return `Thanks, ${firstName}! Your order is noted: ${item}. Updates on it: ${orderLink} Our chat is saved on the shop's server to handle your order; reply STOP to get no updates.`
}

/** The shop bot's answer to /start, in the customer's language. */
export function welcomeText(lang: Lang): string {
  if (lang === 'uk') return 'Тут будуть новини про ваше замовлення. Напишіть STOP, щоб їх не отримувати.'
  if (lang === 'ru') return 'Здесь будут новости о вашем заказе. Напишите STOP, чтобы их не получать.'
  return "You'll get news about your order here. Reply STOP to get none."
}

export function handleUpdate(db: Db, update: TgUpdate, opts: IngestOptions = {}): IngestResult {
  const now = Math.floor(Date.now() / 1000)

  if (update.business_connection) {
    const c = update.business_connection
    const canReply = c.rights ? Boolean(c.rights.can_reply) : Boolean(c.can_reply)
    db.prepare(
      `INSERT INTO business_connections (id, owner_user_id, owner_chat_id, can_reply, is_enabled, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET can_reply = excluded.can_reply, is_enabled = excluded.is_enabled, updated_at = excluded.updated_at`,
    ).run(c.id, c.user.id, c.user_chat_id, canReply ? 1 : 0, c.is_enabled ? 1 : 0, now)
    return { kind: 'connection' }
  }

  if (update.edited_business_message) {
    const m = update.edited_business_message
    db.prepare(`UPDATE messages SET text = ? WHERE chat_id = ? AND via = 'business' AND tg_message_id = ?`).run(
      messageText(m),
      m.chat.id,
      m.message_id,
    )
    return { kind: 'edited' }
  }

  if (update.business_message) return ingestBusinessMessage(db, update.business_message, opts)

  if (update.message && update.message.chat.type === 'private') return ingestBotMessage(db, update.message, opts)

  return { kind: 'ignored' }
}

function ingestBusinessMessage(db: Db, m: TgMessage, opts: IngestOptions): IngestResult {
  const bcId = m.business_connection_id
  if (!bcId) return { kind: 'ignored' }
  const conn = db.prepare(`SELECT owner_user_id FROM business_connections WHERE id = ?`).get(bcId) as
    | { owner_user_id: number }
    | undefined
  const text = messageText(m)
  const chatId = m.chat.id
  const firstName = m.chat.first_name ?? m.from?.first_name ?? 'there'

  db.prepare(
    `INSERT INTO chats (chat_id, business_connection_id, first_name, username) VALUES (?, ?, ?, ?)
     ON CONFLICT(chat_id) DO UPDATE SET business_connection_id = excluded.business_connection_id,
       first_name = excluded.first_name, username = excluded.username`,
  ).run(chatId, bcId, firstName, m.chat.username ?? null)

  // The seller typed in this chat herself (from her phone): log it and close the open reply card.
  const fromOwner = conn !== undefined && m.from?.id === conn.owner_user_id
  const direction = fromOwner ? 'out' : 'in'
  const inserted = db
    .prepare(
      `INSERT OR IGNORE INTO messages (chat_id, tg_message_id, direction, via, text, date) VALUES (?, ?, ?, 'business', ?, ?)`,
    )
    .run(chatId, m.message_id, direction, text, m.date)
  if (inserted.changes === 0) return { kind: 'ignored' } // duplicate delivery
  const messageRowId = Number(inserted.lastInsertRowid)
  const now = Math.floor(Date.now() / 1000)

  if (fromOwner) {
    db.prepare(`UPDATE chats SET last_out_at = ? WHERE chat_id = ?`).run(m.date, chatId)
    db.prepare(
      `UPDATE cards SET status = 'done', updated_at = ? WHERE chat_id = ? AND (kind IN ${QUESTION_KINDS} OR kind IN ('remind','media')) AND status IN ('pending','later','failed','scheduled','unknown')`,
    ).run(now, chatId)
    return { kind: 'outgoing' }
  }

  db.prepare(`UPDATE chats SET last_in_at = ? WHERE chat_id = ?`).run(m.date, chatId)

  if (isStop(text)) {
    // Dated by the message itself: what she asked before it and after it is told apart by that.
    db.prepare(`INSERT OR IGNORE INTO optouts (chat_id, at) VALUES (?, ?)`).run(chatId, m.date)
    return { kind: 'stop', intent: 'stop' }
  }
  if (isStart(text) && stoppedAt(db, chatId) !== undefined) {
    db.prepare(`DELETE FROM optouts WHERE chat_id = ?`).run(chatId)
    return { kind: 'start', intent: 'start' }
  }
  // A voice note, photo or sticker with no text can't be read here, but the customer is waiting
  // all the same: one card per chat says what came and sends the seller to her phone.
  if (!text) return { kind: 'incoming', cardId: upsertMediaCard(db, chatId, messageRowId, mediaKind(m), now), intent: 'media' }

  const recent = (
    db
      .prepare(`SELECT text FROM messages WHERE chat_id = ? AND direction = 'in' AND id < ? ORDER BY id DESC LIMIT 5`)
      .all(chatId, messageRowId) as Array<{ text: string }>
  )
    .map((r) => r.text)
    .reverse()

  const signal = opts.detectOrder?.(text, recent) ?? null
  if (signal) {
    const lang = langFor(db, chatId, [text, ...recent].join(' '))
    const item = localName(opts.catalogue ?? [], signal.item, lang)
    const cardId = upsertOrderCard(db, chatId, messageRowId, firstName, text, signal, opts.botUsername ?? 'your_shop_bot', now, lang, item)
    return { kind: 'incoming', cardId: cardId || undefined, intent: 'order' }
  }

  // A yes to a question we asked ("Shall I keep one for you?" -> "Sure!") is never dropped as a
  // thank-you: a keep offer becomes a reserve card (the item on the order list, not paid, one off
  // the stock count, the customer told); a yes to any other question of ours goes to the seller.
  const ours = ourOpenQuestion(db, chatId, messageRowId, m.date)
  if (ours && saysYes(text)) {
    const question = (/([^.!?]*\?)\s*$/.exec(ours)?.[1] ?? ours).trim()
    const offered = KEEP_OFFER.test(ours) ? itemIn(opts.catalogue ?? [], ours) : undefined
    if (offered) {
      const lang = langFor(db, chatId, [text, ...recent].join(' '))
      const cardId = upsertOrderCard(db, chatId, messageRowId, firstName, text, { item: offered, paid: false }, opts.botUsername ?? 'your_shop_bot', now, lang, localName(opts.catalogue ?? [], offered, lang))
      if (cardId) {
        db.prepare(`UPDATE cards SET fact_line = ? WHERE id = ?`).run(`Yes to your "${question}"`, cardId)
        return { kind: 'incoming', cardId, intent: 'reserve' }
      }
    }
    const cardId = upsertQuestionCard(db, chatId, messageRowId, text, { kind: 'exception', topic: 'other', draft: '', missing: `Says yes to your "${question}"` }, now)
    return { kind: 'incoming', cardId, intent: 'exception:other' }
  }

  if (opts.answer) {
    const tri = opts.answer(db, chatId, firstName, text, recent, now)
    if (tri.kind === 'ack') return { kind: 'incoming', intent: 'ack' } // "thanks!": nothing to answer
    const cardId = upsertQuestionCard(db, chatId, messageRowId, text, tri, now)
    return { kind: 'incoming', cardId, intent: `${tri.kind}:${tri.topic}` }
  }

  // One open reply card per chat: a newer message replaces the quote of the open one.
  const open = db
    .prepare(`SELECT id FROM cards WHERE chat_id = ? AND kind = 'reply' AND status IN ('pending','later') ORDER BY id DESC LIMIT 1`)
    .get(chatId) as { id: number } | undefined
  const draft = defaultDraft(firstName, text, langFor(db, chatId, [text, ...recent].join(' ')))
  if (open) {
    db.prepare(`UPDATE cards SET quote = ?, message_id = ?, draft = ?, status = 'pending', updated_at = ? WHERE id = ?`).run(
      text,
      messageRowId,
      draft,
      now,
      open.id,
    )
    return { kind: 'incoming', cardId: open.id }
  }
  const r = db
    .prepare(`INSERT INTO cards (kind, chat_id, message_id, quote, draft, created_at, updated_at) VALUES ('reply', ?, ?, ?, ?, ?, ?)`)
    .run(chatId, messageRowId, text, draft, now, now)
  return { kind: 'incoming', cardId: Number(r.lastInsertRowid) }
}

function upsertMediaCard(db: Db, chatId: number, messageRowId: number, what: string, now: number): number {
  const open = db
    .prepare(`SELECT id, quote FROM cards WHERE chat_id = ? AND kind = 'media' AND status IN ('pending','later') ORDER BY id DESC LIMIT 1`)
    .get(chatId) as { id: number; quote: string } | undefined
  if (open) {
    const n = Number(/^(\d+) messages/.exec(open.quote)?.[1] ?? 1) + 1
    db.prepare(`UPDATE cards SET quote = ?, message_id = ?, status = 'pending', updated_at = ? WHERE id = ?`).run(`${n} messages without text (the last: ${what})`, messageRowId, now, open.id)
    return open.id
  }
  const r = db
    .prepare(`INSERT INTO cards (kind, chat_id, message_id, quote, draft, created_at, updated_at) VALUES ('media', ?, ?, ?, '', ?, ?)`)
    .run(chatId, messageRowId, what, now, now)
  return Number(r.lastInsertRowid)
}

function upsertQuestionCard(db: Db, chatId: number, messageRowId: number, text: string, tri: Triage, now: number): number {
  // One open card per chat and topic: "any news?" twice is one card, but "do you ship to
  // Germany?" and then "is the blue mug available?" are two, so no question is lost.
  const open = db
    .prepare(
      `SELECT id FROM cards WHERE chat_id = ? AND kind IN ${QUESTION_KINDS} AND COALESCE(topic, 'other') = ? AND status IN ('pending','later','failed')
        ORDER BY id DESC LIMIT 1`,
    )
    .get(chatId, tri.topic) as { id: number } | undefined
  const vals = [tri.kind, text, messageRowId, tri.draft, tri.topic, tri.factLine ?? null, tri.missing ?? null, tri.toldText ?? null, tri.toldAt ?? null]
  if (open) {
    db.prepare(
      `UPDATE cards SET kind = ?, quote = ?, message_id = ?, draft = ?, topic = ?, fact_line = ?, missing = ?, told_text = ?, told_at = ?,
         status = 'pending', updated_at = ? WHERE id = ?`,
    ).run(...vals, now, open.id)
    return open.id
  }
  const r = db
    .prepare(
      `INSERT INTO cards (kind, chat_id, quote, message_id, draft, topic, fact_line, missing, told_text, told_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(tri.kind, chatId, text, messageRowId, tri.draft, tri.topic, tri.factLine ?? null, tri.missing ?? null, tri.toldText ?? null, tri.toldAt ?? null, now, now)
  return Number(r.lastInsertRowid)
}

/**
 * Facts changed (an update went out, stock changed): answer the open questions again, so a
 * card never shows "2 left" after "sold out", and a "when will mine ship?" that the update
 * already answered says so.
 */
export function retriageOpenCards(db: Db, answer: Answerer, nowS = Math.floor(Date.now() / 1000)): number {
  const rows = db
    .prepare(
      `SELECT k.id, k.chat_id, k.quote, k.message_id, k.status, c.first_name FROM cards k JOIN chats c ON c.chat_id = k.chat_id
        WHERE k.kind IN ${QUESTION_KINDS} AND k.status IN ('pending','later') AND k.message_id > 0`,
    )
    .all() as Array<{ id: number; chat_id: number; quote: string; message_id: number; status: string; first_name: string }>
  let changed = 0
  for (const r of rows) {
    const recent = (
      db
        .prepare(`SELECT text FROM messages WHERE chat_id = ? AND direction = 'in' AND id < ? ORDER BY id DESC LIMIT 5`)
        .all(r.chat_id, r.message_id) as Array<{ text: string }>
    )
      .map((x) => x.text)
      .reverse()
    const tri = answer(db, r.chat_id, r.first_name, r.quote, recent, nowS)
    if (tri.kind === 'ack') continue
    const res = db
      .prepare(
        `UPDATE cards SET kind = ?, draft = ?, topic = ?, fact_line = ?, missing = ?, told_text = ?, told_at = ?
          WHERE id = ? AND (kind IS NOT ? OR draft IS NOT ? OR fact_line IS NOT ? OR missing IS NOT ? OR told_at IS NOT ?)`,
      )
      .run(tri.kind, tri.draft, tri.topic, tri.factLine ?? null, tri.missing ?? null, tri.toldText ?? null, tri.toldAt ?? null,
        r.id, tri.kind, tri.draft, tri.factLine ?? null, tri.missing ?? null, tri.toldAt ?? null)
    changed += Number(res.changes)
  }
  return changed
}

/** This customer's token for the "get updates" link: random, made once, never their chat id. */
export function orderToken(db: Db, chatId: number, nowS: number): string {
  const have = db.prepare(`SELECT token FROM order_links WHERE chat_id = ?`).get(chatId) as { token: string } | undefined
  if (have) return have.token
  const token = randomBytes(12).toString('base64url') // 16 characters of A-Z a-z 0-9 _ -, all allowed in a deep link
  db.prepare(`INSERT INTO order_links (token, chat_id, created_at) VALUES (?, ?, ?)`).run(token, chatId, nowS)
  return token
}

function upsertOrderCard(
  db: Db,
  chatId: number,
  messageRowId: number,
  firstName: string,
  text: string,
  signal: OrderSignal,
  botUsername: string,
  now: number,
  lang: Lang = 'en',
  itemLocal = signal.item,
): number {
  const link = `t.me/${botUsername}?start=${orderToken(db, chatId, now)}`
  const draft = orderDraft(firstName, itemLocal, link, lang)
  // Same item again in this chat (e.g. "I'll take the blue one" then "paid"): update, don't duplicate.
  const open = db
    .prepare(`SELECT id FROM cards WHERE chat_id = ? AND kind = 'add_order' AND item = ? AND status IN ('pending','later')`)
    .get(chatId, signal.item) as { id: number } | undefined
  if (open) {
    db.prepare(`UPDATE cards SET quote = ?, message_id = ?, draft = ?, paid = MAX(paid, ?), updated_at = ? WHERE id = ?`).run(
      text,
      messageRowId,
      draft,
      signal.paid ? 1 : 0,
      now,
      open.id,
    )
    return open.id
  }
  // The customer says "paid" for an order already on the list. That is their word, not a payment:
  // one card asks the seller to check and mark it paid herself.
  const order = db
    .prepare(`SELECT id, paid FROM orders WHERE chat_id = ? AND item = ? AND status = 'open'`)
    .get(chatId, signal.item) as { id: number; paid: number } | undefined
  if (order) {
    if (!signal.paid || order.paid) return 0
    const claim = db
      .prepare(`SELECT id FROM cards WHERE chat_id = ? AND kind = 'paid' AND item = ? AND status IN ('pending','later')`)
      .get(chatId, signal.item) as { id: number } | undefined
    if (claim) {
      db.prepare(`UPDATE cards SET quote = ?, message_id = ?, status = 'pending', updated_at = ? WHERE id = ?`).run(text, messageRowId, now, claim.id)
      return claim.id
    }
    const r = db
      .prepare(`INSERT INTO cards (kind, chat_id, message_id, quote, draft, item, paid, created_at, updated_at) VALUES ('paid', ?, ?, ?, '', ?, 1, ?, ?)`)
      .run(chatId, messageRowId, text, signal.item, now, now)
    return Number(r.lastInsertRowid)
  }
  // A question card for the same chat ("is the blue mug available?") is superseded by the order card.
  db.prepare(`UPDATE cards SET status = 'done', updated_at = ? WHERE chat_id = ? AND kind IN ${QUESTION_KINDS} AND status IN ('pending','later')`).run(now, chatId)
  const r = db
    .prepare(
      `INSERT INTO cards (kind, chat_id, message_id, quote, draft, item, paid, created_at, updated_at) VALUES ('add_order', ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(chatId, messageRowId, text, draft, signal.item, signal.paid ? 1 : 0, now, now)
  return Number(r.lastInsertRowid)
}

function ingestBotMessage(db: Db, m: TgMessage, opts: IngestOptions = {}): IngestResult {
  const text = messageText(m)
  const chatId = m.chat.id
  const now = Math.floor(Date.now() / 1000)
  // The seller herself writes to her shop bot: tracking numbers ("Tom RR123456785UA"), one per line.
  const owner = m.from && db.prepare(`SELECT 1 FROM business_connections WHERE owner_user_id = ? AND is_enabled = 1`).get(m.from.id)
  if (owner && text && !text.startsWith('/')) {
    const r = attachTracking(db, text, opts.fanouts, now)
    return { kind: 'tracking' as IngestResult['kind'], reply: { chatId, text: r.summary } }
  }
  const theirs = () => (db.prepare(`SELECT text FROM messages WHERE chat_id = ? AND direction = 'in' ORDER BY id DESC LIMIT 5`).all(chatId) as Array<{ text: string }>).map((r) => r.text).join(' ')
  const start = /^\/start(?:\s+(\S+))?/.exec(text)
  if (start) {
    db.prepare(
      `INSERT INTO bot_subscribers (chat_id, started_at, start_payload) VALUES (?, ?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET start_payload = excluded.start_payload`,
    ).run(chatId, now, start[1] ?? null)
    // STOP stays STOP: opening the bot again does not opt anyone back in. The answer says so, and how to.
    const stop = stoppedAt(db, chatId)
    const lang = langFor(db, chatId, theirs())
    return { kind: 'bot_start', reply: { chatId, text: stop === undefined ? welcomeText(lang) : stillStoppedText(lang, stop) } }
  }
  if (isStop(text)) {
    db.prepare(`INSERT OR IGNORE INTO optouts (chat_id, at) VALUES (?, ?)`).run(chatId, m.date)
    return { kind: 'stop' }
  }
  if (isStart(text) && stoppedAt(db, chatId) !== undefined) {
    db.prepare(`DELETE FROM optouts WHERE chat_id = ?`).run(chatId)
    return { kind: 'start', reply: { chatId, text: updatesOnText(langFor(db, chatId, theirs())) } }
  }
  const ins = db.prepare(`INSERT OR IGNORE INTO messages (chat_id, tg_message_id, direction, via, text, date) VALUES (?, ?, 'in', 'bot', ?, ?)`).run(
    chatId,
    m.message_id,
    text,
    m.date,
  )
  // A customer who writes in the shop-bot chat (e.g. after a note the bot sent) gets a card like one
  // in her own chat; the reply then goes through the bot. Media without text: a card too.
  if (!ins.changes) return { kind: 'ignored' }
  const messageRowId = Number(ins.lastInsertRowid)
  const firstName = m.chat.first_name ?? m.from?.first_name ?? 'there'
  db.prepare(
    `INSERT INTO chats (chat_id, business_connection_id, first_name, username) VALUES (?, NULL, ?, ?)
     ON CONFLICT(chat_id) DO UPDATE SET first_name = excluded.first_name, username = COALESCE(excluded.username, chats.username)`,
  ).run(chatId, firstName, m.chat.username ?? null)
  if (!text.trim()) {
    const cardId = upsertMediaCard(db, chatId, messageRowId, mediaKind(m), now)
    return { kind: 'incoming', cardId, intent: 'media' }
  }
  if (opts.answer) {
    const recent = (db.prepare(`SELECT text FROM messages WHERE chat_id = ? AND direction = 'in' AND id < ? ORDER BY id DESC LIMIT 5`).all(chatId, messageRowId) as Array<{ text: string }>).map((r) => r.text)
    const tri = opts.answer(db, chatId, firstName, text, recent, now)
    if (tri.kind === 'ack') return { kind: 'incoming', intent: 'ack' }
    const cardId = upsertQuestionCard(db, chatId, messageRowId, text, tri, now)
    return { kind: 'incoming', cardId, intent: `${tri.kind}:${tri.topic}` }
  }
  return { kind: 'ignored' }
}
