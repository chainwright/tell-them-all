// `npm run manifest`: writes the backend origin from tta.config.json into app/app.json
// (network whitelist). Exit 1 if the origin is not a full HTTPS origin.
import { readFileSync, writeFileSync } from 'node:fs'
import { loadOrigins } from '../shared/origin.ts'

const root = new URL('..', import.meta.url).pathname
const o = loadOrigins(`${root}tta.config.json`)
const path = `${root}app/app.json`
const m = JSON.parse(readFileSync(path, 'utf8')) as { permissions: Array<{ name: string; whitelist?: string[] }> }
const net = m.permissions.find((p) => p.name === 'network')
if (!net) throw new Error('app.json has no network permission')
net.whitelist = [o.backendOrigin]
writeFileSync(path, JSON.stringify(m, null, 2) + '\n')
console.log(`app/app.json whitelist: ${o.backendOrigin}`)
