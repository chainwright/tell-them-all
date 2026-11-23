// `npm run demo`: everything local, no Telegram credentials needed.
// Starts the server with the fake Bot API and the fixture chats, the glasses app, and the simulator.
// Use the simulator buttons (Click / Double Click / Long Press). Messages the fake bot "sends" are printed here.
// Voice: with whisper.cpp built (README "Voice") and a microphone, hold on the list and speak.
// Without a microphone: `curl -X POST localhost:8787/dev/fact -d '{"text":"batch shipped"}'` makes the same card.
import { existsSync } from 'node:fs'
import * as L from './simlib.ts'
import { loadCatalogue, makeOrderDetector } from '../server/orders.ts'
import { WhisperCppTranscriber } from '../server/voice/transcriber.ts'

const fixtures = process.argv.slice(2).length ? process.argv.slice(2) : ['fixtures/day1_echo.json', 'fixtures/day3_batch.json']
const catalogue = loadCatalogue(`${L.ROOT}fixtures/catalogue.demo.json`)
const bin = process.env.WHISPER_CLI ?? `${L.ROOT}vendor/whisper/bin/whisper-cli`
const model = process.env.WHISPER_MODEL ?? `${L.ROOT}vendor/whisper/models/ggml-small-q5_1.bin`
const transcriber = existsSync(bin) && existsSync(model) ? new WhisperCppTranscriber({ bin, model }) : undefined
const be = await L.startBackend(fixtures, { detectOrder: makeOrderDetector(catalogue), botUsername: 'demo_shop_bot' }, { catalogue, transcriber })
await L.startVite()
await L.startSimulator('/?reset=1')
console.log(`Demo running. Server ${be.base} (fake Telegram), app http://127.0.0.1:${L.VITE_PORT}, voice ${transcriber ? 'whisper.cpp' : 'off'}`)
console.log('In the simulator: Click opens a chat, Click on "Send to …" sends, Double Click goes back, Long Press on the list = say an update. Ctrl+C to stop.')
let seen = 0
setInterval(() => {
  for (; seen < be.bot.sent.length; seen++) {
    const m = be.bot.sent[seen]
    console.log(`[fake telegram] -> chat ${m.chat_id}${m.business_connection_id ? ' (business chat)' : ' (shop bot)'}: ${m.text}`)
  }
}, 500)
