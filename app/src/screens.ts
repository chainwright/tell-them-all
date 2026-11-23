// Pure screen logic for the glasses: state + input -> new state + effects, and state -> view.
// No SDK calls here, so it runs under `node --test`.
import type { Card, CardAction } from '../../shared/types.ts'

export const LINE = 46 // characters per display line we design for

export type SetupReason = 'connecting' | 'no_server' | 'not_paired' | 'no_shop'

export type Screen =
  | { name: 'setup'; reason: SetupReason }
  | { name: 'inbox' }
  | { name: 'card'; cardId: number }
  | { name: 'edit'; cardId: number; listening: boolean; heardMs: number; micError?: boolean }
  | { name: 'result'; text: string; ok: boolean }
  | { name: 'privacy' }

export interface State {
  screen: Screen
  cards: Card[]
  shopConnected: boolean
}

export type Input =
  | { type: 'click'; index?: number; itemName?: string }
  | { type: 'double' }
  | { type: 'long' }
  | { type: 'long_release' }
  | { type: 'menu'; id: number }
  | { type: 'audio'; ms: number }
  | { type: 'mic_failed' }
  | { type: 'timeout' }

export type Effect =
  | { type: 'exit' }
  | { type: 'refresh' }
  | { type: 'act'; cardId: number; action: CardAction; text?: string }
  | { type: 'mic'; on: boolean }

export interface MenuItem {
  itemName: string
  itemID: number
}

/** What main.ts draws. `layout` changes force a rebuild; same layout + new text = in-place upgrade. */
export interface View {
  layout: 'text' | 'textlist'
  /** Text block (top part on textlist pages). */
  text: string
  /** Our own action list (Send / Edit / Later ...). Event capture sits here when present. */
  items?: string[]
  /** Secondary actions only (contextual menu, drawn by the OS on top). */
  menu: MenuItem[]
  /** Text brightness 0-4 for the text block. */
  textColor?: number
}

export const MENU_REFRESH = 1
export const MENU_PRIVACY = 2
const MAIN_MENU: MenuItem[] = [
  { itemName: 'Refresh', itemID: MENU_REFRESH },
  { itemName: 'Privacy', itemID: MENU_PRIVACY },
]

export const PRIVACY_TEXT = [
  'Privacy',
  'The server keeps chat messages only to build',
  'your order list. Customers can reply STOP',
  'to get no updates. Nothing is sent without',
  'your tap. Disconnect the bot any time in',
  'Telegram > Settings > Business > Chatbots.',
  '',
  'double tap = back',
].join('\n')

/** The firmware font has no emoji; the simulator draws them as empty boxes. Drop them. */
export function displaySafe(s: string): string {
  return s.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{1F3FB}-\u{1F3FF}]/gu, '')
}

export function cut(s: string, n: number): string {
  const one = displaySafe(s).replace(/\s+/g, ' ').trim()
  return one.length <= n ? one : one.slice(0, n - 1).trimEnd() + '…'
}

/** The simulator rejects a list item over 63 UTF-8 bytes (Cyrillic = 2 bytes a letter). */
export const LIST_ITEM_BYTES = 63
const enc = new TextEncoder()

export function cutBytes(s: string, maxBytes = LIST_ITEM_BYTES): string {
  const one = displaySafe(s).replace(/\s+/g, ' ').trim()
  if (enc.encode(one).length <= maxBytes) return one
  const budget = maxBytes - enc.encode('…').length
  let out = ''
  let used = 0
  for (const ch of one) {
    const b = enc.encode(ch).length
    if (used + b > budget) break
    out += ch
    used += b
  }
  return out.trimEnd() + '…'
}

type CardChoice = CardAction | 'edit'

export function cardChoices(card: Card): Array<{ label: string; choice: CardChoice }> {
  if (card.channel === 'phone') {
    // Can't message them from here, but the order can still go on the list.
    return card.kind === 'add_order'
      ? [{ label: 'Add order, no message', choice: 'add_order' }, { label: 'Later', choice: 'later' }]
      : [{ label: 'Later', choice: 'later' }]
  }
  const first: CardChoice = card.kind === 'add_order' ? 'add_order' : 'send'
  const firstLabel = card.kind === 'add_order' ? `Add order + tell ${card.customer}` : `Send to ${card.customer}`
  return [
    { label: cutBytes(cut(firstLabel, 40)), choice: first },
    { label: 'Edit', choice: 'edit' },
    { label: 'Later', choice: 'later' },
  ]
}

export function inboxLabel(card: Card): string {
  const prefix = card.status === 'later' ? 'Later · ' : card.status === 'failed' ? 'Not sent · ' : ''
  const what = card.kind === 'add_order' ? `order? ${card.item ?? ''}` : card.quote
  return cutBytes(cut(`${prefix}${card.customer}: ${what}`, LINE))
}

function find(state: State, id: number): Card | undefined {
  return state.cards.find((c) => c.id === id)
}

export function isRoot(screen: Screen): boolean {
  return screen.name === 'inbox' || screen.name === 'setup'
}

export function reduce(state: State, input: Input): { state: State; effects: Effect[] } {
  const s = state.screen
  const to = (screen: Screen, effects: Effect[] = []) => ({ state: { ...state, screen }, effects })

  if (input.type === 'menu') {
    if (input.id === MENU_REFRESH) return { state, effects: [{ type: 'refresh' }] }
    if (input.id === MENU_PRIVACY) return to({ name: 'privacy' })
    return { state, effects: [] }
  }

  if (input.type === 'double') {
    // Root: the system exit dialog. Everywhere else: one step back.
    if (isRoot(s)) return { state, effects: [{ type: 'exit' }] }
    if (s.name === 'edit') return to({ name: 'card', cardId: s.cardId }, s.listening ? [{ type: 'mic', on: false }] : [])
    return to({ name: 'inbox' })
  }

  switch (s.name) {
    case 'setup':
      if (input.type === 'click') return { state, effects: [{ type: 'refresh' }] }
      break
    case 'inbox':
      if (input.type === 'click' && state.cards.length > 0) {
        const card = pickByLabel(state.cards.map(inboxLabel), input, state.cards)
        if (card) return to({ name: 'card', cardId: card.id })
      }
      break
    case 'card': {
      const card = find(state, s.cardId)
      if (!card) return to({ name: 'inbox' })
      if (input.type === 'click') {
        const choices = cardChoices(card)
        const picked = pickByLabel(
          choices.map((c) => c.label),
          input,
          choices,
        )
        if (!picked) break
        if (picked.choice === 'edit') return to({ name: 'edit', cardId: card.id, listening: false, heardMs: 0 })
        const verb = picked.choice === 'later' ? 'Saving' : 'Sending to'
        return to({ name: 'result', text: `${verb} ${card.customer}…`, ok: true }, [
          { type: 'act', cardId: card.id, action: picked.choice },
        ])
      }
      break
    }
    case 'edit':
      if (input.type === 'long') return to({ ...s, listening: true, heardMs: 0, micError: false }, [{ type: 'mic', on: true }])
      if (input.type === 'mic_failed') return to({ ...s, listening: false, micError: true })
      if (input.type === 'long_release' && s.listening) return to({ ...s, listening: false }, [{ type: 'mic', on: false }])
      if (input.type === 'audio' && s.listening) return to({ ...s, heardMs: s.heardMs + input.ms })
      break
    case 'result':
      if (input.type === 'click' || input.type === 'timeout') return to({ name: 'inbox' }, [{ type: 'refresh' }])
      break
    case 'privacy':
      break
  }
  return { state, effects: [] }
}

/** Lists report the clicked row by index, by name, or (in some hosts) not at all; default to the first row. */
function pickByLabel<T>(labels: string[], input: { index?: number; itemName?: string }, values: T[]): T | undefined {
  if (input.itemName) {
    const i = labels.indexOf(input.itemName)
    if (i >= 0) return values[i]
  }
  const i = input.index ?? 0
  return values[i]
}

/** After fresh data arrives: keep the screen if it still makes sense. */
export function withCards(state: State, cards: Card[], shopConnected: boolean): State {
  let screen = state.screen
  if (screen.name === 'setup') screen = shopConnected ? { name: 'inbox' } : { name: 'setup', reason: 'no_shop' }
  if ((screen.name === 'card' || screen.name === 'edit') && !cards.some((c) => c.id === (screen as { cardId: number }).cardId)) {
    screen = { name: 'inbox' }
  }
  return { screen, cards, shopConnected }
}

const SETUP_TEXT: Record<SetupReason, string[]> = {
  connecting: ['Tell-them-all', '', 'Connecting to your shop server…'],
  no_server: [
    'Tell-them-all',
    "Can't reach your shop server.",
    'On your phone, open Tell-them-all in the',
    'Even app and check the server address.',
  ],
  not_paired: ['Tell-them-all', 'Not paired yet.', 'On your phone, open Tell-them-all in the', 'Even app and enter the pairing key.'],
  no_shop: [
    'Tell-them-all',
    'No Telegram shop connected yet.',
    'In Telegram: Settings > Business > Chatbots,',
    'add your shop bot. Then tap here.',
  ],
}

export function view(state: State): View {
  const s = state.screen
  switch (s.name) {
    case 'setup':
      return { layout: 'text', text: [...SETUP_TEXT[s.reason], '', 'tap = retry · double tap = exit'].join('\n'), menu: [] }
    case 'inbox': {
      if (state.cards.length === 0) {
        return {
          layout: 'text',
          text: ['Nothing waiting.', 'New Telegram chats show up here.', '', 'double tap = exit'].join('\n'),
          menu: MAIN_MENU,
        }
      }
      const waiting = state.cards.filter((c) => c.status !== 'later').length
      const head = waiting === state.cards.length ? `${waiting} waiting · oldest first` : `${waiting} waiting · ${state.cards.length - waiting} later`
      return { layout: 'textlist', text: head, items: state.cards.slice(0, 20).map(inboxLabel), menu: MAIN_MENU }
    }
    case 'card': {
      const card = find(state, s.cardId)
      if (!card) return view({ ...state, screen: { name: 'inbox' } })
      const lines = [`${card.customer}: "${cut(card.quote, 120)}"`]
      if (card.kind === 'add_order') lines.push(`Add to orders: ${card.item ?? '?'}${card.paid ? ' · paid' : ' · not paid yet'}`)
      if (card.channel === 'phone') {
        lines.push(`Can't message from here: ${card.channelNote}.`, 'Reply from your phone.')
      } else {
        lines.push(`Reply via ${card.channel === 'chat' ? 'your chat' : 'shop bot'}: "${cut(card.draft, 150)}"`)
      }
      return { layout: 'textlist', text: lines.join('\n'), items: cardChoices(card).map((c) => c.label), menu: MAIN_MENU }
    }
    case 'edit': {
      const card = find(state, s.cardId)
      const who = card?.customer ?? 'customer'
      const secs = (s.heardMs / 1000).toFixed(1)
      const status = s.micError
        ? 'Microphone not available. Hold to try again, or edit on your phone.'
        : s.listening
        ? `Listening… ${secs} s`
        : s.heardMs > 0
          ? `Heard ${secs} s. Voice-to-text is not wired yet; the reply is unchanged.`
          : 'Hold the touchpad and say the new reply.'
      return { layout: 'text', text: [`Edit reply to ${who}`, '', status, '', 'hold = speak · double tap = back'].join('\n'), menu: [] }
    }
    case 'result':
      return { layout: 'text', text: [s.text, '', 'tap = continue'].join('\n'), menu: [], textColor: s.ok ? 4 : 3 }
    case 'privacy':
      return { layout: 'text', text: PRIVACY_TEXT, menu: [] }
  }
}

/** A stable name for logs and the sim-check script. */
export function screenName(state: State): string {
  return state.screen.name
}
