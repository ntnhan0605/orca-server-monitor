// The status bar item for one server. Pure, so every state is tested without Orca.
import { clock, FAILURE, MISSING } from './format.ts'
import type { Container, PortRow, ServerFailure, Snapshot } from './protocol.ts'

export type StatusItem = {
  text: string
  tone: 'neutral' | 'warning' | 'danger'
  icon: 'activity' | 'warning' | 'error'
  tooltip: string
}

const MAX_TEXT = 64
const MAX_TOOLTIP = 256
const MAX_LABEL = 22

const SHORT_FAILURE: Record<ServerFailure, string> = {
  invalid_target: 'sai địa chỉ',
  timeout: 'mất kết nối',
  auth: 'lỗi khoá SSH',
  host_key: 'lỗi khoá máy chủ',
  dns: 'không tìm thấy máy',
  refused: 'mất kết nối',
  unreachable: 'mất kết nối',
  ssh_missing: 'thiếu lệnh ssh',
  probe_failed: 'không đọc được'
}

export const isBroken = (row: PortRow) => row.state === 'dead' || row.state === 'inactive'
export const isUnwell = (container: Container) =>
  container.health === 'unhealthy' || container.state === 'restarting' || container.state === 'dead'

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text

const item = (
  label: string,
  parts: string[],
  tone: StatusItem['tone'],
  tooltip: string[]
): StatusItem => ({
  text: cut([cut(label, MAX_LABEL), ...parts].join(' · '), MAX_TEXT),
  tone,
  icon: tone === 'danger' ? 'error' : tone === 'warning' ? 'warning' : 'activity',
  tooltip: cut(tooltip.join(' '), MAX_TOOLTIP)
})

export const NO_SERVER = item('Chưa chọn máy chủ', [], 'neutral', [
  'Chọn máy chủ trong panel Máy chủ.'
])

export const loadingItem = (label: string) =>
  item(label, ['đang đọc…'], 'neutral', ['Đang đọc máy chủ, chưa có số liệu mới.'])

/** `lastGoodAt` is when the server last answered; its numbers are never repeated here. */
export function statusItem(label: string, snapshot: Snapshot, lastGoodAt: number | null): StatusItem {
  const { server, failure, missing } = snapshot
  if (failure || !server) {
    const reason = failure ?? 'probe_failed'
    return item(label, [SHORT_FAILURE[reason]], 'danger', [
      FAILURE[reason],
      `Thử lúc ${clock(snapshot.at)}.`,
      ...(lastGoodAt === null ? [] : [`Đọc được lần cuối lúc ${clock(lastGoodAt)}.`])
    ])
  }
  const broken = snapshot.ports.filter(isBroken)
  const unwell = (server.containers ?? []).filter(isUnwell)
  // Without both sides nothing can be called forwarded.
  const unknownPorts = missing.includes('tunnels') || missing.includes('ports')
  const forwarded = snapshot.ports.filter((row) => row.state === 'forwarded').length
  const parts = [unknownPorts ? '? port' : `${forwarded} port`]
  const { memTotal, memAvailable } = server.host
  if (memTotal && memAvailable !== null) {
    parts.push(`RAM ${Math.round(((memTotal - memAvailable) / memTotal) * 100)}%`)
  }
  if (broken.length > 0 && unwell.length > 0) parts.push(`${broken.length + unwell.length} lỗi`)
  else if (broken.length > 0) parts.push(`${broken.length} port hỏng`)
  else if (unwell.length > 0) parts.push(`${unwell.length} container lỗi`)

  const tooltip = [`Cập nhật lúc ${clock(snapshot.at)}.`]
  if (broken.length > 0) {
    tooltip.push(`Port hỏng: ${broken.map((row) => row.localPort).join(', ')}.`)
  }
  if (unwell.length > 0) {
    tooltip.push(`Container lỗi: ${unwell.map((container) => container.name).join(', ')}.`)
  }
  if (missing.length > 0) {
    tooltip.push(`Không đọc được: ${missing.map((name) => MISSING[name]).join(', ')}.`)
  }
  const tone = broken.length + unwell.length > 0 ? 'danger' : missing.length > 0 ? 'warning' : 'neutral'
  return item(label, parts, tone, tooltip)
}
