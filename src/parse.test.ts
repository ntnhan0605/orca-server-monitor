import { assert, test } from 'orca/testing'
import * as fx from './fixtures.ts'
import { joinPorts, type Tunnel } from './join.ts'
import {
  looseForwards,
  parseForwardSpec,
  parseLsof,
  parseSshArgs,
  parseSshConfig
} from './parse-local.ts'
import { parsePublished, parseServer, parseSs, splitAddress } from './parse-server.ts'

test('ss addresses: IPv4, IPv6, wildcard and interface suffixes', () => {
  assert.deepEqual(splitAddress('127.0.0.53%lo:53'), { address: '127.0.0.53', port: 53 })
  assert.deepEqual(splitAddress('[fd7a::1]%vpn0:58756'), { address: 'fd7a::1', port: 58756 })
  assert.deepEqual(splitAddress('*:8094'), { address: '*', port: 8094 })
  assert.equal(splitAddress('0.0.0.0:*'), null)
  assert.equal(parseSs(['ESTAB 0 0 1.1.1.1:5 2.2.2.2:6', 'junk']).length, 0)
})

test('docker ports: ranges, IPv6, unpublished and udp', () => {
  const ports = '0.0.0.0:8000-8001->80-81/tcp, [::]:443->8443/tcp, 9001/tcp, 0.0.0.0:53->53/udp'
  assert.deepEqual(
    parsePublished('c', ports).map((p) => [p.address, p.port, p.containerPort]),
    [
      ['0.0.0.0', 8000, 80],
      ['0.0.0.0', 8001, 81],
      ['::', 443, 8443]
    ]
  )
})

test('docker states and health', () => {
  const containers = parseServer(fx.PROBE_OUTPUT)!.containers!
  assert.deepEqual(
    containers.map((c) => [c.name, c.state, c.health, c.ports]),
    [
      ['web-1', 'running', null, ['8080']],
      ['db-1', 'running', 'healthy', ['5435→5432']],
      ['hub-1', 'running', 'unhealthy', []],
      ['job-1', 'restarting', null, []],
      ['old-1', 'exited', null, []]
    ]
  )
})

test('processes: CPU over the sample, real names, no probe or reused pids', () => {
  const processes = parseServer(fx.PROBE_OUTPUT)!.processes!
  assert.deepEqual(
    processes.map((p) => [p.pid, p.name, p.cpu]),
    [
      [1, 'systemd', 0],
      [700, 'node', 50],
      [710, 'java', 5],
      [720, 'cron job', null],
      // The long-lived sshd stays; the session above the probe and the probe itself do not.
      [850, 'sshd', null]
    ]
  )
})

test('host numbers use MemAvailable and skip /boot', () => {
  const { host } = parseServer(fx.PROBE_OUTPUT)!
  assert.deepEqual(host.load, [3.01, 2.59, 1.99])
  assert.equal(host.cores, 8)
  assert.equal(host.memAvailable, 9154452 * 1024)
  assert.deepEqual(
    host.disks?.map((d) => [d.mount, d.percent]),
    [
      ['/', 12],
      ['/mnt/du lieu', 96]
    ]
  )
  assert.equal(parseServer('Welcome banner\n'), null)
})

test('ssh arguments: destination, forwards and what is dropped', () => {
  const tunnel = parseSshArgs(fx.TUNNEL)
  assert.equal(tunnel.destination, fx.TARGET)
  assert.equal(tunnel.forwards.length, 3)
  assert.equal(tunnel.options.some((o) => o.includes('BatchMode')), false)
  assert.equal(parseSshArgs(fx.ALIAS_TUNNEL).destination, 'dev-box')
  const late = parseSshArgs('/usr/bin/ssh -NfL8080:localhost:80 -p2222 me@h -L 1:b:2 echo -L 9:c:9')
  assert.equal(late.destination, 'me@h')
  assert.deepEqual(late.forwards, ['8080:localhost:80', '1:b:2'])
  assert.deepEqual(late.options.slice(0, 4), ['-L', '8080:localhost:80', '-p', '2222'])
  const command = parseSshArgs('ssh -o ProxyCommand=evil -o Hostname=h x')
  assert.deepEqual(command.options, ['-o', 'Hostname=h'])
})

test('forward specs and ssh -G forwards', () => {
  assert.deepEqual(parseForwardSpec('[::1]:5:[::1]:6'), {
    localPort: 5,
    remoteHost: '::1',
    remotePort: 6
  })
  assert.equal(parseForwardSpec('/tmp/a:/tmp/b'), null)
  assert.equal(looseForwards('ssh -i /My Keys/k -L 1:localhost:2 h').length, 1)
  const config = parseSshConfig(
    fx.SSH_G('H', 'localforward 3 [localhost]:4\nlocalforward /tmp/a /tmp/b\ndynamicforward 1080')
  )
  assert.equal(config?.host, 'h')
  assert.deepEqual(config?.forwards, [{ localPort: 3, remoteHost: 'localhost', remotePort: 4 }])
  assert.deepEqual(config?.socks, [1080])
})

test('lsof tells listeners from connections', () => {
  const found = parseLsof(fx.LSOF)
  assert.deepEqual(
    found.map((p) => [p.pid, p.listen.map((l) => l.port), p.peers[0]?.address]),
    [
      [41, [8085, 18093, 9000], '192.0.2.10'],
      [42, [8080], '192.0.2.10'],
      [43, [7000], '192.0.2.20'],
      [44, [], '192.0.2.10']
    ]
  )
})

test('join: inactive, unmapped, external and address-sensitive forwards', () => {
  const tunnel = (localPort: number, remoteHost: string, remotePort: number, listening = true) =>
    ({ localPort, listening, forward: { localPort, remoteHost, remotePort } }) as Tunnel
  const rows = joinPorts({
    targetHost: '192.0.2.10',
    published: [],
    listeners: [
      { address: '192.0.2.10', port: 1, processes: [] },
      { address: '127.0.0.1', port: 2, processes: [{ name: 'redis-server', pid: 1 }] },
      { address: '::', port: 6, processes: [{ name: 'app', pid: 2 }] }
    ],
    tunnels: [
      // Something listens on port 1, but not on the loopback address this forward uses.
      tunnel(11, '127.0.0.1', 1),
      tunnel(12, 'localhost', 2),
      tunnel(13, '10.0.0.9', 80),
      tunnel(14, '127.0.0.1', 2, false),
      { localPort: 15, listening: true, forward: null },
      tunnel(16, '127.0.0.1', 6)
    ]
  })
  assert.deepEqual(
    rows.map((r) => [r.localPort ?? `r${r.remotePort}`, r.state, r.url]),
    [
      ['r1', 'unforwarded', null],
      [11, 'dead', null],
      [12, 'forwarded', null],
      [13, 'external', null],
      [14, 'inactive', null],
      [15, 'unmapped', null],
      [16, 'forwarded', 'http://localhost:16']
    ]
  )
})
