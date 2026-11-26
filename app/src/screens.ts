// Pure screen logic for the glasses: state + input -> new state + effects, and state -> view.
// No SDK calls here, so it runs under `node --test`.
//
// Rule: nothing the seller approves is ever cut. A draft that does not fit one screen is split
// into pages, and Send is offered only on the last one. A fan-out is sent only after every
// message was on screen. A tap that does not say which row it was never sends: the first row
// (the one a tap can land on without saying so) is "Later" wherever a row sends, so Send is
// always a named tap and needs no second question. The 5 s cancel window follows every Send.
import type { ActionResponse, Card, CardAction, Fanout, FanoutAction, FanoutRecipient, VoiceEndResponse, VoicePurpose } from '../../shared/types.ts'
import { fnv } from '../../shared/hash.ts'

/** Characters per display line we wrap at. The proportional font fits ~68 Latin or ~54 Cyrillic letters in 576 px (simulator 0.9.5). */
export const LINE = 52
/** Display geometry (simulator 0.9.5): line height and list row height in px. */
export const LINE_PX = 27
export const ROW_PX = 38
export const PAD = 6
export const W = 576
export const H = 288
/** Text lines on a page with no list (one of them is the footer). */
export const TEXT_PAGE_LINES = 10
/** At most this many list rows are drawn, so no row is ever half cut at the bottom. */
export const MAX_ROWS = 5

/** Brightness levels (textColor): titles bright, details dimmer. */
export const BRIGHT = 4
export const MID = 3
export const DIM = 2

export type SetupReason = 'connecting' | 'no_server' | 'not_paired' | 'no_shop'

export type Screen =
  | { name: 'setup'; reason: SetupReason }
  /** `page`: which five rows of a long list. */
  | { name: 'inbox'; page?: number }
  /** `page`: which page of a long card. */
  | { name: 'card'; cardId: number; page?: number; note?: string }
  | { name: 'edit'; cardId: number; listening: boolean; heardMs: number; micError?: boolean; thinking?: boolean; heard?: string; note?: string; page?: number; byTap?: boolean }
  /** `wait`: the server has not answered yet (no auto-return to the list). */
  | { name: 'result'; text: string; ok: boolean; wait?: boolean }
  /** One-to-one Send accepted: the cancel window. `deadline` is local time (ms). */
  | { name: 'countdown'; cardId: number; deadline?: number }
  /** `back`: the screen it was opened from (double tap returns there). */
  | { name: 'privacy'; back?: Screen }
  /** Hold-to-talk from the list: one spoken shop update. */
  /** `byTap`: started with a tap, so a tap (not a release) ends it. */
  | { name: 'say'; listening: boolean; heardMs: number; thinking?: boolean; micError?: boolean; note?: string; byTap?: boolean }
  /** The one-to-many card: who gets what. */
  | { name: 'fanout'; id: number; page?: number; note?: string }
  /** Swipe through every message before sending; index = recipients.length is the summary with Send. */
  | { name: 'preview'; id: number; index: number; note?: string }
  /** 5 s cancel window, then progress, then the result. `deadline` is local time (ms). */
  | { name: 'sending'; id: number; deadline?: number }

export interface State {
  screen: Screen
  cards: Card[]
  shopConnected: boolean
  /** Open one-to-many updates from the server. */
  fanouts?: Fanout[]
  /** Fan-outs whose every message was on screen: id -> signature of those messages. */
  seen?: Record<string, string>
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
  /** Swipe on a text page (firmware scroll boundary events). */
  | { type: 'scroll'; dir: 'up' | 'down' }
  /** What the server made of a phrase. */
  | { type: 'heard'; res: VoiceEndResponse }
  /** Fresh state of one update from the server. `msLeft` is turned into a local deadline. `stale`: Send was refused. */
  | { type: 'fanout'; fanout: Fanout; at?: number; stale?: string }
  /** The server's answer to a card action. */
  | { type: 'acted'; cardId: number; res: ActionResponse; at?: number }
  /** Fresh state of one card (while it counts down / sends). */
  | { type: 'card'; card: Card; at?: number }
  /** Countdown redraw. */
  | { type: 'tick' }

export type Effect =
  | { type: 'exit' }
  | { type: 'refresh' }
  | { type: 'act'; cardId: number; action: CardAction; text?: string; shown?: string; paid?: boolean }
  /** Mic on starts a server recording; off ends it (discard = throw the phrase away). */
  | { type: 'mic'; on: boolean; purpose?: VoicePurpose; cardId?: number; discard?: boolean }
  | { type: 'fanout_act'; id: number; action: FanoutAction; chatId?: number; shown?: Array<{ chatId: number; text: string }> }
  /** Poll one update until it is sent or cancelled. */
  | { type: 'watch'; id: number }
  /** Poll one card until it is sent or cancelled. */
  | { type: 'watch_card'; id: number }

export interface MenuItem {
  itemName: string
  itemID: number
}

export interface Block {
  text: string
  color: number
  lines: number
}

/** What main.ts draws. `layout` changes force a rebuild; same layout + new text = in-place upgrade. */
export interface View {
  layout: 'text' | 'textlist'
  /** All text, top to bottom (tests and logs). */
  text: string
  /** The same text as stacked containers, each with its own brightness. */
  blocks: Block[]
  /** Our own action list (Send / Edit / Later ...). Event capture sits here when present. */
  items?: string[]
  /** Secondary actions only (contextual menu, drawn by the OS on top). */
  menu: MenuItem[]
  /** Text brightness of a single-block page. */
  textColor?: number
  /** A long card split into pages: which one is up. */
  pages?: { at: number; of: number }
  /** Put the list right under the text instead of at the bottom (short headers). */
  listUnderText?: boolean
}

export const MENU_REFRESH = 1
export const MENU_PRIVACY = 2
const MAIN_MENU: MenuItem[] = [
  { itemName: 'Check for new messages', itemID: MENU_REFRESH },
  { itemName: 'Privacy', itemID: MENU_PRIVACY },
]

export const PRIVACY_TEXT = [
  'Privacy',
  'The shop server keeps every message of the chats',
  'you connect, for your order list; no automatic',
  'deletion yet. Customers can reply STOP to get no',
  'updates. Nothing is sent without a Send tap.',
  'Disconnect the bot any time in',
  'Telegram > Settings > Business > Chatbots.',
  '',
  'tap or double tap = back',
].join('\n')

/** The firmware font has no emoji; the simulator draws them as empty boxes. Drop them. */
export function displaySafe(s: string): string {
  return s.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{1F3FB}-\u{1F3FF}]/gu, '')
}

/** For text that is never approved (a customer's quote, a label): one line, cut with "…". */
export function cut(s: string, n: number): string {
  const one = displaySafe(s).replace(/\s+/g, ' ').trim()
  return one.length <= n ? one : one.slice(0, n - 1).trimEnd() + '…'
}

/** Word wrap at `width` characters. Never drops a character. */
export function wrap(s: string, width = LINE): string[] {
  const words = displaySafe(s).replace(/\s+/g, ' ').trim().split(' ').filter(Boolean)
  const out: string[] = []
  let line = ''
  for (let w of words) {
    while (w.length > width) {
      if (line) {
        out.push(line)
        line = ''
      }
      out.push(w.slice(0, width))
      w = w.slice(width)
    }
    if (!line) line = w
    else if (line.length + 1 + w.length <= width) line += ` ${w}`
    else {
      out.push(line)
      line = w
    }
  }
  if (line) out.push(line)
  return out.length ? out : ['']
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

// ---- lines, pages, blocks ----

type Ln = { t: string; c: number }
const L = (t: string, c = MID): Ln => ({ t, c })
const wrapped = (s: string, c: number): Ln[] => wrap(s).map((t) => L(t, c))

/** Text lines that fit above a list of `rows` rows. */
export function linesAbove(rows: number): number {
  const listH = Math.min(rows, MAX_ROWS) * ROW_PX + 12
  // 2 * PAD for the first block's padding, plus a little slack per further block.
  return Math.max(1, Math.floor((H - listH - 2 * PAD - 8) / LINE_PX))
}

function blocksOf(lines: Ln[]): Block[] {
  const out: Block[] = []
  for (const l of lines) {
    const last = out.at(-1)
    if (last && last.color === l.c) {
      last.text += `\n${l.t}`
      last.lines++
    } else out.push({ text: l.t, color: l.c, lines: 1 })
  }
  return out
}

function textView(lines: Ln[], menu: MenuItem[] = []): View {
  return { layout: 'text', text: lines.map((l) => l.t).join('\n'), blocks: blocksOf(lines), menu, ...(lines.length && new Set(lines.map((l) => l.c)).size === 1 ? { textColor: lines[0].c } : {}) }
}

function listView(lines: Ln[], items: string[], menu: MenuItem[] = [], extra: Partial<View> = {}): View {
  return { layout: 'textlist', text: lines.map((l) => l.t).join('\n'), blocks: blocksOf(lines), items, menu, ...extra }
}

/**
 * Lines that must all be seen before the items can be picked. If they fit above the list, one
 * page; otherwise text pages (tap or swipe = next) and the items on the last page.
 */
function paged(lines: Ln[], items: string[], page: number, title: string, menu: MenuItem[] = [], listUnderText = false): View {
  const cap = linesAbove(items.length)
  // `listUnderText`: the list sits right under a short text, so no empty band opens between them.
  if (lines.length <= cap) return listView(lines, items, menu, listUnderText ? { listUnderText } : {})
  const body = TEXT_PAGE_LINES - 1
  const pages: Ln[][] = []
  let rest = lines
  while (rest.length > cap - 1) {
    const n = Math.min(body, rest.length - 1)
    pages.push(rest.slice(0, n))
    rest = rest.slice(n)
  }
  const of = pages.length + 1
  const at = Math.max(0, Math.min(page, of - 1))
  if (at < of - 1) {
    const footer = L(`${at + 1}/${of} · tap or swipe = more · double tap = back`, DIM)
    return { ...textView([...pages[at], footer], menu), pages: { at, of } }
  }
  return listView([L(cut(`${title} · ${of}/${of}`, LINE), DIM), ...rest], items, menu, { pages: { at, of }, ...(listUnderText ? { listUnderText } : {}) })
}

// ---- cards ----

/** add_order_paid: add the order as paid (the seller checked her bank). */
type CardChoice = CardAction | 'edit' | 'add_order_paid'

/** ask_again: true when the customer wrote after the update; false when the update came after the question. */
export function askedAfterUpdate(card: Card): boolean {
  return (card.askedAt ?? 0) >= (card.toldAt ?? 0)
}

const label = (s: string) => cutBytes(cut(s, 40))

/**
 * Row 1 wherever another row sends. A tap on the first row can arrive without its row index
 * (docs/probes/PROBES.md), so the first row must be the harmless one: a stray or unnamed tap
 * puts the card off, it never sends. Send is row 2, and a tap there always names its row.
 */
const LATER = { label: 'Later', choice: 'later' as const }

export function cardChoices(card: Card): Array<{ label: string; choice: CardChoice }> {
  const who = card.customer
  if (card.status === 'unknown') return [{ label: 'Done, it went out', choice: 'done' }, { label: 'Later', choice: 'later' }]
  // A voice note or photo: nothing to approve here, she answers on her phone.
  if (card.kind === 'media') return [{ label: 'Done, answered from phone', choice: 'done' }, { label: 'Later', choice: 'later' }]
  if (card.channel === 'phone') {
    // Can't message them from here, but the order can still go on the list, and she can
    // mark it done once she told them from her phone.
    if (card.kind === 'add_order') {
      // No message goes out here, so the first row may act.
      const paid = { label: 'Add order, paid, no message', choice: 'add_order_paid' as const }
      const unpaid = { label: 'Add order, no message', choice: 'add_order' as const }
      return [...(card.paid ? [paid, unpaid] : [unpaid, paid]), { label: 'Later', choice: 'later' }]
    }
    if (card.kind !== 'paid') return [{ label: 'Done, told from phone', choice: 'done' }, { label: 'Later', choice: 'later' }]
  }
  if (card.kind === 'paid') return [{ label: 'Mark paid', choice: 'mark_paid' }, { label: 'Not paid yet', choice: 'done' }, { label: 'Later', choice: 'later' }]
  if (card.kind === 'add_order') {
    // "Paid" is the seller's call: the customer's "paid" only changes which choice comes first.
    const paid = { label: label(`Add order, paid · tell ${who}`), choice: 'add_order_paid' as const }
    const unpaid = { label: label(card.paid ? `Add, not paid yet · tell ${who}` : `Add order + tell ${who}`), choice: 'add_order' as const }
    return [LATER, ...(card.paid ? [paid, unpaid] : [unpaid, { ...paid, label: label(`Add, already paid · tell ${who}`) }])]
  }
  if (card.kind === 'exception') {
    return [{ label: 'Answer by voice', choice: 'edit' }, { label: 'Later', choice: 'later' }, { label: 'Done, no reply', choice: 'done' }]
  }
  if (card.kind === 'ask_again') {
    const updated = card.draft !== card.toldText
    const send = { label: label(`${updated ? 'Send update' : 'Resend'} to ${who}`), choice: 'send' as const }
    if (!askedAfterUpdate(card)) {
      // She asked before the update went out; the update already answered her.
      return [{ label: 'Done, update answered it', choice: 'done' }, send, { label: 'Later', choice: 'later' }]
    }
    return [LATER, send, { label: 'Edit', choice: 'edit' }]
  }
  return [LATER, { label: label(`Send to ${who}`), choice: 'send' }, { label: 'Edit', choice: 'edit' }]
}

/** Choices that send something to the customer. */
function sends(card: Card, choice: CardChoice): boolean {
  return choice === 'send' || ((choice === 'add_order' || choice === 'add_order_paid') && card.channel !== 'phone')
}

/** "14:02" today, otherwise "3 d ago". Local time of the phone. */
export function when(atS: number | undefined, now = Date.now()): string {
  if (!atS) return ''
  const d = new Date(atS * 1000)
  const days = Math.floor((now - atS * 1000) / 86400000)
  if (days >= 1) return `${days} d ago`
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

// What the row asks of her, in words (cold test: "Answer ·" read as "an answer is ready").
const KIND_PREFIX: Record<Card['kind'], string> = {
  answer: 'Ready · ',
  reply: 'Ready · ',
  exception: 'Needs you · ',
  ask_again: 'Asks again · ',
  remind: 'Tell from phone · ',
  add_order: 'New order · ',
  paid: 'Says paid · ',
  media: 'On your phone · ',
}
const STATUS_PREFIX: Partial<Record<Card['status'], string>> = {
  later: 'Later · ',
  failed: 'Not sent · ',
  unknown: 'Check chat · ',
  scheduled: 'Sending · ',
  sending: 'Sending · ',
}

export function inboxLabel(card: Card): string {
  const prefix = STATUS_PREFIX[card.status] ?? KIND_PREFIX[card.kind] ?? ''
  const what =
    card.kind === 'add_order' ? `${card.item ?? ''}${card.paid ? ', says paid' : ''}`
    : card.kind === 'paid' ? `${card.item ?? ''} - check your bank`
    : card.kind === 'remind' ? card.draft
    : card.kind === 'media' ? `sent ${card.quote}`
    : card.quote
  return cutBytes(cut(`${prefix}${card.customer}: ${what}`, LINE))
}

function find(state: State, id: number): Card | undefined {
  return state.cards.find((c) => c.id === id)
}

function upsertCard(state: State, c: Card): State {
  const i = state.cards.findIndex((x) => x.id === c.id)
  return { ...state, cards: i < 0 ? [...state.cards, c] : state.cards.map((x) => (x.id === c.id ? c : x)) }
}

function findFanout(state: State, id: number): Fanout | undefined {
  return (state.fanouts ?? []).find((f) => f.id === id)
}

function upsertFanout(state: State, f: Fanout): State {
  const list = state.fanouts ?? []
  const i = list.findIndex((x) => x.id === f.id)
  return { ...state, fanouts: i < 0 ? [f, ...list] : list.map((x) => (x.id === f.id ? f : x)) }
}

/** People this update will really message from the glasses. */
export function sendable(f: Fanout): FanoutRecipient[] {
  return f.recipients.filter((r) => !r.skip && r.channel !== 'phone')
}

/** Every message of this update, as drawn. Seen = this signature was on screen to the end. */
export function fanoutSig(f: Fanout): string {
  return fnv(JSON.stringify(f.recipients.map((r) => [r.chatId, r.text])))
}

export function isSeen(state: State, f: Fanout): boolean {
  return state.seen?.[String(f.id)] === fanoutSig(f)
}

const CHANNEL_LABEL: Record<string, string> = { chat: 'from your Telegram', bot: 'from your shop bot', phone: 'not from the glasses' }

export function fanoutLabel(f: Fanout): string {
  const what =
    f.status === 'scheduled' ? 'Sending soon' : f.status === 'sending' ? 'Sending' : f.status === 'later' ? 'Later' : 'Not sent yet'
  return cutBytes(cut(`${what} · ${f.headline}`, LINE))
}

type FanoutChoice = 'send' | 'preview' | 'later'

export function fanoutChoices(f: Fanout, seen = false): Array<{ label: string; choice: FanoutChoice }> {
  const n = sendable(f).length
  const all = f.recipients.length
  if (seen && n > 0) {
    // Two rows, so the whole card (every name) still fits above them. Later first: see LATER.
    return [
      { label: 'Later', choice: 'later' },
      { label: `Send to ${n}`, choice: 'send' },
    ]
  }
  return [
    { label: all === 1 ? 'See the message' : `See all ${all} messages`, choice: 'preview' },
    { label: 'Later', choice: 'later' },
  ]
}

function summaryChoices(f: Fanout): Array<{ label: string; choice: 'send' | 'later' }> {
  const n = sendable(f).length
  return n > 0 ? [{ label: 'Later', choice: 'later' }, { label: `Send to ${n}`, choice: 'send' }] : [{ label: 'Later', choice: 'later' }]
}

/** After a send there is nothing to choose: whoever was not reached is already in the list to tell. */
function sentChoices(_f: Fanout): string[] {
  return []
}

const terminal = (f?: Fanout) => !f || f.status === 'sent' || f.status === 'cancelled'
const cardWaiting = (c?: Card) => c?.status === 'scheduled' || c?.status === 'sending'

/** The last list row: start an update by tap (long press is only the shortcut). */
export const SAY_ROW = 'Say an update to everyone'

/** At most MAX_ROWS rows, the last one SAY_ROW: with more, a "More" row pages on (and back to the top). */
export function inboxPage(total: number, page: number): { from: number; to: number; more?: string; next: number } {
  if (total + 1 <= MAX_ROWS) return { from: 0, to: total, next: 0 }
  const per = MAX_ROWS - 2
  const pages = Math.ceil(total / per)
  const p = ((page % pages) + pages) % pages
  const from = p * per
  const to = Math.min(total, from + per)
  const rest = total - to
  return { from, to, more: rest > 0 ? `More: ${rest} more waiting` : 'Back to the first', next: (p + 1) % pages }
}

export function isRoot(screen: Screen): boolean {
  return screen.name === 'inbox' || screen.name === 'setup'
}

/** A tap that says which row it was. A bare tap (no index, no name) is the first row or a stray tap: never Send (the first row never is). */
const named = (input: { index?: number; itemName?: string }) => input.index !== undefined || input.itemName !== undefined

function sendFanout(state: State, f: Fanout): { state: State; effects: Effect[] } {
  const shown = sendable(f).map((r) => ({ chatId: r.chatId, text: r.text }))
  return {
    state: { ...state, screen: { name: 'sending', id: f.id } },
    effects: [{ type: 'fanout_act', id: f.id, action: 'send', shown }, { type: 'watch', id: f.id }],
  }
}

function actOn(state: State, card: Card, choice: Exclude<CardChoice, 'edit'>): { state: State; effects: Effect[] } {
  const verb = choice === 'later' ? 'Saving' : choice === 'done' ? 'Closing' : choice === 'add_order' || choice === 'add_order_paid' ? 'Adding the order for' : choice === 'mark_paid' ? 'Marking paid:' : 'Sending to'
  const effect: Effect =
    choice === 'add_order' || choice === 'add_order_paid'
      ? { type: 'act', cardId: card.id, action: 'add_order', shown: card.draft, paid: choice === 'add_order_paid' }
      : choice === 'send'
        ? { type: 'act', cardId: card.id, action: choice, shown: card.draft }
        : { type: 'act', cardId: card.id, action: choice }
  return { state: { ...state, screen: { name: 'result', text: `${verb} ${card.customer}…`, ok: true, wait: true } }, effects: [effect] }
}

export function reduce(state: State, input: Input): { state: State; effects: Effect[] } {
  const s = state.screen
  const to = (screen: Screen, effects: Effect[] = []) => ({ state: { ...state, screen }, effects })

  if (input.type === 'menu') {
    if (input.id === MENU_REFRESH) return { state, effects: [{ type: 'refresh' }] }
    if (input.id === MENU_PRIVACY) return to({ name: 'privacy', back: s.name === 'privacy' ? s.back : s })
    return { state, effects: [] }
  }

  if (input.type === 'fanout') {
    let next = upsertFanout(state, input.fanout)
    if (input.stale) return { state: { ...next, screen: { name: 'fanout', id: input.fanout.id, note: input.stale } }, effects: [] }
    if (s.name === 'sending' && s.id === input.fanout.id && input.fanout.msLeft !== undefined && input.fanout.status === 'scheduled') {
      next = { ...next, screen: { ...s, deadline: (input.at ?? 0) + input.fanout.msLeft } }
    }
    return { state: next, effects: [] }
  }
  if (input.type === 'tick') return s.name === 'sending' || s.name === 'countdown' ? { state: { ...state }, effects: [] } : { state, effects: [] }

  if (input.type === 'acted') {
    const res = input.res
    const next = res.card ? upsertCard(state, res.card) : state
    if (res.stale && res.card) return { state: { ...next, screen: { name: 'card', cardId: res.card.id, note: res.message } }, effects: [] }
    if (res.card?.status === 'scheduled') {
      return { state: { ...next, screen: { name: 'countdown', cardId: res.card.id, deadline: (input.at ?? 0) + (res.card.msLeft ?? 0) } }, effects: [{ type: 'watch_card', id: res.card.id }] }
    }
    return { state: { ...next, screen: { name: 'result', text: res.message, ok: res.ok } }, effects: [] }
  }

  if (input.type === 'card') {
    const next = upsertCard(state, input.card)
    if (s.name !== 'countdown' || s.cardId !== input.card.id) return { state: next, effects: [] }
    if (input.card.status === 'scheduled') return { state: { ...next, screen: { ...s, deadline: (input.at ?? 0) + (input.card.msLeft ?? 0) } }, effects: [] }
    if (input.card.status === 'sending') return { state: next, effects: [] }
    const ok = input.card.status === 'done' || input.card.status === 'pending' || input.card.status === 'later'
    return { state: { ...next, screen: { name: 'result', text: input.card.result ?? `${input.card.customer}: ${input.card.status}`, ok } }, effects: [] }
  }

  if (input.type === 'heard') {
    const res = input.res
    if (s.name === 'say') {
      if (res.fanout) return { state: { ...upsertFanout(state, res.fanout), screen: { name: 'fanout', id: res.fanout.id } }, effects: [] }
      return to({ name: 'say', listening: false, heardMs: s.heardMs, note: res.message })
    }
    if (s.name === 'edit') {
      return to({ ...s, listening: false, thinking: false, page: 0, heard: res.ok && res.transcript ? res.transcript : undefined, note: res.ok ? undefined : res.message })
    }
    return { state, effects: [] }
  }

  if (input.type === 'double') {
    // Root: the system exit dialog. Everywhere else: one step back.
    if (isRoot(s)) return { state, effects: [{ type: 'exit' }] }
    if (s.name === 'edit') return to({ name: 'card', cardId: s.cardId }, s.listening ? [{ type: 'mic', on: false, discard: true }] : [])
    if (s.name === 'say') return to({ name: 'inbox' }, s.listening ? [{ type: 'mic', on: false, discard: true }] : [])
    if (s.name === 'preview') return to({ name: 'fanout', id: s.id })
    if (s.name === 'privacy') return to(s.back ?? { name: 'inbox' })
    if (s.name === 'countdown') {
      // Cancel is a different gesture from Send: double tap inside the window.
      if (cardWaiting(find(state, s.cardId)) || !find(state, s.cardId)) return { state, effects: [{ type: 'act', cardId: s.cardId, action: 'cancel' }] }
      return to({ name: 'inbox' }, [{ type: 'refresh' }])
    }
    if (s.name === 'sending') {
      const f = findFanout(state, s.id)
      if (f?.status === 'scheduled') return { state, effects: [{ type: 'fanout_act', id: s.id, action: 'cancel' }] }
      return to({ name: 'inbox' }, [{ type: 'refresh' }])
    }
    return to({ name: 'inbox' })
  }

  switch (s.name) {
    case 'setup':
      if (input.type === 'click') return { state, effects: [{ type: 'refresh' }] }
      break
    case 'inbox': {
      if (input.type === 'long') return to({ name: 'say', listening: true, heardMs: 0 }, [{ type: 'mic', on: true, purpose: 'fact' }])
      const sayByTap = () => to({ name: 'say', listening: true, heardMs: 0, byTap: true }, [{ type: 'mic', on: true, purpose: 'fact' }])
      const fanouts = state.fanouts ?? []
      const rows: Array<{ kind: 'fanout'; f: Fanout } | { kind: 'card'; c: Card }> = [
        ...fanouts.map((f) => ({ kind: 'fanout' as const, f })),
        ...state.cards.map((c) => ({ kind: 'card' as const, c })),
      ]
      if (input.type === 'click' && rows.length > 0) {
        const pg = inboxPage(rows.length, s.page ?? 0)
        const shownRows = rows.slice(pg.from, pg.to)
        const labels = [...shownRows.map((r) => (r.kind === 'fanout' ? fanoutLabel(r.f) : inboxLabel(r.c))), ...(pg.more ? [pg.more] : [])]
        if (input.index === labels.length || input.itemName === SAY_ROW) return sayByTap()
        if (pg.more && (input.index === labels.length - 1 || input.itemName === pg.more)) return to({ name: 'inbox', page: pg.next })
        const row = pickByLabel(labels.slice(0, shownRows.length), input, shownRows)
        if (row?.kind === 'card') {
          if (cardWaiting(row.c)) return to({ name: 'countdown', cardId: row.c.id }, [{ type: 'watch_card', id: row.c.id }])
          return to({ name: 'card', cardId: row.c.id })
        }
        if (row?.kind === 'fanout') {
          const busy = row.f.status === 'scheduled' || row.f.status === 'sending'
          return busy ? to({ name: 'sending', id: row.f.id }, [{ type: 'watch', id: row.f.id }]) : to({ name: 'fanout', id: row.f.id })
        }
      }
      // Nothing waiting (a text page): a tap starts an update.
      if (input.type === 'click' && rows.length === 0) return sayByTap()
      break
    }
    case 'say':
      if (input.type === 'long' && !s.listening && !s.thinking) return to({ name: 'say', listening: true, heardMs: 0 }, [{ type: 'mic', on: true, purpose: 'fact' }])
      if (input.type === 'click' && s.listening && s.byTap) return to({ ...s, listening: false, thinking: true }, [{ type: 'mic', on: false }])
      if (input.type === 'click' && !s.listening && !s.thinking) return to({ name: 'say', listening: true, heardMs: 0, byTap: true }, [{ type: 'mic', on: true, purpose: 'fact' }])
      if (input.type === 'mic_failed') return to({ ...s, listening: false, micError: true })
      if (input.type === 'audio' && s.listening) return to({ ...s, heardMs: s.heardMs + input.ms })
      if (input.type === 'long_release' && s.listening) return to({ ...s, listening: false, thinking: true }, [{ type: 'mic', on: false }])
      break
    case 'fanout': {
      const f = findFanout(state, s.id)
      if (!f) return to({ name: 'inbox' })
      const v = view(state)
      if (v.pages && v.pages.at < v.pages.of - 1) {
        if (input.type === 'click' || (input.type === 'scroll' && input.dir === 'down')) return to({ ...s, page: v.pages.at + 1 })
        if (input.type === 'scroll' && input.dir === 'up') return to({ ...s, page: Math.max(0, v.pages.at - 1) })
        break
      }
      if (input.type === 'scroll' && input.dir === 'up' && v.pages) return to({ ...s, page: v.pages.at - 1 })
      if (input.type === 'click') {
        const choices = fanoutChoices(f, isSeen(state, f))
        const picked = pickByLabel(choices.map((c) => c.label), input, choices)
        if (picked?.choice === 'preview') return to({ name: 'preview', id: f.id, index: 0 })
        if (picked?.choice === 'later') return to({ name: 'inbox' }, [{ type: 'fanout_act', id: f.id, action: 'later' }])
        if (picked?.choice === 'send' && named(input)) return sendFanout(state, f)
      }
      break
    }
    case 'preview': {
      const f = findFanout(state, s.id)
      if (!f || f.recipients.length === 0) return to({ name: 'inbox' })
      const n = f.recipients.length
      if (s.index >= n) {
        // The summary after the last message: Send is here.
        if (input.type === 'scroll' && input.dir === 'up') return to({ name: 'preview', id: s.id, index: n - 1 })
        if (input.type === 'click') {
          const choices = summaryChoices(f)
          const picked = pickByLabel(choices.map((c) => c.label), input, choices)
          if (picked?.choice === 'later') return to({ name: 'inbox' }, [{ type: 'fanout_act', id: f.id, action: 'later' }])
          if (picked?.choice === 'send' && named(input)) return sendFanout(state, f)
        }
        break
      }
      if (input.type === 'scroll') {
        const index = input.dir === 'down' ? s.index + 1 : Math.max(0, s.index - 1)
        const next: State = { ...state, screen: { name: 'preview', id: s.id, index } }
        if (index >= n) next.seen = { ...(state.seen ?? {}), [String(f.id)]: fanoutSig(f) }
        return { state: next, effects: [] }
      }
      if (input.type === 'click') {
        const r = f.recipients[s.index]
        if (!r) break
        if (r.channel === 'phone') return to({ ...s, note: `${r.name} is in your list to tell` }, [{ type: 'fanout_act', id: f.id, action: 'remind' }])
        // Shown right away; the server confirms with the new split.
        const flipped: Fanout = { ...f, recipients: f.recipients.map((x) => (x.chatId === r.chatId ? { ...x, skip: !x.skip } : x)) }
        const next = upsertFanout(state, flipped)
        // Leaving someone out does not change what the others get: the update stays seen.
        if (isSeen(state, f)) next.seen = { ...(state.seen ?? {}), [String(f.id)]: fanoutSig(flipped) }
        return { state: next, effects: [{ type: 'fanout_act', id: f.id, action: r.skip ? 'unskip' : 'skip', chatId: r.chatId }] }
      }
      break
    }
    case 'sending': {
      const f = findFanout(state, s.id)
      if (input.type === 'click' && terminal(f)) {
        const choices = f ? sentChoices(f) : []
        if (choices.length && f && (input.index === 1 || input.itemName === choices[1])) {
          return to({ name: 'inbox' }, [{ type: 'fanout_act', id: f.id, action: 'remind' }, { type: 'refresh' }])
        }
        return to({ name: 'inbox' }, [{ type: 'refresh' }])
      }
      break
    }
    case 'countdown':
      break
    case 'card': {
      const card = find(state, s.cardId)
      if (!card) return to({ name: 'inbox' })
      const v = view(state)
      if (v.pages && v.pages.at < v.pages.of - 1) {
        if (input.type === 'click' || (input.type === 'scroll' && input.dir === 'down')) return to({ ...s, page: v.pages.at + 1, note: undefined })
        if (input.type === 'scroll' && input.dir === 'up') return to({ ...s, page: Math.max(0, v.pages.at - 1) })
        break
      }
      if (input.type === 'click') {
        const choices = cardChoices(card)
        const picked = pickByLabel(
          choices.map((c) => c.label),
          input,
          choices,
        )
        if (!picked) break
        if (picked.choice === 'edit') return to({ name: 'edit', cardId: card.id, listening: false, heardMs: 0 })
        // Belt and braces: a row that sends is never row 1, so a tap that reaches it has named it.
        if (!named(input) && sends(card, picked.choice)) break
        return actOn(state, card, picked.choice)
      }
      break
    }
    case 'edit': {
      if (input.type === 'long') {
        return to({ ...s, listening: true, heardMs: 0, micError: false, heard: undefined, note: undefined, page: 0 }, [
          { type: 'mic', on: true, purpose: 'reply', cardId: s.cardId },
        ])
      }
      if (input.type === 'mic_failed') return to({ ...s, listening: false, micError: true })
      if (input.type === 'long_release' && s.listening) return to({ ...s, listening: false, thinking: true }, [{ type: 'mic', on: false }])
      if (input.type === 'audio' && s.listening) return to({ ...s, heardMs: s.heardMs + input.ms })
      if (s.heard) {
        const card = find(state, s.cardId)
        if (!card || card.channel === 'phone') break
        const send = () => to({ name: 'result', text: `Sending to ${card.customer}…`, ok: true, wait: true }, [{ type: 'act', cardId: card.id, action: 'send', text: s.heard }])
        const v = view(state)
        if (v.pages && v.pages.at < v.pages.of - 1) {
          if (input.type === 'click' || (input.type === 'scroll' && input.dir === 'down')) return to({ ...s, page: v.pages.at + 1 })
          if (input.type === 'scroll' && input.dir === 'up') return to({ ...s, page: Math.max(0, v.pages.at - 1) })
          break
        }
        if (input.type === 'click') {
          const choices = editChoices(card)
          const pick = pickByLabel(choices.map((c) => c.label), input, choices)?.choice
          if (pick === 'again') return to({ ...s, heard: undefined, page: 0, note: 'Hold the touchpad and say it again.' })
          if (pick === 'later') return to({ name: 'result', text: `Saving ${card.customer}…`, ok: true, wait: true }, [{ type: 'act', cardId: card.id, action: 'later' }])
          if (pick === 'send' && named(input)) return send()
        }
        break
      }
      // Nothing heard yet: a tap starts talking, the next tap ends it (hold also works).
      if (input.type === 'click' && s.listening && s.byTap) return to({ ...s, listening: false, thinking: true }, [{ type: 'mic', on: false }])
      if (input.type === 'click' && !s.listening && !s.thinking) {
        return to({ ...s, listening: true, heardMs: 0, micError: false, heard: undefined, note: undefined, page: 0, byTap: true }, [
          { type: 'mic', on: true, purpose: 'reply', cardId: s.cardId },
        ])
      }
      break
    }
    case 'result':
      if (input.type === 'click' || input.type === 'timeout') return to({ name: 'inbox' }, [{ type: 'refresh' }])
      break
    case 'privacy':
      if (input.type === 'click') return to(s.back ?? { name: 'inbox' })
      break
  }
  return { state, effects: [] }
}

export function editChoices(card: Card): Array<{ label: string; choice: 'send' | 'again' | 'later' }> {
  return [{ label: 'Later', choice: 'later' }, { label: cutBytes(`Send to ${card.customer}`), choice: 'send' }, { label: 'Say it again', choice: 'again' }]
}

/** Lists report the clicked row by index, by name, or (in some hosts) not at all; then it is the first row. */
function pickByLabel<T>(labels: string[], input: { index?: number; itemName?: string }, values: T[]): T | undefined {
  if (input.itemName) {
    const i = labels.indexOf(input.itemName)
    if (i >= 0) return values[i]
  }
  const i = input.index ?? 0
  return values[i]
}

/** After fresh data arrives: keep the screen if it still makes sense. */
export function withCards(state: State, cards: Card[], shopConnected: boolean, fanouts?: Fanout[]): State {
  let screen = state.screen
  if (screen.name === 'setup') screen = shopConnected ? { name: 'inbox' } : { name: 'setup', reason: 'no_shop' }
  if ((screen.name === 'card' || screen.name === 'edit') && !cards.some((c) => c.id === (screen as { cardId: number }).cardId)) {
    screen = { name: 'inbox' }
  }
  if (screen.name === 'card') {
    // The card changed on the server (a newer question, new facts): start it again from the top.
    const was = state.cards.find((c) => c.id === (screen as { cardId: number }).cardId)
    const now = cards.find((c) => c.id === (screen as { cardId: number }).cardId)
    if (was && now && was.draft !== now.draft) screen = { name: 'card', cardId: now.id, note: `${now.customer}'s reply changed - look again` }
  }
  if (screen.name === 'privacy' && screen.back && 'cardId' in screen.back && !cards.some((c) => c.id === (screen as { back: { cardId: number } }).back.cardId)) {
    screen = { name: 'privacy' }
  }
  // Keep the card / update on screen even when it left the open list (sent / cancelled).
  const keepCard = screen.name === 'countdown' ? state.cards.filter((c) => c.id === (screen as { cardId: number }).cardId && !cards.some((x) => x.id === c.id)) : []
  const fresh = fanouts ?? state.fanouts ?? []
  const keep = (state.fanouts ?? []).filter((f) => 'id' in screen && (screen as { id?: number }).id === f.id && !fresh.some((x) => x.id === f.id))
  return { ...state, screen, cards: [...cards, ...keepCard], shopConnected, fanouts: [...fresh, ...keep] }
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

const replyHead = (card: Card) => (card.channel === 'chat' ? 'You send from your Telegram:' : 'Your shop bot sends:')

/** The lines of a card, top to bottom. Only the customer's quote may be cut; what goes out never is. */
function cardLines(card: Card, now: number): Ln[] {
  const lines: Ln[] = []
  const draftLines = (draft: string) =>
    card.channel === 'phone'
      ? [...wrapped(`${card.channelNote[0]?.toUpperCase() ?? ''}${card.channelNote.slice(1)}.`, MID), ...(card.kind === 'add_order' ? [] : [L('Tell them from your phone, then tap Done.')])]
      : wrapped(`${replyHead(card)} "${draft}"`, BRIGHT)
  if (card.status === 'unknown') {
    // From a fan-out: what may or may not have reached them is her own update, shown in full.
    if (card.kind === 'remind') {
      return [...wrapped(card.result ?? `Not sure it reached ${card.customer} - check the chat`, BRIGHT), ...wrapped(`Your update to ${card.customer}: "${card.draft}"`, MID), L('Look in the chat on your phone.', MID)]
    }
    return [L(cut(`${card.customer}: "${card.quote}"`, LINE), DIM), ...wrapped(card.result ?? `Not sure it reached ${card.customer} - check the chat`, BRIGHT), L('Look in the chat on your phone.', MID)]
  }
  if (card.kind === 'media') {
    return [...wrapped(`${card.customer} sent ${card.quote}.`, BRIGHT), ...wrapped("It can't be shown on the glasses - open your phone.", MID)]
  }
  if (card.kind === 'ask_again') {
    const t = when(card.toldAt, now)
    if (askedAfterUpdate(card)) {
      lines.push(L(cut(`${card.customer} asks again: "${card.quote}"`, LINE), DIM))
      if (card.draft !== card.toldText) {
        lines.push(L(cut(`You told ${card.customer} ${t}: "${card.toldText ?? ''}"`, LINE), DIM), L(cut(card.factLine ?? 'Updated since', LINE), MID), ...draftLines(card.draft))
      } else if (card.channel === 'phone') {
        lines.push(L(`You told ${card.customer} ${t}:`, MID), ...wrapped(`"${card.toldText ?? ''}"`, BRIGHT), ...draftLines(card.draft))
      } else {
        // Resend sends exactly this text, so it is shown in full.
        lines.push(L(`You told ${card.customer} ${t} (Resend sends it again):`, MID), ...wrapped(`"${card.toldText ?? ''}"`, BRIGHT))
      }
    } else {
      lines.push(L(cut(`${card.customer}: "${card.quote}"`, LINE), DIM), L(`Your update at ${t} answered it:`, MID), ...wrapped(`"${card.toldText ?? ''}"`, BRIGHT))
    }
    return lines
  }
  if (card.kind === 'exception') {
    lines.push(...wrapped(`${card.customer}: "${cut(card.quote, 2 * LINE)}"`, BRIGHT), ...wrapped(`${card.missing ?? 'Not in your list'} - answer by voice`, MID))
    if (card.channel === 'phone') lines.push(...draftLines(''))
    return lines
  }
  lines.push(card.kind === 'remind' ? L(cut(`Tell ${card.customer}: ${card.quote}`, LINE), DIM) : L(cut(`${card.customer}: "${card.quote}"`, LINE), DIM))
  if (card.kind === 'add_order') {
    lines.push(L(cut(`Add to orders: ${card.item ?? '?'}`, LINE), MID))
    if (card.paid) lines.push(L(cut(`${card.customer} says: paid - check your bank`, LINE), MID))
  }
  if (card.kind === 'paid') {
    lines.push(...wrapped(`${card.customer} says: paid for ${card.item ?? 'the order'} - check your bank, then Mark paid`, MID))
    return lines
  }
  if (card.factLine) lines.push(L(cut(card.factLine, LINE), MID))
  if (card.kind === 'remind') lines.push(...wrapped(`"${card.draft}"`, BRIGHT), L('Tell them from your phone, then tap Done.'))
  else lines.push(...draftLines(card.draft))
  return lines
}

function nameList(rs: FanoutRecipient[]): string {
  return rs.map((r) => r.name).join(', ')
}

export function view(state: State, now = Date.now()): View {
  const s = state.screen
  switch (s.name) {
    case 'setup':
      return textView([...SETUP_TEXT[s.reason], '', 'tap = retry · double tap = exit'].map((t) => L(t, BRIGHT)))
    case 'inbox': {
      const fanouts = state.fanouts ?? []
      if (state.cards.length === 0 && fanouts.length === 0) {
        return textView(
          [L('Nothing waiting.', BRIGHT), L('New Telegram questions show up here.', MID), L(''), L('tap = say an update to everyone,', MID), L('e.g. "batch shipped" · double tap = exit', DIM)],
          MAIN_MENU,
        )
      }
      const waiting = new Set(state.cards.filter((c) => c.status !== 'later').map((c) => c.chatId)).size
      const later = state.cards.filter((c) => c.status === 'later').length
      const unsent = fanouts.filter((f) => f.status === 'draft' || f.status === 'later').length
      const upd = unsent ? `${unsent} update${unsent === 1 ? '' : 's'} not sent yet` : ''
      const head = waiting
        ? `${waiting} customer${waiting === 1 ? '' : 's'} waiting${upd ? ` · ${upd}` : ''}${later ? ` · ${later} later` : ''} · tap one to answer`
        : upd ? `${upd} · tap it to look${later ? ` · ${later} later` : ''}` : `${later} later · tap one to answer`
      const labels = [...fanouts.map(fanoutLabel), ...state.cards.map(inboxLabel)]
      const pg = inboxPage(labels.length, s.page ?? 0)
      const items = [...labels.slice(pg.from, pg.to), ...(pg.more ? [pg.more] : []), SAY_ROW]
      return listView([L(cut(head, LINE), MID), L('Shipped a batch? Last row (or hold): "batch shipped"', DIM)], items, MAIN_MENU, { listUnderText: true })
    }
    case 'say': {
      const secs = (s.heardMs / 1000).toFixed(1)
      const lines = s.micError
        ? ['Microphone not available.', 'Hold to try again, or use your phone.']
        : s.listening
          ? [`Listening… ${secs} s`, 'Say one update, e.g. "batch shipped",', '"orders ship Monday", "blue mugs sold out".']
          : s.thinking
            ? ['Got it. Working out who to tell…']
            : wrap(s.note ?? 'Hold the touchpad and say the update.')
      const help = s.listening ? (s.byTap ? 'tap = done · double tap = cancel' : 'release = done · double tap = cancel') : 'tap or hold = speak · double tap = back'
      return textView([...lines.map((t) => L(t, BRIGHT)), L(''), L(help, DIM)])
    }
    case 'fanout': {
      const f = findFanout(state, s.id)
      if (!f) return view({ ...state, screen: { name: 'inbox' } })
      const phone = f.recipients.filter((r) => r.channel === 'phone' && !r.skip)
      const live = sendable(f)
      const plus = f.arithmetic.includes('+') || f.arithmetic.includes('·')
      // One message as a customer gets it, so the card says what "an update" is. An example only:
      // every message is shown in full, one per page, before Send can be picked.
      const eg = (live[0] ?? f.recipients[0])?.text
      const build = (example: boolean): Ln[] => [
        ...(s.note ? [L(cut(s.note, LINE), BRIGHT)] : []),
        L(cut(`Nothing sent yet. Heard: "${f.heard}"`, LINE), MID),
        ...wrapped(plus ? `${f.headline} · ${f.arithmetic}` : f.headline, BRIGHT),
        ...(live.length ? wrapped(`To: ${nameList(live)}`, MID) : [L('Nobody here can be messaged from the glasses.', MID)]),
        // The reason is on that person's preview page; here one line.
        ...(phone.length ? wrapped(`Not sent: ${nameList(phone)} - you tell from your phone`, MID) : []),
        ...(example && eg ? [L(cut(`e.g. "${eg}"`, LINE), BRIGHT)] : []),
        ...(f.tracking ? [L(cut(f.tracking, LINE), DIM)] : []),
      ]
      const items = fanoutChoices(f, isSeen(state, f)).map((c) => c.label)
      // The example is there when the card still fits one screen with it; the names, who is not
      // sent and the tracking line are never given up for it.
      const withExample = build(true)
      const lines = withExample.length <= linesAbove(items.length) ? withExample : build(false)
      return paged(lines, items, s.page ?? 0, 'Update', [], true)
    }
    case 'preview': {
      const f = findFanout(state, s.id)
      if (!f || f.recipients.length === 0) return view({ ...state, screen: { name: 'inbox' } })
      const n = f.recipients.length
      if (s.index >= n) {
        const live = sendable(f)
        const phone = f.recipients.filter((r) => r.channel === 'phone' && !r.skip)
        const left = f.recipients.filter((r) => r.skip)
        const lines: Ln[] = [
          L(n === 1 ? 'You saw the message.' : `You saw all ${n} messages.`, DIM),
          ...(live.length ? wrapped(`Goes to ${live.length}: ${nameList(live)}`, BRIGHT) : [L('Nobody here can be messaged from the glasses.', BRIGHT)]),
          ...(phone.length ? wrapped(`Not sent: ${nameList(phone)} - tell from your phone`, MID) : []),
          ...(left.length ? wrapped(`Left out: ${nameList(left)}`, MID) : []),
        ]
        return listView(lines.slice(0, linesAbove(summaryChoices(f).length)), summaryChoices(f).map((c) => c.label), [], { listUnderText: true })
      }
      const r = f.recipients[s.index]
      const status =
        r.channel === 'phone'
          ? [L(cut(`Not sent: ${r.note}.`, LINE), MID), L(s.note ? cut(s.note, LINE) : 'tap = remind me to tell them', DIM)]
          : r.skip
            ? [L(cut(`Left out. tap = put ${r.name} back`, LINE), MID)]
            : [L(cut(`tap = leave ${r.name} out`, LINE), DIM)]
      const lines: Ln[] = [
        L(cut(`${s.index + 1}/${n} · ${r.name} · ${CHANNEL_LABEL[r.channel]}${r.why === 'asked' ? ' · asked' : ''}`, LINE), MID),
        ...wrapped(`"${r.text}"`, r.skip ? DIM : BRIGHT),
        L(''),
        ...status,
        L(s.index + 1 === n ? 'swipe = summary · double tap = back' : 'swipe = next · double tap = back', DIM),
      ]
      return textView(lines)
    }
    case 'sending': {
      const f = findFanout(state, s.id)
      if (!f) return textView([L('Sending…', BRIGHT), L(''), L('double tap = back', DIM)])
      const n = sendable(f).length
      if (f.status === 'scheduled' || (f.status !== 'sending' && !terminal(f))) {
        const left = s.deadline ? Math.max(0, Math.ceil((s.deadline - now) / 1000)) : 5
        return textView([L(`Sending to ${n} in ${left}s`, BRIGHT), L(cut(`To: ${nameList(sendable(f))}`, LINE), MID), L(''), L('double tap = cancel', DIM)])
      }
      if (f.status === 'sending') {
        const done = f.recipients.filter((r) => r.status === 'sent').length
        return textView([L(`Sending… ${done}/${n}`, BRIGHT), L('Your phone can lock now: the server finishes.', MID), L(''), L('double tap = back', DIM)])
      }
      if (f.status === 'cancelled') return textView([L('Cancelled. Nothing was sent.', BRIGHT), L(''), L('tap = continue', DIM)])
      const sent = f.recipients.filter((r) => r.status === 'sent')
      const missed = f.recipients.filter((r) => r.status === 'not_sent' || r.status === 'failed')
      const unsure = f.recipients.filter((r) => r.status === 'unknown')
      const lines: Ln[] = [
        L(`${sent.length} messaged${f.kind === 'shipped' ? ' - orders updated' : ''}`, BRIGHT),
        ...missed.slice(0, 2).flatMap((r) => wrapped(`Not sent: ${r.name} - ${r.error ?? r.note}`, MID)),
        ...(missed.length > 2 ? [L(cut(`Also not sent: ${nameList(missed.slice(2))}`, LINE), MID)] : []),
        ...(missed.length ? wrapped(`${nameList(missed)} ${missed.length === 1 ? 'is' : 'are'} in your list to tell from your phone.`, BRIGHT) : []),
        // No answer from Telegram: it may have gone out, so it is not sent again; she looks in the chat.
        ...(unsure.length ? wrapped(`Not sure it reached ${nameList(unsure)} - check the chat (in your list).`, BRIGHT) : []),
      ]
      const items = sentChoices(f)
      return items.length ? listView(lines, items) : textView([...lines, L(''), L('tap = continue', DIM)])
    }
    case 'countdown': {
      const card = find(state, s.cardId)
      const who = card?.customer ?? 'customer'
      const left = s.deadline ? Math.max(0, Math.ceil((s.deadline - now) / 1000)) : 5
      if (card?.status === 'sending') return textView([L(`Sending to ${who}…`, BRIGHT), L('Your phone can lock now: the server finishes.', MID)])
      return textView([L(`Sending to ${who} in ${left}s`, BRIGHT), L(cut(`"${card?.draft ?? ''}"`, LINE), MID), L(''), L('double tap = cancel', DIM)])
    }
    case 'card': {
      const card = find(state, s.cardId)
      if (!card) return view({ ...state, screen: { name: 'inbox' } })
      const choices = cardChoices(card)
      const lines = [...(s.note ? [L(cut(s.note, LINE), BRIGHT)] : []), ...cardLines(card, now)]
      return paged(lines, choices.map((c) => c.label), s.page ?? 0, card.customer, MAIN_MENU)
    }
    case 'edit': {
      const card = find(state, s.cardId)
      const who = card?.customer ?? 'customer'
      const secs = (s.heardMs / 1000).toFixed(1)
      if (s.heard && card && card.channel !== 'phone') {
        const lines = [L(`Reply to ${who}, exactly as it goes out:`, MID), ...wrapped(`"${s.heard}"`, BRIGHT)]
        return paged(lines, editChoices(card).map((c) => c.label), s.page ?? 0, `Reply to ${who}`)
      }
      const status = s.micError
        ? 'Microphone not available. Hold to try again, or edit on your phone.'
        : s.listening
          ? `Listening… ${secs} s`
          : s.thinking
            ? 'Got it. Turning it into text…'
            : (s.note ?? 'Say the reply: tap = start talking, or hold.')
      const title = card?.kind === 'exception' ? `Answer ${who}: "${card.quote}"` : `Edit reply to ${who}`
      const context = card?.kind === 'exception' && card.missing ? cut(card.missing, LINE) : ''
      const help = s.listening ? (s.byTap ? 'tap = done · double tap = cancel' : 'release = done · double tap = cancel') : 'tap = start talking · double tap = back'
      return textView([L(cut(title, LINE), DIM), L(context, MID), ...wrapped(status, BRIGHT), L(''), L(help, DIM)])
    }
    case 'result':
      return textView([...wrapped(s.text, s.ok ? BRIGHT : MID), L(''), L('tap = continue', DIM)])
    case 'privacy':
      return textView(PRIVACY_TEXT.split('\n').map((t) => L(t, BRIGHT)))
  }
}

/** A stable name for logs and the sim-check script. */
export function screenName(state: State): string {
  return state.screen.name
}
