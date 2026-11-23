// The customer's language, taken from their own messages. Three languages for now.
import { normalize } from './orders.ts'

export type Lang = 'en' | 'uk' | 'ru'

// Ukrainian letters, or common Ukrainian words written without them ("Беру зелену вазу, оплатив").
const UK_WORDS = / (дякую|вже|будь ласка|привіт|добрий|оплатив|сплатив|переказав|переказала|замовлення|коли) /

export function langOf(text: string): Lang {
  if (/[іїєґІЇЄҐ]/.test(text) || UK_WORDS.test(normalize(text))) return 'uk'
  if (/[а-яё]/i.test(text)) return 'ru'
  return 'en'
}
