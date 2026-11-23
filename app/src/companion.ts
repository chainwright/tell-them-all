// The phone side of the plugin: a small settings page inside the Even app.
// Pairing works by typing the server address and pairing key here (Google sign-in does not work in the WebView).
import { loadSettings, saveSettings } from './api.ts'
import type { State } from './screens.ts'

let statusEl: HTMLElement | null = null

export function initCompanion(onSaved: () => void): void {
  const root = document.getElementById('app')
  if (!root) return
  const s = loadSettings()
  root.innerHTML = `
    <main>
      <h1>Tell-them-all</h1>
      <p id="status">Starting…</p>
      <form id="pair">
        <label>Shop server <input id="server" type="url" autocomplete="off" required></label>
        <label>Pairing key <input id="key" type="password" autocomplete="off"></label>
        <button type="submit">Save</button>
      </form>
      <p class="note">The glasses show one waiting chat at a time. Nothing is sent without a tap on the glasses.
      The server keeps chat messages only to build your order list; customers can reply STOP.</p>
    </main>`
  ;(document.getElementById('server') as HTMLInputElement).value = s.server
  ;(document.getElementById('key') as HTMLInputElement).value = s.key
  statusEl = document.getElementById('status')
  document.getElementById('pair')?.addEventListener('submit', (e) => {
    e.preventDefault()
    saveSettings({
      server: (document.getElementById('server') as HTMLInputElement).value.trim(),
      key: (document.getElementById('key') as HTMLInputElement).value.trim(),
    })
    onSaved()
  })
}

export function setCompanionStatus(state: State): void {
  if (!statusEl) return
  const s = state.screen
  statusEl.textContent =
    s.name === 'setup'
      ? { connecting: 'Connecting…', no_server: 'Server not reachable.', not_paired: 'Wrong or missing pairing key.', no_shop: 'Connected. No Telegram shop linked yet.' }[s.reason]
      : `Connected · ${state.cards.length} waiting`
}
