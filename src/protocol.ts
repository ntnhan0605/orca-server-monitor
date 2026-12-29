// The panel <-> worker contract, read by src/panel.tsx and src/worker.ts.

export type PortState =
  /** Tunnel up and something listens on the server. */
  | 'forwarded'
  /** Listening on the server, no tunnel. */
  | 'unforwarded'
  /** Tunnel up, nothing listens on the server. */
  | 'dead'
  /** Tunnel up, but the server's port list is missing, so nothing can be said about the far end. */
  | 'unverified'
  /** Tunnel goes through the server to another machine. */
  | 'external'
  /** An ssh process listens here, but its far end is not in its arguments or config. */
  | 'unmapped'
  /** The ssh process declares this forward, but this Mac does not listen on the port. */
  | 'inactive'
  /** Listening on the server, but this Mac's tunnels could not be read. */
  | 'unknown'

export type PortRow = {
  key: string
  state: PortState
  localPort: number | null
  remotePort: number | null
  /** Set for `external` only. */
  remoteHost: string | null
  /** Process or container names; empty when the server does not tell. */
  owners: string[]
  /** Listens beyond loopback on the server. */
  exposed: boolean
  /** http://localhost:<localPort> when opening it in a browser makes sense. */
  url: string | null
}

export type Health = 'healthy' | 'unhealthy' | 'starting' | null
export type Container = {
  name: string
  state: string
  health: Health
  /** Docker's own status line, such as "Up 5 minutes (healthy)". */
  status: string
  ports: string[]
}
export type Process = {
  pid: number
  name: string
  /** Percent of one core over the sample, as `top` shows it; null when it could not be sampled. */
  cpu: number | null
  rssBytes: number
  uptimeSec: number
}
export type Disk = { mount: string; totalBytes: number; usedBytes: number; percent: number }
export type HostStats = {
  load: [number, number, number] | null
  cores: number | null
  uptimeSec: number | null
  memTotal: number | null
  memAvailable: number | null
  swapTotal: number | null
  swapFree: number | null
  disks: Disk[] | null
}

export type ServerFailure =
  | 'invalid_target'
  | 'timeout'
  | 'auth'
  | 'host_key'
  | 'dns'
  | 'refused'
  | 'unreachable'
  | 'ssh_missing'
  | 'probe_failed'

export type Missing = 'ports' | 'docker' | 'processes' | 'host' | 'tunnels'

export type ServerData = {
  containers: Container[] | null
  topCpu: Process[] | null
  topMem: Process[] | null
  /** macOS reports a decaying average instead of a 1 s sample. */
  os: 'linux' | 'macos'
  /** Commands the server does not have; not an error for docker. */
  absent: ('docker' | 'ss')[]
  host: HostStats
}

export type Snapshot = {
  target: string
  at: number
  durationMs: number
  ports: PortRow[]
  server: ServerData | null
  failure: ServerFailure | null
  /** What could not be read although the server answered (or, for `tunnels`, on this Mac). */
  missing: Missing[]
}

/** One server in the picker. */
export type HostEntry = {
  /** What ssh is given. */
  target: string
  /** A name from ~/.ssh/config, else the address. */
  label: string
  /** user@host, with :port when it is not 22. */
  address: string
  /** Every name that reaches this server. */
  names: string[]
}

/** What the worker reads from the plugin's settings under `selected`. */
export type SavedChoice = {
  target: string
  /** The default target when it was chosen: a new default in Settings replaces the choice. */
  base: string
}

declare module 'orca' {
  interface PluginRequests {
    /**
     * Reads one server once: `target`, or the selected one. Overlapping calls share a run.
     * `switched` stops a run for another server first. `locale` is Orca's language, which only a
     * panel is told; the worker keeps it for the status bar.
     */
    'monitor.refresh': {
      input: { target?: string; switched?: boolean; locale?: string }
      output: Snapshot
    }
    /** The servers to pick from and the selected one. Contacts none of them. */
    'monitor.hosts': { output: { hosts: HostEntry[]; selected: string; base: string } }
  }
}
