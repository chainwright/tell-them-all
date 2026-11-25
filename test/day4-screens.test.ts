import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reduce, view, isRoot, when, MENU_PRIVACY, type Input, type State } from '../app/src/screens.ts'
import type { Card, Fanout, FanoutRecipient } from '../shared/types.ts'

const NOW = Date.UTC(2026, 10, 26, 15, 0, 0)
const nowS = Math.floor(NOW / 1000)

const card = (id: number, over: Partial<Card>): Card => ({
  id,
  kind: 'answer',
  chatId: 7000 + id,
  customer: `C${id}`,
  quote: 'Is the blue mug available?',
  draft: `Hi C${id}, yes, the blue mug is in stock - 2 left. Shall I keep one for you?`,
  channel: 'chat',
  channelNote: 'your chat',
  status: 'pending',
  createdAt: 0,
  ...over,
})

const told = 'Hi Anna, your blue mug shipped today!'
const CARDS: Card[] = [
  card(1, { kind: 'answer', topic: 'stock', factLine: 'Your list: blue mug - 2 left' }),
  card(2, { kind: 'ask_again', customer: 'Anna', topic: 'status', quote: 'any news?', draft: told, toldText: told, toldAt: nowS - 3600, askedAt: nowS - 60 }),
  card(3, { kind: 'ask_again', customer: 'Olena', topic: 'status', quote: 'when will mine ship?', draft: told, toldText: told, toldAt: nowS - 600, askedAt: nowS - 7200 }),
  card(4, { kind: 'ask_again', customer: 'Tom', topic: 'status', quote: 'has it shipped?', draft: 'Hi Tom, yes - your blue mug shipped.', toldText: 'Hi Tom, sorry - orders ship on Monday.', toldAt: nowS - 86400 * 2, askedAt: nowS - 60, factLine: 'Your list: blue mug - shipped since' }),
  card(5, { kind: 'exception', customer: 'Priya', topic: 'shipping', quote: 'Do you ship to Norway?', draft: '', missing: 'Norway is not in your shipping list' }),
  card(6, { kind: 'exception', customer: 'Lena', topic: 'other', quote: 'custom mug?', draft: '', missing: 'Not in your list', channel: 'phone', channelNote: "can't message from here (no message from them in 24 h)" }),
  card(7, { kind: 'add_order', customer: 'Sara', quote: "I'll take the bowl, paid", item: 'speckled bowl', paid: true, draft: 'Thanks Sara! Order noted.' }),
  card(8, { kind: 'remind', customer: 'Ben', quote: "tell from your phone (can't message from here (no message from them in 24 h))", draft: 'Hi Ben, your order shipped today!', channel: 'phone', channelNote: 'quiet 24 h+' }),
  card(9, { kind: 'reply', customer: 'Jonas', quote: 'Hello?', draft: "Hi Jonas, thanks! I'll get back to you in a minute." }),
]

const rec = (chatId: number, name: string, channel: FanoutRecipient['channel'], status: FanoutRecipient['status']): FanoutRecipient => ({
  chatId, name, channel, note: channel === 'phone' ? "can't message from here (no message from them in 24 h)" : 'shop bot', text: `Hi ${name}, shipped!`, why: 'bought', skip: false, status,
})
const fanout = (id: number, status: Fanout['status'], recStatus: FanoutRecipient['status'] = 'pending'): Fanout => ({
  id, kind: 'shipped', heard: 'batch shipped', headline: '3 orders -> SHIPPED', arithmetic: '3 bought = 3', split: 'Send 3: 2 bot · 1 phone', status,
  recipients: [rec(1, 'Anna', 'bot', recStatus), rec(2, 'Tom', 'bot', recStatus), rec(3, 'Lena', 'phone', 'not_sent')], createdAt: 0,
  ...(status === 'scheduled' ? { msLeft: 3000 } : {}),
})
const FANOUTS = [fanout(1, 'draft'), fanout(2, 'scheduled'), fanout(3, 'sent', 'sent'), fanout(4, 'cancelled', 'cancelled')]
const start: State = { screen: { name: 'inbox' }, cards: CARDS, shopConnected: true, fanouts: FANOUTS }
const on = (screen: State['screen']): State => ({ ...start, screen })
const flat = (v: { text: string }) => v.text.replace(/\n/g, ' ')

test('ask again: the card names what she told and when; Resend is right under Later', () => {
  const v = view(on({ name: 'card', cardId: 2 }), NOW)
  const t = when(nowS - 3600, NOW)
  assert.equal(v.text.split('\n')[0], 'Anna asks again: "any news?"')
  // Resend sends exactly what she was told, so that text is on screen in full.
  assert.ok(flat(v).includes(`You told Anna ${t} (Resend sends it again): "${told}"`), flat(v))
  assert.deepEqual(v.items, ['Later', 'Resend to Anna', 'Edit'])
  assert.deepEqual(reduce(on({ name: 'card', cardId: 2 }), { type: 'click', index: 1 }).effects, [{ type: 'act', cardId: 2, action: 'send', shown: told }])
})

test('ask again with a newer fact: "Send update" with the new text; asked before the update: "Done, update answered it"', () => {
  const v = view(on({ name: 'card', cardId: 4 }), NOW)
  assert.match(v.text, /You told Tom 2 d ago: "Hi Tom, sorry - orde/)
  assert.match(v.text, /Your list: blue mug - shipped since/)
  assert.match(flat(v), /You send from your Telegram: "Hi Tom, yes - your blue mug shipped\."/)
  assert.deepEqual(v.items, ['Later', 'Send update to Tom', 'Edit'])
  const before = view(on({ name: 'card', cardId: 3 }), NOW)
  assert.match(before.text, /Your update at \d\d:\d\d answered it/)
  assert.deepEqual(before.items, ['Done, update answered it', 'Resend to Olena', 'Later'])
})

test('answer from the list shows the row it used; exception says what is missing and answers by voice', () => {
  const a = view(on({ name: 'card', cardId: 1 }), NOW)
  assert.equal(a.text.split('\n')[1], 'Your list: blue mug - 2 left')
  assert.equal(a.text.split('\n').slice(2).join(' '), 'You send from your Telegram: "Hi C1, yes, the blue mug is in stock - 2 left. Shall I keep one for you?"')
  assert.deepEqual(a.items, ['Later', 'Send to C1', 'Edit'])
  const e = view(on({ name: 'card', cardId: 5 }), NOW)
  assert.equal(flat(e), 'Priya: "Do you ship to Norway?" Norway is not in your shipping list - answer by voice')
  assert.deepEqual(e.items, ['Answer by voice', 'Later', 'Done, no reply'])
  const r = reduce(on({ name: 'card', cardId: 5 }), { type: 'click', index: 0 })
  assert.equal(r.state.screen.name, 'edit')
  assert.match(view(r.state, NOW).text, /^Answer Priya: "Do you ship to Norway\?"\nNorway is not in your shipping list/)
})

test('voice answer: preview exactly what goes out, then Later / Send / Say it again', () => {
  const s = on({ name: 'edit', cardId: 5, listening: false, heardMs: 1800, heard: 'Yes, Norway is 18 EUR, about a week.' })
  const v = view(s, NOW)
  assert.deepEqual(v.items, ['Later', 'Send to Priya', 'Say it again'])
  assert.match(v.text, /"Yes, Norway is 18 EUR, about a week\."/)
  assert.deepEqual(reduce(s, { type: 'click', index: 1 }).effects, [{ type: 'act', cardId: 5, action: 'send', text: 'Yes, Norway is 18 EUR, about a week.' }])
  const again = reduce(s, { type: 'click', index: 2 })
  assert.equal(again.state.screen.name, 'edit')
  assert.equal((again.state.screen as { heard?: string }).heard, undefined)
  assert.deepEqual(reduce(s, { type: 'click', index: 0 }).effects, [{ type: 'act', cardId: 5, action: 'later' }])
})

test('privacy opened from a card goes back to that card', () => {
  const s = reduce(on({ name: 'card', cardId: 1 }), { type: 'menu', id: MENU_PRIVACY }).state
  assert.equal(s.screen.name, 'privacy')
  assert.deepEqual(reduce(s, { type: 'double' }).state.screen, { name: 'card', cardId: 1 })
  assert.deepEqual(reduce(s, { type: 'click' }).state.screen, { name: 'card', cardId: 1 })
})

// ---- the walk: every screen reachable from the list, every input ----

function inputsFor(s: State): Input[] {
  const v = view(s, NOW)
  const clicks: Input[] = v.items?.length ? v.items.map((_, i) => ({ type: 'click', index: i }) as Input) : [{ type: 'click' }]
  const heard: Input[] =
    s.screen.name === 'say'
      ? [{ type: 'heard', res: { ok: true, transcript: 'batch shipped', message: '', fanout: FANOUTS[0], seconds: 1, sttMs: 1 } }, { type: 'heard', res: { ok: false, transcript: 'hello', message: 'Heard "hello". Not an update I know.', seconds: 1, sttMs: 1 } }]
      : s.screen.name === 'edit'
        ? [{ type: 'heard', res: { ok: true, transcript: 'Yes, Norway is 18 EUR.', message: '', seconds: 1, sttMs: 1 } }]
        : []
  return [...clicks, { type: 'double' }, { type: 'long' }, { type: 'long_release' }, { type: 'scroll', dir: 'down' }, { type: 'scroll', dir: 'up' }, { type: 'timeout' }, { type: 'menu', id: MENU_PRIVACY }, { type: 'audio', ms: 100 }, ...heard]
}

const key = (s: State) => JSON.stringify([s.screen, (s.fanouts ?? []).map((f) => f.recipients.map((r) => r.skip))])

function reachable(): State[] {
  const seen = new Map<string, State>([[key(start), start]])
  const queue = [start]
  while (queue.length && seen.size < 2000) {
    const s = queue.shift()!
    for (const i of inputsFor(s)) {
      const n = reduce(s, i).state
      if (!seen.has(key(n))) {
        seen.set(key(n), n)
        queue.push(n)
      }
    }
  }
  return [...seen.values()]
}

/** Double tap until the root; a pending send is cancelled on the way (the server answers "cancelled"). */
function backToRoot(s: State): string[] {
  const path = [s.screen.name]
  for (let i = 0; i < 6; i++) {
    if (isRoot(s.screen)) return path
    const r = reduce(s, { type: 'double' })
    s = r.state
    const cancel = r.effects.find((e) => e.type === 'fanout_act' && e.action === 'cancel')
    if (cancel && cancel.type === 'fanout_act') {
      const f = s.fanouts!.find((x) => x.id === cancel.id)!
      s = reduce(s, { type: 'fanout', fanout: { ...f, status: 'cancelled' } }).state
    }
    path.push(s.screen.name)
  }
  return isRoot(s.screen) ? path : [...path, 'STUCK']
}

test('walk: from every reachable screen, double tap steps back to the list (a pending send is cancelled on the way)', () => {
  const all = reachable()
  const names = new Set<string>(all.map((s) => s.screen.name))
  for (const n of ['inbox', 'card', 'edit', 'result', 'privacy', 'say', 'fanout', 'preview', 'sending']) assert.ok(names.has(n), `walk reached ${n}`)
  for (const s of all) {
    const path = backToRoot(s)
    assert.notEqual(path.at(-1), 'STUCK', `${JSON.stringify(s.screen)}: ${path.join(' > ')}`)
    assert.ok(path.length <= 4, `back from ${s.screen.name} took ${path.length - 1} double taps: ${path.join(' > ')}`)
  }
})

test('walk: no dead ends: every list item does something, and every screen has a way forward', () => {
  // Waiting screens: the server or speech-to-text moves them on; double tap still works there.
  const waiting = (s: State) =>
    (s.screen.name === 'sending' && !['sent', 'cancelled'].includes(String(s.fanouts?.find((f) => f.id === (s.screen as { id: number }).id)?.status))) ||
    ((s.screen.name === 'say' || s.screen.name === 'edit') && Boolean((s.screen as { thinking?: boolean }).thinking))
  for (const s of reachable()) {
    const v = view(s, NOW)
    for (const [i, label] of (v.items ?? []).entries()) {
      const r = reduce(s, { type: 'click', index: i })
      assert.ok(r.state !== s || r.effects.length > 0, `dead item "${label}" on ${JSON.stringify(s.screen)}`)
      if (/^Later$/.test(label)) assert.ok(r.effects.some((e) => (e.type === 'act' || e.type === 'fanout_act') && e.action === 'later'), `"Later" on ${s.screen.name} saves for later`)
      if (/^Done/.test(label)) assert.ok(r.effects.some((e) => e.type === 'act' && e.action === 'done'), `"${label}" closes the card`)
      if (/^Remind me/.test(label)) assert.ok(r.effects.some((e) => e.type === 'fanout_act' && e.action === 'remind'), '"Remind me" adds the reminder')
    }
    if (isRoot(s.screen) || waiting(s)) continue
    const forward = inputsFor(s).filter((i) => i.type !== 'double').some((i) => {
      const r = reduce(s, i)
      return r.state.screen.name !== s.screen.name || r.effects.length > 0 || JSON.stringify(r.state.screen) !== JSON.stringify(s.screen)
    })
    assert.ok(forward, `no way forward from ${JSON.stringify(s.screen)}`)
    assert.match(v.text + (v.items ?? []).join(' '), /double tap|tap|Send|Later|Done|OK/, `${s.screen.name} says how to move on`)
  }
})

test('every label on every reachable screen fits the 63-byte list limit; menus stay secondary', () => {
  const enc = new TextEncoder()
  for (const s of reachable()) {
    const v = view(s, NOW)
    for (const item of v.items ?? []) assert.ok(enc.encode(item).length <= 63, `${item}`)
    assert.ok(!v.menu.some((m) => /send|later|edit|done|resend/i.test(m.itemName)), 'menu holds only Refresh / Privacy')
  }
})
