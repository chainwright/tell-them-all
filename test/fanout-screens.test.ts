import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reduce, sendable, view, withCards, type State } from '../app/src/screens.ts'
import { VoiceUplink, toBytes, FLUSH_BYTES, type VoiceTransport } from '../app/src/voice.ts'
import type { Fanout, FanoutRecipient, VoiceEndResponse } from '../shared/types.ts'

const rec = (chatId: number, name: string, channel: FanoutRecipient['channel'], over: Partial<FanoutRecipient> = {}): FanoutRecipient => ({
  chatId,
  name,
  channel,
  note: channel === 'phone' ? "can't message from here (no message from them in 24 h)" : channel === 'chat' ? 'your chat' : 'shop bot',
  text: `Hi ${name}, your order shipped today!`,
  why: 'bought',
  skip: false,
  status: channel === 'phone' ? 'not_sent' : 'pending',
  ...over,
})

const batch = (over: Partial<Fanout> = {}): Fanout => ({
  id: 5,
  kind: 'shipped',
  heard: 'batch shipped.',
  headline: 'Shipped today: 9 paid orders',
  arithmetic: '9 bought = 9',
  split: '2 from your Telegram, 6 from your shop bot, 1 you tell from your phone',
  status: 'draft',
  recipients: [
    rec(1, 'Anna', 'chat'), rec(2, 'Jonas', 'chat'),
    ...['Priya', 'Sara', 'Tom', 'Marta', 'Олег', 'Марія'].map((n, i) => rec(10 + i, n, 'bot')),
    rec(9, 'Lena', 'phone'),
  ],
  createdAt: 0,
  ...over,
})

const inbox = (fanouts: Fanout[] = []): State => ({ screen: { name: 'inbox' }, cards: [], shopConnected: true, fanouts })
const bytes = (s: string) => new TextEncoder().encode(s).length

test('hold on the list = say an update; release ends the phrase; double tap while listening drops it', () => {
  let r = reduce(inbox(), { type: 'long' })
  assert.deepEqual(r.state.screen, { name: 'say', listening: true, heardMs: 0 })
  assert.deepEqual(r.effects, [{ type: 'mic', on: true, purpose: 'fact' }])
  r = reduce(r.state, { type: 'audio', ms: 1200 })
  assert.match(view(r.state).text, /Listening… 1\.2 s/)
  const drop = reduce(r.state, { type: 'double' })
  assert.deepEqual([drop.state.screen.name, drop.effects], ['inbox', [{ type: 'mic', on: false, discard: true }]])
  r = reduce(r.state, { type: 'long_release' })
  assert.deepEqual(r.effects, [{ type: 'mic', on: false }])
  assert.match(view(r.state).text, /Working out who to tell/)
})

test('heard a fact -> the fan-out card: what was heard, what it means, every name, who is not sent; preview first', () => {
  const s: State = { ...inbox(), screen: { name: 'say', listening: false, heardMs: 900, thinking: true } }
  const res: VoiceEndResponse = { ok: true, transcript: 'batch shipped.', message: '', fanout: batch(), seconds: 0.9, sttMs: 1100 }
  const r = reduce(s, { type: 'heard', res })
  assert.deepEqual(r.state.screen, { name: 'fanout', id: 5 })
  const v = view(r.state)
  const lines = v.text.split('\n')
  assert.equal(lines[0], 'Nothing sent yet. Heard: "batch shipped."')
  assert.equal(lines[1], 'Shipped today: 9 paid orders')
  for (const n of ['Anna', 'Jonas', 'Priya', 'Sara', 'Tom', 'Marta', 'Олег', 'Марія', 'Lena']) assert.ok(v.text.includes(n), `${n} named`)
  assert.doesNotMatch(v.text, /\+\d/, 'no hidden names')
  for (const line of lines) assert.ok(line.length <= 52, line)
  assert.deepEqual(v.items, ['See all 9 messages', 'Later'])
  assert.deepEqual(v.menu, [])
})

const seenAll = (st: State): State => {
  let x: State = { ...st, screen: { name: 'preview', id: 5, index: 0 } }
  for (let i = 0; i < 9; i++) x = reduce(x, { type: 'scroll', dir: 'down' }).state
  return { ...x, screen: { name: 'fanout', id: 5 } }
}

test('a phrase that is not a fact stays on the say screen with what was heard', () => {
  const s: State = { ...inbox(), screen: { name: 'say', listening: false, heardMs: 900, thinking: true } }
  const r = reduce(s, { type: 'heard', res: { ok: false, transcript: 'hello', message: 'Heard "hello". Not an update I know. Try "batch shipped".', seconds: 1, sttMs: 900 } })
  assert.match(view(r.state).text, /Not an update I know/)
})

test('preview: swipe through all 9 to the summary, tap removes a name (and puts it back), Lena offers remind me', () => {
  let s: State = { ...inbox([batch()]), screen: { name: 'fanout', id: 5 } }
  s = reduce(s, { type: 'click', index: 0 }).state
  assert.deepEqual(s.screen, { name: 'preview', id: 5, index: 0 })
  const seen: string[] = []
  for (let i = 0; i < 9; i++) {
    const v = view(s)
    assert.equal(v.layout, 'text', 'text page so swipes reach the app')
    seen.push(v.text.split('\n')[0])
    s = reduce(s, { type: 'scroll', dir: 'down' }).state
  }
  assert.equal(seen[0], '1/9 · Anna · from your Telegram')
  assert.equal(seen[8], '9/9 · Lena · not from the glasses')
  assert.deepEqual(s.screen, { name: 'preview', id: 5, index: 9 }, 'the summary after the last message')
  assert.deepEqual(view(s).items, ['Later', 'Send to 8'])
  s = reduce(s, { type: 'scroll', dir: 'up' }).state
  assert.match(view(s).text, /Not sent: can't message from here[\s\S]*tap = remind me/)
  assert.deepEqual(reduce(s, { type: 'click' }).effects, [{ type: 'fanout_act', id: 5, action: 'remind' }])
  for (let i = 0; i < 7; i++) s = reduce(s, { type: 'scroll', dir: 'up' }).state // Jonas
  assert.match(view(s).text, /^2\/9 · Jonas/)
  const rm = reduce(s, { type: 'click' })
  assert.deepEqual(rm.effects, [{ type: 'fanout_act', id: 5, action: 'skip', chatId: 2 }])
  assert.match(view(rm.state).text, /Left out/)
  const back = reduce(rm.state, { type: 'double' })
  assert.deepEqual(back.state.screen, { name: 'fanout', id: 5 })
  assert.deepEqual(view(back.state).items?.[1], 'Send to 7', 'leaving someone out keeps the rest seen')
  assert.deepEqual(reduce(rm.state, { type: 'click' }).effects, [{ type: 'fanout_act', id: 5, action: 'unskip', chatId: 2 }])
})

test('Send: 5 s countdown with double tap = cancel, then progress, then the result with Remind me', () => {
  let s: State = seenAll({ ...inbox([batch()]), screen: { name: 'fanout', id: 5 } })
  const send = reduce(s, { type: 'click', index: 1 })
  assert.deepEqual(send.effects, [{ type: 'fanout_act', id: 5, action: 'send', shown: sendable(batch()).map((r) => ({ chatId: r.chatId, text: r.text })) }, { type: 'watch', id: 5 }])
  s = reduce(send.state, { type: 'fanout', fanout: batch({ status: 'scheduled', msLeft: 5000 }), at: 1000 }).state
  assert.deepEqual(s.screen, { name: 'sending', id: 5, deadline: 6000 })
  assert.match(view(s, 1000).text, /^Sending to 8 in 5s/)
  assert.match(view(s, 3500).text, /^Sending to 8 in 3s/)
  assert.match(view(s, 1000).text, /double tap = cancel/)
  assert.deepEqual(reduce(s, { type: 'double' }).effects, [{ type: 'fanout_act', id: 5, action: 'cancel' }])
  // Tap does nothing in the window: Send and Cancel are different gestures.
  assert.deepEqual(reduce(s, { type: 'click' }).effects, [])

  const sent = batch({
    status: 'sent',
    recipients: batch().recipients.map((r) => (r.channel === 'phone' ? r : { ...r, status: 'sent' })),
  })
  s = reduce(s, { type: 'fanout', fanout: sent }).state
  const v = view(s)
  assert.equal(v.text.replace(/\n+/g, ' '), "8 messaged - orders updated Not sent: Lena - can't message from here (no message from them in 24 h) Lena is in your list to tell from your phone. tap = continue")
  assert.equal(v.items, undefined, 'nothing to choose: the reminder is already in the list')
  assert.deepEqual(reduce(s, { type: 'click' }).effects, [{ type: 'refresh' }])

  const cancelled = reduce({ ...s, screen: { name: 'sending', id: 5 } }, { type: 'fanout', fanout: batch({ status: 'cancelled' }) }).state
  assert.match(view(cancelled).text, /Cancelled. Nothing was sent/)
})

test('the list shows open updates first; a sending one reopens the progress page', () => {
  const s = inbox([batch({ status: 'sending' })])
  const v = view(s)
  assert.equal(v.items?.[0], 'Sending · Shipped today: 9 paid orders')
  for (const item of v.items ?? []) assert.ok(bytes(item) <= 63)
  const r = reduce(s, { type: 'click', index: 0 })
  assert.deepEqual([r.state.screen.name, r.effects], ['sending', [{ type: 'watch', id: 5 }]])
  // A finished update leaves the open list but stays on screen while it is shown.
  const kept = withCards({ ...s, screen: { name: 'sending', id: 5 } }, [], true, [])
  assert.equal(kept.fanouts?.[0]?.id, 5)
})

test('Edit by voice: heard text becomes the reply, one tap sends exactly that', () => {
  const card = { id: 1, kind: 'reply' as const, chatId: 7, customer: 'Anna', quote: 'Has mine shipped?', draft: 'Hi Anna', channel: 'chat' as const, channelNote: 'your chat', status: 'pending' as const, createdAt: 0 }
  let s: State = { screen: { name: 'edit', cardId: 1, listening: false, heardMs: 0 }, cards: [card], shopConnected: true }
  s = reduce(s, { type: 'long' }).state
  s = reduce(s, { type: 'long_release' }).state
  s = reduce(s, { type: 'heard', res: { ok: true, transcript: 'Yes, it went out today.', message: '', seconds: 1.4, sttMs: 1000 } }).state
  const v = view(s)
  assert.match(v.text, /"Yes, it went out today\."/)
  assert.deepEqual(v.items, ['Later', 'Send to Anna', 'Say it again'])
  assert.deepEqual(reduce(s, { type: 'click', index: 1 }).effects, [{ type: 'act', cardId: 1, action: 'send', text: 'Yes, it went out today.' }])
})

test('voice uplink: numbered ~300 ms chunks in order, early audio waits for the session', async () => {
  const posted: Array<[string, number, number]> = []
  let open!: (id: string) => void
  const t: VoiceTransport = {
    start: () => new Promise((r) => (open = r)),
    pcm: async (id, seq, b) => void posted.push([id, seq, b.length]),
    end: async () => ({ ok: true, transcript: 'batch shipped', message: '', seconds: 1, sttMs: 1 }),
  }
  const u = new VoiceUplink(t)
  u.begin('c1', 'fact')
  for (let i = 0; i < 10; i++) u.push(new Uint8Array(3200)) // 1 s of 100 ms events before the session exists
  open('sess')
  const res = await u.finish()
  assert.equal(res.transcript, 'batch shipped')
  assert.deepEqual(posted.map((p) => p[1]), [0, 1, 2, 3])
  assert.equal(posted.reduce((n, p) => n + p[2], 0), 32000)
  assert.ok(posted.every((p) => p[0] === 'sess' && p[2] <= FLUSH_BYTES))
  assert.deepEqual([...toBytes([1, 2, 3])], [1, 2, 3])
  assert.deepEqual([...toBytes(btoa('\x01\x02'))], [1, 2])
})
