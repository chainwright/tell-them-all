// One spoken sentence -> one shop fact. Fixed rules, no LLM: the seller sees the parsed
// fact and every recipient before anything is sent.
import { normalize, type CatalogueItem } from './orders.ts'
import type { FactKind } from '../shared/types.ts'

export interface Fact {
  kind: FactKind
  /** Catalogue item name for sold out / back in stock. */
  item?: string
  /** "Monday", "tomorrow", "next week" for a delay. */
  when?: string
  /** Only if the seller said it ("the kiln broke"). */
  reason?: string
  /** For "back in stock": how many are left, if said. */
  count?: number
  /** Customers named as the only ones ("Anna and Jonas shipped"). */
  only: number[]
  /** Customers named as exceptions ("shipped except Lena"). */
  except: number[]
  /**
   * A name said that fits more than one customer ("Anna" with two Annas). They are shown to the
   * seller but left out until she picks one: a first name never widens who is told.
   */
  unsure?: number[]
  /** A name narrowed the list (even if every name was unsure). */
  narrowed?: boolean
  /** What the seller said, as heard. */
  heard: string
}

export interface Customer {
  chatId: number
  name: string
}

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
const DAY_UK: Record<string, string> = {
  понеділок: 'Monday', понеділка: 'Monday', вівторок: 'Tuesday', середу: 'Wednesday', середа: 'Wednesday',
  четвер: 'Thursday', пятницю: 'Friday', "п'ятницю": 'Friday', субота: 'Saturday', суботу: 'Saturday',
  понедельник: 'Monday', вторник: 'Tuesday', среду: 'Wednesday', четверг: 'Thursday', пятницу: 'Friday',
  завтра: 'tomorrow',
}

const SHIPPED = / (shipped|sent out|dispatched|posted|went out|are out|is out|on (its|their) way|відправила|відправлено|відправлені|відправив|отправила|отправлено|отправлены|отправил) /
const SOLD_OUT = / (sold out|out of stock|none left|no more|all gone|розпродано|розпродані|закінчились|закінчилися|закончились|распродано|распроданы) /
const BACK = / (back in stock|back|restocked|in stock again|available again|знову є|знову в наявності|снова есть|снова в наличии) /
const PICKUP = / (pickup|pick up|pick-up|самовивіз|самовывоз)( is| today is)? (closed|cancelled|canceled|off|not today|не працює|не работает|скасовано|отменен) | no (pickup|pick up) /
const DELAY_VERB = / (ship|ships|shipping|go out|goes out|will ship|will go out|delayed|late|відправлю|відправимо|отправлю|отправим|затримка|задержка)( on| next| until| till| by| у| в| до)? /
const REASON = / (?:because|since|as|бо|потому что|тому що) (.+?)(?: so | orders| order| everything|$)|((?:the )?(?:kiln|oven|printer|courier|post office|car|van|піч|принтер|печь|кур'?єр|курьер) (?:broke|is broken|broke down|died|is down|is late|is sick|зламалась|зламався|сломалась|сломался|захворів|заболел))/
const EXCEPT = / (except|but not|apart from|other than|without|крім|кроме)( for)? /

/** Latin spelling of a Cyrillic first name, so "Oleg" matches "Олег" in the order list. */
export function translit(s: string): string {
  const map: Record<string, string> = {
    а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ye', ж: 'zh', з: 'z', и: 'y', і: 'i', ї: 'yi', й: 'y',
    к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch',
    ш: 'sh', щ: 'shch', ь: '', ю: 'yu', я: 'ya', ё: 'yo', ы: 'y', э: 'e', ъ: '',
  }
  return [...s.toLowerCase()].map((c) => map[c] ?? c).join('')
}

/** Ways the seller might say a customer's name. */
export function nameForms(name: string): string[] {
  const n = name.toLowerCase().trim()
  const forms = new Set([n, translit(n)])
  // Common spoken spellings of transliterated names.
  for (const f of [...forms]) {
    forms.add(f.replace(/^h/, 'g')) // Олег -> oleh / oleg
    forms.add(f.replace(/h$/, 'g'))
    forms.add(f.replace(/iya$/, 'ia').replace(/iia$/, 'ia'))
    forms.add(f.replace(/ariya$/, 'aria').replace(/ariia$/, 'aria'))
  }
  return [...forms].filter((f) => f.length >= 2)
}

/** Customers named in `t`: `sure` = the only customer with that name, `unsure` = a name more than one customer has. */
function findCustomers(t: string, customers: Customer[]): { sure: number[]; unsure: number[] } {
  const hits = customers.filter((c) => nameForms(c.name).some((f) => new RegExp(` ${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}('s|s)? `).test(t)))
  const key = (c: Customer) => translit(c.name.toLowerCase().trim())
  const count = new Map<string, number>()
  for (const c of customers) count.set(key(c), (count.get(key(c)) ?? 0) + 1)
  return {
    sure: hits.filter((c) => count.get(key(c)) === 1).map((c) => c.chatId),
    unsure: hits.filter((c) => (count.get(key(c)) ?? 0) > 1).map((c) => c.chatId),
  }
}

function findItem(catalogue: CatalogueItem[], t: string): string | undefined {
  const pairs = catalogue.flatMap((c) => c.aliases.map((a) => ({ name: c.name, alias: normalize(a) })))
  pairs.sort((a, b) => b.alias.length - a.alias.length)
  return pairs.find((p) => t.includes(p.alias))?.name
}

function findWhen(t: string): string | undefined {
  for (const d of DAYS) if (t.includes(` ${d} `)) return d[0].toUpperCase() + d.slice(1)
  if (/ next week /.test(t)) return 'next week'
  if (/ tomorrow /.test(t)) return 'tomorrow'
  if (/ (on )?the weekend /.test(t)) return 'at the weekend'
  for (const [w, en] of Object.entries(DAY_UK)) if (t.includes(` ${w} `)) return en
  return undefined
}

function findReason(t: string): string | undefined {
  const m = REASON.exec(t)
  const r = (m?.[2] ?? m?.[1])?.trim()
  if (!r) return undefined
  return r.replace(/^the /, '').replace(/^(kiln|oven|printer|courier|car|van)/, 'the $1')
}

/**
 * Parses what the seller said. Returns null when it is not one of the facts we handle,
 * so the glasses can say "not an update I know" instead of guessing.
 */
export function parseFact(heard: string, ctx: { catalogue: CatalogueItem[]; customers: Customer[] }): Fact | null {
  const t = normalize(heard)
  if (t.trim() === '') return null
  const base = { only: [] as number[], except: [] as number[], heard: heard.trim() }

  // Names after "except" are exceptions; names before it (or without it) narrow the list.
  const ex = EXCEPT.exec(t)
  const head = ex ? t.slice(0, ex.index) + ' ' : t
  const tail = ex ? ' ' + t.slice(ex.index + ex[0].length - 1) : ''
  const inHead = findCustomers(head, ctx.customers)
  const inTail = ex ? findCustomers(tail, ctx.customers) : { sure: [], unsure: [] }
  const named = inHead.sure
  const except = inTail.sure
  // Unsure names are left out either way: as "only" they would otherwise widen to everyone,
  // as "except" the seller must say which one.
  const unsure = [...inHead.unsure, ...inTail.unsure]
  const narrowed = inHead.sure.length + inHead.unsure.length > 0
  Object.assign(base, unsure.length ? { unsure } : {}, narrowed ? { narrowed } : {})

  if (PICKUP.test(t)) return { ...base, kind: 'pickup_closed', only: named, except }

  const item = findItem(ctx.catalogue, t)
  if (SOLD_OUT.test(t) && item) return { ...base, kind: 'sold_out', item }
  if (BACK.test(t) && item && !SHIPPED.test(t)) {
    const n = / (\d+) (left|more|of them|pieces|шт|штук|залишилось|осталось)? /.exec(t)
    return { ...base, kind: 'back', item, count: n ? Number(n[1]) : undefined }
  }

  const when = findWhen(t)
  // "ships Monday" is a delay; "shipped" (past) is a shipment.
  if (when && DELAY_VERB.test(t) && !SHIPPED.test(t.replace(/ will ship /, ' '))) {
    return { ...base, kind: 'delay', when, reason: findReason(t), only: named, except }
  }
  if (/ (delayed|late|затримка|задержка) /.test(t)) {
    return { ...base, kind: 'delay', when, reason: findReason(t), only: named, except }
  }
  if (SHIPPED.test(t)) return { ...base, kind: 'shipped', only: named, except }
  return null
}

/** Words that help speech-to-text hear the shop's own vocabulary. */
export function sttPrompt(catalogue: CatalogueItem[], customers: Customer[]): string {
  const items = catalogue.map((c) => c.name).join(', ')
  const names = [...new Set(customers.map((c) => c.name))].slice(0, 30).join(', ')
  return `Shop update: batch shipped. Orders ship Monday, the kiln broke. Blue mug sold out. Back in stock. Pickup closed today. ${items}. ${names}.`
}
