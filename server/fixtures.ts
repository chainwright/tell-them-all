import { readFileSync } from 'node:fs'
import type { TgUpdate } from './telegram/types.ts'

/**
 * Loads a fixture file of Telegram updates. Any `date` <= 0 is taken as seconds relative
 * to `nowS`, so fixtures stay inside the 24 h reply window whenever they run.
 */
export function loadFixture(path: string, nowS = Math.floor(Date.now() / 1000)): TgUpdate[] {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as { updates: TgUpdate[] }
  const fix = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(fix)
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {}
      for (const [k, val] of Object.entries(v)) {
        out[k] = k === 'date' && typeof val === 'number' && val <= 0 ? nowS + val : fix(val)
      }
      return out
    }
    return v
  }
  return raw.updates.map((u) => fix(u) as TgUpdate)
}
