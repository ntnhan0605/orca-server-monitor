// English text. `src/vi.ts` has the same keys; `src/text.ts` picks one of them.
import type { Messages } from './text.ts'

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export const en: Messages = {
  failure: {
    invalid_target: 'The server address is not valid. Change it in Settings → Plugins → Server Monitor.',
    timeout: 'Timed out. Check the network or your VPN.',
    auth: 'The SSH key was not accepted. This plugin never asks for a password.',
    host_key: "The server's host key is not trusted yet or has changed. Try ssh in a terminal to check.",
    dns: 'The server name was not found.',
    refused: 'The server refused the SSH connection.',
    unreachable: 'No SSH connection. Check the network or your VPN.',
    ssh_missing: 'The ssh command was not found on this computer.',
    probe_failed: 'Connected, but the server returned no data.'
  },
  shortFailure: {
    invalid_target: 'bad address',
    timeout: 'offline',
    auth: 'SSH key error',
    host_key: 'host key error',
    dns: 'not found',
    refused: 'offline',
    unreachable: 'offline',
    ssh_missing: 'ssh missing',
    probe_failed: 'unreadable'
  },
  missing: {
    ports: 'server ports',
    docker: 'Docker',
    processes: 'processes',
    host: 'host resources',
    tunnels: 'SSH forwards on this computer'
  },
  tunnel: {
    dead: 'nothing listening on the server',
    inactive: 'declared, but not open on this computer',
    external: (host) => `to ${host}`,
    unmapped: 'remote port unknown',
    unverified: 'server side not checked'
  },
  badge: {
    restarting: 'restarting',
    dead: 'dead',
    paused: 'paused',
    stopped: 'stopped',
    unhealthy: 'unhealthy',
    starting: 'starting',
    healthy: 'healthy',
    running: 'running'
  },
  dockerStatus: (state, status) =>
    status.replace(/ \((?:healthy|unhealthy|health: starting|Paused)\)$/, '') || state,
  open: {
    no_cli: 'The Orca command was not found. Open Server Monitor from the right sidebar.',
    timeout: 'Orca took too long to answer. Open Server Monitor from the right sidebar.',
    failed: 'The panel could not be opened. Open Server Monitor from the right sidebar.'
  },
  units: { day: 'd', hour: 'h', minute: 'm', second: 's' },
  decimalPoint: '.',

  server: 'Server',
  chooseServer: 'Choose a server',
  enterOther: 'Enter another server…',
  otherServer: 'Another server',
  otherAddress: 'Address of another server',
  otherInvalid: 'Enter user@host or a name from ~/.ssh/config.',
  view: 'View',
  cancel: 'Cancel',
  refresh: 'Refresh',
  refreshing: 'Refreshing',
  updatedAt: (time) => `Updated at ${time}`,
  triedAt: (time) => `Tried at ${time}`,
  connecting: 'Connecting…',
  saveFailed: 'The choice could not be saved; the previous server comes back next time.',
  loading: 'Loading server data',
  noServer: 'No server chosen',
  noServerHelp: 'Choose one above. The list comes from ~/.ssh/config.',
  noData: 'No data yet',
  noDataHelp: 'Press refresh to read the server.',
  workerSilent: 'No data received',
  workerSilentHelp: "The plugin did not answer. Press refresh, or check the plugin's log.",
  unreadable: 'The server could not be read',
  oldData: (time) => `Resources, Docker and processes below are old data from ${time}.`,
  partial: 'Some data is missing',
  notRead: (names) => `Could not read: ${names}.`,

  guide: 'How to add a server',
  guideConfig: '1. Add the server to ~/.ssh/config on this computer:',
  guideKey: '2. If it still asks for a password, copy your SSH key to it:',
  guideTest: '3. Try it in a terminal. It must log in without asking anything:',
  guideChoose: '4. Press refresh above, then choose the server from the list.',

  resources: 'Resources',
  unknownValue: 'could not be read',
  load: 'Load',
  loadOf: (load, cores) => `${load} / ${cores} cores`,
  ramAvailable: 'RAM available',
  none: 'none',
  disk: 'Disk',
  uptime: 'Uptime',

  forwardedPorts: 'Forwarded ports',
  brokenCount: (n) => `${n} broken`,
  tunnelsUnread: 'SSH forwards on this computer could not be read.',
  noTunnels: 'This computer has no SSH forward to the server.',
  noSs: 'The server has no ss command, so its ports cannot be listed.',
  portsUnread: "The server's port list could not be read.",
  listening: (n) => `Listening on the server (${n})`,
  notForwarded: (n) => `Not forwarded (${n})`,
  notForwardedTable: 'Ports not forwarded',
  port: 'Port',
  owner: 'Process / container',
  unknownOwner: 'unknown',
  exposed: (name) => `${name} (open to the network)`,

  containers: 'Containers',
  problemCount: (n) => count(n, 'problem', 'problems'),
  noDocker: 'This server has no docker command.',
  dockerSilent: 'Docker on the server did not answer (not running, or no permission).',
  noContainers: 'No containers.',
  containerPorts: (ports) => `port ${ports}`,

  topCpu: 'Top CPU',
  topRam: 'Top RAM',
  name: 'Name',
  running: 'Up',
  processesUnread: 'Processes could not be read.',
  cpuNoteLinux: '100% is one core, measured over about 1 second.',
  cpuNoteMac: '100% is one core; a recent average from macOS.',

  status: {
    reading: 'reading…',
    readingHelp: 'Reading the server; no new numbers yet.',
    noServerHelp: 'Choose a server in the Server Monitor panel.',
    ports: (n) => (n === null ? '? ports' : count(n, 'port', 'ports')),
    brokenPorts: (n) => count(n, 'dead port', 'dead ports'),
    unwell: (n) => count(n, 'container issue', 'container issues'),
    problems: (n) => count(n, 'problem', 'problems'),
    lastRead: (time) => `Last read at ${time}.`,
    brokenList: (ports) => `Dead ports: ${ports}.`,
    unwellList: (names) => `Containers with problems: ${names}.`
  }
}
