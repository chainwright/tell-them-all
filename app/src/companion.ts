// The phone side of the plugin: a small settings page inside the Even app.
// Pairing works by typing the server address and pairing key here (Google sign-in does not work in the WebView).
import { api, loadSettings, saveSettings } from './api.ts'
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
      <form id="track">
        <label>Tracking numbers, one per line: name (or @username) and number
          <textarea id="tracking" rows="5" placeholder="Tom RR123456785UA&#10;Олена 20450012345678"></textarea></label>
        <button type="submit">Add to orders</button>
        <p id="track-result" class="note"></p>
      </form>
      <p class="note">You can also send these lines to your shop bot in Telegram.
      The "shipped" message then carries each customer's own number.</p>
      <p class="note">The glasses show one waiting chat at a time. Nothing is sent without a tap on the glasses.
      The server keeps chat messages only to build your order list; customers can reply STOP.</p>
    </main>`
  const serverBox = document.getElementById('server') as HTMLInputElement
  serverBox.value = s.server
  // The store build may only talk to the origin in its whitelist: the address is fixed there.
  if (import.meta.env.PROD) serverBox.readOnly = true
  ;(document.getElementById('key') as HTMLInputElement).value = s.key
  statusEl = document.getElementById('status')
  document.getElementById('pair')?.addEventListener('submit', (e) => {
    e.preventDefault()
    saveSettings({
      server: import.meta.env.PROD ? (import.meta.env.VITE_API_BASE as string) : (document.getElementById('server') as HTMLInputElement).value.trim(),
      key: (document.getElementById('key') as HTMLInputElement).value.trim(),
    })
    onSaved()
  })
  document.getElementById('track')?.addEventListener('submit', (e) => {
    e.preventDefault()
    const box = document.getElementById('tracking') as HTMLTextAreaElement
    const out = document.getElementById('track-result')
    if (!box.value.trim() || !out) return
    out.textContent = 'Adding…'
    api
      .tracking(loadSettings(), box.value)
      .then((r) => {
        out.textContent = r.summary
        onSaved()
      })
      .catch(() => (out.textContent = 'Could not reach your shop server.'))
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
