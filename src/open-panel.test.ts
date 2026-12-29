import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { Run, RunResult } from './collect.ts'
import * as fx from './fixtures.ts'
import { cliCandidates, installedKey, once, openPanel } from './open-panel.ts'
import * as main from './worker.ts'

const ID = 'server-monitor'
const DEV = '/home/me/plugins/server-monitor'
const INSTALLED = `/data/plugins/someone.${ID}/${'a1'.repeat(32)}`
const LIST = JSON.stringify({
  ok: true,
  result: {
    plugins: [
      { pluginKey: 'other.notes', isDev: true },
      { pluginKey: `someone.${ID}`, isDev: false },
      { pluginKey: `local.${ID}`, isDev: true }
    ]
  }
})
const missing: RunResult = { ...fx.bad(null), problem: 'missing' }
const timeout: RunResult = { ...fx.bad(null), problem: 'timeout' }

function cli(answers: { list?: RunResult; open?: RunResult; at?: string } = {}) {
  const calls: { file: string; args: readonly string[]; timeoutMs: number }[] = []
  const run: Run = async (file, args, { timeoutMs }) => {
    calls.push({ file, args, timeoutMs })
    if (answers.at && file !== answers.at) return missing
    if (args[1] === 'list') return answers.list ?? fx.ok(LIST)
    return answers.open ?? fx.ok('{"ok":true,"result":{}}')
  }
  const open = (root: string, env = {}) =>
    openPanel({ run, root, id: ID, env, platform: 'darwin', home: '/home/me' })
  return { calls, open }
}

test('an installed copy opens by the key in its own folder', async () => {
  const { calls, open } = cli()
  assert.equal(await open(INSTALLED, { ORCA_CLI_COMMAND: '/x/orca' }), 'opened')
  assert.deepEqual(calls, [
    {
      file: '/x/orca',
      args: ['plugin', 'open', `someone.${ID}`, '--panel', 'server-monitor', '--json'],
      timeoutMs: 10_000
    }
  ])
})

test('a development copy asks Orca for its key, not an installed copy\'s', async () => {
  const { calls, open } = cli()
  assert.equal(await open(DEV), 'opened')
  assert.deepEqual(
    calls.map((c) => c.args.slice(0, 3)),
    [
      ['plugin', 'list', '--json'],
      ['plugin', 'open', `local.${ID}`]
    ]
  )
})

test('only the install layout gives a key', () => {
  assert.equal(installedKey(INSTALLED, ID), `someone.${ID}`)
  assert.equal(installedKey(DEV, ID), null)
  assert.equal(installedKey(`/data/plugins/someone.else/${'a1'.repeat(32)}`, ID), null)
})

test('finds the CLI outside the PATH and keeps using it', async () => {
  const at = '/Applications/Orca.app/Contents/Resources/bin/orca'
  const { calls, open } = cli({ at })
  assert.equal(await open(DEV, { ORCA_CLI_COMMAND: '/gone/orca' }), 'opened')
  assert.deepEqual(
    calls.map((c) => c.file),
    ['/gone/orca', 'orca', at, at]
  )
  // Plain "orca" is a screen reader on Linux.
  assert.equal(cliCandidates({}, 'linux', '/home/me').includes('orca'), false)
})

test('a missing CLI, a timeout and an error are told apart', async () => {
  assert.equal(await cli({ list: missing }).open(DEV), 'no_cli')
  assert.equal(await cli({ open: timeout }).open(INSTALLED), 'timeout')
  assert.equal(await cli({ open: fx.bad(1, '', '{"ok":false}') }).open(INSTALLED), 'failed')
  assert.equal(await cli({ open: fx.ok('not json') }).open(INSTALLED), 'failed')
  const nobody = fx.ok('{"ok":true,"result":{"plugins":[]}}')
  assert.equal(await cli({ list: nobody }).open(DEV), 'failed')
})

test('repeated clicks share one call, and the next click after it starts another', async () => {
  let runs = 0
  let finish = () => {}
  const click = once(() => {
    runs++
    return new Promise<string>((resolve) => (finish = () => resolve('opened')))
  })
  const clicks = [click(), click(), click()]
  assert.equal(runs, 1)
  finish()
  assert.deepEqual(await Promise.all(clicks), ['opened', 'opened', 'opened'])
  void click()
  assert.equal(runs, 2)
  finish()
})

test('the command says what went wrong in the chosen language and leaves the item alone', async () => {
  const messages: Record<string, RegExp> = { en: /Orca command was not found/, vi: /Không tìm thấy lệnh orca/ }
  for (const [language, expected] of Object.entries(messages)) {
    const host = mockHost({ settings: { target: '', language } })
    main.testing.openPanel = async () => 'no_cli'
    const worker = await mountWorker(main, { host })
    await new Promise((resolve) => setTimeout(resolve, 5))
    const before = host.callsOf('statusBar.update').length
    assert.match(String(await worker.command('show')), expected)
    main.testing.openPanel = async () => 'opened'
    assert.equal(await worker.command('show'), undefined)
    assert.equal(host.callsOf('statusBar.update').length, before)
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  }
  main.testing.openPanel = null
})
