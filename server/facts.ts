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
  /** shipped / delay: only the orders of these items ("the blue mugs shipped"). */
  onlyItems?: string[]
  /** shipped / delay: not the orders of these items ("everything shipped except the blue mug"). */
  exceptItems?: string[]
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

/** Every day or time word said ("tuesday", "monday"): two different ones is a correction, not one fact. */
function whens(t: string): string[] {
  const found = new Set<string>()
  for (const d of DAYS) if (t.includes(` ${d} `)) found.add(d)
  for (const [w, en] of Object.entries(DAY_UK)) if (t.includes(` ${w} `)) found.add(en.toLowerCase())
  if (/ next week /.test(t)) found.add('next week')
  if (/ (on )?the weekend /.test(t)) found.add('weekend')
  return [...found]
}

// "Tuesday, not Monday", "I said Monday", "actually…", "didn't ship": the rules can't tell which
// half is the true one, so they don't pick. ("but not Lena" is an exclusion and is taken out first.)
const CORRECTION = / (not|no|never|actually|instead|correction|rather|wrong|mistake|scratch that|i said|i meant|i mean|\p{L}+n't|dont|didnt|wont|isnt|hasnt|havent|wasnt|не|ні|нет|помилилась|помилився|ошиблась|ошибся|насправді|на самом деле) /u
const ABOUT_SHIPPING = / (ship|ships|shipped|shipping|order|orders|batch|parcel|parcels|sent|відправ\p{L}*|отправ\p{L}*|замовлення|заказ\p{L}*) /u

function findReason(t: string): string | undefined {
  const m = REASON.exec(t)
  const r = (m?.[2] ?? m?.[1])?.trim()
  if (!r) return undefined
  return r.replace(/^the /, '').replace(/^(kiln|oven|printer|courier|car|van)/, 'the $1')
}

// Words that say nothing about WHO is told. Anything else left over in a "shipped" / "ships
// Monday" phrase, once names, items and the reason are taken out, is a scope we could not match
// ("the red plates", "everyone in Germany", "Bob"): the update is refused, never widened.
const GENERIC = new Set(
  (
    // "bats", "patch": what speech-to-text sometimes hears for "batch".
    "the a an all every everything everyone everybody batch batches bats bat batched patch badge bash order orders parcel parcels package packages today today's now just " +
    "has have had been is are was were got get out this morning afternoon evening tonight already of them it they my our i i've ive we we've weve " +
    "and both for will be so thanks thank you please that on at until till by next week tomorrow weekend delayed late little bit shipping ship ships " +
    "shipped sent dispatched posted went go goes way its their only paid ones one customers customer people items item stuff too also well ok okay " +
    "hey hi to in from with there here up yet still again then " +
    "все всі замовлення заказы заказ сьогодні сегодня партія партію партию партия партии посилки посылки я ми мы вже уже в у до на і и " +
    "відправила відправлено відправлені відправив отправила отправлено отправлены отправил відправлю відправимо отправлю отправим затримка задержка " +
    "неділю неділя воскресенье наступного тижня следующей неделе"
  ).split(' ').concat(DAYS, Object.keys(DAY_UK)),
)

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Every catalogue item named in `t`, longest alias first; returns the text with them taken out. */
function takeItems(catalogue: CatalogueItem[], t: string): { items: string[]; rest: string } {
  const pairs = catalogue.flatMap((c) => c.aliases.map((a) => ({ name: c.name, alias: normalize(a).trim() }))).filter((p) => p.alias)
  pairs.sort((a, b) => b.alias.length - a.alias.length)
  const items: string[] = []
  let rest = t
  for (const p of pairs) {
    const re = new RegExp(`(?<= )${esc(p.alias)}(?= )`, 'g')
    if (!re.test(rest)) continue
    rest = rest.replace(re, ' ').replace(/ +/g, ' ')
    if (!items.includes(p.name)) items.push(p.name)
  }
  return { items, rest }
}

function takeNames(customers: Customer[], t: string): string {
  let rest = t
  for (const c of customers) for (const f of nameForms(c.name)) rest = rest.replace(new RegExp(`(?<= )${esc(f)}('s|s)?(?= )`, 'g'), ' ')
  return rest.replace(/ +/g, ' ')
}

/** Words that are not generic and not a number: what we could not place. */
function leftover(t: string): string[] {
  return t.trim().split(' ').filter((w) => w && !GENERIC.has(w) && !/^\d+$/.test(w))
}

export type Parsed = { fact: Fact } | { refuse: string } | null

/**
 * Parses what the seller said.
 *  - `{ fact }`: one of the updates we handle;
 *  - `{ refuse }`: it is an update, but who it is for could not be matched ("the red plates
 *    shipped", "except the teapot"): nobody is picked, and the words say why;
 *  - null: not an update we know.
 */
export function parseUpdate(heard: string, ctx: { catalogue: CatalogueItem[]; customers: Customer[] }): Parsed {
  const t = wordsToDigits(normalize(heard))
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

  if (PICKUP.test(t)) return { fact: { ...base, kind: 'pickup_closed', only: named, except } }

  const item = findItem(ctx.catalogue, t)
  if (SOLD_OUT.test(t) && item) return { fact: { ...base, kind: 'sold_out', item } }
  if (BACK.test(t) && item && !SHIPPED.test(t)) {
    const n = / (\d+)(?: (?:left|more|of them|pieces|шт|штук|залишилось|осталось))? /.exec(t)
    return { fact: { ...base, kind: 'back', item, count: n ? Number(n[1]) : undefined } }
  }

  const when = findWhen(t)
  // "ships Monday" is a delay; "shipped" (past) is a shipment.
  const kind: FactKind | undefined =
    when && DELAY_VERB.test(t) && !SHIPPED.test(t.replace(/ will ship /, ' ')) ? 'delay'
    : / (delayed|late|затримка|задержка) /.test(t) ? 'delay'
    : SHIPPED.test(t) ? 'shipped'
    : undefined
  const noReason = (x: string) => {
    const m = REASON.exec(x)
    return m ? `${x.slice(0, m.index)} ${x.slice(m.index + m[0].length)} `.replace(/ +/g, ' ') : x
  }
  const said = `Heard "${heard.trim()}".`
  // A correction or a negation is never turned into an update: "Tuesday, not Monday" must not send Monday.
  const plain = noReason(ex ? `${head}${tail}` : t)
  const days = whens(plain)
  if ((CORRECTION.test(plain) || days.length > 1) && (kind || days.length > 0 || ABOUT_SHIPPING.test(plain))) {
    return {
      refuse: `${said} That sounds like a correction or a "not", and I won't guess which part is true. Nothing was drafted. Say it the plain way, e.g. "orders ship Tuesday". To fix a message that already went out, write from your phone.`,
    }
  }
  if (!kind) return null

  // Who: an item narrows the list like a name does ("the blue mugs shipped", "except the blue
  // mug"). The reason ("because the glaze for the blue mugs ran out") says nothing about who.
  const headItems = takeItems(ctx.catalogue, noReason(head))
  const tailItems = takeItems(ctx.catalogue, tail)
  const unknown = [...leftover(takeNames(ctx.customers, headItems.rest)), ...leftover(takeNames(ctx.customers, tailItems.rest))]
  const how = `Say names or an item from your list, e.g. "blue mugs shipped"${kind === 'delay' ? '; a reason goes after "because"' : ''}.`
  if (unknown.length) {
    return { refuse: `${said} I can't tell who "${unknown.join(' ')}" means: not a customer or an item on your list. Nobody was picked. ${how}` }
  }
  if (ex && !except.length && !inTail.unsure.length && !tailItems.items.length) {
    return { refuse: `${said} I can't tell who to leave out. Nobody was picked. ${how}` }
  }
  const scope = {
    ...(headItems.items.length ? { onlyItems: headItems.items } : {}),
    ...(tailItems.items.length ? { exceptItems: tailItems.items } : {}),
  }
  if (kind === 'delay') return { fact: { ...base, kind, when, reason: findReason(t), only: named, except, ...scope } }
  return { fact: { ...base, kind, only: named, except, ...scope } }
}

/** The fact, or null when the phrase is not an update we know or who it is for could not be matched. */
// Speech-to-text writes counts as words ("four left"); the rules read digits. 25 Nov 2026.
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20,
  'один': 1, 'одна': 1, 'два': 2, 'дві': 2, 'три': 3, 'чотири': 4, "п'ять": 5, 'пʼять': 5, 'шість': 6, 'сім': 7, 'вісім': 8, "дев'ять": 9, 'десять': 10,
  'две': 2, 'четыре': 4, 'пять': 5, 'шесть': 6, 'семь': 7, 'восемь': 8, 'девять': 9,
}
function wordsToDigits(t: string): string {
  return t.replace(/[^\s]+/g, (w) => (w in NUMBER_WORDS ? String(NUMBER_WORDS[w]) : w))
}

export function parseFact(heard: string, ctx: { catalogue: CatalogueItem[]; customers: Customer[] }): Fact | null {
  const r = parseUpdate(heard, ctx)
  return r && 'fact' in r ? r.fact : null
}

/** Words that help speech-to-text hear the shop's own vocabulary. */
export function sttPrompt(catalogue: CatalogueItem[], customers: Customer[]): string {
  const items = catalogue.map((c) => c.name).join(', ')
  const names = [...new Set(customers.map((c) => c.name))].slice(0, 30).join(', ')
  return `Shop update: batch shipped. Orders ship Monday, the kiln broke. Blue mug sold out. Back in stock. Pickup closed today. ${items}. ${names}.`
}
