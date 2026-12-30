// The plugin's worker: runs one refresh at a time and answers the panel. It keeps nothing on disk;
// the panel saves the chosen server in the plugin's settings.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import { collect, run, type Run } from './collect.ts'
import { configFiles, listHosts, type ConfigFiles } from './hosts.ts'
import { createMonitor } from './monitor.ts'
import { once, openPanel, SHOW_COMMAND, type OpenResult } from './open-panel.ts'
import type { HostEntry, HostList, Snapshot } from './protocol.ts'
import { removeSshConfigFile } from './ssh-config.ts'
import { isValidTarget, isVm, parseVm, savedVms, type Vm, type VmField, type VmInput } from './target.ts'
import { MESSAGES, pickLanguage } from './text.ts'

type Read = (target: string, signal: AbortSignal) => Promise<Snapshot>
type Current = {
  target: string
  controller: AbortController
  waiting: number
  result: Promise<Snapshot>
}

/**
 * One run at a time. Calls for the same target share it; another target waits for it to end, or
 * stops it with `takeOver`, so switching servers does not wait for a slow one. A run nobody waits
 * for any more is stopped too.
 */
export function createRefresher(
  read: Read
): (target: string, signal?: AbortSignal, takeOver?: boolean) => Promise<Snapshot> {
  let current: Current | null = null
  return async function refresh(target, signal, takeOver = false) {
    while (current && (current.target !== target || current.controller.signal.aborted)) {
      if (takeOver && current.target !== target) current.controller.abort()
      await current.result.catch(() => {})
    }
    signal?.throwIfAborted()
    if (!current) {
      const controller = new AbortController()
      const result = read(target, controller.signal).finally(() => (current = null))
      current = { target, controller, waiting: 0, result }
    }
    const mine = current
    mine.waiting++
    const leave = () => {
      if (--mine.waiting === 0) mine.controller.abort()
    }
    signal?.addEventListener('abort', leave)
    try {
      const snapshot = await mine.result
      signal?.throwIfAborted()
      mine.controller.signal.throwIfAborted()
      return snapshot
    } finally {
      signal?.removeEventListener('abort', leave)
    }
  }
}

export type Choice = { base: string; selected: string; vms: Vm[] }

/** The default target from Settings, the server chosen in the panel ('' when none) and the VMs. */
export async function readChoice(orca: Pick<OrcaWorkerApi, 'settings'>): Promise<Choice> {
  const [configured, saved, stored] = await Promise.all([
    orca.settings.get('target'),
    orca.settings.get('selected'),
    orca.settings.get('vms')
  ])
  const base = typeof configured === 'string' ? configured.trim() : ''
  const vms = savedVms(stored)
  const choice = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : null
  const target = choice?.base === base ? choice.target : undefined
  // A VM that was removed cannot stay selected.
  const valid = isValidTarget(target) && (!isVm(target) || vms.some((vm) => vm.target === target))
  return { base, selected: valid ? target : base, vms }
}

const splitPort = (address: string) => [address, /[^:]:(\d+)$/.exec(address)?.[1] ?? '22'] as const

const STATUS_ITEM = 'summary'
const CHECK_MS = 5000

/** Lets a test stand in for the Orca CLI, for every other command and for ~/.ssh. */
export const testing: {
  openPanel: (() => Promise<OpenResult>) | null
  run: Run | null
  files: ConfigFiles | null
} = { openPanel: null, run: null, files: null }

let stopping = new AbortController()

export default function activate(orca: OrcaWorkerApi): void {
  stopping = new AbortController()
  const stopped = stopping.signal
  /** The last list made; it says which VMs are behind which jump host. */
  let listed: HostEntry[] = []
  const vmHosts = (target: string) => {
    const server = listed.find((entry) => entry.names.includes(target))
    return listed.filter((e) => server && e.parent === server.target).map((e) => e.host)
  }
  const refresh = createRefresher((target, signal) =>
    collect(target, { run: testing.run ?? run, signal: AbortSignal.any([signal, stopped]), vmHosts: vmHosts(target) })
  )
  const runHere: typeof run = (file, args, options) =>
    (testing.run ?? run)(file, args, { ...options, signal: stopped })
  const files = testing.files ?? configFiles

  let language = pickLanguage(undefined, undefined)
  const readLanguage = async () => {
    const [setting, locale] = await Promise.all([
      orca.settings.get('language'),
      orca.settings.get('locale')
    ])
    language = pickLanguage(setting, locale)
    monitor.redraw()
  }

  const list = async (choice: Choice, typed = choice.selected): Promise<HostList> => {
    const { base, selected, vms } = choice
    listed = await listHosts(runHere, base, typed, files, vms)
    return { base, selected, hosts: listed }
  }

  // Orca keeps this worker running for the status bar item, so it works with the panel closed.
  const monitor = createMonitor({
    refresh: (target, takeOver) => refresh(target, undefined, takeOver),
    label: async (target) => {
      const { hosts } = await list(await readChoice(orca), target)
      const host = hosts.find((entry) => entry.names.includes(target))
      return host?.label ?? target
    },
    update: (item) =>
      void orca.host.call('statusBar.update', { id: STATUS_ITEM, ...item }).catch(() => {}),
    log: (message) => orca.log(message),
    text: () => MESSAGES[language]
  })
  const followChoice = async (first: boolean) => {
    if (first) await readLanguage().catch(() => {})
    const { selected } = await readChoice(orca)
    // A switch in the panel while the settings were read is newer.
    if (!first || monitor.target() === null) monitor.follow(selected)
  }
  void followChoice(true).catch(() => {})
  // The panel says which server it switched to; this is the default changing in Settings.
  const listening = orca.settings.onDidChange(({ key }) => {
    if (key === 'target') void followChoice(false).catch(() => {})
    if (key === 'language') void readLanguage().catch(() => {})
  })
  const timer = setInterval(() => monitor.check(), CHECK_MS)
  // Only this timer must not keep a test or check process alive.
  ;(timer as unknown as { unref?: () => void }).unref?.()
  stopped.addEventListener('abort', () => {
    clearInterval(timer)
    listening.dispose()
    monitor.stop()
  })

  const show = once(async () => {
    if (testing.openPanel) return testing.openPanel()
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(await readFile(join(root, 'orca-plugin.json'), 'utf8')) as {
      id: string
    }
    return openPanel({ run: runHere, root, id: manifest.id })
  })
  orca.commands.register(SHOW_COMMAND, async () => {
    const result = await show().catch((): OpenResult => 'failed')
    if (result === 'opened') return undefined
    orca.log(`panel not opened: ${result}`)
    // Orca shows a text result to the person as it is.
    return MESSAGES[language].open[result]
  })

  let known: string | null = null
  const keepLocale = async (locale: string) => {
    if (locale === known) return
    known = locale
    if ((await orca.settings.get('locale')) !== locale) await orca.settings.set('locale', locale)
    await readLanguage()
  }
  orca.panels.handle('monitor.refresh', async (input, { signal }) => {
    if (input?.locale) await keepLocale(input.locale).catch(() => {})
    const target = input?.target ?? (await readChoice(orca)).selected
    if (input?.switched) monitor.follow(target)
    const snapshot = await refresh(target, signal, input?.switched === true)
    monitor.accept(snapshot)
    return snapshot
  })
  orca.panels.handle('monitor.hosts', async () => {
    return list(await readChoice(orca))
  })

  /** Checks the form, and that the VM is not in the list yet. */
  type Prepared = { vm: Vm; choice: Choice } | { error: VmField } | { exists: string }
  const prepare = async (input: VmInput): Promise<Prepared> => {
    const parsed = parseVm(input)
    if ('error' in parsed) return parsed
    const choice = await readChoice(orca)
    const before = await listHosts(runHere, choice.base, choice.selected, files, choice.vms)
    const after = await listHosts(runHere, choice.base, choice.selected, files, [
      ...choice.vms,
      parsed.vm
    ])
    const added = after.find((entry) => entry.names.includes(parsed.vm.target))
    const same = before.find((entry) => entry.names.some((name) => added?.names.includes(name)))
    if (same) return { exists: same.label }
    // known_hosts goes by address: another server with this one needs a host key of its own.
    const [, port] = splitPort(added?.address ?? '')
    const shared = before.some((e) => e.host === added?.host && splitPort(e.address)[1] === port)
    const own = parseVm(input, shared)
    return 'vm' in own ? { vm: own.vm, choice } : own
  }
  let tested: Snapshot | null = null
  orca.panels.handle('monitor.testVm', async (input, { signal }) => {
    const ready = await prepare(input)
    if (!('vm' in ready)) return ready
    tested = null
    tested = await refresh(ready.vm.target, signal, true)
    return { snapshot: tested }
  })
  orca.panels.handle('monitor.saveVm', async (input) => {
    const ready = await prepare(input)
    if (!('vm' in ready)) return ready
    const { vm, choice } = ready
    const vms = [...choice.vms, vm]
    await orca.settings.set('vms', vms)
    await orca.settings.set('selected', { target: vm.target, base: choice.base })
    const answer = await list({ ...choice, vms, selected: vm.target })
    monitor.follow(vm.target, tested?.target === vm.target ? tested : undefined)
    return answer
  })
  orca.panels.handle('monitor.removeVm', async ({ target }) => {
    const choice = await readChoice(orca)
    const vms = choice.vms.filter((vm) => vm.target !== target)
    await orca.settings.set('vms', vms)
    const selected = choice.selected === target ? choice.base : choice.selected
    if (selected !== choice.selected) {
      await orca.settings.set('selected', { target: selected, base: choice.base })
    }
    if (monitor.target() === target) monitor.follow(selected)
    return list({ ...choice, vms, selected })
  })
}

export async function deactivate(): Promise<void> {
  // Ends this plugin's own ssh, lsof and ps, nothing else.
  stopping.abort()
  await removeSshConfigFile()
}
