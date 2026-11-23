// Hold-to-talk sessions: the glasses app streams the G2 microphone PCM (16 kHz S16LE mono,
// about 100 ms per event) here while the wearer holds the touchpad. Audio stays in memory
// for one phrase and is dropped right after speech-to-text. It is never written to the DB.
import { randomBytes } from 'node:crypto'
import { BYTES_PER_SECOND } from './transcriber.ts'
import type { VoicePurpose } from '../../shared/types.ts'

export const MAX_PHRASE_S = 20
export const MAX_CHUNK_BYTES = 64 * 1024
const TTL_MS = 2 * 60 * 1000
const MAX_SESSIONS = 8

interface Session {
  id: string
  clientId: string
  purpose: VoicePurpose
  cardId?: number
  chunks: Map<number, Buffer>
  bytes: number
  startedAt: number
  ended: boolean
}

export class VoiceSessions {
  private readonly byId = new Map<string, Session>()
  private readonly byClient = new Map<string, string>()
  private readonly now: () => number
  constructor(now: () => number = Date.now) {
    this.now = now
  }

  /** Opens a session; the same clientId returns the same session (a retried request). */
  start(clientId: string, purpose: VoicePurpose, cardId?: number): string {
    this.sweep()
    const known = this.byClient.get(clientId)
    if (known && this.byId.has(known)) return known
    if (this.byId.size >= MAX_SESSIONS) {
      const oldest = [...this.byId.values()].sort((a, b) => a.startedAt - b.startedAt)[0]
      this.drop(oldest.id)
    }
    const id = randomBytes(9).toString('base64url')
    this.byId.set(id, { id, clientId, purpose, cardId, chunks: new Map(), bytes: 0, startedAt: this.now(), ended: false })
    this.byClient.set(clientId, id)
    return id
  }

  /** Adds one PCM chunk. `seq` orders chunks that arrive out of order; a repeated seq is ignored. */
  push(id: string, seq: number, pcm: Buffer): { ok: boolean; reason?: string; seconds: number } {
    const s = this.byId.get(id)
    if (!s || s.ended) return { ok: false, reason: 'no such session', seconds: 0 }
    if (!Number.isInteger(seq) || seq < 0 || seq > 100000) return { ok: false, reason: 'bad seq', seconds: s.bytes / BYTES_PER_SECOND }
    if (pcm.length % 2 !== 0) return { ok: false, reason: 'odd byte count (need S16LE)', seconds: s.bytes / BYTES_PER_SECOND }
    if (s.chunks.has(seq)) return { ok: true, seconds: s.bytes / BYTES_PER_SECOND }
    if (s.bytes + pcm.length > MAX_PHRASE_S * BYTES_PER_SECOND) return { ok: false, reason: 'phrase too long', seconds: s.bytes / BYTES_PER_SECOND }
    s.chunks.set(seq, Buffer.from(pcm))
    s.bytes += pcm.length
    return { ok: true, seconds: s.bytes / BYTES_PER_SECOND }
  }

  /** Closes the session and hands back the audio in order. The session is then forgotten. */
  end(id: string): { pcm: Buffer; purpose: VoicePurpose; cardId?: number; seconds: number } | undefined {
    const s = this.byId.get(id)
    if (!s) return undefined
    const pcm = Buffer.concat([...s.chunks.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b))
    this.drop(id)
    return { pcm, purpose: s.purpose, cardId: s.cardId, seconds: pcm.length / BYTES_PER_SECOND }
  }

  /** Newest open session (dev route for the simulator test feeder). */
  latest(): string | undefined {
    return [...this.byId.values()].filter((s) => !s.ended).sort((a, b) => b.startedAt - a.startedAt)[0]?.id
  }

  private drop(id: string): void {
    const s = this.byId.get(id)
    if (s) this.byClient.delete(s.clientId)
    this.byId.delete(id)
  }

  private sweep(): void {
    const cut = this.now() - TTL_MS
    for (const s of [...this.byId.values()]) if (s.startedAt < cut) this.drop(s.id)
  }
}
