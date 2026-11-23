// Tracking numbers from the seller: lines like "Tom RR123456785UA" or "Олена — ТТН 20450012345678",
// pasted on the phone page or sent to her shop bot (forwarded from the courier, too). Each line
// is matched to a customer with an open order by first name or @username. A name that fits two
// customers is not guessed: she is asked to write the @username.
import type { Db } from './db.ts'
import { nameForms } from './facts.ts'

export interface TrackingLine {
  /** The line as she wrote it. */
  input: string
  /** The name or @username part. */
  who: string
  number?: string
  status: 'set' | 'ambiguous' | 'unknown' | 'no_number'
  name?: string
}

export interface TrackingResult {
  lines: TrackingLine[]
  /** One short reply for the bot chat or the phone page. */
  summary: string
}

// UPU (RR123456785UA), Nova Poshta ТТН (14 digits), other long numbers, other codes with 6+ digits.
const NUMBER = /\b([A-Z]{2}\d{9}[A-Z]{2}|\d{10,22}|(?=[A-Z0-9]*\d{6})[A-Z0-9]{10,30})\b/i
const NOISE = /\b(ttn|tracking|track|number|no\.?)\b|ттн|трек-номер|трек|номер|[—–:,;|]/gi

export function parseTrackingLines(text: string): Array<Pick<TrackingLine, 'input' | 'who' | 'number'>> {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 200)
    .map((input) => {
      const m = NUMBER.exec(input)
      if (!m) return { input, who: input, number: undefined }
      const who = input.replace(m[0], ' ').replace(NOISE, ' ').replace(/\s+/g, ' ').trim()
      return { input, who, number: m[1].toUpperCase() }
    })
}

interface Candidate {
  chat_id: number
  first_name: string
  username: string | null
}

/** Customers who can still get a number: an open order, or one shipped in the last 14 days without one. */
function candidates(db: Db, nowS: number): Candidate[] {
  return db
    .prepare(
      `SELECT DISTINCT c.chat_id, c.first_name, c.username FROM chats c JOIN orders o ON o.chat_id = c.chat_id
        WHERE o.status = 'open' OR (o.status = 'shipped' AND o.tracking IS NULL AND o.updated_at >= ?)`,
    )
    .all(nowS - 14 * 86400) as unknown as Candidate[]
}

export function attachTracking(db: Db, text: string, fanouts?: { rebuildDrafts(): void }, nowS = Math.floor(Date.now() / 1000)): TrackingResult {
  const people = candidates(db, nowS)
  const lines: TrackingLine[] = parseTrackingLines(text).map((l) => {
    if (!l.number) return { ...l, status: 'no_number' }
    const w = l.who.toLowerCase().replace(/^@/, '')
    const hits = l.who.startsWith('@')
      ? people.filter((p) => (p.username ?? '').toLowerCase() === w)
      : people.filter((p) => w !== '' && (nameForms(p.first_name).includes(w) || nameForms(w).includes(p.first_name.toLowerCase())))
    if (hits.length === 0) return { ...l, status: 'unknown' }
    if (hits.length > 1) return { ...l, status: 'ambiguous' }
    db.prepare(
      `UPDATE orders SET tracking = ?, updated_at = ? WHERE chat_id = ? AND (status = 'open' OR (status = 'shipped' AND tracking IS NULL AND updated_at >= ?))`,
    ).run(l.number, nowS, hits[0].chat_id, nowS - 14 * 86400)
    return { ...l, status: 'set', name: hits[0].first_name }
  })
  const set = lines.filter((l) => l.status === 'set')
  if (set.length) fanouts?.rebuildDrafts()
  const parts = [
    `${set.length} of ${lines.length} added${set.length ? `: ${set.map((l) => `${l.name}: ${l.number}`).join(', ')}` : ''}.`,
    ...lines.filter((l) => l.status === 'ambiguous').map((l) => `${l.who}: ${people.filter((p) => nameForms(p.first_name).includes(l.who.toLowerCase())).length || 'several'} customers have this name - write their @username.`),
    ...lines.filter((l) => l.status === 'unknown').map((l) => `${l.who || l.input}: no open order with this name.`),
    ...lines.filter((l) => l.status === 'no_number').map((l) => `"${l.input.slice(0, 40)}": no tracking number in this line.`),
  ]
  return { lines, summary: parts.join('\n') }
}
