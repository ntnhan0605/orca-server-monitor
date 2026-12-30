// VMs behind a jump host: names, storage, ssh arguments, errors by hop and forwards.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { collect, failureOf, sshArgs, type Run } from './collect.ts'
import * as fx from './fixtures.ts'
import { listHosts, type ConfigFiles } from './hosts.ts'
import type { HostList, ServerFailure, Snapshot } from './protocol.ts'
import { SSH_CONFIG } from './ssh-config.ts'
import { isPlainTarget, parseHop, parseTarget, parseVm, savedVms, type VmInput } from './target.ts'
import * as main from './worker.ts'

const input = (change: Partial<VmInput> = {}): VmInput => ({
  jump: 'gate',
  address: 'ops@198.51.100.7',
  port: '',
  name: '',
  ...change
})
const files: ConfigFiles = {
  home: '/home/me',
  read: async (path) =>
    path === '/home/me/.ssh/config'
      ? 'Host dev-box\nHost gate\nHost mac\nHost inner\n  ProxyJump mac\n'
      : null,
  list: async () => []
}
const GATE_VM = 'gate>ops@198.51.100.7'
const MAC_VM = 'mac>ops@198.51.100.7'

test('each field of the form is checked by itself', () => {
  assert.deepEqual(parseVm(input({ port: '2222', name: ' Build ' })), {
    vm: { target: 'gate>ops@198.51.100.7:2222', name: 'Build' }
  })
  assert.deepEqual(parseVm(input()), { vm: { target: GATE_VM, name: '198.51.100.7' } })
  assert.deepEqual(parseVm(input({ address: 'ops@fd00::7', port: '23' })), {
    vm: { target: 'gate>ops@[fd00::7]:23', name: 'fd00::7' }
  })
  const bad = ['', '-J', '-oX=1', 'a b', 'a,b', 'a;b', '$(x)', '`x`', 'a>b', 'a|b', "a'b", 'a%h', 'a\nb', 'a/b', 'a#b']
  for (const value of bad) {
    assert.deepEqual(parseVm(input({ jump: value })), { error: 'jump' }, value)
    assert.deepEqual(parseVm(input({ address: `ops@${value}` })), { error: 'address' }, value)
    assert.deepEqual(parseVm(input({ address: `${value}@host` })), { error: 'address' }, value)
  }
  for (const address of ['198.51.100.7', 'ops@host:22', 'a@b@c', '@host']) {
    assert.deepEqual(parseVm(input({ address })), { error: 'address' }, address)
  }
  for (const port of ['0', '65536', '-1', '22x', '1e3', '2 2']) {
    assert.deepEqual(parseVm(input({ port })), { error: 'port' }, port)
  }
  assert.deepEqual(parseVm(input({ name: 'x'.repeat(41) })), { error: 'name' })
  assert.deepEqual(parseVm(input({ name: 'a\u0007b' })), { error: 'name' })
  assert.deepEqual(parseHop('me@gate:2222'), { user: 'me', host: 'gate', port: 2222 })
})

test('targets: a VM is never mistaken for a plain server', () => {
  assert.equal(isPlainTarget(GATE_VM), false)
  for (const target of ['a>b>c@d', '-x>a@b', 'gate>-a@b', 'gate>a@-b', 'gate>b', 'gate>a@b:0', 'gate>a@b#x', '>a@b']) {
    assert.equal(parseTarget(target), null, target)
  }
})

test('ssh gets the jump host with -J, every part as its own argument', () => {
  const args = sshArgs(parseTarget('me@gate:2222>ops@198.51.100.7:2200#own')!, '/tmp/x/ssh_config')
  assert.deepEqual(args.slice(0, 3), ['-T', '-F', '/tmp/x/ssh_config'])
  assert.deepEqual(args.slice(args.indexOf('-J')), [
    '-J',
    'me@gate:2222',
    '-p',
    '2200',
    '-o',
    'HostKeyAlias=198.51.100.7-via-me_gate_2222',
    '--',
    'ops@198.51.100.7',
    'sh -s'
  ])
  assert.ok(args.includes('BatchMode=yes') && args.includes('ConnectTimeout=20'))
  assert.equal(args.some((arg) => /StrictHostKeyChecking|ForwardAgent=yes|-A$/.test(arg)), false)
  assert.ok(sshArgs(parseTarget('dev-box')!, '/c').includes('ConnectTimeout=8'))
})

test('the file both hops read never prompts and leaves the rest to ~/.ssh/config', () => {
  assert.match(SSH_CONFIG, /^Host \*\n {2}BatchMode yes\n/)
  assert.match(SSH_CONFIG, /ForwardAgent no/)
  assert.match(SSH_CONFIG, /Include ~\/\.ssh\/config\n {2}Include \/etc\/ssh\/ssh_config\n$/)
  assert.equal(/StrictHostKeyChecking|IdentityFile|ProxyJump/.test(SSH_CONFIG), false)
})

// What OpenSSH 10.3 printed for each of these against two local servers.
const CLOSED = 'Connection closed by UNKNOWN port 65535'
const CHANGED = '@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\nHost key verification failed.'
const HOPS: [ServerFailure, string][] = [
  ['jump_unreachable', `ssh: connect to host 192.0.2.30 port 22: Operation timed out\n${CLOSED}`],
  ['jump_unreachable', `ssh: connect to host 192.0.2.30 port 22: Connection refused\n${CLOSED}`],
  ['jump_unreachable', `ssh: Could not resolve hostname gate: nodename nor servname provided\n${CLOSED}`],
  ['jump_unreachable', `Connection timed out during banner exchange\nConnection to 192.0.2.30 port 22 timed out\n${CLOSED}`],
  ['jump_auth', `jumper@192.0.2.30: Permission denied (publickey).\n${CLOSED}`],
  ['jump_host_key', `Host key verification failed.\n${CLOSED}`],
  ['jump_host_key_changed', `${CHANGED}\n${CLOSED}`],
  ['jump_forbidden', `channel 0: open failed: administratively prohibited: open failed\nstdio forwarding failed\n${CLOSED}`],
  ['vm_unreachable', `channel 0: open failed: connect failed: Connection refused\nstdio forwarding failed\n${CLOSED}`],
  ['vm_unreachable', 'Connection timed out during banner exchange\nConnection to UNKNOWN port 65535 timed out'],
  ['vm_auth', 'ops@198.51.100.7: Permission denied (publickey).'],
  ['vm_host_key', 'Host key verification failed.'],
  ['vm_host_key_changed', CHANGED]
]

test('names the hop that failed', async () => {
  for (const [failure, text] of HOPS) {
    assert.equal(failureOf(fx.bad(255, text), true), failure, text)
    const snapshot = await collect(GATE_VM, { run: fx.fakeRun({ probe: fx.bad(255, text) }) })
    assert.equal(snapshot.failure, failure)
  }
  // Without a jump host the same words keep their old meaning.
  assert.equal(failureOf(fx.bad(255, 'x@y: Permission denied (publickey).')), 'auth')
})

test('a host key problem comes with the command for that hop', async () => {
  const command = async (target: string, text: string) =>
    (await collect(target, { run: fx.fakeRun({ probe: fx.bad(255, text) }) })).command
  const vm = 'me@gate:2222>ops@198.51.100.7:2200'
  const own = '-o HostKeyAlias=198.51.100.7-via-me_gate_2222'
  assert.equal(await command(vm, HOPS[11]![1]), 'ssh -J me@gate:2222 -p 2200 ops@198.51.100.7')
  assert.equal(await command(`${vm}#own`, HOPS[11]![1]), `ssh -J me@gate:2222 -p 2200 ${own} ops@198.51.100.7`)
  assert.equal(await command(vm, HOPS[5]![1]), 'ssh -p 2222 me@gate')
  // A name whose ProxyJump is in ~/.ssh/config.
  assert.equal(await command('inner', HOPS[5]![1]), 'ssh mac')
  assert.equal(await command('inner', HOPS[11]![1]), 'ssh inner')
  assert.equal(await command('dev-box', 'Host key verification failed.'), 'ssh dev-box')
  assert.equal(await command(vm, HOPS[10]![1]), null)
})

/** ssh processes as [pid, command line, the address it is connected to or null, local ports]. */
function tunnels(list: [number, string, string | null, number[]][]): Run {
  const lsof = list.map(([pid, , peer, ports]) =>
    [
      `p${pid}`,
      ...(peer ? ['f3', `n10.0.0.2:50000->${peer}:22`, 'TST=ESTABLISHED'] : []),
      ...ports.flatMap((port, i) => [`f${i + 4}`, `n127.0.0.1:${port}`, 'TST=LISTEN'])
    ].join('\n')
  )
  const ps = list.map(([pid, command]) => `${pid} ${command}`)
  return fx.fakeRun({ lsof: fx.ok(lsof.join('\n')), ps: fx.ok(ps.join('\n')) })
}

test('both ways to forward to a VM count for it, and only for it', async () => {
  const run = tunnels([
    // Through the VM's own login; ssh leaves the connection to a second process.
    [1, 'ssh -N -J gate -L 18085:127.0.0.1:8085 ops@198.51.100.7', null, [18085]],
    // The jump host's login, to the VM's address.
    [2, 'ssh -N -L 18093:198.51.100.7:8093 -L 9001:127.0.0.1:8085 gate', '192.0.2.30', [18093, 9001]],
    // The same address behind another jump host, both ways.
    [3, 'ssh -N -L 7001:127.0.0.1:8085 inner', null, [7001]],
    [4, 'ssh -N -L 7002:198.51.100.7:8093 mac', '192.0.2.20', [7002]]
  ])
  const locals = async (target: string, vmHosts: string[] = []) =>
    (await collect(target, { run, vmHosts })).ports
      .filter((row) => row.localPort !== null)
      .map((row) => [row.localPort, row.remotePort, row.state])
  assert.deepEqual(await locals(GATE_VM), [
    [18085, 8085, 'forwarded'],
    [18093, 8093, 'forwarded']
  ])
  assert.deepEqual(await locals('jumper@192.0.2.30>ops@198.51.100.7'), await locals(GATE_VM))
  const other = [
    [7001, 8085, 'forwarded'],
    [7002, 8093, 'forwarded']
  ]
  assert.deepEqual(await locals(MAC_VM), other)
  assert.deepEqual(await locals('inner'), other)
  // The jump host keeps its own forward and loses the VM's.
  assert.deepEqual(await locals('gate', ['198.51.100.7']), [[9001, 8085, 'forwarded']])
})

test('a forward through the jump host does not reach a port the VM keeps on loopback', async () => {
  const run = tunnels([[2, 'ssh -N -L 18085:198.51.100.7:8085 gate', '192.0.2.30', [18085]]])
  const row = (await collect(GATE_VM, { run })).ports.find((r) => r.localPort === 18085)
  assert.equal(row?.state, 'dead')
})

test('the list puts VMs under their jump host and keeps one address behind two apart', async () => {
  const vms = [
    { target: GATE_VM, name: 'build' },
    { target: 'other.example>ops@198.51.100.7#own', name: 'lost' }
  ]
  const hosts = await listHosts(fx.fakeRun(), '', null, files, vms)
  assert.deepEqual(
    hosts.map((h) => [h.label, h.via, h.parent, h.saved]),
    [
      ['dev-box', null, null, null],
      ['gate', null, null, null],
      ['build', 'gate', 'gate', GATE_VM],
      ['mac', null, null, null],
      ['inner', 'mac', 'mac', null],
      ['lost', 'other.example', null, 'other.example>ops@198.51.100.7#own']
    ]
  )
})

async function worker(settings: Parameters<typeof mockHost>[0] = {}) {
  const calls: fx.FakeCall[] = []
  main.testing.run = fx.fakeRun({}, calls)
  main.testing.files = files
  const host = mockHost({ settings: { target: '', ...settings.settings } })
  const mounted = await mountWorker(main, { host })
  await new Promise((resolve) => setTimeout(resolve, 10))
  const connections = () => calls.filter((c) => c.file === 'ssh' && c.args[0] !== '-G')
  return { host, connections, request: mounted.request.bind(mounted), stop: () => mounted.deactivate() }
}
const labels = (answer: object) => (answer as HostList).hosts.map((h) => h.label)
const text = (host: ReturnType<typeof mockHost>) =>
  (host.callsOf('statusBar.update').at(-1) as { text: string }).text

test('test and save: one connection, stored in the settings, shown in the status bar', async () => {
  const NEW_VM = 'gate>ops@198.51.100.8'
  const { host, connections, request, stop } = await worker()
  const vm = input({ address: 'ops@198.51.100.8', name: 'build' })
  const { snapshot } = (await request('monitor.testVm', vm)) as { snapshot: Snapshot }
  assert.equal(snapshot.target, NEW_VM)
  assert.equal(host.data().settings.vms, undefined)
  const answer = await request('monitor.saveVm', vm)
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal((answer as HostList).selected, NEW_VM)
  assert.equal(connections().length, 1)
  assert.deepEqual(host.data().settings.vms, [{ target: NEW_VM, name: 'build' }])
  assert.match(text(host), /^build · /)
  // The same VM again, also written another way.
  assert.deepEqual(await request('monitor.saveVm', vm), { exists: 'build' })
  const again = input({ jump: 'jumper@192.0.2.30', address: 'ops@198.51.100.8', port: '22' })
  assert.deepEqual(await request('monitor.testVm', again), { exists: 'build' })
  assert.deepEqual(await request('monitor.testVm', input({ port: 'x' })), { error: 'port' })
  assert.equal(connections().length, 1)
  await stop()
})

test('one address behind a second jump host gets a host key name of its own', async () => {
  const { host, request, stop } = await worker()
  await request('monitor.saveVm', input({ name: 'one' }))
  // "inner" in the config is this VM behind mac already, so both others need a name of their own.
  assert.deepEqual(await request('monitor.saveVm', input({ jump: 'mac' })), { exists: 'inner' })
  await request('monitor.saveVm', input({ jump: 'dev-box', name: 'two' }))
  const targets = (host.data().settings.vms as { target: string }[]).map((vm) => vm.target)
  assert.deepEqual(targets, [`${GATE_VM}#own`, 'dev-box>ops@198.51.100.7#own'])
  await stop()
})

test('saved VMs survive a restart; removing the shown one goes back to the default', async () => {
  const settings = {
    vms: [{ target: GATE_VM, name: 'build' }, { target: '-x>a@b', name: 'bad' }, 'junk'],
    selected: { target: GATE_VM, base: '' }
  }
  const { host, request, stop } = await worker({ settings })
  const list = await request('monitor.hosts')
  assert.equal(list.selected, GATE_VM)
  assert.deepEqual(labels(list), ['dev-box', 'gate', 'build', 'mac', 'inner'])
  const after = await request('monitor.removeVm', { target: GATE_VM })
  assert.equal(after.selected, '')
  assert.deepEqual(labels(after), ['dev-box', 'gate', 'mac', 'inner'])
  assert.deepEqual(host.data().settings.vms, [])
  assert.equal(text(host), 'No server chosen')
  await stop()
  // A choice left over from a removed VM is not followed.
  const orca = { settings: { get: async (key: string) => (key === 'selected' ? settings.selected : undefined) } }
  assert.equal((await main.readChoice(orca as never)).selected, '')
})

test('settings from before 0.4 keep working', async () => {
  const selected = { target: 'dev-box', base: '' }
  const { host, connections, request, stop } = await worker({
    settings: { selected, language: 'vi', locale: 'en' }
  })
  const list = await request('monitor.hosts')
  assert.equal(list.selected, 'dev-box')
  assert.equal(connections().length, 1)
  assert.match(text(host), /^dev-box · \d+ port/)
  assert.deepEqual(host.data().settings, { target: '', selected, language: 'vi', locale: 'en' })
  assert.deepEqual(savedVms(undefined), [])
  await stop()
  main.testing.run = null
  main.testing.files = null
})
