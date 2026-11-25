import {
  waitForEvenAppBridge,
  TextContainerProperty,
  ListContainerProperty,
  ListItemContainerProperty,
  MenuContainerProperty,
  MenuItemProperty,
  CreateStartUpPageContainer,
  RebuildPageContainer,
  TextContainerUpgrade,
  OsEventTypeList,
  AudioInputSource,
  type EvenAppBridge,
  type EvenHubEvent,
} from '@evenrealities/even_hub_sdk'
import { reduce, view, withCards, MAX_ROWS, ROW_PX, LINE_PX, PAD, W, H, type Effect, type Input, type State, type View } from './screens.ts'
import { api, ApiError, loadSettings, voiceTransport } from './api.ts'
import { VoiceUplink, toBytes } from './voice.ts'
import { initCompanion, setCompanionStatus } from './companion.ts'
import { runProbe } from './probe.ts'
import type { ActionRequest, ActionResponse, FanoutActionRequest } from '../../shared/types.ts'

const STATE_KEY = 'tta.state.v1'
const PENDING_KEY = 'tta.pending.v1'
const POLL_MS = 5000
const WATCH_MS = 600
const log = (msg: string) => console.log(`[tta] ${msg}`)
// `?mic=feed`: the automated simulator check feeds recorded PCM to the server itself,
// because the simulator on a Mac without an input device cannot open a microphone.
const MIC_FEED = new URLSearchParams(location.search).get('mic') === 'feed'
const uplink = new VoiceUplink(voiceTransport)

// ---- persisted state (survives WebView reloads and phone-lock kills) ----
// `?reset=1` starts clean (used by the automated checks).
if (new URLSearchParams(location.search).get('reset') === '1') {
  try {
    localStorage.removeItem(STATE_KEY)
    localStorage.removeItem(PENDING_KEY)
  } catch {
    /* ignore */
  }
}

function loadState(): State {
  try {
    const raw = localStorage.getItem(STATE_KEY)
    if (raw) {
      const s = JSON.parse(raw) as State
      // Transient screens are not restored as-is.
      if (s.screen.name === 'edit') s.screen = { ...s.screen, listening: false, thinking: false }
      if (s.screen.name === 'say') s.screen = { name: 'inbox' }
      if (s.screen.name === 'result') s.screen = { name: 'inbox' }
      if (s.screen.name === 'setup') s.screen = { name: 'setup', reason: 'connecting' }
      return s
    }
  } catch {
    /* fall through */
  }
  return { screen: { name: 'setup', reason: 'connecting' }, cards: [], shopConnected: false }
}
function saveState(s: State): void {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(s))
  } catch {
    /* ignore */
  }
}

let state = loadState()
let bridge: EvenAppBridge
let shown: View | null = null
let created = false
let resultTimer: ReturnType<typeof setTimeout> | undefined

// ---- drawing ----
/**
 * One text container per block (each with its own brightness), stacked top down, sized by line
 * count. The action list goes under the text: right below a short header, or at the bottom.
 * At most MAX_ROWS rows are drawn, so a row is never half cut.
 */
function containersFor(v: View): { textObject: TextContainerProperty[]; listObject?: ListContainerProperty[]; total: number } {
  const hasList = v.layout === 'textlist' && Boolean(v.items?.length)
  const rows = hasList ? Math.min(v.items!.length, MAX_ROWS) : 0
  const listH = hasList ? rows * ROW_PX + 12 : 0
  const textLines = v.blocks.reduce((n, b) => n + b.lines, 0)
  // Under a short text the list follows right after it. Every block after the first is 2 px taller
  // than its lines (see below), so that slack is part of the text's height: without it the list
  // would start on top of the last line.
  const textH = textLines * LINE_PX + 2 * PAD + 2 * Math.max(0, v.blocks.length - 1)
  const textArea = hasList && v.listUnderText ? Math.min(H - listH, textH) : H - listH
  const textObject: TextContainerProperty[] = []
  let y = 0
  v.blocks.forEach((b, i) => {
    const last = i === v.blocks.length - 1
    // Each block is exactly as tall as its lines (plus padding), so it never has anything to scroll;
    // the last one takes the rest of the text area.
    // Only the first block has padding (top and left); the others line up under it with a 2 px slack.
    const first = i === 0
    const own = b.lines * LINE_PX + (first ? 2 * PAD : 2)
    const h = last ? Math.max(own, textArea - y) : own
    textObject.push(
      new TextContainerProperty({
        xPosition: first ? 0 : PAD, yPosition: y, width: first ? W : W - 2 * PAD, height: h,
        borderWidth: 0, borderColor: 0, paddingLength: first ? PAD : 0,
        containerID: i + 1, containerName: `t${i + 1}`, content: b.text,
        // Text pages take the swipes on their last block; with a list, the list holds event capture.
        isEventCapture: !hasList && last ? 1 : 0,
        textColor: b.color,
      }),
    )
    y += h
  })
  if (!hasList) return { total: textObject.length, textObject }
  return {
    total: textObject.length + 1,
    textObject,
    listObject: [
      new ListContainerProperty({
        xPosition: 0, yPosition: textArea, width: W, height: listH,
        borderWidth: 1, borderColor: 8, borderRadius: 4, paddingLength: 4,
        containerID: textObject.length + 1, containerName: 'actions', isEventCapture: 1,
        itemContainer: new ListItemContainerProperty({
          itemCount: v.items!.length, itemWidth: 0, isItemSelectBorderEn: 1, itemName: v.items!,
        }),
      }),
    ],
  }
}

/** Same containers (count, sizes, colours, items, menu): the text can be upgraded in place. */
function shape(v: View): string {
  return JSON.stringify([v.layout, v.items ?? [], v.menu, v.listUnderText ?? false, v.blocks.map((b) => [b.lines, b.color])])
}

async function draw(): Promise<void> {
  const v = view(state)
  if (created && shown && shape(shown) === shape(v)) {
    for (const [i, b] of v.blocks.entries()) {
      if (shown.blocks[i]?.text !== b.text) {
        await bridge.textContainerUpgrade(new TextContainerUpgrade({ containerID: i + 1, containerName: `t${i + 1}`, content: b.text }))
      }
    }
  } else {
    const c = containersFor(v)
    const menuObject = v.menu.length
      ? new MenuContainerProperty({ menuItems: v.menu.map((m) => new MenuItemProperty(m)) })
      : undefined
    if (!created) {
      const r = await bridge.createStartUpPageContainer(
        new CreateStartUpPageContainer({ containerTotalNum: c.total, textObject: c.textObject, listObject: c.listObject, menuObject }),
      )
      created = r === 0
      if (!created) console.error(`[tta] createStartUpPageContainer failed: ${r}`)
    } else {
      const ok = await bridge.rebuildPageContainer(
        new RebuildPageContainer({ containerTotalNum: c.total, textObject: c.textObject, listObject: c.listObject, menuObject }),
      )
      if (!ok) console.warn(`[tta] rebuildPageContainer returned false (screen=${state.screen.name})`)
    }
  }
  shown = v
  saveState(state)
  const sc = state.screen
  const fo = 'id' in sc ? state.fanouts?.find((f) => f.id === sc.id) : undefined
  const extra = [
    'cardId' in sc ? `card=${sc.cardId}` : '',
    'id' in sc ? `fanout=${sc.id} status=${fo?.status ?? '?'}` : '',
    sc.name === 'preview' ? `idx=${sc.index}` : '',
    'page' in sc && sc.page ? `page=${sc.page}` : '',
    v.pages ? `pages=${v.pages.at + 1}/${v.pages.of}` : '',
  ].filter(Boolean)
  log(`screen=${sc.name}${extra.length ? ` ${extra.join(' ')}` : ''}`)
  // A final result goes back to the list by itself after a moment.
  if (sc.name === 'result' && !sc.wait) {
    clearTimeout(resultTimer)
    resultTimer = setTimeout(() => void handle({ type: 'timeout' }), 2500)
  }
  setCompanionStatus(state)
}

// ---- effects ----
let refreshing = false
async function refresh(): Promise<void> {
  if (refreshing) return
  refreshing = true
  try {
    const inbox = await api.inbox(loadSettings())
    state = withCards(state, inbox.cards, inbox.shopConnected, inbox.fanouts ?? [])
    await draw()
  } catch (err) {
    const reason = err instanceof ApiError && err.status === 401 ? 'not_paired' : 'no_server'
    // Keep showing cached cards if we have them; only fall back to setup when there is nothing to show.
    if (state.screen.name === 'setup' || state.cards.length === 0) {
      state = { ...state, screen: { name: 'setup', reason } }
      await draw()
    }
    log(`refresh failed: ${reason}`)
  } finally {
    refreshing = false
  }
}

function newActionId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

type Pending = { cardId: number; req: ActionRequest } | { fanoutId: number; freq: FanoutActionRequest }

function savePending(p: Pending): void {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(p))
  } catch {
    /* ignore */
  }
}
function clearPending(): void {
  try {
    localStorage.removeItem(PENDING_KEY)
  } catch {
    /* ignore */
  }
}

/** One fan-out action. Send is saved first, so a reload retries it with the same id (applied once). */
async function fanoutAct(id: number, freq: FanoutActionRequest): Promise<void> {
  if (freq.action === 'send') savePending({ fanoutId: id, freq })
  try {
    const r = await api.fanoutAct(loadSettings(), id, freq)
    if (freq.action === 'send') clearPending()
    log(`fanout ${freq.action} id=${id} ok=${r.ok} ${r.message}`)
    if (r.fanout) await handle({ type: 'fanout', fanout: r.fanout, at: Date.now(), ...(r.stale ? { stale: r.message } : {}) })
  } catch {
    log(`fanout ${freq.action} id=${id} failed: no connection`)
  }
}

const watching = new Set<number>()
/** Polls one update while its screen is up: countdown, progress, result. */
async function watch(id: number): Promise<void> {
  if (watching.has(id)) return
  watching.add(id)
  try {
    let lastFetch = 0
    for (;;) {
      const sc = state.screen
      if (sc.name !== 'sending' || sc.id !== id) return
      if (Date.now() - lastFetch >= WATCH_MS) {
        lastFetch = Date.now()
        try {
          const f = await api.fanout(loadSettings(), id)
          await handle({ type: 'fanout', fanout: f, at: Date.now() })
          if (f.status === 'sent' || f.status === 'cancelled') {
            log(`fanout ${id} ${f.status} sent=${f.recipients.filter((r) => r.status === 'sent').length} sendMs=${f.sendMs ?? '-'}`)
            return
          }
        } catch {
          /* server unreachable for a moment: keep showing the last state */
        }
      } else await handle({ type: 'tick' })
      await new Promise((r) => setTimeout(r, 250))
    }
  } finally {
    watching.delete(id)
  }
}

async function act(cardId: number, req: ActionRequest): Promise<void> {
  // Saved first: if the WebView dies mid-request, the same id is retried on next start
  // (the server applies it once, and never sends the same approved message twice).
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ cardId, req }))
  } catch {
    /* ignore */
  }
  let res: ActionResponse
  try {
    res = await api.act(loadSettings(), cardId, req)
    try {
      localStorage.removeItem(PENDING_KEY)
    } catch {
      /* ignore */
    }
  } catch {
    res = { ok: false, message: 'No connection. Will retry when the app is back.' }
  }
  log(`action ${req.action} card=${cardId} ok=${res.ok}${res.stale ? ' stale' : ''}${res.card ? ` status=${res.card.status}` : ''}`)
  await handle({ type: 'acted', cardId, res, at: Date.now() })
}

const watchingCards = new Set<number>()
/** Polls one card through its cancel window until it is sent or cancelled. */
async function watchCard(id: number): Promise<void> {
  if (watchingCards.has(id)) return
  watchingCards.add(id)
  try {
    let lastFetch = 0
    for (;;) {
      const sc = state.screen
      if (sc.name !== 'countdown' || sc.cardId !== id) return
      if (Date.now() - lastFetch >= WATCH_MS) {
        lastFetch = Date.now()
        try {
          const c = await api.card(loadSettings(), id)
          await handle({ type: 'card', card: c, at: Date.now() })
          if (c.status !== 'scheduled' && c.status !== 'sending') {
            log(`card ${id} ${c.status} result="${c.result ?? ''}"`)
            return
          }
        } catch {
          /* server unreachable for a moment: keep showing the last state */
        }
      } else await handle({ type: 'tick' })
      await new Promise((r) => setTimeout(r, 250))
    }
  } finally {
    watchingCards.delete(id)
  }
}

async function retryPending(): Promise<void> {
  try {
    const raw = localStorage.getItem(PENDING_KEY)
    if (!raw) return
    const p = JSON.parse(raw) as Pending
    if ('fanoutId' in p) {
      log(`retrying pending fanout ${p.freq.action}`)
      await fanoutAct(p.fanoutId, p.freq)
      return
    }
    log(`retrying pending action ${p.req.action}`)
    await act(p.cardId, p.req)
  } catch {
    /* ignore */
  }
}

async function run(effects: Effect[]): Promise<void> {
  for (const e of effects) {
    if (e.type === 'exit') {
      log('exit requested mode=1')
      await bridge.shutDownPageContainer(1) // system exit-confirmation dialog
    }
    else if (e.type === 'refresh') await refresh()
    else if (e.type === 'mic') {
      if (e.on) {
        uplink.begin(newActionId(), e.purpose ?? 'fact', e.cardId)
        const ok = await bridge.audioControl(true, AudioInputSource.Glasses)
        log(`mic on ok=${ok} purpose=${e.purpose ?? 'fact'}${MIC_FEED ? ' (test feed)' : ''}`)
        if (!ok && !MIC_FEED) {
          uplink.abort()
          void handle({ type: 'mic_failed' }) // queued after this input; awaiting here would deadlock
        }
      } else {
        const ok = await bridge.audioControl(false)
        log(`mic off ok=${ok}${e.discard ? ' discard' : ''}`)
        if (e.discard) uplink.abort()
        else {
          // Speech-to-text takes a moment; don't hold up other input (double tap) meanwhile.
          void uplink.finish().then((res) => {
            log(`heard ok=${res.ok} seconds=${res.seconds.toFixed(1)} stt=${res.sttMs}ms fanout=${res.fanout?.id ?? '-'} text="${res.transcript}"`)
            return handle({ type: 'heard', res })
          })
        }
      }
    } else if (e.type === 'act') void act(e.cardId, { action: e.action, clientActionId: newActionId(), text: e.text, shown: e.shown, ...(e.paid !== undefined ? { paid: e.paid } : {}) })
    else if (e.type === 'fanout_act') void fanoutAct(e.id, { action: e.action, clientActionId: newActionId(), chatId: e.chatId, shown: e.shown })
    else if (e.type === 'watch') void watch(e.id)
    else if (e.type === 'watch_card') void watchCard(e.id)
  }
}

let queue = Promise.resolve()
function handle(input: Input): Promise<void> {
  queue = queue.then(async () => {
    const r = reduce(state, input)
    const changed = r.state !== state
    state = r.state
    if (changed) await draw()
    await run(r.effects)
  })
  return queue
}

// ---- input ----
// CLICK_EVENT is 0 and protobuf drops zero values, so a tap can arrive with no eventType.
function typeOf(envelope?: { eventType?: OsEventTypeList }): OsEventTypeList | null {
  if (!envelope) return null
  return envelope.eventType ?? OsEventTypeList.CLICK_EVENT
}

let lastTapAt = 0
let audioMsPending = 0
let audioFlushAt = 0

function onEvent(event: EvenHubEvent): void {
  if (event.menuItemClickEvent?.itemID !== undefined) {
    log(`menu item=${event.menuItemClickEvent.itemID}`)
    void handle({ type: 'menu', id: event.menuItemClickEvent.itemID })
    return
  }
  if (event.audioEvent) {
    const pcm = toBytes(event.audioEvent.audioPcm)
    if (uplink.active) uplink.push(pcm)
    const bytes = pcm.length
    audioMsPending += bytes / 32 // 16 kHz * 2 bytes = 32 bytes per ms
    if (Date.now() - audioFlushAt > 300) {
      const ms = audioMsPending
      audioMsPending = 0
      audioFlushAt = Date.now()
      log(`audio pcm bytes=${bytes} role=${event.audioEvent.speakerRole ?? 'n/a'}`)
      void handle({ type: 'audio', ms })
    }
    return
  }
  const sys = typeOf(event.sysEvent)
  if (sys === OsEventTypeList.LONG_PRESS_EVENT) return void handle({ type: 'long' }).then(() => log('long_press'))
  if (sys === OsEventTypeList.LONG_PRESS_RELEASE_EVENT) return void handle({ type: 'long_release' }).then(() => log('long_press_release'))
  if (sys === OsEventTypeList.SYSTEM_EXIT_EVENT || sys === OsEventTypeList.ABNORMAL_EXIT_EVENT) {
    log('exit')
    return
  }
  if (sys === OsEventTypeList.FOREGROUND_ENTER_EVENT || sys === OsEventTypeList.FOREGROUND_EXIT_EVENT) return

  const list = typeOf(event.listEvent)
  const text = typeOf(event.textEvent)
  const types = [sys, list, text]
  if (types.includes(OsEventTypeList.SCROLL_BOTTOM_EVENT) || types.includes(OsEventTypeList.SCROLL_TOP_EVENT)) {
    const dir = types.includes(OsEventTypeList.SCROLL_BOTTOM_EVENT) ? 'down' : 'up'
    log(`scroll ${dir}`)
    void handle({ type: 'scroll', dir })
    return
  }
  if (types.includes(OsEventTypeList.DOUBLE_CLICK_EVENT)) {
    log('double_click')
    void handle({ type: 'double' })
    return
  }
  if (types.includes(OsEventTypeList.CLICK_EVENT)) {
    // Some hosts deliver one tap on two envelopes; take the first.
    if (Date.now() - lastTapAt < 150) return
    lastTapAt = Date.now()
    const le = event.listEvent
    log(`click index=${le?.currentSelectItemIndex ?? '-'} name=${le?.currentSelectItemName ?? '-'}`)
    void handle({ type: 'click', index: le?.currentSelectItemIndex, itemName: le?.currentSelectItemName })
  }
}

// ---- start ----
async function start(): Promise<void> {
  initCompanion(() => void refresh())
  bridge = await waitForEvenAppBridge()
  const probe = new URLSearchParams(location.search).get('probe')
  if (probe && (await runProbe(bridge, probe))) return
  bridge.onEvenHubEvent(onEvent)
  await draw() // first frame right away (cached cards or "Connecting…"), never a black screen
  log(`ready screen=${state.screen.name}`)
  await retryPending()
  await refresh()
  if (state.screen.name === 'sending') void watch(state.screen.id) // reloaded mid-send: pick up where the server is
  if (state.screen.name === 'countdown') void watchCard(state.screen.cardId)
  setInterval(() => {
    if (state.screen.name === 'inbox' || state.screen.name === 'setup') void refresh()
  }, POLL_MS)
}

start().catch((err: unknown) => console.error('[tta] start failed', err))
