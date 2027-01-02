/**
 * 友だち追加URLの決まり（1件詳細・公開・本人テスト送信・宛先確認）の撮影・検証用モック応答。
 */
export function friendAddRuleWriteMock(method, pathname, query, publishFixture) {
  if (method !== 'POST') {
    return null
  }
  if (/^\/api\/friend-add-rules\/[^/]+\/publish$/.test(pathname)) {
    if (query.get('visualState') === 'error') {
      return {
        success: false,
        error: '公開前にテストを成功させてください',
      }
    }
    return publishFixture
  }
  if (/^\/api\/friend-add-rules\/[^/]+\/test-send$/.test(pathname)) {
    return {
      sent: 1,
      versionId: 'v-1',
      versionNumber: 1,
      recipientKind: 'self',
    }
  }
  return null
}

export function friendAddRuleReadMock(pathname, rules, options) {
  const recipientMatch = /^\/api\/friend-add-rules\/([^/]+)\/test-recipient$/.exec(pathname)
  if (recipientMatch) {
    const ruleId = decodeURIComponent(recipientMatch[1] ?? '')
    const found = rules.find((item) => item.id === ruleId)
    if (!found) {
      return { success: false, error: 'Not found' }
    }
    return {
      success: true,
      data: { available: true },
    }
  }

  const detailMatch = /^\/api\/friend-add-rules\/([^/]+)$/.exec(pathname)
  if (detailMatch && detailMatch[1] !== 'conflicts') {
    const ruleId = decodeURIComponent(detailMatch[1] ?? '')
    const found = rules.find((item) => item.id === ruleId)
    if (!found) {
      return { success: false, error: 'Not found' }
    }
    return {
      success: true,
      data: {
        rule: found,
        options,
        staffNotification: { status: 'connected', reason: null },
      },
    }
  }

  return null
}
