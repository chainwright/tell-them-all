import type { Db } from './db.ts'
import type { BotApi } from './telegram/botApi.ts'
import { reachFor } from './reach.ts'
import type { ActionRequest, ActionResponse, Card, CardKind, CardStatus, Topic } from '../shared/types.ts'

interface CardRow {
  id: number
  kind: CardKind
  chat_id: number
  quote: string
  draft: string
  item: string | null
  paid: number
  status: CardStatus
  created_at: number
  first_name: string
  topic: Topic | null
  fact_line: string | null
  missing: string | null
  told_text: string | null
  told_at: number | null
  asked_at: number | null
}

function toCard(db: Db, row: CardRow, nowS: number): Card {
  const reach = reachFor(db, row.chat_id, nowS, 'reply')
  return {
    id: row.id,
    kind: row.kind,
    chatId: row.chat_id,
    customer: row.first_name,
    quote: row.quote,
    draft: row.draft,
    channel: reach.channel,
    channelNote: reach.note,
    item: row.item ?? undefined,
    paid: row.kind === 'add_order' ? row.paid === 1 : undefined,
    ...(row.topic ? { topic: row.topic } : {}),
    ...(row.fact_line ? { factLine: row.fact_line } : {}),
    ...(row.missing ? { missing: row.missing } : {}),
    ...(row.told_text ? { toldText: row.told_text } : {}),
    ...(row.told_at ? { toldAt: row.told_at } : {}),
    ...(row.asked_at ? { askedAt: row.asked_at } : {}),
    status: row.status,
    createdAt: row.created_at,
  }
}

const CARD_SELECT = `SELECT k.id, k.kind, k.chat_id, k.quote, k.draft, k.item, k.paid, k.status, k.created_at, c.first_name,
                            k.topic, k.fact_line, k.missing, k.told_text, k.told_at, m.date AS asked_at
                       FROM cards k JOIN chats c ON c.chat_id = k.chat_id LEFT JOIN messages m ON m.id = k.message_id`

/** Waiting cards: pending oldest first, then the ones put off with Later. */
export function listInbox(db: Db, nowS = Math.floor(Date.now() / 1000)): Card[] {
  const rows = db
    .prepare(`${CARD_SELECT} WHERE k.status IN ('pending','failed','later') ORDER BY k.status = 'later', k.updated_at, k.id`)
    .all() as unknown as CardRow[]
  return rows.map((r) => toCard(db, r, nowS))
}

export function getCard(db: Db, id: number, nowS = Math.floor(Date.now() / 1000)): Card | undefined {
  const row = db.prepare(`${CARD_SELECT} WHERE k.id = ?`).get(id) as unknown as CardRow | undefined
  return row ? toCard(db, row, nowS) : undefined
}

export function shopConnected(db: Db): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM business_connections WHERE is_enabled = 1 LIMIT 1`).get())
}

/**
 * Applies one action from the glasses. Each clientActionId is applied at most once, so a
 * WebView that reloads mid-request and retries never sends a message twice.
 */
export async function actOnCard(db: Db, bot: BotApi, cardId: number, req: ActionRequest): Promise<ActionResponse> {
  const prior = db.prepare(`SELECT response FROM actions WHERE client_action_id = ?`).get(req.clientActionId) as
    | { response: string }
    | undefined
  if (prior) return JSON.parse(prior.response) as ActionResponse

  const nowS = Math.floor(Date.now() / 1000)
  const card = getCard(db, cardId, nowS)
  if (!card) return { ok: false, message: 'Card not found' }
  if (card.status === 'done') return { ok: false, message: `Already handled: ${card.customer}`, card }

  // Claim the id before any network call.
  db.prepare(`INSERT INTO actions (client_action_id, card_id, action, response, created_at) VALUES (?, ?, ?, ?, ?)`).run(
    req.clientActionId,
    cardId,
    req.action,
    JSON.stringify({ ok: false, message: 'In progress' }),
    nowS,
  )
  const res = await apply(db, bot, card, req, nowS)
  db.prepare(`UPDATE actions SET response = ? WHERE client_action_id = ?`).run(JSON.stringify(res), req.clientActionId)
  return res
}

async function apply(db: Db, bot: BotApi, card: Card, req: ActionRequest, nowS: number): Promise<ActionResponse> {
  if (req.action === 'done') {
    db.prepare(`UPDATE cards SET status = 'done', updated_at = ? WHERE id = ?`).run(nowS, card.id)
    return { ok: true, message: `Done: ${card.customer}`, card: getCard(db, card.id, nowS) }
  }

  if (req.action === 'later') {
    db.prepare(`UPDATE cards SET status = 'later', updated_at = ? WHERE id = ?`).run(nowS, card.id)
    return { ok: true, message: `Later: ${card.customer}`, card: getCard(db, card.id, nowS) }
  }

  if (req.action === 'add_order') {
    if (card.kind !== 'add_order' || !card.item) return { ok: false, message: 'Not an order card', card }
    db.prepare(
      `INSERT INTO orders (chat_id, item, paid, source_message_id, created_at, updated_at)
       SELECT chat_id, item, paid, message_id, ?, ? FROM cards WHERE id = ?`,
    ).run(nowS, nowS, card.id)
    // A customer who said STOP gets no automated confirmation.
    const stopped = db.prepare(`SELECT 1 FROM optouts WHERE chat_id = ?`).get(card.chatId)
    if (stopped) {
      db.prepare(`UPDATE cards SET status = 'done', updated_at = ? WHERE id = ?`).run(nowS, card.id)
      return { ok: true, message: `Order added · ${card.customer} said STOP, not messaged`, card: getCard(db, card.id, nowS) }
    }
    // The confirmation (with the deep link, privacy line and STOP) goes out with the same tap.
    const sent = await send(db, bot, card, req.text ?? card.draft, nowS)
    if (!sent.ok) db.prepare(`UPDATE cards SET status = 'done', updated_at = ? WHERE id = ?`).run(nowS, card.id)
    return { ok: true, message: `Order added · ${sent.message}`, card: getCard(db, card.id, nowS) }
  }

  if (req.action === 'send') {
    if (!(req.text ?? card.draft).trim()) return { ok: false, message: `Nothing to send yet: answer ${card.customer} by voice`, card }
    const sent = await send(db, bot, card, req.text ?? card.draft, nowS)
    return { ok: sent.ok, message: sent.message, card: getCard(db, card.id, nowS) }
  }

  return { ok: false, message: 'Unknown action', card }
}

async function send(db: Db, bot: BotApi, card: Card, text: string, nowS: number): Promise<{ ok: boolean; message: string }> {
  const reach = reachFor(db, card.chatId, nowS, 'reply')
  if (reach.channel === 'phone') {
    db.prepare(`UPDATE cards SET status = 'later', updated_at = ? WHERE id = ?`).run(nowS, card.id)
    return { ok: false, message: `Not sent: ${card.customer} - ${reach.note}. Reply from your phone.` }
  }
  try {
    const msg = await bot.sendMessage({
      chat_id: card.chatId,
      text,
      ...(reach.channel === 'chat' ? { business_connection_id: reach.businessConnectionId } : {}),
    })
    db.prepare(
      `INSERT OR IGNORE INTO messages (chat_id, tg_message_id, direction, via, text, date) VALUES (?, ?, 'out', ?, ?, ?)`,
    ).run(card.chatId, msg.message_id, reach.channel === 'chat' ? 'business' : 'bot', text, msg.date)
    db.prepare(`UPDATE chats SET last_out_at = ? WHERE chat_id = ?`).run(msg.date, card.chatId)
    db.prepare(`UPDATE cards SET status = 'done', draft = ?, updated_at = ? WHERE id = ?`).run(text, nowS, card.id)
    return { ok: true, message: `Sent to ${card.customer} via ${reach.channel}` }
  } catch (err) {
    db.prepare(`UPDATE cards SET status = 'failed', updated_at = ? WHERE id = ?`).run(nowS, card.id)
    const why = err instanceof Error ? err.message : 'error'
    return { ok: false, message: `Not sent: ${card.customer} - ${why}` }
  }
}
