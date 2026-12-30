// Command output for the tests and check scenarios, shaped like the real tools print it.
import type { Run, RunResult } from './collect.ts'
import type { ConfigFiles } from './hosts.ts'

export const TARGET = 'dev@192.0.2.10'

const block = (name: string, body: string, code = 0) =>
  `\n@@begin ${name}\n${body}\n\n@@end ${name} ${code}\n`

export const SS = `LISTEN 0      4096   192.0.2.10%vpn0:60663 0.0.0.0:*
LISTEN 0      511                     127.0.0.1:8085  0.0.0.0:* users:(("MainThread",pid=700,fd=28))
LISTEN 0      4096                    127.0.0.1:8080  0.0.0.0:*
LISTEN 0      4096                    127.0.0.1:5435  0.0.0.0:*
LISTEN 0      4096                      0.0.0.0:22    0.0.0.0:*
LISTEN 0      4096                         [::]:22       [::]:*
LISTEN 0      4096                127.0.0.53%lo:53    0.0.0.0:*
LISTEN 0      100                             *:8093        *:* users:(("java",pid=710,fd=34),("java",pid=711,fd=34))`

export const DOCKER = [
  'web-1\trunning\tUp 54 seconds\t127.0.0.1:8080->8080/tcp',
  'db-1\trunning\tUp 11 minutes (healthy)\t127.0.0.1:5435->5432/tcp, 9001/tcp',
  'hub-1\trunning\tUp 26 minutes (unhealthy)\t',
  'job-1\trestarting\tRestarting (1) 5 seconds ago\t',
  'old-1\texited\tExited (137) 3 hours ago\t'
].join('\n')

export const PROBE_OUTPUT = [
  block('os', 'Linux'),
  block('self', '900'),
  block('tick', '100'),
  block('cpu1', '1000.00\n1 50 50 5\n700 100 0 300\n710 500 100 400\n720 10 0 500\n900 0 0 99990'),
  block('ss', SS),
  block('docker', DOCKER),
  block(
    'df',
    `Filesystem         1-blocks        Used    Available Capacity Mounted on
/dev/sda2      501809635328 52944830464 423299002368      12% /
/dev/sda1        1124995072     6606848   1118388224       1% /boot/efi
/dev/sdb1      100000000000 96000000000   4000000000      96% /mnt/du lieu`
  ),
  block(
    'mem',
    `MemTotal:       15713076 kB
MemAvailable:    9154452 kB
SwapTotal:       4194300 kB
SwapFree:         491876 kB`
  ),
  block('load', '3.01 2.59 1.99 1/1562 3069206'),
  block('cores', '8'),
  block('uptime', '1115602.48 8314142.93'),
  block('exe', '700 node'),
  // 720 ended and its pid was reused: another start time.
  block('cpu2', '1002.00\n1 50 50 5\n700 150 50 300\n710 510 100 400\n720 9000 0 99999\n900 1 1 99990'),
  block(
    'ps',
    `      1       0  12000 1115602 systemd
    700       1 200000    3700 MainThread
    710       1 700000    2586 java
    720       1   1000       0 cron job
    850       1   9000 1115000 sshd
    880     850   9000       2 sshd-session
    881     880   7000       2 sshd-session
    900     881   2000       2 sh
    950     900   4000       0 timeout
    951     950   4000       0 ps`
  )
].join('')

export const SSH_G = (host: string, extra = '', user = 'dev', port = 22) =>
  `user ${user}\nhostname ${host}\nport ${port}\nclearallforwardings no\n${extra}`

export const TUNNEL =
  'ssh -f -N -o BatchMode=yes -o ExitOnForwardFailure=yes ' +
  '-L 127.0.0.1:8085:127.0.0.1:8085 -L 127.0.0.1:18093:127.0.0.1:8093 ' +
  '-L 127.0.0.1:9000:127.0.0.1:9000 dev@192.0.2.10'
export const ALIAS_TUNNEL =
  'ssh -f -N -M -S /Users/me/.x/tunnel.sock -L 127.0.0.1:8080:127.0.0.1:8080 dev-box'
export const OTHER_TUNNEL = 'ssh -N -L 7000:127.0.0.1:8093 someone@192.0.2.20'

const lsofProcess = (pid: number, ports: number[], peer: string) =>
  [
    `p${pid}`,
    'f3',
    `n192.168.1.5:50000->${peer}:22`,
    'TST=ESTABLISHED',
    ...ports.flatMap((port, i) => [`f${i + 4}`, `n127.0.0.1:${port}`, 'TST=LISTEN'])
  ].join('\n')

export const LSOF = [
  lsofProcess(41, [8085, 18093, 9000], '192.0.2.10'),
  lsofProcess(42, [8080], '192.0.2.10'),
  lsofProcess(43, [7000], '192.0.2.20'),
  lsofProcess(44, [], '192.0.2.10')
].join('\n')
export const PS = `   41 ${TUNNEL}\n   42 ${ALIAS_TUNNEL}\n   43 ${OTHER_TUNNEL}\n`

export const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: '', problem: null })
export const bad = (code: number | null, stderr = '', stdout = ''): RunResult => ({
  code,
  stdout,
  stderr,
  problem: null
})

/** What `ssh -G` makes of the names in CONFIG: [user, hostname]. */
const HOSTS: Record<string, [string, string]> = {
  'dev-box': ['dev', '192.0.2.10'],
  '192.0.2.10': ['dev', '192.0.2.10'],
  mac: ['someone', '192.0.2.20'],
  '192.0.2.20': ['someone', '192.0.2.20'],
  inner: ['ops', '198.51.100.7'],
  gate: ['jumper', '192.0.2.30'],
  'github-work': ['git', 'github.com'],
  'github.com': ['me', 'github.com'],
  'code.example.vn': ['git', 'code.example.vn']
}
export const CONFIG = `# comment
Include conf.d/*.conf ~/missing
Host github.com github-work
  User git
Host code.example.vn
Host 192.0.2.20 mac # trailing
  IdentityFile ~/.ssh/key
host = "dev-box" 192.0.2.10
Host * !secret *.lan web-?
Host -oProxyCommand=x
Match host dev-box
`

/** Turns -L values into the `localforward` lines `ssh -G` prints for them. */
function sshG(args: readonly string[]): string {
  const destination = args.at(-1)!
  const after = (flag: string) => args[args.indexOf(flag) + 1]
  const jump = args.includes('-J') ? after('-J') : destination === 'inner' ? 'mac' : null
  const port = args.includes('-p') ? Number(after('-p')) : 22
  const [user, host] = HOSTS[destination] ?? ['', destination.replace(/^.*@/, '')]
  const forwards = args.flatMap((arg, i) => {
    const m = args[i - 1] === '-L' ? /^(?:([^:]+):)?(\d+):([^:]+):(\d+)$/.exec(arg) : null
    return m ? [`localforward ${m[1] ? `[${m[1]}]:${m[2]}` : m[2]} [${m[3]}]:${m[4]}`] : []
  })
  const via = jump ? [`proxyjump ${jump}`] : []
  const name = user || (/^(.*)@/.exec(destination)?.[1] ?? 'me')
  return SSH_G(host, [...via, ...forwards].join('\n'), name, port)
}

export type FakeCall = { file: string; args: readonly string[]; input?: string }

/** Stands in for the real commands; `probe`, `lsof` and `ps` override one answer. */
export function fakeRun(
  overrides: { probe?: RunResult; lsof?: RunResult; ps?: RunResult; sshG?: RunResult } = {},
  calls: FakeCall[] = []
): Run {
  return async (file, args, { input }) => {
    calls.push({ file, args, ...(input !== undefined && { input }) })
    if (file === 'lsof') return overrides.lsof ?? ok(LSOF)
    if (file === 'ps') return overrides.ps ?? ok(PS)
    if (args[0] === '-G') return overrides.sshG ?? ok(sshG(args))
    return overrides.probe ?? ok(PROBE_OUTPUT)
  }
}

export const MAC_OUTPUT = [
  block('os', 'Darwin'),
  block('self', '900'),
  block(
    'netstat',
    `Active Internet connections (including servers)
Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)
tcp4       0      0  127.0.0.1.8093         *.*                    LISTEN
tcp46      0      0  *.7000                 *.*                    LISTEN
tcp4       0      0  *.22                   *.*                    LISTEN
tcp6       0      0  fe80::1%lo0.500        *.*                    LISTEN
tcp4       0      0  10.0.0.2.50000         1.1.1.1.443            ESTABLISHED`
  ),
  block('lsof', 'p50\ncnode\nf10\nn127.0.0.1:8093\np60\ncControlCenter\nf9\nn*:7000'),
  block('docker', '', 127),
  block(
    'df',
    `Filesystem   1024-blocks      Used Available Capacity  Mounted on
/dev/disk3s5   482797652 424224624  21289760    96%    /System/Volumes/Data`
  ),
  block('memsize', '17179869184'),
  block(
    'vmstat',
    `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                     5612.
Pages wired down:                             202081.
Pages purgeable:                                   4.
Anonymous pages:                              238671.
Pages occupied by compressor:                 430476.`
  ),
  block('swap', 'total = 11264.00M  used = 10353.62M  free = 910.38M  (encrypted)'),
  block('load', '{ 2.26 2.71 2.91 }'),
  block('cores', '10'),
  block('boot', '{ sec = 1000, usec = 987182 } Mon Dec 21 12:59:52 2026'),
  block('now', '87400'),
  block(
    'ps',
    `    1     0   8048   0.1 07-21:57:20 launchd
   50     1  90000  12.5    01:02:03 node
   60     1  30000   0.0       25:02 Control Center
  880     1   3000   0.0       00:02 sshd-session
  900   880   2000   3.0       00:02 sh
  901   900   2000   3.0       00:00 ps`
  )
].join('')

/** ~/.ssh with CONFIG and one included file. */
export const files: ConfigFiles = {
  home: '/home/me',
  read: async (path) =>
    ({ '/home/me/.ssh/config': CONFIG, '/home/me/.ssh/conf.d/a.conf': 'Host lab\n  Port 2222\n' })[
      path
    ] ?? null,
  list: async (folder) => (folder === '/home/me/.ssh/conf.d' ? ['b.txt', 'a.conf'] : [])
}
