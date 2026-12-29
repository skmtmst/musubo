/** 統括の共通スタンプカードの見本。店の画面の見本は、共通カードを使っていない店のまま。 */
const STORES = ['visual-qa-account', 'st-2', 'st-3']
const RULES = { mode: 'amount', amountUnit: 1000, maxPerVisit: 3, maxStackedStamps: 3, stackingOrder: 'bonus_then_multipliers', stampInterval: { mode: 'same_day' }, firstVisitBonus: 0, receiptBonus: 0, multipliers: [], rankMultipliers: [], rewards: [] }
const CARD = {
  id: 'g1', name: 'ホテルグループ カード', active: true, version: 1,
  settings: { ...RULES, backgroundColor: '#7b4a2e', expiryMonths: 6, expiryBasis: 'last_visit', expiryReminder: 'week_before', timezone: 'Asia/Tokyo', slotCount: 10, completion: 'repeat',
    rewards: [{ id: 'r5', name: 'ドリンク 1杯', stamps: 5, accountIds: ['visual-qa-account', 'st-2'] }, { id: 'r10', name: 'デザート 1品', stamps: 10 }] },
  policy: { minAmountUnit: 500, maxAmountUnit: 2000, allowVisitMode: true, allowStoreRewards: true, maxStampsPerVisit: 10 },
  stores: STORES.map((accountId) => ({ accountId, rules: RULES, transferMode: 'move', version: 1, joinedAt: '2026-12-27T00:00:00.000Z' })),
}
const LIST = [
  { id: 'g1', name: CARD.name, active: true, accountIds: STORES, people: 512, given: 1249, used: 84 },
  { id: 'g2', name: '飲食グループ カード', active: false, accountIds: ['st-4'], people: 88, given: 120, used: 9 },
]
const CANDIDATES = [...STORES.map((accountId) => ({ accountId, state: 'group', cardId: 'g1', cardName: CARD.name, people: 100 })), { accountId: 'st-4', state: 'own', cardId: 'c4', cardName: '店のカード', people: 42 }]
const STATS = [{ accountId: STORES[0], given: 612, used: 31 }, { accountId: STORES[1], given: 540, used: 42 }, { accountId: STORES[2], given: 97, used: 11 }]

const STAMP_NOTIFY_PREVIEW = {
  normal: '「来店カード」にスタンプが1個たまりました。現在3個です。次の特典まであと7個です。',
  reward: '「来店カード」にスタンプが1個たまりました。「ゴール特典」の特典に届きました。',
}
const stampNotifyByAccount = new Map()
function readStampNotify(accountId) {
  const key = accountId || 'visual-qa-account'
  const saved = stampNotifyByAccount.get(key)
  return {
    version: saved?.version ?? 0,
    enabled: saved?.enabled === true,
    enabledAt: saved?.enabledAt ?? null,
    consumesMessages: 1,
    preview: STAMP_NOTIFY_PREVIEW,
  }
}

export function hqVisitStampsMock(method, pathname, query) {
  const ok = (data) => ({ status: 200, body: { success: true, data } })
  if (pathname === '/api/visit-stamps/notification-settings') {
    const key = query?.get?.('accountId') || 'visual-qa-account'
    if (method === 'GET') return ok(readStampNotify(key))
    if (method === 'PUT') {
      const current = readStampNotify(key)
      const enabled = !current.enabled
      stampNotifyByAccount.set(key, {
        version: current.version + 1,
        enabled,
        enabledAt: enabled ? '2026-12-28T03:00:00.000Z' : null,
      })
      return ok(readStampNotify(key))
    }
  }
  if (method !== 'GET') return null
  if (pathname === '/api/visit-stamps/group-card') return ok(null)
  if (pathname === '/api/hq/visit-stamps/cards') return ok(LIST)
  if (pathname === '/api/hq/visit-stamps/stores') return ok(CANDIDATES)
  if (/^\/api\/hq\/visit-stamps\/cards\/[^/]+\/stats$/.test(pathname)) return ok(STATS)
  return /^\/api\/hq\/visit-stamps\/cards\/[^/]+$/.test(pathname) ? ok(CARD) : null
}
