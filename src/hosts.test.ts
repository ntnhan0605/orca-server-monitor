import { assert, test } from 'orca/testing'
import * as fx from './fixtures.ts'
import { configHosts, listHosts } from './hosts.ts'

test('reads concrete Host names, follows Include, skips patterns and unsafe names', async () => {
  assert.deepEqual(await configHosts(fx.files), [
    'lab',
    'github.com',
    'github-work',
    'code.example.vn',
    '192.0.2.20',
    'mac',
    'dev-box',
    '192.0.2.10'
  ])
})

test('an Include that names itself ends, and a missing config is empty', async () => {
  const loop = { ...fx.files, read: async () => 'Include config\nHost a\n' }
  assert.deepEqual(await configHosts(loop), ['a'])
  assert.deepEqual(await configHosts({ ...fx.files, read: async () => null }), [])
})

test('merges names of one server, puts the default first and leaves out Git hosts', async () => {
  const calls: fx.FakeCall[] = []
  const hosts = await listHosts(fx.fakeRun({}, calls), fx.TARGET, null, fx.files)
  assert.deepEqual(
    hosts.map((h) => [h.target, h.label, h.address]),
    [
      [fx.TARGET, 'dev-box', fx.TARGET],
      ['lab', 'lab', 'me@lab'],
      ['mac', 'mac', 'someone@192.0.2.20']
    ]
  )
  assert.deepEqual(hosts[0]!.names, [fx.TARGET, 'dev-box', '192.0.2.10'])
  // Filling the list connects to nobody.
  assert.equal(calls.every((c) => c.file === 'ssh' && c.args[0] === '-G'), true)
})

test('a typed target is listed, or merged when the config already has it', async () => {
  const list = (typed: string) => listHosts(fx.fakeRun(), fx.TARGET, typed, fx.files)
  assert.equal((await list('root@10.0.0.1')).at(-1)?.target, 'root@10.0.0.1')
  const merged = await list('someone@192.0.2.20')
  assert.equal(merged.length, 3)
  assert.ok(merged[2]!.names.includes('someone@192.0.2.20'))
})
