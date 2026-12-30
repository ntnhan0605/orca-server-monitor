import { assert, test } from 'orca/testing'
import { collect, failureOf, sshArgs } from './collect.ts'
import * as fx from './fixtures.ts'
import { PROBE } from './probe.ts'
import { isValidTarget, parseTarget } from './target.ts'

const byPort = (snapshot: Awaited<ReturnType<typeof collect>>) =>
  Object.fromEntries(snapshot.ports.map((row) => [row.key, row]))

test('joins forwarded, unforwarded and dead forwards', async () => {
  const snapshot = await collect(fx.TARGET, { run: fx.fakeRun() })
  assert.equal(snapshot.failure, null)
  assert.deepEqual(snapshot.missing, [])
  const rows = snapshot.ports.map((r) => [r.state, r.localPort, r.remotePort, r.owners, r.url])
  assert.deepEqual(rows, [
    ['unforwarded', null, 22, [], null],
    ['unforwarded', null, 53, [], null],
    ['unforwarded', null, 5435, ['db-1'], null],
    // Held by a tunnel to an ~/.ssh/config alias of the same server.
    ['forwarded', 8080, 8080, ['web-1'], 'http://localhost:8080'],
    ['forwarded', 8085, 8085, ['node'], 'http://localhost:8085'],
    ['dead', 9000, 9000, [], null],
    // Different local and remote ports.
    ['forwarded', 18093, 8093, ['java'], 'http://localhost:18093'],
    ['unforwarded', null, 60663, [], null]
  ])
  assert.equal(byPort(snapshot)['R22']?.exposed, true)
  assert.equal(byPort(snapshot)['R53']?.exposed, false)
})

test('does not count a tunnel to another host', async () => {
  const snapshot = await collect(fx.TARGET, { run: fx.fakeRun() })
  assert.equal(snapshot.ports.some((row) => row.localPort === 7000), false)
})

test('an unreachable server keeps the tunnels, unverified and not dead', async () => {
  const probe = fx.bad(255, 'ssh: connect to host 192.0.2.10 port 22: Operation timed out')
  const snapshot = await collect(fx.TARGET, { run: fx.fakeRun({ probe }) })
  assert.equal(snapshot.failure, 'timeout')
  assert.equal(snapshot.server, null)
  assert.deepEqual(
    snapshot.ports.map((r) => [r.state, r.localPort]),
    [
      ['unverified', 8080],
      ['unverified', 8085],
      ['unverified', 9000],
      ['unverified', 18093]
    ]
  )
})

test('partial data: a failed ss never reports dead forwards', async () => {
  const output = fx.PROBE_OUTPUT.replace('@@end ss 0', '@@end ss 124').replace(
    '@@end docker 0',
    '@@end docker 1'
  )
  const snapshot = await collect(fx.TARGET, { run: fx.fakeRun({ probe: fx.ok(output) }) })
  assert.deepEqual(snapshot.missing, ['ports', 'docker'])
  assert.equal(snapshot.server?.containers, null)
  assert.equal(snapshot.ports.every((row) => row.state === 'unverified'), true)
  assert.ok(snapshot.server?.topCpu)
})

test('a cut-off probe marks what did not arrive', async () => {
  const cut = fx.PROBE_OUTPUT.slice(0, fx.PROBE_OUTPUT.indexOf('@@end docker'))
  const snapshot = await collect(fx.TARGET, { run: fx.fakeRun({ probe: fx.bad(255, '', cut) }) })
  assert.equal(snapshot.failure, null)
  assert.deepEqual(snapshot.missing, ['docker', 'processes', 'host'])
})

test('unreadable tunnels do not turn into "not forwarded"', async () => {
  const lsof = { ...fx.bad(null), problem: 'missing' as const }
  const snapshot = await collect(fx.TARGET, { run: fx.fakeRun({ lsof }) })
  assert.deepEqual(snapshot.missing, ['tunnels'])
  assert.equal(snapshot.ports.every((row) => row.state === 'unknown'), true)
})

test('no ssh listeners means no tunnels, not an error', async () => {
  const snapshot = await collect(fx.TARGET, { run: fx.fakeRun({ lsof: fx.bad(1) }) })
  assert.deepEqual(snapshot.missing, [])
  assert.equal(snapshot.ports.every((row) => row.state === 'unforwarded'), true)
})

test('one ssh connection per refresh, with the target as its own argument', async () => {
  const calls: fx.FakeCall[] = []
  await collect(fx.TARGET, { run: fx.fakeRun({}, calls) })
  const connections = calls.filter((call) => call.file === 'ssh' && call.args[0] !== '-G')
  assert.equal(connections.length, 1)
  const args = connections[0]!.args
  assert.deepEqual(args.slice(-3), ['--', fx.TARGET, 'sh -s'])
  for (const option of ['BatchMode=yes', 'ConnectTimeout=8', 'ClearAllForwardings=yes']) {
    assert.ok(args.includes(option), option)
  }
  assert.equal(connections[0]!.input, PROBE)
})

test('refuses unsafe targets before running anything', async () => {
  for (const target of ['-oProxyCommand=x', 'a@-oProxyCommand=x', 'a b', 'a\tb', 'a\n', '', 'a;b', '$(x)', 'a@']) {
    const calls: fx.FakeCall[] = []
    const snapshot = await collect(target, { run: fx.fakeRun({}, calls) })
    assert.equal(snapshot.failure, 'invalid_target', JSON.stringify(target))
    assert.equal(calls.length, 0)
  }
  for (const target of [fx.TARGET, 'dev-box', 'me@[::1]', 'me@fe80::1%en0', 'a.b_c']) {
    assert.ok(isValidTarget(target), target)
  }
})

test('names the reason ssh failed', () => {
  const reasons: [string, string][] = [
    ['x@y: Permission denied (publickey).', 'auth'],
    ['Host key verification failed.', 'host_key'],
    ['ssh: Could not resolve hostname y', 'dns'],
    ['connect to host y port 22: Connection refused', 'refused'],
    ['connect to host y port 22: No route to host', 'unreachable']
  ]
  for (const [text, reason] of reasons) assert.equal(failureOf(fx.bad(255, text)), reason)
  assert.equal(failureOf({ ...fx.bad(null), problem: 'missing' }), 'ssh_missing')
  assert.equal(failureOf(fx.bad(127)), 'probe_failed')
})

test('the probe is read-only and never asks for command lines or environments', () => {
  assert.equal(/\bargs\b|cmdline|environ|\bcmd=|\.Command|\.Labels|inspect|\baux\b/.test(PROBE), false)
  assert.equal(/\b(kill|rm|mv|cp|tee|touch|mktemp|sudo|systemctl)\b/.test(PROBE), false)
  assert.deepEqual(PROBE.match(/docker (?!docker)\w+/g), ['docker ps'])
  assert.deepEqual([...new Set(PROBE.match(/>\s*[^\s);]+/g))], ['>/dev/null', '>&1'])
  assert.ok(sshArgs(parseTarget('x')!, '/c').includes('ControlPath=none'))
})

test('a host without docker keeps every other section and is not "partial"', async () => {
  const probe = fx.ok(fx.PROBE_OUTPUT.replace('@@end docker 0', '@@end docker 127'))
  const snapshot = await collect(fx.TARGET, { run: fx.fakeRun({ probe }) })
  assert.deepEqual(snapshot.server?.absent, ['docker'])
  assert.equal(snapshot.server?.containers, null)
  assert.deepEqual(snapshot.missing, [])
  assert.ok(snapshot.ports.some((row) => row.state === 'forwarded'))
})

test('a Linux host without ss says so and calls no forward dead', async () => {
  const probe = fx.ok(fx.PROBE_OUTPUT.replace('@@end ss 0', '@@end ss 127'))
  const snapshot = await collect(fx.TARGET, { run: fx.fakeRun({ probe }) })
  assert.deepEqual(snapshot.server?.absent, ['ss'])
  assert.deepEqual(snapshot.missing, ['ports'])
  assert.equal(snapshot.ports.every((row) => row.state === 'unverified'), true)
})

test('a macOS host: its own sections, and only the forwards that go to it', async () => {
  const probe = fx.ok(fx.MAC_OUTPUT)
  const snapshot = await collect('mac', { run: fx.fakeRun({ probe }) })
  assert.deepEqual(snapshot.missing, [])
  assert.deepEqual(snapshot.server?.absent, ['docker'])
  assert.deepEqual(
    snapshot.ports.map((r) => [r.state, r.localPort, r.remotePort, r.owners]),
    [
      ['unforwarded', null, 22, []],
      ['unforwarded', null, 500, []],
      ['forwarded', 7000, 8093, ['node']],
      ['unforwarded', null, 7000, ['ControlCenter']]
    ]
  )
  const host = snapshot.server!.host
  assert.equal(host.uptimeSec, 86400)
  assert.deepEqual(host.load, [2.26, 2.71, 2.91])
  assert.equal(host.memAvailable, 17179869184 - (238671 - 4 + 202081 + 430476) * 16384)
  assert.equal(host.disks?.[0]?.percent, 96)
  assert.deepEqual(
    snapshot.server?.topCpu?.map((p) => [p.name, p.cpu, p.uptimeSec]),
    [
      ['node', 12.5, 3723],
      ['launchd', 0.1, 7 * 86400 + 79040],
      ['Control Center', 0, 1502]
    ]
  )
})
