// `npm run demo`: everything local, no Telegram credentials needed.
// Starts the server with the fake Bot API and the fixture chats, the glasses app, and the simulator.
// Use the simulator buttons (Click / Double Click / Long Press). Messages the fake bot "sends" are printed here.
import * as L from './simlib.ts'

const fixtures = process.argv.slice(2).length ? process.argv.slice(2) : ['fixtures/day1_echo.json']
const be = await L.startBackend(fixtures)
await L.startVite()
await L.startSimulator('/?reset=1')
console.log(`Demo running. Server ${be.base} (fake Telegram), app http://127.0.0.1:${L.VITE_PORT}`)
console.log('In the simulator: Click opens a chat, Click on "Send to …" sends, Double Click goes back. Ctrl+C to stop.')
let seen = 0
setInterval(() => {
  for (; seen < be.bot.sent.length; seen++) {
    const m = be.bot.sent[seen]
    console.log(`[fake telegram] -> chat ${m.chat_id}${m.business_connection_id ? ' (business chat)' : ' (shop bot)'}: ${m.text}`)
  }
}, 500)
