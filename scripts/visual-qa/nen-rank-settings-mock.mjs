import { NEN_RANK_SETTINGS } from './fixtures.mjs'

/** 保存の前の窓に出す、ランクのタグで動くもの（先頭5件と総数）。 */
export const NEN_RANK_TAG_USES = {
  items: [
    { kind: 'scenario', id: 'nen-use-1', name: 'ゴールド会員になった方へのご案内' },
    { kind: 'scenario', id: 'nen-use-2', name: 'プラチナ会員さま限定 先行販売のお知らせ' },
    { kind: 'automation', id: 'nen-use-3', name: 'ランクが変わった時のお知らせ' },
    { kind: 'automation', id: 'nen-use-4', name: 'シルバー会員の担当者への通知' },
    { kind: 'webhook', id: 'nen-use-5', name: '顧客管理への連携' },
  ],
  total: 7,
}

/** 然-NEN- 会員のランク設定の読み取り。形は `apps/worker/src/routes/nen-ranks.ts` と同じ。 */
export function nenRankSettingsRead(pathname) {
  if (pathname === '/api/nen/rank-settings') return { success: true, data: NEN_RANK_SETTINGS }
  if (pathname === '/api/nen/rank-settings/tag-uses') return { success: true, data: NEN_RANK_TAG_USES }
  return null
}
