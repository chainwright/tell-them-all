// `npm run measure`: the hand-labelled messages through the real webhook path.
//  - fixtures/day4_messages.json: 60 messages; the rules were tuned on these (first run kept in the README)
//  - fixtures/day4_heldout.json: 20 messages written after the tuning, never tuned on
// Prints every miss and the scores, and writes docs/probes/day4-matching.json.
import { writeFileSync } from 'node:fs'
import { measure, type Report } from './matchlib.ts'

function print(name: string, r: Report): void {
  console.log(`== ${name}`)
  for (const row of r.rows.filter((x) => !x.ok)) console.log(`MISS #${row.n}  expected ${row.expect}, got ${row.got}  "${row.text}"`)
  console.log('class                 support  predicted  correct  precision  recall')
  for (const c of r.perClass) {
    console.log(`${c.label.padEnd(22)}${String(c.support).padStart(7)}${String(c.predicted).padStart(11)}${String(c.correct).padStart(9)}${c.precision.toFixed(2).padStart(11)}${c.recall.toFixed(2).padStart(8)}`)
  }
  console.log(`exact outcome: ${r.exact}/${r.messages} (${(r.accuracy * 100).toFixed(1)}%)`)
  console.log(`matched from her list (answer, ask-again, order): precision ${r.matching.correct}/${r.matching.predicted} = ${r.matching.precision.toFixed(2)}, recall ${r.matching.correct}/${r.matching.labelled} = ${r.matching.recall.toFixed(2)}`)
  console.log(`needed her but got an automatic draft: ${r.wrongDrafts} · needed her but got no card: ${r.silentlyDropped} · invented numbers: ${r.inventedNumbers.length}`)
  console.log('')
}

const main = await measure('fixtures/day4_messages.json')
const held = await measure('fixtures/day4_heldout.json')
print('day4_messages.json (60, tuned on)', main)
print('day4_heldout.json (20, held out)', held)
const strip = ({ rows, ...s }: Report) => ({ ...s, misses: rows.filter((x) => !x.ok) })
writeFileSync(
  new URL('../docs/probes/day4-matching.json', import.meta.url),
  JSON.stringify({ date: new Date().toISOString(), messages60: strip(main), heldout20: strip(held) }, null, 1) + '\n',
)
