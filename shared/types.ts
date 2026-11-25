// Types shared by the glasses app and the server. Keep this file free of runtime code
// that depends on Node or the browser.

/** How a message can reach one customer. */
export type Channel = 'chat' | 'bot' | 'phone'

/**
 * reply: a plain holding reply · add_order: an order seen in the chat · remind: tell from the phone
 * answer: a question answered from the seller's own list · ask_again: asked again after an update
 * exception: not in the list (or a fact is missing): the seller answers by voice
 * paid: a customer says they paid for an order on the list; only the seller marks it paid
 * media: a message with no text (voice note, photo, sticker): it can't be shown on the glasses, she opens her phone
 */
export type CardKind = 'reply' | 'add_order' | 'remind' | 'answer' | 'ask_again' | 'exception' | 'paid' | 'media'

/** What a customer's question is about. */
export type Topic = 'stock' | 'shipping' | 'status' | 'price' | 'other'

/**
 * scheduled: Send tapped, inside the cancel window · sending: the call to Telegram is running
 * unknown: the call did not answer (timeout, network): it may or may not have gone out, so it is never sent again on its own
 */
export type CardStatus = 'pending' | 'later' | 'done' | 'failed' | 'scheduled' | 'sending' | 'unknown'

/** Send and add-order wait this long before anything goes out; double tap cancels. Same as a fan-out. */
export const CANCEL_WINDOW_MS = 5000

export interface Card {
  id: number
  kind: CardKind
  chatId: number
  customer: string
  /** What the customer wrote (trimmed for the display). */
  quote: string
  /** The exact message that goes out on Send. */
  draft: string
  channel: Channel
  /** Why this channel; shown when the customer can't be reached from the glasses. */
  channelNote: string
  /** For add_order cards: the item we think was ordered. */
  item?: string
  /** For add_order / paid cards: the customer SAYS they paid. Their claim, not a fact, until the seller confirms. */
  paid?: boolean
  topic?: Topic
  /** The row of the seller's own list the draft is built from ("Your list: blue mug - 2 left"). */
  factLine?: string
  /** What is missing from the list, so the seller answers herself ("No stock count for green vase"). */
  missing?: string
  /** ask_again: the last update this customer got, and when (unix seconds). */
  toldText?: string
  toldAt?: number
  /** When the customer wrote the quoted message (unix seconds). */
  askedAt?: number
  status: CardStatus
  createdAt: number
  /** status 'scheduled': milliseconds left in the cancel window. */
  msLeft?: number
  /** The outcome of the last Send / Add, written for the glasses ("Sent to Anna from your Telegram"). */
  result?: string
}

export interface InboxResponse {
  shopConnected: boolean
  cards: Card[]
  /** Open one-to-many updates (draft, counting down, sending). */
  fanouts?: Fanout[]
}

export type CardAction = 'send' | 'later' | 'add_order' | 'done' | 'cancel' | 'mark_paid'

export interface ActionRequest {
  action: CardAction
  /** Client-generated id; the server applies each id at most once. */
  clientActionId: string
  /** Replacement text (from Edit by voice): exactly what the glasses showed, and what goes out. */
  text?: string
  /**
   * Send / add_order without `text`: the exact draft the glasses showed. The server refuses
   * (stale) when its draft is not this text any more, so nothing unseen goes out.
   */
  shown?: string
  /** add_order: the seller's own answer to "is it paid?" (checked her bank). Default: not paid. */
  paid?: boolean
}

export interface ActionResponse {
  ok: boolean
  /** Short line for the glasses, e.g. "Sent to Anna via chat". */
  message: string
  card?: Card
  /** The card changed since the glasses drew it: nothing was sent, show the fresh card. */
  stale?: boolean
}

// ---- one-to-many updates ("batch shipped") ----

export type FactKind = 'shipped' | 'delay' | 'sold_out' | 'back' | 'pickup_closed'

/**
 * failed: Telegram refused it (4xx): nothing went out · not_sent: can't be messaged from here
 * unknown: the call did not answer (timeout, 5xx, a restart mid-call): it may have gone out, so it is never sent again on its own
 */
export type RecipientStatus = 'pending' | 'sent' | 'failed' | 'not_sent' | 'skipped' | 'cancelled' | 'unknown'

export interface FanoutRecipient {
  chatId: number
  name: string
  channel: Channel
  /** Why this channel ("your chat", "shop bot", "quiet 24 h+, not on shop bot"). */
  note: string
  /** The exact text this person gets. */
  text: string
  /** Bought (has an open order) or asked (wrote about it, no order). */
  why: 'bought' | 'asked'
  /** Removed by the seller in the preview. */
  skip: boolean
  status: RecipientStatus
  error?: string
}

export type FanoutStatus = 'draft' | 'scheduled' | 'sending' | 'sent' | 'cancelled' | 'later'

export interface Fanout {
  id: number
  kind: FactKind
  /** What the seller said, as heard. */
  heard: string
  /** e.g. "9 orders -> SHIPPED". */
  headline: string
  /** e.g. "7 bought + 1 asked = 8". */
  arithmetic: string
  /** e.g. "Send 9: 6 bot · 2 chat · 1 phone". */
  split: string
  /** "shipped" drafts, one line in plain words: "No tracking number yet: Lena · 4 have one". */
  tracking?: string
  status: FanoutStatus
  /** Milliseconds left in the cancel window (status 'scheduled'). */
  msLeft?: number
  recipients: FanoutRecipient[]
  createdAt: number
  /** Accepted (Send tapped) to last message out, in ms; set once status is 'sent'. */
  sendMs?: number
}

export type FanoutAction = 'send' | 'cancel' | 'skip' | 'unskip' | 'later' | 'remind'

export interface FanoutActionRequest {
  action: FanoutAction
  clientActionId: string
  /** For skip / unskip. */
  chatId?: number
  /** Send: every message the glasses showed (who, exact text). Refused as stale if it is not what would go out. */
  shown?: Array<{ chatId: number; text: string }>
}

export interface FanoutActionResponse {
  ok: boolean
  message: string
  fanout?: Fanout
  /** The update changed since the glasses drew it: nothing was sent. */
  stale?: boolean
}

export type VoicePurpose = 'fact' | 'reply'

export interface VoiceEndResponse {
  ok: boolean
  /** What speech-to-text heard (empty if nothing). */
  transcript: string
  /** Short line for the glasses. */
  message: string
  /** Set when the phrase was a shop fact: the draft update to review. */
  fanout?: Fanout
  /** Seconds of audio received. */
  seconds: number
  /** Speech-to-text time in ms. */
  sttMs: number
}
