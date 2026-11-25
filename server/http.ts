import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import { PRIVACY_HTML } from './privacy.ts'
import { timingSafeEqual } from 'node:crypto'
import type { Db } from './db.ts'
import type { BotApi } from './telegram/botApi.ts'
import { FakeBotApi } from './telegram/botApi.ts'
import type { TgUpdate } from './telegram/types.ts'
import { handleUpdate, retriageOpenCards, type IngestOptions } from './ingest.ts'
import { seedStock } from './answers.ts'
import { CardService, listInbox, shopConnected } from './cards.ts'
import { listOrders, type CatalogueItem } from './orders.ts'
import { attachTracking } from './tracking.ts'
import { LANGS, setCustomerLang, type Lang } from './lang.ts'
import { FanoutService } from './fanout.ts'
import { parseUpdate, sttPrompt } from './facts.ts'
import { VoiceSessions, MAX_CHUNK_BYTES } from './voice/sessions.ts'
import type { Transcriber } from './voice/transcriber.ts'
import type {
  ActionRequest,
  CardAction,
  FanoutAction,
  FanoutActionRequest,
  InboxResponse,
  VoiceEndResponse,
  VoicePurpose,
} from '../shared/types.ts'

export interface ServerOptions {
  db: Db
  bot: BotApi
  /** Telegram's X-Telegram-Bot-Api-Secret-Token for the webhook. Required with a real bot. */
  webhookSecret?: string
  /** Key the glasses app sends as X-TTA-Key (pairing). Unset = open, for local demo only. */
  appKey?: string
  /** Origins allowed by CORS. '*' allows any (the API needs the app key then). */
  allowedOrigins: string[]
  ingest?: IngestOptions
  /** Extra routes for tests and the demo: inject updates, read what the fake bot sent. */
  devRoutes?: boolean
  log?: (line: string) => void
  /** The seller's items and the words customers use (order detection, facts, STT prompt). */
  catalogue?: CatalogueItem[]
  /** Speech-to-text. Without one, voice requests answer "not set up". */
  transcriber?: Transcriber
  /** Language passed to speech-to-text ("en", "uk", "auto"). */
  sttLanguage?: string
  /** One-to-many updates; built from db + bot when not given. */
  fanouts?: FanoutService
  cancelWindowMs?: number
  /** One-to-one actions (Send / add order with the cancel window); built from db + bot when not given. */
  cards?: CardService
}

export interface AppServer extends Server {
  fanouts: FanoutService
  cards: CardService
  voice: VoiceSessions
}

const MAX_BODY = 64 * 1024
const ACTIONS: CardAction[] = ['send', 'later', 'add_order', 'done', 'cancel', 'mark_paid']
const FANOUT_ACTIONS: FanoutAction[] = ['send', 'cancel', 'skip', 'unskip', 'later', 'remind']

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

async function readRaw(req: IncomingMessage, max: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > max) throw Object.assign(new Error('body too large'), { status: 413 })
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const raw = await readRaw(req, MAX_BODY)
  if (raw.length === 0) return {}
  try {
    return JSON.parse(raw.toString('utf8'))
  } catch {
    throw Object.assign(new Error('bad json'), { status: 400 })
  }
}

export function createAppServer(opts: ServerOptions): AppServer {
  const log = opts.log ?? (() => {})
  const catalogue = opts.catalogue ?? []
  seedStock(opts.db, catalogue)
  const answer = opts.ingest?.answer
  const onSent = answer ? () => void retriageOpenCards(opts.db, answer) : undefined
  const fanouts =
    opts.fanouts ?? new FanoutService({ db: opts.db, bot: opts.bot, catalogue, cancelWindowMs: opts.cancelWindowMs, log, onSent })
  fanouts.resume()
  const ingest: IngestOptions = { ...opts.ingest, fanouts }
  const cards = opts.cards ?? new CardService({ db: opts.db, bot: opts.bot, windowMs: opts.cancelWindowMs, log, onChanged: onSent })
  cards.resume()
  const voice = new VoiceSessions()

  /** Speech-to-text, then (for a fact) the draft update. Audio is dropped after this. */
  async function finishPhrase(heardText: string | null, pcm: Buffer | null, purpose: VoicePurpose, seconds: number): Promise<VoiceEndResponse> {
    let transcript = heardText ?? ''
    let sttMs = 0
    if (pcm) {
      if (!opts.transcriber) return { ok: false, transcript: '', message: 'Speech-to-text is not set up on the server.', seconds, sttMs }
      if (seconds < 0.3) return { ok: false, transcript: '', message: "Didn't catch that. Hold and speak.", seconds, sttMs }
      const t0 = performance.now()
      transcript = await opts.transcriber.transcribe(pcm, { language: sttLanguage(), prompt: sttPrompt(catalogue, fanouts.customers()) })
      sttMs = Math.round(performance.now() - t0)
    }
    log(`voice ${purpose}: ${seconds.toFixed(1)} s audio, stt ${sttMs} ms, heard ${transcript.length} chars`)
    if (!transcript) return { ok: false, transcript, message: "Didn't catch that. Hold and speak.", seconds, sttMs }
    if (purpose === 'reply') return { ok: true, transcript, message: `Heard: "${transcript}"`, seconds, sttMs }
    const parsed = parseUpdate(transcript, { catalogue, customers: fanouts.customers() })
    if (!parsed) {
      return { ok: false, transcript, message: `Heard "${transcript}". Not an update I know. Try "batch shipped".`, seconds, sttMs }
    }
    // An update, but who it is for could not be matched: nobody is picked (never widened to everyone).
    if ('refuse' in parsed) return { ok: false, transcript, message: parsed.refuse, seconds, sttMs }
    const fanout = fanouts.create(parsed.fact)
    return { ok: true, transcript, message: fanout.headline, fanout, seconds, sttMs }
  }

  /** The shop bot answers the seller (tracking summary). A failure is logged, never retried. */
  async function botReply(reply?: { chatId: number; text: string }): Promise<void> {
    if (!reply) return
    try {
      await opts.bot.sendMessage({ chat_id: reply.chatId, text: reply.text })
    } catch (err) {
      log(`bot reply failed: ${err instanceof Error ? err.message.slice(0, 80) : 'error'}`)
    }
  }

  /** The seller's setting from the phone page, else the server's, else auto-detect. */
  function sttLanguage(): string {
    const row = opts.db.prepare(`SELECT value FROM settings WHERE key = 'stt_language'`).get() as { value: string } | undefined
    return row?.value ?? opts.sttLanguage ?? 'auto'
  }

  function cors(req: IncomingMessage, res: ServerResponse): void {
    const origin = req.headers.origin
    if (opts.allowedOrigins.includes('*')) res.setHeader('Access-Control-Allow-Origin', '*')
    else if (origin && opts.allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-TTA-Key')
    res.setHeader('Access-Control-Max-Age', '86400')
  }

  function send(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(body))
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = url.pathname
    cors(req, res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    if (path === '/api/health' && req.method === 'GET') return send(res, 200, { ok: true })
    if (path === '/privacy' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600' })
      res.end(PRIVACY_HTML)
      return
    }

    // Telegram webhook: authenticated by the secret token Telegram echoes back.
    if (path === '/telegram/webhook' && req.method === 'POST') {
      if (opts.webhookSecret) {
        const got = req.headers['x-telegram-bot-api-secret-token']
        if (typeof got !== 'string' || !safeEqual(got, opts.webhookSecret)) return send(res, 401, { ok: false })
      }
      const update = (await readJson(req)) as TgUpdate
      const r = handleUpdate(opts.db, update, ingest)
      log(`update ${update.update_id ?? '?'} -> ${r.kind}`)
      await botReply(r.reply)
      return send(res, 200, { ok: true })
    }

    if (opts.devRoutes) {
      if (path === '/dev/update' && req.method === 'POST') {
        const update = (await readJson(req)) as TgUpdate
        const r = handleUpdate(opts.db, update, ingest)
        await botReply(r.reply)
        return send(res, 200, r)
      }
      if (path === '/dev/sent' && req.method === 'GET') {
        return send(res, 200, { sent: opts.bot instanceof FakeBotApi ? opts.bot.sent : [] })
      }
      // The simulator has no microphone: a test feeder finds the open session here and
      // posts the PCM chunks to the same /api/voice route the glasses app uses.
      if (path === '/dev/voice/latest' && req.method === 'GET') return send(res, 200, { sessionId: voice.latest() ?? null })
      if (path === '/dev/fact' && req.method === 'POST') {
        const body = (await readJson(req)) as { text?: string }
        if (typeof body.text !== 'string') return send(res, 400, { ok: false })
        return send(res, 200, await finishPhrase(body.text.slice(0, 500), null, 'fact', 0))
      }
    }

    if (path.startsWith('/api/')) {
      if (opts.appKey) {
        const got = req.headers['x-tta-key']
        if (typeof got !== 'string' || !safeEqual(got, opts.appKey)) return send(res, 401, { ok: false, message: 'Not paired' })
      }
      if (path === '/api/inbox' && req.method === 'GET') {
        const body: InboxResponse = { shopConnected: shopConnected(opts.db), cards: listInbox(opts.db), fanouts: fanouts.listOpen() }
        return send(res, 200, body)
      }
      if (path === '/api/voice' && req.method === 'POST') {
        const body = (await readJson(req)) as { clientId?: unknown; purpose?: unknown; cardId?: unknown }
        const purpose: VoicePurpose = body.purpose === 'reply' ? 'reply' : 'fact'
        if (typeof body.clientId !== 'string' || !body.clientId) return send(res, 400, { ok: false, message: 'bad clientId' })
        const cardId = typeof body.cardId === 'number' ? body.cardId : undefined
        return send(res, 200, { ok: true, sessionId: voice.start(body.clientId.slice(0, 80), purpose, cardId) })
      }
      const vm = /^\/api\/voice\/([A-Za-z0-9_-]{6,40})\/(pcm|end)$/.exec(path)
      if (vm && req.method === 'POST') {
        if (vm[2] === 'pcm') {
          const pcm = await readRaw(req, MAX_CHUNK_BYTES)
          const r = voice.push(vm[1], Number(url.searchParams.get('seq') ?? -1), pcm)
          return send(res, r.ok ? 200 : 409, r)
        }
        const v = voice.end(vm[1])
        if (!v) return send(res, 404, { ok: false, message: 'No such recording' })
        return send(res, 200, await finishPhrase(null, v.pcm, v.purpose, v.seconds))
      }
      const fm = /^\/api\/fanouts\/(\d+)(\/action)?$/.exec(path)
      if (fm && !fm[2] && req.method === 'GET') {
        const f = fanouts.get(Number(fm[1]))
        return f ? send(res, 200, f) : send(res, 404, { ok: false })
      }
      if (fm && fm[2] && req.method === 'POST') {
        const body = (await readJson(req)) as Partial<FanoutActionRequest>
        if (!body.action || !FANOUT_ACTIONS.includes(body.action) || typeof body.clientActionId !== 'string' || !body.clientActionId) {
          return send(res, 400, { ok: false, message: 'bad action' })
        }
        if (body.chatId !== undefined && typeof body.chatId !== 'number') return send(res, 400, { ok: false, message: 'bad chatId' })
        const shown = Array.isArray(body.shown)
          ? body.shown.filter((x) => x && typeof x.chatId === 'number' && typeof x.text === 'string').slice(0, 500)
          : undefined
        const r = await fanouts.act(Number(fm[1]), { action: body.action, clientActionId: body.clientActionId.slice(0, 80), chatId: body.chatId, shown })
        log(`fanout ${fm[1]} ${body.action} -> ${r.ok ? 'ok' : 'fail'}`)
        return send(res, 200, r)
      }
      if (path === '/api/orders' && req.method === 'GET') return send(res, 200, listOrders(opts.db))
      if (path === '/api/settings' && req.method === 'GET') return send(res, 200, { sttLanguage: sttLanguage() })
      if (path === '/api/settings' && req.method === 'POST') {
        const body = (await readJson(req)) as { sttLanguage?: unknown }
        if (typeof body.sttLanguage !== 'string' || !['auto', ...LANGS].includes(body.sttLanguage)) return send(res, 400, { ok: false, message: 'sttLanguage: auto, en, uk or ru' })
        opts.db.prepare(`INSERT INTO settings (key, value) VALUES ('stt_language', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(body.sttLanguage)
        return send(res, 200, { ok: true, sttLanguage: body.sttLanguage })
      }
      // The customer's language set by hand (null = from their messages again).
      const lm = /^\/api\/customers\/(-?\d+)\/lang$/.exec(path)
      if (lm && req.method === 'POST') {
        const body = (await readJson(req)) as { lang?: unknown }
        if (body.lang !== null && !LANGS.includes(body.lang as Lang)) return send(res, 400, { ok: false, message: 'lang: en, uk, ru or null' })
        setCustomerLang(opts.db, Number(lm[1]), (body.lang as Lang | null) ?? null)
        return send(res, 200, { ok: true })
      }
      // The phone page: paste the courier's list of tracking numbers, one "name number" per line.
      if (path === '/api/tracking' && req.method === 'POST') {
        const body = (await readJson(req)) as { text?: unknown }
        if (typeof body.text !== 'string' || body.text.length > 20000) return send(res, 400, { ok: false, message: 'bad text' })
        const r = attachTracking(opts.db, body.text, fanouts)
        log(`tracking: ${r.lines.filter((l) => l.status === 'set').length} of ${r.lines.length} set`)
        return send(res, 200, { ok: true, ...r })
      }
      const cm = /^\/api\/cards\/(\d+)$/.exec(path)
      if (cm && req.method === 'GET') {
        const c = cards.get(Number(cm[1]))
        return c ? send(res, 200, c) : send(res, 404, { ok: false })
      }
      const m = /^\/api\/cards\/(\d+)\/action$/.exec(path)
      if (m && req.method === 'POST') {
        const body = (await readJson(req)) as Partial<ActionRequest>
        if (!body.action || !ACTIONS.includes(body.action) || typeof body.clientActionId !== 'string' || !body.clientActionId) {
          return send(res, 400, { ok: false, message: 'bad action' })
        }
        for (const f of [body.text, body.shown]) {
          if (f !== undefined && (typeof f !== 'string' || f.length > 4096)) return send(res, 400, { ok: false, message: 'bad text' })
        }
        const r = await cards.act(Number(m[1]), {
          action: body.action,
          clientActionId: body.clientActionId.slice(0, 80),
          text: body.text,
          shown: body.shown,
          paid: body.paid === true,
        })
        log(`card ${m[1]} ${body.action} -> ${r.ok ? 'ok' : 'fail'}`)
        return send(res, 200, r)
      }
    }

    send(res, 404, { ok: false })
  }

  const server = createServer((req, res) => {
    route(req, res).catch((err: unknown) => {
      const status = (err as { status?: number }).status ?? 500
      log(`error ${status}: ${err instanceof Error ? err.message : 'unknown'}`)
      if (!res.headersSent) send(res, status, { ok: false })
      else res.end()
    })
  }) as AppServer
  server.fanouts = fanouts
  server.cards = cards
  server.voice = voice
  server.on('close', () => {
    fanouts.stop()
    cards.stop()
  })
  return server
}
