import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { WhisperCppTranscriber, chunkPcm, pcmToWav, wavToPcm } from '../server/voice/transcriber.ts'
import { parseFact, sttPrompt } from '../server/facts.ts'
import { loadCatalogue } from '../server/orders.ts'

const root = new URL('..', import.meta.url).pathname
const fx = (p: string) => `${root}fixtures/${p}`
const bin = process.env.WHISPER_CLI ?? `${root}vendor/whisper/bin/whisper-cli`
const model = process.env.WHISPER_MODEL ?? `${root}vendor/whisper/models/ggml-small-q5_1.bin`
const haveWhisper = existsSync(bin) && existsSync(model)

test('WAV <-> PCM round trip and 100 ms chunks of 3200 bytes', () => {
  const pcm = wavToPcm(readFileSync(fx('voice/batch_shipped.wav')))
  assert.ok(pcm.length > 16000)
  assert.deepEqual(wavToPcm(pcmToWav(pcm)), pcm)
  const chunks = chunkPcm(pcm)
  assert.equal(chunks[0].length, 3200)
  assert.equal(Buffer.concat(chunks).length, pcm.length)
})

// Runs only where whisper.cpp is built (README "Voice"); skipped elsewhere.
test('whisper.cpp hears the fixture phrases and the parser maps them to facts', { skip: !haveWhisper && 'whisper.cpp not built' }, async () => {
  const catalogue = loadCatalogue(fx('catalogue.demo.json'))
  const customers = [{ chatId: 7209, name: 'Lena' }, { chatId: 7201, name: 'Anna' }]
  const stt = new WhisperCppTranscriber({ bin, model })
  const prompt = sttPrompt(catalogue, customers)
  const cases: Array<[string, string, Record<string, unknown>]> = [
    ['batch_shipped.wav', 'shipped', {}],
    ['batch_shipped_daniel.wav', 'shipped', {}],
    ['ship_monday.wav', 'delay', { when: 'Monday', reason: 'the kiln broke' }],
    ['sold_out.wav', 'sold_out', { item: 'blue mug' }],
    ['shipped_except_lena.wav', 'shipped', { except: [7209] }],
  ]
  for (const [file, kind, more] of cases) {
    const t0 = performance.now()
    const heard = await stt.transcribe(wavToPcm(readFileSync(fx(`voice/${file}`))), { language: 'en', prompt })
    const ms = Math.round(performance.now() - t0)
    const fact = parseFact(heard, { catalogue, customers })
    console.log(`  ${file}: "${heard}" -> ${fact?.kind ?? 'none'} (${ms} ms)`)
    assert.equal(fact?.kind, kind, `${file}: heard "${heard}"`)
    for (const [k, v] of Object.entries(more)) assert.deepEqual((fact as unknown as Record<string, unknown>)[k], v, `${file} ${k}`)
  }
})
