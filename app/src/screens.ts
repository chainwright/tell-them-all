// Pure screen logic for the glasses: state + input -> new state + effects, and state -> view.
// No SDK calls here, so it runs under `node --test`.
import type { Card, CardAction, Fanout, FanoutAction, FanoutRecipient, VoiceEndResponse, VoicePurpose } from '../../shared/types.ts'

export const LINE = 46 // characters per display line we design for

export type SetupReason = 'connecting' | 'no_server' | 'not_paired' | 'no_shop'

export type Screen =
  | { name: 'setup'; reason: SetupReason }
  | { name: 'inbox' }
  | { name: 'card'; cardId: number }
  | { name: 'edit'; cardId: number; listening: boolean; heardMs: number; micError?: boolean; thinking?: boolean; heard?: string; note?: string }
  | { name: 'result'; text: string; ok: boolean }
  /** `back`: the screen it was opened from (double tap returns there). */
  | { name: 'privacy'; back?: Screen }
  /** Hold-to-talk from the list: one spoken shop update. */
  | { name: 'say'; listening: boolean; heardMs: number; thinking?: boolean; micError?: boolean; note?: string }
  /** The one-to-many card: who gets what, Send / Preview / Later. */
  | { name: 'fanout'; id: number }
  /** Swipe through every message before sending. */
  | { name: 'preview'; id: number; index: number; note?: string }
  /** 5 s cancel window, then progress, then the result. `deadline` is local time (ms). */
  | { name: 'sending'; id: number; deadline?: number }

export interface State {
  screen: Screen
  cards: Card[]
  shopConnected: boolean
  /** Open one-to-many updates from the server. */
  fanouts?: Fanout[]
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
  /** Fresh state of one update from the server. `msLeft` is turned into a local deadline. */
  | { type: 'fanout'; fanout: Fanout; at?: number }
  /** Countdown redraw. */
  | { type: 'tick' }

export type Effect =
  | { type: 'exit' }
  | { type: 'refresh' }
  | { type: 'act'; cardId: number; action: CardAction; text?: string }
  /** Mic on starts a server recording; off ends it (discard = throw the phrase away). */
  | { type: 'mic'; on: boolean; purpose?: VoicePurpose; cardId?: number; discard?: boolean }
  | { type: 'fanout_act'; id: number; action: FanoutAction; chatId?: number }
  /** Poll one update until it is sent or cancelled. */
  | { type: 'watch'; id: number }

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
  'tap or double tap = back',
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

/** ask_again: true when the customer wrote after the update; false when the update came after the question. */
export function askedAfterUpdate(card: Card): boolean {
  return (card.askedAt ?? 0) >= (card.toldAt ?? 0)
}

const label = (s: string) => cutBytes(cut(s, 40))

export function cardChoices(card: Card): Array<{ label: string; choice: CardChoice }> {
  const who = card.customer
  if (card.channel === 'phone') {
    // Can't message them from here, but the order can still go on the list, and she can
    // mark it done once she told them from her phone.
    return card.kind === 'add_order'
      ? [{ label: 'Add order, no message', choice: 'add_order' }, { label: 'Later', choice: 'later' }]
      : [{ label: 'Done, told from phone', choice: 'done' }, { label: 'Later', choice: 'later' }]
  }
  if (card.kind === 'add_order') {
    return [{ label: label(`Add order + tell ${who}`), choice: 'add_order' }, { label: 'Edit', choice: 'edit' }, { label: 'Later', choice: 'later' }]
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
    return [send, { label: 'Edit', choice: 'edit' }, { label: 'Later', choice: 'later' }]
  }
  return [{ label: label(`Send to ${who}`), choice: 'send' }, { label: 'Edit', choice: 'edit' }, { label: 'Later', choice: 'later' }]
}

/** "14:02" today, otherwise "3 d ago". Local time of the phone. */
export function when(atS: number | undefined, now = Date.now()): string {
  if (!atS) return ''
  const d = new Date(atS * 1000)
  const days = Math.floor((now - atS * 1000) / 86400000)
  if (days >= 1) return `${days} d ago`
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const KIND_PREFIX: Partial<Record<Card['kind'], string>> = { exception: 'Answer · ', ask_again: 'Again · ', remind: 'Remind · ' }

export function inboxLabel(card: Card): string {
  const prefix = card.status === 'later' ? 'Later · ' : card.status === 'failed' ? 'Not sent · ' : (KIND_PREFIX[card.kind] ?? '')
  const what = card.kind === 'add_order' ? `order? ${card.item ?? ''}` : card.kind === 'remind' ? card.draft : card.quote
  return cutBytes(cut(`${prefix}${card.customer}: ${what}`, LINE))
}

function find(state: State, id: number): Card | undefined {
  return state.cards.find((c) => c.id === id)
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

const CHANNEL_LABEL: Record<string, string> = { chat: 'your chat', bot: 'shop bot', phone: 'phone only' }

export function fanoutLabel(f: Fanout): string {
  const what =
    f.status === 'scheduled' ? 'Sending soon' : f.status === 'sending' ? 'Sending' : f.status === 'later' ? 'Later' : 'Update'
  return cutBytes(cut(`${what} · ${f.headline}`, LINE))
}

export function fanoutChoices(f: Fanout): Array<{ label: string; choice: 'send' | 'preview' | 'later' }> {
  const n = sendable(f).length
  const out: Array<{ label: string; choice: 'send' | 'preview' | 'later' }> = []
  if (n > 0) out.push({ label: `Send to ${n}`, choice: 'send' })
  out.push({ label: `Preview all ${f.recipients.length}`, choice: 'preview' })
  out.push({ label: 'Later', choice: 'later' })
  return out
}

/** One-tap lines after a send: OK, and Remind me for the people we could not reach. */
function sentChoices(f: Fanout): string[] {
  const missed = f.recipients.filter((r) => r.status === 'not_sent' || r.status === 'failed')
  return missed.length ? ['OK', cutBytes(`Remind me: ${missed.map((r) => r.name).join(', ')}`)] : []
}

const terminal = (f?: Fanout) => !f || f.status === 'sent' || f.status === 'cancelled'

export function isRoot(screen: Screen): boolean {
  return screen.name === 'inbox' || screen.name === 'setup'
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
    if (s.name === 'sending' && s.id === input.fanout.id && input.fanout.msLeft !== undefined && input.fanout.status === 'scheduled') {
      next = { ...next, screen: { ...s, deadline: (input.at ?? 0) + input.fanout.msLeft } }
    }
    return { state: next, effects: [] }
  }
  if (input.type === 'tick') return s.name === 'sending' ? { state: { ...state }, effects: [] } : { state, effects: [] }

  if (input.type === 'heard') {
    const res = input.res
    if (s.name === 'say') {
      if (res.fanout) return { state: { ...upsertFanout(state, res.fanout), screen: { name: 'fanout', id: res.fanout.id } }, effects: [] }
      return to({ name: 'say', listening: false, heardMs: s.heardMs, note: res.message })
    }
    if (s.name === 'edit') {
      return to({ ...s, listening: false, thinking: false, heard: res.ok && res.transcript ? res.transcript : undefined, note: res.ok ? undefined : res.message })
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
    if (s.name === 'sending') {
      // Cancel is a different gesture from Send: double tap inside the window.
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
      const fanouts = state.fanouts ?? []
      const rows: Array<{ kind: 'fanout'; f: Fanout } | { kind: 'card'; c: Card }> = [
        ...fanouts.map((f) => ({ kind: 'fanout' as const, f })),
        ...state.cards.map((c) => ({ kind: 'card' as const, c })),
      ]
      if (input.type === 'click' && rows.length > 0) {
        const labels = rows.map((r) => (r.kind === 'fanout' ? fanoutLabel(r.f) : inboxLabel(r.c)))
        const row = pickByLabel(labels, input, rows)
        if (row?.kind === 'card') return to({ name: 'card', cardId: row.c.id })
        if (row?.kind === 'fanout') {
          const busy = row.f.status === 'scheduled' || row.f.status === 'sending'
          return busy ? to({ name: 'sending', id: row.f.id }, [{ type: 'watch', id: row.f.id }]) : to({ name: 'fanout', id: row.f.id })
        }
      }
      break
    }
    case 'say':
      if (input.type === 'long' && !s.listening && !s.thinking) return to({ name: 'say', listening: true, heardMs: 0 }, [{ type: 'mic', on: true, purpose: 'fact' }])
      if (input.type === 'mic_failed') return to({ ...s, listening: false, micError: true })
      if (input.type === 'audio' && s.listening) return to({ ...s, heardMs: s.heardMs + input.ms })
      if (input.type === 'long_release' && s.listening) return to({ ...s, listening: false, thinking: true }, [{ type: 'mic', on: false }])
      if (input.type === 'click' && !s.listening && !s.thinking) return to({ name: 'inbox' })
      break
    case 'fanout': {
      const f = findFanout(state, s.id)
      if (!f) return to({ name: 'inbox' })
      if (input.type === 'click') {
        const choices = fanoutChoices(f)
        const picked = pickByLabel(choices.map((c) => c.label), input, choices)
        if (picked?.choice === 'preview') return to({ name: 'preview', id: f.id, index: 0 })
        if (picked?.choice === 'later') return to({ name: 'inbox' }, [{ type: 'fanout_act', id: f.id, action: 'later' }])
        if (picked?.choice === 'send') return to({ name: 'sending', id: f.id }, [{ type: 'fanout_act', id: f.id, action: 'send' }, { type: 'watch', id: f.id }])
      }
      break
    }
    case 'preview': {
      const f = findFanout(state, s.id)
      if (!f || f.recipients.length === 0) return to({ name: 'inbox' })
      const n = f.recipients.length
      if (input.type === 'scroll') return to({ name: 'preview', id: s.id, index: (s.index + (input.dir === 'down' ? 1 : n - 1)) % n })
      if (input.type === 'click') {
        const r = f.recipients[s.index]
        if (!r) break
        if (r.channel === 'phone') return to({ ...s, note: `${r.name} is in your list to tell` }, [{ type: 'fanout_act', id: f.id, action: 'remind' }])
        // Shown right away; the server confirms with the new split.
        const flipped: Fanout = { ...f, recipients: f.recipients.map((x) => (x.chatId === r.chatId ? { ...x, skip: !x.skip } : x)) }
        return {
          state: upsertFanout(state, flipped),
          effects: [{ type: 'fanout_act', id: f.id, action: r.skip ? 'unskip' : 'skip', chatId: r.chatId }],
        }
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
        const verb = picked.choice === 'later' ? 'Saving' : picked.choice === 'done' ? 'Closing' : picked.choice === 'add_order' ? 'Adding the order for' : 'Sending to'
        return to({ name: 'result', text: `${verb} ${card.customer}…`, ok: true }, [
          { type: 'act', cardId: card.id, action: picked.choice },
        ])
      }
      break
    }
    case 'edit':
      if (input.type === 'long') {
        return to({ ...s, listening: true, heardMs: 0, micError: false, heard: undefined, note: undefined }, [
          { type: 'mic', on: true, purpose: 'reply', cardId: s.cardId },
        ])
      }
      if (input.type === 'mic_failed') return to({ ...s, listening: false, micError: true })
      if (input.type === 'long_release' && s.listening) return to({ ...s, listening: false, thinking: true }, [{ type: 'mic', on: false }])
      if (input.type === 'audio' && s.listening) return to({ ...s, heardMs: s.heardMs + input.ms })
      if (input.type === 'click' && s.heard) {
        const card = find(state, s.cardId)
        if (!card || card.channel === 'phone') break
        const pick = editChoices(card)[input.index ?? 0]?.choice ?? 'send'
        if (input.itemName === 'Say it again' || pick === 'again') return to({ ...s, heard: undefined, note: 'Hold the touchpad and say it again.' })
        if (input.itemName === 'Later' || pick === 'later') return to({ name: 'result', text: `Saving ${card.customer}…`, ok: true }, [{ type: 'act', cardId: card.id, action: 'later' }])
        return to({ name: 'result', text: `Sending to ${card.customer}…`, ok: true }, [{ type: 'act', cardId: card.id, action: 'send', text: s.heard }])
      }
      // Nothing heard yet: a tap says how to answer instead of doing nothing.
      if (input.type === 'click' && !s.listening && !s.thinking) return to({ ...s, note: 'Hold the touchpad, say the reply, then release.' })
      break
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
  return [{ label: cutBytes(`Send to ${card.customer}`), choice: 'send' }, { label: 'Say it again', choice: 'again' }, { label: 'Later', choice: 'later' }]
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
export function withCards(state: State, cards: Card[], shopConnected: boolean, fanouts?: Fanout[]): State {
  let screen = state.screen
  if (screen.name === 'setup') screen = shopConnected ? { name: 'inbox' } : { name: 'setup', reason: 'no_shop' }
  if ((screen.name === 'card' || screen.name === 'edit') && !cards.some((c) => c.id === (screen as { cardId: number }).cardId)) {
    screen = { name: 'inbox' }
  }
  if (screen.name === 'privacy' && screen.back && 'cardId' in screen.back && !cards.some((c) => c.id === (screen as { back: { cardId: number } }).back.cardId)) {
    screen = { name: 'privacy' }
  }
  // Keep the update on screen even when it left the open list (sent / cancelled).
  const fresh = fanouts ?? state.fanouts ?? []
  const keep = (state.fanouts ?? []).filter((f) => 'id' in screen && (screen as { id?: number }).id === f.id && !fresh.some((x) => x.id === f.id))
  return { screen, cards, shopConnected, fanouts: [...fresh, ...keep] }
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

function names(rs: FanoutRecipient[]): string {
  const n = rs.map((r) => r.name)
  return n.length <= 3 ? n.join(', ') : `${n.slice(0, 3).join(', ')} +${n.length - 3}`
}

export function view(state: State, now = Date.now()): View {
  const s = state.screen
  switch (s.name) {
    case 'setup':
      return { layout: 'text', text: [...SETUP_TEXT[s.reason], '', 'tap = retry · double tap = exit'].join('\n'), menu: [] }
    case 'inbox': {
      const fanouts = state.fanouts ?? []
      if (state.cards.length === 0 && fanouts.length === 0) {
        return {
          layout: 'text',
          text: ['Nothing waiting.', 'New Telegram chats show up here.', '', 'hold = say an update ("batch shipped")', 'double tap = exit'].join('\n'),
          menu: MAIN_MENU,
        }
      }
      const waiting = state.cards.filter((c) => c.status !== 'later').length
      const head = waiting === state.cards.length ? `${waiting} waiting · hold = say an update` : `${waiting} waiting · ${state.cards.length - waiting} later · hold = speak`
      const items = [...fanouts.map(fanoutLabel), ...state.cards.map(inboxLabel)].slice(0, 20)
      return { layout: 'textlist', text: head, items, menu: MAIN_MENU }
    }
    case 'say': {
      const secs = (s.heardMs / 1000).toFixed(1)
      const lines = s.micError
        ? ['Microphone not available.', 'Hold to try again, or use your phone.']
        : s.listening
          ? [`Listening… ${secs} s`, 'Say one update, e.g. "batch shipped",', '"orders ship Monday", "blue mugs sold out".']
          : s.thinking
            ? ['Got it. Working out who to tell…']
            : [s.note ?? 'Hold the touchpad and say the update.']
      const help = s.listening ? 'release = done · double tap = cancel' : 'hold = speak · double tap = back'
      return { layout: 'text', text: [...lines, '', help].join('\n'), menu: [] }
    }
    case 'fanout': {
      const f = findFanout(state, s.id)
      if (!f) return view({ ...state, screen: { name: 'inbox' } })
      const phone = f.recipients.filter((r) => r.channel === 'phone' && !r.skip)
      const first = sendable(f)[0]
      const plus = f.arithmetic.includes('+') || f.arithmetic.includes('·')
      const lines = [
        cut(`You said: "${f.heard}"`, LINE),
        cut(plus ? `${f.headline} · ${f.arithmetic}` : f.headline, LINE),
        cut(f.split, LINE),
        phone.length
          ? cut(`Not sent: ${phone.map((r) => r.name).join(', ')} - ${phone[0].note}`, LINE)
          : cut(`To: ${names(f.recipients.filter((r) => !r.skip))}`, LINE),
        first ? cut(`"${first.text}"`, LINE) : 'Nobody here can be messaged from the glasses.',
      ]
      return { layout: 'textlist', text: lines.join('\n'), items: fanoutChoices(f).map((c) => c.label), menu: [] }
    }
    case 'preview': {
      const f = findFanout(state, s.id)
      const r = f?.recipients[s.index]
      if (!f || !r) return view({ ...state, screen: { name: 'inbox' } })
      const n = f.recipients.length
      const status =
        r.channel === 'phone'
          ? [cut(`Not sent: ${r.note}.`, LINE), s.note ? cut(s.note, LINE) : 'tap = remind me to tell them']
          : r.skip
            ? [cut(`REMOVED. tap = put ${r.name} back`, LINE)]
            : [cut(`tap = remove ${r.name}`, LINE)]
      const lines = [
        cut(`${s.index + 1}/${n} · ${r.name} · ${CHANNEL_LABEL[r.channel]}${r.why === 'asked' ? ' · asked' : ''}`, LINE),
        `"${cut(r.text, 140)}"`,
        '',
        ...status,
        'swipe = next · double tap = back',
      ]
      return { layout: 'text', text: lines.join('\n'), menu: [], textColor: r.skip ? 2 : 4 }
    }
    case 'sending': {
      const f = findFanout(state, s.id)
      if (!f) return { layout: 'text', text: ['Sending…', '', 'double tap = back'].join('\n'), menu: [] }
      const n = sendable(f).length
      if (f.status === 'scheduled' || (f.status !== 'sending' && !terminal(f))) {
        const left = s.deadline ? Math.max(0, Math.ceil((s.deadline - now) / 1000)) : 5
        const first = sendable(f)[0]
        return {
          layout: 'text',
          text: [`Sending to ${n} in ${left}s`, first ? cut(`"${first.text}"${n > 1 ? ` +${n - 1}` : ''}`, LINE) : '', '', 'double tap = cancel'].join('\n'),
          menu: [],
        }
      }
      if (f.status === 'sending') {
        const done = f.recipients.filter((r) => r.status === 'sent').length
        return { layout: 'text', text: [`Sending… ${done}/${n}`, 'Your phone can lock now: the server finishes.', '', 'double tap = back'].join('\n'), menu: [] }
      }
      if (f.status === 'cancelled') return { layout: 'text', text: ['Cancelled. Nothing was sent.', '', 'tap = continue'].join('\n'), menu: [] }
      const sent = f.recipients.filter((r) => r.status === 'sent')
      const missed = f.recipients.filter((r) => r.status === 'not_sent' || r.status === 'failed')
      const lines = [
        `${sent.length} messaged${f.kind === 'shipped' ? ' - orders updated' : ''}`,
        ...missed.slice(0, 2).map((r) => cut(`Not sent: ${r.name} - ${r.error ?? r.note}`, LINE)),
        ...(missed.length > 2 ? [`+${missed.length - 2} more not sent`] : []),
      ]
      const items = sentChoices(f)
      return items.length
        ? { layout: 'textlist', text: lines.join('\n'), items, menu: [] }
        : { layout: 'text', text: [...lines, '', 'tap = continue'].join('\n'), menu: [] }
    }
    case 'card': {
      const card = find(state, s.cardId)
      if (!card) return view({ ...state, screen: { name: 'inbox' } })
      const items = cardChoices(card).map((c) => c.label)
      const reply = (draft: string) =>
        card.channel === 'phone'
          ? [cut(`Can't message from here: ${card.channelNote}.`, LINE), 'Tell them from your phone, then tap Done.']
          : [`Reply via ${card.channel === 'chat' ? 'your chat' : 'shop bot'}: "${cut(draft, 150)}"`]
      const lines: string[] = []
      if (card.kind === 'ask_again') {
        const t = when(card.toldAt, now)
        if (askedAfterUpdate(card)) {
          lines.push(`${card.customer} asks again: "${cut(card.quote, 80)}"`, `You told ${card.customer} ${t}: "${cut(card.toldText ?? '', 90)}"`)
          if (card.draft !== card.toldText) lines.push(cut(card.factLine ?? 'Updated since', LINE), ...reply(card.draft))
          else if (card.channel === 'phone') lines.push(...reply(card.draft))
        } else {
          lines.push(`${card.customer}: "${cut(card.quote, 80)}"`, `Your update at ${t} answered it: "${cut(card.toldText ?? '', 90)}"`)
        }
        return { layout: 'textlist', text: lines.join('\n'), items, menu: MAIN_MENU }
      }
      if (card.kind === 'exception') {
        lines.push(`${card.customer}: "${cut(card.quote, 120)}"`, cut(`${card.missing ?? 'Not in your list'} - answer by voice`, 60))
        if (card.channel === 'phone') lines.push(...reply(''))
        return { layout: 'textlist', text: lines.join('\n'), items, menu: MAIN_MENU }
      }
      lines.push(card.kind === 'remind' ? `Tell ${card.customer}: ${cut(card.quote, 80)}` : `${card.customer}: "${cut(card.quote, 120)}"`)
      if (card.kind === 'add_order') lines.push(`Add to orders: ${card.item ?? '?'}${card.paid ? ' · paid' : ' · not paid yet'}`)
      if (card.factLine) lines.push(cut(card.factLine, LINE))
      lines.push(...reply(card.draft))
      return { layout: 'textlist', text: lines.join('\n'), items, menu: MAIN_MENU }
    }
    case 'edit': {
      const card = find(state, s.cardId)
      const who = card?.customer ?? 'customer'
      const secs = (s.heardMs / 1000).toFixed(1)
      if (s.heard && card && card.channel !== 'phone') {
        return {
          layout: 'textlist',
          text: [`Reply to ${who}, exactly as it goes out:`, `"${cut(s.heard, 140)}"`, 'double tap = back'].join('\n'),
          items: editChoices(card).map((c) => c.label),
          menu: [],
        }
      }
      const status = s.micError
        ? 'Microphone not available. Hold to try again, or edit on your phone.'
        : s.listening
          ? `Listening… ${secs} s`
          : s.thinking
            ? 'Got it. Turning it into text…'
            : (s.note ?? 'Hold the touchpad and say the new reply.')
      const title = card?.kind === 'exception' ? `Answer ${who}: "${cut(card.quote, 60)}"` : `Edit reply to ${who}`
      const context = card?.kind === 'exception' && card.missing ? cut(card.missing, LINE) : ''
      return { layout: 'text', text: [title, context, status, '', 'hold = speak · double tap = back'].join('\n'), menu: [] }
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
