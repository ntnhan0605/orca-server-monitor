// The panel <-> worker contract, read by src/panel.tsx and src/worker.ts.

import type { VmField, VmInput } from './target.ts'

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
  // Through a jump host, by the hop that failed.
  | 'jump_unreachable'
  | 'jump_auth'
  | 'jump_host_key'
  | 'jump_host_key_changed'
  | 'jump_forbidden'
  | 'vm_unreachable'
  | 'vm_auth'
  | 'vm_host_key'
  | 'vm_host_key_changed'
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
  /** For a host key problem: what to run in a terminal to look at the key. */
  command: string | null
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
  host: string
  /** The jump host's label, when ssh goes through one. */
  via: string | null
  /** The jump host's `target`, when it is in the list too. */
  parent: string | null
  /** The saved VM's target when it was added in the panel; only those can be removed. */
  saved: string | null
}

export type HostList = { hosts: HostEntry[]; selected: string; base: string }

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
    'monitor.hosts': { output: HostList }
    /** Runs the normal probe once against a VM that is not saved yet. */
    'monitor.testVm': {
      input: VmInput
      output: { error: VmField } | { exists: string } | { snapshot: Snapshot }
    }
    /** Saves a VM in the plugin's settings and selects it. */
    'monitor.saveVm': {
      input: VmInput
      output: { error: VmField } | { exists: string } | HostList
    }
    'monitor.removeVm': { input: { target: string }; output: HostList }
  }
}
