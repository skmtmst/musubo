/*
 * 見張りが開く画面に合わせて、店のスタイルの読みだけを差し替える（store-style.mjs）の契約試験。ブラウザは要らない。
 */
import { describe, expect, it } from 'vitest'

// @ts-expect-error 画面確認用のスクリプトは素のJS。型定義は持たない。
import { answerWithGuardStoreStyle, guardStoreStyleForRoute, prepareGuardStoreStyle } from '../../apps/web/scripts/v8-guard/store-style.mjs'

const STANDARD = JSON.stringify({ success: true, data: { style: 'standard', styleSelected: false } })

describe('見張りが開く画面に要る店のスタイル', () => {
  it.each([
    ['/restaurant-test/reservations', 'restaurant'],
    ['/restaurant-test/dashboard', 'restaurant'],
    ['/settings/booking-media', 'restaurant'],
    ['/settings/delivery', 'restaurant'],
    ['/settings/booking-media/', 'restaurant'],
    ['/settings/delivery/sub', 'restaurant'],
    ['/ec-commerce/', 'ec'],
    ['/ec-commerce', 'ec'],
    ['/ec-commerce?tab=connector', 'ec'],
    ['/ec-commerce/identity-candidates?candidate=ec-identity-1', 'ec'],
    ['http://127.0.0.1:4310/ec-commerce?tab=subscriptions', 'ec'],
  ])('%s は %s', (route, style) => {
    expect(guardStoreStyleForRoute(route)).toBe(style)
  })

  it.each(['/', '/friends', '/settings', '/restaurant-test/stores', '/restaurant-test/terms', '/restaurant-test/organization', '/ec-commerce-like', '/settings/delivery-other'])('%s はスタイルを変えない', (route) => {
    expect(guardStoreStyleForRoute(route)).toBeNull()
  })
})

describe('店のスタイルの読みの答え', () => {
  it('EC の画面では EC を選び終えた店として返す', () => {
    const body = JSON.parse(answerWithGuardStoreStyle('http://127.0.0.1:4310/ec-commerce', 'GET', '/api/dashboard/style?accountId=a', STANDARD))
    expect(body.data).toEqual({ style: 'ec', styleSelected: true })
  })

  it('飲食店の画面では飲食店を選び終えた店として返し、ほかの欄は残す', () => {
    const given = JSON.stringify({ success: true, data: { style: 'standard', styleSelected: false, accountId: 'a' } })
    for (const page of ['http://127.0.0.1:4310/restaurant-test/reservations', 'http://127.0.0.1:4310/settings/delivery']) {
      const body = JSON.parse(answerWithGuardStoreStyle(page, 'GET', '/api/dashboard/style?accountId=a', given))
      expect(body).toEqual({ success: true, data: { style: 'restaurant', styleSelected: true, accountId: 'a' } })
    }
  })

  it('対象外の画面・書き込み・別の口・失敗の答えはそのまま返す', () => {
    expect(answerWithGuardStoreStyle('http://127.0.0.1:4310/friends', 'GET', '/api/dashboard/style', STANDARD)).toBe(STANDARD)
    expect(answerWithGuardStoreStyle('http://127.0.0.1:4310/ec-commerce', 'PUT', '/api/dashboard/style', STANDARD)).toBe(STANDARD)
    expect(answerWithGuardStoreStyle('http://127.0.0.1:4310/ec-commerce', 'GET', '/api/friends', STANDARD)).toBe(STANDARD)
    const failed = JSON.stringify({ success: false, error: 'x' })
    expect(answerWithGuardStoreStyle('http://127.0.0.1:4310/ec-commerce', 'GET', '/api/dashboard/style', failed)).toBe(failed)
  })
})

describe('本物の偽APIサーバーへつなぐページ', () => {
  function stubPage(pageUrl: string) {
    let handler: ((route: unknown) => Promise<void>) | null = null
    const page = {
      url: () => pageUrl,
      route: async (_matcher: unknown, given: (route: unknown) => Promise<void>) => { handler = given },
    }
    return { page, handle: (route: unknown) => handler!(route) }
  }

  function stubRoute(method: string) {
    const seen: { fallback: boolean; fulfilled: null | { body: string } } = { fallback: false, fulfilled: null }
    return {
      seen,
      route: {
        request: () => ({ method: () => method, url: () => 'http://127.0.0.1:8788/api/dashboard/style?accountId=a' }),
        fetch: async () => ({ text: async () => STANDARD }),
        fallback: async () => { seen.fallback = true },
        fulfill: async (options: { body: string }) => { seen.fulfilled = options },
      },
    }
  }

  it('EC の画面では偽APIの答えを EC にして返す', async () => {
    const { page, handle } = stubPage('http://127.0.0.1:4310/ec-commerce')
    await prepareGuardStoreStyle(page)
    const { seen, route } = stubRoute('GET')
    await handle(route)
    expect(seen.fallback).toBe(false)
    expect(JSON.parse(seen.fulfilled!.body).data.style).toBe('ec')
  })

  it('飲食店の画面では偽APIの答えを飲食店にして返す', async () => {
    const { page, handle } = stubPage('http://127.0.0.1:4310/restaurant-test/tables')
    await prepareGuardStoreStyle(page)
    const { seen, route } = stubRoute('GET')
    await handle(route)
    expect(seen.fallback).toBe(false)
    expect(JSON.parse(seen.fulfilled!.body).data).toEqual({ style: 'restaurant', styleSelected: true })
  })

  it('対象外の画面と書き込みは偽APIへそのまま通す', async () => {
    for (const [url, method] of [['http://127.0.0.1:4310/friends', 'GET'], ['http://127.0.0.1:4310/ec-commerce', 'PUT']]) {
      const { page, handle } = stubPage(url)
      await prepareGuardStoreStyle(page)
      const { seen, route } = stubRoute(method)
      await handle(route)
      expect(seen.fallback).toBe(true)
      expect(seen.fulfilled).toBeNull()
    }
  })
})
