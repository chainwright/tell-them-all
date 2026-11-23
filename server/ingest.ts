import type { Db } from './db.ts'
import type { TgMessage, TgUpdate } from './telegram/types.ts'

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
}

export interface IngestResult {
  kind: 'connection' | 'incoming' | 'outgoing' | 'edited' | 'bot_start' | 'stop' | 'ignored'
  cardId?: number
}

const STOP_RE = /^\s*(stop|стоп|unsubscribe)\s*[.!]?\s*$/i

export function isStop(text: string): boolean {
  return STOP_RE.test(text)
}

export function messageText(m: TgMessage): string {
  return (m.text ?? m.caption ?? '').trim()
}

/** Plain, short default reply. It is a draft: nothing goes out without a tap. */
export function defaultDraft(firstName: string, text: string): string {
  if (/[іїєґІЇЄҐ]/.test(text)) return `Привіт, ${firstName}! Дякую, відповім за хвилину.`
  if (/[а-яё]/i.test(text)) return `Здравствуйте, ${firstName}! Спасибо, отвечу через минуту.`
  return `Hi ${firstName}, thanks! I'll get back to you in a minute.`
}

export function orderDraft(firstName: string, item: string, paid: boolean, orderLink: string): string {
  const what = paid ? `paid, ${item}` : item
  return `Thanks ${firstName}! Order noted: ${what}. Updates: ${orderLink} · We keep your messages only to track orders; reply STOP to stop updates.`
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

  if (update.message && update.message.chat.type === 'private') return ingestBotMessage(db, update.message)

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
    db.prepare(`UPDATE cards SET status = 'done', updated_at = ? WHERE chat_id = ? AND kind = 'reply' AND status IN ('pending','later')`).run(now, chatId)
    return { kind: 'outgoing' }
  }

  db.prepare(`UPDATE chats SET last_in_at = ? WHERE chat_id = ?`).run(m.date, chatId)

  if (isStop(text)) {
    db.prepare(`INSERT OR IGNORE INTO optouts (chat_id, at) VALUES (?, ?)`).run(chatId, now)
    return { kind: 'stop' }
  }
  if (!text) return { kind: 'incoming' }

  const recent = (
    db
      .prepare(`SELECT text FROM messages WHERE chat_id = ? AND direction = 'in' AND id < ? ORDER BY id DESC LIMIT 5`)
      .all(chatId, messageRowId) as Array<{ text: string }>
  )
    .map((r) => r.text)
    .reverse()

  const signal = opts.detectOrder?.(text, recent) ?? null
  if (signal) {
    const cardId = upsertOrderCard(db, chatId, messageRowId, firstName, text, signal, opts.botUsername ?? 'your_shop_bot', now)
    return { kind: 'incoming', cardId: cardId || undefined }
  }

  // One open reply card per chat: a newer message replaces the quote of the open one.
  const open = db
    .prepare(`SELECT id FROM cards WHERE chat_id = ? AND kind = 'reply' AND status IN ('pending','later') ORDER BY id DESC LIMIT 1`)
    .get(chatId) as { id: number } | undefined
  const draft = defaultDraft(firstName, text)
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

function upsertOrderCard(
  db: Db,
  chatId: number,
  messageRowId: number,
  firstName: string,
  text: string,
  signal: OrderSignal,
  botUsername: string,
  now: number,
): number {
  const link = `t.me/${botUsername}?start=c${chatId}`
  const draft = orderDraft(firstName, signal.item, signal.paid, link)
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
  // The customer said "paid" for an order already on the list: mark it paid, no new card.
  const order = db
    .prepare(`SELECT id, paid FROM orders WHERE chat_id = ? AND item = ? AND status = 'open'`)
    .get(chatId, signal.item) as { id: number; paid: number } | undefined
  if (order) {
    if (signal.paid && !order.paid) db.prepare(`UPDATE orders SET paid = 1, updated_at = ? WHERE id = ?`).run(now, order.id)
    return 0
  }
  // A reply card for the same chat is superseded by the order card.
  db.prepare(`UPDATE cards SET status = 'done', updated_at = ? WHERE chat_id = ? AND kind = 'reply' AND status IN ('pending','later')`).run(now, chatId)
  const r = db
    .prepare(
      `INSERT INTO cards (kind, chat_id, message_id, quote, draft, item, paid, created_at, updated_at) VALUES ('add_order', ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(chatId, messageRowId, text, draft, signal.item, signal.paid ? 1 : 0, now, now)
  return Number(r.lastInsertRowid)
}

function ingestBotMessage(db: Db, m: TgMessage): IngestResult {
  const text = messageText(m)
  const chatId = m.chat.id
  const now = Math.floor(Date.now() / 1000)
  const start = /^\/start(?:\s+(\S+))?/.exec(text)
  if (start) {
    db.prepare(
      `INSERT INTO bot_subscribers (chat_id, started_at, start_payload) VALUES (?, ?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET start_payload = excluded.start_payload`,
    ).run(chatId, now, start[1] ?? null)
    db.prepare(`DELETE FROM optouts WHERE chat_id = ?`).run(chatId)
    return { kind: 'bot_start' }
  }
  if (isStop(text)) {
    db.prepare(`INSERT OR IGNORE INTO optouts (chat_id, at) VALUES (?, ?)`).run(chatId, now)
    return { kind: 'stop' }
  }
  db.prepare(`INSERT OR IGNORE INTO messages (chat_id, tg_message_id, direction, via, text, date) VALUES (?, ?, 'in', 'bot', ?, ?)`).run(
    chatId,
    m.message_id,
    text,
    m.date,
  )
  return { kind: 'ignored' }
}
