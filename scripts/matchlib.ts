// Runs the hand-labelled message fixture through the real webhook path and scores what the
// server made of each message against the label. Used by `npm run measure` and the tests.
import { getCard } from '../server/cards.ts'
import { loadCatalogue } from '../server/orders.ts'
import { inventedNumbers, loadShop } from '../server/answers.ts'
import { buildShop, loadDay } from '../server/dayfixture.ts'

const ROOT = new URL('..', import.meta.url).pathname

export interface Row {
  n: number
  text: string
  expect: string
  got: string
  draft: string
  ok: boolean
}

export interface Score {
  label: string
  /** Messages with this label. */
  support: number
  /** Messages the server put in this class. */
  predicted: number
  correct: number
  precision: number
  recall: number
}

export interface Report {
  messages: number
  exact: number
  accuracy: number
  /** Drafted without the seller (answer, ask_again, order card): is the draft for the right thing? */
  matching: { predicted: number; labelled: number; correct: number; precision: number; recall: number }
  /** Messages that needed her but got no card at all (taken for "thanks"). */
  silentlyDropped: number
  /** Messages that needed her but got an automatic draft (the dangerous error). */
  wrongDrafts: number
  inventedNumbers: string[]
  perClass: Score[]
  rows: Row[]
}

const auto = (l: string) => l === 'order' || l.startsWith('answer:') || l.startsWith('ask_again:')
const round = (x: number) => Math.round(x * 1000) / 1000

export async function measure(fixture = 'fixtures/day4_messages.json'): Promise<Report> {
  const fx = loadDay(`${ROOT}${fixture}`)
  const facts = loadShop(`${ROOT}fixtures/shop.demo.json`, loadCatalogue(`${ROOT}fixtures/catalogue.demo.json`))
  const shop = await buildShop(fx, facts)
  const rows: Row[] = []
  const invented: string[] = []
  fx.messages.forEach((m, i) => {
    const r = shop.feed(m)
    const got = r.intent ?? r.kind
    const card = r.cardId ? getCard(shop.db, r.cardId) : undefined
    const draft = card?.draft ?? ''
    if (card && draft && card.kind !== 'add_order') {
      for (const n of inventedNumbers(draft, [card.factLine ?? '', card.toldText ?? ''])) invented.push(`#${i + 1} ${n} in "${draft}"`)
    }
    rows.push({ n: i + 1, text: m.text, expect: m.expect ?? '?', got, draft, ok: got === m.expect })
  })
  const labels = [...new Set([...rows.map((r) => r.expect), ...rows.map((r) => r.got)])].sort()
  const perClass = labels.map((label) => {
    const support = rows.filter((r) => r.expect === label).length
    const predicted = rows.filter((r) => r.got === label).length
    const correct = rows.filter((r) => r.got === label && r.expect === label).length
    return { label, support, predicted, correct, precision: predicted ? round(correct / predicted) : 0, recall: support ? round(correct / support) : 0 }
  })
  const predicted = rows.filter((r) => auto(r.got)).length
  const labelled = rows.filter((r) => auto(r.expect)).length
  const correct = rows.filter((r) => auto(r.got) && r.got === r.expect).length
  const exact = rows.filter((r) => r.ok).length
  return {
    messages: rows.length,
    exact,
    accuracy: round(exact / rows.length),
    matching: { predicted, labelled, correct, precision: predicted ? round(correct / predicted) : 0, recall: labelled ? round(correct / labelled) : 0 },
    silentlyDropped: rows.filter((r) => r.got === 'ack' && r.expect !== 'ack').length,
    wrongDrafts: rows.filter((r) => auto(r.got) && !auto(r.expect)).length,
    inventedNumbers: invented,
    perClass,
    rows,
  }
}
