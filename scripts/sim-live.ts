// The real glasses app in the Even Hub simulator, talking to a LIVE server (real Telegram).
//
//   TTA_KEY=<pairing key> npm run sim-live
//
// TTA_SERVER defaults to backendOrigin in tta.config.json. A relay on 127.0.0.1:8788 forwards
// every app call to that server and adds the pairing key, which on a phone the seller types into
// the phone page once (the simulator has no phone page to type into). The key is read from the
// environment only; it is never printed or written to disk.
//
// The simulator has no microphone, so the relay also has local control routes (127.0.0.1 only):
//   curl -X POST 127.0.0.1:8788/ctl/input -d '{"action":"click"}'      up | down | click | double_click | long_press | long_press_release
//   curl -X POST 127.0.0.1:8788/ctl/say -d '{"wav":"fixtures/voice/batch_shipped.wav"}'
//        feeds a 16 kHz mono WAV as the G2 microphone, into the voice session the app just opened
//        (tap "Say an update to everyone" first; tap again after /ctl/say returns)
//   curl '127.0.0.1:8788/ctl/shot?out=docs/probes/live-01.png'          saves the glasses display
//   curl 127.0.0.1:8788/ctl/log                                         last app log lines
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as L from './simlib.ts'
import { loadOrigins } from '../shared/origin.ts'
import { chunkPcm, wavToPcm } from '../server/voice/transcriber.ts'

const RELAY_PORT = 8788
const server = (process.env.TTA_SERVER ?? loadOrigins(join(L.ROOT, 'tta.config.json')).backendOrigin).replace(/\/$/, '')
const key = process.env.TTA_KEY ?? ''
if (!key) {
  console.error('TTA_KEY (the server\'s APP_KEY) is required.')
  process.exit(2)
}

let voiceSession: string | null = null
const calls: string[] = []

async function readBody(req: import('node:http').IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  return Buffer.concat(chunks)
}

async function feedWav(path: string): Promise<string> {
  if (!voiceSession) throw new Error('no voice session open: tap "Say an update to everyone" (or Answer by voice) first')
  const chunks = chunkPcm(wavToPcm(readFileSync(join(L.ROOT, path))))
  for (let i = 0; i < chunks.length; i++) {
    const r = await fetch(`${server}/api/voice/${voiceSession}/pcm?seq=${i}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-TTA-Key': key },
      body: new Uint8Array(chunks[i]),
    })
    if (!r.ok) throw new Error(`pcm chunk ${i} -> ${r.status}`)
    await L.sleep(100)
  }
  return `${chunks.length} chunks into ${voiceSession}`
}

const relay = createServer(async (req, res) => {
  const url = req.url ?? '/'
  const body = await readBody(req)
  try {
    if (url.startsWith('/ctl/')) {
      const reply = (status: number, data: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(data))
      }
      const args = body.length ? (JSON.parse(body.toString()) as Record<string, string>) : {}
      if (url === '/ctl/input') {
        await L.input(args.action as Parameters<typeof L.input>[0])
        return reply(200, { ok: true })
      }
      if (url === '/ctl/say') return reply(200, { ok: true, detail: await feedWav(args.wav) })
      if (url.startsWith('/ctl/shot')) {
        const out = new URL(url, 'http://x').searchParams.get('out') ?? 'docs/probes/tmp/live.png'
        return reply(200, { ok: true, saved: L.savePng(await L.screenshot(), out) })
      }
      if (url === '/ctl/log') {
        await L.pollConsole()
        return reply(200, { app: L.consoleSeen.slice(-15).map((e) => e.message), relay: calls.slice(-15) })
      }
      return reply(404, { ok: false })
    }
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string' && !['host', 'connection', 'content-length'].includes(k)) headers[k] = v
    if (req.method !== 'OPTIONS') headers['x-tta-key'] = key
    const r = await fetch(server + url, { method: req.method, headers, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : new Uint8Array(body) })
    const out = Buffer.from(await r.arrayBuffer())
    if (req.method === 'POST' && url === '/api/voice' && r.ok) voiceSession = (JSON.parse(out.toString()) as { sessionId?: string }).sessionId ?? null
    calls.push(`${req.method} ${url.replace(/\?.*/, '')} -> ${r.status}`)
    const resHeaders: Record<string, string> = {}
    r.headers.forEach((v, k) => {
      if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(k)) resHeaders[k] = v
    })
    res.writeHead(r.status, resHeaders)
    res.end(out)
  } catch (e) {
    res.writeHead(502, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: false, message: (e as Error).message }))
  }
})

await new Promise<void>((ok) => relay.listen(RELAY_PORT, '127.0.0.1', () => ok()))
process.env.VITE_API_BASE = `http://127.0.0.1:${RELAY_PORT}`
await L.startVite()
await L.startSimulator('/?reset=1&mic=feed')
await L.waitLog('[tta] ready', 20000)
console.log(`[sim-live] simulator -> relay 127.0.0.1:${RELAY_PORT} -> ${server}. Ctrl+C to stop.`)
setInterval(() => void L.pollConsole().catch(() => {}), 1000)
