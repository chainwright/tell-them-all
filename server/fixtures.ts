import { readFileSync } from 'node:fs'
import type { TgUpdate } from './telegram/types.ts'
import type { Db } from './db.ts'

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

export interface FixtureOrder {
  chatId: number
  item: string
  paid: boolean
  tracking?: string
}

/** Orders already on the seller's list before the fixture starts (last week's, confirmed on day 2's cards). */
export function loadFixtureOrders(path: string): FixtureOrder[] {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as { orders?: FixtureOrder[] }
  return raw.orders ?? []
}

export function seedOrders(db: Db, orders: FixtureOrder[], nowS = Math.floor(Date.now() / 1000)): void {
  const ins = db.prepare(`INSERT INTO orders (chat_id, item, paid, tracking, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
  for (const o of orders) ins.run(o.chatId, o.item, o.paid ? 1 : 0, o.tracking ?? null, nowS - 3 * 86400, nowS - 3 * 86400)
}
