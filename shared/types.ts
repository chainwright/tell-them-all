// Types shared by the glasses app and the server. Keep this file free of runtime code
// that depends on Node or the browser.

/** How a message can reach one customer. */
export type Channel = 'chat' | 'bot' | 'phone'

export type CardKind = 'reply' | 'add_order'

export type CardStatus = 'pending' | 'later' | 'done' | 'failed'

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
  /** For add_order cards: the customer said they paid. */
  paid?: boolean
  status: CardStatus
  createdAt: number
}

export interface InboxResponse {
  shopConnected: boolean
  cards: Card[]
}

export type CardAction = 'send' | 'later' | 'add_order'

export interface ActionRequest {
  action: CardAction
  /** Client-generated id; the server applies each id at most once. */
  clientActionId: string
  /** Optional replacement text (from Edit). */
  text?: string
}

export interface ActionResponse {
  ok: boolean
  /** Short line for the glasses, e.g. "Sent to Anna via chat". */
  message: string
  card?: Card
}
