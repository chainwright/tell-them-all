import { openDb } from './db.ts'
import { createAppServer } from './http.ts'
import { FakeBotApi, HttpBotApi, type BotApi } from './telegram/botApi.ts'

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
if (!fake && !env.APP_KEY) {
  console.error('APP_KEY (pairing key for the glasses app) is required when TELEGRAM_BOT_TOKEN is set.')
  process.exit(2)
}

const bot: BotApi = fake ? new FakeBotApi() : new HttpBotApi(token)
const db = openDb(env.DB_PATH ?? (fake ? ':memory:' : 'data/tell-them-all.sqlite'))

const server = createAppServer({
  db,
  bot,
  webhookSecret: env.WEBHOOK_SECRET,
  appKey: env.APP_KEY,
  allowedOrigins: (env.ALLOWED_ORIGINS ?? 'http://127.0.0.1:5173,http://localhost:5173').split(',').map((s) => s.trim()),
  ingest: { botUsername: env.BOT_USERNAME ?? 'your_shop_bot' },
  devRoutes: fake,
  log: (line) => console.log(`[server] ${line}`),
})

server.listen(port, host, () => {
  console.log(`[server] listening on http://${host}:${port} (${fake ? 'fake Telegram, dev routes on' : 'real Telegram'})`)
})
