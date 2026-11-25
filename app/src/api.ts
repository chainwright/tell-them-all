import type {
  ActionRequest,
  ActionResponse,
  Card,
  Fanout,
  FanoutActionRequest,
  FanoutActionResponse,
  InboxResponse,
  VoiceEndResponse,
  VoicePurpose,
} from '../../shared/types.ts'
import type { VoiceTransport } from './voice.ts'

export interface Settings {
  server: string
  key: string
}

const SETTINGS_KEY = 'tta.settings.v1'
const DEFAULT_SERVER = (import.meta.env.VITE_API_BASE as string | undefined) ?? 'http://127.0.0.1:8787'

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (raw) {
      const s = JSON.parse(raw) as Partial<Settings>
      return { server: s.server || DEFAULT_SERVER, key: s.key ?? '' }
    }
  } catch {
    /* storage unavailable: use defaults */
  }
  return { server: DEFAULT_SERVER, key: '' }
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s))
  } catch {
    /* ignore */
  }
}

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** Speech-to-text runs on the shop's server: about 12 s per phrase on the live 2-vCPU VM (25 Nov 2026), so 8 s aborted it. */
export const VOICE_END_TIMEOUT_MS = 30000

async function call<T>(s: Settings, path: string, init?: RequestInit, contentType = 'application/json', timeoutMs = 8000): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': contentType }
  if (s.key) headers['X-TTA-Key'] = s.key
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(`${s.server.replace(/\/$/, '')}${path}`, { ...init, headers, signal: ctrl.signal })
    if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`)
    return (await res.json()) as T
  } finally {
    clearTimeout(timer)
  }
}

export const api = {
  inbox: (s: Settings) => call<InboxResponse>(s, '/api/inbox'),
  act: (s: Settings, cardId: number, req: ActionRequest) =>
    call<ActionResponse>(s, `/api/cards/${cardId}/action`, { method: 'POST', body: JSON.stringify(req) }),
  card: (s: Settings, id: number) => call<Card>(s, `/api/cards/${id}`),
  tracking: (s: Settings, text: string) =>
    call<{ ok: boolean; summary: string }>(s, '/api/tracking', { method: 'POST', body: JSON.stringify({ text }) }),
  fanout: (s: Settings, id: number) => call<Fanout>(s, `/api/fanouts/${id}`),
  fanoutAct: (s: Settings, id: number, req: FanoutActionRequest) =>
    call<FanoutActionResponse>(s, `/api/fanouts/${id}/action`, { method: 'POST', body: JSON.stringify(req) }),
}

/** The voice uplink over our one server origin. */
export const voiceTransport: VoiceTransport = {
  start: async (clientId: string, purpose: VoicePurpose, cardId?: number) =>
    (await call<{ sessionId: string }>(loadSettings(), '/api/voice', { method: 'POST', body: JSON.stringify({ clientId, purpose, cardId }) }))
      .sessionId,
  pcm: async (sessionId: string, seq: number, bytes: Uint8Array) => {
    await call<unknown>(loadSettings(), `/api/voice/${sessionId}/pcm?seq=${seq}`, { method: 'POST', body: bytes as unknown as BodyInit }, 'application/octet-stream')
  },
  // Speech-to-text runs on the server and may take a couple of seconds.
  end: (sessionId: string) => call<VoiceEndResponse>(loadSettings(), `/api/voice/${sessionId}/end`, { method: 'POST' }, 'application/json', VOICE_END_TIMEOUT_MS),
}
