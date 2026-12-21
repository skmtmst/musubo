// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { clearDeviceReadSnapshots, forgetDeviceSnapshotsExcept, readDeviceSnapshot, writeDeviceSnapshot } from './device-read-snapshot'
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
