import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import type { Db } from './db.ts'
import type { BotApi } from './telegram/botApi.ts'
import { FakeBotApi } from './telegram/botApi.ts'
import type { TgUpdate } from './telegram/types.ts'
import { handleUpdate, type IngestOptions } from './ingest.ts'
import { actOnCard, listInbox, shopConnected } from './cards.ts'
import type { ActionRequest, CardAction, InboxResponse } from '../shared/types.ts'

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
}

const MAX_BODY = 64 * 1024
const ACTIONS: CardAction[] = ['send', 'later', 'add_order']

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 })
    chunks.push(chunk as Buffer)
  }
  if (size === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw Object.assign(new Error('bad json'), { status: 400 })
  }
}

export function createAppServer(opts: ServerOptions): Server {
  const log = opts.log ?? (() => {})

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

    // Telegram webhook: authenticated by the secret token Telegram echoes back.
    if (path === '/telegram/webhook' && req.method === 'POST') {
      if (opts.webhookSecret) {
        const got = req.headers['x-telegram-bot-api-secret-token']
        if (typeof got !== 'string' || !safeEqual(got, opts.webhookSecret)) return send(res, 401, { ok: false })
      }
      const update = (await readJson(req)) as TgUpdate
      const r = handleUpdate(opts.db, update, opts.ingest)
      log(`update ${update.update_id ?? '?'} -> ${r.kind}`)
      return send(res, 200, { ok: true })
    }

    if (opts.devRoutes) {
      if (path === '/dev/update' && req.method === 'POST') {
        const update = (await readJson(req)) as TgUpdate
        return send(res, 200, handleUpdate(opts.db, update, opts.ingest))
      }
      if (path === '/dev/sent' && req.method === 'GET') {
        return send(res, 200, { sent: opts.bot instanceof FakeBotApi ? opts.bot.sent : [] })
      }
      if (path === '/dev/orders' && req.method === 'GET') {
        return send(res, 200, { orders: opts.db.prepare(`SELECT * FROM orders ORDER BY id`).all() })
      }
    }

    if (path.startsWith('/api/')) {
      if (opts.appKey) {
        const got = req.headers['x-tta-key']
        if (typeof got !== 'string' || !safeEqual(got, opts.appKey)) return send(res, 401, { ok: false, message: 'Not paired' })
      }
      if (path === '/api/inbox' && req.method === 'GET') {
        const body: InboxResponse = { shopConnected: shopConnected(opts.db), cards: listInbox(opts.db) }
        return send(res, 200, body)
      }
      const m = /^\/api\/cards\/(\d+)\/action$/.exec(path)
      if (m && req.method === 'POST') {
        const body = (await readJson(req)) as Partial<ActionRequest>
        if (!body.action || !ACTIONS.includes(body.action) || typeof body.clientActionId !== 'string' || !body.clientActionId) {
          return send(res, 400, { ok: false, message: 'bad action' })
        }
        if (body.text !== undefined && (typeof body.text !== 'string' || body.text.length > 4096)) {
          return send(res, 400, { ok: false, message: 'bad text' })
        }
        const r = await actOnCard(opts.db, opts.bot, Number(m[1]), {
          action: body.action,
          clientActionId: body.clientActionId.slice(0, 80),
          text: body.text,
        })
        log(`card ${m[1]} ${body.action} -> ${r.ok ? 'ok' : 'fail'}`)
        return send(res, 200, r)
      }
    }

    send(res, 404, { ok: false })
  }

  return createServer((req, res) => {
    route(req, res).catch((err: unknown) => {
      const status = (err as { status?: number }).status ?? 500
      log(`error ${status}: ${err instanceof Error ? err.message : 'unknown'}`)
      if (!res.headersSent) send(res, status, { ok: false })
      else res.end()
    })
  })
}
