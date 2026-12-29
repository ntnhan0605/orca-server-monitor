// Vietnamese text for the panel. Pure, so it is tested without drawing.
import type { Missing, ServerFailure } from './protocol.ts'

export const FAILURE: Record<ServerFailure, string> = {
  invalid_target: 'Địa chỉ máy chủ không hợp lệ. Sửa trong Settings → Plugins → Server Monitor.',
  timeout: 'Hết thời gian chờ. Kiểm tra mạng hoặc Tailscale.',
  auth: 'Không đăng nhập được bằng khoá SSH. Plugin không hỏi mật khẩu.',
  host_key: 'Khoá của máy chủ chưa được tin cậy hoặc đã đổi. Thử ssh trong terminal để kiểm tra.',
  dns: 'Không tìm thấy tên máy chủ.',
  refused: 'Máy chủ từ chối kết nối SSH.',
  unreachable: 'Không kết nối được SSH. Kiểm tra mạng hoặc Tailscale.',
  ssh_missing: 'Không tìm thấy lệnh ssh trên máy này.',
  probe_failed: 'Đã kết nối nhưng máy chủ không trả dữ liệu.'
}

export const MISSING: Record<Missing, string> = {
  ports: 'cổng trên máy chủ',
  docker: 'Docker',
  processes: 'tiến trình',
  host: 'tài nguyên',
  tunnels: 'SSH forward trên máy này'
}

/** One unit: "12 ngày". */
export function duration(seconds: number): string {
  if (seconds < 60) return `${Math.floor(seconds)} giây`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} phút`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} giờ`
  return `${Math.floor(seconds / 86400)} ngày`
}

/** Two units: "12 ngày 21 giờ". */
export function longDuration(seconds: number): string {
  const size = seconds >= 86400 ? 86400 : seconds >= 3600 ? 3600 : 0
  const rest = size ? seconds % size : 0
  const small = size === 86400 ? 3600 : 60
  return size && rest >= small ? `${duration(seconds)} ${duration(rest)}` : duration(seconds)
}

const decimal = (value: number, digits: number) => value.toFixed(digits).replace('.', ',')

export function bytes(value: number): string {
  const gib = value / 1024 ** 3
  if (gib >= 1024) return `${decimal(gib / 1024, 1)} TB`
  if (gib >= 1) return `${decimal(gib, gib >= 100 ? 0 : 1)} GB`
  return `${Math.round(value / 1024 ** 2)} MB`
}

export const load = (value: number) => decimal(value, 2)
export const cpu = (value: number) => `${value < 10 ? decimal(value, 1) : Math.round(value)}%`

export function clock(at: number): string {
  const time = new Date(at)
  return [time.getHours(), time.getMinutes(), time.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':')
}

const UNITS: Record<string, string> = {
  second: 'giây',
  minute: 'phút',
  hour: 'giờ',
  day: 'ngày',
  week: 'tuần',
  month: 'tháng',
  year: 'năm'
}

function dockerAge(text: string): string | null {
  if (/^less than a second/i.test(text)) return 'dưới 1 giây'
  const about = /^about an? (minute|hour)/i.exec(text)
  if (about) return `khoảng 1 ${UNITS[about[1]!.toLowerCase()]}`
  const exact = /^(\d+) (second|minute|hour|day|week|month|year)s?/i.exec(text)
  return exact ? `${exact[1]} ${UNITS[exact[2]!.toLowerCase()]}` : null
}

const STATES: Record<string, string> = {
  running: 'Đang chạy',
  restarting: 'Đang khởi động lại',
  exited: 'Đã dừng',
  paused: 'Tạm dừng',
  created: 'Chưa chạy',
  removing: 'Đang xoá',
  dead: 'Hỏng'
}

/** Docker's "Up 26 minutes (unhealthy)" as "Chạy 26 phút"; health has its own badge. */
export function dockerStatus(state: string, status: string): string {
  const name = STATES[state] ?? state
  const up = /^Up (.+?)(?: \(|$)/.exec(status)
  if (state === 'running' && up) {
    const age = dockerAge(up[1]!)
    return age ? `Chạy ${age}` : name
  }
  const ended = /^(?:Exited|Restarting) \((-?\d+)\) (.+?)(?: ago)?$/.exec(status)
  if (!ended) return name
  const age = dockerAge(ended[2]!)
  return `${name} (mã ${ended[1]})${age ? `, ${age} trước` : ''}`
}
