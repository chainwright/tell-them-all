// The backend origin, from tta.config.json. Used at build time (Vite config, manifest script)
// and by the server and tests: Node only, never imported by the glasses app at run time.
import { readFileSync } from 'node:fs'

export interface Origins {
  backendOrigin: string
  devBackendOrigin: string
}

export function loadOrigins(path: string): Origins {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<Origins>
  if (!raw.backendOrigin || !raw.devBackendOrigin) throw new Error(`${path}: backendOrigin and devBackendOrigin are required`)
  const bad = checkOrigin(raw.backendOrigin) ?? checkOrigin(raw.devBackendOrigin, { allowLocal: true })
  if (bad) throw new Error(`${path}: ${bad}`)
  return { backendOrigin: raw.backendOrigin, devBackendOrigin: raw.devBackendOrigin }
}

/** Even Hub review: full origins only, HTTPS, no wildcards, no paths. null = fine. */
export function checkOrigin(o: string, opts: { allowLocal?: boolean } = {}): string | null {
  if (o.includes('*')) return `${o}: no wildcard origins`
  let u: URL
  try {
    u = new URL(o)
  } catch {
    return `${o}: not a URL`
  }
  if (u.pathname !== '/' || u.search || u.hash || o.endsWith('/')) return `${o}: an origin, no path`
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost'
  if (u.protocol !== 'https:' && !(opts.allowLocal && local && u.protocol === 'http:')) return `${o}: must be https`
  return null
}

/** Store / production build -> the HTTPS origin; dev server and simulator -> 127.0.0.1. */
export function backendFor(mode: string, o: Origins): string {
  return mode === 'production' ? o.backendOrigin : o.devBackendOrigin
}
