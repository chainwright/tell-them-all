// The customer's language: set by the seller for that customer, or taken from their own
// messages. Three languages for now. Everything a customer gets is built in that language.
import type { Db } from './db.ts'
import { normalize } from './orders.ts'

export type Lang = 'en' | 'uk' | 'ru'
export const LANGS: Lang[] = ['en', 'uk', 'ru']

// Ukrainian letters, or common Ukrainian words written without them ("Беру зелену вазу, оплатив").
const UK_WORDS = / (дякую|вже|будь ласка|привіт|добрий|оплатив|оплатила|оплатили|сплатив|сплатила|сплатили|переказав|переказала|переказали|замовлення|коли) /

export function langOf(text: string): Lang {
  if (/[іїєґІЇЄҐ]/.test(text) || UK_WORDS.test(normalize(text))) return 'uk'
  if (/[а-яё]/i.test(text)) return 'ru'
  return 'en'
}

/** The seller's choice for this customer wins over what their messages look like. */
export function langFor(db: Db, chatId: number, text: string): Lang {
  const row = db.prepare(`SELECT lang FROM customer_lang WHERE chat_id = ?`).get(chatId) as { lang: Lang } | undefined
  return row?.lang ?? langOf(text)
}

export function setCustomerLang(db: Db, chatId: number, lang: Lang | null): void {
  if (lang === null) db.prepare(`DELETE FROM customer_lang WHERE chat_id = ?`).run(chatId)
  else db.prepare(`INSERT INTO customer_lang (chat_id, lang) VALUES (?, ?) ON CONFLICT(chat_id) DO UPDATE SET lang = excluded.lang`).run(chatId, lang)
}

/**
 * Ukrainian vocative for the forms we are sure of (Олена -> Олено, Марія -> Маріє, Оля -> Олю).
 * Anything else: undefined, and the greeting leaves the name out rather than get it wrong.
 */
export function vocativeUk(name: string): string | undefined {
  const n = name.trim()
  if (!/^[А-ЯІЇЄҐа-яіїєґ'’]+$/.test(n)) return undefined
  if (/ія$/.test(n)) return n.slice(0, -2) + 'іє'
  if (/[^аеиіоуяюєї]я$/.test(n)) return n.slice(0, -1) + 'ю'
  if (/[^аеиіоуяюєї]а$/.test(n)) return n.slice(0, -1) + 'о'
  return undefined
}

/** "Hi Anna," / "Добрий день, Олено!" / "Здравствуйте, Дмитрий!" */
export function greet(lang: Lang, name: string): string {
  if (lang === 'uk') {
    const v = vocativeUk(name)
    return v ? `Добрий день, ${v}!` : 'Добрий день!'
  }
  if (lang === 'ru') return `Здравствуйте, ${name}!`
  return `Hi ${name},`
}

function plural(n: number, one: string, few: string, many: string): string {
  const t = n % 100
  if (t >= 11 && t <= 14) return many
  if (n % 10 === 1) return one
  if (n % 10 >= 2 && n % 10 <= 4) return few
  return many
}

/**
 * A shipping time as the seller wrote it ("3-5 days", "2 days"), in the customer's language.
 * undefined = we can't say it in that language (the card asks her instead of mixing languages).
 */
export function daysIn(days: string, lang: Lang, own?: { uk?: string; ru?: string }): string | undefined {
  if (lang === 'en') return days
  if (own?.[lang]) return own[lang]
  const m = /^\s*(\d+)\s*(?:[-–—]\s*(\d+))?\s*(?:working |business )?days?\s*$/i.exec(days)
  if (!m) return undefined
  const range = m[2] ? `${m[1]}–${m[2]}` : m[1]
  const n = Number(m[2] ?? m[1])
  return lang === 'uk' ? `${range} ${plural(n, 'день', 'дні', 'днів')}` : `${range} ${plural(n, 'день', 'дня', 'дней')}`
}

/** "розпродана" / "розпродано": feminine when the item's first word is (ends in а / я). */
export function soldOutWord(item: string, lang: Lang): string {
  const fem = /[ая]$/i.test(item.trim().split(/\s+/)[0] ?? '')
  if (lang === 'uk') return fem ? 'розпродана' : 'розпродано'
  return fem ? 'распродана' : 'распродано'
}
