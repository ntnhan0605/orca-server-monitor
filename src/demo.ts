// Made-up servers for the check scenarios and the pictures in media/. The addresses are from the
// ranges reserved for documentation; nothing here exists.
import { type Run } from './collect.ts'
import { fakeRun, ok } from './fixtures.ts'
import type { ConfigFiles } from './hosts.ts'

export const DEMO_TARGET = 'dev-server'
const ADDRESS = '203.0.113.10'
const HOSTS: Record<string, [user: string, address: string]> = {
  'dev-server': ['dev', ADDRESS],
  staging: ['deploy', '203.0.113.20'],
  'build-mac': ['ci', '203.0.113.30']
}

export const demoFiles: ConfigFiles = {
  home: '/home/me',
  read: async (path) =>
    path === '/home/me/.ssh/config' ? Object.keys(HOSTS).map((name) => `Host ${name}\n`).join('') : null,
  list: async () => []
}

const section = (name: string, lines: string[], code = 0) =>
  `\n@@begin ${name}\n${lines.join('\n')}\n\n@@end ${name} ${code}\n`
const GIB = 1024 ** 3

/** [port, bind address, process, pid]; no process where the server would not name it. */
const LISTENERS: [number, string, string?, number?][] = [
  [22, '0.0.0.0'],
  [3000, '127.0.0.1'],
  [5173, '127.0.0.1', 'node', 4120],
  [5432, '127.0.0.1'],
  [6006, '127.0.0.1', 'node', 4388],
  [6379, '127.0.0.1'],
  [8080, '127.0.0.1'],
  [9090, '0.0.0.0', 'prometheus', 2210]
]
/** [pid, name, CPU % over the sample, memory in MiB, uptime in seconds] */
const PROCESSES: [number, string, number, number, number][] = [
  [4120, 'node', 38, 812, 9_420],
  [3310, 'postgres', 21, 640, 261_000],
  [5204, 'cargo', 164, 1_480, 185],
  [2210, 'prometheus', 4, 388, 1_036_800],
  [4388, 'node', 7, 512, 7_260],
  [1187, 'dockerd', 3, 164, 1_036_800],
  [3388, 'redis-server', 1, 48, 261_000]
]

function probe(trouble: boolean): string {
  const gone = trouble ? 8080 : 0
  const containers = [
    'shop-web\trunning\tUp 3 days (healthy)\t127.0.0.1:3000->3000/tcp',
    trouble
      ? 'shop-api\trestarting\tRestarting (1) 12 seconds ago\t'
      : 'shop-api\trunning\tUp 3 days (healthy)\t127.0.0.1:8080->8080/tcp',
    'shop-db\trunning\tUp 3 days (healthy)\t127.0.0.1:5432->5432/tcp',
    'shop-cache\trunning\tUp 3 days\t127.0.0.1:6379->6379/tcp',
    `shop-worker\trunning\tUp ${trouble ? '9 minutes (unhealthy)' : '3 days (healthy)'}\t`
  ]
  const kib = (gib: number) => Math.round((gib * GIB) / 1024)
  const sample = (at: number, share: number) => [
    `${at}.00`,
    ...PROCESSES.map(([pid, , cpu]) => `${pid} ${1000 + cpu * share} 0 ${pid}`)
  ]
  return [
    section('os', ['Linux']),
    section('self', ['9000']),
    section('tick', ['100']),
    section('cpu1', sample(1000, 0)),
    section(
      'ss',
      LISTENERS.filter(([port]) => port !== gone).map(
        ([port, address, name, pid]) =>
          `LISTEN 0 511 ${address}:${port} 0.0.0.0:*${name ? ` users:(("${name}",pid=${pid},fd=20))` : ''}`
      )
    ),
    section('docker', containers),
    section('df', [
      'Filesystem 1-blocks Used Available Capacity Mounted on',
      `/dev/vda1 ${500 * GIB} ${(trouble ? 455 : 212) * GIB} ${(trouble ? 45 : 288) * GIB} ${trouble ? 91 : 42}% /`
    ]),
    section('mem', [
      `MemTotal: ${kib(31.3)} kB`,
      `MemAvailable: ${kib(trouble ? 4.4 : 17.9)} kB`,
      `SwapTotal: ${kib(8)} kB`,
      `SwapFree: ${kib(trouble ? 5.1 : 7.6)} kB`
    ]),
    section('load', [trouble ? '9.42 6.10 3.87 5/812 9001' : '2.31 1.94 1.70 3/790 9001']),
    section('cores', ['8']),
    section('uptime', ['1036800.00 8000000.00']),
    section('exe', []),
    section('cpu2', sample(1001, 1)),
    section(
      'ps',
      PROCESSES.map(([pid, name, , mib, uptime]) => `${pid} 1 ${mib * 1024} ${uptime} ${name}`)
    )
  ].join('')
}

const FORWARDED = [3000, 5173, 8080, 9090]
const LSOF = [
  'p501',
  'f3',
  `n192.0.2.5:50000->${ADDRESS}:22`,
  'TST=ESTABLISHED',
  ...FORWARDED.flatMap((port, i) => [`f${i + 4}`, `n127.0.0.1:${port}`, 'TST=LISTEN'])
].join('\n')
const PS = `501 ssh -N ${FORWARDED.map((p) => `-L 127.0.0.1:${p}:127.0.0.1:${p}`).join(' ')} dev-server`

export function demoRun(trouble = false): Run {
  const run = fakeRun({ probe: ok(probe(trouble)), lsof: ok(LSOF), ps: ok(PS) })
  return async (file, args, options) => {
    const known = args[0] === '-G' ? HOSTS[args.at(-1)!] : undefined
    if (!known) return run(file, args, options)
    // The shared fake answers for the address; only the user differs.
    const answer = await run(file, [...args.slice(0, -1), known[1]], options)
    return ok(answer.stdout.replace(/^user .*$/m, `user ${known[0]}`))
  }
}
