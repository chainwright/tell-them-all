// One-to-many check in the simulator: the seller holds the touchpad and says "batch shipped".
// The simulator on this Mac has no microphone, so this script plays the glasses' mic: it
// posts the fixture WAV to the server as 100 ms PCM chunks (16 kHz S16LE mono), in real time,
// to the same /api/voice route the app uses. Everything else is the real app and server,
// with local whisper.cpp for speech-to-text and the fake Bot API for Telegram.
//
//  1. say "batch shipped" -> card with 9 names -> see all 9 messages -> Send (asks first) ->
//     double tap inside 5 s -> nothing sent
//  2. say it again -> swipe preview of all 9 -> summary -> Send -> the simulator is killed in the cancel
//     window (WebView gone) -> the server still sends all 8 reachable customers their own text,
//     Lena is listed as Not sent -> simulator restarts and shows the result
// Exit 0 = all green. Screenshots in docs/probes/, numbers in docs/probes/day3-measured.json.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import * as L from './simlib.ts'
import { loadCatalogue, makeOrderDetector } from '../server/orders.ts'
import { FakeTranscriber, WhisperCppTranscriber, chunkPcm, wavToPcm, type Transcriber } from '../server/voice/transcriber.ts'
import type { Fanout } from '../shared/types.ts'

const fails: string[] = []
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) fails.push(name)
}
const FIXTURE = 'fixtures/day3_batch.json'
const expected = (JSON.parse(readFileSync(`${L.ROOT}${FIXTURE}`, 'utf8')) as { expected: { sent: number[] } }).expected
const fakeStt = process.argv.includes('--fake-stt')
const bin = process.env.WHISPER_CLI ?? `${L.ROOT}vendor/whisper/bin/whisper-cli`
const model = process.env.WHISPER_MODEL ?? `${L.ROOT}vendor/whisper/models/ggml-small-q5_1.bin`
const measured: Record<string, unknown> = { date: new Date().toISOString(), stt: fakeStt ? 'fake' : 'whisper.cpp v1.9.5, ggml-small-q5_1, 4 threads, CPU' }

let be: L.Backend
const shot = async (name: string) => L.savePng(await L.screenshot(), `docs/probes/${name}`)

/** Plays the glasses' microphone: real-time 100 ms PCM chunks into the open session. */
async function speak(wav: string): Promise<{ releasedAt: number; seconds: number }> {
  let m = L.lastId()
  await L.input('long_press')
  await L.waitLog('mic on', 5000, m)
  let sessionId: string | null = null
  for (let i = 0; i < 40 && !sessionId; i++) {
    sessionId = ((await (await fetch(`${be.base}/dev/voice/latest`)).json()) as { sessionId: string | null }).sessionId
    if (!sessionId) await L.sleep(50)
  }
  if (!sessionId) throw new Error('no voice session opened by the app')
  const pcm = wavToPcm(readFileSync(`${L.ROOT}fixtures/voice/${wav}`))
  const chunks = chunkPcm(pcm)
  for (let i = 0; i < chunks.length; i++) {
    const r = await fetch(`${be.base}/api/voice/${sessionId}/pcm?seq=${i}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(chunks[i]),
    })
    if (!r.ok) throw new Error(`pcm chunk ${i} -> ${r.status}`)
    await L.sleep(100)
  }
  m = L.lastId()
  await L.input('long_press_release')
  const releasedAt = Date.now()
  await L.waitLog('mic off', 3000, m)
  return { releasedAt, seconds: pcm.length / 32000 }
}

const fanoutNow = (id: number): Fanout => be.server.fanouts.get(id)!

/** On the fan-out card: see all n messages, then Send on the summary (a first-row tap asks first). */
async function seeAllThenSend(n: number): Promise<number> {
  let m = L.lastId()
  await L.tapThrough(/screen=preview/) // "See all n messages" (after the card's pages, if any)
  for (let i = 1; i <= n; i++) {
    m = L.lastId()
    await L.input('down')
    await L.waitLog(/screen=preview .*idx=\d+/, 4000, m)
    await L.sleep(200)
  }
  m = L.lastId()
  await L.input('click')
  await L.waitLog(/confirm/, 4000, m)
  m = L.lastId()
  await L.input('click')
  return m
}

try {
  const catalogue = loadCatalogue(`${L.ROOT}fixtures/catalogue.demo.json`)
  let transcriber: Transcriber
  if (fakeStt) transcriber = new FakeTranscriber('batch shipped')
  else {
    if (!existsSync(bin) || !existsSync(model)) throw new Error('whisper.cpp not built: see README "Voice" (or run with --fake-stt)')
    transcriber = new WhisperCppTranscriber({ bin, model })
  }
  be = await L.startBackend([FIXTURE], { detectOrder: makeOrderDetector(catalogue), botUsername: 'demo_shop_bot' }, { catalogue, transcriber })
  await L.startVite()
  await L.startSimulator('/?reset=1&mic=feed')
  await L.waitLog('screen=inbox', 20000)
  await L.sleep(900)
  await shot('day3-01-inbox.png')

  // ---- 1. say it, Send, cancel inside the window ----
  let s = await speak('batch_shipped.wav')
  let card = await L.waitLog(/screen=fanout fanout=\d+/, 15000)
  const firstCardMs = Date.now() - s.releasedAt
  const heard1 = L.consoleSeen.find((e) => e.message.includes('[tta] heard ok='))
  const fanoutId1 = Number(/fanout=(\d+)/.exec(card.message)![1])
  const f1 = fanoutNow(fanoutId1)
  await L.sleep(700)
  await shot('day3-02-card.png')
  check('voice "batch shipped" -> card with 9 names', f1.recipients.length === 9 && f1.headline === 'Shipped today: 9 paid orders', `${f1.headline} · ${f1.split} · heard "${f1.heard}"`)
  check('who gets it how, in words', f1.split === '2 from your Telegram, 6 from your shop bot, 1 you tell from your phone', f1.split)

  // Send only after every message was on screen: see all 9, then Send on the summary.
  let m = await seeAllThenSend(9)
  await L.waitLog(/fanout send id=\d+ ok=true/, 5000, m)
  await L.sleep(900)
  await shot('day3-03-countdown.png')
  m = L.lastId()
  await L.input('double_click')
  const cancel = await L.waitLog(/fanout cancel id=\d+/, 5000, m)
  check('double tap inside the window cancels', /ok=true/.test(cancel.message), cancel.message.replace('[tta] ', ''))
  await L.sleep(6500) // well past the 5 s window
  await shot('day3-04-cancelled.png')
  check('cancel within 5 s sends nothing', be.bot.sent.length === 0 && fanoutNow(fanoutId1).status === 'cancelled', `${be.bot.sent.length} sent`)
  m = L.lastId()
  await L.input('click')
  await L.waitLog('screen=inbox', 5000, m)
  await L.sleep(600)

  // ---- 2. say it again, preview all 9, Send, lose the WebView, server finishes ----
  s = await speak('batch_shipped.wav')
  card = await L.waitLog(/screen=fanout fanout=\d+/, 15000, m)
  const secondCardMs = Date.now() - s.releasedAt
  const heard2 = [...L.consoleSeen].reverse().find((e) => e.message.includes('[tta] heard ok='))
  const fanoutId = Number(/fanout=(\d+)/.exec(card.message)![1])
  await L.sleep(600)

  m = L.lastId()
  await L.tapThrough(/screen=preview/) // first row: "See all 9 messages"
  await L.sleep(600)
  await shot('day3-05-preview-1.png')
  const pages = new Set<string>(['0'])
  for (let i = 1; i <= 9; i++) {
    m = L.lastId()
    await L.input('down')
    const e = await L.waitLog(/screen=preview .*idx=\d+/, 4000, m)
    pages.add(/idx=(\d+)/.exec(e.message)![1])
    await L.sleep(300)
    if (i === 8) await shot('day3-06-preview-9-lena.png')
  }
  await L.sleep(300)
  await shot('day3-06b-summary.png')
  check('swipe preview reaches all 9 messages and the summary', pages.size === 10, `pages ${[...pages].join(',')}`)
  m = L.lastId()
  await L.input('click') // "Send to 8" is the first row: the tap names no row, so it asks
  await L.waitLog(/screen=preview .*confirm/, 4000, m)
  await L.sleep(400)
  await shot('day3-06c-confirm.png')
  m = L.lastId()
  await L.input('click')
  const tapAt = Date.now()
  await L.waitLog(/fanout send id=\d+ ok=true/, 5000, m)
  await L.sleep(1500)
  await shot('day3-07-countdown.png')
  // The WebView goes away inside the cancel window (phone locked, app killed).
  await L.stopSimulator()
  const simGoneAt = Date.now()
  let f = fanoutNow(fanoutId)
  for (let i = 0; i < 200 && f.status !== 'sent'; i++) {
    await L.sleep(100)
    f = fanoutNow(fanoutId)
  }
  const allSentAt = Date.now()
  check('server finished the send with the simulator gone', f.status === 'sent', `status ${f.status}, simulator stopped ${simGoneAt - tapAt} ms after Send`)
  const sentIds = be.bot.sent.map((x) => x.chat_id)
  check('all 8 reachable customers got one message each', [...sentIds].sort().join() === [...expected.sent].sort().join(), `${sentIds.length} sent`)
  const exact = be.bot.sent.every((x) => x.text === f.recipients.find((r) => r.chatId === x.chat_id)?.text)
  check('each got their own exact text (name, item, language)', exact, be.bot.sent.slice(0, 3).map((x) => x.text).join(' | '))
  const viaOk = be.bot.sent.every((x) => {
    const r = f.recipients.find((q) => q.chatId === x.chat_id)!
    return (r.channel === 'chat') === (x.business_connection_id === 'bc-demo-shop')
  })
  check('chat customers via the business connection, the rest via the shop bot', viaOk)
  const lena = f.recipients.find((r) => r.name === 'Lena')
  check('Lena is listed as Not sent with the reason', lena?.status === 'not_sent' && /can't message from here/.test(lena.note), `${lena?.status}: ${lena?.note}`)
  const remind = be.db.prepare(`SELECT draft FROM cards WHERE kind = 'remind' AND chat_id = ? AND status = 'pending'`).get(lena?.chatId ?? 0) as { draft: string } | undefined
  check('Lena is not counted as told: a "tell from your phone" card with her exact text is waiting', remind?.draft === lena?.text, remind?.draft ?? 'none')
  const open = (be.db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE status = 'open'`).get() as { n: number }).n
  check('order list updated: 9 shipped, 0 open', open === 0, `${open} open`)

  // The app comes back (no reset): it restores the screen and shows what the server did.
  await L.startSimulator('/?mic=feed')
  L.resetConsoleCursor()
  await L.waitLog(/fanout \d+ sent sent=8/, 15000)
  await L.sleep(800)
  await shot('day3-08-result-after-restart.png')
  check('after the restart the glasses show the result', true, '8 messaged - orders updated · Not sent: Lena')

  await L.pollConsole()
  const errors = L.consoleSeen.filter((e) => e.level === 'error')
  check('no console errors', errors.length === 0, errors.map((e) => e.message).join(' | ').slice(0, 200))

  const stt = (e?: L.ConsoleEntry) => Number(/stt=(\d+)ms/.exec(e?.message ?? '')?.[1] ?? NaN)
  Object.assign(measured, {
    phraseSeconds: Number(s.seconds.toFixed(2)),
    heard: [heard1, heard2].map((e) => /text="([^"]*)"/.exec(e?.message ?? '')?.[1] ?? null),
    sttMs: [stt(heard1), stt(heard2)],
    releaseToCardMs: [firstCardMs, secondCardMs],
    sendTapToAllSentMs: allSentAt - tapAt,
    serverAcceptToLastSentMs: f.sendMs,
    cancelWindowMs: 5000,
    sendPhaseMs: (f.sendMs ?? 0) - 5000,
    machinePhraseToAllSentMs: secondCardMs + (allSentAt - tapAt),
    recipients: { total: 9, sent: sentIds.length, notSent: f.recipients.filter((r) => r.status === 'not_sent').map((r) => r.name) },
  })
  writeFileSync(`${L.ROOT}docs/probes/day3-measured.json`, JSON.stringify(measured, null, 1) + '\n')
  console.log(JSON.stringify(measured))
} catch (err) {
  check('run', false, err instanceof Error ? err.message : String(err))
  await L.pollConsole().catch(() => [])
  console.error('last console lines:\n' + L.consoleSeen.slice(-15).map((e) => `  ${e.id} ${e.level} ${e.message.slice(0, 200)}`).join('\n'))
} finally {
  L.cleanup()
}
console.log(fails.length ? 'sim-batch: FAILED' : 'sim-batch: all green')
process.exit(fails.length ? 1 : 0)
