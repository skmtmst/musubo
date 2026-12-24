import { beforeAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { AutoReplyConflictPair } from './api'

let fetchApi: typeof import('./api').fetchApi
let downloadApiFile: typeof import('./api').downloadApiFile
let ApiError: typeof import('./api').ApiError
let extractApiErrorMessage: typeof import('./api').extractApiErrorMessage
let extractApiErrorCode: typeof import('./api').extractApiErrorCode
let extractApiErrorData: typeof import('./api').extractApiErrorData
let extractFeatureDisabledDetail: typeof import('./api').extractFeatureDisabledDetail
let shouldAnnounceFeatureDisabled: typeof import('./api').shouldAnnounceFeatureDisabled
let eventsApi: typeof import('./api').eventsApi
let webinarApi: typeof import('./api').webinarApi
let bookingApi: typeof import('./api').bookingApi
let api: typeof import('./api').api
let describeSaveFailure: typeof import('./api').describeSaveFailure

beforeAll(async () => {
  process.env.NEXT_PUBLIC_API_URL = 'https://worker.example.com'
  ;({
    fetchApi,
    downloadApiFile,
    ApiError,
    extractApiErrorMessage,
    extractApiErrorCode,
    extractApiErrorData,
    extractFeatureDisabledDetail,
    shouldAnnounceFeatureDisabled,
    eventsApi,
    webinarApi,
    bookingApi,
    api,
    describeSaveFailure,
  } = await import('./api'))
})

describe('api.audit attention filter', () => {
  it('sends the server-side union flag with the selected account and pagination', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: { items: [], pagination: { total: 0, limit: 20, offset: 20 } } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)

    await api.audit.events({ lineAccountId: 'account/a', attention: true, limit: 20, offset: 20 })

    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      'https://worker.example.com/api/audit/events?lineAccountId=account%2Fa&attention=true&limit=20&offset=20',
    ])
  })
})

describe('クーポンQRの書き出し', () => {
  it('画像の形式・大きさと紙の大きさを認証付きJSONでサーバーへ渡す', async () => {
    const fetchSpy = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response('file'))
    vi.stubGlobal('fetch', fetchSpy)
    await api.entryRoutes.qrImage('route/a', 'svg', 'large')
    await api.entryRoutes.qrPdf('route/a', 'A5')
    expect(fetchSpy.mock.calls.map(([url, init]) => [url, init?.method, init?.credentials, init?.body])).toEqual([
      ['https://worker.example.com/api/entry-routes/route%2Fa/qr-image', 'POST', 'include', JSON.stringify({ format: 'svg', size: 'large' })],
      ['https://worker.example.com/api/entry-routes/route%2Fa/qr-pdf', 'POST', 'include', JSON.stringify({ paper: 'A5' })],
    ])
    expect(fetchSpy.mock.calls[0][1]?.headers).toMatchObject({ 'Content-Type': 'application/json' })
  })
})

describe('bookingApi 予約設備CRUD', () => {
  it('accountをqueryへ固定し、版付きPATCH/DELETEを送る', async () => {
    const fetchSpy = vi.fn(async (_url: string | URL | Request) => new Response(
      JSON.stringify({ success: true, data: {} }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)

    await bookingApi.createResource('account/1', { name: '個室', type: 'room', capacity: 2 })
    await bookingApi.updateResource('account/1', 'resource/1', { expectedVersion: 3, isActive: false })
    await bookingApi.deleteResource('account/1', 'resource/1', 4)

    expect(fetchSpy.mock.calls.map(([url]) => String(url))).toEqual([
      'https://worker.example.com/api/booking/admin/resources?account_id=account%2F1',
      'https://worker.example.com/api/booking/admin/resources/resource/1?account_id=account%2F1',
      'https://worker.example.com/api/booking/admin/resources/resource/1?account_id=account%2F1',
    ])
    expect(fetchSpy.mock.calls[1]?.[1]).toMatchObject({
      method: 'PATCH', body: JSON.stringify({ expectedVersion: 3, isActive: false }),
    })
    expect(fetchSpy.mock.calls[2]?.[1]).toMatchObject({
      method: 'DELETE', body: JSON.stringify({ expectedVersion: 4 }),
    })
  })

  it('メニュー資源割当をaccount・menu・version付きPUTで送る', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: { id: 'menu/1', version: 4, resources: [] } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)
    await bookingApi.saveMenuResources('account/1', 'menu/1', {
      expectedVersion: 3, resources: [{ resourceId: 'room/1', quantity: 2 }],
    })
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://worker.example.com/api/booking/admin/menus/menu/1/resources?account_id=account%2F1',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ expectedVersion: 3, resources: [{ resourceId: 'room/1', quantity: 2 }] }),
      }),
    )
  })
})

describe('api.nenMembers の写真審査運用契約', () => {
  it('集計・派生画像・一括審査を選択中アカウントと冪等キー付きで呼ぶ', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: { items: [], jobs: [], knownUrls: [] } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)

    await api.nenMembers.photoReviewMetrics('account/1')
    await api.nenMembers.photoAssetStatus('photo/1', 'account/1')
    await api.nenMembers.photoDerivatives('photo/1', 'account/1')
    await api.nenMembers.processPhotoAssets('photo/1', {
      lineAccountId: 'account/1', expectedVersion: 3, operation: 'review',
    }, 'asset-key-123')
    await api.nenMembers.bulkReviewPhotos({
      lineAccountId: 'account/1',
      decisions: [{
        photoId: 'photo/1', decision: 'approve', expectedVersion: 3,
        reasonCode: null, reasonNote: null,
      }],
    }, 'bulk-key-123')

    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      'https://worker.example.com/api/nen-members/photos/review-metrics?accountId=account%2F1',
      'https://worker.example.com/api/nen-members/photos/photo%2F1/assets/status?accountId=account%2F1',
      'https://worker.example.com/api/nen-members/photos/photo%2F1/assets/derivatives?accountId=account%2F1',
      'https://worker.example.com/api/nen-members/photos/photo%2F1/assets/process',
      'https://worker.example.com/api/nen-members/photos/decisions/bulk',
    ])
    expect(fetchSpy.mock.calls[3]?.[1]).toMatchObject({
      method: 'POST', headers: { 'Idempotency-Key': 'asset-key-123' },
    })
    expect(fetchSpy.mock.calls[4]?.[1]).toMatchObject({
      method: 'POST', headers: { 'Idempotency-Key': 'bulk-key-123' },
    })
  })

  it('原本は写真専用の再認証後に一回用URLを取得してblobとして読む', async () => {
    const fetchSpy = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('/original-download/token')) {
        return new Response('image-bytes', { status: 200, headers: { 'content-type': 'image/jpeg' } })
      }
      return new Response(JSON.stringify({
        success: true,
        data: String(url).endsWith('/api/auth/step-up')
          ? { token: 'step-token', purpose: 'photo.original.download', expiresAt: '2026-09-07T02:00:00Z' }
          : { downloadUrl: '/api/nen-members/photos/original-download/token?accountId=account-1', expiresAt: '2026-09-07T02:00:00Z', oneTime: true },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchSpy)

    const grant = await api.nenMembers.photoOriginalStepUp({ method: 'totp', value: '123456' })
    const issued = await api.nenMembers.issuePhotoOriginalDownload(
      'photo-1', { lineAccountId: 'account-1', expectedVersion: 2 }, grant.data.token, 'original-key-123',
    )
    const image = await api.nenMembers.downloadPhotoOriginal(issued.data.downloadUrl)

    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST', body: JSON.stringify({ code: '123456', purpose: 'photo.original.download' }),
    })
    expect(fetchSpy.mock.calls[1]?.[1]).toMatchObject({
      method: 'POST',
      headers: { 'X-Step-Up-Token': 'step-token', 'Idempotency-Key': 'original-key-123' },
    })
    expect(await image.text()).toBe('image-bytes')
  })
})

describe('api.conversions の 管理画面一覧・レポート契約', () => {
  it('期間と選択中アカウントを新しい一覧・レポート・CSVへ渡す', async () => {
    const fetchSpy = vi.fn(async (url: string | URL | Request) => {
      const path = String(url)
      if (path.includes('/export?')) {
        return new Response('期間開始,成果地点名\r\n', {
          status: 200,
          headers: { 'content-type': 'text/csv' },
        })
      }
      return new Response(JSON.stringify({ success: true, data: {} }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchSpy)

    const range = { from: '2026-08-09', to: '2026-09-07', lineAccountId: 'account/a' }
    await api.conversions.definitions({ ...range, limit: 100 })
    await api.conversions.definitionReport(range)
    const csv = await api.conversions.exportDefinitions(range)

    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      'https://worker.example.com/api/conversions/definitions?from=2026-08-09&to=2026-09-07&lineAccountId=account%2Fa&limit=100',
      'https://worker.example.com/api/conversions/report?from=2026-08-09&to=2026-09-07&lineAccountId=account%2Fa',
      'https://worker.example.com/api/conversions/export?from=2026-08-09&to=2026-09-07&lineAccountId=account%2Fa',
    ])
    expect(await csv.text()).toContain('成果地点名')
  })

  it('重い試算へ中断シグナルを渡す', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: {} }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)
    const controller = new AbortController()

    await api.conversions.previewDefinition({
      sourceType: 'ec.order.confirmed',
      sourceConfig: {},
      lineAccountId: 'account-1',
      deduplicationMode: 'once_per_friend',
      valueMode: 'source',
    }, { signal: controller.signal })

    expect(fetchSpy).toHaveBeenCalledWith(
      'https://worker.example.com/api/conversions/definitions/preview',
      expect.objectContaining({ signal: controller.signal }),
    )
  })
})

describe('api.conversions の旧口・取得更新停止記録の契約(N-254/N-255)', () => {
  it('更新と停止は版を送り、記録は冪等キーを送る', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: {} }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)

    await api.conversions.updatePoint('point/1', { name: '新名', expectedVersion: 3 })
    await api.conversions.deletePoint('point/1', 4)
    await api.conversions.track({ conversionPointId: 'point/1', friendId: 'friend/1', idempotencyKey: 'order-1' })

    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      'https://worker.example.com/api/conversions/points/point/1',
      'https://worker.example.com/api/conversions/points/point/1?expectedVersion=4',
      'https://worker.example.com/api/conversions/track',
    ])
    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({
      method: 'PUT', body: JSON.stringify({ name: '新名', expectedVersion: 3 }),
    })
    expect(fetchSpy.mock.calls[1]?.[1]).toMatchObject({ method: 'DELETE' })
    expect(fetchSpy.mock.calls[2]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ conversionPointId: 'point/1', friendId: 'friend/1', idempotencyKey: 'order-1' }),
    })
  })
})

describe('api.friends の管理画面検索・本人照合契約', () => {
  it('14軸のAND/ORを同じ条件JSONで一覧へ渡す', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: { items: [], total: 0 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)
    const conditions = {
      all: [{ kind: 'name' as const, op: 'contains', value: '田中' }],
      any: [{ kind: 'reminder' as const, op: 'exists' }],
      visibility: 'visible_only' as const,
    }

    await api.friends.list({ accountId: 'account/1', conditions })

    const url = new URL(String(fetchSpy.mock.calls[0]?.[0]))
    expect(url.pathname).toBe('/api/friends')
    expect(url.searchParams.get('lineAccountId')).toBe('account/1')
    expect(JSON.parse(String(url.searchParams.get('conditions')))).toEqual(conditions)
  })

  it('友だち用保存検索、採用値つき候補、統合解除を正規URLへ送る', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: { items: [], total: 0 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)

    await api.friendSavedViews.list('account/1')
    await api.identityCandidates.getFriendDuplicate('candidate/1')
    await api.identityCandidates.decideFriendDuplicate('candidate/1', {
      expectedVersion: 2,
      decision: 'linked',
      reason: '本人確認済み',
      profileSelections: [{ fieldKey: 'display_name', sourceFriendId: 'friend-1', updateMode: 'fixed' }],
    })
    await api.mergedPeople.updateProfileValues('person/1', {
      expectedRevision: 4,
      selections: [{
        fieldKey: 'display_name',
        candidateId: `pc_${'a'.repeat(64)}`,
        updateMode: 'fixed',
      }],
    })
    await api.mergedPeople.unlink('person/1', 'friend/1', { expectedRevision: 4, reason: '別人と確認' })

    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      'https://worker.example.com/api/friends/saved-views?lineAccountId=account%2F1',
      'https://worker.example.com/api/friends/duplicates/candidate%2F1',
      'https://worker.example.com/api/friends/duplicates/candidate%2F1',
      'https://worker.example.com/api/friends/people/person%2F1/profile-values',
      'https://worker.example.com/api/friends/people/person%2F1/links/friend%2F1',
    ])
    expect(fetchSpy.mock.calls[2]?.[1]).toMatchObject({ method: 'PATCH' })
    expect(fetchSpy.mock.calls[3]?.[1]).toMatchObject({
      method: 'PATCH',
      body: JSON.stringify({
        expectedRevision: 4,
        selections: [{
          fieldKey: 'display_name',
          candidateId: `pc_${'a'.repeat(64)}`,
          updateMode: 'fixed',
        }],
      }),
    })
    expect(fetchSpy.mock.calls[4]?.[1]).toMatchObject({
      method: 'DELETE',
      body: JSON.stringify({ expectedRevision: 4, reason: '別人と確認' }),
    })
  })
})

describe('api.autoReplies の 管理画面 集計・下書き契約', () => {
  it('選択中のLINEアカウントを競合集計へ渡す', async () => {
    const conflict: AutoReplyConflictPair = {
      leftAutoReplyId: 'auto-reply-1',
      rightAutoReplyId: 'auto-reply-2',
      winnerAutoReplyId: 'auto-reply-1',
      certainty: 'certain',
      reason: '同じ言葉に一致します',
    }
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: { conflicts: [conflict], conflictCount: 1 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)

    const response = await api.autoReplies.summary('account/a')

    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      'https://worker.example.com/api/auto-replies/conflicts?accountId=account%2Fa',
    )
    expect(response).toMatchObject({
      success: true,
      data: { conflicts: [conflict], conflictCount: 1 },
    })
  })

  it('下書き保存に現在の版と追加設定を含める', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: {} }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)
    const input = {
      keyword: '予約',
      matchType: 'contains' as const,
      responseType: 'text',
      responseContent: '承りました',
      templateId: null,
      lineAccountId: 'account-1',
      activeFrom: null,
      activeUntil: null,
      cooldownMinutes: null,
      skipWhenOperatorActive: false,
      priority: 2,
      messageKinds: null,
      friendConditions: null,
      actions: null,
      responseWeekdays: null,
      responseHolidayRule: null,
      oncePerFriend: false,
      keywords: null,
      respondToAll: false,
      name: '予約変更',
      keywordMatchMode: 'any' as const,
      folderId: null,
      internalMemo: '一次対応',
      replyDelaySeconds: 30,
      unmatchedAction: { type: 'notify_operator' },
      expectedVersion: 3,
    }

    await api.autoReplies.saveDraft('reply/1', input)

    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      'https://worker.example.com/api/auto-replies/reply/1/draft',
    )
    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({
      method: 'PUT',
      body: JSON.stringify(input),
    })
  })
})

describe('api.scenarios の一括プレビュー', () => {
  it('古い取得を止めるAbortSignalを渡す', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: { startAt: '', steps: [] } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)
    const controller = new AbortController()

    await api.scenarios.preview('scenario/a', '2026-09-08T10:00:00+09:00', controller.signal)

    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      'https://worker.example.com/api/scenarios/scenario/a/preview?startAt=2026-09-08T10%3A00%3A00%2B09%3A00',
    )
    expect(fetchSpy.mock.calls[0]?.[1]?.signal).toBe(controller.signal)
  })
})

describe('api.commonVars の詳細・差し替え契約', () => {
  it('選択中のアカウント、版、確認時の使用先世代を各APIへ渡す', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: {} }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)

    await api.commonVars.detail('var/1', 'account/a')
    await api.commonVars.impactPreview('var/1', 'account/a', '新しい値', 3)
    await api.commonVars.replacementCandidates('var/1', 'account/a')
    await api.commonVars.replacementImpact('var/1', 'account/a', 'var/2')
    await api.commonVars.replace('var/1', 'account/a', {
      replacementId: 'var/2',
      expectedVersion: 3,
      expectedRevision: 'revision-1',
    })

    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      'https://worker.example.com/api/common-vars/var/1?accountId=account%2Fa',
      'https://worker.example.com/api/common-vars/var/1/impact-preview',
      'https://worker.example.com/api/common-vars/var/1/replace',
      'https://worker.example.com/api/common-vars/var/1/replace',
      'https://worker.example.com/api/common-vars/var/1/replace',
    ])
    expect(JSON.parse(String(fetchSpy.mock.calls[1]?.[1]?.body))).toEqual({
      accountId: 'account/a', nextValue: '新しい値', expectedVersion: 3,
    })
    expect(JSON.parse(String(fetchSpy.mock.calls[2]?.[1]?.body))).toEqual({ accountId: 'account/a' })
    expect(JSON.parse(String(fetchSpy.mock.calls[3]?.[1]?.body))).toEqual({
      accountId: 'account/a', replacementId: 'var/2',
    })
    expect(JSON.parse(String(fetchSpy.mock.calls[4]?.[1]?.body))).toEqual({
      accountId: 'account/a', replacementId: 'var/2', expectedVersion: 3,
      expectedRevision: 'revision-1', apply: true,
    })
  })
})

describe('api.nenCampaigns.createColumn', () => {
  it('sends only the selected account query and the public create fields', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: { id: 'column-1' } }),
      { status: 201, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)

    await api.nenCampaigns.createColumn('account/a', {
      title: '鹿肉の選び方',
      category: '食事',
      excerpt: '原材料表示の基本',
      articleUrl: 'https://example.com/columns/guide',
      imageUrl: null,
      publishedAt: null,
    })

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      'https://worker.example.com/api/nen-campaigns/columns?lineAccountId=account%2Fa',
    )
    const init = fetchSpy.mock.calls[0]?.[1]
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({
      title: '鹿肉の選び方',
      category: '食事',
      excerpt: '原材料表示の基本',
      articleUrl: 'https://example.com/columns/guide',
      imageUrl: null,
      publishedAt: null,
    })
  })

  it('紹介文保存はnenCampaignsの1経路だけで成功と失敗を返す', async () => {
    const fetchSpy = vi.fn()
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ success: true }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ))
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ success: false, error: '保存できませんでした' }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      ))
    vi.stubGlobal('fetch', fetchSpy)

    await expect(api.nenCampaigns.updateColumnMessage('account/a', 'column/a', '紹介文'))
      .resolves.toEqual({ success: true })
    await expect(api.nenCampaigns.updateColumnMessage('account/a', 'column/a', ''))
      .rejects.toThrow('保存できませんでした')

    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      'https://worker.example.com/api/nen-campaigns/columns/column%2Fa/message?lineAccountId=account%2Fa',
      'https://worker.example.com/api/nen-campaigns/columns/column%2Fa/message?lineAccountId=account%2Fa',
    ])
    expect(fetchSpy.mock.calls.every(([, init]) => init?.method === 'PUT')).toBe(true)
  })
})

describe('api.nenCampaigns metrics', () => {
  it('reads every NEN metric from the selected account and sends retry version and reason', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: {} }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)

    await api.nenCampaigns.flowMetrics('account/a')
    await api.nenCampaigns.columnMetrics('account/a')
    await api.nenCampaigns.petMetrics('account/a')
    await api.nenCampaigns.deliveries('account/a', { status: 'failed', cursor: '50' })
    await api.nenCampaigns.delivery('delivery/a', 'account/a')
    await api.nenCampaigns.retryDelivery('delivery/a', { lineAccountId: 'account/a', expectedVersion: 3, reason: '送信先を確認済み' })

    expect(fetchSpy.mock.calls.map((call) => call[0])).toEqual([
      'https://worker.example.com/api/nen-campaigns/metrics/flows?lineAccountId=account%2Fa&days=30',
      'https://worker.example.com/api/nen-campaigns/metrics/columns?lineAccountId=account%2Fa&days=30',
      'https://worker.example.com/api/nen-campaigns/metrics/pets?lineAccountId=account%2Fa&days=30',
      'https://worker.example.com/api/nen-campaigns/deliveries?lineAccountId=account%2Fa&days=30&limit=50&status=failed&cursor=50',
      'https://worker.example.com/api/nen-campaigns/deliveries/delivery%2Fa?lineAccountId=account%2Fa',
      'https://worker.example.com/api/nen-campaigns/deliveries/delivery%2Fa/retry',
    ])
    expect(fetchSpy.mock.calls[5]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ lineAccountId: 'account/a', expectedVersion: 3, reason: '送信先を確認済み' }),
    })
  })
})

describe('webinarApi notifications', () => {
  it('設定保存とテスト送信を専用APIへ渡す', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: {} }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)
    const input = {
      registrationEnabled: true,
      dayBeforeEnabled: true,
      dayBeforeTime: '20:00',
      hourBeforeEnabled: true,
      hourBeforeMinutes: 60,
      startEnabled: true,
      missedEnabled: true,
      missedTime: '10:00',
      completedEnabled: true,
    }

    await webinarApi.saveNotifications('webinar/1', input)
    await webinarApi.testNotifications('webinar/1')

    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      'https://worker.example.com/api/webinars/webinar/1/notifications',
    )
    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({
      method: 'PUT',
      body: JSON.stringify(input),
    })
    expect(fetchSpy.mock.calls[1]?.[0]).toBe(
      'https://worker.example.com/api/webinars/webinar/1/notifications/test',
    )
    expect(fetchSpy.mock.calls[1]?.[1]).toMatchObject({ method: 'POST' })
  })
})

describe('webinarApi list data', () => {
  it('一覧とフォルダ集計を選択中のLINE公式アカウントへ絞る', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: [] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)

    await webinarApi.list('account/1')
    await webinarApi.folders('account/1')
    await webinarApi.createFolder('account/1', { name: '商品説明' })
    await webinarApi.updateFolder('account/1', 'folder/1', { name: '導入事例' })
    await webinarApi.deleteFolder('account/1', 'folder/1')

    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      'https://worker.example.com/api/webinars?account_id=account%2F1',
    )
    expect(fetchSpy.mock.calls[1]?.[0]).toBe(
      'https://worker.example.com/api/folders?kind=webinar&account_id=account%2F1',
    )
    expect(fetchSpy.mock.calls[2]?.[1]).toMatchObject({
      method: 'POST', body: JSON.stringify({ kind: 'webinar', accountId: 'account/1', name: '商品説明' }),
    })
    expect(fetchSpy.mock.calls[3]?.[0]).toBe('https://worker.example.com/api/folders/folder%2F1')
    expect(fetchSpy.mock.calls[3]?.[1]).toMatchObject({
      method: 'PATCH', body: JSON.stringify({ accountId: 'account/1', name: '導入事例' }),
    })
    expect(fetchSpy.mock.calls[4]?.[0]).toBe(
      'https://worker.example.com/api/folders/folder%2F1?account_id=account%2F1',
    )
    expect(fetchSpy.mock.calls[4]?.[1]).toMatchObject({ method: 'DELETE' })
  })
})

describe('api.affiliates.paymentSummaries', () => {
  it('選択中のLINE公式アカウントを必ずクエリへ含める', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: [] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)

    await api.affiliates.paymentSummaries('account/1')

    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      'https://worker.example.com/api/affiliate-payments?lineAccountId=account%2F1',
    )
  })

  it('締めから明細・再認証つきCSVまでアカウント、版、再実行キーを渡す', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: { token: 'step-up-token', downloadUrl: '/download' } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)

    const period = {
      periodFrom: '2026-08-01T00:00:00.000Z',
      periodTo: '2026-08-31T23:59:59.999Z',
    }
    await api.affiliates.settlementPreview('account/1', period)
    await api.affiliates.closeSettlement({
      lineAccountId: 'account/1', ...period, expectedPreviewVersion: 'a'.repeat(64),
    }, 'settlement-key-1')
    await api.affiliates.createPayoutBatch({
      lineAccountId: 'account/1', settlementId: 'settlement/1', expectedVersion: 1, bankFormat: 'zengin_csv',
    }, 'batch-key-1')
    await api.affiliates.payoutStepUp({ method: 'totp', value: '123456' })
    await api.affiliates.exportPayoutBatch(
      'batch/1', { lineAccountId: 'account/1', expectedVersion: 1 }, 'step-up-token', 'export-key-1',
    )
    await api.affiliates.createStatement({
      lineAccountId: 'account/1', settlementId: 'settlement/1', affiliateId: 'affiliate/1', expectedVersion: 1,
    }, 'statement-key-1')

    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      'https://worker.example.com/api/affiliate-settlements/preview?lineAccountId=account%2F1&periodFrom=2026-08-01T00%3A00%3A00.000Z&periodTo=2026-08-31T23%3A59%3A59.999Z',
      'https://worker.example.com/api/affiliate-settlements',
      'https://worker.example.com/api/affiliate-payout-batches',
      'https://worker.example.com/api/auth/step-up',
      'https://worker.example.com/api/affiliate-payout-batches/batch%2F1/export',
      'https://worker.example.com/api/affiliate-statements',
    ])
    expect(fetchSpy.mock.calls[1]?.[1]?.headers).toEqual(expect.objectContaining({ 'Idempotency-Key': 'settlement-key-1' }))
    expect(fetchSpy.mock.calls[2]?.[1]?.headers).toEqual(expect.objectContaining({ 'Idempotency-Key': 'batch-key-1' }))
    expect(JSON.parse(String(fetchSpy.mock.calls[3]?.[1]?.body))).toEqual({ code: '123456', purpose: 'affiliate.payout.export' })
    expect(fetchSpy.mock.calls[4]?.[1]?.headers).toEqual(expect.objectContaining({
      'Idempotency-Key': 'export-key-1', 'X-Step-Up-Token': 'step-up-token',
    }))
    expect(fetchSpy.mock.calls[5]?.[1]?.headers).toEqual(expect.objectContaining({ 'Idempotency-Key': 'statement-key-1' }))
  })
})

describe('api.mileage reward draft contract', () => {
  it('版IDつきのPATCHで保存し、確認ヘッダーを付けて公開する', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: { id: 'reward/1' } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)
    const draft = {
      name: '先行案内',
      rewardKind: 'early_access' as const,
      requiredMiles: 500,
      commonActionVersionId: 'action-version-1',
    }

    await api.mileage.createRewardDraft('reward/1', 'account 1')
    await api.mileage.saveRewardDraft('reward/1', 'account 1', 'draft-version-1', 3, draft)
    await api.mileage.publishReward('reward/1', 'account 1', 'draft-version-1', 3)

    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      'https://worker.example.com/api/mileage/rewards/reward%2F1/draft',
      'https://worker.example.com/api/mileage/rewards/reward%2F1/draft',
      'https://worker.example.com/api/mileage/rewards/reward%2F1/publish',
    ])
    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ accountId: 'account 1' }),
    })
    expect(fetchSpy.mock.calls[1]?.[1]).toMatchObject({
      method: 'PATCH',
      body: JSON.stringify({
        accountId: 'account 1',
        expectedVersionId: 'draft-version-1',
        expectedRevision: 3,
        draft,
      }),
    })
    expect(fetchSpy.mock.calls[2]?.[1]).toMatchObject({
      method: 'POST',
      headers: expect.objectContaining({
        'X-Confirm-Irreversible': 'mileage-reward-publish',
      }),
    })
  })
})

describe('api.mileage rules contract(#532/#521)', () => {
  it('旧マイルールの作成は選択中のLINEアカウントIDを送る', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: { id: 'rule-1' } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)

    await api.mileage.createRule({
      name: '予約してくれたら 300 マイル',
      eventType: 'booking_created',
      source: null,
      amount: 300,
      initialStatus: 'available',
      conditions: {},
      validFrom: null,
      validUntil: null,
      lineAccountId: 'account/1',
    })

    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      'https://worker.example.com/api/mileage/rules',
    ])
    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toMatchObject({
      lineAccountId: 'account/1',
    })
  })
})

describe('api.mileage 管理画面 admin contract', () => {
  it('残高・付与ルールを選択中アカウントで読み、下書きを版付きで保存する', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: {} }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)
    const draft = {
      name: '予約で300マイル',
      eventType: 'booking_created',
      source: 'booking',
      amount: 300,
      initialStatus: 'available' as const,
      validFrom: null,
      validUntil: null,
      expiresAfterDays: 365,
      cancellationEventTypes: ['booking_cancelled'],
      targetConditions: null,
      sortOrder: 1,
    }

    await api.mileage.friendsV6({ accountId: 'account/1', search: '高橋', limit: 20, offset: 20 })
    await api.mileage.earningRulesV6({ accountId: 'account/1', limit: 20, offset: 0 })
    await api.mileage.saveEarningRuleDraft('rule/1', {
      accountId: 'account/1', expectedVersion: 2, draft,
    })

    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      'https://worker.example.com/api/mileage/friends?accountId=account%2F1&search=%E9%AB%98%E6%A9%8B&limit=20&offset=20',
      'https://worker.example.com/api/mileage/earning-rules?accountId=account%2F1&limit=20&offset=0',
      'https://worker.example.com/api/mileage/earning-rules/rule%2F1/draft',
    ])
    expect(fetchSpy.mock.calls[2]?.[1]).toMatchObject({
      method: 'PATCH',
      body: JSON.stringify({ accountId: 'account/1', expectedVersion: 2, draft }),
    })
  })

  it('手動増減へ期限と自動通知の指定を渡す', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: {} }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)

    await api.mileage.adjust({
      accountId: 'account-1', friendId: 'friend-1', direction: 'increase', amount: 300,
      reasonCategory: 'campaign', reason: '来店キャンペーン',
      expiresAt: '2099-12-31T14:59:59.000Z', notifyFriend: true,
    }, 'mileage-adjustment-test-1')

    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      headers: expect.objectContaining({
        'Idempotency-Key': 'mileage-adjustment-test-1',
        'X-Confirm-Irreversible': 'mileage-adjustment',
      }),
    })
    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toMatchObject({
      expiresAt: '2099-12-31T14:59:59.000Z', notifyFriend: true,
    })
  })
})

describe('eventsApi.createSlots', () => {
  const slots = Array.from({ length: 450 }, (_, index) => ({
    starts_at: new Date(Date.UTC(2099, 0, 1, 0, index)).toISOString(),
    ends_at: new Date(Date.UTC(2099, 0, 1, 0, index + 1)).toISOString(),
    capacity: null,
  }))

  it('450 slots are posted sequentially in 400/50 chunks', async () => {
    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      const sent = JSON.parse(init?.body as string) as { slots: unknown[] }
      return new Response(JSON.stringify({ items: sent.slots }), { status: 201 })
    })
    vi.stubGlobal('fetch', fetchSpy)

    const response = await eventsApi.createSlots('account', 'event', slots)

    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(fetchSpy.mock.calls.map((call) => JSON.parse(call[1]?.body as string).slots.length)).toEqual([400, 50])
    expect(response.items).toHaveLength(450)
  })

  it('reports how many slots were added when a later chunk fails', async () => {
    const fetchSpy = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: slots.slice(0, 400) }), { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
    vi.stubGlobal('fetch', fetchSpy)

    await expect(eventsApi.createSlots('account', 'event', slots)).rejects.toThrow('400件まで追加されました')
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('501 slots are rejected before posting anything (点検#520の中9)', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ items: [] }), { status: 201 }))
    vi.stubGlobal('fetch', fetchSpy)
    const many = Array.from({ length: 501 }, (_, index) => ({
      starts_at: new Date(Date.UTC(2099, 0, 1, 0, index)).toISOString(),
      ends_at: new Date(Date.UTC(2099, 0, 1, 0, index + 1)).toISOString(),
      capacity: null,
    }))

    await expect(eventsApi.createSlots('account', 'event', many)).rejects.toThrow('500件を超える一括作成はできません')
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('500 slots are accepted and posted in 400/100 chunks (点検#520の中9補足)', async () => {
    // 500 と 400 の出どころ:
    // - 500 はクライアント側の誤指定ガード(createSlots の例外。作業で導入。
    //   「誤指定で何千件も作らないよう」以外の根拠は無い)。
    // - 400 はサーバ側の1口上限(apps/worker/src/routes/events.ts の
    //   `body.slots.length > 400` → 422)に合わせた分割幅。
    // 500 ちょうどは受け付けて 400+100 の2口で送る。どちらかの数を変えたら
    // この試験が壊れる(数を合わせた契約)。
    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      const sent = JSON.parse(init?.body as string) as { slots: unknown[] }
      return new Response(JSON.stringify({ items: sent.slots }), { status: 201 })
    })
    vi.stubGlobal('fetch', fetchSpy)
    const exactly500 = Array.from({ length: 500 }, (_, index) => ({
      starts_at: new Date(Date.UTC(2099, 0, 1, 0, index)).toISOString(),
      ends_at: new Date(Date.UTC(2099, 0, 1, 0, index + 1)).toISOString(),
      capacity: null,
    }))

    const response = await eventsApi.createSlots('account', 'event', exactly500)

    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(fetchSpy.mock.calls.map((call) => JSON.parse(call[1]?.body as string).slots.length)).toEqual([400, 100])
    expect(response.items).toHaveLength(500)
  })
})

describe('api.friendAddRules 管理画面 data contract', () => {
  it('一覧・競合・実行結果を選択中アカウントとカーソルへ結びつける', async () => {
    const spy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: { items: [], summary: {}, nextCursor: null } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', spy)

    await api.friendAddRules.list('account 1', 'first_time', { status: 'published', cursor: 'next/cursor', limit: 20 })
    await api.friendAddRules.conflicts('account 1', 'first_time')
    await api.friendAddRules.runs('account 1', { status: 'failed', ruleId: 'rule/1', cursor: 'run/cursor', limit: 20 })

    expect(spy.mock.calls.map(([url]) => url)).toEqual([
      'https://worker.example.com/api/friend-add-rules?account_id=account+1&kind=first_time&status=published&cursor=next%2Fcursor&limit=20',
      'https://worker.example.com/api/friend-add-rules/conflicts?account_id=account%201&kind=first_time',
      'https://worker.example.com/api/friend-add-runs?account_id=account+1&status=failed&rule_id=rule%2F1&cursor=run%2Fcursor&limit=20',
    ])
  })

  it('友だち追加のフォルダは色と冪等キーを送り、色の更新口も使える', async () => {
    const spy = vi.fn(async () => new Response(JSON.stringify({ success: true, data: { id: 'f', name: '店頭', color: '#16a34a' } }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', spy)
    const created = await api.friendAddRules.createFolder('account-1', '店頭', 'folder-key-00000001', '#16a34a')
    expect(created.success && created.data.color).toBe('#16a34a')
    expect(spy.mock.calls[0]).toEqual(['https://worker.example.com/api/friend-add-rules/folders', expect.objectContaining({ method: 'POST', body: JSON.stringify({ accountId: 'account-1', name: '店頭', color: '#16a34a' }), headers: expect.objectContaining({ 'Idempotency-Key': 'folder-key-00000001' }) })])
    await api.friendAddRules.updateFolder('account-1', 'f/1', { color: null })
    expect(spy.mock.calls[1]).toEqual(['https://worker.example.com/api/friend-add-rules/folders/f%2F1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ accountId: 'account-1', color: null }) })])
  })

  it('フォルダ作成と公開に操作識別キーを付け、停止はルールと版から決定する', async () => {
    const spy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: {} }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', spy)

    await api.friendAddRules.createFolder('account-1', '店頭', 'folder-key-00000001')
    await api.friendAddRules.publish('account-1', 'rule/1', 'publish-key-00000001')
    await api.friendAddRules.stop('account-1', 'rule/1', 7)
    await api.friendAddRules.stop('account-1', 'rule/1', 7)
    await api.friendAddRules.stop('account-1', 'rule/1', 8)

    expect(spy.mock.calls[0]).toEqual([
      'https://worker.example.com/api/friend-add-rules/folders',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ accountId: 'account-1', name: '店頭' }),
        headers: expect.objectContaining({ 'Idempotency-Key': 'folder-key-00000001' }),
      }),
    ])
    expect(spy.mock.calls[1]?.[0]).toBe(
      'https://worker.example.com/api/friend-add-rules/rule%2F1/publish?account_id=account-1',
    )
    expect(spy.mock.calls[1]?.[1]?.headers).toEqual(expect.objectContaining({
      'Idempotency-Key': 'publish-key-00000001',
    }))
    expect(spy.mock.calls[2]?.[0]).toBe(
      'https://worker.example.com/api/friend-add-rules/rule%2F1/stop?account_id=account-1',
    )
    expect(spy.mock.calls[2]?.[1]).toEqual(expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ version: 7 }),
      headers: expect.objectContaining({ 'Idempotency-Key': 'friend-add-rule-stop:rule%2F1:v7' }),
    }))
    expect(spy.mock.calls[3]?.[1]?.headers).toEqual(expect.objectContaining({
      'Idempotency-Key': 'friend-add-rule-stop:rule%2F1:v7',
    }))
    expect(spy.mock.calls[4]?.[1]?.headers).toEqual(expect.objectContaining({
      'Idempotency-Key': 'friend-add-rule-stop:rule%2F1:v8',
    }))
  })
})

describe('api.actionScores rule contract', () => {
  const configuration = {
    rules: [{
      id: 'rule-1',
      name: 'リンククリック',
      eventType: 'link_clicked',
      source: 'tracked_link',
      operation: 'delta' as const,
      value: 5,
      frequency: { kind: 'per_subject_per_day' as const, limit: 1 },
      sameSourceEventOnce: true as const,
      validFrom: null,
      validUntil: null,
      enabled: true,
    }],
    bands: { min: 0, max: 100, normalMin: 30, highMin: 70 },
  }

  it('下書き・試験・公開・停止を選択中のLINEアカウントへ送る', async () => {
    const spy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: {} }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', spy)

    await api.actionScores.rules('account 1')
    await api.actionScores.saveDraft({
      accountId: 'account 1',
      expectedDraftVersionId: null,
      configuration,
    })
    await api.actionScores.testRules({
      accountId: 'account 1',
      configuration,
      currentScore: 10,
      eventType: 'link_clicked',
      source: 'tracked_link',
    })
    await api.actionScores.publishRules({ accountId: 'account 1', draftVersionId: 'draft-1' })
    await api.actionScores.stopRules('account 1')

    expect(spy.mock.calls.map(([url]) => url)).toEqual([
      'https://worker.example.com/api/action-scores/rules?accountId=account%201',
      'https://worker.example.com/api/action-scores/rules/draft',
      'https://worker.example.com/api/action-scores/rules/test',
      'https://worker.example.com/api/action-scores/rules/publish',
      'https://worker.example.com/api/action-scores/rules/stop',
    ])
    expect(spy.mock.calls[3]?.[1]).toMatchObject({
      method: 'POST',
      headers: expect.objectContaining({
        'X-Confirm-Irreversible': 'action-score-rules-publish',
      }),
    })
    expect(JSON.parse(String(spy.mock.calls[4]?.[1]?.body))).toEqual({ accountId: 'account 1' })
  })
})

describe('api.scenarios 管理画面 operation contract', () => {
  it('試算・配信記録・下書きをシナリオ専用APIへ渡す', async () => {
    const responses = [
      {
        success: true,
        data: {
          scenarioId: 'scenario-1', lineAccountId: 'account 1', computedAt: '2026-09-07T00:00:00.000Z', sideEffects: false,
          audience: { accountTotal: 124, matched: 124, alreadySubscribed: 8, newStartPlanned: 116, excluded: 0 },
          steps: [],
        },
      },
      {
        success: true,
        data: {
          summary: { active: 8, paused: 0, completed: 312, delivering: 0 },
          subscriptions: [], pagination: { total: 0, limit: 50, cursor: '', nextCursor: null },
          testSends: [],
          quota: { limit: 200, used: 80, remaining: 120, state: 'available', reason: null, asOf: '2026-09-07T00:00:00.000Z' },
          concurrentBroadcasts: [], scenarioClickTotal: 0, steps: [],
        },
      },
      {
        success: true,
        data: {
          scenarioId: 'scenario-1', lineAccountId: 'account 1', version: 1, afterActions: [],
          updatedBy: 'staff-1', updatedAt: '2026-09-07T00:00:00.000Z',
        },
      },
    ]
    const spy = vi.fn(async () => new Response(
      JSON.stringify(responses.shift()),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', spy)

    const simulation = await api.scenarios.simulate('scenario-1', 'account 1')
    const runs = await api.scenarios.runs('scenario-1', 'account 1', { limit: 50 })
    const draft = await api.scenarios.saveDraft('scenario-1', {
      lineAccountId: 'account 1', expectedVersion: 0, afterActions: [],
    })

    expect(simulation.success && simulation.data.audience.newStartPlanned).toBe(116)
    expect(runs.success && runs.data.quota.remaining).toBe(120)
    expect(draft.success && draft.data.version).toBe(1)
    expect(spy.mock.calls.map(([url]) => url)).toEqual([
      'https://worker.example.com/api/scenarios/scenario-1/simulate',
      'https://worker.example.com/api/scenarios/scenario-1/runs?lineAccountId=account+1&limit=50',
      'https://worker.example.com/api/scenarios/scenario-1/draft',
    ])
    expect(spy.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST', body: JSON.stringify({ lineAccountId: 'account 1' }),
    })
    expect(spy.mock.calls[2]?.[1]).toMatchObject({ method: 'PUT' })
  })

  it('古い固定データの成功形を実データとして扱わない', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: { items: [] } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )))

    await expect(api.scenarios.simulate('scenario-1', 'account-1')).resolves.toEqual({
      success: false,
      error: '開始前の試算結果を確認できませんでした',
    })
    await expect(api.scenarios.runs('scenario-1', 'account-1')).resolves.toEqual({
      success: false,
      error: '配信記録を確認できませんでした',
    })
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('機能オフの403契約', () => {
  function stubBrowser(target: EventTarget) {
    const storage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    }
    vi.stubGlobal('window', target)
    vi.stubGlobal('sessionStorage', storage)
    vi.stubGlobal('localStorage', storage)
  }

  it('FEATURE_DISABLED だけを専用案内へ送り、通常の403は権限案内に残す', () => {
    expect(shouldAnnounceFeatureDisabled(403, 'FEATURE_DISABLED')).toBe(true)
    expect(shouldAnnounceFeatureDisabled(403, undefined)).toBe(false)
    expect(shouldAnnounceFeatureDisabled(403, 'forbidden')).toBe(false)
    expect(shouldAnnounceFeatureDisabled(409, 'FEATURE_DISABLED')).toBe(false)
  })

  it('案内には公開された機能IDだけを渡す', () => {
    expect(extractFeatureDisabledDetail(JSON.stringify({ featureId: 'webinars' })))
      .toEqual({ featureId: 'webinars' })
    expect(extractFeatureDisabledDetail(JSON.stringify({ featureId: '../secret' }))).toEqual({})
    expect(extractFeatureDisabledDetail('<html>error</html>')).toEqual({})
  })

  it('API応答から専用案内の合図を出し、ApiErrorにも固定コードを残す', async () => {
    const target = new EventTarget()
    let detail: unknown
    target.addEventListener('lh-feature-disabled', (event) => {
      detail = (event as CustomEvent).detail
    })
    stubBrowser(target)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      success: false,
      error: 'この機能は設定でオフになっています',
      code: 'FEATURE_DISABLED',
      featureId: 'webinars',
    }), { status: 403 })))

    await expect(fetchApi('/api/webinars')).rejects.toMatchObject({
      status: 403,
      code: 'FEATURE_DISABLED',
    })
    expect(detail).toEqual({ featureId: 'webinars', accountId: null })
  })

  it('補助データの呼び出しでは suppressFeatureDisabledEvent で案内を出さず、エラー自体は返す(#860)', async () => {
    const target = new EventTarget()
    const listener = vi.fn()
    target.addEventListener('lh-feature-disabled', listener)
    stubBrowser(target)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      success: false,
      error: 'この機能は設定でオフになっています',
      code: 'FEATURE_DISABLED',
      featureId: 'multi_store_hierarchy',
    }), { status: 403 })))

    // 抑制しても呼び出し自体は失敗として返る（画面が補助データを諦める判断をする）。
    await expect(fetchApi('/api/traffic-pools', { suppressFeatureDisabledEvent: true }))
      .rejects.toMatchObject({ status: 403, code: 'FEATURE_DISABLED' })
    expect(listener).not.toHaveBeenCalled()
  })

  it('通常の403では専用案内の合図を出さない', async () => {
    const target = new EventTarget()
    const listener = vi.fn()
    target.addEventListener('lh-feature-disabled', listener)
    stubBrowser(target)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      success: false,
      code: 'FORBIDDEN',
    }), { status: 403 })))

    await expect(fetchApi('/api/webinars')).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' })
    expect(listener).not.toHaveBeenCalled()
  })
})

/*
 * #1058: 再認証(step-up)フローの401は画面が自分で処理する通常の状態。
 * 「Cookieが届いていません」モーダルを上に被せないよう、業務コード付きの
 * 401では SESSION_LOST_EVENT を出さない。一方、code の無い401（認証
 * middlewareの `Unauthorized` など）は本物のセッション喪失なので出す。
 */
describe('401のセッション喪失の合図 (#1058)', () => {
  function stubBrowser(target: EventTarget) {
    const storage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    }
    vi.stubGlobal('window', target)
    vi.stubGlobal('sessionStorage', storage)
    vi.stubGlobal('localStorage', storage)
  }

  function sessionLostSpy() {
    const target = new EventTarget()
    const listener = vi.fn()
    target.addEventListener('lh-session-lost', listener)
    stubBrowser(target)
    return listener
  }

  function stubFetch401(body: unknown) {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      typeof body === 'string' ? body : JSON.stringify(body),
      { status: 401, headers: { 'Content-Type': 'application/json' } },
    )))
  }

  it('STEP_UP_REQUIRED の401では合図を出さず、ApiErrorは従来どおり投げる', async () => {
    const listener = sessionLostSpy()
    stubFetch401({
      success: false,
      error: '重要操作の再認証が必要です',
      code: 'STEP_UP_REQUIRED',
    })

    await expect(fetchApi('/api/operations/incidents', { method: 'POST' }))
      .rejects.toMatchObject({ name: 'ApiError', status: 401, code: 'STEP_UP_REQUIRED' })
    expect(listener).not.toHaveBeenCalled()
  })

  it('STEP_UP_UNAUTHORIZED の401でも合図を出さない', async () => {
    const listener = sessionLostSpy()
    stubFetch401({ success: false, error: 'Unauthorized', code: 'STEP_UP_UNAUTHORIZED' })

    await expect(fetchApi('/api/auth/step-up', { method: 'POST' }))
      .rejects.toMatchObject({ status: 401, code: 'STEP_UP_UNAUTHORIZED' })
    expect(listener).not.toHaveBeenCalled()
  })

  it('code の無い401（認証middlewareの Unauthorized）では合図を出す', async () => {
    const listener = sessionLostSpy()
    // extractApiErrorCode は error フィールドからも 'Unauthorized' を拾うが、
    // それは免除コードではないので合図を出さなければならない。
    stubFetch401({ success: false, error: 'Unauthorized' })

    await expect(fetchApi('/api/friends')).rejects.toMatchObject({ status: 401 })
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('一覧に無いコードや非JSONの本文の401でも合図を出す', async () => {
    // 未知コード・壊れた本文で黙らせると、本物のセッション喪失を取りこぼす。
    const listener = sessionLostSpy()
    stubFetch401({ success: false, code: 'VERSION_CONFLICT' })
    await expect(fetchApi('/api/friends')).rejects.toMatchObject({ status: 401 })
    expect(listener).toHaveBeenCalledTimes(1)

    stubFetch401('<html>proxy error</html>')
    await expect(fetchApi('/api/friends')).rejects.toMatchObject({ status: 401 })
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('ダウンロード系の口でも再認証401では合図を出さない', async () => {
    const listener = sessionLostSpy()
    stubFetch401({
      success: false,
      error: '重要操作の再認証が必要です',
      code: 'STEP_UP_REQUIRED',
    })

    // fetchApiBlob 経路
    await expect(api.media.download('media-1', 'account-1'))
      .rejects.toMatchObject({ status: 401, code: 'STEP_UP_REQUIRED' })
    // downloadApiFile 経路
    await expect(downloadApiFile('/api/example.csv', 'example.csv'))
      .rejects.toMatchObject({ status: 401, code: 'STEP_UP_REQUIRED' })
    expect(listener).not.toHaveBeenCalled()
  })

  it('ダウンロード系の口でも code の無い401では合図を出す', async () => {
    const listener = sessionLostSpy()
    stubFetch401({ success: false, error: 'Unauthorized' })

    await expect(api.media.download('media-1', 'account-1'))
      .rejects.toMatchObject({ status: 401 })
    await expect(downloadApiFile('/api/example.csv', 'example.csv'))
      .rejects.toMatchObject({ status: 401 })
    expect(listener).toHaveBeenCalledTimes(2)
  })
})

describe('extractApiErrorData', () => {
  it('409の最新状態を機械処理用に保持し、JSON以外は捨てる', () => {
    const impact = { canDelete: false, blockers: ['incoming_switches'] }
    expect(extractApiErrorData(JSON.stringify({ data: impact }))).toEqual(impact)
    const mediaImpact = { usageCount: 2, canDelete: false }
    expect(extractApiErrorData(JSON.stringify({ data: mediaImpact }))).toEqual(mediaImpact)
    const commonVarImpact = { blockingTotal: 2, canDelete: false }
    expect(extractApiErrorData(JSON.stringify({ data: commonVarImpact }))).toEqual(commonVarImpact)
    expect(extractApiErrorData('<html>proxy error</html>')).toBeUndefined()
    /* 来店スタンプの処理中だけ操作IDを渡す。ほかの code や形の違う値では今の結果（undefined）のまま。 */
    expect(extractApiErrorData(JSON.stringify({ error: '処理中です', code: 'operation_pending', operationId: 'op-1_A' }))).toEqual({ operationId: 'op-1_A' })
    expect(extractApiErrorData(JSON.stringify({ error: '重なっています', code: 'closure_overlap', operationId: 'op-1' }))).toBeUndefined()
    expect(extractApiErrorData(JSON.stringify({ error: '処理中です', code: 'operation_pending', operationId: 'op 1;drop' }))).toBeUndefined()
    expect(extractApiErrorData(JSON.stringify({ error: '処理中です', code: 'operation_pending', operationId: 12 }))).toBeUndefined()
    expect(extractApiErrorData(JSON.stringify({ error: '処理中です', code: 'operation_pending', operationId: 'op-1', data: { a: 1 } }))).toEqual({ a: 1 })
  })

  it('旧成果地点APIの409 currentVersionを画面用dataへ渡す', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      success: false,
      error: '成果地点が更新されています。読み直してください',
      currentVersion: 7,
    }), { status: 409, headers: { 'Content-Type': 'application/json' } })))

    await expect(fetchApi('/api/conversions/points/point-1', { method: 'PUT' }))
      .rejects.toMatchObject({
        name: 'ApiError',
        status: 409,
        data: { currentVersion: 7 },
      })
  })

  it('429/502の再試行時刻はdataへ渡すが、500の内部dataは渡さない', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      success: false,
      code: 'LINE_RATE_LIMITED',
      data: { retryable: true, nextRetryAt: '2026-09-17T00:05:00.000Z' },
    }), { status: 429, headers: { 'Content-Type': 'application/json' } })))
    await expect(fetchApi('/api/friends/friend-1/messages', { method: 'POST' }))
      .rejects.toMatchObject({
        status: 429,
        code: 'LINE_RATE_LIMITED',
        data: { retryable: true, nextRetryAt: '2026-09-17T00:05:00.000Z' },
      })

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      success: false,
      error: 'internal',
      data: { stack: 'secret internals' },
    }), { status: 500, headers: { 'Content-Type': 'application/json' } })))
    await expect(fetchApi('/api/friends/friend-1/messages', { method: 'POST' }))
      .rejects.toMatchObject({ status: 500, data: undefined })
  })
})

describe('fetchApi error response', () => {
  it('Worker の具体的な error を管理画面へ伝える', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(
        JSON.stringify({
          success: false,
          error: 'ページ「基本メニュー」のタップ領域1: 送信テキストを入力してください',
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      ),
    ))

    await expect(fetchApi('/api/rich-menu-groups/example/publish', { method: 'POST' }))
      .rejects.toThrow('ページ「基本メニュー」のタップ領域1: 送信テキストを入力してください')
  })

  it('422 の検証文も管理画面へ伝える(#496-11)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(
        JSON.stringify({
          success: false,
          error: '保存した検索の条件が壊れています',
        }),
        { status: 422, headers: { 'Content-Type': 'application/json' } },
      ),
    ))

    await expect(fetchApi('/api/friends?search=%', { method: 'GET' }))
      .rejects.toMatchObject({
        name: 'ApiError',
        status: 422,
        message: '保存した検索の条件が壊れています',
      })
  })

  it('具体的な error を出しても status で分岐できる状態を保つ', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ error: '送信テキストを入力してください' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    ))

    // ApiError.status に依存している既存の呼び出し元を壊さないこと。
    await expect(fetchApi('/api/example', { method: 'POST' })).rejects.toMatchObject({
      name: 'ApiError',
      status: 400,
    })
    expect(new ApiError(401).message).toBe('API error: 401')
  })

  it('メディア削除409の最新影響と復旧案内を保持する', async () => {
    const impact = {
      usageCount: 2,
      canDelete: false,
      references: [{ name: '8月のお知らせ', state: 'available' }],
    }
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({
        success: false,
        code: 'media_delete_blocked',
        error: 'このファイルは2か所で使われています。先に使用先から外してください。',
        data: impact,
      }), { status: 409 }),
    ))

    await expect(fetchApi('/api/media/media-1?accountId=account-1', { method: 'DELETE' }))
      .rejects.toMatchObject({
        name: 'ApiError',
        status: 409,
        code: 'media_delete_blocked',
        message: 'このファイルは2か所で使われています。先に使用先から外してください。',
        data: impact,
      })
  })

  it('予期しない本文は表示せず status にフォールバックする', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response('<html>internal details</html>', { status: 502 }),
    ))

    await expect(fetchApi('/api/example')).rejects.toThrow('API error: 502')
  })

  it('409の機械コードを保持しても本文は利用者向けメッセージにしない', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ error: 'slot_conflict' }), { status: 409 }),
    ))

    await expect(fetchApi('/api/booking/admin/bookings', { method: 'POST' })).rejects.toMatchObject({
      name: 'ApiError',
      status: 409,
      code: 'slot_conflict',
      message: 'API error: 409',
    })
  })

  it('409の最新影響を画面の読み直し用に保持する', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({
        success: false,
        error: 'form_delete_changed',
        data: { revision: 5, submissionCount: 4 },
      }), { status: 409, headers: { 'Content-Type': 'application/json' } }),
    ))

    await expect(fetchApi('/api/forms/form-1/archive', { method: 'POST' })).rejects.toMatchObject({
      name: 'ApiError',
      status: 409,
      code: 'form_delete_changed',
      data: { revision: 5, submissionCount: 4 },
      message: 'API error: 409',
    })
  })

  it('500の本文データは呼び出し元へ渡さない', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({
        error: 'D1_ERROR',
        data: { sql: 'SELECT secret FROM hidden' },
      }), { status: 500 }),
    ))

    await expect(fetchApi('/api/forms/form-1/archive', { method: 'POST' })).rejects.toMatchObject({
      name: 'ApiError',
      status: 500,
      data: undefined,
    })
  })

  it('共通情報削除409の最新影響と復旧案内を保持する', async () => {
    const impact = {
      blockingTotal: 2,
      canDelete: false,
      items: [{ name: '営業時間のお知らせ', blocksDeletion: true }],
    }
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({
        success: false,
        code: 'common_var_delete_blocked',
        error: '2件で使用中のため削除できません',
        data: impact,
      }), { status: 409 }),
    ))

    await expect(fetchApi('/api/common-vars/common-var-1?accountId=account-1', { method: 'DELETE' }))
      .rejects.toMatchObject({
        name: 'ApiError',
        status: 409,
        code: 'common_var_delete_blocked',
        message: '2件で使用中のため削除できません',
        data: impact,
      })
  })

  it('409の最新状態と復旧案内を保持する', async () => {
    const impact = { canDelete: false, blockers: ['incoming_switches'] }
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({
        success: false,
        code: 'rich_menu_delete_blocked',
        error: '削除する前に、公開状態と使われている場所を確認してください',
        data: impact,
      }), { status: 409 }),
    ))

    await expect(fetchApi('/api/rich-menu-groups/example', { method: 'DELETE' }))
      .rejects.toMatchObject({
        name: 'ApiError',
        status: 409,
        code: 'rich_menu_delete_blocked',
        message: '削除する前に、公開状態と使われている場所を確認してください',
        data: impact,
      })
  })

  it('500 の本文は JSON でも表示せず status にフォールバックする', async () => {
    // LINE API 失敗や未処理例外は 500 で返る。内部情報を管理画面へ出さない。
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(
        JSON.stringify({ success: false, error: 'LINE API 401: Invalid channel access token' }),
        { status: 500, headers: { 'Content-Type': 'application/json' } },
      ),
    ))

    await expect(fetchApi('/api/rich-menu-groups/example/publish', { method: 'POST' }))
      .rejects.toThrow('API error: 500')
  })

  it('認証・CSRF ヘッダーの付与は従来どおり維持される', async () => {
    const spy = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', spy)

    await fetchApi('/api/example', { method: 'POST' })

    const init = spy.mock.calls[0][1] as RequestInit
    expect(init.credentials).toBe('include')
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
  })

  /*
   * PERF-10: GET/HEAD には Content-Type を付けない。
   * `application/json` は CORS safelist 外なので、Cookie認証だけの環境で
   * これを外すと GET が simple request になり OPTIONS preflight が消える。
   * 呼び出し側が明示したヘッダは残る（後勝ちのスプレッド順）。
   */
  it('GET には Content-Type を付けない（preflight 回避）', async () => {
    const spy = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', spy)

    await fetchApi('/api/example')

    const init = spy.mock.calls[0][1] as RequestInit
    expect(init.credentials).toBe('include')
    expect((init.headers as Record<string, string>)['Content-Type']).toBeUndefined()
  })

  it('HEAD にも Content-Type を付けない', async () => {
    const spy = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', spy)

    await fetchApi('/api/example', { method: 'HEAD' })

    const init = spy.mock.calls[0][1] as RequestInit
    expect((init.headers as Record<string, string>)['Content-Type']).toBeUndefined()
  })

  it('変更系は引き続き Content-Type: application/json を付ける', async () => {
    const spy = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', spy)

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      await fetchApi('/api/example', { method })
      const init = spy.mock.calls.at(-1)?.[1] as RequestInit
      expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
    }
  })

  it('GET で呼び出し側が Content-Type を明示した場合は尊重する', async () => {
    const spy = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', spy)

    await fetchApi('/api/example', { headers: { 'Content-Type': 'text/csv' } })

    const init = spy.mock.calls[0][1] as RequestInit
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('text/csv')
  })
})

describe('api.friendFields.bulk のアカウント境界契約 (#624)', () => {
  it('一括更新を選択中アカウントIDと一緒に送る', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: { updated: 2 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)

    await api.friendFields.bulk({
      friendIds: ['friend-1', 'friend-2'],
      fieldId: 'field-1',
      value: 'テスト',
      lineAccountId: 'account-1',
    })

    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      'https://worker.example.com/api/friend-fields/bulk',
    ])
    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toMatchObject({
      friendIds: ['friend-1', 'friend-2'],
      fieldId: 'field-1',
      value: 'テスト',
      lineAccountId: 'account-1',
    })
  })
})

describe('api.health.summary の軽量要約契約 (#630)', () => {
  it('ログ本文なしの要約を1回で取る', async () => {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: true, data: { items: [], warningCount: 0, dangerCount: 0 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)

    await api.health.summary()

    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      'https://worker.example.com/api/accounts/health-summary',
    ])
  })
})

describe('describeSaveFailure（WRITE-01: 保存失敗の安全な理由表示）', () => {
  it('400の本文メッセージはそのまま運用者へ出す', () => {
    const err = new ApiError(400, 'LINEアカウントを指定してください')
    expect(describeSaveFailure(err)).toBe('LINEアカウントを指定してください')
  })

  it('422の検証文もそのまま出す', () => {
    const err = new ApiError(422, '本文を入力してください')
    expect(describeSaveFailure(err)).toBe('本文を入力してください')
  })

  it('403は内部文を出さず権限の確認を促す', () => {
    const err = new ApiError(403, 'API error: 403', 'LINE_ACCOUNT_MISMATCH')
    const text = describeSaveFailure(err)
    expect(text).not.toContain('API error')
    expect(text).toContain('権限')
  })

  it('404は対象が見つからない旨を出す', () => {
    const text = describeSaveFailure(new ApiError(404, 'API error: 404'))
    expect(text).toContain('見つかりません')
    expect(text).not.toContain('API error')
  })

  it('500はサーバー側の失敗として出し、内部文を見せない', () => {
    const text = describeSaveFailure(new ApiError(500, 'API error: 500'))
    expect(text).toContain('サーバー側')
    expect(text).not.toContain('API error')
  })

  it('日本語を含まない内部Errorはそのまま出さない', () => {
    const text = describeSaveFailure(new Error('Network request failed'))
    expect(text).not.toContain('Network request failed')
    expect(text).toContain('通信')
  })

  it('日本語のErrorメッセージはそのまま使う', () => {
    expect(describeSaveFailure(new Error('対象が見つかりません')))
      .toBe('対象が見つかりません')
  })
})

describe('fetchApi の Retry-After 受け渡し（m23m）', () => {
  async function failWith(status: number, headers?: Record<string, string>): Promise<InstanceType<typeof ApiError>> {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ success: false, error: 'rate_limited' }),
      { status, headers: { 'content-type': 'application/json', ...(headers ?? {}) } },
    ))
    vi.stubGlobal('fetch', fetchSpy)
    try {
      await fetchApi('/api/folders?kind=template')
      throw new Error('投げなかった')
    } catch (error) {
      if (error instanceof ApiError) return error
      throw error
    }
  }

  it('429のRetry-After（秒）を失敗に載せる', async () => {
    const err = await failWith(429, { 'Retry-After': '30' })
    expect(err.status).toBe(429)
    expect(err.retryAfterSeconds).toBe(30)
  })

  it('Retry-After（日時）は今との差を秒にする', async () => {
    const future = new Date(Date.now() + 65 * 1000).toUTCString()
    const err = await failWith(429, { 'Retry-After': future })
    expect(err.retryAfterSeconds).toBeGreaterThan(0)
    expect(err.retryAfterSeconds).toBeLessThanOrEqual(65)
  })

  it('読めないRetry-Afterは載せない', async () => {
    const err = await failWith(429, { 'Retry-After': 'soon' })
    expect(err.retryAfterSeconds).toBeUndefined()
  })

  it('Retry-Afterが無ければ載せない', async () => {
    const err = await failWith(403)
    expect(err.status).toBe(403)
    expect(err.retryAfterSeconds).toBeUndefined()
  })
})

describe('失敗本文の通過状態（D016）', () => {
  async function failMessage(status: number, body: unknown): Promise<string> {
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify(body),
      { status, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchSpy)
    try {
      await fetchApi('/api/staff/invitations/accept')
      throw new Error('投げなかった')
    } catch (error) {
      if (error instanceof ApiError) return error.message
      throw error
    }
  }

  it('410の期限切れの日本語案内を通す', async () => {
    const message = await failMessage(410, { success: false, error: 'この招待は無効または期限切れです。管理者へ再発行を依頼してください。' })
    expect(message).toContain('期限切れ')
    expect(message).not.toContain('API error')
  })

  it('404の正しくないURLの日本語案内を通す', async () => {
    const message = await failMessage(404, { success: false, error: 'この URL は正しくありません。メールの URL をそのまま開いてください' })
    expect(message).toContain('正しくありません')
    expect(message).not.toContain('API error')
  })

  it('500の本文は今までどおり通さない', async () => {
    const message = await failMessage(500, { success: false, error: '何か日本語' })
    expect(message).toBe('API error: 500')
  })
})

describe('通信断の日本語化（R506系）', () => {
  it('Failed to fetch を日本語にして投げ直す', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    try {
      await fetchApi('/api/folders?kind=template')
      throw new Error('投げなかった')
    } catch (error) {
      expect(error).not.toBeInstanceOf(ApiError)
      expect(error instanceof Error && error.message).toContain('通信できませんでした')
      expect(error instanceof Error && error.message).not.toContain('Failed to fetch')
    }
  })

  it('中断（AbortError）はそのまま通す', async () => {
    const aborted = new DOMException('The operation was aborted.', 'AbortError')
    vi.stubGlobal('fetch', vi.fn(async () => { throw aborted }))
    await expect(fetchApi('/api/folders?kind=template')).rejects.toBe(aborted)
  })
})

describe('実行結果の期間指定', () => {
  it('一覧のページ送りでも期間をAPIへ送る', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ success: true, data: [] }), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchSpy);
    await api.broadcasts.list({ accountId: 'a', from: '2026-09-30', to: '2026-10-01', cursor: 20 });
    await api.autoReplies.runs({ ruleId: 'r', from: '2026-09-30', to: '2026-10-01', offset: 20 });
    for (const [url] of fetchSpy.mock.calls) {
      const query = new URL(String(url)).searchParams;
      expect(query.get('from')).toBe('2026-09-30');
      expect(query.get('to')).toBe('2026-10-01');
    }
  });
});

// V8: 掲載順と掲載の契約を実際のfetch引数で確かめる。
it('掲載順と新規掲載のID・版・冪等キーをWorkerへ渡す', async () => {
  const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(JSON.stringify({success:true,data:{items:[]}}),{status:200,headers:{'Content-Type':'application/json'}}))
  vi.stubGlobal('fetch',fetcher)
  await api.nenMembers.photoPublicationOrder('account a')
  await api.nenMembers.savePhotoPublicationOrder({accountId:'account a',items:[{id:'pub',expectedVersion:2}]})
  await api.nenMembers.publishPhoto('photo/a',{accountId:'account a',expectedVersion:0},'publication-key')
  expect(String(fetcher.mock.calls[0][0])).toContain('/publications/order?accountId=account%20a')
  expect(fetcher.mock.calls[1][1]).toMatchObject({method:'PUT',body:JSON.stringify({accountId:'account a',items:[{id:'pub',expectedVersion:2}]})})
  expect(String(fetcher.mock.calls[2][0])).toContain('/photos/photo%2Fa/publish')
  expect(fetcher.mock.calls[2][1]).toMatchObject({method:'POST',headers:expect.objectContaining({'Idempotency-Key':'publication-key'})})
})

describe('一斉配信動画の直接アップロード',()=>{
  it('動画本体を署名URLへPUTし、Workerには開始と完了だけを知らせる',async()=>{
    const file=new File(['video'],'clip.mp4',{type:'video/mp4'})
    Object.defineProperty(file,'size',{value:150*1024*1024})
    const fetchSpy=vi.fn(async(_url: string | URL | Request,_options?: RequestInit)=>new Response())
      .mockResolvedValueOnce(new Response(JSON.stringify({success:true,data:{id:'session',uploadUrl:'https://r2.example/signed',requiredHeaders:{'Content-Type':'video/mp4'}}}),{status:201,headers:{'Content-Type':'application/json'}}))
      .mockResolvedValueOnce(new Response(null,{status:200,headers:{ETag:'"etag"'}}))
      .mockResolvedValueOnce(new Response(JSON.stringify({success:true,data:{key:'public.mp4',url:'https://worker.example.com/images/public.mp4',mimeType:'video/mp4',size:file.size}}),{status:201,headers:{'Content-Type':'application/json'}}))
    vi.stubGlobal('fetch',fetchSpy)
    const result=await api.broadcastMessageAssets.upload(file,'account-a')
    expect(result.success).toBe(true)
    expect(fetchSpy.mock.calls.map(call=>call[0])).toEqual(['https://worker.example.com/api/broadcast-message-assets/upload-sessions','https://r2.example/signed','https://worker.example.com/api/broadcast-message-assets/upload-sessions/session/complete'])
    expect(JSON.parse(fetchSpy.mock.calls[0][1]!.body as string)).toMatchObject({lineAccountId:'account-a',sizeBytes:150*1024*1024})
    expect(fetchSpy.mock.calls[1][1]).toMatchObject({method:'PUT',body:file,credentials:'omit'})
    expect(JSON.parse(fetchSpy.mock.calls[2][1]!.body as string)).toEqual({etag:'"etag"'})
  })
  it('R2が受け付けなければ完了扱いにしない',async()=>{
    const file=new File(['video'],'clip.mp4',{type:'video/mp4'})
    const fetchSpy=vi.fn(async(_url: string | URL | Request,_options?: RequestInit)=>new Response())
      .mockResolvedValueOnce(new Response(JSON.stringify({success:true,data:{id:'session',uploadUrl:'https://r2.example/signed',requiredHeaders:{}}}),{status:201,headers:{'Content-Type':'application/json'}}))
      .mockResolvedValueOnce(new Response(null,{status:500}))
    vi.stubGlobal('fetch',fetchSpy)
    await expect(api.broadcastMessageAssets.upload(file,'account-a')).rejects.toThrow('動画をアップロードできませんでした')
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })
})

it('休業の409から画面が重なる記録の名前・日付をdataとして取得する',()=>{
 const data={conflicts:[{id:'closure',name:'設備点検',startDate:'2026-11-10',endDate:'2026-11-11'}]};const raw=JSON.stringify({success:false,error:'休業・貸切が重なっています',code:'closure_overlap',data});
 expect(extractApiErrorCode(raw)).toBe('closure_overlap');expect(extractApiErrorData(raw)).toEqual(data);expect(extractApiErrorMessage(raw,409)).toBe('休業・貸切が重なっています');
});

describe('件数・課金見積りの呼び出し', () => {
  it('件数は一覧の全件取得をせず、各集計口だけを呼ぶ', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ success: true, data: {} })));
    vi.stubGlobal('fetch', fetchSpy);
    await api.automations.counts('account/a');
    await api.media.counts('account/a');
    await api.conversionApprovals.counts();
    await api.hqBilling.preview('standard', 'year');
    expect(fetchSpy.mock.calls.map(args => args[0])).toEqual([
      'https://worker.example.com/api/automations/counts?account_id=account%2Fa',
      'https://worker.example.com/api/media/counts?accountId=account%2Fa',
      'https://worker.example.com/api/conversions/approvals/counts',
      'https://worker.example.com/api/hq/billing/preview?planKey=standard&interval=year',
    ]);
  });
});

describe('応答の合図は呼出元のアカウントを保持する', () => {
  function listen(name: string) {
    const target = new EventTarget();
    const details: unknown[] = [];
    target.addEventListener(name, event => details.push((event as CustomEvent).detail));
    vi.stubGlobal('window', target);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
    return details;
  }
  function featureOff() {
    return new Response(JSON.stringify({ code: 'FEATURE_DISABLED', featureId: 'webinars', accountId: 'wrong-response-account' }), { status: 403 });
  }
  it('遅れて届いたAの403を、先に切り替えたBの返事として通知しない', async () => {
    const details = listen('lh-feature-disabled');
    let finishA!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn((url: string) => url.includes('accountId=a')
      ? new Promise<Response>(resolve => { finishA = resolve; }) : Promise.resolve(featureOff())));
    const first = fetchApi('/api/webinars?accountId=a').catch(error => error);
    await expect(fetchApi('/api/webinars?accountId=b')).rejects.toMatchObject({ status: 403 });
    finishA(featureOff());
    await first;
    expect(details).toEqual([
      { featureId: 'webinars', accountId: 'b' }, { featureId: 'webinars', accountId: 'a' },
    ]);
  });
  it('本文・ヘッダ・明示オプションから対象を取り、本文や秘密値を合図に載せない', async () => {
    const details = listen('lh-session-lost');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    for (const options of [
      { method: 'POST', body: JSON.stringify({ lineAccountId: 'body-account', secret: 'private-value' }) },
      { headers: { 'X-Line-Account-Id': 'header-account' } },
      { accountId: 'explicit-account' },
      { method: 'POST', body: JSON.stringify({ accountIds: ['a', 'b'] }) },
    ]) await expect(fetchApi('/api/resource', options)).rejects.toMatchObject({ status: 401 });
    expect(details).toEqual([
      { accountId: 'body-account' }, { accountId: 'header-account' }, { accountId: 'explicit-account' },
      { accountId: null, accountIds: ['a', 'b'] },
    ]);
    expect(JSON.stringify(details)).not.toContain('private-value');
  });
  it('Blobとファイル保存も同じ機能オフの合図を渡す', async () => {
    const details = listen('lh-feature-disabled');
    vi.stubGlobal('fetch', vi.fn(async () => featureOff()));
    const { fetchApiBlob } = await import('./api');
    await expect(fetchApiBlob('/api/media/file?account_id=a')).rejects.toMatchObject({ status: 403 });
    await expect(downloadApiFile('/api/media/export?lineAccountId=b', 'file.csv')).rejects.toMatchObject({ status: 403 });
    expect(details).toEqual([
      { featureId: 'webinars', accountId: 'a' }, { featureId: 'webinars', accountId: 'b' },
    ]);
  });
});

describe('フォルダAPIの追加呼び口',()=>{
 it('バナーの種類・色・版を送り、所属の未分類を明示できる',async()=>{
  const fetchSpy=vi.fn(async(_url:string|URL|Request,_init?:RequestInit)=>new Response(JSON.stringify({success:true,data:[]}),{status:200,headers:{'content-type':'application/json'}}));vi.stubGlobal('fetch',fetchSpy);
  await api.hqBanners.folders.list('image');
  await api.hqBanners.folders.create({kind:'image',name:'素材',color:'#3b82f6'});
  await api.hqBanners.folders.update('f/1',{kind:'image',color:null,expectedRevision:2});
  await api.hqBanners.folders.swapOrder('f/1','f/2','image',3,4);
  await api.hqBanners.folders.delete('f/1','image',4);
  await api.hqBanners.images.list({folderId:null});
  expect(fetchSpy.mock.calls.map(([url])=>url)).toEqual([
   'https://worker.example.com/api/hq/banners/folders?kind=image','https://worker.example.com/api/hq/banners/folders',
   'https://worker.example.com/api/hq/banners/folders/f%2F1','https://worker.example.com/api/hq/banners/folders/f%2F1/swap-order',
   'https://worker.example.com/api/hq/banners/folders/f%2F1','https://worker.example.com/api/hq/banners/images?folderId=__none__',
  ]);
  expect(JSON.parse(fetchSpy.mock.calls[3][1]!.body as string)).toEqual({kind:'image',withId:'f/2',expectedRevision:3,withExpectedRevision:4});
 });
 it('店の共通口は種類と店・版を送り、既存の特典口も残す',async()=>{
  const fetchSpy=vi.fn(async(_url:string|URL|Request,_init?:RequestInit)=>new Response(JSON.stringify({success:true,data:[]}),{status:200,headers:{'content-type':'application/json'}}));vi.stubGlobal('fetch',fetchSpy);
  for(const kind of ['affiliate','affiliate_offer','mileage_reward','friend_add_rule'])await api.folders.list(kind,'a/1');
  await api.folders.swapOrder('f/1','f/2','a/1',2,3);await api.folders.delete('f/1','a/1',4);
  await api.mileage.rewardFolders('a/1');
  expect(fetchSpy.mock.calls.slice(0,4).map(([url])=>url)).toEqual(['affiliate','affiliate_offer','mileage_reward','friend_add_rule'].map(kind=>`https://worker.example.com/api/folders?kind=${kind}&account_id=a%2F1`));
  expect(JSON.parse(fetchSpy.mock.calls[4][1]!.body as string)).toEqual({withId:'f/2',accountId:'a/1',expectedRevision:2,withExpectedRevision:3});
  expect(fetchSpy.mock.calls[5][0]).toBe('https://worker.example.com/api/folders/f%2F1?account_id=a%2F1&expectedRevision=4');
  expect(fetchSpy.mock.calls[6][0]).toBe('https://worker.example.com/api/mileage/reward-folders?accountId=a%2F1');
 });
});

describe('受信Webhookの行うこと', () => {
  it('版と照合方法を保って既存のconfig保存口へ送る', async () => {
    const fetchSpy = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ success: true, data: {} }), { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)
    const identityMatching = { methods: [{ kind: 'harness_friend_id' as const, path: 'friend_id' }], onNotFound: 'unmatched_box' as const }
    await api.webhooks.incoming.saveConfig('inlet-1', 'account-1', { expectedVersion: 7, identityMatching,
      actions: [{ refKind: 'tag', refId: 'tag-1', refVersionId: null }] })
    expect(fetchSpy).toHaveBeenCalledWith('https://worker.example.com/api/webhooks/incoming/inlet-1/config?lineAccountId=account-1', expect.objectContaining({ method: 'PATCH' }))
    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toEqual({ expectedVersion: 7, identityMatching,
      actions: [{ refKind: 'tag', refId: 'tag-1', refVersionId: null }] })
  })
})
