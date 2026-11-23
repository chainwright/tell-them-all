// Posts every update in a fixture file to a running fake-mode server: npm run feed -- fixtures/day1_echo.json
import { loadFixture } from '../server/fixtures.ts'

const file = process.argv[2] ?? 'fixtures/day1_echo.json'
const base = process.env.API_BASE ?? 'http://127.0.0.1:8787'
for (const u of loadFixture(file)) {
  const r = await fetch(`${base}/dev/update`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(u) })
  console.log(`update ${u.update_id}: ${r.status} ${await r.text()}`)
}
