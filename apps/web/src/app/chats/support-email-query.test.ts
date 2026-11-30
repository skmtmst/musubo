import { describe, expect, it } from 'vitest'
import { buildSupportEmailInboxQuery } from '@/v8/inbox-chat/support-email-query'

describe('buildSupportEmailInboxQuery', () => {
  it('店を選ばないときは店の指定を付けずにメール問い合わせを取得する', () => {
    const query = new URLSearchParams(buildSupportEmailInboxQuery({
      status: 'all',
      query: '定期便',
    }))

    expect(query.get('channel')).toBe('email')
    expect(query.get('status')).toBe('all')
    expect(query.get('q')).toBe('定期便')
    expect(query.get('limit')).toBe('200')
    expect(query.has('account_id')).toBe(false)
    expect(query.has('lineAccountId')).toBe(false)
  })

  it('店を選んでいるときは account_id を付け、その店のメールだけを読む', () => {
    const query = new URLSearchParams(buildSupportEmailInboxQuery({ status: 'all', accountId: 'store-a' }))
    expect(query.get('account_id')).toBe('store-a')
    expect(query.has('lineAccountId')).toBe(false)
  })

  it('2ページ目以降はoffsetを付けて遡れる', () => {
    const first = new URLSearchParams(buildSupportEmailInboxQuery({ status: 'all' }))
    expect(first.has('offset')).toBe(false)

    const next = new URLSearchParams(buildSupportEmailInboxQuery({ status: 'all', offset: 200 }))
    expect(next.get('offset')).toBe('200')
    expect(next.get('limit')).toBe('200')
  })
})
