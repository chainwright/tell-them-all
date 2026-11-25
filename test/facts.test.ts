import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseFact, nameForms } from '../server/facts.ts'
import { loadCatalogue } from '../server/orders.ts'

const catalogue = loadCatalogue(new URL('../fixtures/catalogue.demo.json', import.meta.url).pathname)
const customers = [
  { chatId: 1, name: 'Anna' },
  { chatId: 2, name: 'Jonas' },
  { chatId: 3, name: 'Lena' },
  { chatId: 4, name: 'Олег' },
  { chatId: 5, name: 'Марія' },
]
const p = (s: string) => parseFact(s, { catalogue, customers })

test('shipped: the phrase, what whisper sometimes hears, and Ukrainian', () => {
  for (const s of ['batch shipped', 'Batch shipped.', 'Bats shipped.', 'all orders went out today', 'Партію відправлено']) {
    assert.equal(p(s)?.kind, 'shipped', s)
  }
  assert.deepEqual(p('batch shipped')?.only, [])
})

test('shipped with names: only these, or everyone except', () => {
  assert.deepEqual(p("Anna's and Jonas's orders shipped")?.only, [1, 2])
  const ex = p('Everything shipped except Lena.')
  assert.deepEqual([ex?.only, ex?.except], [[], [3]])
  // Cyrillic names said in English.
  assert.deepEqual(p('Oleg and Maria shipped')?.only, [4, 5])
  assert.ok(nameForms('Марія').includes('maria'))
})

test('delay: when, and the reason only if she said it', () => {
  const d = p('The kiln broke. Order ship Monday.')
  assert.equal(d?.kind, 'delay')
  assert.equal(d?.when, 'Monday')
  assert.equal(d?.reason, 'the kiln broke')
  const plain = p('orders ship Monday')
  assert.equal(plain?.when, 'Monday')
  assert.equal(plain?.reason, undefined)
  assert.equal(p('shipping is delayed until next week')?.when, 'next week')
})

test('sold out, back in stock, pickup closed', () => {
  assert.deepEqual([p('Blue mugs sold out.')?.kind, p('Blue mugs sold out.')?.item], ['sold_out', 'blue mug'])
  const back = p('green vase back in stock, 4 left')
  assert.deepEqual([back?.kind, back?.item, back?.count], ['back', 'green vase', 4])
  assert.equal(p('pickup is closed today')?.kind, 'pickup_closed')
})

test('not a fact: no guess', () => {
  for (const s of ['', 'hello there', 'sold out', 'how much is shipping to Germany', 'thanks']) assert.equal(p(s), null, s)
})

// 25 Nov 2026 (video): whisper writes numbers as words, so "four left" by voice lost the count
// and everyone who asked was told instead of the first four.
test('back in stock: a count said as a word is the same as digits (en, uk, ru)', () => {
  for (const [s, n] of [
    ['blue mugs are back in stock, four left', 4], ['Blue mugs back. Four left.', 4], ['green vase back in stock, twelve left', 12],
    ['зелена ваза знову є, залишилось чотири', 4], ['зелёная ваза снова есть, осталось три', 3],
  ] as const) {
    const f = p(s)
    assert.equal(f?.kind, 'back', s)
    assert.equal(f?.count, n, s)
  }
})
