import { describe, expect, it } from 'vitest'
import { friendAddRuleReadMock, friendAddRuleWriteMock } from './friend-add-rules-mock.mjs'

describe('友だち追加URLの決まりの撮影モック応答', () => {
  const rules = [{ id: 'rule-shop', name: '店頭QR' }]
  const options = { routes: [], scenarios: [], tags: [] }
  const publishFixture = { id: 'rule-shop', versionNumber: 1 }

  it('存在する設定IDには詳細と本人テスト宛先の利用可を返し、未知IDにはNot foundを返す', () => {
    expect(friendAddRuleReadMock('/api/friend-add-rules/rule-shop', rules, options)).toEqual({
      success: true,
      data: {
        rule: rules[0],
        options,
        staffNotification: { status: 'connected', reason: null },
      },
    })
    expect(friendAddRuleReadMock('/api/friend-add-rules/rule-shop/test-recipient', rules, options)).toEqual({
      success: true,
      data: { available: true },
    })
    expect(friendAddRuleReadMock('/api/friend-add-rules/unknown', rules, options)).toEqual({
      success: false,
      error: 'Not found',
    })
    expect(friendAddRuleReadMock('/api/friend-add-rules/unknown/test-recipient', rules, options)).toEqual({
      success: false,
      error: 'Not found',
    })
  })

  it('公開と本人テスト送信のPOST応答を返し、無関係な経路はnullを返す', () => {
    expect(
      friendAddRuleWriteMock('POST', '/api/friend-add-rules/rule-shop/publish', new URLSearchParams(), publishFixture),
    ).toEqual(publishFixture)
    expect(
      friendAddRuleWriteMock(
        'POST',
        '/api/friend-add-rules/rule-shop/publish',
        new URLSearchParams('visualState=error'),
        publishFixture,
      ),
    ).toEqual({
      success: false,
      error: '公開前にテストを成功させてください',
    })
    expect(
      friendAddRuleWriteMock('POST', '/api/friend-add-rules/rule-shop/test-send', new URLSearchParams(), publishFixture),
    ).toEqual({
      sent: 1,
      versionId: 'v-1',
      versionNumber: 1,
      recipientKind: 'self',
    })
    expect(
      friendAddRuleWriteMock('GET', '/api/friend-add-rules/rule-shop/test-send', new URLSearchParams(), publishFixture),
    ).toBeNull()
  })
})
