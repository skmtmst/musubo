// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAdminSession } from '@/lib/admin-session'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import { candidateLookupPaths, candidateLookups, scenarioReferenceData } from './scenario-reference-data'

/*
  選ぶ候補の一覧を読む口と「もう一度読み込む」で捨てる道は、同じ1か所の定義から作る。
  読む口を足しても道が捨てる対象に入っていなければ、ここで落ちる。
*/
const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
const sample = { items: [], total: 0 }
const net = vi.fn(async () => ok(sample))
const account = 'lookup-account'
const entries = Object.entries(candidateLookups)
const pathOf = (input: unknown) => new URL(String(input instanceof Request ? input.url : input), 'http://localhost').pathname

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  clearAdminSession()
  clearApiReadCache()
  localStorage.setItem('lh_csrf', 'login-a')
  net.mockReset().mockImplementation(async () => ok(sample))
  vi.stubGlobal('fetch', net)
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('選ぶ候補の読む口と捨てる道', () => {
  it('捨てる道の一覧は、読む口がそれぞれ書いた道とちょうど同じ', () => {
    expect(new Set(candidateLookupPaths())).toEqual(new Set(entries.map(([, read]) => read.lookupPath)))
  })

  it.each(entries)('%s は書いた道へ通信する', async (_name, read) => {
    scenarioReferenceData.forgetLookups(account)
    await read(account).catch(() => undefined)
    expect(net).toHaveBeenCalled()
    for (const [input] of net.mock.calls as unknown as [unknown][]) expect(pathOf(input).startsWith(read.lookupPath)).toBe(true)
  })

  it.each(entries)('%s は読み直すと取得中の便に相乗りせず新しく通信する', async (_name, read) => {
    scenarioReferenceData.forgetLookups(account)
    let finish!: (response: Response) => void
    net.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
    const first = read(account).catch(() => undefined)
    scenarioReferenceData.forgetLookups(account)
    const retry = read(account).catch(() => undefined)
    finish(ok(sample))
    await Promise.all([first, retry])
    expect(net).toHaveBeenCalledTimes(2)
  })
})
