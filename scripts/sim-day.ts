// One shop day in the simulator, cleared from the glasses.
// fixtures/day4_day.json: 18 customer messages (English, Ukrainian, Russian) in two waves.
//  morning   10 messages arrive -> she clears every card from the glasses: Send answers drafted
//            from her list, answers by voice what is not in the list, adds an order, puts one
//            question off with Later; on the first card she walks back step by step
//  midday    she says "batch shipped" -> preview -> back -> Send to all
//  afternoon 8 more arrive: ask-again cards (Resend), an order, a missing price (voice), a
//            sold-out answer, and the question she put off, now answered by the update (Done)
// Ends on "Nothing waiting". Every sent text is checked against the card it came from.
// The simulator here has no microphone, so the script plays it (see sim-batch). Speech-to-text
// is local whisper.cpp, or scripted with --fake-stt. Telegram is the fake Bot API.
// Exit 0 = all green. Screenshots: docs/probes/day4-*.png, numbers: docs/probes/day4-day.json.
import { writeFileSync, existsSync } from 'node:fs'
import * as L from './simlib.ts'
import { loadCatalogue } from '../server/orders.ts'
import { inventedNumbers, loadShop } from '../server/answers.ts'
import { buildShop, loadDay, type DayMessage } from '../server/dayfixture.ts'
import { FakeTranscriber, WhisperCppTranscriber, type Transcriber } from '../server/voice/transcriber.ts'
import { cardChoices } from '../app/src/screens.ts'
import type { Card, InboxResponse } from '../shared/types.ts'

const fails: string[] = []
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) fails.push(name)
}
const fakeStt = process.argv.includes('--fake-stt')
const bin = process.env.WHISPER_CLI ?? `${L.ROOT}vendor/whisper/bin/whisper-cli`
const model = process.env.WHISPER_MODEL ?? `${L.ROOT}vendor/whisper/models/ggml-small-q5_1.bin`
const fx = loadDay(`${L.ROOT}fixtures/day4_day.json`)
const catalogue = loadCatalogue(`${L.ROOT}fixtures/catalogue.demo.json`)
const facts = loadShop(`${L.ROOT}fixtures/shop.demo.json`, catalogue)

let shotNo = 0
const shot = async (slug: string) => L.savePng(await L.screenshot(), `docs/probes/day4-${String(++shotNo).padStart(2, '0')}-${slug}.png`)
let taps = 0
const tap = async (a: Parameters<typeof L.input>[0]) => {
  taps++
  await L.input(a)
}

let be: L.Backend
const inbox = async (): Promise<InboxResponse> => (await (await fetch(`${be.base}/api/inbox`)).json()) as InboxResponse
const sentTo = (chatId: number) => be.bot.sent.filter((m) => m.chat_id === chatId)

/** What she does with each message, in order (a message can need two steps: Later, then Done). */
const plan = new Map<DayMessage, string[]>()
for (const m of fx.messages) if (m.do) plan.set(m, Array.isArray(m.do) ? [...m.do] : [m.do])
const messageFor = (c: Card) => fx.messages.find((m) => m.chat === c.chatId && m.text === c.quote)

interface Done {
  customer: string
  kind: string
  action: string
  ms: number
  sent?: string
}
const done: Done[] = []
const shotKinds = new Set<string>()

/** The result goes back to the list by itself after 2.5 s (no tap needed). */
async function backToInbox(after: number): Promise<void> {
  await L.waitLog('screen=inbox', 8000, after)
  await L.sleep(900) // the list refreshes from the server
}

/** The last screen line the app logged. */
function lastScreen(): string {
  return [...L.consoleSeen].reverse().find((e) => e.message.includes('[tta] screen='))?.message ?? ''
}

/** A long card is split into pages: tap through to the last one, where the actions are. */
async function toLastPage(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await L.pollConsole()
    const p = /pages=(\d+)\/(\d+)/.exec(lastScreen())
    if (!p || p[1] === p[2]) return
    const m = L.lastId()
    await tap('click')
    await L.waitLog('[tta] screen=', 4000, m)
    await L.sleep(300)
  }
}

/**
 * Picks row `index` of the actions. Row 0 arrives with no index, so for anything that sends,
 * the app asks first ("Send to Anna?"): one more tap. Then the 5 s window, then the result.
 */
async function approve(index: number, sends: boolean, cardId: number, action: string): Promise<L.ConsoleEntry> {
  const m = L.lastId()
  await pick(index)
  if (sends && index === 0) {
    await L.waitLog(/confirm/, 4000, m)
    await L.sleep(300)
    if (!shotKinds.has('confirm')) {
      shotKinds.add('confirm')
      await shot('confirm')
    }
    await tap('click')
  }
  if (!sends) return L.waitLog(new RegExp(`action ${action} card=${cardId} ok=`), 8000, m)
  await L.waitLog(new RegExp(`action ${action} card=${cardId} ok=true status=scheduled`), 8000, m)
  if (!shotKinds.has('countdown')) {
    await L.sleep(1200)
    shotKinds.add('countdown')
    await shot('countdown')
  }
  return L.waitLog(new RegExp(`card ${cardId} (done|failed|unknown|later) result=`), 12000, m)
}

/** Opens the top card and makes sure the glasses opened the one the server has on top. */
async function openTop(expect: Card): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const m = L.lastId()
    await tap('click')
    const e = await L.waitLog(/screen=(card|fanout|sending)/, 5000, m)
    if (e.message.includes(`card=${expect.id}`)) return
    const b = L.lastId()
    await tap('double_click')
    await L.waitLog('screen=inbox', 4000, b)
    await L.sleep(1500)
  }
  throw new Error(`glasses did not open card ${expect.id}`)
}

async function pick(index: number): Promise<void> {
  for (let i = 0; i < index; i++) {
    await tap('down') // the firmware moves the highlight; no event reaches the app
    await L.sleep(300)
  }
  await tap('click')
}

/** Back one step at a time: card -> Edit -> back -> Privacy (menu) -> back -> card -> back -> list. */
async function walkBack(c: Card): Promise<void> {
  const choices = cardChoices(c)
  let m = L.lastId()
  await pick(choices.findIndex((x) => x.choice === 'edit'))
  await L.waitLog('screen=edit', 4000, m)
  await L.sleep(500)
  await shot('edit')
  m = L.lastId()
  await tap('double_click')
  await L.waitLog(`screen=card card=${c.id}`, 4000, m)
  check('Edit -> double tap -> back on the same card', true)
  m = L.lastId()
  await tap('context_menu')
  await L.sleep(600)
  await tap('down')
  await L.sleep(300)
  await tap('click')
  await L.waitLog('screen=privacy', 4000, m)
  await L.sleep(500)
  await shot('privacy-from-card')
  m = L.lastId()
  await tap('double_click')
  await L.waitLog(`screen=card card=${c.id}`, 4000, m)
  check('Privacy (OS menu) -> double tap -> back on the card it came from', true)
  m = L.lastId()
  await tap('double_click')
  await L.waitLog('screen=inbox', 4000, m)
  check('card -> double tap -> the list', true)
  await L.sleep(700)
}

async function clearCard(c: Card, walk: boolean): Promise<void> {
  const msg = messageFor(c)
  if (!msg) throw new Error(`card ${c.id} (${c.customer}: ${c.quote}) is not from the fixture`)
  const steps = plan.get(msg) ?? []
  const action = steps.shift()
  if (!action) throw new Error(`no plan for ${c.customer}: ${c.quote}`)
  await openTop(c)
  await L.sleep(600)
  const kind = `${c.kind}${c.topic ? `-${c.topic}` : ''}${c.kind === 'ask_again' && (c.askedAt ?? 0) < (c.toldAt ?? 0) ? '-answered' : ''}`
  if (!shotKinds.has(kind)) {
    shotKinds.add(kind)
    await shot(kind)
  }
  if (walk) {
    await walkBack(c)
    await openTop(c)
    await L.sleep(500)
  }
  const choices = cardChoices(c)
  const t0 = Date.now()
  const before = sentTo(c.chatId).length
  if (action.startsWith('voice:')) {
    let m = L.lastId()
    await pick(choices.findIndex((x) => x.choice === 'edit'))
    await L.waitLog('screen=edit', 4000, m)
    await L.sleep(400)
    m = L.lastId()
    await L.speak(be.base, `${L.ROOT}fixtures/voice/${action.slice(6)}`)
    const heard = await L.waitLog(/heard ok=/, 20000, m)
    const transcript = /text="([^"]*)"/.exec(heard.message)?.[1] ?? ''
    await L.sleep(700)
    if (!shotKinds.has('voice-preview')) {
      shotKinds.add('voice-preview')
      await shot('voice-answer-preview')
    }
    await toLastPage()
    const r = await approve(0, true, c.id, 'send') // Send to ...
    const out = sentTo(c.chatId).at(-1)
    check(`${c.customer}: answered by voice, sent exactly what the glasses showed`, /done/.test(r.message) && out?.text === transcript && sentTo(c.chatId).length === before + 1, `"${transcript}"`)
    done.push({ customer: c.customer, kind, action: 'voice', ms: Date.now() - t0, sent: out?.text })
  } else {
    const want = action === 'send' ? 'send' : action
    const i = choices.findIndex((x) => x.choice === want)
    if (i < 0) throw new Error(`${c.customer}: no "${want}" on the card (${choices.map((x) => x.label).join(' / ')})`)
    await toLastPage()
    const sends = want === 'send' || want === 'add_order' || want === 'add_order_paid'
    const r = await approve(i, sends, c.id, want === 'add_order_paid' ? 'add_order' : want)
    const out = sentTo(c.chatId)
    if (want === 'send') {
      const text = out.at(-1)?.text
      const invented = inventedNumbers(text ?? '', [c.factLine ?? '', c.toldText ?? ''])
      check(`${c.customer} (${kind}): approved on the glasses, sent the card's own draft after the 5 s window`, /done/.test(r.message) && out.length === before + 1 && text === c.draft && invented.length === 0, `"${text}"`)
    } else if (want === 'add_order' || want === 'add_order_paid') {
      const paid = (be.db.prepare(`SELECT paid FROM orders WHERE chat_id = ? AND item = ?`).get(c.chatId, c.item ?? '') as { paid: number } | undefined)?.paid
      const ok = /done/.test(r.message) && out.length === before + 1 && /STOP/.test(out.at(-1)?.text ?? '') && paid === (want === 'add_order_paid' ? 1 : 0)
      check(`${c.customer}: order added (${want === 'add_order_paid' ? 'paid: she checked' : 'not paid yet'}) and confirmed (deep link, STOP)`, ok, c.item ?? '')
    } else {
      check(`${c.customer} (${kind}): ${want}, nothing sent`, /ok=true/.test(r.message) && out.length === before, r.message.replace('[tta] ', ''))
    }
    done.push({ customer: c.customer, kind, action: want, ms: Date.now() - t0, sent: want !== 'later' && want !== 'done' ? out.at(-1)?.text : undefined })
  }
  await backToInbox(L.lastId() - 1)
}

/** Clears the list from the glasses, top card first, until only cards waiting for later remain. */
async function clearWave(wave: number): Promise<void> {
  let first = wave === 1
  for (let guard = 0; guard < 30; guard++) {
    const box = await inbox()
    // A card put off with Later comes back after the next update (afternoon), not in the same wave.
    const next =
      box.cards.find((c) => c.status !== 'later') ??
      (wave > 1 ? box.cards.find((c) => { const m = messageFor(c); return m && (plan.get(m)?.length ?? 0) > 0 }) : undefined)
    if (!next) return
    // The glasses show pending cards first and later ones at the end; open the one at the top.
    if (box.cards[0].id !== next.id) throw new Error(`expected ${next.customer} on top, the list starts with ${box.cards[0].customer}`)
    await clearCard(next, first)
    first = false
  }
  throw new Error(`wave ${wave} did not clear`)
}

function feedWave(shop: Awaited<ReturnType<typeof buildShop>>, wave: number): Record<string, string> {
  const msgs = fx.messages.filter((m) => m.wave === wave)
  const nowS = Math.floor(Date.now() / 1000)
  const got: Record<string, string> = {}
  msgs.forEach((m, i) => {
    // Morning: they came in over the last few minutes. Afternoon: after the update went out.
    const r = shop.feed(m, wave === 1 ? nowS - (msgs.length - i) * 20 : nowS + 1 + i)
    got[`${shop.names.get(m.chat)}: ${m.text}`] = r.intent ?? r.kind
  })
  return got
}

try {
  const voiceSays = [...fx.messages.filter((m) => m.wave === 1 && m.say).map((m) => m.say!), 'batch shipped', ...fx.messages.filter((m) => m.wave === 2 && m.say).map((m) => m.say!)]
  let transcriber: Transcriber
  if (fakeStt) transcriber = new FakeTranscriber(voiceSays)
  else {
    if (!existsSync(bin) || !existsSync(model)) throw new Error('whisper.cpp not built: see README "Voice" (or run with --fake-stt)')
    transcriber = new WhisperCppTranscriber({ bin, model })
  }
  const shop = await buildShop(fx, facts)
  be = await L.startBackendWith(shop.db, shop.bot, shop.ingest, { catalogue, transcriber })
  const dayStart = Date.now()

  // ---- morning ----
  const w1 = feedWave(shop, 1)
  const w1Want = Object.fromEntries(fx.messages.filter((m) => m.wave === 1).map((m) => [`${shop.names.get(m.chat)}: ${m.text}`, m.expect]))
  check('morning: 10 messages taken for what they are', JSON.stringify(w1) === JSON.stringify(w1Want), Object.values(w1).join(', '))
  await L.startVite()
  await L.startSimulator('/?reset=1&mic=feed')
  await L.waitLog('screen=inbox', 20000)
  await L.sleep(900)
  await shot('morning-list')
  const morning = await inbox()
  check('morning list: one card per question, "thank you!" makes none', morning.cards.length === 9, morning.cards.map((c) => `${c.customer}:${c.topic ?? c.kind}`).join(' '))
  await clearWave(1)
  const left = await inbox()
  check('morning cleared from the glasses; one question put off with Later', left.cards.length === 1 && left.cards[0].status === 'later', left.cards.map((c) => `${c.customer}:${c.status}`).join(' '))
  await L.sleep(600)
  await shot('morning-done-one-later')

  // ---- midday: "batch shipped" ----
  let m = L.lastId()
  const s = await L.speak(be.base, `${L.ROOT}fixtures/voice/batch_shipped.wav`)
  const card = await L.waitLog(/screen=fanout fanout=\d+/, 20000, m)
  const fanoutId = Number(/fanout=(\d+)/.exec(card.message)![1])
  const f = be.server.fanouts.get(fanoutId)!
  check('"batch shipped" -> the 5 paid open orders, everyone reachable', f.recipients.length === 5 && f.recipients.every((r) => r.channel !== 'phone'), `${f.headline} · ${f.split} · ${Date.now() - s.releasedAt} ms after release`)
  await L.sleep(600)
  await shot('fanout-card')
  m = L.lastId()
  await tap('click') // "See all 5 messages"
  await L.waitLog('screen=preview', 4000, m)
  m = L.lastId()
  await tap('double_click')
  await L.waitLog(`screen=fanout fanout=${fanoutId}`, 4000, m)
  m = L.lastId()
  await tap('double_click')
  await L.waitLog('screen=inbox', 4000, m)
  check('preview -> back -> update card -> back -> the list (update kept as a draft row)', be.server.fanouts.get(fanoutId)!.status === 'draft')
  await L.sleep(900)
  m = L.lastId()
  await tap('click') // the draft update is the first row
  await L.waitLog(`screen=fanout fanout=${fanoutId}`, 4000, m)
  await L.sleep(400)
  // Send only after every message was on screen: see all 5, then Send on the summary.
  m = L.lastId()
  await tap('click') // "See all 5 messages"
  await L.waitLog('screen=preview', 4000, m)
  for (let i = 1; i <= f.recipients.length; i++) {
    const p = L.lastId()
    await tap('down')
    await L.waitLog(/screen=preview .*idx=\d+/, 4000, p)
    await L.sleep(250)
  }
  await shot('fanout-summary')
  m = L.lastId()
  await tap('click') // "Send to 5" (first row: the app asks first)
  await L.waitLog(/confirm/, 4000, m)
  await tap('click')
  await L.waitLog(/fanout send id=\d+ ok=true/, 5000, m)
  await L.waitLog(new RegExp(`fanout ${fanoutId} sent sent=5`), 15000, m)
  await L.sleep(700)
  await shot('fanout-sent')
  check('5 customers got "shipped", each their own text', new Set(be.bot.sent.filter((x) => /shipped|відправлено|отправлен/.test(x.text)).map((x) => x.chat_id)).size === 5)
  m = L.lastId()
  await tap('click') // result: tap = continue
  await backToInbox(m)

  // ---- afternoon ----
  const w2 = feedWave(shop, 2)
  const w2Want = Object.fromEntries(fx.messages.filter((m) => m.wave === 2).map((m) => [`${shop.names.get(m.chat)}: ${m.text}`, m.expect]))
  check('afternoon: 8 messages taken for what they are', JSON.stringify(w2) === JSON.stringify(w2Want), Object.values(w2).join(', '))
  const later = (await inbox()).cards.find((c) => c.customer === 'Олена')
  check('the question she put off is answered by the update now', later?.kind === 'ask_again' && (later.askedAt ?? 0) < (later.toldAt ?? 0), `${later?.kind}: ${later?.toldText ?? ''}`)
  await L.sleep(6000) // the glasses poll the list every 5 s
  await shot('afternoon-list')
  await clearWave(2)

  // ---- end of day ----
  const end = await inbox()
  await L.sleep(900)
  await shot('nothing-waiting')
  check('end of day: nothing waiting, no open update', end.cards.length === 0 && (end.fanouts ?? []).length === 0, `${end.cards.length} cards`)
  const leftover = [...plan.entries()].filter(([, v]) => v.length > 0)
  check('every planned step was done', leftover.length === 0, leftover.map(([k]) => k.text).join(' | '))
  const stop = (shop.db.prepare(`SELECT COUNT(*) AS n FROM optouts`).get() as { n: number }).n
  check('STOP recorded, no card for it', stop === 1)
  await L.pollConsole()
  const errors = L.consoleSeen.filter((e) => e.level === 'error')
  check('no console errors', errors.length === 0, errors.map((e) => e.message).join(' | ').slice(0, 200))
  const rejected = L.consoleSeen.filter((e) => e.message.includes('rebuildPageContainer returned false'))
  check('every screen was accepted by the simulator (no rejected page)', rejected.length === 0, rejected.map((e) => e.message).join(' | ').slice(0, 200))

  const result = {
    date: new Date().toISOString(),
    stt: fakeStt ? 'fake' : 'whisper.cpp v1.9.5, ggml-small-q5_1, CPU',
    messages: fx.messages.length,
    cards: done.length,
    messagesSent: be.bot.sent.length,
    taps,
    dayWallMs: Date.now() - dayStart,
    medianCardMs: done.map((d) => d.ms).sort((a, b) => a - b)[Math.floor(done.length / 2)],
    cardsCleared: done,
  }
  writeFileSync(`${L.ROOT}docs/probes/day4-day.json`, JSON.stringify(result, null, 1) + '\n')
  console.log(JSON.stringify({ ...result, cardsCleared: undefined }))
} catch (err) {
  check('run', false, err instanceof Error ? err.message : String(err))
  await L.pollConsole().catch(() => [])
  console.error('last console lines:\n' + L.consoleSeen.slice(-15).map((e) => `  ${e.id} ${e.level} ${e.message.slice(0, 200)}`).join('\n'))
} finally {
  L.cleanup()
}
console.log(fails.length ? 'sim-day: FAILED' : 'sim-day: all green')
process.exit(fails.length ? 1 : 0)
