// The public copy (tools/public_export.sh): no names or ids of our test accounts, no secrets, no
// database, the 16 private stills left out, one commit, no remote. Runs on the tracked files as
// they are now, so a leak fails here before it is committed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const script = join(ROOT, 'tools/public_export.sh')
const git = (...args: string[]) => spawnSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' })
const hasGit = existsSync(join(ROOT, '.git')) && git('rev-parse', 'HEAD').status === 0
const run = (args: string[], env: Record<string, string> = {}) => spawnSync('sh', [script, ...args], { encoding: 'utf8', env: { ...process.env, ...env } })

test('the check finds a planted chat id, a name, a token-shaped string and a database file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tta-check-'))
  try {
    writeFileSync(join(dir, 'clean.md'), 'Hi Anna, your blue mug shipped today!\n')
    assert.equal(run(['--check', dir]).status, 0, 'a clean folder passes')
    mkdirSync(join(dir, 'notes'))
    // Put together from pieces, so this test file is clean itself.
    writeFileSync(join(dir, 'notes/a.txt'), `start=c${'2130'}${'481836'}\n`)
    writeFileSync(join(dir, 'notes/b.txt'), `Hi @${'roman'}1,\n`)
    writeFileSync(join(dir, 'notes/c.txt'), `token ${'1234567890'}:${'A'.repeat(35)}\n`)
    writeFileSync(join(dir, 'shop.sqlite'), '')
    const r = run(['--check', dir])
    assert.equal(r.status, 1)
    assert.match(r.stdout, /FAIL {2}no chat id of test account A\n\s+notes\/a\.txt/)
    assert.match(r.stdout, /FAIL {2}no Telegram name of test account A\n\s+notes\/b\.txt/)
    assert.match(r.stdout, /FAIL {2}no Telegram bot token\n\s+notes\/c\.txt/)
    assert.match(r.stdout, /FAIL {2}no database, \.env, key or backup file\n\s+shop\.sqlite/)
    assert.match(r.stdout, /CHECK FAILED/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the export of the tracked files is clean: no names, ids or secrets, private stills left out, one commit, no remote', { skip: !hasGit && 'not a git checkout' }, () => {
  const base = mkdtempSync(join(tmpdir(), 'tta-export-'))
  const out = join(base, 'public')
  try {
    // The tracked files as they are in the working tree (a tree object; nothing is changed or stashed).
    const tree = git('stash', 'create').stdout.trim() || 'HEAD'
    const r = run([out], { EXPORT_TREE: tree })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.match(r.stdout, /CHECK CLEAN/)
    assert.doesNotMatch(r.stdout, /^FAIL/m)
    for (const n of ['03', '04', '05', '06', '08', '09', '10', '11', '12', '17', '18', '19', '20', '21', '22', '23']) assert.ok(!existsSync(join(out, `devlog/live/${n}.png`)), `still ${n} left out`)
    for (const n of ['01', '02', '07', '13', '14', '15', '16']) assert.ok(existsSync(join(out, `devlog/live/${n}.png`)), `still ${n} kept`)
    assert.ok(existsSync(join(out, 'README.md')) && existsSync(join(out, 'server/main.ts')) && existsSync(join(out, 'LICENSE')))
    assert.ok(!existsSync(join(out, 'node_modules')) && !existsSync(join(out, 'vendor')))
    const history = readFileSync(join(out, 'devlog/HISTORY.md'), 'utf8')
    const commits = Number(git('rev-list', '--count', 'HEAD').stdout.trim())
    assert.equal(history.split('\n').filter((l) => /^[0-9a-f]{7,} \| 2026-/.test(l)).length, commits, 'every working commit is listed')
    const g = (...a: string[]) => spawnSync('git', ['-C', out, ...a], { encoding: 'utf8' }).stdout.trim()
    assert.equal(g('rev-list', '--all', '--count'), '1')
    assert.equal(g('log', '--format=%an'), 'Elite Product LLC')
    assert.equal(g('remote'), '')
    assert.equal(g('status', '--porcelain'), '', 'everything exported is committed')
    // It never writes into a folder that has something in it.
    const again = run([out], { EXPORT_TREE: tree })
    assert.equal(again.status, 2)
    assert.match(again.stderr, /refusing/)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
