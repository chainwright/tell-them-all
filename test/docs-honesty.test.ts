// The texts a judge reads must say what the code and the runs did (round 2, honesty seat: 3 false,
// 17 overstated). Each sentence below was in the repository and was wrong; this keeps them out.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PRIVACY_HTML } from '../server/privacy.ts'
import { PRIVACY_TEXT, LINE } from '../app/src/screens.ts'

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const readme = read('README.md')
const live = read('devlog/LIVE_RUN_2026-11-25.md')
const plan = read('devlog/REAL_BOT_TEST.md')
const probes = read('docs/probes/PROBES.md')

test('the live run is told as it happened: own accounts, simulator, a recorded voice, and the message after STOP', () => {
  assert.doesNotMatch(readme, /One full run through a real Telegram Business account[^.]*passed/)
  for (const [name, text] of [['README', readme], ['LIVE_RUN', live]] as const) {
    assert.match(text, /macOS `say`/, `${name}: the voice was a recorded file`)
    assert.match(text, /simulator/, name)
    assert.match(text, /reached customer B[^.]*after B had said STOP/, `${name}: the message after STOP is disclosed`)
    assert.match(text, /cf64569/, `${name}: and where it was fixed`)
  }
  assert.match(readme, /our own account/)
  assert.doesNotMatch(live, /\| voice → server STT/, 'the log does not call a WAV file "voice"')
})

test('no sentence that the runs or the code contradict', () => {
  assert.doesNotMatch(probes, /The display is never black\./)
  assert.doesNotMatch(readme, /never starts black/)
  assert.match(probes + readme, /blank frame/, 'the blank still of the live run is named')
  assert.doesNotMatch(plan, /This is not fixed yet/, 'the payment-word bug was fixed in e377d01')
  assert.match(plan, /e377d01/)
  assert.doesNotMatch(plan, /pick "all 1-to-1 chats"/, 'connecting every chat would store private chats')
  assert.match(plan, /only the shop's customer chats/)
  for (const [name, text] of [['README', readme], ['privacy page', PRIVACY_HTML]] as const) {
    assert.doesNotMatch(text, /(It is|is) never stored/, `${name}: the audio is a temporary file during speech-to-text`)
    assert.doesNotMatch(text, /never written to the database or sent anywhere/, name)
    assert.match(text, /temporary/, name)
  }
  assert.doesNotMatch(PRIVACY_HTML, /after reading the full text/, 'the server cannot know what was read')
  assert.doesNotMatch(PRIVACY_HTML, /\/start after STOP turns updates back on/)
  assert.doesNotMatch(readme, /nothing goes out without your tap/)
  assert.doesNotMatch(readme, /the seller clears everything from the glasses/, 'a script does, with recorded voice files')
})

test('the README says who it is for without inventing a seller, and its numbers are the ones in the run files', () => {
  assert.match(readme, /We have no named seller/)
  assert.match(readme, /nobody outside our team has used it/)
  const day = JSON.parse(read('docs/probes/day4-day.json')) as { taps: number; messages: number; cards: number; messagesSent: number; dayWallMs: number }
  assert.ok(readme.includes(`${day.taps} simulator inputs`), `README says ${day.taps} inputs`)
  assert.ok(readme.includes(`${day.messages} messages, ${day.cards} cards cleared, ${day.messagesSent} messages sent`))
  assert.ok(readme.includes(`${Math.round(day.dayWallMs / 1000)} s of wall time`))
  // The re-run on a clean clone of cf64569 in round 2, kept next to our own run.
  for (const n of ['1.66-1.69 s', '1.68-1.83 s', '5.05 s', '6.9 s']) assert.ok(readme.includes(n), n)
  const batch = JSON.parse(read('docs/probes/day3-measured.json')) as { sttMs: number[]; sendTapToAllSentMs: number }
  const s2 = (ms: number) => (ms / 1000).toFixed(2)
  assert.ok(readme.includes(`${s2(Math.min(...batch.sttMs))}-${s2(Math.max(...batch.sttMs))} s`), 'speech-to-text of our own run')
  assert.ok(readme.includes(`${s2(batch.sendTapToAllSentMs)} s (5.00 s cancel window`), 'send time of our own run')
})

test('the Privacy page on the glasses says what the server keeps: every message of the connected chats', () => {
  assert.doesNotMatch(PRIVACY_TEXT, /only to build/, 'it keeps every message, not only what the order list needs')
  assert.match(PRIVACY_TEXT.replace(/\n/g, ' '), /keeps every message of the chats you connect/)
  assert.match(PRIVACY_TEXT.replace(/\n/g, ' '), /no automatic deletion yet/)
  assert.match(PRIVACY_TEXT, /STOP/)
  const lines = PRIVACY_TEXT.split('\n')
  assert.ok(lines.length <= 10 && lines.every((l) => l.length <= LINE), 'fits one page of the display')
})
