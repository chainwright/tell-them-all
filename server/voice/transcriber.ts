// Speech-to-text behind one interface. Production: whisper.cpp's whisper-cli, run locally
// on the shop's own server. Tests: FakeTranscriber. Audio never leaves the machine.
import { execFile } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** G2 microphone format: 16 kHz, signed 16-bit little-endian, mono. */
export const SAMPLE_RATE = 16000
export const BYTES_PER_SECOND = SAMPLE_RATE * 2

export interface TranscribeOptions {
  /** ISO code ("en", "uk") or "auto". */
  language?: string
  /** Words to bias recognition (item and customer names). */
  prompt?: string
}

export interface Transcriber {
  transcribe(pcm: Buffer, opts?: TranscribeOptions): Promise<string>
}

/** Wraps raw PCM (S16LE mono 16 kHz) in a WAV header. */
export function pcmToWav(pcm: Buffer, rate = SAMPLE_RATE): Buffer {
  const h = Buffer.alloc(44)
  h.write('RIFF', 0, 'ascii')
  h.writeUInt32LE(36 + pcm.length, 4)
  h.write('WAVE', 8, 'ascii')
  h.write('fmt ', 12, 'ascii')
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20) // PCM
  h.writeUInt16LE(1, 22) // mono
  h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * 2, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36, 'ascii')
  h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}

/** Reads the PCM data out of a 16 kHz S16LE mono WAV (what `say --data-format=LEI16@16000` writes). */
export function wavToPcm(wav: Buffer): Buffer {
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a WAV file')
  let pos = 12
  let fmtOk = false
  while (pos + 8 <= wav.length) {
    const id = wav.toString('ascii', pos, pos + 4)
    const len = wav.readUInt32LE(pos + 4)
    const body = pos + 8
    if (id === 'fmt ') {
      const format = wav.readUInt16LE(body)
      const channels = wav.readUInt16LE(body + 2)
      const rate = wav.readUInt32LE(body + 4)
      const bits = wav.readUInt16LE(body + 14)
      if (format !== 1 || channels !== 1 || rate !== SAMPLE_RATE || bits !== 16) {
        throw new Error(`need 16 kHz 16-bit mono PCM, got format ${format}, ${channels} ch, ${rate} Hz, ${bits} bit`)
      }
      fmtOk = true
    } else if (id === 'data') {
      if (!fmtOk) throw new Error('WAV data before fmt')
      return wav.subarray(body, Math.min(wav.length, body + len))
    }
    pos = body + len + (len % 2)
  }
  throw new Error('WAV has no data chunk')
}

/** Splits PCM into the 100 ms buffers the glasses deliver (3200 bytes each). */
export function chunkPcm(pcm: Buffer, ms = 100): Buffer[] {
  const size = (BYTES_PER_SECOND * ms) / 1000
  const out: Buffer[] = []
  for (let i = 0; i < pcm.length; i += size) out.push(pcm.subarray(i, i + size))
  return out
}

/** Scripted transcriber for tests and the credential-free demo. */
export class FakeTranscriber implements Transcriber {
  readonly calls: Array<{ bytes: number; opts?: TranscribeOptions }> = []
  private readonly script: string[]
  constructor(script: string | string[]) {
    this.script = Array.isArray(script) ? [...script] : [script]
  }
  async transcribe(pcm: Buffer, opts?: TranscribeOptions): Promise<string> {
    this.calls.push({ bytes: pcm.length, opts })
    return this.script.length > 1 ? this.script.shift()! : this.script[0]
  }
}

export interface WhisperCppOptions {
  /** Path to whisper-cli (built from whisper.cpp). */
  bin: string
  /** Path to a ggml model file. */
  model: string
  threads?: number
  timeoutMs?: number
}

/** Runs whisper.cpp's whisper-cli once per phrase. Writes a temp WAV, deletes it afterwards. */
export class WhisperCppTranscriber implements Transcriber {
  private readonly o: Required<WhisperCppOptions>
  constructor(o: WhisperCppOptions) {
    if (!existsSync(o.bin)) throw new Error(`whisper-cli not found at ${o.bin}`)
    if (!existsSync(o.model)) throw new Error(`whisper model not found at ${o.model}`)
    this.o = { threads: 4, timeoutMs: 30000, ...o }
  }

  async transcribe(pcm: Buffer, opts: TranscribeOptions = {}): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), 'tta-stt-'))
    const wav = join(dir, 'phrase.wav')
    try {
      writeFileSync(wav, pcmToWav(pcm))
      const args = ['-m', this.o.model, '-f', wav, '-l', opts.language ?? 'en', '-t', String(this.o.threads), '-nt', '-np']
      if (opts.prompt) args.push('--prompt', opts.prompt)
      const out = await new Promise<string>((resolve, reject) => {
        execFile(this.o.bin, args, { timeout: this.o.timeoutMs, maxBuffer: 1 << 20 }, (err, stdout) => {
          if (err) reject(new Error(`whisper-cli failed: ${err.message.split('\n')[0]}`))
          else resolve(stdout)
        })
      })
      return cleanTranscript(out)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

/** whisper-cli prints the text with -nt; drop blank-audio markers and trailing punctuation noise. */
export function cleanTranscript(s: string): string {
  return s
    .replace(/\[(BLANK_AUDIO|MUSIC|NOISE|SILENCE)[^\]]*\]/gi, ' ')
    .replace(/\((?:music|silence|noise)[^)]*\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
