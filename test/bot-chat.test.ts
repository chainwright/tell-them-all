// 25 Nov 2026 (video work): a customer who writes in the shop-bot chat (outside the seller's own chat,
// e.g. after the bot's back-in-stock note) got no card: the message was stored and ignored.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handleUpdate } from '../server/ingest.ts'
import { loadCatalogue } from '../server/orders.ts'
import { loadShop, makeAnswerer } from '../server/answers.ts'
import { openDb } from '../server/db.ts'
import { listInbox } from '../server/cards.ts'

const fx = (p: string) => new URL(`../fixtures/${p}`, import.meta.url).pathname
const catalogue = loadCatalogue(fx('catalogue.demo.json'))
const answer = makeAnswerer(loadShop(fx('shop.demo.json'), catalogue))
const now = Math.floor(Date.now() / 1000)
const msg = (id: number, text: string) => ({
  update_id: id,
  message: { message_id: id, date: now, chat: { id: 7777, type: 'private' as const, first_name: 'Mila' }, from: { id: 7777, first_name: 'Mila' }, text },
})

test('a customer question in the shop-bot chat becomes a card, like one in the seller chat', () => {
  const db = openDb(':memory:')
  const opts = { answer, catalogue, botUsername: 'demo_shop_bot' }
  handleUpdate(db, msg(1, '/start'), opts)
  const r = handleUpdate(db, msg(2, 'Is the blue mug still available?'), opts)
  assert.notEqual(r.kind, 'ignored')
  const card = listInbox(db).find((c) => c.chatId === 7777)
  assert.ok(card, 'a card for Mila')
  assert.equal(card.customer, 'Mila')
  assert.match(card.quote, /blue mug/)
})

test('"thanks" in the bot chat makes no card, and STOP there still opts out', () => {
  const db = openDb(':memory:')
  const opts = { answer, catalogue, botUsername: 'demo_shop_bot' }
  handleUpdate(db, msg(1, '/start'), opts)
  handleUpdate(db, msg(2, 'thanks!'), opts)
  assert.equal(listInbox(db).filter((c) => c.chatId === 7777).length, 0)
  assert.equal(handleUpdate(db, msg(3, 'STOP'), opts).kind, 'stop')
})
