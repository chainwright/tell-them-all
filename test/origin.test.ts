// Store build: the glasses app talks to one real HTTPS origin, taken from config; local dev
// keeps 127.0.0.1. The manifest, the app build and the server all read the same config.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { backendFor, checkOrigin, loadOrigins } from '../shared/origin.ts'
import { checkPublicUrl } from '../server/config.ts'

const root = new URL('..', import.meta.url).pathname
const manifest = JSON.parse(readFileSync(`${root}app/app.json`, 'utf8')) as { permissions: Array<{ name: string; desc: string; whitelist?: string[] }> }

test('config: one full HTTPS origin for the store build, 127.0.0.1 for local dev', () => {
  const o = loadOrigins(`${root}tta.config.json`)
  assert.equal(checkOrigin(o.backendOrigin), null)
  assert.match(o.backendOrigin, /^https:\/\/[a-z0-9.-]+$/)
  assert.equal(o.devBackendOrigin, 'http://127.0.0.1:8787')
  assert.equal(backendFor('production', o), o.backendOrigin)
  assert.equal(backendFor('development', o), o.devBackendOrigin)
})

test('the manifest whitelists exactly that origin, and the mic text says what the mic is for', () => {
  const o = loadOrigins(`${root}tta.config.json`)
  const net = manifest.permissions.find((p) => p.name === 'network')!
  assert.deepEqual(net.whitelist, [o.backendOrigin])
  const mic = manifest.permissions.find((p) => p.name === 'g2-microphone')!
  assert.match(mic.desc, /update/)
  assert.match(mic.desc, /reply/)
  assert.match(mic.desc, /tap|hold/i)
})

test('origins: no wildcards, no paths, no plain http outside localhost', () => {
  assert.equal(checkOrigin('https://shop.example.com'), null)
  assert.match(checkOrigin('http://shop.example.com') ?? '', /https/)
  assert.match(checkOrigin('https://*.example.com') ?? '', /wildcard/)
  assert.match(checkOrigin('https://shop.example.com/api') ?? '', /path/)
  assert.equal(checkOrigin('http://127.0.0.1:8787', { allowLocal: true }), null)
})

test('server: with a real bot token, PUBLIC_URL must be the HTTPS origin', () => {
  assert.equal(checkPublicUrl('https://shop.example.com', true), null)
  assert.match(checkPublicUrl(undefined, true) ?? '', /PUBLIC_URL/)
  assert.match(checkPublicUrl('http://shop.example.com', true) ?? '', /https/)
  assert.equal(checkPublicUrl(undefined, false), null, 'fake Telegram / local dev needs none')
})
