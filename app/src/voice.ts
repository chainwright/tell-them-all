// Streams the G2 microphone to our server while the wearer holds the touchpad.
// The SDK delivers PCM 16 kHz S16LE mono in small buffers (about 100 ms). We number them,
// coalesce to ~300 ms per request (fewer round trips through the phone), and send them in
// order. Chunks that arrive before the server has opened the session wait in memory.
import type { VoiceEndResponse, VoicePurpose } from '../../shared/types.ts'

export const FLUSH_BYTES = 9600 // 300 ms at 32 000 bytes/s

export interface VoiceTransport {
  start(clientId: string, purpose: VoicePurpose, cardId?: number): Promise<string>
  pcm(sessionId: string, seq: number, bytes: Uint8Array): Promise<void>
  end(sessionId: string): Promise<VoiceEndResponse>
}

/** The SDK says audioPcm may arrive as Uint8Array, number[] or base64 depending on the host. */
export function toBytes(pcm: unknown): Uint8Array {
  if (pcm instanceof Uint8Array) return pcm
  if (Array.isArray(pcm)) return Uint8Array.from(pcm as number[])
  if (typeof pcm === 'string') {
    const bin = atob(pcm)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }
  return new Uint8Array(0)
}

export class VoiceUplink {
  private readonly t: VoiceTransport
  private session: Promise<string> | null = null
  private seq = 0
  private buf: Uint8Array[] = []
  private bufBytes = 0
  private chain: Promise<void> = Promise.resolve()
  private failed = false
  /** Bytes handed to push() in this phrase. */
  bytes = 0

  constructor(t: VoiceTransport) {
    this.t = t
  }

  begin(clientId: string, purpose: VoicePurpose, cardId?: number): void {
    this.seq = 0
    this.buf = []
    this.bufBytes = 0
    this.bytes = 0
    this.failed = false
    this.chain = Promise.resolve()
    this.session = this.t.start(clientId, purpose, cardId)
    this.session.catch(() => {
      this.failed = true
    })
  }

  get active(): boolean {
    return this.session !== null
  }

  push(pcm: Uint8Array): void {
    if (!this.session || pcm.length === 0) return
    this.buf.push(pcm)
    this.bufBytes += pcm.length
    this.bytes += pcm.length
    if (this.bufBytes >= FLUSH_BYTES) this.flush()
  }

  private flush(): void {
    if (!this.session || this.bufBytes === 0) return
    const joined = new Uint8Array(this.bufBytes)
    let o = 0
    for (const b of this.buf) {
      joined.set(b, o)
      o += b.length
    }
    this.buf = []
    this.bufBytes = 0
    const seq = this.seq++
    const session = this.session
    this.chain = this.chain.then(async () => {
      if (this.failed) return
      try {
        await this.t.pcm(await session, seq, joined)
      } catch {
        this.failed = true
      }
    })
  }

  /** Drops the phrase (double tap while listening). The server forgets it after a timeout. */
  abort(): void {
    this.session = null
    this.buf = []
    this.bufBytes = 0
  }

  /** Sends what is left, closes the session, and returns what the server made of it. */
  async finish(): Promise<VoiceEndResponse> {
    if (!this.session) return { ok: false, transcript: '', message: 'Not recording', seconds: 0, sttMs: 0 }
    this.flush()
    const session = this.session
    this.session = null
    await this.chain
    let id: string
    try {
      id = await session
    } catch {
      return { ok: false, transcript: '', message: "Can't reach your shop server.", seconds: 0, sttMs: 0 }
    }
    if (this.failed) return { ok: false, transcript: '', message: 'Audio did not reach the server. Try again.', seconds: 0, sttMs: 0 }
    return this.t.end(id)
  }
}
