import { existsSync } from 'node:fs'
import { openDb } from './db.ts'
import { checkPublicUrl } from './config.ts'
import { createAppServer } from './http.ts'
import { FakeBotApi, HttpBotApi, type BotApi } from './telegram/botApi.ts'
import { loadCatalogue, makeOrderDetector } from './orders.ts'
import { loadShop, makeAnswerer } from './answers.ts'
import { WhisperCppTranscriber, type Transcriber } from './voice/transcriber.ts'

// Configuration comes only from the environment. Nothing here is ever printed.
const env = process.env
const port = Number(env.PORT ?? 8787)
const host = env.HOST ?? '127.0.0.1'
const token = env.TELEGRAM_BOT_TOKEN ?? ''
const fake = token === ''

if (!fake && !env.WEBHOOK_SECRET) {
  console.error('WEBHOOK_SECRET is required when TELEGRAM_BOT_TOKEN is set.')
  process.exit(2)
}
const publicUrlProblem = checkPublicUrl(env.PUBLIC_URL, !fake)
if (publicUrlProblem) {
  console.error(publicUrlProblem)
  process.exit(2)
}
if (!fake && !env.APP_KEY) {
  console.error('APP_KEY (pairing key for the glasses app) is required when TELEGRAM_BOT_TOKEN is set.')
  process.exit(2)
}

const bot: BotApi = fake ? new FakeBotApi() : new HttpBotApi(token)
// The seller's own product list with the words customers use for each item.
const cataloguePath = env.CATALOGUE_PATH ?? (fake ? 'fixtures/catalogue.demo.json' : 'data/catalogue.json')
const catalogue = existsSync(cataloguePath) ? loadCatalogue(cataloguePath) : []
if (!catalogue.length) console.warn(`[server] no catalogue at ${cataloguePath}: order detection is off`)
// Her shipping list. Questions it does not cover become cards she answers herself.
const shopPath = env.SHOP_PATH ?? (fake ? 'fixtures/shop.demo.json' : 'data/shop.json')
const shop = existsSync(shopPath) ? loadShop(shopPath, catalogue) : { catalogue, shipping: [], noShipping: [] }
// Speech-to-text: whisper.cpp on this machine (see README "Voice"). Audio never leaves it.
const whisperBin = env.WHISPER_CLI ?? 'vendor/whisper/bin/whisper-cli'
const whisperModel = env.WHISPER_MODEL ?? 'vendor/whisper/models/ggml-small-q5_1.bin'
let transcriber: Transcriber | undefined
if (existsSync(whisperBin) && existsSync(whisperModel)) {
  transcriber = new WhisperCppTranscriber({ bin: whisperBin, model: whisperModel, threads: Number(env.WHISPER_THREADS ?? 4) })
} else console.warn('[server] whisper.cpp not found: voice is off (see README "Voice")')
const db = openDb(env.DB_PATH ?? (fake ? ':memory:' : 'data/tell-them-all.sqlite'))

const server = createAppServer({
  db,
  bot,
  webhookSecret: env.WEBHOOK_SECRET,
  appKey: env.APP_KEY,
  allowedOrigins: (env.ALLOWED_ORIGINS ?? 'http://127.0.0.1:5173,http://localhost:5173').split(',').map((s) => s.trim()),
  ingest: { detectOrder: makeOrderDetector(catalogue), botUsername: env.BOT_USERNAME ?? 'your_shop_bot', answer: makeAnswerer(shop), catalogue },
  devRoutes: fake,
  catalogue,
  transcriber,
  // auto = whisper detects the language of each phrase; the seller can fix it on the phone page.
  sttLanguage: env.STT_LANGUAGE ?? 'auto',
  log: (line) => console.log(`[server] ${line}`),
})

server.listen(port, host, () => {
  console.log(`[server] listening on http://${host}:${port} (${fake ? 'fake Telegram, dev routes on' : `real Telegram, public origin ${env.PUBLIC_URL}`})`)
})
