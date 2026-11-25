// Orders check in the simulator: the week of fixture chats -> add-order card on the glasses
// -> swipe to "Add order", one tap: the order is added and the confirmation sent (fake Bot API). Exit 0 = green.
import * as L from './simlib.ts'
import { loadCatalogue, makeOrderDetector } from '../server/orders.ts'

const fails: string[] = []
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) fails.push(name)
}

try {
  const detectOrder = makeOrderDetector(loadCatalogue(`${L.ROOT}fixtures/catalogue.demo.json`))
  const be = await L.startBackend(['fixtures/day2_orders.json'], { detectOrder, botUsername: 'demo_shop_bot' })
  await L.startVite()
  await L.startSimulator('/?reset=1')
  await L.waitLog('screen=inbox', 20000)
  await L.sleep(900)
  L.savePng(await L.screenshot(), 'docs/probes/day2-01-inbox.png')
  let m = L.lastId()
  await L.input('click')
  await L.waitLog('screen=card', 5000, m)
  await L.sleep(700)
  L.savePng(await L.screenshot(), 'docs/probes/day2-02-add-order-card.png')
  // Long confirmation: tap through its pages; on the last one row 1 is "Later", row 2 adds the order
  // (Anna says she paid, so row 2 is "Add order, paid · tell Anna"). Then the 5 s window.
  m = L.lastId()
  await L.toLastPage()
  await L.sleep(400)
  await L.pickRow(1)
  await L.waitLog(/action add_order card=\d+ ok=true status=scheduled/, 8000, m)
  await L.waitLog(/card \d+ done result=/, 9000, m)
  await L.sleep(700)
  L.savePng(await L.screenshot(), 'docs/probes/day2-03-order-added.png')
  const sent = be.bot.sent
  check('one confirmation sent through the business chat', sent.length === 1 && sent[0].business_connection_id === 'bc-demo-shop', sent[0]?.text)
  check('confirmation carries the deep link (a random token, not the chat id) and STOP', /\?start=[A-Za-z0-9_-]{16}/.test(sent[0]?.text ?? '') && !/7101/.test(sent[0]?.text ?? '') && /STOP/.test(sent[0]?.text ?? ''))
  const orders = (await (await fetch(`${be.base}/api/orders`)).json()) as { orders: Array<{ customer: string; item: string; paid: boolean }>; split: string }
  check('order list has Anna: blue mug, paid', orders.orders.length === 1 && orders.orders[0].item === 'blue mug' && orders.orders[0].paid, orders.split)
  await L.pollConsole()
  const errors = L.consoleSeen.filter((e) => e.level === 'error')
  check('no console errors', errors.length === 0, errors.map((e) => e.message).join(' | ').slice(0, 200))
} catch (err) {
  check('run', false, err instanceof Error ? err.message : String(err))
} finally {
  L.cleanup()
}
console.log(fails.length ? 'sim-orders: FAILED' : 'sim-orders: all green')
process.exit(fails.length ? 1 : 0)
