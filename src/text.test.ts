import { assert, test } from 'orca/testing'
import { en } from './en.ts'
import { bytes, cpu, duration, longDuration } from './format.ts'
import { pickLanguage } from './text.ts'
import { vi } from './vi.ts'

/** "status.ports" and the like for every text, with what it is. */
function keys(value: object, path = ''): string[] {
  return Object.entries(value).flatMap(([key, entry]) =>
    entry !== null && typeof entry === 'object'
      ? keys(entry, `${path}${key}.`)
      : [`${path}${key}: ${typeof entry}`]
  )
}

test('English and Vietnamese have the same keys, all filled in', () => {
  assert.deepEqual(keys(vi).sort(), keys(en).sort())
  for (const messages of [en, vi]) {
    const empty = (value: object): boolean =>
      Object.values(value).some((v) => v === '' || (v && typeof v === 'object' && empty(v)))
    assert.equal(empty(messages), false)
  }
})

test('English has no Vietnamese left in it, and texts with a value show it', () => {
  const shown = (value: object): string[] =>
    Object.values(value).flatMap((v) =>
      typeof v === 'function' ? [String(v('7', '7'))] : typeof v === 'string' ? [v] : shown(v)
    )
  for (const text of shown(en)) assert.equal(/[à-ỹđ]/i.test(text), false, text)
  for (const messages of [en, vi]) {
    const fills = Object.entries(messages).filter(([, v]) => typeof v === 'function')
    for (const [key, fill] of [...fills, ...Object.entries(messages.status)]) {
      if (typeof fill !== 'function' || key === 'dockerStatus') continue
      assert.ok(String((fill as (a: string, b: string) => string)('7', '7')).includes('7'), key)
    }
  }
})

test('the setting wins, then Orca\'s language, then English', () => {
  assert.equal(pickLanguage('vi', 'en-US'), 'vi')
  assert.equal(pickLanguage('en', 'vi-VN'), 'en')
  assert.equal(pickLanguage('auto', 'vi-VN'), 'vi')
  assert.equal(pickLanguage('auto', 'vi'), 'vi')
  assert.equal(pickLanguage('auto', 'fr'), 'en')
  assert.equal(pickLanguage(undefined, undefined), 'en')
  assert.equal(pickLanguage(null, 'vietnam'), 'en')
})

test('sizes, times and docker states in both languages', () => {
  assert.equal(longDuration(en, 1115602), '12d 21h')
  assert.equal(longDuration(vi, 1115602), '12 ngày 21 giờ')
  assert.equal(longDuration(vi, 3605), '1 giờ')
  assert.equal(duration(en, 59.9), '59s')
  assert.equal(bytes(en, 16090189824), '15.0 GB')
  assert.equal(bytes(vi, 16090189824), '15,0 GB')
  assert.equal(cpu(en, 4.25), '4.3%')
  assert.equal(en.dockerStatus('running', 'Up 26 minutes (unhealthy)'), 'Up 26 minutes')
  assert.equal(en.dockerStatus('exited', 'Exited (137) 3 hours ago'), 'Exited (137) 3 hours ago')
  assert.equal(en.dockerStatus('created', ''), 'created')
  assert.equal(vi.dockerStatus('running', 'Up 26 minutes (unhealthy)'), 'Chạy 26 phút')
  assert.equal(vi.dockerStatus('running', 'Up About an hour'), 'Chạy khoảng 1 giờ')
  assert.equal(vi.dockerStatus('exited', 'Exited (137) 3 hours ago'), 'Đã dừng (mã 137), 3 giờ trước')
  assert.equal(vi.dockerStatus('created', 'Created'), 'Chưa chạy')
  assert.equal(en.status.ports(1), '1 port')
  assert.equal(en.status.ports(null), '? ports')
})
