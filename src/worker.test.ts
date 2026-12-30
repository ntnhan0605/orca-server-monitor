import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { Snapshot } from './protocol.ts'
import * as main from './worker.ts'

const snapshot = (target: string) => ({ target }) as Snapshot

test('overlapping refreshes share one run and another target waits', async () => {
  const started: string[] = []
  const finish: (() => void)[] = []
  const refresh = main.createRefresher((target) => {
    started.push(target)
    return new Promise((resolve) => finish.push(() => resolve(snapshot(target))))
  })
  const first = refresh('a')
  const same = refresh('a')
  const other = refresh('b')
  assert.deepEqual(started, ['a'])
  finish[0]!()
  assert.equal((await first).target, 'a')
  assert.equal((await same).target, 'a')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(started, ['a', 'b'])
  finish[1]!()
  assert.equal((await other).target, 'b')
})

test('a failed run does not block the next one', async () => {
  let runs = 0
  const refresh = main.createRefresher(async (target) => {
    if (++runs === 1) throw new Error('x')
    return snapshot(target)
  })
  await assert.rejects(refresh('a'))
  assert.equal((await refresh('a')).target, 'a')
})

test('the worker reads the target setting and refuses an unsafe one', async () => {
  const host = mockHost({ settings: { target: '-oProxyCommand=x' } })
  const worker = await mountWorker(main, { host })
  const answer = await worker.request('monitor.refresh')
  assert.equal(answer.failure, 'invalid_target')
  assert.deepEqual(worker.logs, ['refresh failed: invalid_target'])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('leaving a run stops it, so a switch does not wait for a slow server', async () => {
  const stopped: string[] = []
  const refresh = main.createRefresher(
    (target, signal) =>
      new Promise((resolve) => {
        if (target === 'fast') return resolve(snapshot(target))
        signal.addEventListener('abort', () => {
          stopped.push(target)
          resolve(snapshot(target))
        })
      })
  )
  const leaving = new AbortController()
  const slow = refresh('slow', leaving.signal)
  const fast = refresh('fast')
  leaving.abort()
  await assert.rejects(slow)
  assert.equal((await fast).target, 'fast')
  assert.deepEqual(stopped, ['slow'])
})

test('one caller leaving does not stop a run another still waits for', async () => {
  let finish = () => {}
  let aborted = false
  const refresh = main.createRefresher((target, signal) => {
    signal.addEventListener('abort', () => (aborted = true))
    return new Promise((resolve) => (finish = () => resolve(snapshot(target))))
  })
  const leaving = new AbortController()
  const first = refresh('a', leaving.signal)
  const second = refresh('a')
  leaving.abort()
  finish()
  await assert.rejects(first)
  assert.equal((await second).target, 'a')
  assert.equal(aborted, false)
})

test('the saved choice holds until the default target changes', async () => {
  const choice = (settings: Record<string, string | { target: string; base: string }>) =>
    main.readChoice({ settings: { get: async (key: string) => settings[key] } } as never)
  const saved = { target: 'mac', base: 'a@b' }
  assert.deepEqual(await choice({ target: 'a@b', selected: saved }), { base: 'a@b', selected: 'mac', vms: [] })
  assert.deepEqual(await choice({ target: 'new', selected: saved }), { base: 'new', selected: 'new', vms: [] })
  const unsafe = { target: '-oProxyCommand=x', base: 'a@b' }
  assert.equal((await choice({ target: 'a@b', selected: unsafe })).selected, 'a@b')
})

test('a switch stops the previous run without any signal from its caller', async () => {
  const refresh = main.createRefresher(
    (target, signal) =>
      new Promise((resolve) => {
        if (target === 'fast') resolve(snapshot(target))
        else signal.addEventListener('abort', () => resolve(snapshot(target)))
      })
  )
  const slow = refresh('slow')
  const fast = refresh('fast', undefined, true)
  await assert.rejects(slow)
  assert.equal((await fast).target, 'fast')
})

test('without a default or a choice there is no server', async () => {
  const worker = await mountWorker(main, { host: mockHost({ settings: { target: '' } }) })
  const answer = await worker.request('monitor.hosts')
  assert.equal(answer.base, '')
  assert.equal(answer.selected, '')
  await worker.deactivate()
})
