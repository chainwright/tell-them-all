import type { Db } from './db.ts'
import type { Channel } from '../shared/types.ts'

/** Telegram lets a Business bot reply only in chats active in the last 24 hours. */
export const REPLY_WINDOW_S = 24 * 3600

export interface Reach {
  channel: Channel
  /** Short reason, written for the seller. */
  note: string
  businessConnectionId?: string
}

/**
 * Decides how one customer can be reached right now.
 *  - 'reply'  : the seller answers a message the customer just sent.
 *  - 'update' : an automated update the customer did not ask for in this chat (fan-out).
 * Order of preference: the seller's own chat (Business connection, 24 h rule), then the
 * shop bot (only if the customer opened it through the deep link), otherwise the phone.
 * STOP blocks every 'update'; a direct reply to the customer's own question is still allowed.
 */
export function reachFor(db: Db, chatId: number, nowS: number, purpose: 'reply' | 'update'): Reach {
  const chat = db
    .prepare(
      `SELECT c.first_name, c.last_in_at, c.business_connection_id AS bc,
              b.can_reply, b.is_enabled,
              (SELECT 1 FROM bot_subscribers s WHERE s.chat_id = c.chat_id) AS sub,
              (SELECT 1 FROM optouts o WHERE o.chat_id = c.chat_id) AS stop
         FROM chats c LEFT JOIN business_connections b ON b.id = c.business_connection_id
        WHERE c.chat_id = ?`,
    )
    .get(chatId) as
    | { first_name: string; last_in_at: number | null; bc: string | null; can_reply: number | null; is_enabled: number | null; sub: number | null; stop: number | null }
    | undefined

  if (!chat) return { channel: 'phone', note: 'unknown chat' }
  if (purpose === 'update' && chat.stop) return { channel: 'phone', note: 'said STOP' }

  const inWindow = chat.last_in_at !== null && nowS - chat.last_in_at < REPLY_WINDOW_S
  if (chat.bc && chat.is_enabled && chat.can_reply && inWindow) {
    return { channel: 'chat', note: 'your Telegram', businessConnectionId: chat.bc }
  }
  if (chat.sub) return { channel: 'bot', note: 'your shop bot' }

  if (!chat.bc || !chat.is_enabled) return { channel: 'phone', note: "can't message from here (shop bot not linked to this chat)" }
  if (!chat.can_reply) return { channel: 'phone', note: "can't message from here (shop bot may not reply)" }
  // Telegram lets the bot answer only within 24 h of their last message.
  return { channel: 'phone', note: "can't message from here (no message from them in 24 h)" }
}

export interface RecipientSplit {
  chat: number[]
  bot: number[]
  phone: Array<{ chatId: number; note: string }>
}

/** Splits a fan-out list by channel, never dropping anyone silently. */
export function splitRecipients(db: Db, chatIds: number[], nowS: number): RecipientSplit {
  const split: RecipientSplit = { chat: [], bot: [], phone: [] }
  for (const id of chatIds) {
    const r = reachFor(db, id, nowS, 'update')
    if (r.channel === 'chat') split.chat.push(id)
    else if (r.channel === 'bot') split.bot.push(id)
    else split.phone.push({ chatId: id, note: r.note })
  }
  return split
}

/** Who gets it how, in words: "2 from your Telegram, 6 from your shop bot, 1 you tell from your phone". */
export function splitLine(split: RecipientSplit): string {
  const parts: string[] = []
  if (split.chat.length) parts.push(`${split.chat.length} from your Telegram`)
  if (split.bot.length) parts.push(`${split.bot.length} from your shop bot`)
  if (split.phone.length) parts.push(`${split.phone.length} you tell from your phone`)
  return parts.length === 1 && !split.phone.length ? `All ${parts[0]}` : parts.join(', ')
}

/**
 * How the seller's reply on one card can go out. On top of `reachFor`:
 *  - a reminder is told from her phone, never sent from here;
 *  - after STOP nothing automated goes out: not the resend of an update (ask-again), not an order
 *    confirmation, and not an answer to a question the customer asked before they said STOP.
 *    Only a question they asked after it can still be answered from here.
 */
export function cardReach(db: Db, card: { kind: string; chatId: number; askedAt?: number }, nowS: number): Reach {
  if (card.kind === 'remind') return { channel: 'phone', note: 'tell from your phone' }
  const stop = (db.prepare(`SELECT at FROM optouts WHERE chat_id = ?`).get(card.chatId) as { at: number } | undefined)?.at
  if (stop !== undefined && (card.kind === 'ask_again' || card.kind === 'add_order' || card.askedAt === undefined || card.askedAt <= stop)) {
    return { channel: 'phone', note: 'said STOP, so nothing goes out from here' }
  }
  return reachFor(db, card.chatId, nowS, 'reply')
}
