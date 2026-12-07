/*
 * 状態ごとに出し分ける画面（Google ビジネス接続済み・未接続・店舗選択待ち・認可切れ、
 * Instagram 接続済み・複数接続・未設定、Google Sheets・Search Console・Uber Eats・
 * ファイル検査など）を文字サイズ巡回の対象へ含めるための定義。
 *
 * 既定の偽API（mock-api.mjs）だけでは片側の分岐しか開かれないため、
 * 連携状態ごとの応答差し替えと画面内の確認ステップをここにまとめる。
 */
import { GOOGLE_CONNECTION, GOOGLE_CONNECTION_DATA, GOOGLE_STORE } from '../../../../scripts/visual-qa/google-hours-profile-fixture.mjs'
import { GOOGLE_CONNECTION_ROWS, INSTAGRAM_CONNECTION_ROWS } from '../../../../scripts/visual-qa/sns-multi-mode.mjs'

const json = (body, status = 200) => ({
  status,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

const googleConnectionState = (status) => ({
  ...GOOGLE_CONNECTION_DATA,
  connection: {
    ...GOOGLE_CONNECTION,
    status,
    locationName: status === 'disconnected' || status === 'pending_location' ? null : GOOGLE_CONNECTION.locationName,
    locationTitle: status === 'disconnected' ? null : GOOGLE_CONNECTION.locationTitle,
  },
  candidates: status === 'pending_location'
    ? [
        { locationName: 'locations/example-shibuya', locationTitle: '見本 渋谷店', addressText: '東京都渋谷区神南1-2-3' },
        { locationName: 'locations/example-nakameguro', locationTitle: '見本 中目黒店', addressText: '東京都目黒区上目黒1-2-3' },
      ]
    : [],
})

const uberConnectionState = (status) => ({
  success: true,
  store: GOOGLE_STORE,
  connection: {
    status,
    uberStoreId: status === 'connected' || status === 'expired' ? 'uber-store-1' : null,
    uberStoreName: status === 'connected' || status === 'expired' ? '見本 渋谷店' : null,
    connectedAt: status === 'connected' ? '2026-09-12T10:20:00+09:00' : null,
    lastCheckedAt: '2026-10-02T08:00:00+09:00',
    lastError: status === 'expired' ? 'token_expired' : null,
    version: 1,
  },
  oauthConfigured: true,
  canManage: true,
})

const sheetsConnectionState = (status) => ({
  success: true,
  data: {
    connection: {
      status,
      googleAccountEmail: status === 'disconnected' ? null : 'k***@gmail.com',
      spreadsheetId: status === 'connected' || status === 'expired' ? 'sheet-123' : null,
      spreadsheetTitle: status === 'connected' || status === 'expired' ? 'musubo 友だち台帳' : null,
      spreadsheetUrl: status === 'connected' || status === 'expired' ? 'https://docs.google.com/spreadsheets/d/sheet-123' : null,
      lastSyncedAt: status === 'connected' ? '2026-09-29T18:00:00.000Z' : null,
      lastSyncStatus: status === 'connected' ? 'ok' : null,
      lastSyncError: null,
      consecutiveFailures: 0,
      connectedAt: status === 'disconnected' ? null : '2026-09-20T00:00:00.000Z',
    },
    oauthConfigured: true,
    syncRunning: false,
    canManage: true,
  },
})

const HOURS_DRAFT_WORKSPACE = {
  success: true,
  version: 1,
  data: {
    holiday: { mode: 'weekly', overrideClosedWeekday: false, periods: [] },
    services: [
      {
        id: 'svc-1',
        label: 'ランチ',
        googleTypeId: null,
        sameWeekdays: true,
        weekdays: ['MONDAY'],
        periods: [{ open: '11:30', close: '14:00' }],
        orderDeadline: '13:30',
        menu: 'ランチセット',
      },
    ],
    notes: {},
    draft: {
      weekly: null,
      days: [{ date: '2026-10-12', closed: true, periods: [] }],
      serviceIds: ['svc-1'],
      reviewIds: ['chg-1'],
    },
  },
  history: [],
  holidays: [{ date: '2026-10-12', name: 'スポーツの日' }],
  serviceTypes: [],
}

const HOURS_SPECIAL_CHANGE = {
  id: 'chg-1',
  kind: 'special_hours',
  status: 'draft',
  target: { field: 'specialHours' },
  before: [],
  after: [{ date: '2026-10-12', closed: true, periods: [] }],
  reservationImpactCount: 2,
}

export const INHERITED_FONT_STATE_TARGETS = [
  /* Google ビジネス接続済み：営業時間本体・確認画面・文章入力引き出し・カレンダー・ガイド分岐 */
  {
    id: 'google-hours-connected',
    route: '/restaurant-test/google?tab=hours',
  },
  {
    id: 'google-hours-connected-confirm',
    route: '/restaurant-test/google?tab=hours',
    override: (_method, pathname) => {
      if (pathname === '/api/restaurant-test/google/hours/workspace') return json(HOURS_DRAFT_WORKSPACE)
      if (pathname === '/api/restaurant-test/google/changes/chg-1') return json({ success: true, change: HOURS_SPECIAL_CHANGE })
      if (pathname === '/api/restaurant-test/google/hours/review') return json({ success: true, version: 1, changes: [HOURS_SPECIAL_CHANGE] })
      return null
    },
    afterOpen: async (page) => {
      await page.getByRole('button', { name: '変更内容を確認' }).click()
      await page.waitForSelector('[data-design-node="Nt7Z6"]', { timeout: 10000 })
    },
  },
  {
    id: 'google-hours-connected-text-editor',
    route: '/restaurant-test/google?tab=hours&mode=text',
    scanDialogs: true,
    afterOpen: async (page) => {
      await page.waitForSelector('[role="dialog"]', { timeout: 10000 })
    },
  },
  {
    id: 'google-hours-connected-calendar',
    route: '/restaurant-test/google?tab=hours',
    afterOpen: async (page) => {
      await page.getByRole('button', { name: 'カレンダーで営業予定を見る' }).click()
      await page.waitForTimeout(200)
    },
  },
  {
    id: 'google-hours-guide-connected',
    route: '/restaurant-test/google?tab=hours',
    override: (_method, pathname) => pathname === '/api/getting-started/guide'
      ? json({ success: true, data: { phase: 'active', stepKey: 'hours', procedureIndex: 2 } })
      : null,
  },
  {
    id: 'google-hours-guide-disconnected',
    route: '/restaurant-test/google?tab=hours',
    override: (_method, pathname) => {
      if (pathname === '/api/getting-started/guide') return json({ success: true, data: { phase: 'active', stepKey: 'hours', procedureIndex: 1 } })
      if (pathname === '/api/restaurant-test/google/connection') return json(googleConnectionState('disconnected'))
      return null
    },
  },
  {
    id: 'google-hours-guide-pending',
    route: '/restaurant-test/google?tab=hours',
    override: (_method, pathname) => {
      if (pathname === '/api/getting-started/guide') return json({ success: true, data: { phase: 'active', stepKey: 'hours', procedureIndex: 1 } })
      if (pathname === '/api/restaurant-test/google/connection') return json(googleConnectionState('pending_location'))
      return null
    },
  },
  {
    id: 'settings-google-hours-connected',
    route: '/settings/google-hours',
  },
  /* Google ビジネス：認可切れ・権限なし・Instagram 同時投稿分岐 */
  {
    id: 'google-reviews-expired',
    route: '/restaurant-test/google',
    override: (_method, pathname) => pathname === '/api/restaurant-test/google/connection'
      ? json(googleConnectionState('expired'))
      : null,
  },
  {
    id: 'google-reviews-no-permission',
    route: '/restaurant-test/google',
    override: (_method, pathname) => pathname === '/api/restaurant-test/google/connection'
      ? json(googleConnectionState('no_permission'))
      : null,
  },
  {
    id: 'google-posts-new-instagram-connected',
    route: '/restaurant-test/google?tab=posts&view=new',
    override: (_method, pathname) => {
      if (pathname === '/api/instagram/connection') return json({ success: true, data: { state: 'connected', replyEnabled: true, connection: INSTAGRAM_CONNECTION_ROWS[0] } })
      if (pathname === '/api/instagram/connections') return json({ success: true, data: { state: 'connected', connections: INSTAGRAM_CONNECTION_ROWS } })
      return null
    },
    afterOpen: async (page) => {
      const toggle = page.getByLabel(/Instagram/)
      if (await toggle.count()) await toggle.first().click().catch(() => {})
      await page.waitForTimeout(200)
    },
  },
  /* 設定 › SNS 連携：複数接続・期限切れ・店舗選択待ち・未接続・Instagram 未設定 */
  {
    id: 'sns-google-and-instagram-connected',
    route: '/settings/sns',
    override: (_method, pathname) => {
      if (pathname === '/api/restaurant-test/google/connections') return json({ success: true, store: GOOGLE_STORE, connections: GOOGLE_CONNECTION_ROWS })
      if (pathname === '/api/instagram/connection') return json({ success: true, data: { state: 'connected', replyEnabled: true, connection: INSTAGRAM_CONNECTION_ROWS[0] } })
      if (pathname === '/api/instagram/connections') return json({ success: true, data: { state: 'connected', connections: INSTAGRAM_CONNECTION_ROWS } })
      return null
    },
  },
  {
    id: 'sns-google-expired-instagram-expired',
    route: '/settings/sns',
    override: (_method, pathname) => {
      if (pathname === '/api/restaurant-test/google/connection') return json(googleConnectionState('expired'))
      if (pathname === '/api/restaurant-test/google/connections') return json({ success: true, store: GOOGLE_STORE, connections: [GOOGLE_CONNECTION_ROWS[0], { ...GOOGLE_CONNECTION_ROWS[1], status: 'expired' }] })
      if (pathname === '/api/instagram/connection') return json({ success: true, data: { state: 'connected', replyEnabled: true, connection: INSTAGRAM_CONNECTION_ROWS[0] } })
      if (pathname === '/api/instagram/connections') return json({ success: true, data: { state: 'connected', connections: [INSTAGRAM_CONNECTION_ROWS[0], { ...INSTAGRAM_CONNECTION_ROWS[1], state: 'expired' }] } })
      return null
    },
  },
  {
    id: 'sns-google-pending',
    route: '/settings/sns',
    override: (_method, pathname) => {
      if (pathname === '/api/restaurant-test/google/connection') return json(googleConnectionState('pending_location'))
      if (pathname === '/api/restaurant-test/google/connections') return json({ success: true, store: GOOGLE_STORE, connections: [] })
      return null
    },
  },
  {
    id: 'sns-all-disconnected',
    route: '/settings/sns',
    override: (_method, pathname) => {
      if (pathname === '/api/restaurant-test/google/connection') return json(googleConnectionState('disconnected'))
      if (pathname === '/api/restaurant-test/google/connections') return json({ success: true, store: GOOGLE_STORE, connections: [] })
      if (pathname === '/api/instagram/connection') return json({ success: true, data: { state: 'disconnected', replyEnabled: false } })
      if (pathname === '/api/instagram/connections') return json({ success: true, data: { state: 'disconnected', connections: [] } })
      return null
    },
  },
  {
    id: 'sns-instagram-unconfigured',
    route: '/settings/sns',
    override: (_method, pathname) => {
      if (pathname === '/api/instagram/connection') return json({ success: true, data: { state: 'unconfigured', replyEnabled: false } })
      if (pathname === '/api/instagram/connections') return json({ success: true, data: { state: 'unconfigured', connections: [] } })
      return null
    },
  },
  /* Google スプレッドシート連携：未接続・出力先設定中・期限切れ */
  {
    id: 'webhooks-sheets-disconnected',
    route: '/webhooks?tab=sheets',
    override: (_method, pathname) => pathname === '/api/integrations/google-sheets/connection'
      ? json(sheetsConnectionState('disconnected'))
      : null,
  },
  {
    id: 'webhooks-sheets-pending-target',
    route: '/webhooks?tab=sheets',
    override: (_method, pathname) => pathname === '/api/integrations/google-sheets/connection'
      ? json(sheetsConnectionState('pending_target'))
      : null,
  },
  {
    id: 'webhooks-sheets-expired',
    route: '/webhooks?tab=sheets',
    override: (_method, pathname) => pathname === '/api/integrations/google-sheets/connection'
      ? json(sheetsConnectionState('expired'))
      : null,
  },
  /* Search Console：未設定状態 */
  {
    id: 'search-console-not-configured',
    route: '/search-console',
    override: (_method, pathname) => pathname === '/api/search-console/performance'
      ? json({ success: true, data: { status: 'not_configured', reason: 'Search Console の設定がありません' } })
      : null,
  },
  /* デリバリー連携（Uber Eats）：接続済み・期限切れ・未接続 */
  {
    id: 'settings-delivery-uber-connected',
    route: '/settings/delivery',
    override: (_method, pathname) => pathname === '/api/restaurant-test/delivery/ubereats/connection'
      ? json(uberConnectionState('connected'))
      : null,
  },
  {
    id: 'settings-delivery-uber-expired',
    route: '/settings/delivery',
    override: (_method, pathname) => pathname === '/api/restaurant-test/delivery/ubereats/connection'
      ? json(uberConnectionState('expired'))
      : null,
  },
  {
    id: 'settings-delivery-uber-disconnected',
    route: '/settings/delivery',
    override: (_method, pathname) => pathname === '/api/restaurant-test/delivery/ubereats/connection'
      ? json(uberConnectionState('disconnected'))
      : null,
  },
  {
    id: 'restaurant-delivery-uber-connected',
    route: '/restaurant-test/delivery',
    override: (_method, pathname) => pathname === '/api/restaurant-test/delivery/ubereats/connection'
      ? json(uberConnectionState('connected'))
      : null,
  },
  {
    id: 'restaurant-delivery-uber-expired',
    route: '/restaurant-test/delivery',
    override: (_method, pathname) => pathname === '/api/restaurant-test/delivery/ubereats/connection'
      ? json(uberConnectionState('expired'))
      : null,
  },
  /* ファイル検査：外部検査有効 */
  {
    id: 'settings-file-scan-external',
    route: '/settings/file-scan',
    override: (_method, pathname) => pathname === '/api/file-scans/config'
      ? json({ success: true, data: { externalScannerEnabled: true, scannerName: 'ClamAV', maxFileSizeMb: 20 } })
      : null,
  },
  /* LINEとつなぐ：2段目（LINE接続） */
  {
    id: 'accounts-new-connect',
    route: '/accounts/new',
    afterOpen: async (page) => {
      await page.getByRole('group', { name: 'お店のLINE公式アカウントはありますか？' }).getByRole('radio', { name: 'はい' }).check()
      await page.getByRole('group', { name: 'いまの友だちを、musuboでもそのまま使いますか？' }).getByRole('radio', { name: 'いいえ' }).check()
      await page.getByRole('group', { name: 'LINEの配信ツールを、ほかに使っていますか？' }).getByRole('radio', { name: 'いいえ' }).check()
      await page.getByRole('button', { name: 'LINE接続へ進む', exact: true }).click()
      await page.locator('[data-connection-input="1"]').waitFor({ timeout: 10000 })
    },
  },
]
