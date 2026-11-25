import { createHash } from 'node:crypto'
import type { Db } from './db.ts'
import type { BotApi } from './telegram/botApi.ts'
import { TelegramApiError } from './telegram/botApi.ts'
import { reachFor } from './reach.ts'
import { CANCEL_WINDOW_MS, type ActionRequest, type ActionResponse, type Card, type CardKind, type CardStatus, type Topic } from '../shared/types.ts'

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
  send_at: number | null
  result: string | null
}

function toCard(db: Db, row: CardRow, nowS: number, nowMs: number): Card {
  // A reminder is told from the seller's phone, never sent from here (they said STOP, or can't be reached).
  const reach = row.kind === 'remind' ? { channel: 'phone' as const, note: 'tell from your phone' } : reachFor(db, row.chat_id, nowS, 'reply')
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
    paid: row.kind === 'add_order' || row.kind === 'paid' ? row.paid === 1 : undefined,
    ...(row.topic ? { topic: row.topic } : {}),
    ...(row.fact_line ? { factLine: row.fact_line } : {}),
    ...(row.missing ? { missing: row.missing } : {}),
    ...(row.told_text ? { toldText: row.told_text } : {}),
    ...(row.told_at ? { toldAt: row.told_at } : {}),
    ...(row.asked_at ? { askedAt: row.asked_at } : {}),
    status: row.status,
    createdAt: row.created_at,
    ...(row.status === 'scheduled' && row.send_at ? { msLeft: Math.max(0, row.send_at - nowMs) } : {}),
    ...(row.result ? { result: row.result } : {}),
  }
}

const CARD_SELECT = `SELECT k.id, k.kind, k.chat_id, k.quote, k.draft, k.item, k.paid, k.status, k.created_at, c.first_name,
                            k.topic, k.fact_line, k.missing, k.told_text, k.told_at, m.date AS asked_at, k.send_at, k.result
                       FROM cards k JOIN chats c ON c.chat_id = k.chat_id LEFT JOIN messages m ON m.id = k.message_id`

/** Cards the glasses list: waiting, counting down or sending, unclear, then the ones put off with Later. */
export const OPEN_STATUSES = `('pending','failed','later','scheduled','sending','unknown')`

/** Waiting cards: pending oldest first, then the ones put off with Later. */
export function listInbox(db: Db, nowS = Math.floor(Date.now() / 1000)): Card[] {
  const rows = db
    .prepare(`${CARD_SELECT} WHERE k.status IN ${OPEN_STATUSES} ORDER BY k.status = 'later', k.updated_at, k.id`)
    .all() as unknown as CardRow[]
  return rows.map((r) => toCard(db, r, nowS, Date.now()))
}

export function getCard(db: Db, id: number, nowS = Math.floor(Date.now() / 1000)): Card | undefined {
  const row = db.prepare(`${CARD_SELECT} WHERE k.id = ?`).get(id) as unknown as CardRow | undefined
  return row ? toCard(db, row, nowS, Date.now()) : undefined
}

export function shopConnected(db: Db): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM business_connections WHERE is_enabled = 1 LIMIT 1`).get())
}

/** The key of one approved message: this card, this exact text. */
export function sendKey(cardId: number, text: string): string {
  return `card:${cardId}:${createHash('sha256').update(text).digest('hex').slice(0, 32)}`
}

const CHANNEL_WORDS: Record<string, string> = { chat: 'from your Telegram', bot: 'from your shop bot' }

export interface CardServiceDeps {
  db: Db
  bot: BotApi
  /** Cancel window for Send and add-order, ms. 0 = send at once (tests). */
  windowMs?: number
  now?: () => number
  log?: (line: string) => void
  /** Called after a card changed the shop's facts (an order went on the list). */
  onChanged?: () => void
}

/**
 * One-to-one actions from the glasses. Send and add-order go out only with the exact text the
 * glasses showed, wait out the same cancel window as a fan-out, and are sent by the server, so a
 * WebView that dies in the window does not stop (or repeat) them. Each clientActionId is applied
 * at most once, and each approved message (card + text) is sent at most once: a call that did not
 * answer is marked "check the chat", never retried on its own.
 */
export class CardService {
  private readonly db: Db
  private readonly bot: BotApi
  private readonly windowMs: number
  private readonly now: () => number
  private readonly log: (line: string) => void
  private readonly onChanged: () => void
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>()
  private readonly running = new Map<number, Promise<ActionResponse>>()
  private stopped = false

  constructor(d: CardServiceDeps) {
    this.db = d.db
    this.bot = d.bot
    this.windowMs = d.windowMs ?? CANCEL_WINDOW_MS
    this.now = d.now ?? Date.now
    this.log = d.log ?? (() => {})
    this.onChanged = d.onChanged ?? (() => {})
  }

  get(id: number): Card | undefined {
    return getCard(this.db, id)
  }

  async act(cardId: number, req: ActionRequest): Promise<ActionResponse> {
    const prior = this.db.prepare(`SELECT response FROM actions WHERE client_action_id = ?`).get(req.clientActionId) as
      | { response: string }
      | undefined
    if (prior) return JSON.parse(prior.response) as ActionResponse

    const card = getCard(this.db, cardId)
    if (!card) return { ok: false, message: 'Card not found' }
    // Claim the id before any network call.
    this.db
      .prepare(`INSERT INTO actions (client_action_id, card_id, action, response, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(req.clientActionId, cardId, req.action, JSON.stringify({ ok: false, message: 'In progress' }), Math.floor(this.now() / 1000))
    const res = await this.apply(card, req)
    this.db.prepare(`UPDATE actions SET response = ? WHERE client_action_id = ?`).run(JSON.stringify(res), req.clientActionId)
    return res
  }

  private setStatus(id: number, status: CardStatus, extra = '', ...args: Array<string | number | null>): void {
    this.db.prepare(`UPDATE cards SET status = ?, updated_at = ?${extra} WHERE id = ?`).run(status, Math.floor(this.now() / 1000), ...args, id)
  }

  private async apply(card: Card, req: ActionRequest): Promise<ActionResponse> {
    const who = card.customer
    if (req.action === 'cancel') {
      if (card.status !== 'scheduled') {
        const why = card.status === 'done' || card.status === 'sending' ? 'Too late: already sent' : 'Nothing to cancel'
        return { ok: false, message: why, card }
      }
      clearTimeout(this.timers.get(card.id))
      this.timers.delete(card.id)
      const prev = (this.db.prepare(`SELECT prev_status FROM cards WHERE id = ?`).get(card.id) as { prev_status: string | null }).prev_status
      this.setStatus(card.id, (prev as CardStatus | null) ?? 'pending', ', send_at = NULL, send_text = NULL, send_action = NULL, result = ?', `Cancelled. Nothing was sent to ${who}.`)
      this.log(`card ${card.id} cancelled in the window`)
      return { ok: true, message: `Cancelled. Nothing was sent to ${who}.`, card: getCard(this.db, card.id) }
    }
    if (card.status === 'done') return { ok: false, message: `Already handled: ${who}`, card }
    if (card.status === 'scheduled' || card.status === 'sending') return { ok: false, message: `Already sending to ${who}`, card }

    if (req.action === 'done') {
      this.setStatus(card.id, 'done')
      return { ok: true, message: `Done: ${who}`, card: getCard(this.db, card.id) }
    }
    if (req.action === 'later') {
      this.setStatus(card.id, 'later')
      return { ok: true, message: `Later: ${who}`, card: getCard(this.db, card.id) }
    }
    if (req.action === 'mark_paid') {
      if (card.kind !== 'paid' || !card.item) return { ok: false, message: 'Not a payment card', card }
      const nowS = Math.floor(this.now() / 1000)
      this.db.prepare(`UPDATE orders SET paid = 1, updated_at = ? WHERE chat_id = ? AND item = ? AND status = 'open'`).run(nowS, card.chatId, card.item)
      this.setStatus(card.id, 'done')
      return { ok: true, message: `Marked paid: ${who} · ${card.item}`, card: getCard(this.db, card.id) }
    }
    if (req.action !== 'send' && req.action !== 'add_order') return { ok: false, message: 'Unknown action', card }
    if (card.status === 'unknown') {
      return { ok: false, message: `Not sure the last message reached ${who}. Check the chat on your phone, then tap Done.`, card }
    }
    if (req.action === 'add_order' && (card.kind !== 'add_order' || !card.item)) return { ok: false, message: 'Not an order card', card }

    // What goes out is what the glasses showed: the voice text she approved, or the draft as it was drawn.
    const text = req.text ?? card.draft
    if (req.text === undefined && req.shown !== card.draft) {
      this.log(`card ${card.id} ${req.action} refused: draft changed since it was shown`)
      return { ok: false, stale: true, message: `${who}'s reply changed - look again`, card }
    }
    const stopped = Boolean(this.db.prepare(`SELECT 1 FROM optouts WHERE chat_id = ?`).get(card.chatId))
    const reach = card.kind === 'remind' ? { channel: 'phone' as const, note: 'tell from your phone' } : reachFor(this.db, card.chatId, Math.floor(this.now() / 1000), 'reply')
    const message = req.action === 'send' || (!stopped && reach.channel !== 'phone')
    if (req.action === 'send' && !text.trim()) return { ok: false, message: `Nothing to send yet: answer ${who} by voice`, card }
    if (req.action === 'send' && reach.channel === 'phone') {
      this.setStatus(card.id, 'later')
      return { ok: false, message: `Not sent: ${who} - ${reach.note}. Reply from your phone.`, card: getCard(this.db, card.id) }
    }
    // Nothing goes out (order only, no message): no window needed.
    // "Paid" goes on the list only when the seller says so (she checked her bank), never on the customer's word.
    this.db.prepare(`UPDATE cards SET send_paid = ? WHERE id = ?`).run(req.paid ? 1 : 0, card.id)
    if (!message) return this.fire(card.id, { action: 'add_order', text: '', quiet: true })

    const sendAt = this.now() + this.windowMs
    this.db
      .prepare(`UPDATE cards SET prev_status = status, status = 'scheduled', send_at = ?, send_text = ?, send_action = ?, result = NULL, updated_at = ? WHERE id = ?`)
      .run(sendAt, text, req.action, Math.floor(this.now() / 1000), card.id)
    if (this.windowMs <= 0) return this.fire(card.id)
    this.arm(card.id, this.windowMs)
    this.log(`card ${card.id} ${req.action} accepted: goes out in ${this.windowMs} ms`)
    return { ok: true, message: `Sending to ${who} in ${Math.round(this.windowMs / 1000)}s`, card: getCard(this.db, card.id) }
  }

  private arm(id: number, ms: number): void {
    if (this.stopped) return
    clearTimeout(this.timers.get(id))
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id)
        void this.fire(id)
      }, ms),
    )
  }

  /** Resumes after a server restart: a send that was mid-call is "check the chat", one still waiting goes out on time. */
  resume(): void {
    this.db
      .prepare(`UPDATE cards SET status = 'unknown', result = 'Not sure it went out - check the chat' WHERE status = 'sending'`)
      .run()
    this.db.prepare(`UPDATE sends SET status = 'unknown' WHERE status = 'sending'`).run()
    const rows = this.db.prepare(`SELECT id, send_at FROM cards WHERE status = 'scheduled'`).all() as Array<{ id: number; send_at: number | null }>
    for (const r of rows) this.arm(r.id, Math.max(0, (r.send_at ?? 0) - this.now()))
  }

  stop(): void {
    this.stopped = true
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
  }

  /** Waits for a running send (tests). */
  async settle(id: number): Promise<void> {
    await this.running.get(id)
  }

  private fire(id: number, direct?: { action: 'add_order'; text: string; quiet: true }): Promise<ActionResponse> {
    const existing = this.running.get(id)
    if (existing) return existing
    const p = this.deliver(id, direct).finally(() => this.running.delete(id))
    this.running.set(id, p)
    return p
  }

  private async deliver(id: number, direct?: { action: 'add_order'; text: string; quiet: true }): Promise<ActionResponse> {
    if (!direct) {
      const claimed = this.db.prepare(`UPDATE cards SET status = 'sending' WHERE id = ? AND status = 'scheduled'`).run(id)
      if (claimed.changes === 0) return { ok: false, message: 'Cancelled', card: getCard(this.db, id) } // cancelled or closed meanwhile
    }
    const row = this.db.prepare(`SELECT send_text, send_action FROM cards WHERE id = ?`).get(id) as { send_text: string | null; send_action: string | null }
    const card = getCard(this.db, id)!
    const action = direct?.action ?? (row.send_action === 'add_order' ? 'add_order' : 'send')
    const text = direct ? direct.text : (row.send_text ?? '')
    const nowS = Math.floor(this.now() / 1000)
    const finish = (status: CardStatus, ok: boolean, message: string): ActionResponse => {
      this.setStatus(id, status, ', send_at = NULL, result = ?', message)
      this.log(`card ${id} ${action} -> ${status}`)
      return { ok, message, card: getCard(this.db, id) }
    }

    let prefix = ''
    if (action === 'add_order') {
      this.db
        .prepare(`INSERT INTO orders (chat_id, item, paid, source_message_id, created_at, updated_at) SELECT chat_id, item, COALESCE(send_paid, 0), message_id, ?, ? FROM cards WHERE id = ?`)
        .run(nowS, nowS, id)
      // One sold: the stock count she gave goes down by one (at 0 it is sold out).
      this.db
        .prepare(
          `UPDATE stock SET count = MAX(count - 1, 0), available = CASE WHEN count - 1 <= 0 THEN 0 ELSE available END, source = 'order', updated_at = ?
            WHERE item = (SELECT item FROM cards WHERE id = ?) AND count IS NOT NULL`,
        )
        .run(nowS, id)
      this.onChanged()
      prefix = 'Order added · '
      const stopped = this.db.prepare(`SELECT 1 FROM optouts WHERE chat_id = ?`).get(card.chatId)
      if (stopped) return finish('done', true, `${prefix}${card.customer} said STOP, not messaged`)
      if (direct?.quiet) return finish('done', true, `${prefix}Not sent: ${card.customer} - ${card.channelNote}`)
    }

    const reach = reachFor(this.db, card.chatId, nowS, 'reply')
    if (reach.channel === 'phone') {
      // The 24 h window closed while it waited. Nothing went out.
      return finish(action === 'add_order' ? 'done' : 'later', false, `${prefix}Not sent: ${card.customer} - ${reach.note}. Reply from your phone.`)
    }

    // One approved message (this card, this text) is sent at most once.
    const key = sendKey(id, text)
    const prev = this.db.prepare(`SELECT status FROM sends WHERE key = ?`).get(key) as { status: string } | undefined
    if (prev && prev.status !== 'failed') {
      return prev.status === 'sent'
        ? finish('done', true, `${prefix}Already sent to ${card.customer}`)
        : finish('unknown', false, `${prefix}Not sure it reached ${card.customer} - check the chat`)
    }
    this.db
      .prepare(`INSERT INTO sends (key, card_id, status, at) VALUES (?, ?, 'sending', ?) ON CONFLICT(key) DO UPDATE SET status = 'sending', at = excluded.at`)
      .run(key, id, nowS)
    try {
      const msg = await this.bot.sendMessage({
        chat_id: card.chatId,
        text,
        ...(reach.channel === 'chat' ? { business_connection_id: reach.businessConnectionId } : {}),
      })
      this.db.prepare(`UPDATE sends SET status = 'sent', tg_message_id = ? WHERE key = ?`).run(msg.message_id, key)
      this.db
        .prepare(`INSERT OR IGNORE INTO messages (chat_id, tg_message_id, direction, via, text, date) VALUES (?, ?, 'out', ?, ?, ?)`)
        .run(card.chatId, msg.message_id, reach.channel === 'chat' ? 'business' : 'bot', text, msg.date)
      this.db.prepare(`UPDATE chats SET last_out_at = ? WHERE chat_id = ?`).run(msg.date, card.chatId)
      this.db.prepare(`UPDATE cards SET draft = ? WHERE id = ?`).run(text, id)
      return finish('done', true, `${prefix}Sent to ${card.customer} ${CHANNEL_WORDS[reach.channel]}`)
    } catch (err) {
      const definite = err instanceof TelegramApiError && err.code >= 400 && err.code < 500
      const why = err instanceof Error ? err.message : 'error'
      if (definite) {
        // Telegram refused it: nothing went out, trying again is safe.
        this.db.prepare(`UPDATE sends SET status = 'failed' WHERE key = ?`).run(key)
        return finish(action === 'add_order' ? 'done' : 'failed', false, `${prefix}Not sent: ${card.customer} - ${why}`)
      }
      // No answer: it may have gone out. Never sent again on its own.
      this.db.prepare(`UPDATE sends SET status = 'unknown' WHERE key = ?`).run(key)
      return finish('unknown', false, `${prefix}Not sure it reached ${card.customer} - check the chat`)
    }
  }
}

/** One action applied at once, with no cancel window (tests, scripts). */
export async function actOnCard(db: Db, bot: BotApi, cardId: number, req: ActionRequest): Promise<ActionResponse> {
  return new CardService({ db, bot, windowMs: 0 }).act(cardId, req)
}
