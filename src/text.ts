// Which language to show, and the shape both languages fill in.
import { en } from './en.ts'
import type { Missing, ServerFailure } from './protocol.ts'
import type { VmField } from './target.ts'
import { vi } from './vi.ts'

export type Language = 'en' | 'vi'
type Count = (n: number) => string
type Fill = (value: string) => string

export type Messages = {
  failure: Record<ServerFailure, string>
  /** For the status bar. */
  shortFailure: Record<ServerFailure, string>
  missing: Record<Missing, string>
  tunnel: { dead: string; inactive: string; external: Fill; unmapped: string; unverified: string }
  badge: Record<
    'restarting' | 'dead' | 'paused' | 'stopped' | 'unhealthy' | 'starting' | 'healthy' | 'running',
    string
  >
  /** Docker's own status line without its health, which has a badge. */
  dockerStatus: (state: string, status: string) => string
  /** Why a click on the status bar item could not open the panel. */
  open: Record<'no_cli' | 'timeout' | 'failed', string>
  units: Record<'day' | 'hour' | 'minute' | 'second', string>
  decimalPoint: string
  vmError: Record<VmField, string>
  via: Fill
  vmExists: Fill
  removeAsk: Fill
  updatedAt: Fill
  triedAt: Fill
  oldData: Fill
  notRead: Fill
  loadOf: (load: string, cores: number) => string
  brokenCount: Count
  listening: Count
  notForwarded: Count
  exposed: Fill
  problemCount: Count
  containerPorts: Fill
  status: {
    reading: string
    readingHelp: string
    noServerHelp: string
    /** Null when forwarded ports could not be counted. */
    ports: (n: number | null) => string
    brokenPorts: Count
    unwell: Count
    problems: Count
    lastRead: Fill
    brokenList: Fill
    unwellList: Fill
  }
} & Record<
  | 'server' | 'chooseServer' | 'enterOther' | 'otherServer' | 'otherAddress' | 'otherInvalid'
  | 'view' | 'cancel' | 'refresh' | 'refreshing' | 'connecting' | 'saveFailed' | 'loading'
  | 'noServer' | 'noServerHelp' | 'noData' | 'noDataHelp' | 'workerSilent' | 'workerSilentHelp'
  | 'unreadable' | 'partial'
  | 'hostKeyHelp' | 'addVm' | 'vmTitle' | 'vmHelp' | 'jumpHost' | 'chooseJump' | 'typeJump'
  | 'jumpAddress' | 'vmAddress' | 'vmPort' | 'vmName' | 'testAndSave' | 'testing' | 'testAgain'
  | 'saveAnyway' | 'notConnected' | 'remove' | 'removeVm'
  | 'guide' | 'guideConfig' | 'guideKey' | 'guideTest' | 'guideChoose'
  | 'resources' | 'unknownValue' | 'load' | 'ramAvailable' | 'none' | 'disk' | 'uptime'
  | 'forwardedPorts' | 'tunnelsUnread' | 'noTunnels' | 'noSs' | 'portsUnread'
  | 'notForwardedTable' | 'port' | 'owner' | 'unknownOwner'
  | 'containers' | 'noDocker' | 'dockerSilent' | 'noContainers'
  | 'topCpu' | 'topRam' | 'name' | 'running' | 'processesUnread' | 'cpuNoteLinux' | 'cpuNoteMac',
  string
>

export const MESSAGES: Record<Language, Messages> = { en, vi }

/** The Language setting first, then Orca's own language; English for any other or none. */
export function pickLanguage(setting: unknown, locale: unknown): Language {
  if (setting === 'en' || setting === 'vi') return setting
  return typeof locale === 'string' && /^vi\b/i.test(locale) ? 'vi' : 'en'
}
