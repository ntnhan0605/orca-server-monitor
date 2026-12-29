// The plugin's worker: runs one refresh at a time and answers the panel. It keeps nothing on disk;
// the panel saves the chosen server in the plugin's settings.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import { collect, run } from './collect.ts'
import { listHosts } from './hosts.ts'
import { createMonitor } from './monitor.ts'
import { once, openPanel, SHOW_COMMAND, type OpenResult } from './open-panel.ts'
import type { Snapshot } from './protocol.ts'
import { isValidTarget } from './target.ts'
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

/** The default target from Settings and the server chosen in the panel; '' when there is none. */
export async function readChoice(
  orca: Pick<OrcaWorkerApi, 'settings'>
): Promise<{ base: string; selected: string }> {
  const [configured, saved] = await Promise.all([
    orca.settings.get('target'),
    orca.settings.get('selected')
  ])
  const base = typeof configured === 'string' ? configured.trim() : ''
  const choice = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : null
  const valid = choice?.base === base && isValidTarget(choice.target)
  return { base, selected: valid ? String(choice.target) : base }
}

const STATUS_ITEM = 'summary'
const CHECK_MS = 5000

/** Lets a test stand in for the Orca CLI. */
export const testing: { openPanel: (() => Promise<OpenResult>) | null } = { openPanel: null }

let stopping = new AbortController()

export default function activate(orca: OrcaWorkerApi): void {
  stopping = new AbortController()
  const stopped = stopping.signal
  const refresh = createRefresher((target, signal) =>
    collect(target, { signal: AbortSignal.any([signal, stopped]) })
  )
  const runHere: typeof run = (file, args, options) =>
    run(file, args, { ...options, signal: stopped })

  let language = pickLanguage(undefined, undefined)
  const readLanguage = async () => {
    const [setting, locale] = await Promise.all([
      orca.settings.get('language'),
      orca.settings.get('locale')
    ])
    language = pickLanguage(setting, locale)
    monitor.redraw()
  }

  // Orca keeps this worker running for the status bar item, so it works with the panel closed.
  const monitor = createMonitor({
    refresh: (target, takeOver) => refresh(target, undefined, takeOver),
    label: async (target) => {
      const hosts = await listHosts(runHere, (await readChoice(orca)).base, target)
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
    const { base, selected } = await readChoice(orca)
    return { base, selected, hosts: await listHosts(runHere, base, selected) }
  })
}

export function deactivate(): void {
  // Ends this plugin's own ssh, lsof and ps, nothing else.
  stopping.abort()
}
