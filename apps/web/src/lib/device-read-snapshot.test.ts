// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearDeviceReadSnapshots, watchDeviceSnapshotExpiry, forgetDeviceSnapshotsExcept, readDeviceSnapshot, writeDeviceSnapshot } from './device-read-snapshot'
import { clearCommonCaches } from './common-caches'

const HOUR = 60 * 60 * 1000

afterEach(() => { window.localStorage.clear() })

describe('この端末に残す前回の表示', () => {
  it('12時間より新しい控えだけ読み、古い控えは読まずに捨てる', () => {
    const now = Date.UTC(2026, 11, 20, 3)
    writeDeviceSnapshot('dashboard:a|x', { n: 1 }, now - 11 * HOUR)
    expect(readDeviceSnapshot<{ n: number }>('dashboard:a|x', 12 * HOUR, now)).toEqual({ savedAt: now - 11 * HOUR, value: { n: 1 } })
    writeDeviceSnapshot('dashboard:a|y', { n: 2 }, now - 12 * HOUR)
    expect(readDeviceSnapshot('dashboard:a|y', 12 * HOUR, now)).toBeNull()
    expect(window.localStorage.length).toBe(1)
  })

  it('期限の切れた控えは、読む画面を開かなくても捨て、開いたままでも期限が来たら捨てる', () => {
    vi.useFakeTimers()
    try {
      const now = Date.now()
      writeDeviceSnapshot('store-today:a|old', 1, now - 13 * HOUR)
      writeDeviceSnapshot('store-today:a|soon', 2, now - 12 * HOUR + 60_000)
      writeDeviceSnapshot('store-today:a|new', 3, now)
      window.localStorage.setItem('other', 'keep')
      const names = () => Object.keys(window.localStorage).sort()
      const stop = watchDeviceSnapshotExpiry()
      expect(names()).toEqual(['lh:device-snapshot:store-today:a|new', 'lh:device-snapshot:store-today:a|soon', 'other'])
      vi.advanceTimersByTime(10 * 60 * 1000)
      expect(names()).toEqual(['lh:device-snapshot:store-today:a|new', 'other'])
      stop()
    } finally { vi.useRealTimers() }
  })

  it('新しい内容を残せない時は、古い控えも捨てる', () => {
    writeDeviceSnapshot('dashboard:a|x', 'old')
    const set = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new Error('quota') })
    try { writeDeviceSnapshot('dashboard:a|x', 'new') } finally { set.mockRestore() }
    expect(readDeviceSnapshot('dashboard:a|x', HOUR)).toBeNull()
  })

  it('壊れた控えは読まずに捨てる', () => {
    window.localStorage.setItem('lh:device-snapshot:dashboard:a|x', '{oops')
    expect(readDeviceSnapshot('dashboard:a|x', 12 * HOUR)).toBeNull()
    expect(window.localStorage.length).toBe(0)
  })

  it('アカウントを切り替えたら、ほかのアカウントの控えを捨てる', () => {
    writeDeviceSnapshot('dashboard:a|x', 1)
    writeDeviceSnapshot('store-today:a|2026-12-20', 2)
    writeDeviceSnapshot('dashboard:b|x', 3)
    window.localStorage.setItem('other', 'keep')
    forgetDeviceSnapshotsExcept(['dashboard:a|', 'store-today:a|'])
    expect(readDeviceSnapshot('dashboard:a|x', HOUR)?.value).toBe(1)
    expect(readDeviceSnapshot('store-today:a|2026-12-20', HOUR)?.value).toBe(2)
    expect(readDeviceSnapshot('dashboard:b|x', HOUR)).toBeNull()
    expect(window.localStorage.getItem('other')).toBe('keep')
  })

  it('ログアウトなどで共通の控えを捨てるとき、端末の控えもすべて捨てる', () => {
    writeDeviceSnapshot('dashboard:a|x', 1)
    clearCommonCaches()
    expect(readDeviceSnapshot('dashboard:a|x', HOUR)).toBeNull()
    clearDeviceReadSnapshots()
  })
})
