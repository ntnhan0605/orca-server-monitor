// ssh hands a jump host's connection to a second ssh and passes on only its -F file, not its -o
// options. So the options that must hold for both hops (never prompt, no agent forwarding, no
// shared connection) go into a small file in the temporary folder that then includes the person's
// own config: ssh takes the first value it finds, and everything else comes from ~/.ssh/config.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export const SSH_CONFIG = `Host *
  BatchMode yes
  ConnectTimeout 8
  ConnectionAttempts 1
  ServerAliveInterval 5
  ServerAliveCountMax 2
  ControlMaster no
  ControlPath none
  ForwardAgent no
  ForwardX11 no
  PermitLocalCommand no
  UpdateHostKeys no
  LogLevel INFO
  Include ~/.ssh/config
  Include /etc/ssh/ssh_config
`

let current: string | null = null

/** The file's path, written again when the system has cleaned the folder. */
export async function sshConfigFile(): Promise<string> {
  if (current && (await readFile(current, 'utf8').catch(() => '')) === SSH_CONFIG) return current
  // ssh puts this path into a command line of its own without quotes, so it must need none.
  const base = /^[A-Za-z0-9_./-]+$/.test(tmpdir()) ? tmpdir() : '/tmp'
  const folder = await mkdtemp(join(base, 'orca-server-monitor-')) // Only this account can open it.
  const file = join(folder, 'ssh_config')
  await writeFile(file, SSH_CONFIG, { mode: 0o600, flag: 'wx' })
  current = file
  return file
}

export async function removeSshConfigFile(): Promise<void> {
  const file = current
  current = null
  if (file) await rm(dirname(file), { recursive: true, force: true })
}
