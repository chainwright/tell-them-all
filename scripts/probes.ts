// Platform probes in the simulator: Cyrillic card, list selection, long press, mic PCM,
// contextual menu, state after a restart, textColor levels. Writes screenshots and
// docs/probes/probes.json (raw observations). PROBES.md is written by hand from that file.
import { writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import * as L from './simlib.ts'

const out: Record<string, unknown> = { simulator: '0.9.5', sdk: '0.0.16', at: new Date().toISOString() }
const raw = (from: number) =>
  L.consoleSeen.filter((e) => e.id > from && e.level !== 'debug' && !/intercepted/.test(e.message)).map((e) => e.message.slice(0, 240))

async function step(name: string, fn: () => Promise<void>, settle = 900): Promise<string[]> {
  const m = L.lastId()
  await fn()
  await L.sleep(settle)
  await L.pollConsole()
  const lines = raw(m)
  out[name] = lines
  return lines
}

async function main(): Promise<void> {
  await L.startBackend(['fixtures/day1_echo.json'])
  await L.startVite()

  // ---- session 1: product screens ----
  await L.startSimulator('/?reset=1')
  await L.waitLog('screen=inbox', 20000)
  await L.sleep(800)
  L.savePng(await L.screenshot(), 'docs/probes/probe-01-inbox-cyrillic-row.png')

  await step('list_down_then_click', async () => {
    await L.input('down')
    await L.sleep(600)
    await L.input('click')
  })
  const cyr = await L.screenshot()
  L.savePng(cyr, 'docs/probes/probe-02-cyrillic-card.png')
  out.cyrillic_card_lit = L.litPixels(cyr)

  await step('long_press_on_list_page', async () => {
    await L.input('long_press')
    await L.sleep(1200)
    await L.input('long_press_release')
  })

  // Rows on a card: Later / Send / Edit. Edit is the third row; hold to talk there.
  await step('open_edit', async () => {
    await L.input('down')
    await L.sleep(400)
    await L.input('down')
    await L.sleep(600)
    await L.input('click')
  })
  const mic = await step(
    'mic_hold_1500ms',
    async () => {
      await L.input('long_press')
      await L.sleep(1500)
      L.savePng(await L.screenshot(), 'docs/probes/probe-03-edit-listening.png')
      await L.input('long_press_release')
    },
    1200,
  )
  out.mic_audio_event_lines = mic.filter((l) => l.includes('audio pcm')).length
  out.sim_audio_log = L.simOut.join('').split('\n').filter((l) => /audio|microphone|input device/i.test(l)).map((l) => l.slice(0, 200))
  const bin = join(L.ROOT, `node_modules/@evenrealities/sim-${process.platform}-${process.arch}/bin/evenhub-simulator`)
  const dev = spawnSync(bin, ['--list-audio-input-devices'], { encoding: 'utf8' })
  out.audio_input_devices = (dev.stdout + dev.stderr).trim().split('\n')
  L.savePng(await L.screenshot(), 'docs/probes/probe-04-edit-heard.png')

  // Back to the root list, then the OS contextual menu with our two secondary items.
  await step('double_back_twice', async () => {
    await L.input('double_click')
    await L.sleep(700)
    await L.input('double_click')
  })
  const before = await L.screenshot()
  await step('context_menu_open', async () => L.input('context_menu'))
  const menu = await L.screenshot()
  L.savePng(menu, 'docs/probes/probe-05-context-menu.png')
  out.menu_lit_delta = L.litPixels(menu) - L.litPixels(before)
  await step('context_menu_down_click', async () => {
    await L.input('down')
    await L.sleep(500)
    await L.input('click')
  })
  L.savePng(await L.screenshot(), 'docs/probes/probe-06-after-menu-pick.png')

  // ---- session 2: restart without reset; does the screen come back? ----
  await step('go_to_card_before_restart', async () => {
    await L.input('double_click')
    await L.sleep(700)
    await L.input('click')
  })
  await L.stopSimulator()
  L.resetConsoleCursor()
  await L.startSimulator('/')
  const ready = await L.waitLog('[tta] ready', 20000)
  out.restart_ready_line = ready.message
  await L.sleep(800)
  L.savePng(await L.screenshot(), 'docs/probes/probe-07-after-restart.png')
  await L.stopSimulator()

  // ---- session 3: textColor levels ----
  L.resetConsoleCursor()
  await L.startSimulator('/?probe=textcolor')
  await L.waitLog('probe textcolor created', 20000)
  await L.sleep(1000)
  const tc = await L.screenshot()
  L.savePng(tc, 'docs/probes/probe-08-textcolor-levels.png')
  const levels: Record<string, unknown> = {}
  for (let lvl = 0; lvl <= 4; lvl++) {
    const m = L.alphaLevels(tc, { x: 0, y: lvl * 56, w: 576, h: 56 })
    const top = [...m.entries()].sort((a, b) => b[1] - a[1])[0]
    levels[`textColor${lvl}`] = { lit: [...m.values()].reduce((a, b) => a + b, 0), dominantAlpha: top?.[0] ?? 0, distinctAlpha: m.size }
  }
  out.textcolor = levels
  await L.pollConsole()
  out.console_errors = L.consoleSeen.filter((e) => e.level === 'error').map((e) => e.message)
}

let code = 0
try {
  await main()
} catch (err) {
  out.error = err instanceof Error ? err.message : String(err)
  code = 1
} finally {
  L.cleanup()
}
writeFileSync(join(L.ROOT, 'docs/probes/probes.json'), JSON.stringify(out, null, 2) + '\n')
console.log(JSON.stringify(out, null, 2))
process.exit(code)
