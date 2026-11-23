import type { ActionRequest, ActionResponse, InboxResponse } from '../../shared/types.ts'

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

async function call<T>(s: Settings, path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (s.key) headers['X-TTA-Key'] = s.key
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 8000)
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
}
