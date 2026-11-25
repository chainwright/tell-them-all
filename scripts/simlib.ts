// Shared harness for sim-check, probes and demo: boots the server (fake Telegram),
// the Vite dev server and the Even Hub simulator, and talks to the simulator's
// automation port. Only local processes; nothing leaves the machine.
import { spawn, type ChildProcess } from 'node:child_process'
import { inflateSync } from 'node:zlib'
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { openDb, type Db } from '../server/db.ts'
import { createAppServer } from '../server/http.ts'
import { FakeBotApi } from '../server/telegram/botApi.ts'
import { handleUpdate, type IngestOptions } from '../server/ingest.ts'
import { loadFixture, loadFixtureOrders, seedOrders } from '../server/fixtures.ts'
import { chunkPcm, wavToPcm } from '../server/voice/transcriber.ts'
import type { AppServer, ServerOptions } from '../server/http.ts'

export const ROOT = new URL('..', import.meta.url).pathname
export const SIM_PORT = Number(process.env.SIM_PORT ?? 9898)
export const VITE_PORT = 5173
export const API_PORT = 8787
const SIM = `http://127.0.0.1:${SIM_PORT}`

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const children: ChildProcess[] = []
/** Simulator stdout/stderr, for debugging. */
export const simOut: string[] = []
let httpServer: AppServer | undefined

export function cleanup(): void {
  for (const c of children) if (!c.killed) c.kill('SIGTERM')
  httpServer?.close()
}
process.on('exit', cleanup)
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    cleanup()
    process.exit(130)
  })
}

export interface Backend {
  db: Db
  bot: FakeBotApi
  base: string
  server: AppServer
}

export type BackendExtras = Pick<ServerOptions, 'catalogue' | 'transcriber' | 'sttLanguage' | 'cancelWindowMs' | 'log'>

export async function startBackend(fixtures: string[], ingest: IngestOptions = {}, extras: BackendExtras = {}): Promise<Backend> {
  const db = openDb(':memory:')
  const bot = new FakeBotApi()
  // Orders already on the list come first, so the week's "paid" messages don't make new cards.
  for (const f of fixtures) seedOrders(db, loadFixtureOrders(join(ROOT, f)))
  for (const f of fixtures) for (const u of loadFixture(join(ROOT, f))) handleUpdate(db, u, ingest)
  return startBackendWith(db, bot, ingest, extras)
}

/** Serves an already built shop (see server/dayfixture.ts). */
export async function startBackendWith(db: Db, bot: FakeBotApi, ingest: IngestOptions = {}, extras: BackendExtras = {}): Promise<Backend> {
  httpServer = createAppServer({
    db,
    bot,
    allowedOrigins: [`http://127.0.0.1:${VITE_PORT}`, `http://localhost:${VITE_PORT}`],
    ingest,
    devRoutes: true,
    ...extras,
  })
  await new Promise<void>((r, j) => {
    httpServer!.once('error', j)
    httpServer!.listen(API_PORT, '127.0.0.1', () => r())
  })
  return { db, bot, server: httpServer, base: `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}` }
}

async function waitHttp(url: string, timeoutMs: number): Promise<void> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    try {
      const r = await fetch(url)
      if (r.ok) return
    } catch {
      /* not up yet */
    }
    await sleep(200)
  }
  throw new Error(`timeout waiting for ${url}`)
}

/** 25 Nov 2026: a local sim run found a live sim-live already on these ports and its taps sent a real Telegram
 *  message. A port in use is never "ours": refuse to start instead of driving whatever answers there. */
export async function assertPortFree(port: number, what: string): Promise<void> {
  const { createServer: probe } = await import('node:net')
  await new Promise<void>((resolve, reject) => {
    const srv = probe()
    srv.once('error', () => reject(new Error(`port ${port} (${what}) is already in use: another simulator or sim-live is running. Stop it first; nothing was started.`)))
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve()))
  })
}

export async function startVite(): Promise<void> {
  await assertPortFree(VITE_PORT, 'vite')
  const p = spawn(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), '--config', join(ROOT, 'app/vite.config.ts')], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(p)
  await waitHttp(`http://127.0.0.1:${VITE_PORT}/`, 20000)
}

export async function startSimulator(path = '/'): Promise<void> {
  await assertPortFree(SIM_PORT, 'simulator automation')
  // Run the platform binary directly (the npm wrapper would leave it orphaned on kill).
  const ext = process.platform === 'win32' ? '.exe' : ''
  const bin = join(ROOT, `node_modules/@evenrealities/sim-${process.platform}-${process.arch}/bin/evenhub-simulator${ext}`)
  const p = spawn(bin, [`http://127.0.0.1:${VITE_PORT}${path}`, '--automation-port', String(SIM_PORT), '--no-glow'], {
    cwd: join(ROOT, 'docs/probes'),
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, RUST_LOG: process.env.RUST_LOG ?? 'info' },
  })
  children.push(p)
  p.stdout?.on('data', (d: Buffer) => simOut.push(d.toString()))
  p.stderr?.on('data', (d: Buffer) => simOut.push(d.toString()))
  await waitHttp(`${SIM}/api/ping`, 20000)
}

export async function stopSimulator(): Promise<void> {
  const sim = children.filter((c) => c.spawnargs.some((a) => a.includes('evenhub-simulator')) && !c.killed)
  for (const c of sim) c.kill('SIGTERM')
  await sleep(800)
}

export interface ConsoleEntry {
  id: number
  message: string
  level?: string
  [k: string]: unknown
}

let sinceId = 0
export const consoleSeen: ConsoleEntry[] = []

export async function pollConsole(): Promise<ConsoleEntry[]> {
  const r = await fetch(`${SIM}/api/console?since_id=${sinceId}`)
  const data = (await r.json()) as { entries: ConsoleEntry[] }
  const fresh = data.entries.filter((e) => e.id > sinceId)
  for (const e of fresh) sinceId = Math.max(sinceId, e.id)
  consoleSeen.push(...fresh)
  return fresh
}

export function resetConsoleCursor(): void {
  sinceId = 0
  consoleSeen.length = 0
}

/** Waits until a console line contains `marker` (seen after `afterId`). */
export async function waitLog(marker: string | RegExp, timeoutMs = 10000, afterId = 0): Promise<ConsoleEntry> {
  const end = Date.now() + timeoutMs
  const hit = (e: ConsoleEntry) => e.id > afterId && (typeof marker === 'string' ? e.message.includes(marker) : marker.test(e.message))
  for (;;) {
    await pollConsole()
    const found = consoleSeen.find(hit)
    if (found) return found
    if (Date.now() > end) throw new Error(`timeout waiting for log ${String(marker)}`)
    await sleep(150)
  }
}

export function lastId(): number {
  return consoleSeen.reduce((m, e) => Math.max(m, e.id), 0)
}

export function consoleErrors(): ConsoleEntry[] {
  return consoleSeen.filter((e) => /error|exception|rejection/i.test(String(e.level ?? e.kind ?? e.type ?? '')))
}

export async function input(action: 'up' | 'down' | 'click' | 'double_click' | 'long_press' | 'long_press_release' | 'context_menu'): Promise<void> {
  const r = await fetch(`${SIM}/api/input`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action }),
  })
  if (!r.ok) throw new Error(`input ${action} -> ${r.status} ${await r.text()}`)
}

export interface Png {
  width: number
  height: number
  rgba: Uint8Array
  bytes: Buffer
}

export async function screenshot(): Promise<Png> {
  const r = await fetch(`${SIM}/api/screenshot/glasses`)
  if (!r.ok) throw new Error(`screenshot -> ${r.status}`)
  const bytes = Buffer.from(await r.arrayBuffer())
  return { ...decodePng(bytes), bytes }
}

export function savePng(png: Png, relPath: string): string {
  const out = join(ROOT, relPath)
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, png.bytes)
  return relPath
}

export function litPixels(png: Png, region?: { x: number; y: number; w: number; h: number }): number {
  const { x = 0, y = 0, w = png.width, h = png.height } = region ?? {}
  let n = 0
  for (let j = y; j < Math.min(png.height, y + h); j++) {
    for (let i = x; i < Math.min(png.width, x + w); i++) if (png.rgba[(j * png.width + i) * 4 + 3] > 0) n++
  }
  return n
}

/** Distinct alpha values (brightness levels) in a region. */
export function alphaLevels(png: Png, region: { x: number; y: number; w: number; h: number }): Map<number, number> {
  const m = new Map<number, number>()
  for (let j = region.y; j < Math.min(png.height, region.y + region.h); j++) {
    for (let i = region.x; i < Math.min(png.width, region.x + region.w); i++) {
      const a = png.rgba[(j * png.width + i) * 4 + 3]
      if (a > 0) m.set(a, (m.get(a) ?? 0) + 1)
    }
  }
  return m
}

/** Minimal PNG decoder: 8-bit RGBA or RGB, non-interlaced (what the simulator returns). */
export function decodePng(buf: Buffer): { width: number; height: number; rgba: Uint8Array } {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG')
  let pos = 8
  let width = 0
  let height = 0
  let colorType = 0
  const idat: Buffer[] = []
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('ascii', pos + 4, pos + 8)
    const data = buf.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      if (data[8] !== 8 || data[12] !== 0) throw new Error('unsupported PNG (bit depth / interlace)')
      colorType = data[9]
    } else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    pos += 12 + len
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0
  if (!bpp) throw new Error(`unsupported PNG color type ${colorType}`)
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * bpp
  const px = new Uint8Array(height * stride)
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]
    const src = y * (stride + 1) + 1
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0
      const b = y > 0 ? px[(y - 1) * stride + x] : 0
      const c = x >= bpp && y > 0 ? px[(y - 1) * stride + x - bpp] : 0
      let v = raw[src + x]
      if (f === 1) v += a
      else if (f === 2) v += b
      else if (f === 3) v += (a + b) >> 1
      else if (f === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      px[y * stride + x] = v & 255
    }
  }
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    if (bpp === 4) rgba.set(px.subarray(i * 4, i * 4 + 4), i * 4)
    else if (bpp === 3) rgba.set([px[i * 3], px[i * 3 + 1], px[i * 3 + 2], 255], i * 4)
    else if (bpp === 2) rgba.set([px[i * 2], px[i * 2], px[i * 2], px[i * 2 + 1]], i * 4)
    else rgba.set([px[i], px[i], px[i], 255], i * 4)
  }
  return { width, height, rgba }
}

/**
 * Plays the glasses' microphone (the simulator on this Mac has none): hold, real-time 100 ms
 * PCM chunks of a WAV into the session the app opened, release. Same route the app uses.
 */
export async function speak(base: string, wavPath: string): Promise<{ releasedAt: number; seconds: number }> {
  let m = lastId()
  await input('long_press')
  await waitLog('mic on', 5000, m)
  let sessionId: string | null = null
  for (let i = 0; i < 40 && !sessionId; i++) {
    sessionId = ((await (await fetch(`${base}/dev/voice/latest`)).json()) as { sessionId: string | null }).sessionId
    if (!sessionId) await sleep(50)
  }
  if (!sessionId) throw new Error('no voice session opened by the app')
  const pcm = wavToPcm(readFileSync(wavPath))
  const chunks = chunkPcm(pcm)
  for (let i = 0; i < chunks.length; i++) {
    const r = await fetch(`${base}/api/voice/${sessionId}/pcm?seq=${i}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(chunks[i]),
    })
    if (!r.ok) throw new Error(`pcm chunk ${i} -> ${r.status}`)
    await sleep(100)
  }
  m = lastId()
  await input('long_press_release')
  const releasedAt = Date.now()
  await waitLog('mic off', 3000, m)
  return { releasedAt, seconds: pcm.length / 32000 }
}

/** The last screen line the app logged. */
export function lastScreen(): string {
  return [...consoleSeen].reverse().find((e) => e.message.includes('[tta] screen='))?.message ?? ''
}

/** A long card is split into pages: tap through to the last one, where the actions are. Returns the taps used. */
export async function toLastPage(tap: () => Promise<void> = () => input('click')): Promise<number> {
  let taps = 0
  for (let i = 0; i < 6; i++) {
    await pollConsole()
    const p = /pages=(\d+)\/(\d+)/.exec(lastScreen())
    if (!p || p[1] === p[2]) return taps
    const m = lastId()
    await tap()
    taps++
    await waitLog('[tta] screen=', 4000, m)
    await sleep(300)
  }
  return taps
}

/**
 * Taps row `index` of the list on screen (0 = the first row). The firmware moves the highlight
 * on `down` without telling the app; the tap then names its row. Row 0 is never Send: where a
 * row sends, the first row is "Later", so Send is `pickRow(1)`: one swipe down, one tap.
 */
export async function pickRow(index: number, step: (a: 'down' | 'click') => Promise<void> = input): Promise<void> {
  for (let i = 0; i < index; i++) {
    await step('down')
    await sleep(300)
  }
  await step('click')
}

/**
 * Taps on the current screen until `until` shows up in the app log: through the pages of a long
 * card (tap = next page). Returns the taps used.
 */
export async function tapThrough(until: RegExp, maxTaps = 6, onTap?: () => void): Promise<number> {
  const start = lastId()
  for (let i = 1; i <= maxTaps; i++) {
    const m = lastId()
    onTap?.()
    await input('click')
    const end = Date.now() + 1500
    while (Date.now() < end) {
      await pollConsole()
      if (consoleSeen.some((e) => e.id > start && until.test(e.message))) return i
      if (consoleSeen.some((e) => e.id > m && /\[tta\] screen=/.test(e.message))) break
      await sleep(100)
    }
    await sleep(400)
    if (consoleSeen.some((e) => e.id > start && until.test(e.message))) return i
  }
  throw new Error(`no ${String(until)} after ${maxTaps} taps`)
}
