// Numbers, sizes and times in the chosen language. Pure, so it is tested without drawing.
import type { Messages } from './text.ts'

/** One unit: "12d" or "12 ngày". */
export function duration(t: Messages, seconds: number): string {
  if (seconds < 60) return `${Math.floor(seconds)}${t.units.second}`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}${t.units.minute}`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}${t.units.hour}`
  return `${Math.floor(seconds / 86400)}${t.units.day}`
}

/** Two units: "12d 21h" or "12 ngày 21 giờ". */
export function longDuration(t: Messages, seconds: number): string {
  const size = seconds >= 86400 ? 86400 : seconds >= 3600 ? 3600 : 0
  const rest = size ? seconds % size : 0
  const small = size === 86400 ? 3600 : 60
  const first = duration(t, seconds)
  return size && rest >= small ? `${first} ${duration(t, rest)}` : first
}

export const decimal = (t: Messages, value: number, digits: number) =>
  value.toFixed(digits).replace('.', t.decimalPoint)

export function bytes(t: Messages, value: number): string {
  const gib = value / 1024 ** 3
  if (gib >= 1024) return `${decimal(t, gib / 1024, 1)} TB`
  if (gib >= 1) return `${decimal(t, gib, gib >= 100 ? 0 : 1)} GB`
  return `${Math.round(value / 1024 ** 2)} MB`
}

export const cpu = (t: Messages, value: number) =>
  `${value < 10 ? decimal(t, value, 1) : Math.round(value)}%`

export function clock(at: number): string {
  const time = new Date(at)
  return [time.getHours(), time.getMinutes(), time.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':')
}
